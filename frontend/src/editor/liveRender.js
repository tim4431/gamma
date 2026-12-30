// Live rendering of an editor's source: what the text's language recognizes
// is drawn in place (a formula as KaTeX, a mark with its delimiters hidden, a
// heading's line in the heading's size), and a construct the selection
// reaches shows its source again (docs/dev/latex_editing.md, "Selecting and
// copying formulas"). It knows no language: the host passes one in, the note
// editor (BlockCmEditor.jsx) the notes' Markdown (noteWidgets.js
// noteMarkdown, over liveMarkdown.js), the code view (TextViewer.jsx) a
// .tex file's LaTeX (liveTex.js) or a .md file's Markdown. The editor
// carries the class `cmLive`, which the shared styles of what it draws
// hang from (app.css).
//
// liveRender(language) is the extension. A language is
// {structure, prose, widgets, extensions}:
// - structure(text): what only the whole text tells, read once per text
//   (structureField): `pieces`, the constructs that may span lines (math, a
//   fence's code card, a table); `claimed`, sorted disjoint [from, to] ranges
//   no other construct is read inside; `open(pos)`, the math being written at
//   pos, still unclosed ({from, to, inner, display}), or null; `text`; and
//   whatever else the language's prose reads.
// - prose(structure, from, to, claimed): the pieces of the whole lines
//   from…to that stay inside their lines (marks, links, line styles, list
//   markers, chips), in document offsets, none inside a claim. `claimed` is
//   the structure's claims that meet from…to, in the slice's offsets (from
//   is 0), a fresh array the prose may add its own claims to.
// - widgets: {kind: (piece) => WidgetType}, the language's objects.
// - extensions: what else its pieces read (a StateField), if anything.
//
// The structure's pieces are drawn by a StateField (liveField) over the
// whole text: a replace that hides a line break (a display formula, a code
// card) may not come from a plugin. The prose's are drawn by a ViewPlugin
// (prosePlugin) over the paragraphs on screen (proseWindows), so a caret
// move or a key in a long file reads a few paragraphs, not the file. A
// text of at most WHOLE_TEXT characters is read whole, as a note's almost
// always is (a block holds up to 200,000, and a longer one is read in
// windows as a file is); one over LIVE_MAX is not drawn at all.
//
// A piece is {type, from, to, reveal} and its type's fields:
// - math {inner, display, tex, texAt, macros}: a MathWidget drawing `tex`
//   with the KaTeX macro table `macros` ({table, key}, or none); shown, its
//   source in cmMathRaw with the raw-math aids (rawMathDecos) over `inner`,
//   the [from, to] of its TeX. KaTeX's errors are read on `tex`, whose
//   offset k is texAt + k in the text, when texAt is given, else on the
//   text of `inner`.
// - code {code, lang, caret, lines}: a code card (a press puts the caret
//   `caret` past from); shown, `lines`, the line pieces of its source.
// - object {kind, line, raw}: language.widgets[kind](piece); drawn, `line`
//   (if any) is a class for its line; shown, `raw` (if any) one for its source.
// - mark {open, close, cls, style}: the text between its `open` and `close`
//   long delimiters in `cls` (and `style`), the delimiters hidden.
// - link {words}: the [from, to] of its words, link-styled, the rest hidden.
// - line {cls, hide}: `cls` on the line `from` starts, always; drawn, the
//   [from, to] ranges of `hide` hidden.
// - marker {widget, checked, checkOffset, label}: replaced by a "bullet", a
//   "task" box (`checked`, its x `checkOffset` past from; disabled in a
//   read-only editor), an "hr" rule or a "label" (`label`, a list's 1.).
// `reveal` is when its source shows (revealed): "math" (the notes' formula
// rule), "touch" (the selection touches it, boundaries included), "line"
// (the selection touches its lines), "inside" (the selection reaches
// strictly inside), a function (state, piece) => bool of the language's, or
// null: always drawn, for a style that hides nothing. Before its rule, any
// revealSource provider that keeps the piece shows its source; the rule
// holds once a caret is placed (caretPlaced), not at the default caret a
// view is made with.
import { EditorState, Facet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { formulaHtml } from "../shared/lib/mathRender.js";
import { DRAG_MIN } from "../shared/ui/press.js";
import { escapedAt } from "./latexInput.js";
import { latexErrors, visibleLatexErrors } from "./latexLint.js";
import { CodeBlockWidget, HrWidget, MarkerWidget, TaskCheckboxWidget } from "./liveWidgets.js";

// The language liveRender draws with: the first one given.
export const liveLanguage = Facet.define({ combine: (values) => values[0] ?? null });

// A host's reason to show a construct's source whatever the selection: each
// value is {keep(state, from, to) → bool, changed(before, after) → bool}, the
// second true when a transaction changed what the first answers, so the
// decorations are built again.
export const revealSource = Facet.define();

// Dispatched by a host whose context the widgets read changed (the notes'
// labels and people): the decorations are built again.
export const refreshLive = StateEffect.define();

// A formula pressed and not yet let go ({from, to} of its span, or null):
// it stays drawn while the button is down, so a press that turns into a
// drag never re-lays the line under the pointer (formulaPress).
const holdMath = StateEffect.define();
const mathHoldField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(holdMath)) return e.value;
    return value && tr.docChanged ? null : value;
  },
});

// Whether the caret was last put by a press (CodeMirror's own, or the one
// on a note's rendered view this editor opened at). A press beside a
// formula leaves the caret at its edge, and the formula stays drawn there,
// so a drag from beside it never re-lays the line under the pointer (in
// prose with no space around its formulas, that is most presses near one).
// A key that brings the caret to the edge, or typing there, shows the
// source. A change from elsewhere (a collaborator's, the note saved in
// another view) leaves the flag as it is, and so does a selection set again
// where it already is (the caret a press handed over from a view of the
// page placed, set once more as the page opens).
const showEdge = StateEffect.define();
const pointerCaret = StateField.define({
  create: () => false,
  update(value, tr) {
    if (tr.effects.some((e) => e.is(showEdge))) return false;
    if (tr.docChanged && (tr.isUserEvent("input") || tr.isUserEvent("delete"))) return false;
    if (!tr.selection) return value;
    if (tr.isUserEvent("select.pointer")) return true;
    return tr.selection.eq(tr.startState.selection) ? value : false;
  },
});

// Whether a caret was placed. A view made with CodeMirror's default
// selection (a file opening in the code view, where no one put a caret)
// has none until a transaction sets the selection (a press, a key, Find,
// the note editor placing its caret as it opens) or the editor takes
// focus, and the selection reveals nothing until then: a file whose first
// line is a \section or a # heading opens with it drawn. A host's reason
// and a press's hold count all the same.
const placeCaret = StateEffect.define();
const caretPlaced = StateField.define({
  create: ({ selection }) => selection.ranges.length > 1 || selection.main.anchor > 0 || selection.main.head > 0,
  update: (value, tr) => value || !!tr.selection || tr.effects.some((e) => e.is(placeCaret)),
});
const placeOnFocus = EditorView.focusChangeEffect.of((state, focusing) => (focusing && !state.field(caretPlaced) ? placeCaret.of(null) : null));

// A delete that cuts into a drawn formula (Backspace at a press's caret
// beside it, Ctrl+Backspace a space after it, Delete line across the ends
// of two $$ formulas) would take a `$` the person cannot see, and every
// later formula of the paragraph would pair up with the next one: the key
// selects what it would delete instead, which shows the source of every
// formula it cuts into (an end of the selection inside each), and the next
// deletes the selection (its head at the start: Delete line takes the
// head's line). A delete that takes whole formulas goes through, and so
// does a cut, whose text is already on the clipboard. Drawn is what the
// state's decorations draw (liveField's MathWidget), not every math span:
// one in a table shown as source is source already.
const guardDrawnFormulas = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("delete") || tr.isUserEvent("delete.cut")) return tr;
  let cut = null;
  const sets = tr.startState.facet(EditorView.decorations).filter((set) => typeof set !== "function");
  tr.changes.iterChangedRanges((a, b) => {
    if (cut || a === b) return;
    for (const set of sets) {
      set.between(a, b, (from, to, deco) => {
        if (!(deco.spec.widget instanceof MathWidget) || !(a < to && b > from) || (a <= from && b >= to)) return undefined;
        cut = { a, b };
        return false;
      });
      if (cut) return;
    }
  });
  return cut ? { selection: { anchor: cut.b, head: cut.a }, effects: showEdge.of(null) } : tr;
});

// The formula the last press landed on and let go of where it went down,
// for the second press of a double-click ({view, from, to, doc, armed}):
// the first press put the caret inside, so the source now stands where the
// formula was drawn, and a source shorter than its formula (a one-line
// $$…$$) may not even reach the point pressed again. The second press
// selects the formula whole wherever it lands, ahead of everything under
// it. Every press drops the record before its own handlers run, so only
// the press just before counts.
let lastFormula = null;
let primaryDown = false; // the mouse's primary button is down
if (typeof window !== "undefined") {
  window.addEventListener("mousedown", (e) => {
    const last = lastFormula;
    lastFormula = null;
    if (e.button === 0) primaryDown = true;
    if (!last?.armed || e.button !== 0 || e.detail !== 2) return;
    if (e.target?.closest?.("button, a, input, textarea, select")) return;
    const { view } = last;
    if (!view.dom.isConnected || view.state.doc !== last.doc) return;
    e.preventDefault();
    e.stopPropagation();
    view.dispatch({ selection: { anchor: last.from, head: last.to }, userEvent: "select.pointer" });
    view.focus();
  }, true);
  const up = (e) => { if (e.type === "dragstart" || e.button === 0) primaryDown = false; };
  window.addEventListener("mouseup", up, true);
  window.addEventListener("dragstart", up, true);
}

// Whether the mouse's primary button is down: a press on a note's rendered
// view that opens its editor is still going on.
export const pointerIsDown = () => primaryDown;

// A press on a formula, drawn in the editor or in a note's rendered view that
// opened this editor at it (`s`: its math piece; x, y: the press). With
// Shift it extends the selection over the formula. Otherwise the formula
// stays drawn while the button is down: let go where it was pressed and the
// caret goes just inside, after its opener, showing the source; move
// DRAG_MIN or more and the drag selects from the formula's edge it leaves
// (its start going forward, its end going back), so the formula is selected
// whole and nothing moves under the pointer.
export function formulaPress(view, s, x, y, { shift = false } = {}) {
  if (shift) {
    const { anchor } = view.state.selection.main;
    view.dispatch({ selection: { anchor, head: anchor <= s.from ? s.to : s.from } });
    view.focus();
    return null;
  }
  view.dispatch({ selection: { anchor: s.from }, effects: holdMath.of({ from: s.from, to: s.to }), userEvent: "select.pointer" });
  view.focus();
  const record = { view, from: s.from, to: s.to, doc: view.state.doc, armed: false };
  lastFormula = record;
  let dragging = false;
  const onMove = (e) => {
    if (!(e.buttons & 1) || !view.dom.isConnected) { onUp(); return; }
    // the note changed under the press (a collaborator's edit): its
    // positions are not the formula's any more, and the drag is left there
    if (view.state.doc !== record.doc) { stop(); return; }
    if (!dragging && Math.hypot(e.clientX - x, e.clientY - y) < DRAG_MIN) return;
    dragging = true;
    const head = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
    view.dispatch({ selection: { anchor: head > s.from ? s.from : s.to, head }, effects: holdMath.of(null), userEvent: "select.pointer" });
  };
  const stop = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
  };
  const onUp = () => {
    stop();
    if (!dragging && view.dom.isConnected && view.state.field(mathHoldField, false)) {
      view.dispatch({ selection: { anchor: s.inner[0] }, effects: holdMath.of(null) });
      record.armed = true;
    }
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  return stop;
}

// The longest text drawn (in characters): a longer one (the range
// reader's Show all reads up to 16 MiB) shows its source, as every
// formula's widget and decoration would be built again at each caret move.
export const LIVE_MAX = 2 * 1024 * 1024;

// The language's reading of the text: its structure, or null with none and
// past LIVE_MAX.
const structureOf = (state) => {
  const language = state.facet(liveLanguage);
  return language && state.doc.length <= LIVE_MAX ? language.structure(state.doc.toString()) : null;
};
const structureField = StateField.define({
  create: structureOf,
  update: (value, tr) => (tr.docChanged || tr.startState.facet(liveLanguage) !== tr.state.facet(liveLanguage)
    ? structureOf(tr.state) : value),
});

// The math piece holding pos (its start included), or null.
export function mathPieceAt(state, pos) {
  const structure = state.field(structureField, false);
  return structure?.pieces.find((p) => p.type === "math" && p.from <= pos && pos < p.to) || null;
}

// The height of a line in the last view drawn live (px): what a display
// formula off screen is estimated by (MathWidget.estimatedHeight).
let lineHeight = 20;

class MathWidget extends WidgetType {
  constructor(tex, display, selected = false, macros = null, lines = 1) {
    super();
    this.tex = tex;
    this.display = display;
    this.selected = selected; // inside the selection: drawn as selected text is
    this.macros = macros;
    this.lines = lines; // the source's lines it stands in
  }
  eq(other) {
    return other.tex === this.tex && other.display === this.display && other.selected === this.selected
      && other.macros?.key === this.macros?.key;
  }
  // The same formula drawn in or out of the selection keeps its DOM: only
  // its washed look changes (a select-all and back typeset every formula of
  // the note again). Any other change is a new widget.
  updateDOM(dom) {
    if (dom.mathTex !== this.tex || dom.mathDisplay !== this.display || dom.mathMacros !== this.macros?.key) return false;
    dom.classList.toggle("cmMathSelected", this.selected);
    return true;
  }
  // A display formula not drawn yet (off screen) stands as tall as the
  // lines of its source, so a jump far down a file lands about where the
  // measure, once it is drawn, puts it.
  get estimatedHeight() { return this.display ? this.lines * lineHeight : -1; }
  toDOM(view) {
    const span = document.createElement("span");
    span.className = "cmMathWidget" + (this.display ? " cmMathDisplay" : "") + (this.selected ? " cmMathSelected" : "");
    span.mathTex = this.tex;
    span.mathDisplay = this.display;
    span.mathMacros = this.macros?.key;
    span.innerHTML = formulaHtml(this.tex, this.display, this.macros);
    span.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const s = mathPieceAt(view.state, view.posAtDOM(span));
      if (s) formulaPress(view, s, e.clientX, e.clientY, { shift: e.shiftKey });
    });
    return span;
  }
  // Default ignoreEvent() → true: CM leaves the mousedown to our listener.
}

// Whether `p`'s source shows rather than its drawing (the header's rules).
export function revealed(state, p) {
  if (!p.reveal) return false;
  for (const source of state.facet(revealSource)) if (source.keep(state, p.from, p.to)) return true;
  if (state.field(caretPlaced, false) === false) return false;
  const sel = state.selection.main;
  switch (p.reveal) {
    // A formula shows its source while the caret is in it, or at its edge
    // when a key or typing put it there (a press's caret there leaves it
    // drawn: pointerCaret), or while an end of a selection lies inside it. A
    // selection that covers a formula, or only touches its edge, keeps it
    // drawn (and drawn as selected): a drag across a line, Shift+click or
    // Ctrl+A never re-lays the line under the pointer, and its copy is the
    // source all the same. A formula pressed and not yet let go stays drawn
    // too (formulaPress).
    case "math": {
      const hold = state.field(mathHoldField, false);
      if (hold && hold.from === p.from) return false;
      const edgeShows = !state.field(pointerCaret, false);
      return sel.empty
        ? (sel.head > p.from && sel.head < p.to) || (edgeShows && (sel.head === p.from || sel.head === p.to))
        : (sel.from > p.from && sel.from < p.to) || (sel.to > p.from && sel.to < p.to);
    }
    case "touch": return sel.from <= p.to && sel.to >= p.from;
    case "line": return sel.from <= state.doc.lineAt(p.to).to && sel.to >= state.doc.lineAt(p.from).from;
    case "inside": return sel.from < p.to && sel.to > p.from;
    default: return p.reveal(state, p);
  }
}

const RAW_MATH = Decoration.mark({ class: "cmMathRaw" });
const HIDDEN = Decoration.replace({});
const LINK_TEXT = Decoration.mark({ class: "cmLinkText" });

function markerWidget(state, p) {
  if (p.widget === "task") return new TaskCheckboxWidget(p.checked, p.checkOffset, state.readOnly);
  if (p.widget === "hr") return new HrWidget();
  if (p.widget === "label") return new MarkerWidget(p.label, "cmListNum");
  return new MarkerWidget(p.label ?? "•", "cmBulletDot");
}

// The decorations of `pieces` (each drawn, or its source shown), pushed onto
// `ranges`; the math pieces shown as source are returned, for their aids.
function buildDecos(state, pieces, language, ranges) {
  const sel = state.selection.main;
  const raw = [];
  for (const p of pieces) {
    const shown = revealed(state, p);
    switch (p.type) {
      case "math":
        if (shown) {
          raw.push(p);
          ranges.push(RAW_MATH.range(p.from, p.to));
        } else {
          const selected = !sel.empty && sel.from <= p.from && sel.to >= p.to;
          const lines = p.display ? state.doc.lineAt(p.to).number - state.doc.lineAt(p.from).number + 1 : 1;
          ranges.push(Decoration.replace({ widget: new MathWidget(p.tex, p.display, selected, p.macros, lines) }).range(p.from, p.to));
        }
        break;
      case "code":
        if (shown) for (const line of p.lines) ranges.push(Decoration.line({ class: line.cls }).range(line.from));
        else ranges.push(Decoration.replace({ widget: new CodeBlockWidget(p.code, p.lang, p.caret) }).range(p.from, p.to));
        break;
      case "object":
        if (shown) {
          if (p.raw) ranges.push(Decoration.mark({ class: p.raw }).range(p.from, p.to));
        } else {
          ranges.push(Decoration.replace({ widget: language.widgets[p.kind](p) }).range(p.from, p.to));
          if (p.line) ranges.push(Decoration.line({ class: p.line }).range(state.doc.lineAt(p.from).from));
        }
        break;
      case "mark":
        if (!shown) {
          const inner = p.from + p.open, outer = p.to - p.close;
          if (p.open) ranges.push(HIDDEN.range(p.from, inner));
          ranges.push(Decoration.mark({ class: p.cls, ...(p.style ? { attributes: { style: p.style } } : {}) }).range(inner, outer));
          if (p.close) ranges.push(HIDDEN.range(outer, p.to));
        }
        break;
      case "link":
        if (!shown) {
          ranges.push(HIDDEN.range(p.from, p.words[0]));
          ranges.push(LINK_TEXT.range(p.words[0], p.words[1]));
          ranges.push(HIDDEN.range(p.words[1], p.to));
        }
        break;
      case "line":
        ranges.push(Decoration.line({ class: p.cls }).range(p.from));
        if (!shown && p.hide) for (const [from, to] of p.hide) ranges.push(HIDDEN.range(from, to));
        break;
      case "marker":
        if (!shown) ranges.push(Decoration.replace({ widget: markerWidget(state, p) }).range(p.from, p.to));
        break;
    }
  }
  return raw;
}

// VSCode-style bracket pair colorization inside raw math (each `raw` piece's
// `inner`): ( [ { colored by nesting depth (3-color cycle), the innermost
// pair enclosing the caret lifted, unmatched brackets flagged. A % comment
// is skipped to its line's end, as TeX and KaTeX read it (a % after an odd
// run of backslashes, \%, is a character).
const OPENERS = "([{", CLOSERS = ")]}";
function rawMathDecos(state, text, raw, ranges) {
  const sel = state.selection.main;
  let preview = null;
  for (const r of raw) {
    const [from, to] = r.inner;
    const stack = [], pairs = [], loose = [];
    for (let p = from; p < to; p++) {
      if (text[p] === "%" && !escapedAt(text, p)) {
        const nl = text.indexOf("\n", p);
        p = nl < 0 || nl >= to ? to : nl;
        continue;
      }
      const oi = OPENERS.indexOf(text[p]);
      if (oi >= 0) { stack.push({ p, t: oi }); continue; }
      const ci = CLOSERS.indexOf(text[p]);
      if (ci < 0) continue;
      const top = stack[stack.length - 1];
      if (top && top.t === ci) {
        stack.pop();
        pairs.push({ open: top.p, close: p, depth: stack.length });
      } else loose.push(p);
    }
    for (const s of stack) loose.push(s.p);
    let active = null;
    if (sel.empty) {
      for (const pr of pairs) {
        if (pr.open < sel.head && sel.head <= pr.close
          && (!active || pr.open > active.open)) active = pr;
      }
    }
    for (const pr of pairs) {
      const cls = `cmBk${pr.depth % 3}${pr === active ? " cmBkActive" : ""}`;
      ranges.push(Decoration.mark({ class: cls }).range(pr.open, pr.open + 1));
      ranges.push(Decoration.mark({ class: cls }).range(pr.close, pr.close + 1));
    }
    for (const p of loose) ranges.push(Decoration.mark({ class: "cmBkErr" }).range(p, p + 1));
    // KaTeX's own verdict, underlined where it points (latexLint.js), the
    // message as the hover title, on what KaTeX draws (`tex` from texAt,
    // an environment's name changed around the body; an error on the name
    // lands on the piece's own edge), else on the source. The range under
    // the caret is being typed and waits until the caret moves on.
    const at = r.texAt ?? from;
    const tex = r.texAt == null ? text.slice(from, to) : r.tex;
    const caret = sel.empty && sel.head >= from && sel.head <= to ? sel.head - at : null;
    for (const e of visibleLatexErrors(latexErrors(tex, r.display, r.macros), caret)) {
      const a = Math.max(r.from, Math.min(at + e.from, r.to)), b = Math.max(a, Math.min(at + e.to, r.to));
      if (b > a) ranges.push(Decoration.mark({ class: "cmLatexErr", attributes: { title: e.message } }).range(a, b));
    }
    if (caret != null) {
      // The preview follows the same piece as the lint, including its
      // environment wrapper and macros. A quoted Markdown formula loses
      // its quote marks when drawn, so its raw offset cannot mark a caret.
      preview = { from, to, tex: r.tex ?? tex, display: r.display, macros: r.macros,
        caret: r.tex != null && r.tex !== tex ? null : caret };
      // The \command the caret sits on lights up, like the active bracket pair.
      for (const m of text.slice(from, to).matchAll(/\\[a-zA-Z]+/g)) {
        const start = from + m.index, end = start + m[0].length;
        if (sel.head >= start && sel.head <= end) {
          ranges.push(Decoration.mark({ class: "cmMathCmdActive" }).range(start, end));
          break;
        }
      }
    }
  }
  return preview;
}

// The structure's decorations: its pieces, the math being written at an
// empty caret (raw too, its brackets lit while it is only half-written) and
// the aids of the raw math.
function structureDecos(state) {
  const language = state.facet(liveLanguage);
  const structure = state.field(structureField, false);
  if (!language || !structure) return { decorations: Decoration.none, preview: null };
  const ranges = [];
  const raw = buildDecos(state, structure.pieces, language, ranges);
  const sel = state.selection.main;
  const open = sel.empty && state.field(caretPlaced) ? structure.open(sel.head) : null;
  if (open) {
    raw.push(open);
    ranges.push(RAW_MATH.range(open.from, open.to));
  }
  const preview = rawMathDecos(state, structure.text, raw, ranges);
  return { decorations: Decoration.set(ranges, true), preview };
}

// What builds the decorations again: the text or the selection, a press's
// hold, the guard's edge, a caret placed by focus, a new configuration (the
// language, read-only), a host's refreshLive, a revealSource provider's
// change.
const rebuilds = (tr) => tr.docChanged || tr.selection || tr.reconfigured
  || tr.effects.some((e) => e.is(holdMath) || e.is(showEdge) || e.is(placeCaret) || e.is(refreshLive))
  || tr.state.facet(revealSource).some((source) => source.changed(tr.startState, tr.state));

const liveField = StateField.define({
  create: structureDecos,
  update: (deco, tr) => (rebuilds(tr) ? structureDecos(tr.state) : deco),
  provide: (f) => EditorView.decorations.from(f, (value) => value.decorations),
});

// Stable between changes to the live field, so a view can subscribe
// without having to find or parse the formula a second time.
export const mathPreview = (state) => state.field(liveField, false)?.preview ?? null;

// A text up to this long is read whole for its prose, so a short one's
// prose never waits for the viewport. A longer one (a file, or a long note:
// a block holds up to 200,000 characters) is read in windows around what
// is on screen, reaching at most REACH_LINES lines or REACH_CHARS
// characters past each visible edge for its paragraph.
const WHOLE_TEXT = 20000;
const REACH_LINES = 200;
const REACH_CHARS = 32 * 1024;

// The index of the first of `claimed` (sorted, disjoint) that ends after pos.
function firstEndingAfter(claimed, pos) {
  let lo = 0, hi = claimed.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (claimed[mid][1] > pos) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

// The claims that meet from…to, in the slice's offsets: a fresh array, as
// a language's prose adds its own claims to it.
export function windowClaims(claimed, from, to) {
  const out = [];
  for (let i = firstEndingAfter(claimed, from); i < claimed.length && claimed[i][0] < to; i++) {
    out.push([claimed[i][0] - from, claimed[i][1] - from]);
  }
  return out;
}

// Whether `line` ends a paragraph: blank, and not inside a claim (a blank
// line in a code fence or a verbatim block is the construct's own).
function isParagraphBreak(line, claimed) {
  if (/\S/.test(line.text)) return false;
  const c = claimed[firstEndingAfter(claimed, line.from)];
  return !(c && c[0] < line.from && c[1] > line.to);
}

// The windows the state's prose is read in: [{from, to}], whole lines,
// sorted and apart. A text of at most WHOLE_TEXT characters is one window;
// otherwise each visible range (`ranges`, the view's visibleRanges) grows
// to its paragraphs' breaks (isParagraphBreak, over the structure's
// claims), within the reach, and windows that meet are merged. A construct
// crossing a window's edge at the reach is read as source.
export function proseWindows(state, ranges) {
  const { doc } = state;
  const structure = state.field(structureField, false);
  if (!structure) return [];
  if (doc.length <= WHOLE_TEXT) return [{ from: 0, to: doc.length }];
  const { claimed } = structure;
  const windows = [];
  for (const r of ranges) {
    let first = doc.lineAt(r.from), last = doc.lineAt(r.to);
    for (let n = 0; n < REACH_LINES && first.from > 0 && !isParagraphBreak(first, claimed); n++) {
      const above = doc.lineAt(first.from - 1);
      if (r.from - above.from > REACH_CHARS) break;
      first = above;
    }
    for (let n = 0; n < REACH_LINES && last.to < doc.length && !isParagraphBreak(last, claimed); n++) {
      const below = doc.lineAt(last.to + 1);
      if (below.to - r.to > REACH_CHARS) break;
      last = below;
    }
    const prev = windows[windows.length - 1];
    if (prev && first.from <= prev.to + 1) prev.to = Math.max(prev.to, last.to);
    else windows.push({ from: first.from, to: last.to });
  }
  return windows;
}

// The prose's decorations over `windows`. A piece that would hide a line
// break is left out, its source shown: a plugin's decorations may not, and
// a language keeps its prose inside its lines (a development build names
// the piece that does not).
export function proseDecos(state, windows) {
  const language = state.facet(liveLanguage);
  const structure = state.field(structureField, false);
  if (!language || !structure) return Decoration.none;
  const { doc } = state, ranges = [];
  for (const w of windows) {
    for (const p of language.prose(structure, w.from, w.to, windowClaims(structure.claimed, w.from, w.to))) {
      const at = ranges.length;
      buildDecos(state, [p], language, ranges);
      for (let i = at; i < ranges.length; i++) {
        const r = ranges[i];
        if (!r.value.point || r.to <= doc.lineAt(r.from).to) continue;
        if (import.meta.env?.DEV) console.warn("liveRender: a prose piece hides a line break, its source is shown", p);
        ranges.length = at;
        break;
      }
    }
  }
  return Decoration.set(ranges, true);
}

const sameWindows = (a, b) => a.length === b.length && a.every((w, i) => w.from === b[i].from && w.to === b[i].to);

// Built again on what builds the field again, and on a scroll that brings
// other paragraphs on screen.
const prosePlugin = ViewPlugin.fromClass(class {
  constructor(view) {
    lineHeight = view.defaultLineHeight;
    this.windows = proseWindows(view.state, view.visibleRanges);
    this.decorations = proseDecos(view.state, this.windows);
  }
  update(u) {
    if (u.geometryChanged) lineHeight = u.view.defaultLineHeight;
    const rebuild = u.transactions.some(rebuilds);
    if (!rebuild && !u.viewportChanged) return;
    const windows = proseWindows(u.state, u.view.visibleRanges);
    if (!rebuild && sameWindows(windows, this.windows)) return;
    this.windows = windows;
    this.decorations = proseDecos(u.state, windows);
  }
}, { decorations: (v) => v.decorations });

// The field comes first: its widgets take precedence over the prose's
// marks, so a mark around a formula wraps the drawn formula.
const LIVE_CLASS = EditorView.editorAttributes.of({ class: "cmLive" });
export function liveRender(language) {
  return [
    liveLanguage.of(language), structureField, liveField, prosePlugin,
    mathHoldField, pointerCaret, caretPlaced, placeOnFocus, guardDrawnFormulas, LIVE_CLASS,
    language.extensions || [],
  ];
}
