// The pure half of the code view's editing (src/documents/viewers/
// textEdit.js): a new version of the file as the change from the text shown
// (whole lines diffed, each changed run narrowed to the characters that
// differ, line ends as CodeMirror reads them, the final break a difference
// of its own, far-apart edits of a long file kept apart); a version laid
// under typing not saved yet, neither side lost; when the typing is saved.
import test from "node:test";
import assert from "node:assert/strict";
import { EditorState, Transaction } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import {
  SAVE_IDLE_MS, SAVE_MOST_MS, changesBetween, fileHistory, freshHistory, lineRuns, onBase, rebase, saveDue, textOf,
} from "../src/documents/viewers/textEdit.js";

const apply = (a, b) => changesBetween(a, b).apply(textOf(a)).toString();
// The changes of a set as [from, to, inserted].
const parts = (set) => {
  const out = [];
  set.iterChanges((fromA, toA, fromB, toB, inserted) => out.push([fromA, toA, inserted.toString()]));
  return out;
};

test("a new version is the change from the text shown, narrowed to the characters that differ", () => {
  assert.deepEqual(parts(changesBetween("one\ntwo\nthree", "one\ntwo!\nthree")), [[7, 7, "!"]]);
  assert.deepEqual(parts(changesBetween("a\nb\nc", "a\nc")), [[2, 4, ""]], "a line taken out, its break with it");
  assert.equal(changesBetween("same\n", "same\n").empty, true);
  for (const [a, b] of [["x\ny", "x\ny\nz"], ["a\n", "a"], ["a", "a\n"], ["", "abc"], ["abc", ""], ["l1\nl2\nl3", "l0\nl1\nl3\nl4"]]) {
    assert.equal(apply(a, b), b, JSON.stringify([a, b]));
  }
});

test("line ends are read as the view reads them: a CRLF file and its text compare line for line", () => {
  assert.equal(changesBetween("a\r\nb\r\n", "a\nb\n").empty, true);
  assert.deepEqual(parts(changesBetween("a\r\nb", "a\nB")), [[2, 3, "B"]]);
});

test("two edits far apart in a long file stay two small changes", () => {
  const lines = Array.from({ length: 30000 }, (_, i) => `line ${i}`);
  const next = lines.slice();
  next[10] = "changed near the top";
  next[29000] = "changed near the end";
  const got = parts(changesBetween(lines.join("\n"), next.join("\n")));
  assert.equal(got.length, 2);
  assert.ok(got.every(([from, to, ins]) => to - from <= "line 29000".length && ins.length <= 20));
  assert.deepEqual(lineRuns(["a", "b", "c", "d"], ["a", "x", "c", "d", "e"]), [[1, 2, 1, 2], [4, 4, 4, 5]]);
});

test("a version laid under typing keeps both: a word changed on each side of one line", () => {
  const base = "abc def";
  const moved = rebase(changesBetween(base, "Abc def"), changesBetween(base, "abc deF"));
  assert.equal(moved.remote.apply(textOf("abc deF")).toString(), "Abc deF", "what the view is given");
  assert.equal(moved.local.apply(textOf("Abc def")).toString(), "Abc deF", "what is left to save on the new version");
});

test("where both insert at one place, the person's own typing comes first, on either path", () => {
  const moved = rebase(changesBetween("ab", "aXb"), changesBetween("ab", "aYb"));
  assert.equal(moved.remote.apply(textOf("aYb")).toString(), "aYXb");
  assert.equal(moved.local.apply(textOf("aXb")).toString(), "aYXb");
});

test("the base is measured on only while the typing since leads from it to the text shown", () => {
  const base = textOf("one\ntwo"), doc = textOf("zero\none\ntwo");
  const local = changesBetween(base, doc);
  assert.equal(onBase(doc, { base, local }), base);
  assert.equal(onBase(doc, {}), doc);
  const other = textOf("other");
  assert.equal(onBase(other, { base, local }), other, "typing that leads elsewhere is not used");
});

test("the typing is saved 1.5 s after the last edit, and at most 10 s after the first while it goes on", () => {
  assert.equal(saveDue({}), Infinity, "nothing to save");
  assert.equal(saveDue({ first: 1000, last: 1000 }), 1000 + SAVE_IDLE_MS);
  assert.equal(saveDue({ first: 1000, last: 9900 }), 1000 + SAVE_MOST_MS);
});

test("after a version that arrived, Undo does not put back text the version already put back", () => {
  let state = EditorState.create({ doc: "a\nfoo\nb\n", extensions: [fileHistory.of(history())] });
  const run = (spec) => { state = state.update(spec).state; };
  run({ changes: { from: 2, to: 6 } }); // the person deletes "foo\n"
  // a Reject of that deletion puts it back: no typing of the person's
  run({ changes: changesBetween(state.doc, "a\nfoo\nb\n"), annotations: Transaction.addToHistory.of(false) });
  for (const spec of freshHistory()) run(spec);
  assert.equal(undo({ state, dispatch: (tr) => { state = tr.state; } }), false, "nothing left to undo");
  assert.equal(state.doc.toString(), "a\nfoo\nb\n", "no line twice");
  // typing after it is undone as ever
  run({ changes: { from: 0, insert: "x" }, annotations: Transaction.userEvent.of("input") });
  undo({ state, dispatch: (tr) => { state = tr.state; } });
  assert.equal(state.doc.toString(), "a\nfoo\nb\n");
});
