// The code view's drawing of changes to a work folder's file
// (docs/dev/documents.md "Viewers", docs/dev/ai.md "Reviewing changes";
// gamma/file_changes.py): each of the page's open file changes the server
// measured on the version shown, drawn as git draws a hunk. The lines it
// added are tinted (a line decoration, `docDiffAdd`) and their changed
// words marked; above them a block widget holds the hunk's head, where the
// viewer portals its buttons (TextViewer.jsx, editor/ReviewButtons.jsx),
// and the lines it removed, struck out (`docDiffDel`), their changed words
// marked. A deletion's widget stands at its seam. A side lacking the
// final break the other has (git's rule) says so on its last line
// (fileHunks.js newlineChange, the `.diffEol` tag). One state field holds
// them, fed by `setDiff`; the server places a hunk, the client only draws
// it where it says.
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
import { changedWords, linesOf, markedLines, newlineChange } from "../fileHunks.js";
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

// The "No newline at end of file" tag, git's, on the side of a hunk that
// lacks the last line's break; no text of the file.
function eolTag() {
  const tag = document.createElement("span");
  tag.className = "diffEol";
  tag.textContent = t("↵ No newline at end of file");
  return tag;
}

// A hunk's head and the lines it removed, above the lines it added (or at
// its seam). `eq` holds while it draws the same (the same hunk's lines, the
// same flash): the store makes its change objects anew on every update, and
// a redraw keeps the DOM and the portal in its head. A flash alone changes
// the class on the DOM drawn (`updateDOM`), so a jump's flash never draws
// the head again, nor the buttons portaled into it.
class HunkWidget extends WidgetType {
  constructor(change, gone, flash, onHead) {
    super();
    this.change = change;
    this.gone = gone;
    this.flash = flash;
    this.onHead = onHead;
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
    const removed = linesOf(this.change.before);
    if (removed.length) {
      const del = document.createElement("div");
      del.className = "docDiffDel";
      for (const runs of markedLines(removed, this.gone)) {
        const row = document.createElement("div");
        row.className = "docDiffDelLine";
        for (const [piece, marked] of runs) {
          const span = document.createElement(marked ? "del" : "span");
          if (marked) span.className = "docDiffWord";
          span.textContent = piece;
          row.append(span);
        }
        if (!runs.length) row.append(document.createElement("br"));
        del.append(row);
      }
      if (newlineChange(this.change.before, this.change.after) === "added") del.lastChild?.append(eolTag());
      box.append(del);
    }
    this.onHead?.(this.change.blockId, head, null);
    return box;
  }

  destroy(dom) {
    this.onHead?.(this.change.blockId, null, dom.querySelector(".docDiffHead"));
  }

  // Presses on its buttons and its lines are its own, never the text's.
  ignoreEvent() {
    return true;
  }
}

// The tag at the end of the last added line of a hunk that took the
// file's final break away.
class EolWidget extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    return eolTag();
  }

  ignoreEvent() {
    return true;
  }
}

// Every decoration of a hunk names its key (`hunk`), so the field can keep
// the drawing of one whose new rows are not measured on the version shown.
const added = (key, lit) => Decoration.line({ class: lit ? "docDiffAdd docDiffFlash" : "docDiffAdd", hunk: key });
const word = (key) => Decoration.mark({ class: "docDiffWord", hunk: key });

// The decorations of `changes` on `doc` (a CodeMirror Text), the version
// `fileHash`: for each measured on it (`drawsOn`), its widget and its added
// lines' tint and words; one measured on another version draws nothing
// here (the field keeps what it drew of it before). Sorted, as a
// DecorationSet.
export function diffDecorations(doc, { changes = [], fileHash = "", flash = null, onHead = null } = {}) {
  const ranges = [];
  for (const change of changes) {
    if (!drawsOn(change, fileHash)) continue;
    const lines = linesOf(change.after);
    const first = Number(change.line) || 0;
    if (first < 1 || first - 1 + lines.length > doc.lines || (!lines.length && first > doc.lines + 1)) continue; // never doc.line() past the text
    const key = change.blockId;
    const { gone, came } = changedWords(linesOf(change.before).join("\n"), lines.join("\n"));
    const lit = key === flash;
    const atEnd = first > doc.lines;
    ranges.push(Decoration.widget({ widget: new HunkWidget(change, gone, lit, onHead), block: true, side: atEnd ? 1 : -1, hunk: key })
      .range(atEnd ? doc.length : doc.line(first).from));
    const tint = added(key, lit);
    for (let k = 0; k < lines.length; k++) ranges.push(tint.range(doc.line(first + k).from));
    const start = lines.length ? doc.line(first).from : 0;
    const mark = word(key);
    for (const [from, to] of came) ranges.push(mark.range(start + from, start + to));
    if (lines.length && newlineChange(change.before, change.after) === "removed") {
      ranges.push(Decoration.widget({ widget: new EolWidget(), side: 1, hunk: key }).range(doc.line(first + lines.length - 1).to));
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
