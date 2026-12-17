// The widgets the live renderer (liveRender.js) draws for Markdown's own
// constructs, in any editor: a closed fence's code card, a list bullet, a
// task's box and a rule. A press on one puts the caret just inside it, which
// shows its source. The notes' own objects (chips, pictures, tables) are
// noteWidgets.js's.
import { WidgetType } from "@codemirror/view";
import { codeHighlightReady, highlightCode, loadCodeHighlight, makeCopyButton } from "./codeHighlight.js";

// Clicking a rendered widget drops the caret just inside it, which un-renders
// the span (the caret now touches it) so the source is editable in place.
export function placeCaretInside(view, node, offsetFromStart) {
  const pos = view.posAtDOM(node);
  view.dispatch({ selection: { anchor: pos + offsetFromStart } });
  view.focus();
}

// "- [ ] " task marker → a real checkbox; clicking it flips the char in the
// source (which autosaves through the normal onChange path).
export class TaskCheckboxWidget extends WidgetType {
  constructor(checked, checkOffset) {
    super();
    this.checked = checked;
    this.checkOffset = checkOffset;
  }
  eq(other) { return other.checked === this.checked && other.checkOffset === this.checkOffset; }
  toDOM(view) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "mdTaskCheckbox";
    input.checked = this.checked;
    input.addEventListener("mousedown", (e) => e.preventDefault());
    input.addEventListener("click", (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(input) + this.checkOffset;
      view.dispatch({ changes: { from: pos, to: pos + 1, insert: this.checked ? " " : "x" } });
    });
    return input;
  }
}

export class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM(view) {
    const span = document.createElement("span");
    span.className = "cmBulletDot";
    span.textContent = "•";
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      placeCaretInside(view, span, 1);
    });
    return span;
  }
}

// A closed ``` fence the caret isn't touching renders as a highlighted code
// card (same in-place idiom as math). Clicking drops the caret at the start
// of the code so the fence expands back to source.
export class CodeBlockWidget extends WidgetType {
  constructor(code, lang, caretOffset) {
    super();
    this.code = code;
    this.lang = lang;
    this.caretOffset = caretOffset;
  }
  eq(other) { return other.code === this.code && other.lang === this.lang; }
  toDOM(view) {
    const span = document.createElement("span");
    span.className = "cmCodeWidget";
    const pre = document.createElement("pre");
    const codeEl = document.createElement("code");
    codeEl.className = "hljs";
    codeEl.innerHTML = highlightCode(this.code, this.lang);
    // drawn before the highlighter is in: coloured in place once it lands (the
    // card's size stays, and CodeMirror ignores changes inside a widget)
    if (this.lang && !codeHighlightReady()) {
      loadCodeHighlight().then(() => { codeEl.innerHTML = highlightCode(this.code, this.lang); }, () => {});
    }
    pre.appendChild(codeEl);
    if (this.lang) {
      const badge = document.createElement("span");
      badge.className = "codeLangBadge";
      badge.textContent = this.lang;
      span.appendChild(badge);
    }
    span.appendChild(makeCopyButton(() => this.code));
    span.appendChild(pre);
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      placeCaretInside(view, span, this.caretOffset);
    });
    return span;
  }
}

export class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM(view) {
    const span = document.createElement("span");
    span.className = "cmHrLine";
    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      placeCaretInside(view, span, 0);
    });
    return span;
  }
}
