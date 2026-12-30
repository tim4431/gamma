// The library as an extension reads it: which pages count, and their fields.
import assert from "node:assert/strict";
import { test } from "node:test";
import "./fixtures/apiWindow.mjs";

const { createClient } = await import("../src/extensions/client.js");

const page = (id, properties = {}, more = {}) => ({ id, content: id + ".pdf", parent: "", created_at: "2026-01-02T03:04:05Z", properties, ...more });
const pdf = (hash) => ({ format: "pdf", name: hash + ".pdf", hash, ext: ".pdf", at: "store" });
const listing = {
  folders: { children: [{ id: "f1", content: "Reading", children: [{ id: "f2", content: "Cooling", children: [] }] }] },
  labels: { children: [] },
  children: [
    page("known", { doc: pdf("a1"), folders: ["f2", "gone"], meta: { title: "Cold atoms", authors: ["Ada Li", "", 7, "Pereira Campos, Rui", "King, Jr., Martin Luther", "Martin Luther King, Jr."], year: 2024, doi: "10.1/x", arxiv_id: "2401.00001" } }),
    page("inside", { meta: { title: "A supplement" } }, { parent: "known" }),
    page("bare", { doc: pdf("b2") }),
    page("linked", { doc: { format: "pdf", name: "x.pdf", hash: "", ext: ".pdf", at: "url", url: "https://arxiv.org/pdf/2401.00002" }, meta: { title: "Linked" } }),
    page("note"),
    page("opened", { doc: { ...pdf("c3"), at: "path" }, meta: { title: "Read in place" } }),
  ],
};

test("papers are the pages with a record or a PDF of their own, in one plain shape", async (t) => {
  let scope = "reader";
  const { gamma } = createClient({ id: "sample", actions: [] }, { context: () => ({ scope }) });
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(listing));
  const papers = await gamma.workspace.papers();
  const pages = await gamma.workspace.pages();
  assert.deepEqual(pages.map((p) => p.id), ["known", "inside", "bare", "linked", "note", "opened"]);
  assert.deepEqual(pages[1].folders, ["Reading / Cooling"]);
  assert.deepEqual(papers.map(({ id }) => id), ["known", "inside", "bare", "linked"]);
  assert.deepEqual(papers[0], { id: "known", title: "Cold atoms", authors: ["Ada Li", "7", "Rui Pereira Campos", "Martin Luther King, Jr.", "Martin Luther King, Jr."], year: "2024", doi: "10.1/x", arxivId: "2401.00001",
    url: "", folders: ["Reading / Cooling"], added: "2026-01-02T03:04:05Z" });
  assert.deepEqual(papers[1].folders, ["Reading / Cooling"], "a page inside another is filed with it");
  assert.deepEqual([papers[2].title, papers[2].authors, papers[2].doi], ["bare.pdf", [], ""]);
  assert.equal(papers[3].url, "https://arxiv.org/pdf/2401.00002");
  // Another workspace opened while the list was on its way.
  fetch.mock.mockImplementation(async () => { scope = "other"; return Response.json(listing); });
  await assert.rejects(gamma.workspace.papers(), /no longer active/);
  await assert.rejects(gamma.workspace.pages(), /no longer active/);
});
