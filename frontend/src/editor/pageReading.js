// Reading: one page locked for this account alone, per editing surface, the
// third choice of each mode menu (editor/ReviewMode.jsx ModeMenu) beside
// the account's Editing and Reviewing (editor/editingModes.js): the notes
// (the page header's menu) and the page's source file (the code view's).
// Each is set and lifted alone. Nothing this account does changes the notes
// of a page it set to Reading: App's `readOnly` locks the page's tools
// while it is open (`useReading` of the open page), a tab group's view of
// it shows it as a viewer's (workspace/PagePane.jsx), a chat row's Accept,
// Undo and Redo of a change on it are disabled (chat/AgentChanges.jsx,
// Settings' connection changes), an agent's live preview is not drawn on
// it, the library does not rename it and the Move to page picker leaves it
// out; the server refuses the account's agents there and, as a backstop,
// the account's own writes to it (423 page_reading, gamma/page_reading.py).
// Its suggestions are drawn, not decided. A file set to Reading is read-only in the code
// view, its hunks drawn, not decided, and the server refuses the account's
// saves and decisions on it. Collaborators are not affected.
//
// The store holds the pages of the open workspace the account set to
// Reading, per surface. It is read whole (GET /api/reading → {pages,
// files}) as a workspace is applied, on each hello of the page's socket
// and as the window regains focus. A page is known on its own from its
// tree's answer (GET /api/blocks/<id>/subtree `reading` and `file_reading`,
// `knowTree`), in the batch that loads the page, so the page is never
// editable for a render; from the server's nudge to the account's tabs (the
// window event gamma:reading {ws, pageId, on, surface},
// collaboration/usePageCollab.js); and from a refusal (gamma:page-reading
// {pageId, surface}, shared/lib/utils.js), which catches a tab that had not
// heard yet. A switch (`setReading`) is written through PUT
// /api/pages/<id>/reading {on, surface}: Reading shows at once and is put
// back when the write fails, a lift shows once the server took it. The
// account's mode guards its reads so (editor/editingModes.js), here per
// page: a page switched or heard of since a read was sent (the whole set's,
// or its tree's) keeps what this tab knows over the read's answer, and
// while a write of it is on its way nothing heard of it counts (the write's
// answer decides), so no read that crossed a switch undoes it. Every
// function takes the surface last, the notes by default.
import { useEffect, useSyncExternalStore } from "react";
import { T, t } from "../shared/i18n/i18n.js";

const NOTES = "notes";
// Each editing surface, the one table of them: its set in the answer of GET
// /api/reading, its flag in a page's tree (GET /api/blocks/<id>/subtree),
// and what a change it holds says on its disabled buttons (`heldBy`).
const SURFACE = {
  notes: { set: "pages", tree: "reading", held: T("This page is set to Reading") },
  file: { set: "files", tree: "file_reading", held: T("This file is set to Reading") },
};
export const SURFACES = Object.keys(SURFACE);
let pages = Object.fromEntries(SURFACES.map((surface) => [surface, new Set()])); // the ids of the pages set to Reading, per surface
const listeners = new Set();
// The requests: `(path, init)` → the answer, throwing the API's error. The
// app hands its own (app/App.jsx, apiJson), as a test does.
let request = () => Promise.reject(new Error("Reading is not connected"));
// The workspace the store follows: the last one read whole. A nudge about
// another one is not this tab's.
let workspace = "";
// Each switch sent and each fact heard takes the next stamp; a page's
// surface keeps its newest (`touched`), and how many of its writes are on
// their way (`writing`), with its newest write's stamp (`wrote`), each
// keyed by `slot`. `readSeq`: the newest whole read sent, whose answer
// alone is taken.
let stamp = 0;
const touched = new Map();
const writing = new Map();
const wrote = new Map();
let readSeq = 0;
const slot = (pageId, surface) => `${surface}\u0000${pageId}`;
const known = (surface) => Object.hasOwn(SURFACE, surface);

function put(surface, next) {
  if (next === pages[surface]) return;
  pages = { ...pages, [surface]: next };
  for (const listener of listeners) listener();
}
// The surface's set with the page set to Reading (`on`) or not: the same
// set when it already is.
function withPage(surface, pageId, on) {
  const set = pages[surface];
  if (set.has(pageId) === on) return set;
  const next = new Set(set);
  if (on) next.add(pageId); else next.delete(pageId);
  return next;
}

export const pageReading = {
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: () => pages,
  // How the store reaches the server: `fn(path, init)` (app/App.jsx; tests).
  setRequest(fn) { request = fn; },
  // Whether the account set the page's `surface` to Reading, as last known.
  reading: (pageId, surface = NOTES) => !!pageId && !!pages[surface]?.has(pageId),
  // The workspace's Reading pages, read again (GET /api/reading → {pages,
  // files}); `ws`, the workspace now followed (the last one, by default).
  // The server away leaves them as last known.
  async loadReading(ws = workspace) {
    if (!ws) return;
    workspace = ws;
    const seq = ++readSeq;
    const sent = stamp;
    let answer;
    try {
      answer = await request("/reading");
    } catch {
      return;
    }
    if (seq !== readSeq || ws !== workspace) return;
    for (const [surface, { set }] of Object.entries(SURFACE)) {
      const held = (id) => writing.has(slot(id, surface)) || (touched.get(slot(id, surface)) || 0) > sent;
      const current = pages[surface];
      const next = new Set((Array.isArray(answer?.[set]) ? answer[set] : []).filter((id) => typeof id === "string" && id && !held(id)));
      for (const id of current) if (held(id)) next.add(id);
      put(surface, next.size === current.size && [...next].every((id) => current.has(id)) ? current : next);
    }
  },
  // The stamp a read of one page takes as it is sent (its tree's), handed
  // back with its answer to knowReading.
  mark: () => stamp,
  // What the server said of one page's `surface` (`on`: set to Reading): its
  // tree's answer, its nudge, a refusal. Not while a switch of it is on its
  // way; nor, for a read sent at `since` (mark()), when it was switched, a
  // switch of it answered or it was heard of after the read was sent.
  knowReading(pageId, on, since = null, surface = NOTES) {
    if (!pageId || typeof on !== "boolean" || !known(surface) || writing.has(slot(pageId, surface))) return;
    if (since !== null && (touched.get(slot(pageId, surface)) || 0) > since) return;
    touched.set(slot(pageId, surface), ++stamp);
    put(surface, withPage(surface, pageId, on));
  },
  // A page's tree's answer (GET /api/blocks/<id>/subtree), read since
  // `since` (mark()): what it says of each surface of the page.
  knowTree(pageId, tree, since) {
    for (const [surface, { tree: flag }] of Object.entries(SURFACE)) pageReading.knowReading(pageId, tree?.[flag], since, surface);
  },
  // Set the page's `surface` to Reading (`on`) or lift it, written to the
  // account (PUT /api/pages/<id>/reading {on, surface}). Reading is shown at
  // once and put back as it was when the write fails, whose error it throws;
  // a lift is shown once the server took it, so no save goes out under it
  // that the server still refuses (423). Neither over a newer switch of it
  // sent meanwhile. Its answer takes a stamp too: a read sent before it may
  // have been served before the write landed.
  async setReading(pageId, on, surface = NOTES) {
    if (!pageId || !known(surface)) return;
    const key = slot(pageId, surface);
    const was = pages[surface].has(pageId);
    const mine = ++stamp;
    touched.set(key, mine);
    wrote.set(key, mine);
    writing.set(key, (writing.get(key) || 0) + 1);
    if (on) put(surface, withPage(surface, pageId, true));
    try {
      await request(`/pages/${encodeURIComponent(pageId)}/reading`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on: !!on, surface }),
      });
      if (!on && wrote.get(key) === mine) put(surface, withPage(surface, pageId, false));
    } catch (err) {
      if (wrote.get(key) === mine) put(surface, withPage(surface, pageId, was));
      throw err;
    } finally {
      touched.set(key, ++stamp);
      const left = (writing.get(key) || 1) - 1;
      if (left) writing.set(key, left); else writing.delete(key);
    }
  },
  // Hear the server's word on `target` (the window): a page's nudge
  // (gamma:reading), a refusal (gamma:page-reading), and the whole set read
  // again as it regains focus. Returns what to call to stop.
  listen(target) {
    if (typeof target?.addEventListener !== "function") return () => {};
    const onNudge = (e) => {
      const { ws, pageId, on, surface = NOTES } = e.detail || {};
      if (!ws || ws === workspace) pageReading.knowReading(pageId, on, null, surface);
    };
    const onRefused = (e) => pageReading.knowReading(e.detail?.pageId, true, null, e.detail?.surface || NOTES);
    const onFocus = () => { pageReading.loadReading(); };
    target.addEventListener("gamma:reading", onNudge);
    target.addEventListener("gamma:page-reading", onRefused);
    target.addEventListener("focus", onFocus);
    return () => {
      target.removeEventListener("gamma:reading", onNudge);
      target.removeEventListener("gamma:page-reading", onRefused);
      target.removeEventListener("focus", onFocus);
    };
  },
};

// App's: while `on` (an account's tab, never a share view's), the store
// follows workspace `ws`, read whole as it is applied and again on each
// hello of the page's socket (`me`, usePageCollab's, a new object each
// time it connects), and hears the window.
export function useReadingStore({ ws, on, me }) {
  useEffect(() => (on ? pageReading.listen(window) : undefined), [on]);
  useEffect(() => { if (on && ws) pageReading.loadReading(ws); }, [on, ws]);
  useEffect(() => { if (on && me?.connected) pageReading.loadReading(); }, [on, me]);
}

// Whether the account set the page's `surface` to Reading. Each reads the
// store as it stands on the server's renderer too (a test draws a
// component so).
export const useReading = (pageId, surface = NOTES) => {
  const now = () => pageReading.reading(pageId, surface);
  return useSyncExternalStore(pageReading.subscribe, now, now);
};
// Every page whose notes are set to Reading (a set stable until one is set
// or lifted).
const notesPages = () => pages.notes;
export const useReadingPages = () => useSyncExternalStore(pageReading.subscribe, notesPages, notesPages);

// The surface a change edits (a journal row, a reply's action, a
// suggestion): a file's hunk the file, anything else the notes.
export const surfaceOf = (change) => (change?.kind === "file" || change?.type === "file" ? "file" : NOTES);
// Why a change waits, `change` landing on a surface of its page the account
// set to Reading by `sets` (useReadingSets'; the store's snapshot): the
// line its disabled buttons say, "" when it does not wait.
export function heldBy(sets, change) {
  const surface = surfaceOf(change);
  return sets?.[surface]?.has(change?.page_id ?? change?.pageId) ? t(SURFACE[surface].held) : "";
}
// Both surfaces' sets ({notes, file}), for heldBy.
export const useReadingSets = () => useSyncExternalStore(pageReading.subscribe, pageReading.getSnapshot, pageReading.getSnapshot);
