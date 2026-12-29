// Accept and Reject as steps of a page's undo (docs/dev/ai.md "Reviewing
// changes", "Undo and redo of decisions"): the tab's log of each page's
// decisions, made in the store of suggestions (chat/noteReview.js). One
// press is one step (`withStep`), with the depths of the page's typing
// histories at the press (`configureHistory`, lowered as old entries leave
// a history: `historyDropped`). The newest typing on a surface comes before
// a step (`topStep`), and Undo and Redo replay a step on the server
// (`undoStep`, `redoStep`). The notice and the keys are
// chat/useDecisionUndo.js's. tests/decisionLog.test.mjs runs it in node.
import { t } from "../shared/i18n/i18n.js";
import { sameJson } from "../shared/lib/keepIfSame.js";
import { makeId } from "../shared/model/blockModel.js";
import { CHANGE_STATES, FILE_TOOL } from "./reviewChanges.js";

const { OPEN, KEPT, UNDONE } = CHANGE_STATES;

// What a step reads of the store and asks of it, which the store hands as
// it loads (noteReview.js `connectStore`): `pagesOf(ids)` the pages whose
// typing depths a press on `ids` takes; `heldRow(id)` the row it holds for
// a change id, else null; `post(id, decision, stamp)` a decision on one
// change ("keep", "reject", "reopen" by its stamp) → the server's answer;
// `settle(ids, state)` those ids decided; `load(pageId)` a page read
// again; `editors(pageId)` the code views of its file, each with its
// `flush()` and `reread()`.
let store = null;
export function connectStore(handle) { store = handle; }

// A page's decisions outlive its views and the typing histories those
// views may reset. Like the store itself they go with the tab on a switch
// of workspace. An older server never advertises reopen in a page read.
const logs = new Map(); // page id → {done, redo}, newest last
// One map per press still on its way: page id → depths at the press
// (null where none are needed). Two decisions can overlap on one page.
const pending = new Set();
function stepping(pageId) {
  for (const pages of pending) if (pages.has(pageId)) return true;
  return false;
}
const stepListeners = new Set();
let canReopen = false;
// The last page read's word on reopen (noteReview.load).
export function setCanReopen(on) { canReopen = on; }
const noDepths = () => ({ file: { undo: 0, redo: 0 }, notes: { undo: 0, redo: 0 } });
let readDepths = noDepths;
function historyDepths(pageId) {
  const { file, notes } = readDepths(pageId);
  return { file: { ...file }, notes: { ...notes } };
}

// Old entries leaving a typing history lower the depth at every press
// that used it. A Reject's own reread can reset it before the step lands.
// A clear (Infinity) also empties the typing Redo stack.
function historyDropped(pageId, surface, count) {
  function lower(depths) {
    const depth = depths[surface];
    depth.undo = Math.max(0, depth.undo - count);
    if (count === Infinity) depth.redo = 0;
  }
  for (const [page, log] of logs) {
    if (pageId !== null && page !== pageId) continue;
    for (const step of log.done) lower(step.depths);
    for (const step of log.redo) lower(step.undoneDepths);
  }
  for (const pages of pending) {
    for (const [page, depths] of pages) if (depths && (pageId === null || page === pageId)) lower(depths);
  }
}

// One press, one step, even when only the first part of a batch went
// through. Take the depths at the press, before any file save. For a
// folder the server's first decided row names the page that owns the step.
// Pass `pageId` when the save may still make ids for this press.
export async function withStep(ids, decision, force, run, pageId = "") {
  if (!canReopen || force || (!ids.length && !pageId) || (decision !== "keep" && decision !== "reject")) return run(null);
  const depths = new Map();
  if (pageId) depths.set(pageId, historyDepths(pageId));
  for (const page of store.pagesOf(ids)) if (!depths.has(page)) depths.set(page, historyDepths(page));
  const decided = [];
  pending.add(depths);
  try {
    return await run(decided);
  } finally {
    if (pending.delete(depths) && decided.length) {
      const pageId = decided[0].pageId;
      const step = { id: makeId(), pageId, kind: decision === "keep" ? "accept" : "reject",
        decided, depths: depths.get(pageId) || noDepths() };
      if (!logs.has(pageId)) logs.set(pageId, { done: [], redo: [] });
      const log = logs.get(pageId);
      log.done.push(step);
      log.redo.length = 0;
      for (const listener of stepListeners) listener(step);
    }
  }
}

const decidedSince = () => new Error(t("This suggestion was decided since."));

// The server measures a hunk again on reopen and on later saves. The
// edit is its before and after text, wherever those lines now stand.
function sameSuggestion(d) {
  const row = store.heldRow(d.changeId);
  if (!d.record || !row?.revert) return false;
  if (!d.file) return sameJson(row.revert, d.record);
  return row.tool === FILE_TOOL && row.revert.before === d.record.before && row.revert.after === d.record.after;
}

// Reopen in reverse decision order. Redo follows the original order,
// with each new stamp replacing the one its Undo used. A person's later
// typing can change a row without changing its id.
async function replay(step, log, depths) {
  const pages = new Set(depths.keys());
  const redoDepths = depths.get(step.pageId);
  const redo = !!redoDepths;
  const reject = step.kind === "reject";
  const written = new Set();
  const redone = [];
  try {
    for (const d of redo ? step.decided : [...step.decided].reverse()) {
      if (redo && !sameSuggestion(d)) {
        throw new Error(t("This suggestion changed since."));
      }
      const answer = await store.post(d.changeId, redo ? (reject ? "reject" : "keep") : "reopen", d.stamp);
      if (!pending.has(depths)) throw decidedSince();
      const page = answer.page_id || d.pageId;
      pages.add(page);
      if (redo ? !answer.stamp : answer.noop) {
        if (answer.state && answer.state !== OPEN) store.settle([d.changeId], answer.state);
        throw decidedSince();
      }
      if (redo) redone.push({ ...d, stamp: answer.stamp, pageId: page });
      if (reject && d.file && !answer.noop) written.add(page);
    }
    if (!redo) {
      step.undoneDepths = historyDepths(step.pageId);
      log.redo.push(step);
    }
  } finally {
    if (pending.has(depths)) {
      // The rows a partial Redo decided can be undone again.
      if (redone.length) {
        step.decided = redone;
        step.depths = redoDepths;
        depths.set(step.pageId, null); // now counted in done
        log.done.push(step);
        store.settle(redone.map((d) => d.changeId), reject ? UNDONE : KEPT);
      }
      const reads = [...pages].map((page) => store.load(page));
      for (const page of written) for (const { reread } of store.editors(page)) reads.push(reread());
      await Promise.all(reads);
    }
  }
  // Undo Reject can put back different line endings. Take the file's
  // reopened record, keeping a note's whole record as it was decided.
  if (!redo) for (const d of step.decided) {
    if (d.file) d.record = store.heldRow(d.changeId)?.revert || d.record;
  }
}

// The notice can take a step from anywhere in the done list. A failed
// save leaves it there for another try. Once we start, a refusal uses
// it up, and what already went through stands.
async function stepDecision(step, redo) {
  if (!step) return { ok: false, error: decidedSince() };
  const log = logs.get(step.pageId);
  const from = redo ? log?.redo : log?.done;
  const depths = new Map([[step.pageId, null]]);
  for (const d of step.decided) depths.set(d.pageId, null);
  if ([...depths.keys()].some(stepping)) return { ok: false, busy: true };
  if (!from?.includes(step)) return { ok: false, error: decidedSince() };
  pending.add(depths);
  try {
    if (redo) depths.set(step.pageId, historyDepths(step.pageId));
    // The decided ids are gone from the store. Flush their pages
    // directly so the store's best effort for unknown ids cannot pass
    // over a failed save on the very file we are about to write.
    for (const page of depths.keys()) {
      for (const { flush } of [...store.editors(page)]) await flush();
    }
    const index = from.indexOf(step);
    if (index < 0 || !pending.has(depths)) throw decidedSince(); // cleared during the save
    from.splice(index, 1);
    await replay(step, log, depths);
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  } finally {
    pending.delete(depths);
  }
}

export const decisionLog = {
  // The page's typing histories at this instant, file and notes each
  // with {undo, redo}. A surface with no history lets the decision through.
  configureHistory({ depths = noDepths } = {}) { readDepths = depths; },
  // The notes share one history across pages (null); a file names its page.
  historyDropped,
  // Signing out can leave this tab open for another account. Forget
  // presses still on their way too, so their replies make no new step.
  forgetSteps() {
    logs.clear();
    pending.clear();
    canReopen = false;
  },
  onStep(listener) {
    stepListeners.add(listener);
    return () => stepListeners.delete(listener);
  },
  stepping,
  undoStep: (step) => stepDecision(step, false),
  redoStep: (step) => stepDecision(step, true),
  // Newer typing on the focused surface goes first. A reset of that
  // history lowers its depth, so the decision is still reachable.
  topStep(pageId, surface, redo = false) {
    const log = logs.get(pageId);
    if (!log) return null;
    const now = readDepths(pageId)[surface];
    while (log.redo.length && now.undo > log.redo.at(-1).undoneDepths[surface].undo) log.redo.pop();
    if (redo) {
      const step = log.redo.at(-1);
      return step && now.redo <= step.undoneDepths[surface].redo ? step : null;
    }
    const step = log.done.at(-1);
    return step && now.undo <= step.depths[surface].undo ? step : null;
  },
};
