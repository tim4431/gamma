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
import { diffDecorations, diffField, hunkAt, setDiff } from "../src/documents/viewers/textDiff.js";
import { changesBetween } from "../src/documents/viewers/textEdit.js";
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
  assert.deepEqual(words, ["helps"], "the period both sides end in stays unmarked");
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

test("a jump's flash changes the class on the hunk's DOM, never draws it again", () => {
  const one = change("file:a", 2, "Weight decay is old.\n", "Weight decay helps.\n");
  const widgetOf = (flash) => {
    let out = null;
    diffDecorations(doc, { changes: [one], fileHash: "v2", flash }).between(0, doc.length + 1, (f, t, v) => { if (v.spec.widget) out = v.spec.widget; });
    return out;
  };
  const still = widgetOf(null), lit = widgetOf("file:a");
  assert.ok(!lit.eq(still), "the flash is drawn");
  const classes = new Set(["docDiffHunk"]);
  const dom = { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  assert.equal(lit.updateDOM(dom, null, still), true, "on the DOM drawn: its head, and the buttons portaled there, stay");
  assert.ok(classes.has("docDiffFlash"));
  assert.equal(still.updateDOM(dom, null, lit), true);
  assert.ok(!classes.has("docDiffFlash"));
  const other = widgetOf(null).constructor;
  assert.equal(new other({ ...one, before: "Another line.\n" }, [], null, null).updateDOM(dom, null, still), false, "other lines are drawn anew");
});

// The field over the text, fed `input` (setDiff's).
const fieldWith = (input, text = TEXT) => EditorState.create({ doc: text, extensions: [diffField] }).update({ effects: setDiff.of(input) }).state;
const tintedLines = (state) => {
  const out = [];
  state.field(diffField).deco.between(0, state.doc.length, (from, to, v) => {
    if (v.spec.class?.startsWith("docDiffAdd")) out.push(state.doc.lineAt(from).number);
  });
  return out;
};

test("what is drawn moves with its text as the text changes, and a hunk measured on another version keeps where it was drawn", () => {
  const hunk = change("file:a", 2, "Weight decay is old.\n", "Weight decay helps.\n");
  let state = fieldWith({ changes: [hunk], fileHash: "v2" });
  assert.equal(hunkAt(state, "file:a"), state.doc.line(2).from);
  // a new version, three lines more above, applied as the change from the text shown
  state = state.update({ changes: changesBetween(state.doc, `% a\n% b\n% c\n${TEXT}`) }).state;
  assert.equal(hunkAt(state, "file:a"), state.doc.line(5).from);
  assert.deepEqual(tintedLines(state), [5]);
  // the view shows "v3" now, the row still says "v2": drawn where it went
  state = state.update({ effects: setDiff.of({ changes: [hunk], fileHash: "v3" }) }).state;
  assert.equal(hunkAt(state, "file:a"), state.doc.line(5).from);
  // measured on "v3": drawn where the server says
  state = state.update({ effects: setDiff.of({ changes: [{ ...hunk, hash: "v3", line: 5 }], fileHash: "v3" }) }).state;
  assert.deepEqual(tintedLines(state), [5]);
  // no longer said (decided): gone
  state = state.update({ effects: setDiff.of({ changes: [], fileHash: "v3" }) }).state;
  assert.equal(hunkAt(state, "file:a"), null);
  assert.deepEqual(tintedLines(state), []);
});

test("while typing is not saved, the hunks are drawn on the saved text and moved through the typing", () => {
  let state = EditorState.create({ doc: TEXT, extensions: [diffField] });
  const base = state.doc;
  const typing = changesBetween(base, `% typed\n${TEXT}`);
  state = state.update({ changes: typing }).state;
  state = state.update({ effects: setDiff.of({ changes: [change("file:a", 2, "Old.\n", "Weight decay helps.\n")], fileHash: "v2", base, local: typing }) }).state;
  assert.equal(hunkAt(state, "file:a"), state.doc.line(3).from, "the saved version's line 2 is line 3 of the text shown");
  assert.deepEqual(tintedLines(state), [3]);
});

test("a hunk that takes the final line break away tags its last added line, whether or not it changes the line too", () => {
  const text = "a\nlast";
  const d = EditorState.create({ doc: text }).doc;
  const set = diffDecorations(d, { changes: [change("file:n", 2, "last\n", "last")], fileHash: "v2" });
  const widgets = [];
  set.between(0, d.length, (from, to, v) => { if (v.spec.widget) widgets.push([from, v.spec.widget.constructor.name]); });
  assert.deepEqual(widgets, [[d.line(2).from, "HunkWidget"], [d.length, "EolWidget"]]);
  const changed = diffDecorations(d, { changes: [change("file:m", 2, "past\n", "last")], fileHash: "v2" });
  let tags = 0;
  changed.between(0, d.length, (from, to, v) => { if (v.spec.widget?.constructor.name === "EolWidget") tags++; });
  assert.equal(tags, 1, "a hunk that changes the line too still says its new last line has no break, as git does");
});

test("the words a hunk changed, and its rows as a unified diff", () => {
  assert.deepEqual(changedWords("", "new line"), { gone: [], came: [] }, "a side all new marks no words");
  const { gone, came } = changedWords("the old remedy", "the oldest remedy");
  assert.deepEqual([gone, came], [[], [[7, 10]]], "the letters added, as Overleaf marks them");
  assert.deepEqual(linesOf("a\r\nb\rc\n"), ["a", "b", "c"]);
  const rows = hunkRows({ above: "before\n", before: "the old remedy\n", after: "the oldest remedy\n", below: "after\n" });
  assert.deepEqual(rows.map((r) => r.kind), ["ctx", "del", "ins", "ctx"]);
  assert.deepEqual(rows[2].runs, [["the old", false], ["est", true], [" remedy", false]]);
});
