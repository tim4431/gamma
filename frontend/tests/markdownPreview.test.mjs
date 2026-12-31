import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import { previewRehype, previewRemark, previewTarget } from "../src/documents/markdownPreview.js";
import { fileMarkdownBody } from "../src/editor/mdScan.js";
import { FORMULA_TAG } from "../src/shared/lib/mathRender.js";
import { MarkdownFormula } from "../src/shared/ui/Formula.js";

function preview(text) {
  const html = renderToStaticMarkup(React.createElement(Markdown, {
    remarkPlugins: previewRemark,
    rehypePlugins: previewRehype,
    components: {
      [FORMULA_TAG]: MarkdownFormula,
      // Capture what the file resolver receives without requesting any images.
      img: ({ src, alt, width, srcSet }) => React.createElement("span", {
        "data-path": src, "data-width": width, "data-srcset": srcSet,
      }, alt),
    },
  }, text));
  return JSDOM.fragment(html);
}

test("YAML front matter stays literal and the first content block keeps its source line", () => {
  const head = "---\ntitle: Example\nimage: ![Logo](not-an-image)\n---";
  const { metadata, body } = fileMarkdownBody(head + "\n# Heading");
  assert.equal(metadata, head);
  assert.equal(body.indexOf("#"), head.length + 1);
  const previewed = preview(body);
  assert.equal(previewed.childElementCount, 1);
  assert.equal(previewed.querySelector("h1").dataset.sourceLine, "5");
  assert.equal(fileMarkdownBody("---\nParagraph\n---").metadata, "");
});

test("file preview joins soft wraps and renders reference links, GFM and embedded HTML", () => {
  const root = preview([
    '<p align="center"><img src="assets/logo.svg" alt="Logo" width="96"></p>',
    "", "A wrapped", "line with [a guide][guide].  ", "Next line.", "",
    "![Plot][plot]", "", "- [x] ~~done~~", "",
    '<details><summary>More</summary><b>Example</b></details>', "",
    "[guide]: ../docs/guide.md#intro", "[plot]: <images/my plot.png>",
  ].join("\n"));
  assert.equal(root.querySelector("p").getAttribute("align"), "center");
  const [logo, plot] = root.querySelectorAll("[data-path]");
  assert.deepEqual([logo.dataset.path, logo.dataset.width, logo.textContent], ["assets/logo.svg", "96", "Logo"]);
  assert.equal(plot.dataset.path, "images/my%20plot.png");
  assert.equal(root.querySelector("a").getAttribute("href"), "../docs/guide.md#intro");
  assert.equal(root.querySelectorAll("br").length, 1);
  assert.ok(root.querySelector("li.task-list-item input[type=checkbox][checked][disabled]"));
  assert.equal(root.querySelector("del").textContent, "done");
  assert.equal(root.querySelector("details summary").textContent, "More");
  assert.deepEqual(Array.from(root.children, (el) => el.dataset.sourceLine), ["1", "3", "7", "9", "11"]);
});

test("shared formulas, diagram fences and callouts preserve their original source lines", () => {
  const root = preview([
    "Inline $a$.", "$$b^2$$", "After.", "", "| A | B |", "|---|---|", "| $x\\|y$ | z |", "",
    "~~~mermaid width=420", "graph TD", "~~~", "", "> [!tip]+ Title", "> Read this.",
  ].join("\n"));
  assert.deepEqual(Array.from(root.children, (el) => el.dataset.sourceLine), ["1", "2", "3", "5", "9", "13"]);
  assert.equal(root.querySelector("p .katex annotation").textContent, "a");
  assert.equal(root.querySelector(".katex-display annotation").textContent, "b^2");
  assert.equal(root.querySelector("td annotation").textContent, "x\\vert y");
  const code = root.querySelector("pre > code");
  assert.equal(code.dataset.diagramKind, "mermaid");
  assert.equal(code.dataset.diagramWidth, "420");
  assert.equal(code.dataset.diagramPending, "false");
  assert.equal(root.querySelector("details.callout-tip[open] > summary.calloutTitle").textContent, "Title");
});

test("file highlights follow the editor delimiters and leave escapes, code and math literal", () => {
  const root = preview([
    "==yes== and \\==escaped== and ==escaped\\== and ==again== and == spaced ==.",
    "", "**==bold==** and `==inline==` and $==x==$ and <code>==html==</code>.",
    "", "~~~", "==fenced==", "~~~",
  ].join("\n"));
  assert.deepEqual(Array.from(root.querySelectorAll("mark"), (el) => el.textContent), ["yes", "again", "bold"]);
  assert.match(root.firstElementChild.textContent, /==escaped== and ==escaped==/);
  assert.equal(root.querySelector(".katex annotation").textContent, "==x==");
  assert.equal(root.querySelector("pre").textContent.trim(), "==fenced==");
});

test("fragment navigation stays inside a preview and supports Unicode, duplicate headings and HTML targets", () => {
  const source = [
    "# Hello, **世界**!", "## Hello 世界-1", "## Hello 世界", "## Cafe\u0301", "",
    '<h2 id="custom">The Idea</h2>', "", '<a name="100%"></a>', "", '<span id="location">Here</span>',
  ].join("\n");
  const root = preview(source), other = preview(source);
  assert.equal(root.querySelector("[id], [name]"), null);
  assert.equal(previewTarget(root, "#hello-%E4%B8%96%E7%95%8C"), root.firstElementChild);
  assert.equal(previewTarget(other, "#hello-世界"), other.firstElementChild);
  assert.equal(previewTarget(root, "#hello-世界-2"), root.children[2]);
  assert.equal(previewTarget(root, "#caf%C3%A9"), root.children[3]);
  assert.equal(previewTarget(root, "#custom"), previewTarget(root, "#the-idea"));
  assert.equal(previewTarget(root, "#100%").tagName, "A");
  assert.equal(previewTarget(root, "#location").textContent, "Here");
  for (const key of ["#", "#undefined", "#missing", '#x"], h1, [id="x', "other.md#custom"]) {
    assert.equal(previewTarget(root, key), null);
  }
});

test("footnotes and back references round-trip without document-wide IDs", () => {
  const root = preview("First[^注] and second[^注].\n\n[^注]: Definition");
  const refs = root.querySelectorAll("[data-footnote-ref]");
  const back = root.querySelectorAll("[data-footnote-backref]");
  assert.equal(root.querySelector("[id], [name], [aria-describedby]"), null);
  assert.equal(refs.length, 2);
  for (const [index, ref] of refs.entries()) {
    assert.equal(previewTarget(root, ref.hash), root.querySelector(".footnotes li"));
    assert.equal(previewTarget(root, back[index].hash), ref);
  }
});

test("raw HTML cannot bypass the file resolver, inject styles or claim renderer metadata", () => {
  const root = preview([
    '<picture><source srcset="https://bad.invalid/pixel"><img src="a.png" srcset="https://bad.invalid/2" onerror="bad()"></picture>',
    '<iframe src="https://bad.invalid/"></iframe><style>body {color: red}</style><script>bad()</script>',
    '<form action="/submit"><input name="field"></form>',
    '<input type="image" src="https://bad.invalid/pixel"><div src="other" href="/skip"></div>',
    '<a href="javascript:bad()" onclick="bad()">unsafe</a>',
    '<div class="appOverlay" data-source-line="42" data-preview-id="x" style="color:red;position:fixed">safe</div>',
    '<pre><code class="language-mermaid" data-diagram-kind="mermaid">literal</code></pre>',
    "", "~~~html", '<img src="literal.png">', "~~~",
  ].join("\n"));
  assert.equal(root.querySelector("source, link, script, style, form, iframe, [src], [srcset], [data-srcset], [onerror], [onclick], [style]"), null);
  assert.deepEqual(Array.from(root.querySelectorAll("[data-path]"), (el) => el.dataset.path), ["a.png"]);
  assert.equal(root.querySelector("[href]"), null);
  assert.equal(root.querySelector(".appOverlay, [data-source-line='42'], [data-diagram-kind], .language-mermaid"), null);
  assert.equal(previewTarget(root, "#x"), null);
  assert.match(root.querySelector("code.language-html").textContent, /literal\.png/);
});

test("deeply nested Markdown and raw HTML both hit the preview depth guard", () => {
  assert.throws(() => preview("> ".repeat(120) + "deep"), /nested too deeply/);
  assert.throws(() => preview("<div>".repeat(120) + "deep" + "</div>".repeat(120)), /nested too deeply/);
});
