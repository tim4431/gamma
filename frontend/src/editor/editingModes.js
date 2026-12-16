// The account's Editing / Reviewing, one choice per editing surface: the
// notes (the account pref "ai-review") and a page's source file in the code
// view ("file-review"), each set from its own switcher (editor/ReviewMode.jsx
// ModeMenu) and never by the other's. In Reviewing the account's edits on
// that surface, and its AI's, are made at once as suggestions; the server
// reads the pref of the surface an edit changes (gamma/agent_changes.py
// `reviewing`, `file_reviewing`), so the client only shows and sets it.
// Reading is a page's, per surface too (editor/pageReading.js); `useMode`
// joins the two into the switcher's word.
//
// The mode is read as a switcher mounts and as its menu opens, on the
// window event gamma:review-mode (the server's {t: "review_mode", key} to
// the account's tabs, and a socket that joined again), so a switch in
// another tab or on another device shows. A switch shows at once, is
// written through PUT /api/prefs/<key> and is put back when the write
// fails. Per surface, a read's answer is left when a newer read was sent,
// or when a write was on its way as it was sent or was sent since (the
// server may have answered it before the write), so no read undoes a
// switch; a failed write puts the mode back unless a newer one was sent.
import { useSyncExternalStore } from "react";
import { pageReading, useReading } from "./pageReading.js";

export const SURFACES = ["notes", "file"];
const KEY = { notes: "ai-review", file: "file-review" };
// The surface a pref key names (the server's nudge), null for another key.
export const surfaceOfKey = (key) => SURFACES.find((surface) => KEY[surface] === key) || null;

let reviewing = { notes: false, file: false };
const listeners = new Set();
const io = Object.fromEntries(SURFACES.map((surface) => [surface, { read: 0, write: 0, writing: 0 }]));
// The requests: `(path, init)` → the answer, throwing the API's error. The
// app hands its own (app/App.jsx, apiJson), as a test does.
let request = () => Promise.reject(new Error("The editing modes are not connected"));

function put(surface, on) {
  if (reviewing[surface] === on) return;
  reviewing = { ...reviewing, [surface]: on };
  for (const listener of listeners) listener();
}

async function loadOne(surface) {
  const state = io[surface];
  const seq = ++state.read;
  const since = state.writing ? -1 : state.write;
  let answer;
  try {
    answer = await request(`/prefs/${KEY[surface]}`);
  } catch {
    return; // the server away leaves the mode as last known
  }
  if (seq !== state.read || state.writing || since !== state.write) return;
  put(surface, answer?.value === true);
}

export const editingModes = {
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: () => reviewing,
  setRequest(fn) { request = fn; },
  // Whether the account is Reviewing on `surface`, as last known.
  reviewing: (surface = "notes") => reviewing[surface] === true,
  // The mode of `surface` read again (GET /api/prefs/<key>: true is
  // Reviewing); both surfaces when none is named.
  load(surface = null) {
    return Promise.all((surface ? [surface] : SURFACES).map(loadOne));
  },
  // Switch `surface` to Reviewing (`on`) or Editing.
  async setReviewing(surface, on) {
    const state = io[surface];
    const was = reviewing[surface];
    const seq = ++state.write;
    state.writing += 1;
    put(surface, !!on);
    try {
      await request(`/prefs/${KEY[surface]}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value: !!on }),
      });
    } catch (err) {
      if (seq === state.write) put(surface, was);
      throw err;
    } finally {
      state.writing -= 1;
    }
  },
  // Choose `value` ("editing", "reviewing" or "reading") for `surface` of
  // the page `pageId`. What is being written there lands first, under the
  // mode it was typed in (`flush(pageId, surface, value)`, the app's, which
  // throws when it could not, and then nothing changes; or hands back what
  // to send once the new mode is in place, for typing only it takes, of
  // other pages than one set to Reading); then Reading is set, or the
  // account's mode is, what the flush handed back sent, and only then is a
  // Reading of that surface lifted, so the writes it lets through go under
  // the new mode.
  async choose(pageId, surface, value, flush) {
    const reading = pageReading.reading(pageId, surface);
    const now = reading ? "reading" : reviewing[surface] ? "reviewing" : "editing";
    if (value === now) return;
    const then = await flush(pageId, surface, value);
    if (value === "reading") { await pageReading.setReading(pageId, true, surface); return; }
    if ((value === "reviewing") !== reviewing[surface]) await editingModes.setReviewing(surface, value === "reviewing");
    if (typeof then === "function") then();
    if (reading) await pageReading.setReading(pageId, false, surface);
  },
  // Hear the server's word on `target` (the window): gamma:review-mode,
  // whose `key` names the pref that changed (none: read both).
  listen(target) {
    if (typeof target?.addEventListener !== "function") return () => {};
    const onMode = (e) => { editingModes.load(surfaceOfKey(e.detail?.key)); };
    target.addEventListener("gamma:review-mode", onMode);
    return () => target.removeEventListener("gamma:review-mode", onMode);
  },
};

// Whether the account is Reviewing on `surface`.
export const useReviewing = (surface = "notes") => {
  const now = () => reviewing[surface] === true;
  return useSyncExternalStore(editingModes.subscribe, now, now);
};

// The switcher's word for `surface` of the page `pageId`: "reading" when
// the account set that surface of the page to Reading, else its mode.
export function useMode(pageId, surface = "notes") {
  const reading = useReading(pageId, surface);
  const on = useReviewing(surface);
  return reading ? "reading" : on ? "reviewing" : "editing";
}
