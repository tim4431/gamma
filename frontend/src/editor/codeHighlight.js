// Fenced ``` code as shown: the highlighter (highlighter.js: highlight.js's
// lib/common and its LaTeX, escaped plain text for unknown or missing
// languages) and the code card's copy button (shared by the editor widget
// and the rendered view). The fence scanner is fences.js.
//
// The highlighter loads on first use, a chunk of its own off the first screen
// (docs/dev/frontend-refactor.md "Lazy boundaries"), as Mermaid and the
// citation engine do: a fence that names a language asks for it, shows as
// plain text meanwhile (the unknown language's fallback) and colours in
// place once it lands — the React consumers re-render through
// useCodeHighlightReady, the editor's code card refills its own code. App
// preloads it with a deep-linked page's tree and once the library is idle.
// A failed load is not kept: the next fence asks again.
import { useSyncExternalStore } from "react";
import { escapeHtml } from "../shared/lib/format.js";
import { copyText } from "../shared/lib/clipboard.js";

let highlightFence = null;
let pending = null;
const listeners = new Set();
export function loadCodeHighlight() {
  pending ||= import("./highlighter.js").then((m) => {
    highlightFence = m.highlightFence;
    for (const listener of listeners) listener();
  }, (err) => { pending = null; throw err; });
  return pending;
}
export const preloadCodeHighlight = () => { loadCodeHighlight().catch(() => {}); };
export const codeHighlightReady = () => highlightFence !== null;
const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
// Whether the highlighter is in, for a memo that should colour once it is.
export const useCodeHighlightReady = () => useSyncExternalStore(subscribe, codeHighlightReady);

// HTML for a code string (highlighter.js highlightFence), escaped plain text
// while the highlighter is still on its way.
export function highlightCode(code, lang) {
  if (highlightFence) return highlightFence(code, lang);
  if (lang) preloadCodeHighlight();
  return escapeHtml(code);
}

// Inline SVGs (the CodeMirror widget is vanilla DOM — React icons can't be
// used there, so both consumers share these).
const COPY_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

// The code card's copy button: copies getText(), flashes a check for a beat.
// stopPropagation on mousedown/click — in the editor widget the card's own
// mousedown places the caret inside, and copying must not enter edit mode.
export function makeCopyButton(getText) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "uiClose codeCopyBtn";
  btn.title = "Copy code";
  btn.innerHTML = COPY_SVG;
  btn.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    copyText(getText());
    btn.innerHTML = CHECK_SVG;
    setTimeout(() => { btn.innerHTML = COPY_SVG; }, 1200);
  });
  return btn;
}
