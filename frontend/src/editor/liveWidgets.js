// The widgets the live renderer (liveRender.js) draws for a language's list
// and block constructs, in any editor: a closed fence's code card, a list
// bullet, a task's box, a rule and a list label (a LaTeX enumerate's 1.,
// (a), i.). A press on one puts the caret just inside it, which shows its
// source. The notes' own objects (chips, pictures, tables) are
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
// source (which autosaves through the normal onChange path). In a read-only
// editor (a file shown read-only) the box is disabled and a click changes
// nothing: CodeMirror's readOnly does not stop a dispatch.
export class TaskCheckboxWidget extends WidgetType {
  constructor(checked, checkOffset, readOnly = false) {
    super();
    this.checked = checked;
    this.checkOffset = checkOffset;
    this.readOnly = readOnly;
  }
  eq(other) { return other.checked === this.checked && other.checkOffset === this.checkOffset && other.readOnly === this.readOnly; }
  toDOM(view) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "mdTaskCheckbox";
    input.checked = this.checked;
    input.disabled = this.readOnly;
    input.addEventListener("mousedown", (e) => e.preventDefault());
    input.addEventListener("click", (e) => {
      e.preventDefault();
      if (view.state.readOnly) return;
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

// A list item's label in its marker's place (a LaTeX enumerate's 1., (a),
// i., A.), in tabular figures as the notes' numbers are.
export class MarkerWidget extends WidgetType {
  constructor(label) {
    super();
    this.label = label;
  }
  eq(other) { return other.label === this.label; }
  toDOM(view) {
    const span = document.createElement("span");
    span.className = "cmListNum";
    span.textContent = this.label;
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
