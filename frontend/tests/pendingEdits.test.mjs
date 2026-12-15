// The code view's unsaved typing as regions to draw (documents/pendingEdits.js).
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChangeSet } from "@codemirror/state";
import { pendingPieces } from "../src/documents/pendingEdits.js";
import { textOf } from "../src/documents/viewers/textEdit.js";

function pending(text, changes, options = {}) {
  const base = textOf(text), local = ChangeSet.of(changes, base.length);
  return pendingPieces({ base, doc: local.apply(base), local, own: [], cap: 1000, ...options });
}

const spans = (edits) => edits.map(({ from, to, line, before, after }) => [from, to, line, before, after]);

test("typing marks the new letters in their line, with offsets as CodeMirror counts them even for CRLF", () => {
  assert.deepEqual(pending("top\r\ncat\r\nend", { from: 6, insert: "r" }), [{
    from: 4, to: 9, line: 2, before: "cat\n", after: "cart\n",
    pieces: [
      { kind: "same", text: "ca", at: 0 },
      { kind: "ins", text: "r", at: 2 },
      { kind: "same", text: "t\n", at: 3 },
    ],
  }]);
});

test("a replacement strikes the old text where the new text starts", () => {
  const [edit] = pending("x = 1\n", { from: 4, to: 5, insert: "2" });
  assert.deepEqual(edit.pieces, [
    { kind: "same", text: "x = ", at: 0 },
    { kind: "del", text: "1", at: 4, rows: "", rest: "1" },
    { kind: "ins", text: "2", at: 4 },
    { kind: "same", text: "\n", at: 5 },
  ]);
});

test("typing undone and a replacement by the same text leave nothing to draw", () => {
  const base = textOf("word\n");
  const typed = ChangeSet.of({ from: 4, insert: "s" }, base.length);
  const local = typed.compose(typed.invert(base));
  assert.deepEqual(pendingPieces({ base, doc: local.apply(base), local, own: [], cap: 100 }), []);
  assert.deepEqual(pending("word\n", { from: 1, to: 2, insert: "o" }), []);
});

test("whole lines go or come at a seam without taking in the following line", () => {
  assert.deepEqual(pending("top\nA\nB\nend", { from: 4, to: 8 }), [{
    from: 4, to: 4, line: 2, before: "A\nB\n", after: "",
    pieces: [{ kind: "del", text: "A\nB\n", at: 0, rows: "A\nB\n", rest: "" }],
  }]);
  assert.deepEqual(spans(pending("top\nend", { from: 4, insert: "A\nB\n" })), [[4, 8, 2, "", "A\nB\n"]]);
});

test("a split or join takes the rest of the line on both sides", () => {
  assert.deepEqual(spans(pending("a\nhello\nz", { from: 4, insert: "\n" })), [[2, 9, 2, "hello\n", "he\nllo\n"]]);
  assert.deepEqual(spans(pending("a\nhe\nllo\nz", { from: 4, to: 5 })), [[2, 8, 2, "he\nllo\n", "hello\n"]]);
});

test("edits on neighbouring lines merge and a later one stands on its new line", () => {
  const edits = pending("a\nb\nc\nd\n", [{ from: 1, insert: "!\nnew" }, { from: 3, insert: "!" }, { from: 7, insert: "!" }]);
  assert.deepEqual(spans(edits), [
    [0, 10, 1, "a\nb\n", "a!\nnew\nb!\n"],
    [12, 15, 5, "d\n", "d!\n"],
  ]);
});

test("deleting the reader's own suggestion just removes it, and replacing it still marks what came", () => {
  const own = [[4, 8]];
  assert.deepEqual(pending("top\ncat\n", { from: 4, to: 7 }, { own }), []);
  const [edit] = pending("top\ncat\n", { from: 4, to: 7, insert: "dog" }, { own });
  assert.equal(edit.own, true, "the line break left over must not become a blank removed row");
  assert.deepEqual(edit.pieces, [{ kind: "ins", text: "dog", at: 0 }, { kind: "same", text: "\n", at: 3 }]);
});

test("a line of the reader's own stays theirs when a word changes or text is added at its end", () => {
  const own = [[0, 11]];
  const [replace] = pending("hello world", { from: 6, to: 11, insert: "there" }, { own });
  const [append] = pending("hello world", { from: 11, insert: " there" }, { own });
  assert.deepEqual([replace.own, append.own], [true, true]);
  const [next] = pending("hello world\nend", { from: 13, insert: "!" }, { own: [[0, 12]] });
  assert.ok(!next.own, "touching the end of an own span leaves the following line alone");
});

test("a deletion across an own row keeps the two parts at the same place, measured on the base", () => {
  const edits = pending("top\nA\nmine\nB\nend", [{ from: 0, insert: "new\n" }, { from: 4, to: 13 }], { own: [[6, 11]] });
  assert.deepEqual(edits[1], {
    from: 8, to: 8, line: 3, before: "A\nmine\nB\n", after: "", own: true,
    pieces: [
      { kind: "del", text: "A\n", at: 0, rows: "A\n", rest: "" },
      { kind: "del", text: "B\n", at: 0, rows: "B\n", rest: "" },
    ],
  });
});

test("an insertion earlier in the region moves the drawing but leaves ownership in base coordinates", () => {
  const [edit] = pending("ab\n0123456789\n", [{ from: 1, insert: "X" }, { from: 4, to: 11 }], { own: [[6, 8]] });
  assert.deepEqual(edit.pieces.filter((p) => p.kind === "del"), [
    { kind: "del", text: "12", at: 5, rows: "", rest: "12" },
    { kind: "del", text: "567", at: 5, rows: "", rest: "567" },
  ]);
});

test("the cap counts both sides of each widened region, and one too large leaves the others", () => {
  const edits = pending("abc\nkept\nx\n", [{ from: 3, insert: "!" }, { from: 10, insert: "!" }], { cap: 5 });
  assert.deepEqual(spans(edits), [[10, 13, 3, "x\n", "x!\n"]], "the skipped insertion still moves the next region");
});

test("typing at the end of an unterminated file stops at the document length", () => {
  const edits = pending("start\n😺cat", { from: 11, insert: "s" });
  assert.deepEqual(spans(edits), [[6, 12, 2, "😺cat", "😺cats"]]);
});

test("the next drawing reuses each unchanged comparison even when earlier typing moves it", () => {
  const memo = new Map();
  const draw = (insert) => pending("cat\nmid\ncat\n", [{ from: 3, insert }, { from: 11, insert: "!" }], { memo });
  const first = draw("s"), again = draw("s");
  assert.deepEqual(again, first);
  // Each call to inlineEdit makes a fresh array of pieces.
  assert.equal(again[0].pieces, first[0].pieces);
  assert.equal(again[1].pieces, first[1].pieces);
  const moved = draw("s?");
  assert.equal(moved[0].after, "cats?\n");
  assert.notEqual(moved[0].pieces, first[0].pieces);
  assert.equal(moved[1].from, first[1].from + 1);
  assert.equal(moved[1].pieces, first[1].pieces);
  pending("cat\nmid\ncat\n", [], { memo });
  assert.equal(memo.size, 0, "a save leaves no pending comparisons");
});

test("a reused comparison follows the current own spans", () => {
  const memo = new Map(), change = { from: 0, to: 3, insert: "dog" };
  const [mine] = pending("cat\n", change, { memo, own: [[0, 4]] });
  const [other] = pending("cat\n", change, { memo });
  assert.ok(!other.own);
  assert.deepEqual(other.pieces.filter((p) => p.kind === "del").map((p) => p.text), ["cat"]);
  assert.equal(mine.own, true);
  assert.ok(!mine.pieces.some((p) => p.kind === "del"));
});
