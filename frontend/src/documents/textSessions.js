// The save owner of a work folder's text file edited in the code view
// (docs/dev/documents.md "Editing a work folder's text file"): one per
// account, workspace and page, outliving the viewer, so typing left
// unsaved on a page that was left is still saved, retried and taken back
// into the view when the page opens again.
//
// It holds the version of the file the typing started from (`base`: the
// text and hash of one read of the disk, GET /api/folder-links/page/{id}/
// text, never what the viewer loaded to show), the text the person has now
// (`doc`) and the typing between the two (`local`: CodeMirror's own
// changes, composed). Its requests go one at a time, in order, so an answer
// is never older than one already taken:
//
// - Saving: the typing goes out 1.5 s after the last edit, at most every
//   10 s while it goes on, and at once on `flush` (PUT …/text {text, hash}:
//   the server writes it only while the disk still holds `hash`). Its
//   answer makes what was sent the new base; what was typed meanwhile
//   stays to save.
// - A new version (the viewer's page names another file hash: another
//   program's save, an agent's turn, a Reject, another member's save) is
//   read (`refresh`) and laid under the typing not saved yet
//   (textEdit.js rebase): the view is given the change, marked as no edit
//   of the person's (`remoteEdit`, and kept out of the undo history). A
//   read equal to the base is the session's own save coming back (only its
//   hash taken); one equal to a save whose answer was lost is that save's
//   answer.
// - A save refused keeps the typing: the file changed since → read, rebase,
//   save again; an agent at work in the folder → said, and tried again
//   every 3 s; the folder syncing, the file held by another program, the
//   server failing → said, and tried again after 3 s, doubling to 30 s; the
//   folder paused or refusing, too large, a line too long → the server's
//   sentence, tried again on the next edit or when the viewer comes back
//   (`poke`); the page set to Reading → read-only. A save that got no
//   answer is tried again after reading what the disk holds. A first read
//   that failed is said, and tried again on the same wait.
// - Typing not acknowledged is kept in localStorage too (the base's hash
//   and text and the typing's text), so a quit or a crash offers *Restore
//   unsaved edits* when the file opens again (`restore`); the browser asks
//   before leaving only while a save is on its way or due (in the lasting
//   states, refused or waiting, the draft is written already).
// - Requests go only while the tab is still the session's account and
//   workspace (the fetch wrapper names the tab's current ones,
//   shared/lib/utils.js): otherwise the session waits, its typing kept.
// - A decision on the page's file hunks first waits for its save
//   (chat/noteReview.js registerFileFlush), as does setting the page to
//   Reading (app/App.jsx enterReading); one that wrote the file (Reject,
//   Undo, Redo) has it read again, since the page may name no new version
//   (a save put back before a round took it).
import { useSyncExternalStore } from "react";
import { Annotation, ChangeSet } from "@codemirror/state";
import { redo as redoCmd, undo as undoCmd } from "@codemirror/commands";
import { AGENT_RETRY_MS, changesBetween, rebase, saveDue, textOf } from "./viewers/textEdit.js";
import { noteReview } from "../chat/noteReview.js";
import { t } from "../shared/i18n/i18n.js";

// The mark on a transaction the session gives the view (a version that
// arrived, a draft restored): no typing of the person's, so the viewer
// does not hand it back.
export const remoteEdit = Annotation.define();

const SYSTEM = {
  // (method, path, body) → the answer's JSON, throwing the API's error
  // (`status`, `data`) as apiJson does; the app hands its own.
  request: () => Promise.reject(new Error("The file editor is not connected")),
  // The tab's account and workspace now: {account, ws}.
  identity: () => ({ account: "", ws: "" }),
  storage: typeof localStorage !== "undefined" ? localStorage : null,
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

const DRAFT_PREFIX = "gamma-text-draft:";
const draftKey = (account, ws, pageId) => `${DRAFT_PREFIX}${account}:${ws}:${pageId}`;
// How often a draft is written to localStorage while typing goes on (ms).
const DRAFT_EVERY_MS = 1000;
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

// Whether the page's file holds typing not saved yet (unsent or on its
// way), for the account and workspace open.
export function fileHasPending(pageId) {
  return !!heldSession(pageId)?.hasPending();
}

// Save the page's typing now: resolves true once nothing is left to save
// (or there was nothing), false when a refusal stopped it.
export function flushFile(pageId) {
  const session = heldSession(pageId);
  return session ? session.flush() : Promise.resolve(true);
}

// The views editing a file now, for the app's Undo and Redo (App's undo
// command, which a key in the code view reaches: the view keeps no undo
// keys of its own, so a rebound Undo is the file's too).
const editors = new Set();
export function registerFileEditor(view) {
  editors.add(view);
  return () => { editors.delete(view); };
}
// One step of the file's own undo history in the editing view whose text
// holds `el` (the focused element): true when it stepped, false when there
// was nothing to step, null when `el` is in no editing view's text (Find's
// row and the comment column stand in the view's DOM, outside its text,
// and keep their own undo).
export function stepFileHistory(el, redo) {
  const view = [...editors].find((v) => v.contentDOM.contains(el));
  if (!view) return null;
  return (redo ? redoCmd : undoCmd)(view);
}

function createSession({ account, ws, pageId, key }) {
  const listeners = new Set();
  const sinks = new Set(); // the viewers attached: {apply(changes)}
  let base = null; // {text (a CodeMirror Text), hash}
  let doc = null; // the person's text now
  let local = null; // the typing from base.text to doc
  // the save on its way, or one whose answer was lost (`unknown`): the
  // text sent, the typing it holds (from base) and the typing since
  let inflight = null;
  let first = 0, last = 0; // the first and the latest edit not sent
  let chain = Promise.resolve(); // the requests, one at a time
  let timer = null, timerKind = "";
  let retryIn = RETRY_FIRST_MS;
  let opening = null;
  let draftAt = 0, draftTimer = null;
  let unregister = null;
  let holds = 0; // the viewers that hold the session (`hold`)
  let state = { phase: "idle", editable: false, reason: "", status: "saved", note: "", hash: "", dirty: false, restore: null };
  let waiters = [];

  // Undoing a replacement can leave a ChangeSet that replaces text with
  // itself. Drop it before a later rebase can reinsert the old text.
  const effectiveChanges = (changes, from) => !changes.empty && doc.eq(from) ? ChangeSet.empty(doc.length) : changes;
  const dirty = () => !!local && !local.empty;
  const pending = () => !!inflight || dirty();
  const emit = (patch = {}) => {
    state = { ...state, ...patch, hash: base?.hash || "", dirty: dirty() };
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
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  const setTimer = (kind, ms, fn = save) => {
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

  // --- the draft in localStorage ------------------------------------------
  const storageKey = draftKey(account, ws, pageId);
  const readDraft = () => {
    try {
      const raw = env.storage?.getItem(storageKey);
      const draft = raw ? JSON.parse(raw) : null;
      return draft && typeof draft.text === "string" ? draft : null;
    } catch {
      return null;
    }
  };
  const writeDraft = () => {
    if (draftTimer) env.clearTimer(draftTimer);
    draftTimer = null;
    draftAt = env.now();
    if (!base || !doc) return;
    try {
      // with nothing to keep, an earlier draft still offered (`restore`)
      // stays for a later session; typing now is kept over it, the offered
      // one held in memory for Restore
      if (!pending()) {
        if (state.restore) env.storage?.setItem(storageKey, JSON.stringify(state.restore.draft));
        else env.storage?.removeItem(storageKey);
        return;
      }
      const draft = { hash: base.hash, base: base.text.toString(), text: doc.toString(), at: new Date(env.now()).toISOString() };
      try {
        env.storage?.setItem(storageKey, JSON.stringify(draft));
      } catch {
        // too large for the storage with its base: the typing alone, laid
        // over whatever the file holds when it is restored
        env.storage?.setItem(storageKey, JSON.stringify({ ...draft, base: null }));
      }
    } catch {
      // no storage: the typing lives as long as the tab
    }
  };
  const keepDraft = () => {
    if (draftTimer) return;
    const wait = DRAFT_EVERY_MS - (env.now() - draftAt);
    if (wait <= 0) writeDraft();
    else draftTimer = env.setTimer(writeDraft, wait);
  };

  // --- the views ------------------------------------------------------------
  const give = (changes) => {
    if (changes.empty) return;
    for (const sink of sinks) sink.apply(changes);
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
  // With other edits still pending, undo can leave a replacement of a
  // range by itself. Check adjacent changes together too (delete, then
  // restore). Keep the boundaries of the remaining edits when mapping.
  const localToMap = () => {
    if (local.empty) return local;
    const reverted = [], kept = [];
    const unchanged = (from, to, insert) => to - from === insert.length && insert.eq(base.text.slice(from, to));
    local.iterChanges((from, to, _a, _b, insert) => {
      if (unchanged(from, to, insert)) reverted.push({ from, to });
    });
    let i = 0;
    local.iterChanges((from, to, _a, _b, insert) => {
      if (reverted[i]?.to < from) i++;
      if (reverted[i]?.from <= from || unchanged(from, to, insert)) return;
      kept.push({ from, to, insert });
    }, true);
    return ChangeSet.of(kept, local.length);
  };
  // Acknowledgement and an undo to the saved version end the same wait.
  const saved = (patch = {}) => {
    clearTimer();
    first = last = 0;
    retryIn = RETRY_FIRST_MS;
    emit({ status: "saved", note: "", ...patch });
    writeDraft();
  };

  // `snap` ({text, hash}) is the disk's version now: laid under the typing.
  const take = (snap) => {
    const text = textOf(snap.text);
    if (!base) {
      base = { text, hash: snap.hash };
      doc = text;
      local = ChangeSet.empty(text.length);
      const draft = readDraft();
      const restore = draft && draft.text !== text.toString() ? { at: draft.at || "", draft } : null;
      if (draft && !restore) env.storage?.removeItem(storageKey);
      first = last = 0;
      retryIn = RETRY_FIRST_MS;
      emit({ phase: "ready", editable: true, reason: "", restore, status: "saved", note: "" });
      return;
    }
    if (inflight?.unknown) {
      if (text.eq(inflight.text)) { acknowledged(snap.hash); return; } // the save got through: its answer was lost
      inflight = null; // it did not: its typing is still `local`'s
    }
    if (snap.hash === base.hash || text.eq(base.text)) {
      const changed = snap.hash !== base.hash;
      if (changed) base = { text: base.text, hash: snap.hash };
      if (!pending() && state.editable && state.status !== "saved") saved();
      else if (changed) emit();
      return;
    }
    // Another writer may have made exactly the same edit. Mapping the
    // two insertions over each other would duplicate the inserted text.
    if (dirty() && text.eq(doc)) {
      base = { text: doc, hash: snap.hash };
      local = ChangeSet.empty(doc.length);
      saved();
      return;
    }
    const remote = changesBetween(base.text, text);
    const moved = rebase(remote, localToMap());
    doc = moved.remote.apply(doc);
    local = effectiveChanges(moved.local, text);
    base = { text, hash: snap.hash };
    give(moved.remote);
    if (!pending() && state.editable) { saved(); return; }
    emit();
    if (!pending()) return;
    first = first || env.now();
    last = last || first;
    schedule();
    keepDraft();
  };

  // The disk's version read now, within the queue's turn: laid under the
  // typing (`take`). No work folder's text file here (404), or one that
  // cannot be edited (400: too large, a line too long, not UTF-8): read-
  // only, the typing not saved kept in the draft, offered again once it can
  // be edited. Another failure: said, and tried again while typing waits.
  const readDisk = async () => {
    if (!here()) { if (pending()) emit({ status: "elsewhere", note: "" }); return; }
    let snap;
    try {
      snap = await env.request("GET", `/folder-links/page/${encodeURIComponent(pageId)}/text`);
    } catch (err) {
      const why = refusalOf(err);
      if (why.status === 404 || why.status === 400) {
        writeDraft();
        dropWaiters(); // the draft is safe, but its edits did not reach disk
        base = doc = local = null;
        inflight = null;
        clearTimer();
        emit({ phase: why.status === 404 ? "gone" : "readonly", editable: false, reason: why.status === 400 ? why.text : "" });
        return;
      }
      if (!base) {
        emit({ phase: "error", editable: false, reason: why.text });
        retryLater(() => session.open());
        return;
      }
      emit({ status: "refused", note: t("Could not read the file: {message}", { message: why.text }) });
      if (pending()) retryLater(readThenSave);
      return;
    }
    if (!snap || typeof snap.text !== "string") return;
    take({ text: snap.text, hash: String(snap.hash || "") });
    return true;
  };
  // A read of the disk (one at a time, after any save on its way).
  const read = () => enqueue(readDisk);
  // A failed read keeps its retry timer. Sending the stale hash instead
  // would start another file_changed round immediately.
  const readThenSave = () => read().then((ok) => { if (ok && pending()) save(); });

  const acknowledged = (hash) => {
    base = { text: inflight.text, hash };
    local = inflight.unsent;
    inflight = null;
    retryIn = RETRY_FIRST_MS;
    if (pending()) {
      emit({ status: "pending", note: "" });
      schedule();
      keepDraft();
    } else {
      saved();
      if (!sinks.size) session.release(); // the viewer left meanwhile
    }
  };

  const schedule = () => {
    if (!pending() || inflight) return;
    if (timerKind === "agent" || timerKind === "retry") return; // its own wait
    setTimer("save", saveDue({ first, last }) - env.now());
  };

  // The typing out now (one save at a time, after any read on its way).
  const save = () => enqueue(async () => {
    clearTimer();
    if (!base || !state.editable) { dropWaiters(); return; }
    if (inflight?.unknown) { await readDisk(); if (inflight || !base) return; }
    if (!pending()) { saved(); return; }
    if (!here()) { emit({ status: "elsewhere", note: "" }); return; }
    const sent = { text: doc, sent: local, unsent: ChangeSet.empty(doc.length), unknown: false };
    inflight = sent;
    first = last = 0;
    emit({ status: "saving", note: "" });
    let answer;
    try {
      answer = await env.request("PUT", `/folder-links/page/${encodeURIComponent(pageId)}/text`,
        { text: sent.text.toString(), hash: base.hash });
    } catch (err) {
      refused(sent, refusalOf(err));
      return;
    }
    acknowledged(String(answer?.hash || ""));
  });
  // A flush asked of a session that cannot save (read-only now) is told at
  // once whether anything is left.
  const dropWaiters = () => {
    const left = waiters;
    waiters = [];
    for (const w of left) w(!pending());
  };
  // A save refused (`why`: refusalOf's): the typing it sent is the
  // session's again, with what was typed since.
  const refused = (sent, why) => {
    first = first || env.now();
    last = last || first;
    if (!why.status) {
      // no answer: it may have been written; the next save reads first
      sent.unknown = true;
      emit({ status: "refused", note: t("Could not save the file: {message}", { message: why.text }) });
      retryLater();
      return;
    }
    inflight = null;
    if (why.status === 423) {
      emit({ status: "reading", editable: false, note: t("This page is set to Reading, so the file is read-only here.") });
      writeDraft();
      return;
    }
    if (why.status === 409 && why.conflict === "file_changed") {
      // the disk holds another version: read it, lay it under, save again
      readThenSave();
      emit({ status: "pending", note: "" });
      return;
    }
    if (!pending()) { saved(); return; } // undone while the refused save was out
    if (why.status === 409 && why.conflict === "agent_working") {
      emit({ status: "waiting", note: t("An agent is working in this folder; your edits are saved when it is done.") });
      setTimer("agent", AGENT_RETRY_MS);
      return;
    }
    if (why.status >= 500) {
      emit({ status: "refused", note: t("Could not save the file: {message}", { message: why.text }) });
      retryLater();
      return;
    }
    if (why.status === 409 && PASSING.has(why.conflict)) {
      // the folder syncing, the file held a moment: the server's sentence
      emit({ status: "refused", note: why.text });
      writeDraft();
      retryLater();
      return;
    }
    // paused, refused; too large, a line too long, binary, too large to
    // track: said, tried again on the next edit or when the viewer comes
    // back
    emit({ status: "refused", note: why.text });
    writeDraft();
  };

  const session = {
    pageId,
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
    // Read the file to edit it, once (again after a refusal to edit it).
    open() {
      if (state.phase === "ready") {
        // editable again (the page no longer set to Reading): the file read
        // again, and the typing kept meanwhile saved
        if (!state.editable) {
          emit({ editable: true, status: pending() ? "pending" : "saved", note: "" });
          if (pending()) readThenSave();
          else read();
        }
        return Promise.resolve();
      }
      if (!opening) {
        emit({ phase: "loading" });
        opening = read().finally(() => { opening = null; });
      }
      return opening;
    },
    // A new version of the file was announced: read it and lay it under.
    refresh() {
      if (state.phase !== "ready") return session.open();
      return read();
    },
    // The person typed (`changes`, a ChangeSet on doc: CodeMirror's own).
    edit(changes) {
      if (!base || changes.empty) return;
      applyLocal(changes);
      if (!pending()) { saved(); return; }
      if (state.status === "refused" && timerKind !== "retry") clearTimer();
      // told only when the bar changes (not on every key)
      if (["saved", "refused", "elsewhere"].includes(state.status)) emit({ status: "pending", note: "" });
      else if (dirty() !== state.dirty) emit();
      schedule();
      keepDraft();
    },
    // Save now: resolves true once nothing is left to save, false when a
    // refusal stopped it.
    flush() {
      if (!pending()) return Promise.resolve(true);
      if (!state.editable) return Promise.resolve(false); // read-only now: it cannot be saved
      const done = new Promise((resolve) => { waiters.push(resolve); });
      if (!inflight || inflight.unknown) save();
      return done;
    },
    hasPending: pending,
    // A save on its way, or typing about to be sent (due on its timer, or
    // after a read): what leaving the tab now would lose. Not the lasting
    // states (refused, waiting for an agent, Reading, another workspace),
    // whose typing the draft holds already.
    sending: () => pending() && ["pending", "saving"].includes(state.status) && timerKind !== "retry" && timerKind !== "agent",
    // The viewer is back on the page, which may let a refused save through.
    poke() {
      if (pending() && (!inflight || inflight.unknown) && ["refused", "elsewhere"].includes(state.status) && timerKind !== "retry") save();
    },
    // The typing of an earlier session (`state.restore`), laid over the
    // version read now, as typing to save; or let go.
    restoreDraft() {
      const draft = state.restore?.draft;
      if (!draft || !base) return;
      let mine;
      if (typeof draft.base === "string" && draft.hash !== base.hash) {
        const was = textOf(draft.base);
        mine = rebase(changesBetween(was, base.text), changesBetween(was, draft.text)).local;
      } else {
        mine = changesBetween(base.text, draft.text);
      }
      const onDoc = mine.map(localToMap());
      applyLocal(onDoc);
      give(onDoc);
      if (!pending()) { saved({ restore: null }); return; }
      emit({ restore: null, status: "pending", note: "" });
      writeDraft();
      schedule();
    },
    discardDraft() {
      env.storage?.removeItem(storageKey);
      emit({ restore: null });
      writeDraft();
    },
    // A viewer shows the page while it is mounted, whether it edits or not:
    // the session is not let go meanwhile (so the viewer never keeps one the
    // tab no longer holds). Returns what lets go of it, which lets the
    // session go a moment later (a remount by React's StrictMode holds it
    // again first) unless it still has typing to save or a draft offered.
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
        sinks.delete(sink);
        session.release();
      };
    },
    release() {
      if (holds || sinks.size || pending() || state.restore) return;
      session.dispose();
    },
    // Let go whatever it holds: its timers, its flush, its place.
    dispose() {
      clearTimer();
      if (draftTimer) env.clearTimer(draftTimer);
      unregister?.();
      if (sessions.get(key) === session) sessions.delete(key);
    },
    // The draft written now (the tab is closing).
    persist: () => { if (pending()) writeDraft(); },
  };
  // Decisions on the page's file hunks wait for its save; one that could
  // not be saved stops the decision. True when typing was saved.
  unregister = noteReview.registerFileFlush(pageId, async () => {
    if (!here() || !pending()) return false;
    if (!(await session.flush())) {
      throw new Error(t("Your edits to this file are not saved yet, so nothing was decided: {why}", { why: state.note || t("not saved") }));
    }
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
