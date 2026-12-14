// A work folder file's hunk as the chat card and the code view read it
// (src/documents/fileHunks.js): a change of the last line's break alone,
// and whether a card's record still says what the journal's row does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { changedWords, hunkRows, newlineChange, sameEdit } from "../src/documents/fileHunks.js";

const rowsOf = (hunk) => hunkRows(hunk).map((r) => [r.kind, r.runs.map(([s]) => s).join(""), !!r.eol]);

test("a hunk that only gives the last line its break tags the side without it", () => {
  assert.equal(newlineChange("\\end{document}", "\\end{document}\n"), "added");
  assert.equal(newlineChange("x\r\n\\end{document}\r\n", "x\r\n\\end{document}"), "removed");
  assert.deepEqual(rowsOf({ above: "\\begin{document}\n", before: "\\end{document}", after: "\\end{document}\n", below: "" }), [
    ["ctx", "\\begin{document}", false], ["del", "\\end{document}", true], ["ins", "\\end{document}", false],
  ]);
  assert.deepEqual(rowsOf({ before: "a\nb\n", after: "a\nb" }), [
    ["del", "a", false], ["del", "b", false], ["ins", "a", false], ["ins", "b", true],
  ], "removed: the added side's last line says it");
});

test("a hunk that changes the last line as well tags the side without the break, as git does", () => {
  assert.equal(newlineChange("\\end{document}", "\\end{document}\n% end\n"), "added", "a line appended to a file without a final break");
  assert.deepEqual(rowsOf({ before: "\\end{document}", after: "\\end{document}\n% end\n" }), [
    ["del", "\\end{document}", true], ["ins", "\\end{document}", false], ["ins", "% end", false],
  ]);
  assert.equal(newlineChange("a\n", "b"), "removed");
  assert.deepEqual(rowsOf({ before: "a\n", after: "b" }), [["del", "a", false], ["ins", "b", true]]);
});

test("any other change, a converted line end or an empty line added included, has no tag", () => {
  for (const [before, after] of [["a\n", "b\n"], ["a", "b"], ["a", "a"], ["a\r\n", "a\n"], ["a\n", "a\n\n"], ["", "\n"], ["", "a"]]) {
    assert.equal(newlineChange(before, after), null, JSON.stringify([before, after]));
  }
  assert.ok(hunkRows({ before: "a\n", after: "b\n" }).every((r) => !r.eol));
  assert.ok(hunkRows({ before: "", after: "a" }).every((r) => !r.eol), "a file made without a final break: nothing to compare");
});

test("a card's hunk is the journal's while it changes the same lines, its line ends aside", () => {
  const card = { line: 3, before: "part 3\n", after: "part three\n" };
  assert.ok(sameEdit(card, { line: 9, before: "part 3\r\n", after: "part three\r\n", above: "x\n" }), "moved or converted: the same");
  assert.equal(sameEdit(card, { before: "part 3\n", after: "Part three, shorter\n" }), false, "a later turn folded in");
  assert.equal(sameEdit(card, { before: "part 3\n", after: "part three" }), false, "its last line's break taken away");
});

// The marks of a hunk as the text they cover.
const marked = (before, after) => {
  const { gone, came } = changedWords(before, after);
  return { gone: gone.map(([f, t]) => before.slice(f, t)), came: came.map(([f, t]) => after.slice(f, t)) };
};

test("a small edit marks the letters it changed, not the whole run of text, as Overleaf does", () => {
  const was = "    {\\Large\\textbf{A 10 Megahertz Spatial Light Modulator\\\\ via a \\ripa}}";
  const now = "    {\\Large\\textbf{A 10 Megahertz Spatial Liasdght Modulator\\\\ via\\ripa}}";
  assert.deepEqual(marked(was, now), { gone: [" a "], came: ["asd"] });
  assert.deepEqual(marked("\\section{Intro}\nSome text", "\\section{Introduction}\nSome texts"), { gone: [], came: ["duction", "s"] });
  assert.deepEqual(marked("\\large x", "\\Large x"), { gone: ["l"], came: ["L"] });
  assert.deepEqual(marked("f(x) = 1", "g(x) = 1"), { gone: ["f"], came: ["g"] }, "kept punctuation keeps the letter apart");
  // Letters in common by chance mark the words whole, whitespace left out.
  assert.deepEqual(marked("the best of times", "the worst of times"), { gone: ["best"], came: ["worst"] });
  assert.deepEqual(marked("The cat sat", "A dog ran"), { gone: ["The", "cat", "sat"], came: ["A", "dog", "ran"] });
  // A mark never covers a line break.
  assert.deepEqual(marked("ab\ncd", "abX\nYcd"), { gone: [], came: ["X", "Y"] });
});
