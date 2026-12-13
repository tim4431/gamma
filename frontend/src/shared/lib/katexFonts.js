// KaTeX's fonts (katex.min.css, imported by shared/styles/app.css) are
// declared with font-display: block: a glyph stays invisible until its font
// has loaded, and the browser fetches each face only when a formula on screen
// first needs it. A formula that is the first in its view (a comment's
// popover, the LaTeX preview, the chat) would therefore appear piece by
// piece: its box, fraction rules and radicals (CSS and SVG) at once, then its
// glyphs as the faces arrive one after another, over about 100 ms even from
// the browser's cache. Two measures, both installed by main.jsx as soon as
// the styles are in (docs/dev/latex_editing.md):
//
// - warmKatexFonts asks for the faces most formulas use once, at startup, so
//   they load beside the app's own code and are in before the first formula
//   shows. About 130 KB of woff2, once per browser: the files are cached.
// - holdMathForFonts keeps a formula whose faces are still loading invisible
//   until they are in, so whatever the timing (a face outside the warmed
//   set, a thread opened at startup over a slow link) it draws whole.
const FACES = [
  "16px KaTeX_Main", "italic 16px KaTeX_Main", "bold 16px KaTeX_Main",
  "italic 16px KaTeX_Math",
  "16px KaTeX_Size1", "16px KaTeX_Size2", "16px KaTeX_Size3", "16px KaTeX_Size4",
  "16px KaTeX_AMS",
];

let loading = null;

// The faces' loads, started once; a face that fails is left for the first
// formula that needs it to fetch.
export function warmKatexFonts() {
  if (loading || typeof document === "undefined" || !document.fonts?.load) return loading;
  loading = Promise.all(FACES.map((face) => document.fonts.load(face).catch(() => null)));
  facesLoading(); // dates the loads just started: a stalled one holds nothing past its 3 s
  return loading;
}

// How long a formula is held at most: font-display: block's own block
// period, after which the browser draws a face's text in a fallback anyway.
const HOLD_MS = 3000;

// A KaTeX face -> when it was first found loading.
const loadingSince = new WeakMap();

// Whether a KaTeX face is in its block period: loading, for less than
// HOLD_MS since it was first found loading (the warmed faces as they are
// asked for, the rest at the first formula that needs them). One loading
// longer (a stalled fetch) is drawn in a fallback anyway, so it holds no
// formula.
const facesLoading = () => {
  const now = Date.now();
  let loading = false;
  for (const face of document.fonts) {
    if (face.status !== "loading" || !face.family.startsWith("KaTeX_")) continue;
    if (!loadingSince.has(face)) loadingSince.set(face, now);
    if (now - loadingSince.get(face) < HOLD_MS) loading = true;
  }
  return loading;
};

// A formula added to the page or given a new source (a `.katex`,
// shared/ui/Formula.js's in a note, a chat reply or a comment, or the
// editor's in-place widget and the preview's) is caught in a mutation
// callback: a microtask after the change, before the frame paints. A layout
// forced there makes the browser ask for the faces the formula needs, whose
// status turns "loading" at once (Chromium, Firefox and WebKit set it as the
// load starts). While any KaTeX face is in its block period, the new
// formulas are marked `data-fonts="loading"`, which app.css hides. Each
// frame checks again: the marks all come off once no face is, and each
// formula's at the latest HOLD_MS after it was marked. React and CodeMirror
// leave the attribute alone: neither set it. A display formula the browser
// skipped while it was away from the view (app.css .mathLazy) is laid out,
// and asks for its faces, only as it comes near: the same check runs then,
// when its contentvisibilityautostatechange says it is no longer skipped.
export function holdMathForFonts() {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined" || !document.fonts || !document.body) return;
  const held = new Map(); // formula -> when its hold ends
  const settle = () => {
    const loading = facesLoading(), now = Date.now();
    for (const [el, until] of held) {
      if (loading && now < until) continue;
      el.removeAttribute("data-fonts");
      held.delete(el);
    }
    if (held.size) requestAnimationFrame(settle);
  };
  const hold = (formulas) => {
    const idle = !held.size, until = Date.now() + HOLD_MS;
    for (const el of formulas) {
      el.setAttribute("data-fonts", "loading");
      held.set(el, until);
    }
    if (idle) requestAnimationFrame(settle);
  };
  const check = (formulas) => {
    if (!formulas.length) return;
    formulas[0].getBoundingClientRect(); // the layout that starts the loads
    if (facesLoading()) hold(formulas);
  };
  const observer = new MutationObserver((records) => {
    const formulas = [];
    for (const record of records) {
      // an inline formula (shared/ui/Formula.js) is the .katex itself: a new
      // source replaces its children, so it is the record's target
      if (record.addedNodes.length && record.target.classList?.contains("katex")) formulas.push(record.target);
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.classList.contains("katex")) formulas.push(node);
        else if (node.firstElementChild) formulas.push(...node.querySelectorAll(".katex"));
      }
    }
    check(formulas);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("contentvisibilityautostatechange", (e) => {
    if (!e.skipped && e.target.classList?.contains("mathLazy")) check([...e.target.querySelectorAll(".katex")]);
  }, true);
}
