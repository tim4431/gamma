// One edit session per account, workspace and file page. Only the
// session changes the base revision or writes to disk. Views apply
// incoming changes without feeding them back into the session.
//
// The current document can differ from both the base and a snapshot
// sent to the server. Acknowledgement advances the base to the sent
// snapshot, leaving later edits intact. An uncertain write requires a
// fresh read. A conflict requires a choice tied to that read and the
// exact buffer the user compared.
//
// Keeping a local draft is independent of publishing. A pending session
// survives its last view so that navigation, blocked writes and review
// decisions all use the same document. See docs/dev/documents.md,
// “Editing a work folder's text file”.
import { useSyncExternalStore } from "react";
import { ChangeSet, Transaction } from "@codemirror/state";
import { redo as redoCmd, redoDepth, undo as undoCmd, undoDepth } from "@codemirror/commands";
import { AGENT_RETRY_MS, changesBetween, compareLines, rebase, resolveLines, saveDue, textOf } from "./viewers/textEdit.js";
import { textDrafts } from "./textDrafts.js";
import { noteReview } from "../chat/noteReview.js";
import { decisionLog } from "../chat/decisionLog.js";
import { t } from "../shared/i18n/i18n.js";

const SYSTEM = {
  // (method, path, body) → the answer's JSON, throwing the API's error
  // (`status`, `data`) as apiJson does; the app hands its own.
  request: () => Promise.reject(new Error("The file editor is not connected")),
  // The tab's account and workspace now: {account, ws}.
  identity: () => ({ account: "", ws: "" }),
  get storage() {
    try { return globalThis.localStorage; } catch { return null; }
  },
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (id) => clearTimeout(id),
};
let env = SYSTEM;
// How the sessions reach the server and the clock (app/App.jsx; tests);
// none: the system's again.
export function configureTextSessions(next = null) {
  env = next ? { ...env, ...next } : SYSTEM;
}

// Draft writes are throttled independently of the much slower disk save.
// Flush the latest text synchronously on a write attempt, failure or exit.
const DRAFT_EVERY_MS = 250;
const REQUEST_TIMEOUT_MS = 30000;
// A save that got no answer is tried again after this long, doubling up to
// the most.
const RETRY_FIRST_MS = 3000;
const RETRY_MOST_MS = 30000;
// The refusals that pass on their own (the folder syncing, the file held by
// another program for a moment): tried again on that wait, as no answer is.
const PASSING = new Set(["vault_offline", "file_unreadable"]);

const sessions = new Map();
const sessionKey = (account, ws, pageId) => JSON.stringify([account, ws, pageId]);

// What the server's refusal says: {status, conflict, reason, hash, text}.
function refusalOf(err) {
  const data = err?.data && typeof err.data === "object" ? err.data : {};
  const inner = data.detail && typeof data.detail === "object" ? data.detail : data;
  const text = typeof inner.detail === "string" ? inner.detail : err?.message || String(err);
  return { status: err?.status || 0, conflict: inner.conflict || "", reason: inner.reason || "", hash: inner.hash || "", text };
}

// The session of the page `pageId` for the tab's account and workspace
// now, made on first use.
export function textSession(pageId) {
  const { account = "", ws = "" } = env.identity() || {};
  const key = sessionKey(account, ws, pageId);
  if (!sessions.has(key)) sessions.set(key, createSession({ account, ws, pageId, key }));
  return sessions.get(key);
}

// The session of the page for the tab's account and workspace, if one is
// held (no new one is made).
function heldSession(pageId) {
  const { account = "", ws = "" } = env.identity() || {};
  return sessions.get(sessionKey(account, ws, pageId)) || null;
}

// The editor may lose write access while holding a draft. Only the
// original account and workspace can see that buffer or download it.
export function pendingTextSession(pageId) {
  const session = heldSession(pageId);
  return session?.hasPending() ? session : null;
}

export function fileCanSave(pageId) {
  return !!heldSession(pageId)?.getState().editable;
}

// Before the file mode changes, which is the account's for every file
// (App's flushFile): every file of the tab's account and workspace holding
// typing it can send now is saved, under the mode it was typed in (`only`
// that page's, before its own Reading; `except` that page's, set to
// Reading). A file whose Reading refused a save, before this flush or in
// it, keeps its typing for when that lifts. → `left`, the pages whose
// typing did not land (then the mode stays), and `resend`, which sends the
// typing refused as too large to keep as a suggestion (400 "untrackable")
// once Editing is in place, as that refusal asks (`toEditing`; otherwise
// such typing is left too).
export async function flushHeldFiles(toEditing = false, { only = "", except = "" } = {}) {
  const { account = "", ws = "" } = env.identity() || {};
  const left = [], later = [];
  for (const [key, session] of [...sessions]) {
    if (key !== sessionKey(account, ws, session.pageId) || (only && session.pageId !== only) || session.pageId === except) continue;
    if (!session.hasPending() || !session.getState().editable) continue;
    if ((await session.flush()) && !session.hasPending()) continue;
    if (session.getState().status === "reading") continue; // set to Reading elsewhere: sent once that lifts
    if (toEditing && session.refusal() === "untrackable") later.push(session);
    else left.push(session.pageId);
  }
  return { left, resend: () => { for (const session of later) session.poke(); } };
}

// A deliberate Save can take the person to a comparison. An automatic
// flush (review, Reading, navigation) must never open one or choose a side.
export function requestFileSave(pageId) {
  heldSession(pageId)?.saveNow();
}

// The views editing a file now, for the app's Undo and Redo (App's undo
// command, which a key in the code view reaches: the view keeps no undo
// keys of its own, so a rebound Undo is the file's too).
const editors = new Map();
// TextViewer's `updates` hears each transaction. A new editable view
// starts fresh unless another view still holds the page's history.
export function registerFileEditor(view, pageId, updates) {
  editors.set(view, pageId);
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
    editors.delete(view);
    if ([...editors.values()].includes(pageId)) resetIfEmpty();
  };
}
// A file can be open in two views. Each keeps its own typing history,
// so compare the page's review decisions with the deeper stack each way.
export function fileHistoryDepths(pageId) {
  let undo = 0, redo = 0;
  for (const [view, id] of editors) {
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
  const view = [...editors.keys()].find((v) => v.contentDOM.contains(el));
  if (!view) return null;
  return (redo ? redoCmd : undoCmd)(view);
}

function createSession({ account, ws, pageId, key }) {
  const listeners = new Set();
  const sinks = new Set(); // attached views, each with apply(changes) and optional review(choice)
  const composing = new Set(); // sinks holding an input method pre-edit
  let input = null, finishInput = null;
  let base = null; // {text (a CodeMirror Text), hash}
  let doc = null; // the person's text now
  let local = null; // the typing from base.text to doc
  // the save on its way, or one whose answer was lost (`unknown`): the
  // text sent and the typing since
  let inflight = null;
  let conflict = null; // the disk revision a comparison must be checked against
  let disposed = false;
  let controller = null;
  const drafts = textDrafts({ account, ws, pageId, storage: env.storage, owner: env.owner });
  let offers = [];
  const restored = new Set(); // consumed only once the new text has a safe copy
  let first = 0, last = 0; // the first and the latest edit not sent
  let chain = Promise.resolve(); // the requests, one at a time
  let saveQueued = null;
  let refusedFor = ""; // the last refusal's reason or conflict kind
  let timer = null, timerKind = "";
  let retryIn = RETRY_FIRST_MS;
  let opening = null;
  let draftAt = 0, draftTimer = null;
  let unregister = null;
  let holds = 0; // the viewers that hold the session (`hold`)
  let state = { phase: "idle", editable: false, reason: "", status: "saved", note: "", hash: "", dirty: false,
    pending: false, restore: null, conflict: null, draftFailed: false, composing: false };
  let waiters = [];

  // Undoing a replacement can leave a ChangeSet that replaces text with
  // itself. Drop it before a later rebase can reinsert the old text.
  const effectiveChanges = (changes, from) => !changes.empty && doc.eq(from) ? ChangeSet.empty(doc.length) : changes;
  const dirty = () => !!local && !local.empty;
  const pending = () => !!inflight || !!conflict || dirty();
  const emit = (patch = {}) => {
    if (disposed) return;
    state = { ...state, ...patch, hash: base?.hash || "", dirty: dirty(), pending: pending(), restore: offers[0] || null,
      conflict, composing: !!input };
    settleWaiters();
    for (const fn of listeners) fn();
  };
  const settleWaiters = () => {
    if (!waiters.length) return;
    const left = [];
    for (const w of waiters) {
      if (!pending()) w(true);
      // A lost answer leaves a snapshot for the next read, but the
      // request has ended and a decision cannot wait for connectivity.
      else if ((!inflight || inflight.unknown) && !["pending", "saving"].includes(state.status)) w(false);
      else left.push(w);
    }
    waiters = left;
  };
  const here = () => {
    const now = env.identity() || {};
    return (now.account || "") === account && (now.ws || "") === ws;
  };
  const enqueue = (fn) => {
    const run = chain.then(async () => {
      if (input) await input;
      if (!disposed) return fn();
    });
    chain = run.catch(() => {});
    return run;
  };
  const setTimer = (kind, ms, fn = save) => {
    if (disposed) return;
    if (timer) env.clearTimer(timer);
    timerKind = kind;
    timer = env.setTimer(() => { timer = null; timerKind = ""; fn(); }, Math.max(0, ms));
  };
  // Tried again after the wait, which doubles up to the most.
  const retryLater = (fn = save) => {
    setTimer("retry", retryIn, fn);
    retryIn = Math.min(retryIn * 2, RETRY_MOST_MS);
  };
  const clearTimer = () => {
    if (timer) env.clearTimer(timer);
    timer = null;
    timerKind = "";
  };

  // A malformed response has the same uncertainty as a lost one. A save
  // is never acknowledged without the version it wrote.
  const request = async (method, body, signal) => {
    controller = new AbortController();
    const ctl = controller;
    const cancel = () => ctl.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    const timeout = env.setTimer(() => ctl.abort(), REQUEST_TIMEOUT_MS);
    try {
      const answer = await env.request(method, `/pages/${encodeURIComponent(pageId)}/text`, body, ctl.signal);
      if (typeof answer?.hash !== "string" || !answer.hash.trim() ||
          (method === "GET" ? typeof answer.text !== "string" : answer.hash === body.hash || answer.noop === true)) {
        throw new Error(t("The server did not confirm the file version."));
      }
      if (method === "PUT") return answer;
      // A known hash must always name the same text. A contradictory
      // read cannot acknowledge a lost write or confirm a comparison.
      const text = textOf(answer.text);
      const known = answer.hash === base?.hash ? base : answer.hash === conflict?.disk.hash ? conflict.disk : null;
      if (known && !known.text.eq(text)) throw new Error(t("The server did not confirm the file version."));
      // `editable` false: the server shows the file but takes no save of
      // this reader's now (a folder whose computer has not allowed online
      // edits, a clone's copy), saying why in `reason`.
      return { hash: answer.hash, text, editable: answer.editable !== false, reason: String(answer.reason || "") };
    } finally {
      signal?.removeEventListener("abort", cancel);
      controller = null;
      env.clearTimer(timeout);
      // Composition can start after the request left. Applying a disk
      // update here would interrupt the IME or move its provisional text.
      if (input) await input;
    }
  };

  // --- local recovery ---------------------------------------------------
  const writeDraft = () => {
    if (draftTimer) env.clearTimer(draftTimer);
    draftTimer = null;
    draftAt = pending() ? env.now() : 0;
    if (!base || !doc || disposed) return;
    const safe = !pending() || drafts.write({ base, doc, sent: inflight?.text || conflict?.sent, at: draftAt });
    if (!pending()) drafts.remove();
    if (safe) {
      for (const offer of restored) drafts.remove(offer);
      restored.clear();
    }
    if (state.draftFailed !== !safe) emit({ draftFailed: !safe });
  };
  const keepDraft = () => {
    if (draftTimer) return;
    const wait = draftAt ? DRAFT_EVERY_MS - (env.now() - draftAt) : 0;
    if (wait <= 0) writeDraft();
    else draftTimer = env.setTimer(writeDraft, wait);
  };

  // --- the views ------------------------------------------------------------
  const give = (changes, options) => {
    if (changes.empty) return;
    for (const sink of sinks) sink.apply(changes, options);
  };

  // Typing and restoring a draft must both survive the answer to a PUT
  // already under way. Keep the change from each possible base.
  const applyLocal = (changes) => {
    doc = changes.apply(doc);
    local = effectiveChanges(local.compose(changes), base.text);
    if (inflight) inflight.unsent = effectiveChanges(inflight.unsent.compose(changes), inflight.text);
    last = env.now();
    first = first || last;
  };
  // Acknowledgement and an undo to the saved version end the same wait.
  const saved = () => {
    conflict = null;
    clearTimer();
    first = last = 0;
    retryIn = RETRY_FIRST_MS;
    emit({ status: "saved", note: "" });
    writeDraft();
    if (!sinks.size) session.release();
  };

  // Keep a draft of any typing left to send. If a flush is waiting,
  // queue the next save now instead of waiting for the idle timer.
  const settle = (status = "pending") => {
    if (!pending()) { saved(); return; }
    first = first || env.now();
    last = last || first;
    emit({ status, note: "" });
    writeDraft();
    if (waiters.length) save();
    else schedule();
  };

  // --- reconciliation ---------------------------------------------------
  // During a conflict the buffer keeps its own base. Never mark it clean
  // or send it against a disk version the person has not compared yet.
  const stopForChoice = (disk, sent = null) => {
    clearTimer();
    if (disk.hash !== conflict?.disk.hash) conflict = { disk, sent };
    emit({ status: "conflict", note: "" });
    writeDraft();
  };

  // Adopt the exact disk version and apply the change from the editor's
  // text. Nonconflicting local edits still have to be published.
  const accept = (disk, changes, unsent) => {
    conflict = null;
    base = disk;
    doc = changes.apply(doc);
    local = unsent;
    give(changes);
    settle();
  };

  const take = (disk) => {
    const { text, hash } = disk;
    if (!base) {
      clearTimer();
      base = disk;
      doc = text;
      local = ChangeSet.empty(text.length);
      first = last = 0;
      retryIn = RETRY_FIRST_MS;
      emit({ phase: "ready", editable: true, reason: "", status: "saved", note: "" });
      return;
    }
    const uncertain = inflight?.unknown ? inflight.text : conflict?.sent;
    if (inflight?.unknown) {
      if (text.eq(inflight.text)) { acknowledged(hash); return; }
      inflight = null;
    }
    if (text.eq(doc)) {
      // An external edit may be identical to ours. It is already there.
      if (hash === base.hash && !pending() && state.status === "saved") return;
      base = { text: doc, hash };
      local = ChangeSet.empty(doc.length);
      saved();
      return;
    }
    if (text.eq(base.text)) {
      base = { text: base.text, hash };
      conflict = null;
      if (!dirty()) saved();
      else if (state.status === "conflict" || (state.status === "refused" && uncertain)) {
        emit({ status: "pending", note: "" });
        schedule();
      } else emit();
      return;
    }
    // A lost PUT followed by a third version could contain that PUT or
    // not. Replaying either guess risks silently duplicating a change.
    if (uncertain || conflict) { stopForChoice(disk, uncertain); return; }
    if (!dirty()) { accept(disk, changesBetween(base.text, text), ChangeSet.empty(text.length)); return; }
    const both = rebase(base.text, text, doc);
    if (both.conflict) stopForChoice(disk);
    else accept(disk, both.remote, both.local);
  };

  // A refusal never replaces an unsaved buffer with the reader's copy.
  // An initial 400/404 still falls back to the ordinary read-only viewer.
  const readDisk = async (reopen = false) => {
    // GET authorizes reading, not publishing. A watcher must never undo
    // a 423 or a loss of edit access by itself.
    if (base && !state.editable && !reopen) return false;
    if (!here()) { if (pending()) emit({ status: "elsewhere", note: "" }); return false; }
    let disk;
    try {
      disk = await request("GET");
    } catch (err) {
      if (disposed) return false;
      const why = refusalOf(err);
      const unavailable = [400, 401, 403, 404].includes(why.status);
      if (unavailable && !pending()) {
        base = doc = local = null;
        clearTimer();
        emit({ phase: why.status === 404 ? "gone" : "readonly", editable: false, reason: why.text, status: "saved", note: "" });
      } else if (!base) {
        emit({ phase: "error", editable: false, reason: why.text });
        retryLater(() => session.open());
      } else {
        const note = t("Could not read the file: {message}", { message: why.text });
        clearTimer();
        if (unavailable) emit({ status: "unavailable", editable: false, note });
        else emit({ status: conflict ? "conflict" : "refused", note });
        if (pending()) writeDraft();
        if (!unavailable && !conflict) retryLater(readThenSave);
      }
      return false;
    }
    if (disposed) return false;
    if (!disk.editable) {
      // Shown, never saved: the ordinary read-only viewer with the server's
      // reason, unsaved typing kept as a draft.
      clearTimer();
      if (!pending()) {
        base = doc = local = null;
        emit({ phase: "readonly", editable: false, reason: disk.reason, status: "saved", note: "" });
      } else {
        emit({ status: "unavailable", editable: false, note: disk.reason });
        writeDraft();
      }
      return false;
    }
    if (!base) offers = await drafts.offers(disk.text.toString());
    if (disposed) return false;
    if (base && !state.editable) emit({ editable: true, status: "pending", note: "" });
    take(disk);
    return !conflict;
  };
  const read = (reopen = false) => enqueue(() => readDisk(reopen));
  // Never start another PUT after a failed refresh, even if the old
  // buffer is still dirty. The next attempt must start with a read.
  const readThenSave = (reopen = false) => read(reopen).then((ok) => { if (ok && pending()) return save(); });

  // --- publishing -------------------------------------------------------
  // `saved`: this base is the reader's own save, so its suggestion's rows
  // are still to come (viewers/useCodeReview.jsx holds the typing's drawing
  // for them).
  const acknowledged = (hash) => {
    base = { text: inflight.text, hash, saved: true };
    local = inflight.unsent;
    inflight = null;
    retryIn = RETRY_FIRST_MS;
    settle();
  };

  const schedule = () => {
    if (!dirty() || input || inflight || conflict || !state.editable) return;
    if (timerKind === "agent" || timerKind === "retry") return;
    setTimer("save", saveDue({ first, last }) - env.now());
  };

  // A save and its first conflict check share one turn in the queue.
  // A second race backs off instead of spinning on a changing file.
  const save = () => {
    if (!saveQueued) saveQueued = enqueue(publish);
    return saveQueued;
  };
  const publish = async () => {
    saveQueued = null;
    if (!state.editable || conflict) { dropWaiters(); return; }
    clearTimer();
    if (inflight?.unknown && !(await readDisk())) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (disposed || !base || conflict || !state.editable) return;
      if (!pending()) { saved(); return; }
      if (!here()) { emit({ status: "elsewhere", note: "" }); writeDraft(); return; }
      clearTimer();
      inflight = { text: doc, unsent: ChangeSet.empty(doc.length), unknown: false };
      first = last = 0;
      emit({ status: "saving", note: "" });
      writeDraft();
      let answer;
      try {
        refusedFor = ""; // refusal() tells this PUT's refusal alone
        answer = await request("PUT", { text: inflight.text.toString(), hash: base.hash });
      } catch (err) {
        if (disposed) return;
        const why = refusalOf(err);
        if (why.status === 409 && why.conflict === "file_changed" && !attempt) {
          inflight = null;
          if (!(await readDisk())) return;
          continue;
        }
        refused(why);
        return;
      }
      if (!disposed) acknowledged(answer.hash);
      return;
    }
  };
  const dropWaiters = () => {
    const left = waiters;
    waiters = [];
    for (const w of left) w(!pending());
  };
  const refused = (why) => {
    refusedFor = why.reason || why.conflict || "";
    first = first || env.now();
    last = last || first;
    const unknown = !why.status || why.status >= 500 || why.status === 408;
    if (unknown) inflight.unknown = true;
    else inflight = null;
    if (why.status === 423) {
      emit({ status: "reading", editable: false, note: t("This file is set to Reading, so it is read-only here.") });
    } else if (!pending()) {
      saved();
      return;
    } else if ([401, 403, 404].includes(why.status)) {
      emit({ status: "unavailable", editable: false, note: why.text });
    } else if (why.status === 409 && why.conflict === "agent_working") {
      emit({ status: "waiting", note: t("An agent is working in this folder; your edits are saved when it is done.") });
      setTimer("agent", AGENT_RETRY_MS);
    } else {
      const note = unknown ? t("Could not save the file: {message}", { message: why.text }) : why.text;
      emit({ status: "refused", note });
      if (unknown || why.conflict === "file_changed") retryLater(readThenSave);
      else if (why.status === 409 && PASSING.has(why.conflict)) retryLater();
    }
    writeDraft();
  };

  // --- explicit choices -------------------------------------------------
  // Freeze both input identities and both candidate texts for the UI.
  // An ambiguous save or an old draft without a base can only offer the
  // complete versions. No part can be assumed independent in that case.
  const compare = (offer = null) => {
    const source = offer || conflict;
    if (!source || !base) return null;
    const draft = offer?.draft;
    const other = draft ? textOf(draft.text) : conflict.disk.text;
    let ancestor = base.text;
    if (draft) {
      if (draft.hash !== base.hash && !(typeof draft.sent === "string" && textOf(draft.sent).eq(base.text))) {
        ancestor = draft.sent == null && typeof draft.base === "string" ? textOf(draft.base) : null;
      }
    } else if (conflict.sent) ancestor = null;
    const both = ancestor && rebase(ancestor, other, doc);
    const mine = both ? both.remote.apply(doc) : doc;
    const theirs = both ? both.local.apply(other) : other;
    const overlap = !mine.eq(theirs);
    return { source, doc, hash: base.hash, other, draft: !!draft, mine, theirs, overlap, whole: !ancestor,
      lines: overlap ? compareLines(mine, theirs) : null };
  };

  // Undo or more typing can remove the overlap while a decision is
  // paused. Show what accepting the merge would change in the buffer.
  // If the buffer already contains the merge, show what it would write.
  const preview = (offer) => {
    const choice = compare(offer);
    if (!choice || choice.overlap) return choice;
    const theirs = !offer && choice.theirs.eq(doc) ? choice.other : choice.theirs;
    return { ...choice, mine: doc, theirs, lines: compareLines(doc, theirs) };
  };

  function restore(target) {
    // Another window may have recovered or discarded this offer since
    // we opened. Never reapply its stale text over the new revision.
    if (!drafts.current(offers[0])) {
      offers.shift();
      emit();
      return false;
    }
    const changes = changesBetween(doc, target);
    restored.add(offers.shift());
    applyLocal(changes);
    give(changes, { draft: true });
    settle(inflight && !inflight.unknown ? "saving" : "pending");
    return true;
  }

  // The action is tied to the pair that was actually compared. The disk
  // read matters even for taking its version (which may issue no PUT).
  const choose = async (choice, choices, signal) => {
    const current = () => !signal?.aborted && state.editable && !input && here() && !disposed && doc === choice.doc && base?.hash === choice.hash &&
      choice.source === (choice.draft ? offers[0] : conflict);
    if (!current()) return false;
    const target = resolveLines(choice.lines, choices);
    if (!target) return false;
    if (choice.draft) {
      if (conflict) return false;
      return restore(target);
    }
    const accepted = await enqueue(async () => {
      if (!current()) return false;
      let snap;
      try { snap = await request("GET", undefined, signal); }
      catch (err) {
        if (current()) emit({ note: t("Could not read the file: {message}", { message: refusalOf(err).text }) });
        return false;
      }
      if (!current()) return false;
      if (snap.hash !== conflict.disk.hash) {
        stopForChoice(snap, conflict.sent);
        return false;
      }
      accept(conflict.disk, changesBetween(doc, target), changesBetween(conflict.disk.text, target));
      return true;
    });
    if (accepted && pending()) await session.flush();
    return accepted;
  };

  const session = {
    pageId, // flushHeldFiles' filter
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getState: () => state,
    // The person's text now (a CodeMirror Text), null before the first read.
    doc: () => doc,
    // The base the typing started from ({text, hash}) and the typing since
    // (a ChangeSet from base.text to doc): what the view's decorations are
    // measured on and mapped through (textDiff.js, textMarks.js).
    base: () => base,
    local: () => local,
    // Recheck the disk before editing again after losing write access.
    open() {
      if (state.phase === "ready") return state.editable ? Promise.resolve() : readThenSave(true);
      if (!opening) {
        clearTimer();
        emit({ phase: "loading" });
        opening = read().finally(() => { opening = null; });
      }
      return opening;
    },
    // An announcement after the initial GET started needs another read.
    refresh() {
      return state.phase === "ready" || opening ? read() : session.open();
    },
    // IME pre-edits are real CodeMirror changes. Keep the draft current,
    // but don't write candidate text to disk or reconcile underneath it.
    composition(sink, active) {
      if (active) {
        if (disposed || !sinks.has(sink)) return;
        composing.add(sink);
        if (input) return;
        input = new Promise((resolve) => { finishInput = resolve; });
        if (timerKind === "save") clearTimer();
        dropWaiters();
      } else {
        if (!composing.delete(sink) || composing.size) return;
        finishInput();
        input = finishInput = null;
        if (dirty() && state.status === "pending") {
          last = env.now();
          schedule();
        }
      }
      emit();
    },
    edit(changes, origin = null) {
      if (!base || !state.editable || changes.empty || disposed) return;
      applyLocal(changes);
      if (origin) for (const sink of sinks) if (sink !== origin) sink.apply(changes);
      if (conflict) {
        if (doc.eq(conflict.disk.text)) { take(conflict.disk); return; }
        if (dirty() !== state.dirty) emit();
        keepDraft();
        return;
      }
      if (!pending()) { saved(); return; }
      // Only notify after a visible transition, not on every keystroke.
      if (["saved", "elsewhere"].includes(state.status) || (state.status === "refused" && timerKind !== "retry")) {
        emit({ status: "pending", note: "" });
      } else if (dirty() !== state.dirty) emit();
      schedule();
      keepDraft();
    },
    saveNow() {
      if (disposed || input || !here() || !state.editable) return;
      if (!conflict) { void session.flush(); return; }
      const choice = preview();
      for (const sink of sinks) sink.review?.(choice);
    },
    // A flush can wait on a write in progress. An unresolved comparison,
    // lost reply or refusal stops the caller instead of hanging a review.
    flush() {
      if (input) return Promise.resolve(false);
      if (!pending()) return Promise.resolve(true);
      if (!state.editable || conflict || disposed) return Promise.resolve(false);
      const done = new Promise((resolve) => { waiters.push(resolve); });
      if ((!inflight || inflight.unknown) && state.status !== "saving") save();
      return done;
    },
    // A failed save stops the review decision and tells the person why.
    async flushOrThrow() {
      if (!(await session.flush())) {
        throw new Error(t("Your edits to this file are not saved yet, so nothing was decided: {why}", { why: state.note || t("not saved") }));
      }
    },
    hasPending: pending,
    refusal: () => (state.status === "refused" ? refusedFor : ""),
    sending: () => pending() && (state.draftFailed ||
      (["pending", "saving"].includes(state.status) && timerKind !== "retry" && timerKind !== "agent")),
    poke() {
      if (pending() && !conflict && (!inflight || inflight.unknown) && ["refused", "elsewhere"].includes(state.status)
        && timerKind !== "retry") save();
    },
    retry() {
      if (!base || !state.editable) return session.open();
      return pending() ? session.flush() : read();
    },
    compare: () => preview(),
    choose,
    // A manual preview also shows changes that would restore cleanly,
    // comparing the buffer against the proposed result.
    previewDraft() {
      if (!state.editable || input || conflict || !offers.length) return null;
      return preview(offers[0]);
    },
    // A safe draft is applied as a local edit. If both sides touched the
    // same place, return a comparison without changing either version.
    restoreDraft() {
      if (!state.editable || input || conflict || !offers.length) return null;
      const choice = compare(offers[0]);
      if (choice.overlap) return choice;
      restore(choice.mine);
      return null;
    },
    discardDraft() {
      if (!offers.length) return;
      if (drafts.remove(offers[0])) offers.shift();
      emit();
    },
    // A viewer shows the page while it is mounted, whether it edits or not:
    // the session is not let go meanwhile (so the viewer never keeps one the
    // tab no longer holds). Returns what lets go of it, which lets the
    // session go a moment later (a remount by React's StrictMode holds it
    // again first) unless it still has typing to save on the page.
    hold() {
      holds++;
      let on = true;
      return () => {
        if (!on) return;
        on = false;
        holds--;
        Promise.resolve().then(() => session.release());
      };
    },
    // A viewer edits the session's text: `sink.apply(changes)` gives it each
    // change that arrives. Returns what to call when it goes; a session
    // left with nothing to save and no viewer is let go.
    attach(sink) {
      sinks.add(sink);
      return () => {
        session.composition(sink, false);
        sinks.delete(sink);
        session.release();
      };
    },
    release() {
      if (holds || sinks.size || pending()) return;
      session.dispose();
    },
    // Let go whatever it holds: its timers, its flush, its place.
    dispose() {
      disposed = true;
      finishInput?.();
      composing.clear();
      input = finishInput = null;
      controller?.abort();
      dropWaiters();
      clearTimer();
      if (draftTimer) env.clearTimer(draftTimer);
      unregister?.();
      if (sessions.get(key) === session) sessions.delete(key);
    },
    // The draft written now (the tab is closing).
    persist: () => { if (pending()) writeDraft(); },
  };
  // Decisions on the page's file hunks wait for its save; one that could
  // not be saved stops the decision. True when typing was saved, false
  // when already clean or the session belongs to another account or workspace.
  unregister = noteReview.registerFileFlush(pageId, async () => {
    if (!here() || !pending()) return false;
    await session.flushOrThrow();
    return true;
  }, () => session.refresh());
  return session;
}

// The tab closing: every draft written now, and the browser asks first
// while a save is on its way or due (`sending`; none where there is no
// window: node). In the desktop app a page that asks is not left (Electron
// shows no dialog), so a lasting refusal, whose draft is written, never
// holds back a Reload or a switch of server.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("beforeunload", (e) => {
    let any = false;
    for (const s of sessions.values()) { s.persist(); any = any || s.sending(); }
    if (!any) return;
    e.preventDefault();
    e.returnValue = "";
  });
  window.addEventListener("pagehide", () => { for (const s of sessions.values()) s.persist(); });
}

// The session's state for a component ({phase, editable, reason, status,
// note, hash, dirty, restore}), or null for none.
const NONE = () => null;
const NOOP = () => () => {};
export function useTextSession(session) {
  return useSyncExternalStore(session ? session.subscribe : NOOP, session ? session.getState : NONE);
}

// For tests: every session let go.
export function resetTextSessions() {
  for (const s of [...sessions.values()]) s.dispose();
}
