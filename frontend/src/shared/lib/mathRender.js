// One renderer for every formula Gamma draws: a note's rendered view, a chat
// reply, a comment, a text box, the backlinks, the block editor's in-place
// widget (editor/BlockCmEditor.jsx MathWidget), the composer's chips
// (chat/ChipPreview.jsx), the LaTeX preview and the \command popup
// (editor/LatexEditor.jsx). KaTeX's own HTML string, made once per formula
// and kept in one cache, so the editor opening on a note its rendered view
// already drew, the view drawn again when the editor closes, a page switched
// back to and a block moved to another parent typeset nothing again.
//
// The rendered views put the string in the page through one element
// (shared/ui/Formula.js) rather than turning KaTeX's few dozen spans per
// formula into as many React elements (what rehype-katex did: the string
// parsed back into a syntax tree, then each node a fiber, ~60 a formula),
// so React holds one fiber where it held sixty, and the DOM is the same.
// docs/dev/latex_editing.md "One formula renderer".
import katex from "katex";

// KaTeX's options, the same for every surface: a formula KaTeX cannot read
// draws as its source in red with the reason in its tooltip (KaTeX's own
// error look, what rehype-katex fell back to), and no input warns in the
// console (Chinese inside a formula, \\ in inline math).
const OPTIONS = { throwOnError: false, strict: "ignore" };

// What one formula draws as. `html` is KaTeX's whole string, for what sets
// it as is (the editor's widget, the chips); the rendered views split it
// into its outer element (`className`, `title`, `color`) and what it holds
// (`inner`), so the element React makes is KaTeX's own `.katex`,
// `.katex-display` or `.katex-error`. `height`: a display formula's height
// in em of the text around it, worked out from the string (displayHeight).
function render(tex, display) {
  let html;
  try {
    html = katex.renderToString(tex, { ...OPTIONS, displayMode: display });
  } catch (err) {
    // KaTeX answers a parse error with its error span (throwOnError false);
    // anything else it throws (an internal error) gets the same look
    html = `<span class="katex-error" title="${escapeHtml(String(err))}" style="color:#cc0000">${escapeHtml(tex)}</span>`;
  }
  const outer = OUTER.exec(html);
  return {
    html,
    className: outer?.[1] || "",
    title: outer?.[2] != null ? unescapeHtml(outer[2]) : undefined,
    color: outer?.[3] ? /color:\s*([^;]+)/.exec(outer[3])?.[1] : undefined,
    inner: outer ? outer[4] : html,
    height: display ? displayHeight(html) : null,
  };
}

// KaTeX's outer element: <span class="…"> with, for an error, its title and
// style, then everything up to the matching last </span>.
const OUTER = /^<span class="([^"]*)"(?: title="([^"]*)")?(?: style="([^"]*)")?>([\s\S]*)<\/span>$/;

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);
const unescapeHtml = (s) => s.replace(/&(amp|lt|gt|quot|#x27);/g, (m) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'" })[m]);

// A display formula's height as it lays out, from KaTeX's string alone, in
// em of the `.katex-display`'s own font, so it holds at any text size: the
// browser stands a formula away from the view at this height
// (app.css .mathLazy) and the scroll height stays right. null for a formula
// always drawn: KaTeX's error span, an empty formula, and one KaTeX numbers
// itself (`equation`, `align`, `gather`: an `eqn-num`, counted by a CSS
// counter across the page, which a skipped formula's style containment
// would start again at (1) in each formula).
//
// `.katex-html` is one line box per top-level line (a top-level \\ is a
// `newline` span). A line is as tall as the most any of its pieces reaches
// above the baseline plus the most any reaches below, and at least its own
// strut: each top-level piece starts with KaTeX's strut, its height the
// piece's height + depth and its vertical-align -depth; the line's own is
// KaTeX_Main at line-height 1.2 (0.9155 above), reaching KaTeX_Math's
// 0.3505 below (the italic letters nearly every formula has), scaled by a
// top-level \Large…\Huge. All of it times .katex's 1.21 em; a \tag is
// positioned out of the line. Against the laid-out heights of the #194
// page's 236 display formulas, in Chromium, WebKit and Firefox, it is within
// 1.2 px (2.4 px at twice the text size); \smash, whose strut leaves out
// what its boxes still take, and a horizontal scrollbar under a formula
// wider than its column (KaTeX writes no widths) are what it misses.
const SIZES = [0, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.2, 1.44, 1.728, 2.074, 2.488];
const TOKEN = /<span class="base"><span class="strut" style="height:([\d.]+)em;(?:vertical-align:(-?[\d.]+)em;)?"><\/span>|<span class="mspace newline">|<span class="tag">|sizing reset-size6 size(7|8|9|10|11)\b/g;
const ABOVE = 0.9155, BELOW = 0.3505, KATEX_EM = 1.21;
function displayHeight(html) {
  if (!html.startsWith('<span class="katex-display') || html.includes('class="eqn-num"')) return null;
  const from = html.indexOf('<span class="katex-html"');
  if (from < 0) return null;
  let total = 0, up = 0, down = 0, strut = 1, pieces = 0;
  const endLine = () => {
    total += Math.max(up, ABOVE * strut) + Math.max(down, BELOW * strut);
    up = down = 0;
    strut = 1;
  };
  const tokens = new RegExp(TOKEN.source, "g");
  tokens.lastIndex = from;
  for (let m; (m = tokens.exec(html));) {
    if (m[3]) { strut = Math.max(strut, SIZES[m[3]]); continue; }
    if (m[0] === '<span class="tag">') break;
    if (m[0] === '<span class="mspace newline">') { endLine(); continue; }
    const height = Number(m[1]), depth = m[2] ? -Number(m[2]) : 0;
    up = Math.max(up, height - depth);
    down = Math.max(down, depth);
    pieces += 1;
  }
  if (!pieces) return null;
  endLine();
  return Math.round(total * KATEX_EM * 1e4) / 1e4;
}

// Whether this browser skips display formulas away from the view: where it
// has content-visibility, and scroll anchoring, so a formula above the view
// that comes out off its estimate moves nothing shown; and not in WebKit,
// which looks for a skipped element only as it enters the view (no margin),
// so a formula scrolled to would show blank for a frame. main.jsx marks the
// page `data-lazy-math`, which app.css's rule asks.
export const skipsFormulasAway = () => typeof CSS !== "undefined"
  && CSS.supports("content-visibility", "auto") && CSS.supports("overflow-anchor", "auto")
  && !/AppleWebKit(?!.*Chrome\/)/.test(navigator.userAgent);

// The cache: the formulas drawn most recently, by their source and mode, up
// to CACHE_CHARS of HTML in all (a long conversation's 629 formulas are
// 1.5 MB). A formula read again moves to the newest end.
const CACHE_CHARS = 6_000_000;
const cache = new Map();
let cachedChars = 0;

export function formula(tex, display = false) {
  const key = (display ? "D" : "I") + tex;
  let entry = cache.get(key);
  if (entry) {
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }
  entry = render(tex, !!display);
  cache.set(key, entry);
  cachedChars += entry.html.length;
  while (cachedChars > CACHE_CHARS && cache.size > 1) {
    const [oldKey, old] = cache.entries().next().value;
    cache.delete(oldKey);
    cachedChars -= old.html.length;
  }
  return entry;
}

// KaTeX's whole string for a formula, or null for one only an internal
// KaTeX error answers.
export const formulaHtml = (tex, display = false) => formula(tex, display).html;

// The rehype step that takes rehype-katex's place: each formula remark-math
// read (`code.math-inline`, `pre > code.math-display`, a ```math fence)
// becomes one <gamma-formula> element holding its source and mode, which the
// renderers map to shared/ui/Formula.js. It finds what rehype-katex found
// and reads the same text from it. It runs where rehype-katex ran: after
// the sanitizer (whose schema would strip the element) and after the diff
// marks (editor/mdDiff.js rehypeDiffMarks, which marks a formula whole and
// takes its markers out of its text).
export const FORMULA_TAG = "gamma-formula";

const textOf = (node) => (node.type === "text" ? node.value : (node.children || []).map(textOf).join(""));
const classesOf = (el) => (Array.isArray(el.properties?.className) ? el.properties.className : []);

const MATH_CLASSES = ["language-math", "math-display", "math-inline"];
const isMath = (el) => el.type === "element" && classesOf(el).some((c) => MATH_CLASSES.includes(c));
const formulaNode = (tex, display) => ({ type: "element", tagName: FORMULA_TAG, properties: { tex, display }, children: [] });

export function rehypeFormulas() {
  return (tree) => {
    const walk = (parent) => {
      const kids = parent.children || [];
      for (let i = 0; i < kids.length; i++) {
        const el = kids[i];
        if (el.type !== "element") continue;
        // A $$ block or a ```math fence, <pre><code class="language-math">:
        // the whole <pre> is the display formula, its text the source.
        const code = el.tagName === "pre" ? el.children?.find((c) => c.tagName === "code" && classesOf(c).includes("language-math")) : null;
        if (code) kids[i] = formulaNode(textOf(el), true);
        // $…$, <code class="language-math math-inline">; math-display alone
        // (an older remark-math) draws displayed where it stands
        else if (isMath(el)) kids[i] = formulaNode(textOf(el), classesOf(el).includes("math-display"));
        else walk(el);
      }
    };
    walk(tree);
  };
}
