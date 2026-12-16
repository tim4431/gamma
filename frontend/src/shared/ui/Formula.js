// One typeset formula as one element: KaTeX's own outer element (`.katex`,
// `.katex-display`, or `.katex-error` for a source KaTeX cannot read) with
// the rest of KaTeX's string inside it, from the one formula cache
// (shared/lib/mathRender.js). The DOM is what KaTeX writes, so what reads a
// formula from the page (shared/lib/markdownCopy.js, editor/clickToSource.js,
// a note's formula selection, shared/lib/katexFonts.js) reads it as before.
//
// Memoized on its source and mode: React sets innerHTML again whenever the
// `{ __html }` object is new, the same string or not, so a formula renders
// again only when it changed.
//
// A display formula is `.mathLazy` with its height (app.css): the browser
// skips its style, layout, paint and hit testing while it is away from the
// view, standing it at that height.
//
// Plain JavaScript (no JSX) so the unit tests render the app's own pipeline.
import React from "react";
import { formula } from "../lib/mathRender.js";

function formulaElement(tex, display) {
  const f = formula(tex, display);
  const lazy = f.height != null;
  return React.createElement("span", {
    className: lazy ? `${f.className} mathLazy` : f.className || undefined,
    title: f.title,
    style: lazy ? { "--math-h": `${f.height}em` } : f.color ? { color: f.color } : undefined,
    dangerouslySetInnerHTML: { __html: f.inner },
  });
}

export const Formula = React.memo(function Formula({ tex, display = false }) {
  return formulaElement(tex, !!display);
});

// A formula in rendered Markdown: the <gamma-formula> element
// mathRender.js's rehypeFormulas leaves, mapped in the renderers'
// `components` (editor/BlockTree.jsx BlockMarkdown, shared/ui/Widgets.jsx
// ChatMarkdown). react-markdown hands a component its hast node, a new one
// on every parse, so the memo compares what the node holds.
const sameFormula = (a, b) => a.node.properties.tex === b.node.properties.tex
  && !!a.node.properties.display === !!b.node.properties.display;

export const MarkdownFormula = React.memo(function MarkdownFormula({ node }) {
  return formulaElement(node.properties.tex, !!node.properties.display);
}, sameFormula);
