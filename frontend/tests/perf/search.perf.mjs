// npm run test:perf (from frontend/) — a PDF page's text made searchable as
// the viewer makes it once per page (pdf/PdfViewer.jsx's search: runChars,
// then textnorm.js normalizeChars), held to a budget (docs/dev/debugging.md
// "Performance budgets"). The viewer's query loop over the cached pages is
// inline in the component and not timed here. Quick open measures the
// shared picker ranking, including the titles and chips it rules out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rankLibraryPages } from "../../src/library/librarySearch.js";
import { libraryTree } from "../../src/library/libraryUtils.js";
import { runChars } from "../../src/pdf/pageChars.js";
import { normalizeChars } from "../../src/shared/lib/textnorm.js";
import { pageRuns, rng, words } from "./fixtures.mjs";
import { budget, measure } from "./measure.mjs";

const rnd = rng(3);
const pages = Array.from({ length: 20 }, () => pageRuns(rnd));
const searchText = (runs) => normalizeChars(runChars(runs));

test("search text x20 pages: runChars + normalizeChars over 60 runs each", async (t) => {
  const { norm, src } = searchText(pages[0]);
  const text = norm.join("");
  assert.equal(norm.length, src.length);
  assert.ok(text.includes("finite lattice trans"), "the ligature folded and the soft hyphen dropped");
  assert.ok(!/trans-|\n|­|ﬁ/.test(text), "words rejoined across the hyphenated line breaks");
  budget(t, await measure(() => { for (const runs of pages) searchText(runs); }), 20);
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
