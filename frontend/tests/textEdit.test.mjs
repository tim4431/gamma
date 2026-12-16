// The pure half of the code view's editing (src/documents/viewers/
// textEdit.js): a new version of the file as the change from the text shown
// (whole lines diffed, each changed run narrowed to the characters that
// differ, line ends as CodeMirror reads them, the final break a difference
// of its own, far-apart edits of a long file kept apart, the line diff a
// synced folder's merge runs, tests/shared/lineruns.json); a version laid
// under typing not saved yet, neither side lost; when the typing is saved.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EditorState, Transaction } from "@codemirror/state";
import { redo, undo } from "@codemirror/commands";
import {
  SAVE_IDLE_MS, SAVE_MOST_MS, changedSpan, changesBetween, compareLines, fileHistory, lineRuns, onBase, rebase, receiveText, resolveLines, saveDue, textOf,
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

test("the line diff is a synced folder's merge's, run for run, where repeated lines could place an edit two ways", () => {
  // backend/gamma/vault/text_merge.py _runs wrote these runs.
  const { cases } = JSON.parse(readFileSync(new URL("../../tests/shared/lineruns.json", import.meta.url), "utf8"));
  for (const { a, b, runs } of cases) assert.deepEqual(lineRuns(a, b), runs, JSON.stringify([a, b]).slice(0, 300));
});

test("a version laid under typing keeps both: a word changed on each side of one line", () => {
  const base = "abc def";
  const moved = rebase(textOf(base), textOf("Abc def"), textOf("abc deF"));
  assert.equal(moved.remote.apply(textOf("abc deF")).toString(), "Abc deF", "what the view is given");
  assert.equal(moved.local.apply(textOf("Abc def")).toString(), "Abc deF", "what is left to save on the new version");
});

function combine(original, mine, other) {
  const base = textOf(original);
  const merged = rebase(base, textOf(other), textOf(mine));
  return [merged.conflict, merged.remote.apply(textOf(mine)).toString(), merged.local.apply(textOf(other)).toString()];
}

test("overlap needs a choice and neither candidate discards independent work", () => {
  assert.deepEqual(combine("ab", "aXb", "aYb"), [true, "aXb", "aYb"]);
  assert.deepEqual(combine("version 1", "version 2", "version 3"), [true, "version 2", "version 3"]);
  assert.deepEqual(combine("beta", "", "betas!"), [true, "", "betas!"]);
  const base = "1\nkeep\n2\nkeep\n3";
  const mine = "new\nkeep\nmine\nkeep\n3", disk = "1\nkeep\ndisk\nkeep\nlast";
  const choices = [true, "new\nkeep\nmine\nkeep\nlast", "new\nkeep\ndisk\nkeep\nlast"];
  assert.deepEqual(combine(base, mine, disk), choices);
  assert.deepEqual(combine(base, disk, mine), [true, choices[2], choices[1]]);
});

test("an edit both sides made is kept once, even if only one changed another line", () => {
  assert.deepEqual(combine("a\nb\nc", "A\nb\nc", "A\nb\nC"), [false, "A\nb\nC", "A\nb\nC"]);
  assert.deepEqual(combine("x", "y", "y"), [false, "y", "y"]);
  assert.deepEqual(combine("a", "", ""), [false, "", ""]);
});

test("a common insertion buried in a larger edit never gets applied a second time", () => {
  for (const [base, once, more] of [
    ["abc", "xabc", "xaxbc"],
    ["aa aa a", "aa a", " aa a"],
    ["a\na\na", "aa\na\na", "aa\na\nxa"],
    ["a\n".repeat(6), "a\n".repeat(7), " " + "a\n".repeat(7)],
    ["% title\n\n\n\n\nend", "% title\n\n\n\n\n\nend", "% new\n\n\n\n\n\nend"],
  ]) {
    assert.deepEqual(combine(base, once, more), [true, once, more]);
    assert.deepEqual(combine(base, more, once), [true, more, once]);
  }
});

test("touching lines, word boundaries and whole rewrites require a choice", () => {
  for (const [base, mine, disk] of [
    ["1\ns", "3\ns", "1\nsx"],
    ["1\ns", "3\ns", "1x\ns"],
    ["A\nB\n", "X\nY\n", "A\nB\nZ\n"],
    ["a1b2", "a3b2", "a1b4"],
  ]) assert.deepEqual(combine(base, mine, disk), [true, mine, disk]);
});

test("a diff does not split Unicode surrogate pairs shared by two symbols", () => {
  assert.deepEqual(parts(changesBetween("a🐕", "a🐇")), [[1, 3, "🐇"]]);
  assert.deepEqual(combine("a🐕b", "a🐇b", "a🦊b"), [true, "a🐇b", "a🦊b"]);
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

function editing(doc) {
  const view = {
    state: EditorState.create({ doc, extensions: [fileHistory] }),
    dispatch: (tr) => { view.state = tr instanceof Transaction ? tr.state : view.state.update(tr).state; },
    edit: (changes, selection) => view.dispatch({ changes, selection, userEvent: "input.type" }),
    receive: (text, options) => receiveText(view, changesBetween(view.state.doc, text), options),
    text: () => view.state.doc.toString(),
  };
  return view;
}

test("undo never puts back text a Reject has already restored, even among repeated lines", () => {
  for (const doc of ["a\nfoo\nb\n", "a\nfoo\nfoo\nfoo\nfoo\nb\n"]) {
    const v = editing(doc);
    v.edit({ from: 2, to: 6 });
    v.receive(doc);
    assert.equal(undo(v), false);
    assert.equal(v.text(), doc);
    v.edit({ from: 0, insert: "x" });
    assert.equal(undo(v), true);
    assert.equal(v.text(), doc);
  }
});

test("unrelated incoming edits map local undo and selection, and form a new typing group", () => {
  const v = editing("top\nblank\nword");
  v.edit({ from: 14, insert: "s" }, { anchor: 15 });
  v.receive("start\ntop\nblank\nwords");
  assert.equal(v.state.selection.main.head, v.state.doc.length);
  v.edit({ from: v.state.doc.length, insert: "!" });
  assert.equal(undo(v), true);
  assert.equal(v.text(), "start\ntop\nblank\nwords");
  assert.equal(undo(v), true);
  assert.equal(v.text(), "start\ntop\nblank\nword");
  assert.equal(undo(v), false, "the incoming line is never undone");
  v.receive("new start\ntop\nblank\nword");
  assert.equal(redo(v), false, "redo cannot cross an incoming edit");
});

test("history protection follows a shifted deletion, and a restored draft is one undo step", () => {
  const v = editing("a\nb\nc\nlast");
  v.edit({ from: 6, to: 10 });
  v.receive("intro\na\nb\nc\n");
  v.receive("intro\na\nb\nc\nlast");
  assert.equal(undo(v), false, "a shifted local deletion cannot duplicate the restored word");
  v.receive("my draft\nb\nc\nlast!", { draft: true });
  v.edit({ from: 0, insert: "x" });
  assert.equal(undo(v), true);
  assert.equal(v.text(), "my draft\nb\nc\nlast!");
  assert.equal(undo(v), true);
  assert.equal(v.text(), "intro\na\nb\nc\nlast");
  assert.equal(redo(v), true);
  assert.equal(v.text(), "my draft\nb\nc\nlast!");
});

test("a comparison can mix deletions, additions and a final newline without generating markers", () => {
  const lines = compareLines(textOf("one\na\nmiddle\nz\ntail\n"), textOf("one\nmiddle\nb\nz\ntail"));
  assert.equal(lines.runs.length, 3);
  assert.equal(resolveLines(lines, [true, false]), null);
  assert.equal(resolveLines(lines, [true, true, false]).toString(), "one\nmiddle\nb\nz\ntail\n");
  assert.equal(resolveLines(lines, [false, true, true]).toString(), "one\na\nmiddle\nb\nz\ntail");
});

test("a comparison marks the characters of a line that differ, never a character both sides keep or half of one", () => {
  const marked = (text, peer) => {
    const span = changedSpan(text, peer);
    return span && text.slice(...span);
  };
  const long = "% " + "x".repeat(900);
  assert.equal(marked(`${long}😀`, `${long}😁`), "😀", "an emoji sharing its high surrogate with the other side's is marked whole");
  assert.equal(marked("👨‍👩‍👧😀b", "😀b"), "👨‍👩‍👧", "a family that came before a kept emoji sharing its first half: the emoji stays unmarked");
  assert.equal(marked("👨‍👩‍👧", "👨‍👩‍👦"), "👨‍👩‍👧", "a family that differs in one member is marked whole");
  assert.equal(marked("café", "cafe"), "é", "an accent added marks its letter");
  assert.equal(marked("same", "same"), null);
  assert.equal(marked("added", null), null, "a line the other side lacks is marked by its row");
});

test("generated edits on repeated text are symmetric, converge when clean and round-trip both choices", () => {
  let seed = 419;
  const random = (limit) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % limit);
  const chars = Array.from("\\\\aa\n\nbb中😺😼");
  const make = (n) => Array.from({ length: random(n) }, () => chars[random(chars.length)]);
  for (let n = 0; n < 750; n++) {
    const original = make(64);
    const base = textOf(original.join(""));
    const edit = () => {
      const next = original.slice();
      const from = random(next.length + 1);
      next.splice(from, random(next.length + 1 - from), ...make(8));
      return textOf(next.join(""));
    };
    const mine = edit(), disk = n % 10 ? edit() : textOf(mine.toString());
    const a = rebase(base, disk, mine), b = rebase(base, mine, disk);
    const left = a.remote.apply(mine), right = a.local.apply(disk);
    assert.equal(a.conflict, b.conflict);
    assert.ok(left.eq(b.local.apply(mine)) && right.eq(b.remote.apply(disk)));
    assert.ok(left.toString().isWellFormed() && right.toString().isWellFormed());
    assert.ok(changesBetween(base, mine).apply(base).eq(mine));
    if (mine.eq(disk)) assert.ok(left.eq(mine) && !a.conflict);
    if (!a.conflict) assert.ok(left.eq(right));
    else {
      const diff = compareLines(left, right);
      assert.ok(resolveLines(diff, diff.runs.map(() => false)).eq(left));
      assert.ok(resolveLines(diff, diff.runs.map(() => true)).eq(right));
    }
  }
});
