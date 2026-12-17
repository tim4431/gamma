// Open file views, shared by the app's undo command and chat. A session
// owns the buffer and saves. Each view owns its selection and history.
import { Transaction } from "@codemirror/state";
import { isolateHistory, redo as redoCmd, redoDepth, undo as undoCmd, undoDepth } from "@codemirror/commands";
import { decisionLog } from "../chat/decisionLog.js";
import { receiveText, sessionEdit } from "./viewers/textEdit.js";
import { lineSpotOf } from "./viewers/textAnchors.js";

// Reading views follow the session too, but only editors publish changes.
export function attachEditor(cm, session, updates, editable, showChoice) {
  const apply = (incoming, options) => receiveText(cm, incoming, options);
  if (!editable) return session.attach({ apply });
  const sink = { apply, review: showChoice };
  const typed = (u) => {
    for (const tr of u.transactions) if (tr.docChanged && !tr.annotation(sessionEdit)) session.edit(tr.changes, sink);
  };
  updates.add(typed);
  const detach = session.attach(sink);
  const start = () => session.composition(sink, true);
  const end = () => session.composition(sink, false);
  const content = cm.contentDOM;
  content.addEventListener("compositionstart", start, true);
  content.addEventListener("compositionend", end);
  content.addEventListener("blur", end);
  const unregister = registerFileEditor(cm, session, updates);
  return () => {
    content.removeEventListener("compositionstart", start, true);
    content.removeEventListener("compositionend", end);
    content.removeEventListener("blur", end);
    updates.delete(typed);
    detach();
    unregister();
  };
}

// Each attachment has its own identity. Switching to Reading and back
// invalidates a selection captured by Chat, even on the same view.
const editors = new Set();
// A new editable view starts fresh unless another view still holds the page's history.
export function registerFileEditor(view, session, updates) {
  const { pageId } = session;
  const entry = { view, pageId, session };
  editors.add(entry);
  const resetIfEmpty = () => {
    if (pageId && !fileHistoryDepths(pageId).undo) decisionLog.historyDropped(pageId, "file", Infinity);
  };
  resetIfEmpty();
  const watch = ({ transactions }) => {
    for (const tr of transactions) {
      if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) continue;
      const before = undoDepth(tr.startState), after = undoDepth(tr.state);
      // receiveText can map away the last edit even before it removes
      // the history compartment. A new local edit at the cap adds one
      // entry while CodeMirror trims several from the bottom.
      if (!after && (before || (redoDepth(tr.startState) && !redoDepth(tr.state)))) resetIfEmpty();
      else if (after < before && tr.docChanged && tr.annotation(Transaction.addToHistory) !== false) {
        decisionLog.historyDropped(pageId, "file", before + 1 - after);
      }
    }
  };
  updates?.add(watch);
  return () => {
    updates?.delete(watch);
    editors.delete(entry);
    if ([...editors].some((other) => other.pageId === pageId)) resetIfEmpty();
  };
}
// A file can be open in two views. Each keeps its own typing history,
// so compare the page's review decisions with the deeper stack each way.
export function fileHistoryDepths(pageId) {
  let undo = 0, redo = 0;
  for (const { view, pageId: id } of editors) {
    if (id !== pageId) continue;
    undo = Math.max(undo, undoDepth(view.state));
    redo = Math.max(redo, redoDepth(view.state));
  }
  return { undo, redo };
}
// App's Undo and Redo (its undo command, `fn(redo)`), for the editor's
// own Undo: a context menu's, the Edit menu's, a tablet's gesture, which
// arrive as `beforeinput` historyUndo and historyRedo. They take back the
// page's last Accept or Reject as Ctrl+Z does. True when the app took it.
let fileUndo = null;
export function configureFileUndo(fn) { fileUndo = fn; }
export function runFileUndo(redo) { return !!fileUndo?.(redo); }
// One step of the file's own undo history in the editing view whose text
// holds `el` (the focused element): true when it stepped, false when there
// was nothing to step, null when `el` is in no editing view's text (Find's
// row and the comment column stand in the view's DOM, outside its text,
// and keep their own undo).
export function stepFileHistory(el, redo) {
  const entry = [...editors].find(({ view }) => view.contentDOM.contains(el));
  return entry ? (redo ? redoCmd : undoCmd)(entry.view) : null;
}

// What the chat quotes, including any indentation or trailing line break
// the highlight's stored quote would trim. The DOM may select backwards.
export function filePassage(doc, from, to) {
  const lines = lineSpotOf(doc, from, to);
  return lines && { ...lines, text: doc.sliceString(Math.min(from, to), Math.max(from, to)) };
}

function soleEditor(pageId) {
  const matches = [...editors].filter((entry) => entry.pageId === pageId && entry.session.isCurrent());
  return matches.length === 1 ? matches[0] : null;
}

// For a chat action on a saved selection. The caller owns approval. Keep
// replace local to this tab and send only the passage to the model. Refuse
// an ambiguous target, a changed selection or revision, and a view that
// has left editing since the request. Apply as one ordinary undoable edit.
export function fileSelectionForChat(pageId) {
  const entry = soleEditor(pageId);
  if (!entry) return null;
  const { view, session } = entry;
  const { doc, selection } = view.state;
  const { from, to } = selection.main;
  const { hash } = session.getState();
  const unchanged = () => {
    const state = session.getState();
    return state.editable && !state.pending && !state.composing && state.hash === hash
      && !view.composing && !view.state.readOnly && view.state.doc === doc && view.state.selection.eq(selection);
  };
  if (from === to || selection.ranges.length !== 1 || !unchanged()) return null;
  return {
    ...filePassage(doc, from, to), hash,
    replace(text) {
      if (typeof text !== "string" || soleEditor(pageId) !== entry || !unchanged()) return false;
      view.dispatch({ ...view.state.replaceSelection(text), annotations: isolateHistory.of("full"), userEvent: "input.replace" });
      return true;
    },
  };
}
