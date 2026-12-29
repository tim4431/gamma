// The reader's typing in Reviewing, drawn as their suggestion while they
// type (docs/dev/documents.md "An agent's changes to the file"): the edits
// documents/pendingEdits.js finds between the text the rows are measured
// on and the text shown, drawn as a hunk's are, each with a head of its
// own and its buttons (textDiff.js pendingDecorations; the reader's typing
// inside their own suggestion has that one's head). Once per
// frame after a change, never during an input method's composition (again
// at its end, and on blur). While the rows drawn and the text they are
// measured on disagree (a save's answer and its rows cross, in either
// order) the drawing holds, mapped through the typing, until they agree or
// HOLD_MS pass, so the typing just saved never blinks out before its
// suggestion is drawn; each new disagreement (another `hold`) holds afresh. Asked again with no change of the text (the rows
// came, the layout), it draws in a microtask, before the page is painted:
// the saved head that replaces a pending one is never painted beside it.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";
import { diffField, drawnHeads, pendingDecorations } from "./textDiff.js";

const HOLD_MS = 2000;

// What is drawn of the typing (the plugin's, and a test's).
export const setPending = StateEffect.define();
// Dispatched by the view's host when what `read` answers may have changed
// with no change of the text (the rows, the version, the layout, Reviewing).
export const refreshPending = StateEffect.define();
const asked = (u) => u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshPending)));

const pendingField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) if (e.is(setPending)) return e.value;
    return tr.docChanged ? deco.map(tr.changes) : deco;
  },
  provide: (field) => EditorView.decorations.from(field),
});

// What is drawn of the typing now.
export const pendingSet = (state) => state.field(pendingField, false) || Decoration.none;

// The heads drawn in `state`: the saved hunks' and the typing's
// (textDiff.js drawnHeads).
export const headsIn = (state) => drawnHeads(state, pendingSet(state));

// The live renderer's reason to show a construct's source (editor/liveRender.js
// revealSource): a hunk touches it, saved or typed, through its lines (its
// extent), its head, its struck rows or what came and went inside its
// lines. A drawn formula would hide them (a replaced range hides every
// other decoration in it), and what went is TeX, so the hunk reads as the
// change it is. The typing's drawing has no extents: what it draws on a
// construct's lines touches it (a new line's mark that ends where they
// start does not), so the line typed on re-lays at the first key, not when
// the save turns the typing into a saved hunk.
export const hunkReveal = {
  keep(state, from, to) {
    const field = state.field(diffField, false);
    let hit = false;
    const touch = () => { hit = true; return false; };
    for (const set of [field?.extents, field?.deco]) {
      if (set?.size) set.between(from, to, touch);
      if (hit) return true;
    }
    const typing = pendingSet(state);
    const start = state.doc.lineAt(from).from;
    if (typing.size) typing.between(start, state.doc.lineAt(to).to, (a, b) => (b === start && a < b ? undefined : touch()));
    return hit;
  },
  changed: (a, b) => a.field(diffField, false) !== b.field(diffField, false) || pendingSet(a) !== pendingSet(b),
};

// `read()`: what to draw now, null for nothing (Editing, a read-only
// view), else `{hold, layout, onHead, edits(memo)}`, `hold` while the rows
// and the text disagree a key naming what they wait for, else "", `onHead` told of each head as for a saved hunk's,
// `edits` pendingPieces' answer on the text shown, given the view's memo
// of the regions compared last time.
export function pendingDiff(read) {
  const plugin = ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.frame = 0;
      this.timer = 0;
      this.heldFor = "";
      this.heldSince = 0;
      this.queued = false;
      this.destroyed = false;
      this.memo = new Map();
      this.schedule();
    }

    update(u) {
      if (u.docChanged) this.schedule();
      else if (asked(u)) this.soon();
    }

    schedule() {
      if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.run(); });
    }

    // Outside CodeMirror's update, which may not dispatch.
    soon() {
      if (this.queued) return;
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        if (!this.destroyed) this.run();
      });
    }

    run() {
      const view = this.view;
      if (view.composing) return; // compositionend asks again
      const now = read();
      if (now?.hold) {
        const at = performance.now();
        if (now.hold !== this.heldFor) {
          this.heldFor = now.hold;
          this.heldSince = at;
        }
        if (at - this.heldSince < HOLD_MS) {
          clearTimeout(this.timer);
          this.timer = setTimeout(() => this.schedule(), HOLD_MS - (at - this.heldSince));
          return;
        }
      } else this.heldFor = "";
      const deco = now ? pendingDecorations(view.state.doc, now.edits(this.memo), now.layout, now.onHead) : Decoration.none;
      if (!deco.size && !view.state.field(pendingField).size) return;
      view.dispatch({ effects: setPending.of(deco) });
    }

    destroy() {
      this.destroyed = true;
      cancelAnimationFrame(this.frame);
      clearTimeout(this.timer);
    }
  }, {
    eventObservers: {
      compositionend() { this.schedule(); },
      blur() { this.schedule(); },
    },
  });
  return [pendingField, plugin];
}
