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
// Line by line (`layout` "unified", documents/diffLayout.js), a hunk is
// drawn as git draws it: the lines that came tinted green (`docDiffAdd`),
// the words that changed in them marked, and above each run of them the
// lines they replaced, tinted red in rows of their own, the words that
// went struck (fileHunks.js lineSides).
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
import { barred, endTag, gitOrder, inlineEdit, lineSides, linesOf, shown } from "../fileHunks.js";
import { t } from "../../shared/i18n/i18n.js";
import { onBase } from "./textEdit.js";

// {changes, fileHash, flash, onHead, layout, base?, local?}: the page's open file
// changes (chat/noteReview.js's, type "file": {blockId, line, hash, before,
// after}), the stem of the file version the view shows, the jump that
// landed on one (`{key, nonce}`), and `onHead(key, el, was)`, told of each hunk's
// head as its widget is drawn (`el`) and goes (null, `was` the element that
// goes); while typing is not saved, `base` the text of that version (a
// CodeMirror Text) and `local` the typing since (a ChangeSet from `base`
// to the view's text); `layout` "inline" (the default) or "unified".
export const setDiff = StateEffect.define();

const NOTHING = Object.freeze({ changes: [], fileHash: "", flash: null, onHead: null, layout: "inline" });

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
  if (typeof text !== "string") return oldRows(text);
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

// Line by line, the lines a run of new ones replaced (lineSides' `old`
// rows of kind "del"), as a block's DOM: each its own row on the red tint,
// the words that went struck, an empty one a blank so the row shows; all
// its text written as fileHunks.js `shown` writes what went. The old
// side's last row, when it lacked the final break, ends in its tag (`eol`).
function oldRows(rows) {
  const box = document.createElement("div");
  box.className = "docDiffRows old";
  for (const { runs, eol } of rows) {
    const row = document.createElement("div");
    row.className = "docDiffRow del";
    if (!runs.length) {
      const blank = document.createElement("del");
      blank.className = "diffDel diffBlank";
      blank.textContent = "\u00a0";
      row.append(blank);
    }
    for (const [text, marked] of runs) {
      const run = document.createElement(marked ? "del" : "span");
      if (marked) run.className = "diffDel";
      run.textContent = shown(text);
      row.append(run);
    }
    if (eol) row.append(eolTag(eol));
    box.append(row);
  }
  return box;
}

// What a block of rows draws, to tell two apart: the text that went, or
// line by line its rows and their marks.
const rowsSig = (rows) => (typeof rows === "string" ? rows
  : rows.map(({ runs, eol }) => runs.map(([text, marked]) => (marked ? "\u0001" : "\u0002") + text).join("") + (eol ? `\u0003${eol}` : "")).join("\n"));

// A jump's flash on the parts of the hunk it landed on (`flash`
// {key, nonce}): null on any other, else its classes. Two animation names
// take turns from one jump to the next (`flashB`), so a jump to the hunk
// still flashing starts its flash again: a class that stays would not.
const flashOf = (flash, key) => (flash?.key === key ? (flash.nonce % 2 ? "docDiffFlash flashB" : "docDiffFlash") : null);

// Set the flash classes `flash` (flashOf's) on a part's DOM.
function flashDOM(dom, flash) {
  dom.classList.toggle("docDiffFlash", !!flash);
  dom.classList.toggle("flashB", !!flash?.includes("flashB"));
}

// A hunk's head, above its first line (past the last line, after it), and
// the whole lines that went at that seam (`rows`, fileHunks.js inlineEdit).
// `eq` holds while it draws the same (the same hunk's lines, the same
// flash): the store makes its change objects anew on every update, and a
// redraw keeps the DOM and the portal in its head. A flash alone changes
// the classes on the DOM drawn (`updateDOM`), so a jump's flash never draws
// the head again, nor the buttons portaled into it.
class HunkWidget extends WidgetType {
  constructor(change, flash, onHead, rows, layout = "inline") {
    super();
    this.change = change;
    this.flash = flash;
    this.onHead = onHead;
    this.rows = rows;
    this.layout = layout;
  }

  sameHunk(other) {
    const a = other.change, b = this.change;
    return a.blockId === b.blockId && a.before === b.before && a.after === b.after && other.onHead === this.onHead
      && other.layout === this.layout;
  }

  eq(other) {
    return this.sameHunk(other) && other.flash === this.flash;
  }

  updateDOM(dom, view, from) {
    if (!from || !this.sameHunk(from)) return false;
    flashDOM(dom, this.flash);
    return true;
  }

  toDOM() {
    const box = document.createElement("div");
    box.className = "docDiffHunk";
    flashDOM(box, this.flash);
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
// between the lines of the text (line by line, `oldRows`), flashed with
// the hunk.
class RowsWidget extends WidgetType {
  constructor(text, flash) {
    super();
    this.text = text;
    this.sig = rowsSig(text);
    this.flash = flash;
  }

  eq(other) {
    return other.sig === this.sig && other.flash === this.flash;
  }

  updateDOM(dom, view, from) {
    if (!from || from.sig !== this.sig) return false;
    flashDOM(dom, this.flash);
    return true;
  }

  toDOM() {
    const rows = struckRows(this.text);
    flashDOM(rows, this.flash);
    return rows;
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
const rowsAt = (key, text, flash, side = -1) => Decoration.widget({ widget: new RowsWidget(text, flash), block: true, side, hunk: key });
const lit = (key, flash) => Decoration.line({ class: flash, hunk: key });
const added = (key) => Decoration.line({ class: "docDiffAdd", hunk: key });

// A hunk's inline edit, once per record: the store keeps its objects
// between updates of other things (a flash, the typing), and a redraw
// reads them again.
const edits = new WeakMap(), sides = new WeakMap();
function editOf(change) {
  let edit = edits.get(change);
  if (!edit) edits.set(change, edit = inlineEdit(change.before, change.after));
  return edit;
}
function sidesOf(change) {
  let side = sides.get(change);
  if (!side) sides.set(change, side = lineSides(editOf(change)));
  return side;
}

// A hunk line by line, from its two sides (`sides`, lineSides'): its head,
// with the lines that went before its first line (`change` null: no head,
// those lines a row widget of their own); each other run of lines that
// went above the line it stands before (an index of the new side; past
// its last, after it); the lines that came tinted, their changed words
// marked. `tagOld`: the old side lacked the final break, its last row says
// so, as git's diff does.
function unifiedRanges(ranges, doc, change, sides, { key, first, start, atEnd, lights, onHead, tagOld = false }) {
  const { old, now } = sides;
  const last = tagOld ? old[old.length - 1] : null;
  // Each run of lines that went, at the new-side index it stands before.
  const groups = [];
  for (const { side, row, at } of gitOrder(sides)) {
    if (side !== "old" || row.kind !== "del") continue;
    const shownRow = row === last ? { ...row, eol: "del" } : row;
    if (groups.at(-1)?.at === at) groups.at(-1).rows.push(shownRow);
    else groups.push({ at, rows: [shownRow] });
  }
  if (change) {
    const headRows = groups[0]?.at === 0 ? groups.shift().rows : null;
    ranges.push(Decoration.widget({ widget: new HunkWidget(change, lights, onHead, headRows, "unified"), block: true, side: atEnd ? 1 : -1, hunk: key })
      .range(start));
  }
  for (const { at, rows } of groups) {
    const past = first + at > doc.lines;
    ranges.push(Decoration.widget({ widget: new RowsWidget(rows, lights), block: true, side: past ? 1 : -1, hunk: key })
      .range(past ? doc.length : doc.line(first + at).from));
  }
  for (const row of now) {
    if (row.kind !== "ins" || first + row.at > doc.lines) continue;
    const line = doc.line(first + row.at);
    ranges.push(added(key).range(line.from));
    let at = line.from;
    for (const [text, marked] of row.runs) {
      if (marked && text) ranges.push(came(key).range(at, Math.min(at + text.length, line.to)));
      at += text.length;
    }
  }
}
// Lines that went as unified's removed rows (a RowsWidget's rows).
const removedRows = (text) => linesOf(text).map((line) => ({ kind: "del", runs: [[line, false]] }));

// The decorations of `changes` on `doc` (a CodeMirror Text), the version
// `fileHash`: for each measured on it (`drawsOn`), its head and its inline
// edit; while a jump's flash is on it, its head, its struck rows and its
// lines flashed as one band (a pure deletion's head and rows alone: the
// line after it is not the hunk's). One measured on another version draws
// nothing here (the field keeps what it drew of it before). Sorted, as a
// DecorationSet.
export function diffDecorations(doc, { changes = [], fileHash = "", flash = null, onHead = null, layout = "inline" } = {}) {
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
    const lights = flashOf(flash, key);
    const tag = endTag(pieces, change.before, change.after);
    const tagOld = layout === "unified" && tag?.kind === "del"; // on the old side's last row
    if (layout === "unified") unifiedRanges(ranges, doc, change, sidesOf(change), { key, first, start, atEnd, lights, onHead, tagOld });
    // The rows that went at the hunk's seam go with its head; past the last
    // line, all that went does.
    const seam = pieces[0]?.kind === "del" ? pieces[0] : null;
    const headRows = atEnd ? (seam?.text || "") : seam?.rows || "";
    if (layout !== "unified") {
      ranges.push(Decoration.widget({ widget: new HunkWidget(change, lights, onHead, headRows), block: true, side: atEnd ? 1 : -1, hunk: key })
        .range(start));
    }
    if (layout !== "unified" && !atEnd) pieceRanges(ranges, doc, pieces, start, key, lights, seam);
    if (lights) {
      const band = lit(key, lights);
      for (let k = 0; k < lines.length; k++) ranges.push(band.range(doc.line(first + k).from));
    }
    if (tag && !tagOld) {
      const end = doc.lineAt(Math.min(start + tag.at, doc.length)).to;
      ranges.push(Decoration.widget({ widget: new EolWidget(tag.kind), side: 1, hunk: key }).range(end));
    }
  }
  return Decoration.set(ranges, true);
}

// An inline edit's pieces from `start` in `doc`: what came marked, a bar
// where it shows nothing, what went struck in its line or as rows of their
// own (but the `seam`'s, which its head holds; `unified`, as removed rows).
function pieceRanges(ranges, doc, pieces, start, key, lights, seam = null, unified = false) {
  for (const piece of pieces) {
    const from = Math.min(start + piece.at, doc.length); // the last line's own break, where the file has none
    if (piece.kind === "del") {
      const rows = unified && piece.rows ? removedRows(piece.rows) : piece.rows;
      if (rows && piece !== seam) ranges.push(rowsAt(key, rows, lights, from < doc.length || doc.lineAt(from).from === from ? -1 : 1).range(from));
      if (piece.rest) ranges.push(went(key, piece.rest).range(from));
    } else if (piece.kind === "ins") {
      const to = Math.min(from + piece.text.length, doc.length);
      if (barred(piece)) ranges.push(bar(key).range(from));
      if (to > from) ranges.push(came(key).range(from, to));
    }
  }
}

// The reader's typing not saved yet (documents/pendingEdits.js
// pendingPieces' edits, on `doc`), drawn as a hunk is in `layout` but with
// no head, which comes with the save, keyed `live:n`: the jumps, the
// counts and `hunkAt` read the hunks' field alone (pendingDiff.js holds
// this set). What went inside the reader's own suggestion is not in an
// `own` edit's pieces, so its old lines cannot be rebuilt: line by line,
// such an edit is drawn in its lines, those that changed tinted, as its
// suggestion is once saved.
export function pendingDecorations(doc, edits, layout = "inline") {
  const ranges = [];
  edits.forEach((edit, n) => {
    const key = `live:${n}`;
    if (layout !== "unified") pieceRanges(ranges, doc, edit.pieces, edit.from, key, null);
    else if (!edit.own) {
      unifiedRanges(ranges, doc, null, lineSides(edit.pieces), { key, first: edit.line, start: edit.from, atEnd: false, lights: null, onHead: null });
    } else {
      pieceRanges(ranges, doc, edit.pieces, edit.from, key, null, null, true);
      for (const row of lineSides(edit.pieces).now) {
        if (row.kind === "ins" && edit.line + row.at <= doc.lines) ranges.push(added(key).range(doc.line(edit.line + row.at).from));
      }
    }
  });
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

// The field: {input, deco}, `input` what setDiff last said. It brings the
// scroll handler that places a hunk a jump lands on (`revealHunk`).
export const diffField = StateField.define({
  create: () => ({ input: NOTHING, deco: Decoration.none }),
  update(value, tr) {
    let input = value.input;
    for (const e of tr.effects) if (e.is(setDiff)) input = e.value || NOTHING;
    const mapped = tr.docChanged ? value.deco.map(tr.changes) : value.deco;
    if (input === value.input) return tr.docChanged ? { input, deco: mapped } : value;
    // A hunk kept from another version is drawn in the layout it was: on
    // a switch of layout it waits for the versions to agree instead.
    return { input, deco: redrawDiff(tr.state.doc, input, input.layout === value.input.layout ? mapped : Decoration.none) };
  },
  provide: (field) => [EditorView.decorations.from(field, (value) => value.deco), EditorView.scrollHandler.of(placeHunk)],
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

// The hunks drawn in `state`, in the order they stand: {key, at}, `at` the
// offset of each one's head.
function hunkPositions(state) {
  const out = [];
  state.field(diffField, false)?.deco.between(0, state.doc.length, (from, to, value) => {
    if (value.spec.widget instanceof HunkWidget) out.push({ key: value.spec.hunk, at: from });
  });
  return out;
}

// The hunk drawn in `state` that holds the offset `pos` (from its head to
// the end of its last line), or "".
export function hunkHolding(state, pos) {
  const doc = state.doc;
  let held = "";
  for (const { key, at } of hunkPositions(state)) {
    if (at > pos) break;
    const lines = linesOf(widgetAt(state, key, at)?.change.after || "").length;
    const end = lines ? doc.line(Math.min(doc.lineAt(at).number + lines - 1, doc.lines)).to : at;
    if (pos <= end) held = key;
  }
  return held;
}

// The head widget of the hunk `key` drawn at `at`.
function widgetAt(state, key, at) {
  let widget = null;
  state.field(diffField, false)?.deco.between(at, at, (from, to, value) => {
    if (value.spec.hunk === key && value.spec.widget instanceof HunkWidget) { widget = value.spec.widget; return false; }
    return undefined;
  });
  return widget;
}

// The hunk a jump asked to show, by view, until the scroll it started is
// placed (`placeHunk`).
const reveals = new WeakMap();

// A jump to the hunk `key`, wherever the typing or a new version moved it:
// the caret put at its start (the view's focus left where it is, so a key
// press on the strip that asked steps again), and the view scrolled so the
// whole hunk shows (`placeHunk`). False while it is not drawn.
export function revealHunk(view, key) {
  const at = hunkAt(view.state, key);
  if (at == null) return false;
  reveals.set(view, { key, at });
  view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "start" }) });
  return true;
}

// Where a jump puts its hunk, once CodeMirror has drawn and measured it
// (an `EditorView.scrollHandler`; any other scroll is CodeMirror's own).
// Its top is its head, found among the parts of its first line's block (a
// line's block holds the widgets above it, another hunk's seam rows among
// them), its bottom its last line, or its head and rows for a deletion.
// One that shows whole stays where it is; one that fits stands a third
// down the pane, raised as far as its bottom needs; a taller one stands
// with its head MARGIN below the top, its buttons in view. Unwrapped, the
// start of what changed is scrolled into view sideways too, once measured
// (a scroll handler may not read the layout CodeMirror keeps).
const MARGIN = 32;
function placeHunk(view, range) {
  const asked = reveals.get(view);
  reveals.delete(view);
  if (!asked || range.head !== asked.at || hunkAt(view.state, asked.key) !== asked.at) return false;
  const { key, at } = asked;
  const doc = view.state.doc;
  const block = view.lineBlockAt(at);
  const head = (Array.isArray(block.type) ? block.type : [block]).find((b) => b.widget instanceof HunkWidget && b.widget.change.blockId === key);
  if (!head) return false;
  const lines = linesOf(head.widget.change.after).length;
  const bottom = lines ? view.lineBlockAt(doc.line(Math.min(doc.lineAt(at).number + lines - 1, doc.lines)).from).bottom : head.bottom;
  const scroller = view.scrollDOM;
  const box = scroller.getBoundingClientRect();
  const origin = view.documentTop - box.top + scroller.scrollTop; // the document's top in the scroller
  const top = origin + head.top, end = origin + bottom, pane = scroller.clientHeight;
  if (top < scroller.scrollTop || end > scroller.scrollTop + pane) {
    const fits = end - top + 2 * MARGIN <= pane;
    scroller.scrollTop = top - (fits ? Math.max(MARGIN, Math.min(pane / 3, pane - (end - top) - MARGIN)) : MARGIN);
  }
  const first = view.lineWrapping ? null : firstMark(view.state, key, at);
  if (first != null) {
    view.requestMeasure({
      read: (v) => ({ coords: v.coordsAtPos(first), gutter: v.dom.querySelector(".cm-gutters")?.getBoundingClientRect().right,
        box: v.scrollDOM.getBoundingClientRect() }),
      write: ({ coords, gutter = box.left, box: now }, v) => {
        if (coords && (coords.left < gutter || coords.right > now.right)) v.scrollDOM.scrollLeft += coords.left - gutter - MARGIN;
      },
    });
  }
  return true;
}

// The offset of the first thing the hunk `key` drawn at `at` marks in the
// text (what came, what went inside a line; not a line's tint or flash),
// or null.
function firstMark(state, key, at) {
  let first = null;
  state.field(diffField, false)?.deco.between(at, state.doc.length, (from, to, value) => {
    if (value.spec.hunk !== key) return value.spec.widget instanceof HunkWidget && from > at ? false : undefined;
    if (value.spec.widget instanceof HunkWidget || value.spec.widget instanceof RowsWidget || /\bdocDiff(Flash|Add)\b/.test(value.spec.class || "")) return undefined;
    first = from;
    return false;
  });
  return first;
}
