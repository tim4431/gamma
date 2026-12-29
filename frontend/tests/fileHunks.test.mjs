// A work folder file's hunk as the chat card and the code view read it
// (src/documents/fileHunks.js): its edit in place, as Overleaf shows a
// tracked change, its rows, a change of the last line's break alone, and
// whether a card's record still says what the journal's row does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gitOrder, hunkRows, inlineEdit, linesOf, lineSides, newlineChange, sameEdit } from "../src/documents/fileHunks.js";

// A hunk's rows as text: [kind, the row with [-what went-] and {+what came+}
// ("¦" the bar of a line that came and shows nothing), its tag].
const rowsOf = (hunk) => hunkRows(hunk).map((r) => [r.kind, r.runs.map(([text, kind, bar]) => (
  kind === "del" ? `[-${text}-]` : kind === "ins" ? `${bar ? "¦" : ""}${text ? `{+${text}+}` : ""}` : text)).join(""), r.eol || ""]);
// An inline edit as one text, the same marks; each piece's `at` checked,
// and what it leaves of each side that side.
function edited(before, after) {
  const pieces = inlineEdit(before, after);
  let at = 0;
  for (const p of pieces) {
    assert.equal(p.at, at, "each piece stands where the version shown has got to");
    if (p.kind !== "del") at += p.text.length;
    else assert.equal(p.rows + p.rest, p.text);
  }
  const side = (skip) => pieces.filter((p) => p.kind !== skip).map((p) => p.text).join("");
  const normal = (text) => text.replace(/\r\n?/g, "\n");
  assert.equal(side("del"), normal(after), "what stays and what came is the version shown");
  assert.equal(side("ins"), normal(before), "what stays and what went is the old one");
  return pieces.map((p) => (p.kind === "del" ? `[-${p.text}-]` : p.kind === "ins" ? `{+${p.text}+}` : p.text)).join("");
}

test("a hunk that only gives the last line its break tags the side without it", () => {
  assert.equal(newlineChange("\\end{document}", "\\end{document}\n"), "added");
  assert.equal(newlineChange("x\r\n\\end{document}\r\n", "x\r\n\\end{document}"), "removed");
  assert.deepEqual(rowsOf({ above: "\\begin{document}\n", before: "\\end{document}", after: "\\end{document}\n", below: "" }), [
    ["ctx", "\\begin{document}", ""], ["edit", "\\end{document}¦", "del"],
  ], "added: the old side's lack of it went, struck where the old file ended, and a break came");
  assert.deepEqual(rowsOf({ before: "a\nb\n", after: "a\nb" }), [["edit", "a", ""], ["edit", "b[-↵-]", "ins"]], "removed: the break went and the lack of it came");
});

test("a hunk that changes the last line as well tags the side without the break, as git does", () => {
  assert.equal(newlineChange("\\end{document}", "\\end{document}\n% end\n"), "added", "a line appended to a file without a final break");
  assert.deepEqual(rowsOf({ before: "\\end{document}", after: "\\end{document}\n% end\n" }), [
    ["edit", "\\end{document}", "del"], ["edit", "{+% end+}", ""],
  ], "the tag where the old file ended, not on the line that came after it");
  assert.equal(newlineChange("a\n", "b"), "removed");
  assert.deepEqual(rowsOf({ before: "a\n", after: "b" }), [["edit", "[-a-]", ""], ["edit", "{+b+}", "ins"]], "the old line went whole, break and all");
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

test("a small edit is the letters it changed, in place, not the whole run of text, as Overleaf shows it", () => {
  const was = "    {\\Large\\textbf{A 10 Megahertz Spatial Light Modulator\\\\ via a \\ripa}}";
  const now = "    {\\Large\\textbf{A 10 Megahertz Spatial Liasdght Modulator\\\\ via\\ripa}}";
  assert.equal(edited(was, now), "    {\\Large\\textbf{A 10 Megahertz Spatial Li{+asd+}ght Modulator\\\\ via[- a -]\\ripa}}");
  assert.equal(edited("\\section{Intro}\nSome text", "\\section{Introduction}\nSome texts"), "\\section{Intro{+duction+}}\nSome text{+s+}");
  assert.equal(edited("\\large x", "\\Large x"), "\\[-l-]{+L+}arge x");
  assert.equal(edited("f(x) = 1", "g(x) = 1"), "[-f-]{+g+}(x) = 1", "kept punctuation keeps the letter apart");
  // Letters in common by chance go and come with their word; a rewritten
  // phrase goes and comes whole, not word by word.
  assert.equal(edited("the best of times", "the worst of times"), "the [-best-]{+worst+} of times");
  assert.equal(edited("The cat sat", "A dog ran"), "[-The cat sat-]{+A dog ran+}");
  assert.equal(edited("It works well.", "It works.\nNew line."), "It works[- well-]{+.\nNew line+}.", "a whole word kept stays kept");
  assert.equal(edited("\\begin{document}Hi\\end{document}", "\\begin{document}Hello\\end{document}"), "\\begin{document}[-Hi-]{+Hello+}\\end{document}",
    "a word cut inside glued markup: only its letters go with the change");
  assert.equal(edited("once.", "twice."), "[-once-]{+twice+}.");
  assert.equal(edited("😀Light", "😀Liasdght"), "😀Li{+asd+}ght", "offsets in UTF-16 units");
  // A word that went or came where its last letter repeats the one before
  // it stays a word: the slide only moves a change onto lines.
  assert.equal(edited("the cat sat\n", "the cat\n"), "the cat[- sat-]\n");
  assert.equal(edited("import os, sys\n", "import os\n"), "import os[-, sys-]\n");
  assert.equal(edited("hi 👋🏽 there", "hi 👋🏽👍🏽 there"), "hi 👋🏽{+👍🏽+} there", "never inside an emoji");
});

test("a change stays on its lines: lines that went or came, empty ones, a line split or joined", () => {
  assert.equal(edited("A\nB\nC\n", "A\nX\nC\n"), "A\n[-B-]{+X+}\nC\n", "a line replaced between kept lines");
  assert.equal(edited("A\nB\nC\n", "A\nC\n"), "A\n[-B\n-]C\n");
  assert.equal(edited("A\n\nB\n", "A\nB\n"), "A\n[-\n-]B\n", "an empty line that went");
  assert.equal(edited("A\nB\n", "A\n\nB\n"), "A\n{+\n+}B\n", "an empty line that came");
  assert.equal(edited("foo bar\n", "foo\nbar\n"), "foo[- -]{+\n+}bar\n");
  assert.equal(edited("    return x;\n", "\treturn x;\n"), "[-    -]{+\t+}return x;\n");
  assert.equal(edited("alpha\nbeta\n", "gamma\ndelta\n"), "[-alpha-]{+gamma+}\n[-beta-]{+delta+}\n", "two lines rewritten pair line by line");
  assert.equal(edited("", "a\nb\n"), "{+a\nb\n+}");
  assert.equal(edited("a\nb\n", ""), "[-a\nb\n-]");
  assert.equal(edited("a\r\nb\r\n", "a\nc\n"), "a\n[-b-]{+c+}\n", "line ends aside");
  assert.equal(edited("\\begin{document}Hi\\end{document}\n", "\\hypersetup{x}\n\\begin{document}Hello\\end{document}\n"),
    "{+\\hypersetup{x}\n+}\\begin{document}[-Hi-]{+Hello+}\\end{document}\n",
    "a line added above takes its own \"\\\", not the next line's, and the word cut after it only its letters");
  assert.equal(edited("a\n\n\nlonger line\n\n\nc\n", "a\n\nlonger line\n\nc\n"), "a\n\n[-\n-]longer line\n[-\n-]\nc\n",
    "two empty lines that went in one hunk: each a line of its own");
  assert.equal(edited("    return x;\n\n}\n\nint main() {\n", "    return x;\n}\nint main() {\n"), "    return x;\n[-\n-]}\n[-\n-]int main() {\n",
    "a short line kept between lines that went stays kept");
  assert.equal(edited("x", "\\begin{center}\nx\n\\end{center}\n"), "{+\\begin{center}\n+}x{+\n\\end{center}\n+}");
});

test("a hunk too large to compare by words is compared line by line, each pair of lines by its words", () => {
  const paragraph = (word) => Array.from({ length: 40 }, (_, k) => `In step ${k} the ${word} learns from its data and the ${word} keeps its weights for every epoch.\n`).join("");
  const pieces = inlineEdit(paragraph("network"), paragraph("model"));
  assert.deepEqual([...new Set(pieces.filter((p) => p.kind !== "same").map((p) => `${p.kind} ${p.text}`))], ["del network", "ins model"],
    "a word renamed on every line of a long paragraph is that word");
  const longer = edited(paragraph("network"), `${paragraph("model")}And one more.\n`);
  assert.equal(longer, `[-${paragraph("network")}-]{+${paragraph("model")}And one more.\n+}`, "lines changed into more lines go and come whole");
});

test("a hunk of more lines than the line table holds marks only what changed, a line inserted among them included", () => {
  // The one hunk of a file changed in more places than the journal splits
  // (file_hunks.py MAX_HUNKS) spans the lines between its changes.
  const before = Array.from({ length: 1200 }, (_, k) => `    value_${k} = compute(${k}, data);\n`);
  const after = before.slice();
  after[50] = after[50].replace("data", "data2");
  after.splice(1150, 0, "    log(1150);\n");
  const changed = inlineEdit(before.join(""), after.join("")).filter((p) => p.kind !== "same").map((p) => [p.kind, p.text]);
  assert.deepEqual(changed, [["ins", "2"], ["ins", "    log(1150);\n"]], "the 1,100 lines between the changes are no change");
});

test("a hunk's rows: its context, then its lines with what went struck and what came marked, whole lines that went rows of their own", () => {
  assert.deepEqual(rowsOf({ above: "x\n", before: "A\nB\nC\n", after: "A\nC\n", below: "y\n" }), [
    ["ctx", "x", ""], ["edit", "A", ""], ["edit", "[-B-]", ""], ["edit", "C", ""], ["ctx", "y", ""],
  ], "a line that went is a row of its own");
  assert.deepEqual(rowsOf({ before: "A\n\nB\n", after: "A\nB\n" }), [["edit", "A", ""], ["edit", "[--]", ""], ["edit", "B", ""]], "an empty line that went: a blank row");
  assert.deepEqual(rowsOf({ before: "A\nB\n", after: "A\n\nB\n" }), [["edit", "A", ""], ["edit", "¦", ""], ["edit", "B", ""]], "one that came: a bar");
  assert.deepEqual(rowsOf({ before: "foo bar\n", after: "foo\nbar\n" }), [["edit", "foo[- -]¦", ""], ["edit", "bar", ""]], "a line split");
  assert.deepEqual(rowsOf({ before: "foo\nbar\n", after: "foo bar\n" }), [["edit", "foo[-↵-]{+ +}bar", ""]], "two lines joined: one row, the break struck");
  assert.deepEqual(rowsOf({ before: "", after: "a\n" }), [["edit", "{+a+}", ""]]);
  assert.deepEqual(rowsOf({ before: "a\u202eb\n", after: "ab\n" }), [["edit", "a[-⟨U+202E⟩-]b", ""]], "a mark that would turn the text is named");
  assert.deepEqual(rowsOf({ before: "co\u00adop 👩\u200d💻\n", after: "\n" }), [["edit", "[-co\u00adop 👩\u200d💻-]", ""]],
    "the joiners that belong to the letters stay in them");
});

test("the two sides rebuild both texts line by line, with the same context in the same order", () => {
  let seed = 419;
  const random = (limit) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % limit);
  const chars = ["a", "b", "中", "😺", " ", "\t", "\n", "\r\n", "\r"];
  const make = () => Array.from({ length: random(48) }, () => chars[random(chars.length)]).join("");
  const read = (row) => row.runs.map(([text]) => text).join("");
  const context = (rows) => rows.filter((row) => row.kind === "same").map(read);
  for (let n = 0; n < 500; n++) {
    const before = make(), after = make();
    const { old, now } = lineSides(inlineEdit(before, after));
    assert.deepEqual(old.map(read), linesOf(before));
    assert.deepEqual(now.map(read), linesOf(after));
    assert.deepEqual(context(old), context(now));
    for (const side of [old, now]) {
      side.forEach(({ at, runs }, i) => {
        assert.equal(at, i);
        if (runs.some(([, marked]) => marked)) assert.ok(runs.some(([text, marked]) => !marked && /\S/.test(text)));
      });
    }
  }
});

test("word marks pick out a change within a line, and whole lines keep their kind without marks", () => {
  const { old, now } = lineSides(inlineEdit("Light\n", "Liasdght\n"));
  assert.deepEqual(old, [{ kind: "del", at: 0, runs: [["Light", false]] }]);
  assert.deepEqual(now, [{ kind: "ins", at: 0, runs: [["Li", false], ["asd", true], ["ght", false]] }]);
  assert.deepEqual(lineSides(inlineEdit("Gone\n", "")).old, [{ kind: "del", at: 0, runs: [["Gone", false]] }]);
  assert.deepEqual(lineSides(inlineEdit("  cat\n", "  dog\n")), {
    old: [{ kind: "del", at: 0, runs: [["  cat", false]] }],
    now: [{ kind: "ins", at: 0, runs: [["  dog", false]] }],
  }, "indentation alone does not pair two lines");
  const split = lineSides(inlineEdit("ab", "a\nb"));
  assert.deepEqual(split.old.map((r) => r.kind), ["del"]);
  assert.deepEqual(split.now.map((r) => r.kind), ["ins", "ins"], "neither half is a context line");
});

test("git order places removed rows before their replacements and a trailing deletion past the last line", () => {
  const sides = lineSides(inlineEdit("A\nB\nkeep\ntail\n", "C\nkeep\n"));
  const { old, now } = sides;
  assert.deepEqual([...gitOrder(sides)], [
    { side: "old", row: old[0], at: 0 },
    { side: "old", row: old[1], at: 0 },
    { side: "now", row: now[0], at: 0 },
    { side: "old", row: old[2], at: 1 },
    { side: "old", row: old[3], at: 2 },
  ]);
});

test("unified rows group the lines that went before their replacements, between shared lines", () => {
  const hunk = { above: "top\n", before: "A\nB\nkeep\nx = 1\n", after: "C\nD\nkeep\nx = 2\n", below: "end" };
  assert.deepEqual(hunkRows(hunk, "unified"), [
    { kind: "ctx", runs: [["top", false]] },
    { kind: "del", runs: [["A", false]] },
    { kind: "del", runs: [["B", false]] },
    { kind: "ins", runs: [["C", false]] },
    { kind: "ins", runs: [["D", false]] },
    { kind: "ctx", runs: [["keep", false]] },
    { kind: "del", runs: [["x = ", false], ["1", true]] },
    { kind: "ins", runs: [["x = ", false], ["2", true]] },
    { kind: "ctx", runs: [["end", false]] },
  ]);
  assert.deepEqual(hunkRows({ before: "\n", after: "" }, "unified"), [{ kind: "del", runs: [] }]);
});

test("the unified tag goes on the last row of the side without the break, the inline tag stays in place", () => {
  assert.deepEqual(hunkRows({ before: "last", after: "last\nmore\n" }, "unified"), [
    { kind: "del", runs: [["last", false]], eol: "del" },
    { kind: "ins", runs: [["last", false]] },
    { kind: "ins", runs: [["more", false]] },
  ]);
  const hunk = { before: "a\r\nb\r\n", after: "a\nb" };
  assert.deepEqual(hunkRows(hunk, "unified"), [
    { kind: "ctx", runs: [["a", false]] },
    { kind: "del", runs: [["b", false]] },
    { kind: "ins", runs: [["b", false]], eol: "ins" },
  ]);
  const inline = [
    { kind: "edit", runs: [["a", "same", false]] },
    { kind: "edit", runs: [["b", "same", false], ["↵", "del", false]], eol: "ins" },
  ];
  assert.deepEqual(hunkRows(hunk), inline);
  assert.deepEqual(hunkRows(hunk, "inline"), inline);
});

test("a hunk's rows cost time in step with its size", () => {
  const after = `${Array.from({ length: 50_000 }, (_, k) => `line ${k}`).join("\n")}\n`;
  for (const layout of ["inline", "unified"]) {
    const was = process.cpuUsage();
    const rows = hunkRows({ before: "", after }, layout);
    const used = process.cpuUsage(was);
    assert.equal(rows.length, 50_000);
    assert.ok((used.user + used.system) / 1000 < 2000, "50,000 lines that came: not a pass over the lines before for each line");
  }
});
