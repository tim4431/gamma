// File Markdown uses the note readers, but keeps CommonMark's soft line
// breaks. Repository READMEs and other documents are often hard-wrapped.
import rehypeRaw from "rehype-raw";
import { remarkCallouts } from "../editor/callouts.js";
import { escapedAt } from "../editor/latexInput.js";
import { INLINE_MARKS } from "../editor/mdMarks.js";
import { rehypeNoteSanitize } from "../editor/noteSanitize.js";
import { remarkDiagrams, remarkLoneDisplayMath } from "../shared/lib/diagramMarkdown.js";
import { remarkGfmParse, remarkMathParse } from "../shared/lib/markdown.js";
import { rehypeFormulas } from "../shared/lib/mathRender.js";

// Bound both the Markdown tree and the HTML that raw tags introduce, before
// the recursive transforms and browser layout (as in MarketReadme).
function checkDepth(tree) {
  let level = [tree];
  for (let depth = 0; level.length; depth++) {
    if (depth > 100) throw new Error("Markdown is nested too deeply.");
    level = level.flatMap((node) => node.children || []);
  }
}

// Preserve the note sanitizer's GFM, callout and diagram metadata. Only the
// preview's link and image components should ever receive a URL. In particular
// a <picture><source srcset> could otherwise bypass the file image resolver.
const keep = new Set([
  "align", "alt", "ariaLabel", "checked", "className", "colSpan", "dir", "disabled",
  "height", "lang", "open", "rowSpan", "start", "title", "type", "width",
  "dataDiagramKind", "dataDiagramPending", "dataDiagramWidth",
  "dataFootnotes", "dataFootnoteBackref", "dataFootnoteRef",
]);

function previewProperties(node, raw) {
  const props = {};
  for (const [key, value] of Object.entries(node.properties)) {
    if (!keep.has(key)) continue;
    if (raw && (key === "className" || key.startsWith("data"))) continue;
    if (key === "align" && !/^(left|center|right|justify)$/i.test(value)) continue;
    props[key] = value;
  }
  const { href, src, id, name } = node.properties;
  if (node.tagName === "a" && href) props.href = href;
  if (node.tagName === "img" && src) props.src = src;
  // Undo just the sanitizer's clobber prefix, retaining GFM's own prefix on
  // footnote targets. Neither id nor name should enter the host document.
  if (id) props.dataPreviewId = id.replace(/^user-content-/, "");
  if (name) props.dataPreviewName = name.replace(/^user-content-/, "");
  return props;
}

// Use the live editor's highlight syntax on prose only. Remark has already
// decoded escapes, so check the original delimiters before adding a mark.
const highlight = INLINE_MARKS.find((mark) => mark.marker === "==").re;
function highlights(node, source) {
  if (node.type !== "text" || !node.value.includes("==")) return node;
  const text = node.value;
  const raw = node.position ? source.slice(node.position.start.offset, node.position.end.offset) : text;
  const matches = Array.from(text.matchAll(highlight));
  const originals = text === raw ? matches : Array.from(raw.matchAll(highlight));
  if (!matches.length || matches.length !== originals.length) return node;
  const out = [];
  let from = 0;
  matches.forEach((match, i) => {
    const original = originals[i];
    if (escapedAt(raw, original.index) || escapedAt(raw, original.index + original[0].length - 2)) return;
    if (match.index > from) out.push({ type: "text", value: text.slice(from, match.index) });
    out.push({ type: "element", tagName: "mark", properties: {}, children: [{ type: "text", value: match[1] }] });
    from = match.index + match[0].length;
  });
  if (from < text.length) out.push({ type: "text", value: text.slice(from) });
  return out;
}

const headingText = (node) => node.type === "text" ? node.value : node.children?.map(headingText).join("") || "";

function headingSlug(node, seen) {
  const base = headingText(node).normalize().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "").replace(/ /g, "-");
  let slug = base, n = seen.get(base) || 0;
  while (seen.has(slug)) slug = base + "-" + ++n;
  seen.set(base, n);
  seen.set(slug, 0);
  return slug;
}

function rehypePreview() {
  const formulas = rehypeFormulas();
  return (tree, file) => {
    const source = String(file), seen = new Map();
    const hasHighlights = source.includes("==");
    function visit(node, inTable, literal) {
      if (!node.children) return;
      node.children = node.children.filter((child) => child.tagName !== "source");
      if (node.type === "element") {
        const props = previewProperties(node, source[node.position?.start.offset] === "<");
        node.properties = props;
        if (/^h[1-6]$/.test(node.tagName)) props.dataPreviewHeading = headingSlug(node, seen);
        // As in mdScan.tableMathPipes, a GFM-escaped pipe in table math is
        // a single bar. Work on the parsed cells so the source stays intact.
        if (inTable && props.className?.includes("math-inline")) {
          for (const child of node.children) {
            if (child.type === "text") child.value = child.value.replace(/(?<!\\)\\\|/g, "\\vert ");
          }
        }
      }
      const code = literal || node.tagName === "code" || node.tagName === "pre";
      for (const child of node.children) visit(child, inTable || node.tagName === "table", code);
      if (hasHighlights && !code && node.type === "element") {
        node.children = node.children.flatMap((child) => highlights(child, source));
      }
    }
    visit(tree, false, false);
    const blocks = tree.children.slice();
    formulas(tree);
    // MarkdownFormula renders its own KaTeX element. Keep the line number
    // on a wrapper when a display formula replaces a whole source block.
    let lastLine = 0;
    blocks.forEach((block, index) => {
      if (block.type !== "element") return;
      // remarkLoneDisplayMath splits paragraphs around a displayed equation.
      // The following text node can still start at the equation's newline.
      const line = block.position?.start.line || (block.tagName === "p"
        && Math.max(block.children[0]?.position?.start.line || 0, lastLine + 1));
      if (!line) return;
      lastLine = block.position?.end.line || line;
      if (block !== tree.children[index]) {
        tree.children[index] = { type: "element", tagName: "div", properties: {}, children: [tree.children[index]] };
      }
      tree.children[index].properties.dataSourceLine = line;
    });
  };
}

// Unified deduplicates plugins by identity, so each depth check needs its own plugin.
export const previewRemark = [remarkGfmParse, remarkMathParse, () => checkDepth, remarkLoneDisplayMath, remarkCallouts, remarkDiagrams];
export const previewRehype = [rehypeRaw, () => checkDepth, rehypeNoteSanitize, rehypePreview];

// Look up the fragment only within this preview, even when another tab
// shows the same file. GFM uses percent-encoded identifiers for footnotes.
export function previewTarget(root, hash) {
  if (!root || !hash?.startsWith("#") || hash === "#") return null;
  const raw = hash.slice(1);
  let target = raw;
  try { target = decodeURIComponent(raw).normalize(); } catch { /* A literal % in an HTML id. */ }
  for (const el of root.querySelectorAll("[data-preview-heading], [data-preview-id], [data-preview-name]")) {
    const { previewHeading, previewId, previewName } = el.dataset;
    if (previewHeading === target || previewId?.normalize() === target || previewId === raw || previewName?.normalize() === target) return el;
  }
  return null;
}
