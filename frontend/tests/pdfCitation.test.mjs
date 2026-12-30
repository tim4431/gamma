// A citation asks for a temporary reading only on a server that delegates
// this scan to the browser. The worker and HTTP transport are fakes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { citationMarks, locateCitation } from "../src/pdf/pdfCitation.js";
import { LIMITS, parseTsv } from "../src/pdf/ocrRaster.js";

const citation = { pageId: "paper", page: 31, quote: "将 Boltzmann 方程代入上式得到" };
const ocr = { models: "/api/ocr/models/0123456789ab", langs: "chi_sim+eng" };
const missing = { status: "missing" };
const matched = { status: "matched", page: 31, match: 1, rects: [[0.125, 0.5, 0.5, 0.625]] };
const ambiguous = { status: "ambiguous", page: 31 };

test("an area citation is a single page-relative mark without any quote lookup or OCR", async () => {
  const ctl = new AbortController();
  const pointer = { pageId: "paper", page: 31, quote: "", box: matched.rects[0] };
  const options = { signal: ctl.signal, apiJson: assert.fail, load: assert.fail };
  const result = await locateCitation(pointer, options);
  assert.deepEqual(result, matched);
  assert.deepEqual(citationMarks(result), [{ left: 12.5, top: 50, width: 37.5, height: 12.5 }]);
  ctl.abort();
  assert.deepEqual(await locateCitation(pointer, options), missing);
});

function fake({ first = { ...missing, ocr }, last = matched, worker = {}, timeout } = {}) {
  const ctl = new AbortController(), pdfDoc = {}, calls = [], reads = [], workers = [];
  const apiJson = async (url, init) => {
    calls.push({ url, ...init });
    return init.method === "POST" ? last : first;
  };
  let loads = 0, ended = 0;
  const load = async () => {
    loads++;
    return { citationOcr: {
      raster: async (doc, page) => {
        reads.push([doc, page]);
        return { pgm: new Uint8Array(8), width: 800, height: 1600, dpi: 300 };
      },
      worker: (models, langs) => {
        workers.push({ models, langs });
        return {
          ready: Promise.resolve(),
          recognize: async () => "5\t1\t1\t1\t1\t1\t100\t800\t300\t200\t99\t将",
          terminate: () => { ended++; },
          ...worker,
        };
      },
      parseTsv, maxBody: LIMITS.max_body,
    } };
  };
  const run = () => locateCitation(citation, { signal: ctl.signal, pdfDoc, apiJson, load, timeout });
  return { ctl, pdfDoc, calls, reads, workers, run, get loads() { return loads; }, get ended() { return ended; } };
}

test("the server's answer stands without loading OCR unless it asks for supported local models", async () => {
  for (const first of [matched, ambiguous, missing, { ...matched, ocr }, { ...ambiguous, ocr },
    { ...missing, ocr: { ...ocr, langs: "eng" } }, { ...missing, ocr: { ...ocr, langs: ["chi_sim", "eng"] } },
    { ...missing, ocr: { ...ocr, models: "//elsewhere.invalid/models" } },
    { ...missing, ocr: { ...ocr, models: "/api/ocr/models/../elsewhere" } }]) {
    const f = fake({ first });
    assert.deepEqual(await f.run(), first.status === "missing" ? missing : first);
    assert.equal(f.loads, 0);
    assert.equal(f.calls.length, 1);
    const uri = new URL(f.calls[0].url, "https://local.invalid");
    assert.equal(uri.pathname, "/api/pages/paper/citation");
    assert.equal(uri.searchParams.get("quote"), citation.quote);
    assert.equal(uri.searchParams.get("pdf_page"), "31");
  }
});

test("the viewer's cited page is read once and only its words, page and quote go back to the matcher", async () => {
  for (const langs of ["chi_sim+eng", "eng+fra+deu"]) {
    const request = { ...ocr, langs };
    const f = fake({ first: { ...missing, ocr: request } });
    assert.deepEqual(await f.run(), matched);
    assert.deepEqual(f.reads, [[f.pdfDoc, 31]]);
    assert.deepEqual(f.workers, [request]);
    assert.equal(f.ended, 1);
    assert.equal(f.calls.length, 2);
    const post = f.calls[1];
    assert.equal(post.method, "POST");
    assert.equal(post.url, "/api/ocr/citation");
    assert.deepEqual(JSON.parse(post.body), {
      page: 31, quote: citation.quote, lines: [[["将", 1250, 5000, 5000, 6250, 99]]],
    });
  }
  assert.deepEqual(await fake({ last: ambiguous }).run(), ambiguous);
  assert.deepEqual(citationMarks({ status: "looking" }), []);
  assert.deepEqual(citationMarks(matched), [{ left: 12.5, top: 50, width: 37.5, height: 12.5 }]);
});

test("aborting, timing out or failing ends a worker and never posts a page", async () => {
  const hung = new Promise(() => {});
  for (const worker of [{ ready: hung }, { recognize: () => hung }]) {
    const f = fake({ worker });
    const result = f.run();
    await new Promise((resolve) => setImmediate(resolve));
    f.ctl.abort();
    assert.deepEqual(await result, missing);
    assert.equal(f.calls[0].signal.aborted, true);
    assert.equal(f.calls.length, 1);
    assert.equal(f.ended, 1);
  }
  for (const recognize of [() => hung, () => { throw new Error("engine failed"); }, () => ""]) {
    const f = fake({ worker: { recognize }, timeout: 10 });
    assert.deepEqual(await f.run(), missing);
    assert.equal(f.ended, 1);
    assert.equal(f.calls.length, 1);
  }
});
