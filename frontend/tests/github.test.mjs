import test from "node:test";
import assert from "node:assert/strict";
import { argument, candidates } from "../src/github/completions.js";
import { diffLines } from "../src/github/diff.js";

test("a GitHub patch highlights changed words without dropping context or unpaired lines", () => {
  const lines = ["@@ -1,2 +1,3 @@", " Context", "-A long paragraph.", "+A short paragraph.", "+An extra note.",
    "\\ No newline at end of file"];
  const result = diffLines(["--- main.tex", "+++ main.tex", ...lines].join("\n") + "\n");
  assert.deepEqual(result.map((r) => r.sign + (r.words?.map((w) => w.text).join("") ?? r.text)), lines);
  assert.equal(result[2].words.find((w) => w.tag === "del").text, "long");
  assert.equal(result[3].words.find((w) => w.tag === "add").text, "short");
  assert.equal(result[4].words, undefined);
});

test("hunk decisions use only headers, even with at signs in the text and an unterminated last line", () => {
  const rows = diffLines(["--- paper", "+++ paper", "@@ -1,2 +1,2 @@", "-@@ private", "+@@ public", " shared",
    "@@ -3,1 +3,1 @@", "-old", "\\ No newline at end of file", "+new"].join("\n"));
  assert.deepEqual(rows.filter((row) => row.part != null).map(({ part, sign }) => [part, sign]), [[0, "@"], [1, "@"]]);
});

test("project TeX completions are scoped to the open command and the current comma-separated key", () => {
  for (const text of ["plain text", "\\cite{one}", "% \\cite{x", "\\\\cite{", "\\label{a", "\\input{\\var", "\\href{"]) {
    assert.equal(argument(text), null, text);
  }
  assert.deepEqual(argument("\\% \\citep[see][p. 4]{a, Fi"), { kind: "cite", token: "Fi", used: ["a"] });
  assert.equal(argument("\\Cref{fig:").kind, "ref");
  const ref = { cite: [{ key: "a", path: "r.bib" }, { key: "First", path: "r.bib", title: "A title" }] };
  const arg = argument("\\textcite{a, F");
  assert.deepEqual(candidates(arg, [], "", ref, "}"), [{ label: "First  A title", detail: "r.bib", apply: "First" }]);
  assert.equal(candidates(arg, [], "", ref, "")[0].apply, "First}");
});

test("file suggestions exclude the active file and respect LaTeX extension conventions", () => {
  const files = ["main.tex", "a/b.tex", "refs.bib", "f/plot.pdf", "bad%.tex"].map((path, page) => ({ path, page }));
  const matches = (cmd) => candidates(argument(cmd), files, 0, {}, "}").map((item) => item.apply);
  assert.deepEqual(matches("\\input{"), ["a/b.tex"]);
  assert.deepEqual(matches("\\include{"), ["a/b"]);
  assert.deepEqual(matches("\\includegraphics[width=5cm]{"), ["f/plot.pdf"]);
  assert.deepEqual(matches("\\bibliography{"), ["refs"]);
  assert.deepEqual(matches("\\addbibresource{"), ["refs.bib"]);
});
