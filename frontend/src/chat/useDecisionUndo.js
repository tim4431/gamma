// Accept and Reject as steps of the page's undo (chat/noteReview.js, its
// decision log; docs/dev/ai.md "Reviewing changes"), as App wires them:
// each step says so with Undo beside it, whatever surface made it
// (`sayUndoable`); the log reads the page's typing histories (the code
// view's, documents/textSessions.js fileHistoryDepths; the notes',
// `notesDepths()` for the focused page) to order a step against the
// typing; and the code view's own Undo (the editor's menu, a tablet's
// gesture) reaches App's undo command (`undoCommand`), so it takes back a
// decision too. The words are chat/decisionWords.js's.
import { useCallback, useEffect, useRef } from "react";
import { noteReview } from "./noteReview.js";
import { configureFileUndo, fileHistoryDepths } from "../documents/textSessions.js";
import { decisionNotice, decisionReport } from "./decisionWords.js";

const ZERO = { undo: 0, redo: 0 };

// `account`: the signed-in username, undefined when signed out.
// `setStatus(msg)` and `sayUndoable(msg, run)`: App's status pill;
// `focusedPageRef`: the page the notes show; `notesDepths()`: its block
// history's {undo, redo}; `undoCommand(redo)`: App's undo command.
// Returns `decisionFirst(surface, redo, pageId)`: the page's last decision
// taken back (or, `redo`, made again) when the surface (`"file"`, a code
// view of the page `pageId`; `"notes"`, the focused page's) has no typing
// newer than it; true when it took the key (a step still on its way
// takes it too, and does nothing).
export function useDecisionUndo({ account, setStatus, sayUndoable, focusedPageRef, notesDepths, undoCommand }) {
  const latest = useRef(null);
  latest.current = { setStatus, sayUndoable, notesDepths, undoCommand };
  const report = useCallback((result, step, redo) => {
    const msg = decisionReport(result, step, redo);
    if (msg) latest.current.setStatus(msg);
  }, []);
  useEffect(() => { noteReview.forgetSteps(); }, [account]);
  useEffect(() => {
    noteReview.configureHistory({ depths: (pageId) => ({
      file: fileHistoryDepths(pageId),
      notes: pageId === focusedPageRef.current ? latest.current.notesDepths() : ZERO,
    }) });
    configureFileUndo((redo) => latest.current.undoCommand(redo));
    const off = noteReview.onStep((step) => latest.current.sayUndoable(decisionNotice(step),
      () => noteReview.undoStep(step).then((result) => report(result, step, false))));
    return () => { off(); noteReview.configureHistory(); configureFileUndo(null); };
  }, [focusedPageRef, report]);
  return useCallback((surface, redo, pageId = focusedPageRef.current) => {
    if (!pageId) return false;
    if (noteReview.stepping(pageId)) return true;
    const step = noteReview.topStep(pageId, surface, redo);
    if (!step) return false;
    (redo ? noteReview.redoStep(step) : noteReview.undoStep(step)).then((result) => report(result, step, redo));
    return true;
  }, [focusedPageRef, report]);
}
