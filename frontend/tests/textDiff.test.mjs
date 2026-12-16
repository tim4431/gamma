// An agent's changes to a work folder's file as the code view draws them
// (src/documents/viewers/textDiff.js), in the text as Overleaf draws a
// tracked change: what came marked where it is, what went struck at its
// place, a hunk's head above it; a hunk measured on another version than
// the one shown drawn nowhere; a hunk drawn again from the store's new
// objects keeping its head; what is drawn moving with its text.
import test from "node:test";
import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { deleteCharBackward, history, undo } from "@codemirror/commands";
import { diffDecorations, diffField, drawnHeads, hunkHolding, pendingDecorations, setDiff } from "../src/documents/viewers/textDiff.js";
import { pendingPieces } from "../src/documents/pendingEdits.js";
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
    if (name === "HunkWidget" || name === "PendingHeadWidget") out.push(widget.rows ? ["head", from, widget.change.blockId, widget.rows] : ["head", from, widget.change.blockId]);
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

test("a jump's flash changes the classes on the hunk's DOM, never draws it again, and a second jump starts it again", () => {
  const one = change("file:a", 2, "Weight decay is old.\n", "Weight decay helps.\n");
  const widgetOf = (flash) => {
    let out = null;
    diffDecorations(doc, { changes: [one], fileHash: "v2", flash }).between(0, doc.length + 1, (f, t, v) => { if (v.spec.widget?.constructor.name === "HunkWidget") out ??= v.spec.widget; });
    return out;
  };
  const still = widgetOf(null), lit = widgetOf({ key: "file:a", nonce: 2 }), again = widgetOf({ key: "file:a", nonce: 3 });
  assert.ok(!lit.eq(still), "the flash is drawn");
  assert.ok(!again.eq(lit), "a second jump is drawn too");
  const classes = new Set(["docDiffHunk"]);
  const dom = { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  assert.equal(lit.updateDOM(dom, null, still), true, "on the DOM drawn: its head, and the buttons portaled there, stay");
  assert.ok(classes.has("docDiffFlash") && !classes.has("flashB"));
  assert.equal(again.updateDOM(dom, null, lit), true);
  assert.ok(classes.has("docDiffFlash") && classes.has("flashB"), "the other animation's name, so it starts again");
  assert.equal(still.updateDOM(dom, null, again), true);
  assert.ok(!classes.has("docDiffFlash") && !classes.has("flashB"));
  const other = widgetOf(null).constructor;
  assert.equal(new other({ ...one, before: "Another line.\n" }, null, null).updateDOM(dom, null, still), false, "other lines are drawn anew");
  const band = list(diffDecorations(doc, { changes: [one], fileHash: "v2", flash: { key: "file:a", nonce: 2 } })).filter(([kind]) => kind === "line");
  assert.deepEqual(band, [["line", at(2), "docDiffFlash"]], "while it flashes its lines are in the band, and only then");
  const gone = change("file:d", 3, "A line that went.\n", "");
  const deleted = list(diffDecorations(doc, { changes: [gone], fileHash: "v2", flash: { key: "file:d", nonce: 2 } })).filter(([kind]) => kind === "line");
  assert.deepEqual(deleted, [], "a deletion's band is its head and rows: the line after it is not the hunk's");
});

// The field over the text, fed `input` (setDiff's).
const fieldWith = (input, text = TEXT) => EditorState.create({ doc: text, extensions: [diffField] }).update({ effects: setDiff.of(input) }).state;
// Where the hunk `key`'s head is drawn in `state`, null while it is not.
const headAt = (state, key) => drawnHeads(state).find((h) => h.key === key)?.at ?? null;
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
  assert.equal(headAt(state, "file:a"), state.doc.line(2).from);
  // a new version, three lines more above, applied as the change from the text shown
  state = state.update({ changes: changesBetween(state.doc, `% a\n% b\n% c\n${TEXT}`) }).state;
  assert.equal(headAt(state, "file:a"), state.doc.line(5).from);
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
  assert.equal(headAt(state, "file:a"), null);
  assert.deepEqual(tintedLines(state), []);
});

test("while typing is not saved, the hunks are drawn on the saved text and moved through the typing", () => {
  let state = EditorState.create({ doc: TEXT, extensions: [diffField] });
  const base = state.doc;
  const typing = changesBetween(base, `% typed\n${TEXT}`);
  state = state.update({ changes: typing }).state;
  state = state.update({ effects: setDiff.of({ changes: [change("file:a", 2, "Old.\n", "Weight decay helps.\n")], fileHash: "v2", base, local: typing }) }).state;
  assert.equal(headAt(state, "file:a"), state.doc.line(3).from, "the saved version's line 2 is line 3 of the text shown");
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

test("the typing not saved yet is drawn as a hunk is, with a head of its own, in either layout", () => {
  const shown = EditorState.create({ doc: TEXT.replace("helps.", "helps a lot.").replace("It is old.\n", "") }).doc;
  const edits = pendingPieces({ base: doc, doc: shown, local: changesBetween(doc, shown.toString()) });
  const typed = shown.line(2).from + "Weight decay helps".length;
  assert.deepEqual(list(pendingDecorations(shown, edits), shown), [
    ["head", shown.line(2).from, "live:0"], ["came", typed, " a lot"], ["head", shown.line(4).from, "live:1", "It is old.\n"],
  ], "each edit's head above its first line, the lines that went at its seam with it");
  const rows = list(pendingDecorations(shown, edits, "unified"), shown);
  assert.deepEqual(rows.map(([kind, from]) => [kind, from]), [
    ["head", shown.line(2).from], ["line", shown.line(2).from], ["came", typed], ["head", shown.line(4).from],
  ], "the line before in the head above the line now, tinted, its words marked; the line that went in its own head");
  assert.equal(rows[1][2], "docDiffAdd");
  assert.equal(rows[0][3][0].kind, "del", "line by line, the head holds the old line");
});

test("typing in the reader's own suggestion draws no head of its own: the suggestion's is there", () => {
  const base = EditorState.create({ doc: "top\ncat\n" }).doc, shown = EditorState.create({ doc: "top\ndog\n" }).doc;
  const edits = pendingPieces({ base, doc: shown, local: changesBetween(base, "top\ndog\n"), own: [[4, 8]] });
  for (const layout of ["inline", "unified"]) {
    assert.ok(!list(pendingDecorations(shown, edits, layout), shown).some(([kind]) => kind === "head"), layout);
  }
});

test("line by line, typing in the reader's own suggestion draws no removed row: its changed lines tinted, what came marked", () => {
  const cases = [
    ["top\ncat\n", [[4, 8]], "top\ndog\n", 2, "dog"],
    ["hello world", [[0, 11]], "hello there", 1, "there"],
    ["hello world", [[0, 11]], "hello world there", 1, " there"],
  ];
  for (const [before, own, after, line, typed] of cases) {
    const base = EditorState.create({ doc: before }).doc, shown = EditorState.create({ doc: after }).doc;
    const edits = pendingPieces({ base, doc: shown, local: changesBetween(base, after), own });
    const from = shown.line(line).from;
    assert.deepEqual(list(pendingDecorations(shown, edits, "unified"), shown),
      [["line", from, "docDiffAdd"], ["came", from + after.split("\n")[line - 1].indexOf(typed), typed]], after);
  }
});

test("line by line, the tag of an old side that lacked the final break ends its removed row, as git's diff has it", () => {
  const e = EditorState.create({ doc: "a\nlast\n" }).doc;
  const gave = list(diffDecorations(e, { changes: [change("file:m", 2, "last", "last\n")], fileHash: "v2", layout: "unified" }), e);
  assert.deepEqual(gave.filter(([kind]) => kind === "eol"), [], "not at the end of the line that came");
  const [, , , headRows] = gave.find(([kind]) => kind === "head");
  assert.deepEqual(headRows.at(-1).eol, "del", "on the old side's last row");
  const shown = list(diffDecorations(EditorState.create({ doc: "a\nlast" }).doc, { changes: [change("file:n", 2, "last\n", "last")], fileHash: "v2", layout: "unified" }),
    EditorState.create({ doc: "a\nlast" }).doc);
  assert.deepEqual(shown.filter(([kind]) => kind === "eol").map(([, , kind]) => kind), ["ins"], "the version shown's lack stays at its line's end");
});

test("on a switch of layout the hunks measured on the version shown are drawn again in it, one kept from another version waits", () => {
  const ours = change("file:a", 2, "Weight decay is old.\n", "Weight decay helps.\n");
  const theirs = change("file:b", 4, "It was old.\n", "It is old.\n");
  let state = fieldWith({ changes: [ours, theirs], fileHash: "v2" });
  state = state.update({ effects: setDiff.of({ changes: [ours, { ...theirs, hash: "v1" }], fileHash: "v2" }) }).state;
  assert.notEqual(headAt(state, "file:b"), null, "kept where it was drawn");
  state = state.update({ effects: setDiff.of({ changes: [ours, { ...theirs, hash: "v1" }], fileHash: "v2", layout: "unified" }) }).state;
  assert.equal(headAt(state, "file:a"), state.doc.line(2).from);
  assert.equal(headAt(state, "file:b"), null);
  assert.deepEqual(tintedLines(state), [2]);
});

test("the heads drawn, the saved hunks' and the typing's, stand in the order of the text; the caret's is the one holding it", () => {
  const shownText = TEXT.replace("\\end{document}", "\\end{document} % typed");
  const shown = EditorState.create({ doc: shownText }).doc;
  const state = fieldWith({ changes: [change("file:b", 4, "It was old.\n", "It is old.\n"), change("file:a", 2, "Weight decay hurts.\n", "Weight decay helps.\n")], fileHash: "v2" }, shownText);
  const pending = pendingDecorations(shown, pendingPieces({ base: doc, doc: shown, local: changesBetween(doc, shownText) }));
  const heads = drawnHeads(state, pending);
  assert.deepEqual(heads.map(({ key, at, end, pending: p }) => [key, at, end, p]), [
    ["file:a", shown.line(2).from, shown.line(2).to, false],
    ["file:b", shown.line(4).from, shown.line(4).to, false],
    ["live:0", shown.line(5).from, shown.line(5).to, true],
  ]);
  assert.equal(hunkHolding(heads, shown.line(2).from + 3), "file:a");
  assert.equal(hunkHolding(heads, shown.line(5).to), "live:0", "to the end of its last line");
  assert.equal(hunkHolding(heads, shown.line(3).from), "", "between hunks, none");
});

// A saved hunk of three lines, 2 to 4, and the lines after it.
const THREE = "top\nAgent one.\nAgent two.\nAgent three.\nafter\nlast\n";
const three = change("file:a", 2, "old\n", "Agent one.\nAgent two.\nAgent three.\n");
const headOf = (state) => drawnHeads(state).find((h) => h.key === "file:a");
// The hunk's first and last line in `state`, by number.
const linesHeld = (state) => [state.doc.lineAt(headOf(state).at).number, state.doc.lineAt(headOf(state).end).number];
const holding = (state, pos) => hunkHolding(drawnHeads(state), pos);

test("typing in a saved hunk, once it is drawn or before: a line split in it or words added to its end are its own, the line after it never", () => {
  // The edit typed once the hunk is drawn (mapped through the transaction,
  // as in Editing), or before (drawn on the saved text and mapped through
  // the typing not saved).
  const typed = (edit) => {
    const drawn = fieldWith({ changes: [three], fileHash: "v2" }, THREE);
    const tr = drawn.update({ changes: edit(drawn.doc) });
    return [["once drawn", tr.state], ["before", fieldWith({ changes: [three], fileHash: "v2", base: drawn.doc, local: tr.changes }, tr.state.doc.toString())]];
  };
  const cases = [
    ["a line split in it", (d) => ({ from: d.line(2).from + 5, insert: "\n" }), [2, 5], (d) => [[d.line(5).from + 2, "file:a"], [d.line(6).from, ""]]],
    ["two of its lines joined", (d) => ({ from: d.line(3).to, to: d.line(4).from }), [2, 3], (d) => [[d.line(4).from + 1, ""]]],
    ["words typed at the end of its last line", (d) => ({ from: d.line(4).to, insert: " More" }), [2, 4], (d) => [[d.line(4).to, "file:a"]]],
    ["a line begun after its last", (d) => ({ from: d.line(4).to, insert: "\nnew" }), [2, 4], (d) => [[d.line(5).to, ""]]],
    ["its lines all gone: it ends at its head", (d) => ({ from: d.line(2).from, to: d.line(5).from }), [2, 2], (d) => [[d.line(2).from + 1, ""]]],
  ];
  for (const [what, edit, lines, carets] of cases) {
    for (const [when, state] of typed(edit)) {
      assert.deepEqual(linesHeld(state), lines, `${what}, ${when}`);
      for (const [pos, key] of carets(state.doc)) assert.equal(holding(state, pos), key, `${what}, ${when}: the caret at ${pos}`);
    }
  }
});

// Keystrokes at the caret, each its own transaction as in Editing: the
// letters of `text` typed, or `back` Backspaces.
const typeIn = (state, text) => {
  for (const letter of text) state = state.update(state.replaceSelection(letter)).state;
  return state;
};
const backspaces = (state, back) => {
  for (let k = 0; k < back; k++) deleteCharBackward({ state, dispatch: (tr) => { state = tr.state; } });
  return state;
};
const caretAt = (state, anchor, head = anchor) => state.update({ selection: { anchor, head } }).state;

test("a saved hunk's text deleted, then typed again a keystroke at a time, keeps the lines typed while the break after it stands, at the file's end too", () => {
  // Its text gone leaves one empty line, which is still its own (its lines
  // all gone end it at its head, above); a letter deleted from what is
  // typed there never takes the line from it.
  const places = [
    ["before other lines", THREE, three],
    ["at the file's end", "top\nAgent one.\nAgent two.\nAgent three.", change("file:a", 2, "old\n", "Agent one.\nAgent two.\nAgent three.")],
  ];
  const sequences = [
    ["a word", (s) => typeIn(s, "New"), [2, 2]],
    ["a typo fixed", (s) => typeIn(backspaces(typeIn(s, "Mew"), 3), "New"), [2, 2]],
    ["a word typed over", (s) => typeIn(caretAt(typeIn(s, "New"), s.doc.line(2).from, s.doc.line(2).from + 3), "Other"), [2, 2]],
    ["a word, a line more", (s) => typeIn(s, "New\nSecond"), [2, 3]],
  ];
  for (const [where, text, hunk] of places) {
    for (const [what, keys, lines] of sequences) {
      let state = fieldWith({ changes: [hunk], fileHash: "v2" }, text);
      state = caretAt(state.update({ changes: { from: state.doc.line(2).from, to: state.doc.line(4).to } }).state, state.doc.line(2).from);
      state = keys(state);
      assert.deepEqual(linesHeld(state), lines, `${where}, ${what}`);
      for (let n = lines[0]; n <= lines[1]; n++) assert.equal(holding(state, state.doc.line(n).to), "file:a", `${where}, ${what}: line ${n}`);
      if (state.doc.lines > lines[1]) assert.equal(holding(state, state.doc.line(lines[1] + 1).from + 1), "", `${where}, ${what}: the line after it`);
    }
  }
  // An agent's blank line, typed in: its typo fixed leaves it its own.
  let state = fieldWith({ changes: [change("file:b", 2, "", "\n")], fileHash: "v2" }, "top\n\nafter\nlast\n");
  state = typeIn(backspaces(typeIn(caretAt(state, state.doc.line(2).from), "Hx"), 2), "Hi");
  assert.equal(hunkHolding(drawnHeads(state), state.doc.line(2).to), "file:b", "the blank line typed in");
  assert.equal(hunkHolding(drawnHeads(state), state.doc.line(3).from + 1), "", "the line after it");
});

test("a saved hunk's text, or its lines with the break after them, deleted and put back, by Undo or a paste, holds its lines again", () => {
  // Its lines gone with their break leave the line after in their place,
  // not its own; put back, they bring no break back, and its own text
  // whole at its head holds them, its record's lines ending \r\n too.
  const places = [
    ["", THREE, three],
    [", its record in \\r\\n", THREE.replace(/\n/g, "\r\n"), change("file:a", 2, "old\r\n", "Agent one.\r\nAgent two.\r\nAgent three.\r\n")],
  ];
  const deletions = [
    ["its text", (d) => d.line(4).to, "file:a"],
    ["its lines with the break after them", (d) => d.line(5).from, ""],
  ];
  for (const [where, text, hunk] of places) {
    for (const [what, to, left] of deletions) {
      let state = EditorState.create({ doc: text, extensions: [diffField, history()] }).update({ effects: setDiff.of({ changes: [hunk], fileHash: "v2" }) }).state;
      const from = state.doc.line(2).from, cut = state.sliceDoc(from, to(state.doc));
      state = state.update({ changes: { from, to: to(state.doc) } }).state;
      assert.equal(holding(state, state.doc.line(2).to), left, `${what}${where}: the line left at its head`);
      let undone = null;
      undo({ state, dispatch: (tr) => { undone = tr.state; } });
      const pasted = state.update({ changes: { from, insert: cut } }).state;
      for (const [how, back] of [["Undo", undone], ["a paste", pasted]]) {
        const label = `${what}${where}, ${how}`;
        assert.equal(back.doc.toString(), THREE, label);
        assert.deepEqual(linesHeld(back), [2, 4], label);
        assert.equal(holding(back, back.doc.line(4).to), "file:a", `${label}: its last line`);
        assert.equal(holding(back, back.doc.line(5).from + 1), "", `${label}: the line after it`);
      }
    }
  }
});

test("a hunk kept from another version holds a line the version shown adds inside it", () => {
  let state = fieldWith({ changes: [three], fileHash: "v2" }, THREE);
  state = state.update({ changes: changesBetween(state.doc, THREE.replace("Agent two.\n", "Agent two.\nAgent two and a half.\n")) }).state;
  state = state.update({ effects: setDiff.of({ changes: [three], fileHash: "v3" }) }).state;
  assert.deepEqual(linesHeld(state), [2, 5], "the row still says v2: kept where it was drawn, the added line in it");
  assert.equal(holding(state, state.doc.line(5).from + 1), "file:a");
});
