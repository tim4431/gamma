import assert from "node:assert/strict";
import test from "node:test";
import { highlightKey, noteRows, replaceNoteRows } from "../src/editor/noteRows.js";
import { highlightsInOrder } from "../src/pdf/highlightReview.js";
import {
  blocksToHighlights, indentBlocks, mergeIntoAbove, moveSiblings, setBlockText, visibleNeighbor,
} from "../src/shared/model/blockModel.js";
import { PREFS } from "../src/app/prefDefs.js";

const pdf = "pdf_position";
const note = (id, content = id) => ({ id, content, properties: {}, children: [] });
const mark = (id, properties = {}) => ({
  ...note(id, ""), properties: { pdf_position: { pageNumber: 1, boundingRect: { x1: 1, y1: 1 } }, quote: id, ...properties },
});
const ids = (list) => list.map((b) => b.id);

test("the two notes views follow the document's viewer and keep the existing default", () => {
  assert.equal(PREFS.separateHighlights.scope, "account");
  assert.equal(PREFS.separateHighlights.default, false);
  assert.equal(highlightKey(null, "open.pdf"), pdf);
  assert.equal(highlightKey({ format: "pdf" }, ""), null);
  assert.equal(highlightKey({ format: "image" }), "image_position");
  assert.equal(highlightKey({ format: "text" }), "text_position");
  assert.equal(highlightKey({ format: "audio" }), null);
  assert.equal(highlightKey(null), null);
});

test("only empty, standalone root highlights shown by this viewer leave Notes", () => {
  const tree = [
    mark("empty"), { ...mark("annotated"), content: "comment" },
    { ...mark("parent"), children: [note("child", "")] },
    { ...note("root"), children: [mark("nested")] },
    mark("link", { link_url: "https://example.com" }),
    mark("attached", { linked_highlight_id: "empty" }),
    mark("ink", { ink_url: "ink" }), mark("page", { pdf_position: { pageNumber: 2 } }),
    { ...note("region", ""), properties: { image_position: { boundingRect: {} } } },
    { ...note("lines", ""), properties: { text_position: { line: 1, col: 1, end: 2, end_col: 5 } } },
  ];
  assert.equal(noteRows(tree, false), tree);
  assert.deepEqual(noteRows(tree, pdf), tree.slice(1));
  assert.deepEqual(noteRows(tree, "image_position"), tree.filter((b) => b.id !== "region"));
  assert.deepEqual(noteRows(tree, "text_position"), tree.filter((b) => b.id !== "lines"));
  assert.equal(noteRows(tree, pdf, "empty"), tree, "Add note temporarily exposes its empty editor");
  const written = setBlockText(tree, "empty", "written");
  assert.equal(noteRows(written, pdf), written, "typed text stays after blur");
  assert.equal(blocksToHighlights(written).find((h) => h.id === "empty").note, "written");
  assert.deepEqual(noteRows(setBlockText(written, "empty", ""), pdf), tree.slice(1));
});

test("adjacent note commands skip highlights without removing them from the saved tree", () => {
  const tree = [mark("first"), note("a"), mark("between"), note("b"), mark("last")];
  const rows = noteRows(tree, pdf);
  const restore = (next) => replaceNoteRows(tree, rows, next);
  assert.equal(visibleNeighbor(rows, "a", 1)?.id, "b");
  assert.equal(restore(indentBlocks(rows, ["a"])), tree);
  const moved = restore(moveSiblings(rows, ["a"], 1));
  assert.deepEqual(ids(moved), ["first", "b", "between", "a", "last"]);
  const indented = restore(indentBlocks(rows, ["b"]));
  assert.deepEqual(ids(indented), ["first", "a", "between", "last"]);
  assert.deepEqual(ids(indented[1].children), ["b"]);
  const merged = restore(mergeIntoAbove(rows, "b").blocks);
  assert.equal(merged[1].content, "ab");
  for (const updated of [moved, indented, merged]) {
    assert.deepEqual(blocksToHighlights(updated), blocksToHighlights(tree));
  }
});

test("the Highlights list follows reading order even after notes are moved", () => {
  const entries = [
    { id: "a", position: { pageNumber: 2 } },
    { id: "b", position: { pageNumber: 1, height: 20, boundingRect: { y1: 4 } } },
    { id: "c", position: { pageNumber: 1, height: 100, boundingRect: { y1: 10 } } },
  ];
  assert.deepEqual(ids(highlightsInOrder(entries)), ["c", "b", "a"]);
  assert.deepEqual(ids(entries), ["a", "b", "c"]);
  assert.deepEqual(ids(highlightsInOrder([
    { id: "line3", position: { line: 3, col: 0 } },
    { id: "right", position: { line: 2, col: 4 } },
    { id: "left", position: { line: 2, col: 1 } },
  ])), ["left", "right", "line3"]);
});
