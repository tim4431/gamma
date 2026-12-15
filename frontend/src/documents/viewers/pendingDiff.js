// The reader's typing in Reviewing, drawn as their suggestion while they
// type (docs/dev/documents.md "An agent's changes to the file"): the edits
// documents/pendingEdits.js finds between the text the rows are measured
// on and the text shown, drawn as a hunk's are but with no head
// (textDiff.js pendingDecorations), which comes with the save. Once per
// frame after a change, never during an input method's composition (again
// at its end, and on blur). While the rows drawn and the text they are
// measured on disagree (a save's answer and its rows cross, in either
// order) the drawing holds, mapped through the typing, until they agree or
// HOLD_MS pass, so the typing just saved never blinks out before its
// suggestion is drawn.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import { pendingDecorations } from "./textDiff.js";

const HOLD_MS = 2000;

const setPending = StateEffect.define();
// Dispatched by the view's host when what `read` answers may have changed
// with no change of the text (the rows, the version, the layout, Reviewing).
export const refreshPending = StateEffect.define();

const pendingField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) if (e.is(setPending)) return e.value;
    return tr.docChanged ? deco.map(tr.changes) : deco;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// `read()`: what to draw now, null for nothing (Editing, a read-only
// view), else `{hold, layout, edits(memo)}`, `hold` while the rows and the
// text disagree, `edits` pendingPieces' answer on the text shown, given
// the view's memo of the regions compared last time.
export function pendingDiff(read) {
  const plugin = ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.frame = 0;
      this.timer = 0;
      this.heldSince = 0;
      this.memo = new Map();
      this.again = () => this.schedule();
      view.contentDOM.addEventListener("compositionend", this.again);
      view.contentDOM.addEventListener("blur", this.again);
      this.schedule();
    }

    update(u) {
      if (u.docChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshPending)))) this.schedule();
    }

    schedule() {
      if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.run(); });
    }

    run() {
      const view = this.view;
      if (view.composing) return; // compositionend asks again
      const now = read();
      if (now?.hold) {
        const at = performance.now();
        this.heldSince ||= at;
        if (at - this.heldSince < HOLD_MS) {
          clearTimeout(this.timer);
          this.timer = setTimeout(this.again, HOLD_MS - (at - this.heldSince));
          return;
        }
      } else this.heldSince = 0;
      const deco = now ? pendingDecorations(view.state.doc, now.edits(this.memo), now.layout) : Decoration.none;
      if (!deco.size && !view.state.field(pendingField).size) return;
      view.dispatch({ effects: setPending.of(deco) });
    }

    destroy() {
      cancelAnimationFrame(this.frame);
      clearTimeout(this.timer);
      this.view.contentDOM.removeEventListener("compositionend", this.again);
      this.view.contentDOM.removeEventListener("blur", this.again);
    }
  });
  return [pendingField, plugin];
}
