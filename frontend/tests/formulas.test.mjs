// A formula in a note, a chat reply or a comment (shared/lib/mathRender.js
// rehypeFormulas, shared/ui/Formula.js): one element holding KaTeX's string,
// rendered through the app's own pipeline.
import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import { remarkGfmParse as gfm, remarkMathParse as math } from "../src/shared/lib/markdown.js";
import { FORMULA_TAG, rehypeFormulas } from "../src/shared/lib/mathRender.js";
import { MarkdownFormula } from "../src/shared/ui/Formula.js";
import { textOf } from "../src/shared/lib/textOf.js";

const render = (text, components = {}) => renderToStaticMarkup(React.createElement(Markdown, {
  remarkPlugins: [gfm, math],
  rehypePlugins: [rehypeFormulas],
  components: { [FORMULA_TAG]: MarkdownFormula, ...components },
}, text));

test("a formula draws as KaTeX's own element, its TeX kept for the copy", () => {
  const html = render("Energy $E = mc^2$ here\n\n$$\n\\frac{a}{b}\n$$\n\n```math\nx_1\n```");
  assert.match(html, /^<p>Energy <span class="katex"><span class="katex-mathml">/);
  assert.match(html, /<annotation encoding="application\/x-tex">E = mc\^2<\/annotation>/);
  // the $$ block and the ```math fence are display formulas, standing in for
  // their <pre>, with the height the browser stands them at while skipped
  assert.equal((html.match(/<span class="katex-display mathLazy" style="--math-h:[\d.]+em">/g) || []).length, 2);
  assert.doesNotMatch(html, /<pre|gamma-formula/);
});

test("a formula KaTeX numbers itself is always drawn, so the page's numbers run on", () => {
  const html = render("$$\n\\begin{equation}a=b\\end{equation}\n$$\n\n$$\n\\begin{align*}x&=1\\end{align*}\n$$");
  assert.equal((html.match(/<span class="katex-display">/g) || []).length, 1);
  assert.equal((html.match(/<span class="katex-display mathLazy"/g) || []).length, 1);
});

test("a formula KaTeX cannot read draws as its source in KaTeX's error look", () => {
  const html = render("broken $\\frac{a}{$ and nested too deep $" + "{".repeat(20000) + "x" + "}".repeat(20000) + "$");
  const errors = html.match(/<span class="katex-error" title="[^"]+" style="color:#cc0000">/g) || [];
  assert.equal(errors.length, 2);
  assert.match(html, /\\frac\{a\}\{<\/span>/);
});

test("a link whose label is a formula keeps the formula as its words", () => {
  let label = null;
  render("[$x^2$ and more](https://example.org)", { a: ({ children }) => { label = textOf(children); return null; } });
  assert.equal(label, "$x^2$ and more");
});
