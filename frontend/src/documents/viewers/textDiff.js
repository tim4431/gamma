// The code view's drawing of an agent's changes to a work folder's file
// (docs/dev/documents.md "Viewers", docs/dev/ai.md "Reviewing changes";
// gamma/file_changes.py): each of the page's open file changes the server
// measured on the version shown, drawn as git draws a hunk. The lines it
// added are tinted (a line decoration, `docDiffAdd`) and their changed
// words marked; above them a block widget holds the hunk's head, where the
// viewer portals its buttons (TextViewer.jsx, editor/ReviewButtons.jsx),
// and the lines it removed, struck out (`docDiffDel`), their changed words
// marked. A deletion's widget stands at its seam. One state field holds
// them, fed by `setDiff` and rebuilt from what it was last fed whenever the
// text changes; the server places a hunk, the client only draws it where
// it says. No React here: tests/textDiff.test.mjs runs it in node.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { changedWords, linesOf, markedLines } from "../fileHunks.js";

// {changes, fileHash, flash, onHead}: the page's open file changes
// (chat/noteReview.js's, type "file": {blockId, line, hash, before, after}),
// the stem of the file the view shows, the key of the one a jump landed on,
// and `onHead(key, el, was)`, told of each hunk's head as its widget is
// drawn (`el`) and goes (null, `was` the element that goes).
export const setDiff = StateEffect.define();

const NOTHING = Object.freeze({ changes: [], fileHash: "", flash: null, onHead: null });

// Whether a change is drawn on the version `fileHash` of the file: the one
// the server measured it on (its `line` is that version's). The field draws
// by it, and the viewer's jump lands by it.
export const drawsOn = (change, fileHash) => !!fileHash && change.hash === fileHash;

// A hunk's head and the lines it removed, above the lines it added (or at
// its seam). `eq` holds while it draws the same (the same hunk's lines, the
// same flash): the store makes its change objects anew on every update, and
// a redraw keeps the DOM and the portal in its head.
class HunkWidget extends WidgetType {
  constructor(change, gone, flash, onHead) {
    super();
    this.change = change;
    this.gone = gone;
    this.flash = flash;
    this.onHead = onHead;
  }

  eq(other) {
    const a = other.change, b = this.change;
    return a.blockId === b.blockId && a.before === b.before && a.after === b.after && other.flash === this.flash
      && other.onHead === this.onHead;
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

const ADDED = Decoration.line({ class: "docDiffAdd" });
const ADDED_FLASH = Decoration.line({ class: "docDiffAdd docDiffFlash" });
const WORD = Decoration.mark({ class: "docDiffWord" });

// The decorations of `changes` on `doc` (a CodeMirror Text), the version
// `fileHash`: for each measured on it (`drawsOn`), its widget and its added
// lines' tint and words; one measured on another version draws nothing
// until the server measures it again. Sorted, as a DecorationSet.
export function diffDecorations(doc, { changes = [], fileHash = "", flash = null, onHead = null } = {}) {
  const ranges = [];
  for (const change of changes) {
    if (!drawsOn(change, fileHash)) continue;
    const added = linesOf(change.after);
    const first = Number(change.line) || 0;
    if (first < 1 || first - 1 + added.length > doc.lines || (!added.length && first > doc.lines + 1)) continue; // never doc.line() past the text
    const { gone, came } = changedWords(linesOf(change.before).join("\n"), added.join("\n"));
    const lit = change.blockId === flash;
    const atEnd = first > doc.lines;
    ranges.push(Decoration.widget({ widget: new HunkWidget(change, gone, lit, onHead), block: true, side: atEnd ? 1 : -1 })
      .range(atEnd ? doc.length : doc.line(first).from));
    for (let k = 0; k < added.length; k++) ranges.push((lit ? ADDED_FLASH : ADDED).range(doc.line(first + k).from));
    const start = added.length ? doc.line(first).from : 0;
    for (const [from, to] of came) ranges.push(WORD.range(start + from, start + to));
  }
  return Decoration.set(ranges, true);
}

// The field: {input, deco}, `input` what setDiff last said.
export const diffField = StateField.define({
  create: () => ({ input: NOTHING, deco: Decoration.none }),
  update(value, tr) {
    let input = value.input;
    for (const e of tr.effects) if (e.is(setDiff)) input = e.value || NOTHING;
    if (input === value.input && !tr.docChanged) return value;
    return { input, deco: diffDecorations(tr.state.doc, input) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.deco),
});
