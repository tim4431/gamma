// The fence highlighter (src/editor/highlighter.js), what codeHighlight.js
// loads for the notes' and the chat's code fences: highlight.js's common
// languages and its LaTeX, which lib/common leaves out.
import test from "node:test";
import assert from "node:assert/strict";
import { highlightFence } from "../src/editor/highlighter.js";

const TEX = "\\section{Intro} % the start\n\\begin{equation}\n  E = mc^2\n\\end{equation}";
const classes = (html) => new Set([...html.matchAll(/class="(hljs-[\w-]+)"/g)].map((m) => m[1]));

test("a latex fence and a tex one colour LaTeX's commands and comments", () => {
  for (const lang of ["latex", "tex", "LaTeX title=intro.tex"]) {
    const found = classes(highlightFence(TEX, lang));
    assert.ok(found.has("hljs-keyword"), `${lang}: \\section and \\begin are keywords`);
    assert.ok(found.has("hljs-comment"), `${lang}: % starts a comment`);
  }
});

test("a text fence, an unknown language and none stay plain, escaped", () => {
  for (const lang of ["text", "txt", "nolang", "", undefined]) {
    assert.equal(highlightFence(`${TEX} <b>`, lang), `${TEX} &lt;b&gt;`, String(lang));
  }
});
