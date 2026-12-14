// A formula in a note, a chat reply or a comment (shared/lib/mathRender.js
// rehypeFormulas, shared/ui/Formula.js): one element holding KaTeX's string,
// rendered through the app's own pipeline.
import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import { remarkGfmParse as gfm, remarkMathParse as math } from "../src/shared/lib/markdown.js";
import { FORMULA_TAG, formula, rehypeFormulas } from "../src/shared/lib/mathRender.js";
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

test("a display formula's height counts its lines; a line break it does not model is always drawn", () => {
  const one = formula("x", true).height, two = formula("x\\\\y", true).height;
  assert.ok(Math.abs(two - 2 * one) < 1e-3);
  // an empty line takes no room, and a \\ inside a group draws nothing
  assert.equal(formula("a\\\\", true).height, formula("a", true).height);
  assert.equal(formula("{x\\\\y}", true).height, one);
  // a line break with a margin, or a top-level sized one, is left to the
  // browser; a sized or coloured one inside a group still draws nothing
  assert.equal(formula("x\\\\[2em]y", true).height, null);
  assert.equal(formula("{x\\\\[2em]y}", true).height, null);
  assert.equal(formula("\\Large x\\\\y", true).height, null);
  assert.equal(formula("{\\color{blue}a\\\\b}", true).height, one);
  assert.equal(formula("{\\scriptstyle a\\\\[2em]b}", true).height, null);
  // a fraction's or a box's height is fixed: a margin inside takes no room
  assert.equal(formula("\\frac{a\\\\[1em]b}{c}", true).height, formula("\\frac{ab}{c}", true).height);
  // a size inside a box, a radical or a matrix does not raise the line:
  // Chromium lays \boxed{\Huge x} out 31.8 px tall at 15 px
  assert.ok(Math.abs(formula("\\boxed{\\Huge x}", true).height * 15 - 31.8) < 2);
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
