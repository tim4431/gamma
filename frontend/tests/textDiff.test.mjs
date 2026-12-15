// An agent's changes to a work folder's file as the code view draws them
// (src/documents/viewers/textDiff.js), in the text as Overleaf draws a
// tracked change: what came marked where it is, what went struck at its
// place, a hunk's head above it; a hunk measured on another version than
// the one shown drawn nowhere; a hunk drawn again from the store's new
// objects keeping its head; what is drawn moving with its text.
import test from "node:test";
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { diffDecorations, diffField, hunkAt, setDiff } from "../src/documents/viewers/textDiff.js";
import { changesBetween } from "../src/documents/viewers/textEdit.js";

const TEXT = ["\\section{Intro}", "Weight decay helps.", "", "It is old.", "\\end{document}"].join("\n");
const doc = EditorState.create({ doc: TEXT }).doc;
const at = (n) => doc.line(n).from;
const change = (key, line, before, after, hash = "v2") => ({ blockId: key, line, before, after, hash, type: "file" });
// The decorations of `changes` on the version "v2", which the view shows.
const drawn = (changes) => diffDecorations(doc, { changes, fileHash: "v2" });

// Every decoration of a set, in order: [kind, from, what] — "head" (the
// hunk's key, and the rows that went at its seam), "rows" (whole lines that
// went), "went" (what went in a line), "came" (the text marked), "bar"
// (where a line came and nothing shows), "eol" (its kind), "line" (its
// class).
function list(set, d = doc) {
  const out = [];
  set.between(0, d.length + 1, (from, to, value) => {
    const { widget, class: cls } = value.spec;
    const name = widget?.constructor.name;
    if (name === "HunkWidget") out.push(widget.rows ? ["head", from, widget.change.blockId, widget.rows] : ["head", from, widget.change.blockId]);
    else if (name === "RowsWidget") out.push(["rows", from, widget.text]);
    else if (name === "DelWidget") out.push(["went", from, widget.text]);
    else if (name === "InsBarWidget") out.push(["bar", from]);
    else if (name === "EolWidget") out.push(["eol", from, widget.kind]);
    else if (cls === "diffIns") out.push(["came", from, d.sliceString(from, to)]);
    else out.push(["line", from, cls]);
  });
  return out;
}

test("an edit is drawn in place: the letters that came marked, those that went struck where they were, the head above", () => {
  const got = list(drawn([change("file:a", 2, "Weight decay is the oldest remedy.\n", "Weight decay helps.\n")]));
  assert.deepEqual(got, [
    ["head", at(2), "file:a"],
    ["went", at(2) + 13, "is the oldest remedy"],
    ["came", at(2) + 13, "helps"],
  ], "what went stands before what came; the period both sides end in is neither; no line is tinted");
  const letters = list(drawn([change("file:b", 2, "Weight decay hlps.\n", "Weight decay helps.\n")]));
  assert.deepEqual(letters.slice(1), [["came", at(2) + 14, "e"]], "a letter added is that letter, as Overleaf marks it");
});

test("whole lines that went are struck rows: with the head at the hunk's seam, of their own inside it, after the last line at the end", () => {
  const got = list(drawn([change("file:d", 3, "A removed line.\nAnd another.\n", ""), change("file:e", 6, "Tail.\n", "")]));
  assert.deepEqual(got, [
    ["head", at(3), "file:d", "A removed line.\nAnd another.\n"],
    ["head", doc.length, "file:e", "Tail.\n"],
  ], "each hunk's buttons stand over its own rows");
  const inside = list(drawn([change("file:f", 2, "Weight decay helps.\nGone.\nAlso gone.\n\n", "Weight decay helps.\n\n")]));
  assert.deepEqual(inside, [["head", at(2), "file:f"], ["rows", at(3), "Gone.\nAlso gone.\n"]]);
  const mixed = list(drawn([change("file:g", 2, "One.\nTwo.\nThree\n", "Weight decay helps.\n")]));
  assert.deepEqual(mixed, [["head", at(2), "file:g", "One.\nTwo.\n"], ["went", at(2), "Three"], ["came", at(2), "Weight decay helps."]],
    "a line rewritten after lines that went: the rows above, the rest in the line");
});

test("what went inside a line is inline on one row, a break in it a ↵; what came that shows nothing but a line is a bar", () => {
  assert.deepEqual(list(drawn([change("file:a", 3, "\n\n", "\n")])), [["head", at(3), "file:a"], ["rows", at(3) + 1, "\n"]],
    "an empty line that went: a struck blank row");
  assert.deepEqual(list(drawn([change("file:i", 2, "Weight decay helps.\nGone.\n\n", "Weight decay helps.\n\n")])),
    [["head", at(2), "file:i"], ["rows", at(3), "Gone.\n"]], "a line that went inside the hunk: struck rows between its lines");
  assert.deepEqual(list(drawn([change("file:b", 3, "", "\n")])), [["head", at(3), "file:b"], ["bar", at(3)], ["came", at(3), "\n"]],
    "an empty line that came");
  const d = EditorState.create({ doc: "Weight\ndecay helps.\nThe end." }).doc;
  const split = list(diffDecorations(d, { changes: [change("file:c", 1, "Weight decay helps.\n", "Weight\ndecay helps.\n")], fileHash: "v2" }), d);
  assert.deepEqual(split.slice(1), [["went", 6, " "], ["bar", 6], ["came", 6, "\n"]], "a line split: the space went, a break came");
  const joined = list(diffDecorations(d, { changes: [change("file:j", 3, "The\nend.", "The end.")], fileHash: "v2" }), d);
  assert.deepEqual(joined.slice(1), [["went", d.line(3).from + 3, "\n"], ["came", d.line(3).from + 3, " "]],
    "two lines joined: the break went (drawn ↵), a space came");
});

test("the head stands above the first line: the jump lands there, and a whole hunk added is all marked", () => {
  const got = list(drawn([change("file:n", 2, "", "Weight decay helps.\n\n")]));
  assert.deepEqual(got, [["head", at(2), "file:n"], ["came", at(2), "Weight decay helps.\n\n"]]);
});

test("a hunk measured on another version than the one shown draws nothing until it is measured again", () => {
  const elsewhere = change("file:x", 2, "Weight decay is old.\n", "Weight decay helps.\n", "v1");
  assert.deepEqual(list(drawn([elsewhere])), []);
  assert.deepEqual(list(diffDecorations(doc, { changes: [elsewhere] })), [], "nor on a text whose version is not known");
});

test("a hunk drawn again from the store's new objects keeps its widget, one with other lines does not", () => {
  const widgetOf = (c) => {
    let out = null;
    drawn([c]).between(0, doc.length + 1, (from, to, value) => { if (value.spec.widget?.constructor.name === "HunkWidget") out ??= value.spec.widget; });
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
    diffDecorations(doc, { changes: [one], fileHash: "v2", flash }).between(0, doc.length + 1, (f, t, v) => { if (v.spec.widget?.constructor.name === "HunkWidget") out ??= v.spec.widget; });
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
  assert.equal(new other({ ...one, before: "Another line.\n" }, null, null).updateDOM(dom, null, still), false, "other lines are drawn anew");
  const ringed = list(diffDecorations(doc, { changes: [one], fileHash: "v2", flash: "file:a" })).filter(([kind]) => kind === "line");
  assert.deepEqual(ringed, [["line", at(2), "docDiffFlash"]], "while it flashes its lines are ringed, and only then");
});

// The field over the text, fed `input` (setDiff's).
const fieldWith = (input, text = TEXT) => EditorState.create({ doc: text, extensions: [diffField] }).update({ effects: setDiff.of(input) }).state;
// The lines that hold what came, by number.
const tintedLines = (state) => {
  const out = new Set();
  state.field(diffField).deco.between(0, state.doc.length, (from, to, v) => {
    if (v.spec.class === "diffIns") out.add(state.doc.lineAt(from).number);
  });
  return [...out];
};

test("what is drawn moves with its text as the text changes, and a hunk measured on another version keeps where it was drawn", () => {
  const hunk = change("file:a", 2, "Weight decay is old.\n", "Weight decay helps.\n");
  let state = fieldWith({ changes: [hunk], fileHash: "v2" });
  assert.equal(hunkAt(state, "file:a"), state.doc.line(2).from);
  // a new version, three lines more above, applied as the change from the text shown
  state = state.update({ changes: changesBetween(state.doc, `% a\n% b\n% c\n${TEXT}`) }).state;
  assert.equal(hunkAt(state, "file:a"), state.doc.line(5).from);
  assert.deepEqual(tintedLines(state), [5]);
  // the view shows "v3" now, the row still says "v2": drawn where it went,
  // what went and what came with its head
  const was = list(state.field(diffField).deco, state.doc);
  state = state.update({ effects: setDiff.of({ changes: [hunk], fileHash: "v3" }) }).state;
  assert.deepEqual(list(state.field(diffField).deco, state.doc), was);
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

test("a final line break that went or came is tagged at the end of its own side's last line", () => {
  const d = EditorState.create({ doc: "a\nlast" }).doc;
  const tags = (before, after) => list(diffDecorations(d, { changes: [change("file:n", 2, before, after)], fileHash: "v2" }), d)
    .filter(([kind]) => kind === "eol");
  assert.deepEqual(tags("last\n", "last"), [["eol", d.length, "ins"]], "the version shown has no final break");
  assert.deepEqual(tags("past\n", "last"), [["eol", d.length, "ins"]], "a hunk that changes the line too says so as well, as git does");
  const e = EditorState.create({ doc: "a\nlast\n" }).doc;
  const gave = list(diffDecorations(e, { changes: [change("file:m", 2, "last", "last\n")], fileHash: "v2" }), e);
  assert.deepEqual(gave, [["head", e.line(2).from, "file:m"], ["bar", e.line(2).to], ["eol", e.line(2).to, "del"], ["came", e.line(2).to, "\n"]],
    "the old side lacked it: the tag struck");
  const f = EditorState.create({ doc: "a\nb\nc\n" }).doc;
  const appended = list(diffDecorations(f, { changes: [change("file:p", 2, "b", "b\nc\n")], fileHash: "v2" }), f).filter(([kind]) => kind === "eol");
  assert.deepEqual(appended, [["eol", f.line(2).to, "del"]], "a line appended to a file that had no final break: the tag where the old file ended");
});
