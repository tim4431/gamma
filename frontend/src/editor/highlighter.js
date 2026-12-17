// The fence highlighter codeHighlight.js loads on first use, one chunk:
// highlight.js's lib/common (its ~37 mainstream languages) and its LaTeX
// (alias tex), which lib/common leaves out. Free of the DOM, so the node
// tests load it (tests/highlighter.test.mjs).
import hljs from "highlight.js/lib/common";
import latex from "highlight.js/lib/languages/latex";
import { escapeHtml } from "../shared/lib/format.js";

hljs.registerLanguage("latex", latex);

// HTML for a fence's code: hljs token spans when the first word of its info
// string names a language or an alias highlight.js knows, escaped plain
// text otherwise (no auto-detection — wrong guesses look worse than no
// colors, and Obsidian/GitHub behave the same way).
export function highlightFence(code, lang) {
  const language = (lang || "").split(/\s/)[0].toLowerCase();
  if (language && hljs.getLanguage(language)) {
    try {
      return hljs.highlight(code, { language, ignoreIllegals: true }).value;
    } catch (_) { /* fall through to plain */ }
  }
  return escapeHtml(code);
}
