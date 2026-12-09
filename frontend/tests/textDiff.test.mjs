// An agent's changes to a work folder's file as the code view draws them
// (src/documents/viewers/textDiff.js) and as a turn's card lists them
// (src/documents/fileHunks.js): a hunk's widget above the lines it added,
// a deletion's at its seam, the end of the file's after its last line; its
// added lines tinted and their changed words marked; a hunk measured on
// another version than the one shown drawn nowhere; a hunk drawn again from
// the store's new objects keeping its widget; the words a hunk changed; a
// hunk's rows as a unified diff.
import test from "node:test";
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { diffDecorations } from "../src/documents/viewers/textDiff.js";
import { changedWords, hunkRows, linesOf } from "../src/documents/fileHunks.js";

const TEXT = ["\\section{Intro}", "Weight decay helps.", "", "It is old.", "\\end{document}"].join("\n");
const doc = EditorState.create({ doc: TEXT }).doc;
const at = (n) => doc.line(n).from;
const change = (key, line, before, after, hash = "v2") => ({ blockId: key, line, before, after, hash, type: "file" });
// The decorations of `changes` on the version "v2", which the view shows.
const drawn = (changes) => diffDecorations(doc, { changes, fileHash: "v2" });

// Every decoration of a set: {from, kind: "widget" | "line" | "mark", key, class}.
function list(set) {
  const out = [];
  set.between(0, doc.length + 1, (from, to, value) => {
    const spec = value.spec;
    const kind = spec.widget ? "widget" : spec.class === "docDiffWord" ? "mark" : "line";
    out.push({ from, to, kind, key: spec.widget?.change?.blockId || "", class: spec.class || "" });
  });
  return out;
}

test("a hunk is a widget above the lines it added, those lines tinted and their changed words marked", () => {
  const got = list(drawn([change("file:a", 2, "Weight decay is the oldest remedy.\n", "Weight decay helps.\n")]));
  assert.deepEqual(got.filter((d) => d.kind === "widget").map((d) => [d.key, d.from]), [["file:a", at(2)]]);
  assert.deepEqual(got.filter((d) => d.kind === "line").map((d) => [d.from, d.class]), [[at(2), "docDiffAdd"]]);
  const words = got.filter((d) => d.kind === "mark").map((d) => doc.sliceString(d.from, d.to));
  assert.deepEqual(words, ["helps."]);
});

test("a deletion stands at its seam, and one at the end of the file after its last line", () => {
  const got = list(drawn([change("file:d", 3, "A removed line.\n", ""), change("file:e", 6, "Tail.\n", "")]));
  assert.deepEqual(got.filter((d) => d.kind === "widget").map((d) => [d.key, d.from]), [["file:d", at(3)], ["file:e", doc.length]]);
  assert.equal(got.filter((d) => d.kind === "line").length, 0, "nothing was added");
});

test("a hunk measured on another version than the one shown draws nothing until it is measured again", () => {
  const elsewhere = change("file:x", 2, "Weight decay is old.\n", "Weight decay helps.\n", "v1");
  assert.deepEqual(list(drawn([elsewhere])), []);
  assert.deepEqual(list(diffDecorations(doc, { changes: [elsewhere] })), [], "nor on a text whose version is not known");
});

test("a hunk drawn again from the store's new objects keeps its widget, one with other lines does not", () => {
  const widgetOf = (c) => {
    let out = null;
    drawn([c]).between(0, doc.length + 1, (from, to, value) => { if (value.spec.widget) out = value.spec.widget; });
    return out;
  };
  const one = change("file:a", 2, "Weight decay is old.\n", "Weight decay helps.\n");
  assert.ok(widgetOf(one).eq(widgetOf({ ...one })), "the same lines: the DOM and its buttons stay");
  assert.ok(!widgetOf(one).eq(widgetOf({ ...one, before: "Another line.\n" })));
});

test("the words a hunk changed, and its rows as a unified diff", () => {
  assert.deepEqual(changedWords("", "new line"), { gone: [], came: [] }, "a side all new marks no words");
  const { gone, came } = changedWords("the old remedy", "the oldest remedy");
  assert.deepEqual([gone, came], [[[4, 7]], [[4, 10]]]);
  assert.deepEqual(linesOf("a\r\nb\rc\n"), ["a", "b", "c"]);
  const rows = hunkRows({ above: "before\n", before: "the old remedy\n", after: "the oldest remedy\n", below: "after\n" });
  assert.deepEqual(rows.map((r) => r.kind), ["ctx", "del", "ins", "ctx"]);
  assert.deepEqual(rows[2].runs, [["the ", false], ["oldest", true], [" remedy", false]]);
});
