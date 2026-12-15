// The code view's drawing of changes to a work folder's file
// (docs/dev/documents.md "Viewers", docs/dev/ai.md "Reviewing changes";
// gamma/file_changes.py): each of the page's open file changes the server
// measured on the version shown, drawn in the text as Overleaf draws a
// tracked change (fileHunks.js inlineEdit). What came is marked where it
// is (`diffIns`), a bar where it shows nothing but a line. What went
// stands struck at the place it went: whole lines as rows of their own
// between the lines of the text (a block widget, so the gutter's numbers
// stay with their lines), what went inside a line inline in it, a line
// break in it a "↵" (`diffDel`). No line is tinted. Above the hunk a
// block widget holds its head, where the viewer portals its buttons
// (TextViewer.jsx, editor/ReviewButtons.jsx), and the rows that went at
// its seam, so a hunk's buttons stand over its own rows where two hunks
// meet. A side lacking the final break the other has (git's rule) says so
// at the end of its last line (fileHunks.js endTag, the `.diffEol` tag,
// struck when the old side lacked it). Nothing drawn but what came is text
// of the file, and none of it takes a press. One state field holds them,
// fed by `setDiff`; the server places a hunk, the client only draws it
// where it says.
//
// The text changes under the drawing (a new version applied as a change
// set, the person's typing): the decorations are mapped through every
// change, never rebuilt from line numbers that no longer hold. What
// `setDiff` says next is drawn anew for the hunks measured on the version
// shown; one measured on another version (the text and the rows reach the
// view apart) keeps its mapped drawing until rows measured on the version
// shown arrive, and one no longer said goes. While the person's typing is
// not saved, the version shown is the one the typing started from
// (`base`), the hunks drawn on it and mapped through the typing (`local`).
// No React here: tests/textDiff.test.mjs runs it in node.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { barred, endTag, inlineEdit, linesOf, shown } from "../fileHunks.js";
import { t } from "../../shared/i18n/i18n.js";
import { onBase } from "./textEdit.js";

// {changes, fileHash, flash, onHead, base?, local?}: the page's open file
// changes (chat/noteReview.js's, type "file": {blockId, line, hash, before,
// after}), the stem of the file version the view shows, the key of the
// one a jump landed on, and `onHead(key, el, was)`, told of each hunk's
// head as its widget is drawn (`el`) and goes (null, `was` the element that
// goes); while typing is not saved, `base` the text of that version (a
// CodeMirror Text) and `local` the typing since (a ChangeSet from `base`
// to the view's text).
export const setDiff = StateEffect.define();

const NOTHING = Object.freeze({ changes: [], fileHash: "", flash: null, onHead: null });

// Whether a change is drawn on the version `fileHash` of the file: the one
// the server measured it on (its `line` is that version's). The field draws
// by it, and the viewer's jump lands by it.
export const drawsOn = (change, fileHash) => !!fileHash && change.hash === fileHash;

// The "No newline at end of file" tag, git's, after the last line of a
// hunk one side of which lacks the last line's break: struck (`del`) when
// the old side lacked it, marked as come (`ins`) when the version shown
// does; no text of the file.
function eolTag(kind) {
  const tag = document.createElement("span");
  tag.className = `diffEol ${kind}`;
  tag.textContent = t("↵ No newline at end of file");
  return tag;
}

// Rows of struck lines that went, as a block's DOM: each line its own row,
// an empty one a struck blank so the row shows.
function struckRows(text) {
  const box = document.createElement("div");
  box.className = "docDiffRows";
  for (const line of linesOf(text)) {
    const row = document.createElement("div");
    row.className = "docDiffRow";
    const del = document.createElement("del");
    del.className = line ? "diffDel" : "diffDel diffBlank";
    del.textContent = line ? shown(line) : "\u00a0";
    row.append(del);
    box.append(row);
  }
  return box;
}

// A hunk's head, above its first line (past the last line, after it), and
// the whole lines that went at that seam (`rows`, fileHunks.js inlineEdit).
// `eq` holds while it draws the same (the same hunk's lines, the same
// flash): the store makes its change objects anew on every update, and a
// redraw keeps the DOM and the portal in its head. A flash alone changes
// the class on the DOM drawn (`updateDOM`), so a jump's flash never draws
// the head again, nor the buttons portaled into it.
class HunkWidget extends WidgetType {
  constructor(change, flash, onHead, rows) {
    super();
    this.change = change;
    this.flash = flash;
    this.onHead = onHead;
    this.rows = rows;
  }

  sameHunk(other) {
    const a = other.change, b = this.change;
    return a.blockId === b.blockId && a.before === b.before && a.after === b.after && other.onHead === this.onHead;
  }

  eq(other) {
    return this.sameHunk(other) && other.flash === this.flash;
  }

  updateDOM(dom, view, from) {
    if (!from || !this.sameHunk(from)) return false;
    dom.classList.toggle("docDiffFlash", !!this.flash);
    return true;
  }

  toDOM() {
    const box = document.createElement("div");
    box.className = `docDiffHunk${this.flash ? " docDiffFlash" : ""}`;
    box.setAttribute("data-hunk", this.change.blockId);
    const head = document.createElement("div");
    head.className = "docDiffHead";
    box.append(head);
    if (this.rows) box.append(struckRows(this.rows));
    this.onHead?.(this.change.blockId, head, null);
    return box;
  }

  destroy(dom) {
    this.onHead?.(this.change.blockId, null, dom.querySelector(".docDiffHead"));
  }

  // Presses on its buttons and its rows are its own, never the text's.
  ignoreEvent() {
    return true;
  }
}

// Whole lines that went inside a hunk, below its first line: struck rows
// between the lines of the text.
class RowsWidget extends WidgetType {
  constructor(text) {
    super();
    this.text = text;
  }

  eq(other) {
    return other.text === this.text;
  }

  toDOM() {
    return struckRows(this.text);
  }

  ignoreEvent() {
    return true;
  }
}

// What went inside a line, struck where it went, on one row (a line break
// in it a "↵", fileHunks.js shown). No text of the file: never selected or
// copied with it (viewers.css, textMarks.js inCode), and a press on it is
// its own, so the caret never lands by the struck letters' coordinates.
class DelWidget extends WidgetType {
  constructor(text) {
    super();
    this.text = text;
  }

  eq(other) {
    return other.text === this.text;
  }

  toDOM() {
    const del = document.createElement("del");
    del.className = "diffDel";
    del.textContent = shown(this.text);
    return del;
  }

  ignoreEvent() {
    return true;
  }
}

// The bar where an insertion that shows nothing but a line came (an empty
// line, a line split in two).
class InsBarWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const bar = document.createElement("span");
    bar.className = "diffBar";
    return bar;
  }

  ignoreEvent() {
    return true;
  }
}

// The tag after the last line of a hunk one side of which lacks the final
// line break.
class EolWidget extends WidgetType {
  constructor(kind) {
    super();
    this.kind = kind;
  }

  eq(other) {
    return other.kind === this.kind;
  }

  toDOM() {
    return eolTag(this.kind);
  }

  ignoreEvent() {
    return true;
  }
}

// Every decoration of a hunk names its key (`hunk`), so the field can keep
// the drawing of one whose new rows are not measured on the version shown.
// At one place what went stands before the bar of what came, both before
// the text there and the caret.
const came = (key) => Decoration.mark({ class: "diffIns", hunk: key });
const went = (key, text) => Decoration.widget({ widget: new DelWidget(text), side: -2, hunk: key });
const bar = (key) => Decoration.widget({ widget: new InsBarWidget(), side: -1, hunk: key });
const rowsAt = (key, text) => Decoration.widget({ widget: new RowsWidget(text), block: true, side: -1, hunk: key });
const lit = (key) => Decoration.line({ class: "docDiffFlash", hunk: key });

// A hunk's inline edit, once per record: the store keeps its objects
// between updates of other things (a flash, the typing), and a redraw
// reads them again.
const edits = new WeakMap();
function editOf(change) {
  let edit = edits.get(change);
  if (!edit) edits.set(change, edit = inlineEdit(change.before, change.after));
  return edit;
}

// The decorations of `changes` on `doc` (a CodeMirror Text), the version
// `fileHash`: for each measured on it (`drawsOn`), its head and its inline
// edit; while a jump's flash is on it, its lines ringed. One measured on
// another version draws nothing here (the field keeps what it drew of it
// before). Sorted, as a DecorationSet.
export function diffDecorations(doc, { changes = [], fileHash = "", flash = null, onHead = null } = {}) {
  const ranges = [];
  for (const change of changes) {
    if (!drawsOn(change, fileHash)) continue;
    const lines = linesOf(change.after);
    const first = Number(change.line) || 0;
    if (first < 1 || first - 1 + lines.length > doc.lines || (!lines.length && first > doc.lines + 1)) continue; // never doc.line() past the text
    const key = change.blockId;
    const atEnd = first > doc.lines;
    const start = atEnd ? doc.length : doc.line(first).from;
    const pieces = editOf(change);
    // The rows that went at the hunk's seam go with its head; past the last
    // line, all that went does.
    const seam = pieces[0]?.kind === "del" ? pieces[0] : null;
    const headRows = atEnd ? (seam?.text || "") : seam?.rows || "";
    ranges.push(Decoration.widget({ widget: new HunkWidget(change, key === flash, onHead, headRows), block: true, side: atEnd ? 1 : -1, hunk: key })
      .range(start));
    for (const piece of pieces) {
      const from = Math.min(start + piece.at, doc.length); // the last line's own break, where the file has none
      if (piece.kind === "del") {
        if (atEnd) continue;
        if (piece.rows && piece !== seam) ranges.push(rowsAt(key, piece.rows).range(from));
        if (piece.rest) ranges.push(went(key, piece.rest).range(from));
      } else if (piece.kind === "ins") {
        const to = Math.min(from + piece.text.length, doc.length);
        if (barred(piece)) ranges.push(bar(key).range(from));
        if (to > from) ranges.push(came(key).range(from, to));
      }
    }
    if (key === flash) {
      const ring = lit(key);
      if (lines.length) for (let k = 0; k < lines.length; k++) ranges.push(ring.range(doc.line(first + k).from));
      else if (!atEnd) ranges.push(ring.range(start));
    }
    const tag = endTag(pieces, change.before, change.after);
    if (tag) {
      const end = doc.lineAt(Math.min(start + tag.at, doc.length)).to;
      ranges.push(Decoration.widget({ widget: new EolWidget(tag.kind), side: 1, hunk: key }).range(end));
    }
  }
  return Decoration.set(ranges, true);
}

// The ranges of `set` whose decorations belong to the hunks `keys`.
function rangesOf(set, keys, end) {
  const out = [];
  if (!keys.size) return out;
  set.between(0, end, (from, to, value) => {
    if (keys.has(value.spec.hunk)) out.push(value.range(from, to));
  });
  return out;
}

// What the field draws for `input` on `doc`, `was` its drawing before,
// mapped onto `doc`: the hunks measured on the version shown drawn anew
// (on `input.base` and mapped through `input.local` while typing is not
// saved), the others as they were drawn, if they were.
export function redrawDiff(doc, input, was = Decoration.none) {
  const base = onBase(doc, input);
  let deco = diffDecorations(base, input);
  if (base !== doc) deco = deco.map(input.local);
  const keep = new Set(input.changes.filter((c) => !drawsOn(c, input.fileHash)).map((c) => c.blockId));
  const kept = rangesOf(was, keep, doc.length);
  return kept.length ? deco.update({ add: kept, sort: true }) : deco;
}

// The field: {input, deco}, `input` what setDiff last said.
export const diffField = StateField.define({
  create: () => ({ input: NOTHING, deco: Decoration.none }),
  update(value, tr) {
    let input = value.input;
    for (const e of tr.effects) if (e.is(setDiff)) input = e.value || NOTHING;
    const mapped = tr.docChanged ? value.deco.map(tr.changes) : value.deco;
    if (input === value.input) return tr.docChanged ? { input, deco: mapped } : value;
    return { input, deco: redrawDiff(tr.state.doc, input, mapped) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.deco),
});

// Where the hunk `key` is drawn in `state` (its widget's offset), null
// while it is not: the viewer's jump lands there, wherever the typing or a
// new version moved it.
export function hunkAt(state, key) {
  let at = null;
  state.field(diffField, false)?.deco.between(0, state.doc.length, (from, to, value) => {
    if (value.spec.hunk === key && value.spec.widget instanceof HunkWidget) { at = from; return false; }
    return undefined;
  });
  return at;
}
