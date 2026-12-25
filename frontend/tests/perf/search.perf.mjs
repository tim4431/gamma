// npm run test:perf (from frontend/) — a PDF page's text made searchable as
// the viewer makes it once per page including its map back to the text
// runs, held to a budget (docs/dev/debugging.md
// "Performance budgets"). The viewer's query loop over the cached pages is
// inline in the component and not timed here. Quick open measures the
// shared picker ranking, including the titles and chips it rules out.
// Home times an unchanged listing and a fresh read with many flags.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rankLibraryPages } from "../../src/library/librarySearch.js";
import { libraryTree, pageListing } from "../../src/library/libraryUtils.js";
import { pageSearchText } from "../../src/pdf/pageChars.js";
import { keepEach } from "../../src/shared/lib/keepIfSame.js";
import { pageRuns, rng, words } from "./fixtures.mjs";
import { budget, measure } from "./measure.mjs";

const rnd = rng(3);
const pages = Array.from({ length: 20 }, () => pageRuns(rnd));
test("search text and match positions for 20 PDF pages of 60 runs each", async (t) => {
  const { pageStr: text, it, off } = pageSearchText(pages[0]);
  assert.equal(text.length, it.length);
  assert.equal(text.length, off.length);
  assert.ok(text.includes("finite lattice trans"), "the ligature folded and the soft hyphen dropped");
  assert.ok(!/trans-|\n|­|ﬁ/.test(text), "words rejoined across the hyphenated line breaks");
  budget(t, await measure(() => { for (const runs of pages) pageSearchText(runs); }), 20);
});

test("quick open: a typo across 10,000 titles, folders and labels", async (t) => {
  const random = rng(19);
  const tree = libraryTree({
    folders: { children: [{ id: "f", content: "Quantum optics" }] },
    labels: { children: [{ id: "l", content: "Cávity" }] },
  });
  const library = Array.from({ length: 10000 }, (_, i) => ({
    id: `p${i}`, content: i % 1000 === 0 ? "Cavity readout" : words(random, 8),
    properties: { folders: ["f"], labels: i % 1000 === 1 ? ["l"] : [] },
  }));
  const rank = () => rankLibraryPages(library, tree, "cavtiy");
  const hits = rank();
  assert.equal(hits.length, 20);
  assert(hits.slice(0, 10).every(({ page }) => page.content === "Cavity readout"));
  assert(hits.slice(10).every(({ page }) => page.properties.labels.includes("l")));
  budget(t, await measure(rank), 30);
});

test("Home: refresh 10,000 unchanged papers and their filing", async (t) => {
  const random = rng(47);
  const listing = { folders: { children: [{ id: "f", content: "Optics" }] } };
  const papers = Array.from({ length: 10000 }, (_, i) => {
    const title = words(random, 9);
    const doc = { hash: String(i).padStart(64, "0"), at: "store", name: title + ".pdf", format: "pdf", ext: ".pdf" };
    return { id: "p" + i, content: title, preview: words(random, 24), properties: { doc, folders: ["f"] } };
  });
  const before = pageListing(papers, libraryTree(listing));
  const json = JSON.stringify(papers);
  const setup = () => JSON.parse(json);
  const refresh = (read) => pageListing(keepEach(papers, read), libraryTree(listing), before);
  assert.equal(refresh(setup()).pages, before.pages);
  budget(t, await measure(refresh, { setup }), 30);
});

test("Home: build 10,000 flagged rows in a library with 2,000 labels", async (t) => {
  const children = Array.from({ length: 2000 }, (_, i) => ({
    id: "l" + i, content: "Label " + i, properties: i < 8 ? { flag: { icon: "star" } } : {},
  }));
  const rows = Array.from({ length: 10000 }, (_, i) => ({
    id: "p" + i, content: "Paper " + i, properties: { labels: ["l4", "l0", "l" + (8 + i % 1992)] },
  }));
  const read = () => pageListing(rows, libraryTree({ labels: { children } })).pages;
  assert.deepEqual(read()[0]._flags.map((flag) => flag.id), ["l0", "l4"]);
  budget(t, await measure(read), 30);
});
