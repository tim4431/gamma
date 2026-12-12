// A copy of rendered Markdown (shared/lib/markdownCopy.js): a formula is
// copied as its TeX and whole, wherever in it the selection starts or ends,
// and blocks come a blank line apart. The formulas are KaTeX's own markup
// (katex.renderToString), whose TeX sits in a hidden MathML copy ahead of
// what is drawn.
import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import katex from "katex";

const { window } = new JSDOM("<body></body>");
globalThis.document = window.document;
globalThis.Node = window.Node;
globalThis.window = window;
const { selectionMarkdown } = await import("../src/shared/lib/markdownCopy.js");

const inline = (tex) => katex.renderToString(tex, { throwOnError: false });
const display = (tex) => `<span class="katex-display">${katex.renderToString(tex, { displayMode: true, throwOnError: false })}</span>`;

// A rendered note holding `html`.
function note(html) {
  const el = document.createElement("div");
  el.className = "blockRendered";
  el.innerHTML = html;
  document.body.replaceChildren(el);
  return el;
}
// A range from [node, offset] to [node, offset].
function range([an, ao], [bn, bo]) {
  const r = document.createRange();
  r.setStart(an, ao);
  r.setEnd(bn, bo);
  return r;
}
// The text node that draws `ch` inside a formula (its .katex-html, not the MathML).
function drawn(el, ch) {
  const walker = document.createTreeWalker(el.querySelector(".katex-html"), window.NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.data.includes(ch)) return n;
  throw new Error(`no drawn ${ch}`);
}

test("a selection that starts inside a formula copies the whole formula", () => {
  const el = note(`<p>${inline("f^{(eq)}")}：与当前</p>`);
  const p = el.querySelector("p");
  const after = p.lastChild;
  assert.equal(selectionMarkdown(range([drawn(p, "q"), 0], [after, 4])).md, "$f^{(eq)}$：与当前");
});

test("a selection that ends inside a formula copies the whole formula", () => {
  const el = note(`<p>碰撞项为零。${inline("\\tau_c")} 越小</p>`);
  const p = el.querySelector("p");
  assert.equal(selectionMarkdown(range([p.firstChild, 3], [drawn(p, "τ"), 1])).md, "为零。$\\tau_c$");
});

test("a selection that ends where a formula starts leaves the formula out", () => {
  const el = note(`<p>其中${inline("\\tau_c")}是弛豫时间</p>`);
  const p = el.querySelector("p");
  // where a drag stopped at the formula's left edge: the first text of its hidden MathML
  const mathml = p.querySelector(".katex-mathml");
  const walker = document.createTreeWalker(mathml, window.NodeFilter.SHOW_TEXT);
  assert.equal(selectionMarkdown(range([p.firstChild, 0], [walker.nextNode(), 0])).md, "其中");
});

test("a selection inside one formula copies that formula", () => {
  const el = note(`<p>以${inline("\\mathrm{d}\\boldsymbol{x}")}内</p>`);
  const p = el.querySelector("p");
  const d = drawn(p, "d");
  assert.equal(selectionMarkdown(range([d, 0], [d, 1])).md, "$\\mathrm{d}\\boldsymbol{x}$");
});

test("a selection starting inside a display formula copies it as a $$ block, its \\tag kept", () => {
  const el = note(`<p>前文</p>${display("J(f)=\\frac{1}{\\tau_c}\\left[f^{(eq)}-f\\right]\\tag{2.4.1}")}<p>后文</p>`);
  const last = el.querySelectorAll("p")[1].firstChild;
  const md = selectionMarkdown(range([drawn(el.querySelector(".katex-display"), "J"), 0], [last, 2])).md;
  assert.equal(md, "$$\nJ(f)=\\frac{1}{\\tau_c}\\left[f^{(eq)}-f\\right]\\tag{2.4.1}\n$$\n\n后文");
});

test("blocks copy a blank line apart, with no line of spaces between them", () => {
  const el = note("<p>one</p>\n  <p>two</p>\n  <ul>\n<li>three</li>\n</ul>");
  const ps = el.querySelectorAll("p");
  const md = selectionMarkdown(range([ps[0].firstChild, 0], [el.querySelector("li").firstChild, 5])).md;
  assert.equal(md, "one\n\ntwo\n\n- three");
});

test("the person's selection is left as it was", () => {
  const el = note(`<p>${inline("x^2")} and more</p>`);
  const p = el.querySelector("p");
  const r = range([drawn(p, "x"), 0], [p.lastChild, 4]);
  selectionMarkdown(r);
  assert.equal(r.startContainer, drawn(p, "x"));
});
