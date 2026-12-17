// The code view's drawing of changes to a work folder's file
// (docs/dev/documents.md "Viewers", docs/dev/ai.md "Reviewing changes";
// gamma/file_hunks.py): each of the page's open file changes the server
// measured on the version shown, drawn in the text as Overleaf draws a
// tracked change (fileHunks.js inlineEdit). What came is marked where it
// is (`diffIns`), a bar where it shows nothing but a line. What went
// stands struck at the place it went: whole lines as rows of their own
// between the lines of the text (a block widget, so the gutter's numbers
// stay with their lines), what went inside a line inline in it, a line
// break in it a "↵" (`diffDel`). No line is tinted. Above the hunk a
// block widget holds its head, where the viewer portals its buttons
// (useCodeReview.jsx, editor/ReviewButtons.jsx), and the rows that went at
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
// set, the person's typing): the decorations, and each hunk's extent (its
// lines) beside them, are mapped through every change, never rebuilt from
// line numbers that no longer hold. What
// `setDiff` says next is drawn anew for the hunks measured on the version
// shown; one measured on another version (the text and the rows reach the
// view apart) keeps its mapped drawing until rows measured on the version
// shown arrive, and one no longer said goes. While the person's typing is
// not saved, the version shown is the one the typing started from
// (`base`), the hunks drawn on it and mapped through the typing (`local`).
// No React here: tests/textDiff.test.mjs runs it in node.
import { EditorSelection, MapMode, RangeSet, RangeValue, StateEffect, StateField } from "@codemirror/state";
import { BlockType, Decoration, EditorView, WidgetType } from "@codemirror/view";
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

  // CodeMirror compares (`eq`, `updateDOM`) only widgets of one class.
  sameHunk(other) {
    const a = other.change, b = this.change;
    return a.blockId === b.blockId && a.before === b.before && a.after === b.after && other.onHead === this.onHead
      && other.layout === this.layout;
  }

  eq(other) {
    return this.sameHunk(other) && other.flash === this.flash;
  }

  updateDOM(dom, view, from) {
    if (!this.sameHunk(from)) return false;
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

// The head of the typing not saved yet (pendingDecorations), drawn as a
// hunk's and its buttons portaled the same way (`onHead`, keyed `live:n`).
// Its text changes with each key, so it stays the same widget while it is
// the same edit's head in the same layout: the DOM and the buttons in it
// stay, and only the rows it holds are drawn again. It carries the edit's
// record ({before, after, line}) for a press while the drawing holds.
class PendingHeadWidget extends HunkWidget {
  constructor(key, { before, after, line }, onHead, rows, layout) {
    super({ blockId: key, before, after, line }, null, onHead, rows, layout);
    this.sig = rows ? rowsSig(rows) : "";
  }

  sameHunk(other) {
    return other.change.blockId === this.change.blockId && other.onHead === this.onHead && other.layout === this.layout;
  }

  eq(other) {
    return this.sameHunk(other) && other.sig === this.sig;
  }

  updateDOM(dom, view, from) {
    if (!this.sameHunk(from)) return false;
    if (from.sig !== this.sig) {
      dom.querySelector(":scope > .docDiffRows")?.remove();
      if (this.rows) dom.append(struckRows(this.rows));
    }
    return true;
  }

  toDOM() {
    const box = super.toDOM();
    box.classList.add("pending");
    return box;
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
    if (from.sig !== this.sig) return false;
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

// A drawn hunk's lines, its first line's start to its last line's end,
// kept beside its decorations and mapped with them, so a line split or
// joined in it, or a version that adds one, still leaves it the lines it
// holds. Both sides -1, as CodeMirror's own line ranges (BlockWrapper): a
// line begun after its last line stays out of it, and an extent whose
// text all goes stays, empty. At its end its break (`HunkBreak`), which
// CodeMirror drops with the line break after it (MapMode.TrackAfter; at
// the file's end there is none to go). Its sides are 1, so what is typed
// at it goes before it and it stays before that line break: once the
// extent's text all went, the hunk's lines run from the extent to its
// break, the empty line left and what was typed or put back there (a word
// and its typos fixed, a line more, the text back by Undo or a paste), as
// is a line begun after its last line before its text went. An extent
// whose break went had its lines deleted (or, its text gone, the line
// after joined onto it), and the line that took their place is not its
// own, unless it is the hunk's own text, whole, at its head again: lines
// deleted with their break and put back (Undo, a paste) bring no break
// back, so drawnHeads ends them by the hunk's count of lines (a letter
// typed in them ends it at its head again, until the save draws it
// anew). A pure deletion holds no line and has neither.
class HunkExtent extends RangeValue {
  constructor(key) {
    super();
    this.key = key;
  }

  eq(other) {
    return other.constructor === this.constructor && other.key === this.key;
  }
}
HunkExtent.prototype.startSide = HunkExtent.prototype.endSide = -1;
class HunkBreak extends HunkExtent {}
HunkBreak.prototype.startSide = HunkBreak.prototype.endSide = 1;
HunkBreak.prototype.mapMode = MapMode.TrackAfter;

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

// A hunk line by line, from its two sides (`sides`, lineSides'): its head
// (`head(rows)` its widget), with the lines that went before its first
// line (`head` null: no head, those lines a row widget of their own); each other run of lines that
// went above the line it stands before (an index of the new side; past
// its last, after it); the lines that came tinted, their changed words
// marked. `tagOld`: the old side lacked the final break, its last row says
// so, as git's diff does.
function unifiedRanges(ranges, doc, head, sides, { key, first, start, atEnd, lights, tagOld = false }) {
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
  if (head) {
    const headRows = groups[0]?.at === 0 ? groups.shift().rows : null;
    ranges.push(Decoration.widget({ widget: head(headRows), block: true, side: atEnd ? 1 : -1, hunk: key }).range(start));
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
// DecorationSet; where `extents` is given, each hunk drawn with lines
// pushes its extent and its break onto it (`HunkExtent`, `HunkBreak`).
export function diffDecorations(doc, { changes = [], fileHash = "", flash = null, onHead = null, layout = "inline" } = {}, extents = null) {
  const ranges = [];
  for (const change of changes) {
    if (!drawsOn(change, fileHash)) continue;
    const lines = linesOf(change.after);
    const first = Number(change.line) || 0;
    if (first < 1 || first - 1 + lines.length > doc.lines || (!lines.length && first > doc.lines + 1)) continue; // never doc.line() past the text
    const key = change.blockId;
    const atEnd = first > doc.lines;
    const start = atEnd ? doc.length : doc.line(first).from;
    if (lines.length) {
      const last = doc.line(first + lines.length - 1).to;
      extents?.push(new HunkExtent(key).range(start, last), new HunkBreak(key).range(last));
    }
    const pieces = editOf(change);
    const lights = flashOf(flash, key);
    const tag = endTag(pieces, change.before, change.after);
    const tagOld = layout === "unified" && tag?.kind === "del"; // on the old side's last row
    const head = (rows) => new HunkWidget(change, lights, onHead, rows, layout);
    if (layout === "unified") unifiedRanges(ranges, doc, head, sidesOf(change), { key, first, start, atEnd, lights, tagOld });
    else inlineRanges(ranges, doc, head, pieces, { key, start, atEnd, lights });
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

// A hunk in the text from `start`: its head (`head(rows)` its widget, null
// for none), holding the rows that went at its seam (past the last line,
// all that went, and nothing else is drawn), then its pieces.
function inlineRanges(ranges, doc, head, pieces, { key, start, atEnd = false, lights = null }) {
  const seam = head && pieces[0]?.kind === "del" ? pieces[0] : null;
  if (head) ranges.push(Decoration.widget({ widget: head(atEnd ? seam?.text || "" : seam?.rows || ""), block: true, side: atEnd ? 1 : -1, hunk: key }).range(start));
  if (!atEnd) pieceRanges(ranges, doc, pieces, start, key, lights, seam);
}

// The keys of the typing's heads, `live:n` (pendingDecorations).
export const LIVE = "live:";

// The reader's typing not saved yet (documents/pendingEdits.js
// pendingPieces' edits, on `doc`), drawn as a hunk is in `layout`, keyed
// `live:n` (pendingDiff.js holds this set, apart from the saved hunks'
// field; drawnHeads reads both). Each has a head of its own (`PendingHeadWidget`, its
// buttons portaled through `onHead`) but one inside the reader's own open
// suggestion (`own`), whose head is already there. What went inside that
// suggestion is not in an `own` edit's pieces, so its old lines cannot be
// rebuilt: line by line, such an edit is drawn in its lines, those that
// changed tinted, as its suggestion is once saved.
export function pendingDecorations(doc, edits, layout = "inline", onHead = null) {
  const ranges = [];
  edits.forEach((edit, n) => {
    const key = `${LIVE}${n}`;
    const head = edit.own ? null : (rows) => new PendingHeadWidget(key, edit, onHead, rows, layout);
    if (layout !== "unified") inlineRanges(ranges, doc, head, edit.pieces, { key, start: edit.from });
    else if (!edit.own) {
      unifiedRanges(ranges, doc, head, lineSides(edit.pieces), { key, first: edit.line, start: edit.from, atEnd: false, lights: null });
    } else {
      pieceRanges(ranges, doc, edit.pieces, edit.from, key, null, null, true);
      for (const row of lineSides(edit.pieces).now) {
        if (row.kind === "ins" && edit.line + row.at <= doc.lines) ranges.push(added(key).range(doc.line(edit.line + row.at).from));
      }
    }
  });
  return Decoration.set(ranges, true);
}

// What the field draws for `input` on `doc`, `was` its drawing before
// ({deco, extents}), mapped onto `doc`: the hunks measured on the version
// shown drawn anew (on `input.base` and mapped through `input.local` while
// typing is not saved), the others as they were drawn, if they were (a
// layer of their own under the new drawing); their extents beside them,
// drawn, mapped and kept alike.
function redrawDiff(doc, input, was) {
  const base = onBase(doc, input);
  const spans = [];
  let deco = diffDecorations(base, input, spans), extents = RangeSet.of(spans, true);
  if (base !== doc) {
    deco = deco.map(input.local);
    extents = extents.map(input.local);
  }
  const keep = new Set(input.changes.filter((c) => !drawsOn(c, input.fileHash)).map((c) => c.blockId));
  if (!keep.size) return { deco, extents };
  return {
    deco: RangeSet.join([deco, was.deco.update({ filter: (from, to, value) => keep.has(value.spec.hunk) })]),
    extents: RangeSet.join([extents, was.extents.update({ filter: (from, to, value) => keep.has(value.key) })]),
  };
}

const BLANK = { deco: Decoration.none, extents: RangeSet.empty };

// The field: {input, deco, extents}, `input` what setDiff last said,
// `extents` the drawn hunks' (`HunkExtent`, `HunkBreak`), mapped as
// `deco` is.
export const diffField = StateField.define({
  create: () => ({ input: NOTHING, ...BLANK }),
  update(value, tr) {
    let input = value.input;
    for (const e of tr.effects) if (e.is(setDiff)) input = e.value || NOTHING;
    const mapped = tr.docChanged ? { deco: value.deco.map(tr.changes), extents: value.extents.map(tr.changes) } : value;
    if (input === value.input) return tr.docChanged ? { input, ...mapped } : value;
    // A hunk kept from another version is drawn in the layout it was: on
    // a switch of layout it waits for the versions to agree instead.
    return { input, ...redrawDiff(tr.state.doc, input, input.layout === value.input.layout ? mapped : BLANK) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.deco),
});

// The heads drawn in `state`, in the order they stand: the saved hunks'
// (`diffField`) and those of the typing not saved yet (`pending`,
// pendingDiff.js pendingSet), each `{key, at, end, pending, after, widget,
// set}`: `at` its head's offset (its first line's start), `end` the end of
// its last line (a saved hunk's the line holding its mapped extent's end,
// or, the extent empty, its break; its head once its lines all went: the
// extent empty, its break gone, unless its own text stands whole at its
// head again, put back, when its count of lines ends it; the typing's,
// redrawn from the text shown, by its count of lines; a pure deletion's
// its head), `after` drawn past the last line, `set` the decorations it
// was read from. The steps, the count and the caret's hunk all read these,
// never the store's line numbers.
export function drawnHeads(state, pending = Decoration.none) {
  const doc = state.doc;
  const field = state.field(diffField, false) || BLANK;
  const extents = new Map(), breaks = new Map();
  field.extents.between(0, doc.length, (from, to, value) => {
    if (value instanceof HunkBreak) breaks.set(value.key, from);
    else extents.set(value.key, [from, to]);
  });
  const heads = [];
  const read = (set, isPending) => set.between(0, doc.length, (from, to, value) => {
    const widget = value.spec.widget;
    if (!(widget instanceof HunkWidget)) return;
    const key = value.spec.hunk, extent = extents.get(key);
    const lines = linesOf(widget.change.after);
    const count = lines.length ? doc.line(Math.min(doc.lineAt(from).number + lines.length - 1, doc.lines)).to : from;
    const end = !extent ? count
      : extent[0] < extent[1] ? doc.lineAt(extent[1]).to
      : breaks.has(key) ? doc.lineAt(breaks.get(key)).to
      : doc.sliceString(from, count) === lines.join("\n") ? count : from;
    heads.push({ key, at: from, end, pending: isPending, after: value.spec.side > 0, widget, set });
  });
  read(field.deco, false);
  read(pending, true);
  return heads.sort((a, b) => a.at - b.at);
}

// The key of the head in `heads` (drawnHeads') that holds the offset `pos`
// (from its head to the end of its last line), or "".
export function hunkHolding(heads, pos) {
  let held = "";
  for (const { key, at, end } of heads) {
    if (at > pos) break;
    if (pos <= end) held = key;
  }
  return held;
}

// The first and last offsets the head's hunk marks in the text (what came,
// what went inside a line; not a line's tint or flash), null for one drawn
// as rows alone.
function marked(head) {
  let first = null, last = null;
  head.set.between(head.at, head.end, (from, to, value) => {
    if (value.spec.hunk !== head.key || value.spec.widget instanceof HunkWidget || value.spec.widget instanceof RowsWidget
      || /\bdocDiff(Flash|Add)\b/.test(value.spec.class || "")) return;
    first ??= from;
    last = Math.max(last ?? to, to);
  });
  return { first, last };
}

// The top of the text line holding `pos` in the height map (a line's block
// also holds the block widgets above it).
function textTop(view, pos) {
  const block = view.lineBlockAt(pos);
  return Array.isArray(block.type)
    ? (block.type.find((b) => b.type === BlockType.Text && b.from <= pos && pos <= b.to)?.top ?? block.top) : block.top;
}

// A jump to a head (drawnHeads'): the caret on the first thing it marks
// (the view's focus left where it is, so a key press on the strip that
// asked steps again), and the view scrolled by CodeMirror itself
// (`EditorView.scrollIntoView`) over the hunk from there to its end. A
// hunk shown whole with its head stays where it is; another lands with its
// head `room` under the top: half what the pane leaves around it, at most
// a quarter of the pane, at least two lines. CodeMirror resolves no offset
// to a block widget, so the head above the hunk's first line is kept in
// view by the margin: the head's height (the height map's where the view
// has drawn it, else a line for its bar and one per row it holds) and what
// stands between it and the range's start. Unwrapped, the range starts at the first mark and
// ends in the last line at its column, so a change far along its line is
// scrolled to sideways; wrapped, it starts at the line's start (the rows
// above the first mark are then lines too). A head too tall for the pane
// (a long deletion's rows) goes to the top, under the line before it.
export function revealHead(view, head) {
  const { doc } = view.state;
  const { first, last } = marked(head);
  const caret = first ?? head.at;
  const end = Math.max(caret, last ?? head.end);
  const from = view.lineWrapping ? doc.lineAt(caret).from : caret;
  const tail = doc.lineAt(end);
  const to = view.lineWrapping || tail.from <= from ? end : Math.min(tail.to, tail.from + from - doc.lineAt(from).from);
  const block = view.lineBlockAt(head.at);
  const { viewport } = view;
  // by its key: the height map keeps the widget it first drew while a
  // redraw's is `eq` to it
  const drawn = head.at >= viewport.from && head.at <= viewport.to && Array.isArray(block.type)
    ? block.type.find((b) => b.widget instanceof HunkWidget && b.widget.change.blockId === head.key) : null;
  const rows = head.widget.rows;
  const line = view.defaultLineHeight;
  const height = drawn?.height || (1 + (!rows ? 0 : typeof rows === "string" ? linesOf(rows).length : rows.length)) * line;
  // the hunk from its head's top to its end, against the part of the
  // document in view (the height map's coordinates)
  const above = head.after ? 0 : textTop(view, from) - (drawn ? drawn.top : textTop(view, head.at) - height);
  const top = textTop(view, from) - above;
  const bottom = view.lineBlockAt(end).bottom + (head.after ? height : 0);
  const pane = view.scrollDOM.clientHeight;
  const seen = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
  const room = Math.max(2 * line, Math.min(pane / 4, (pane - (bottom - top)) / 2));
  const range = EditorSelection.range(to, from);
  let scroll;
  if (top >= seen && bottom <= seen + pane) scroll = EditorView.scrollIntoView(range, { y: "nearest", yMargin: 0, xMargin: 2 * line });
  else if (above + 2 * line <= pane) scroll = EditorView.scrollIntoView(range, { y: "start", yMargin: above + room, xMargin: 2 * line });
  else if (head.at) scroll = EditorView.scrollIntoView(view.lineWrapping ? head.at - 1 : doc.lineAt(head.at - 1).from, { y: "start" });
  view.dispatch({ selection: { anchor: caret }, effects: scroll || [] });
  if (!scroll) view.scrollDOM.scrollTop = 0;
}
