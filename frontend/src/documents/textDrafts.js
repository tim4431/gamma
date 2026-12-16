// Crash recovery is independent of publishing (textSessions.js). Each
// tab writes only its own draft. Another tab's save cannot erase it.
// The old single-record key is still read and offered for recovery.
import { journalOwner } from "../shared/lib/journalTab.js";

const OWNER = journalOwner("gamma-text-tab-");
const PREFIX = "gamma-text-draft:";

export function textDrafts({ account, ws, pageId, storage, owner = OWNER }) {
  const legacy = `${PREFIX}${account}:${ws}:${pageId}`;
  const prefix = `${PREFIX}${JSON.stringify([account, ws, pageId])}:`;
  const key = prefix + owner.id;
  const current = (entry) => {
    try { return storage.getItem(entry.key) === entry.raw; }
    catch { return true; } // the copy in memory may now be the only one
  };
  const remove = (entry) => {
    try {
      if (!entry) storage?.removeItem(key);
      else if (storage?.getItem(entry.key) === entry.raw) storage.removeItem(entry.key);
      return true;
    } catch { return false; }
  };

  // Do not take ownership of an offered draft until it has been restored
  // or explicitly discarded. Ignore an entry changed during a lock query.
  async function offers(text) {
    const list = [];
    try {
      const keys = [legacy];
      for (let i = 0; i < storage?.length; i++) {
        const name = storage.key(i);
        if (name?.startsWith(prefix) && name !== key) keys.push(name);
      }
      for (const name of keys) {
        const raw = storage?.getItem(name);
        if (!raw) continue;
        let draft;
        try { draft = JSON.parse(raw); } catch { continue; }
        if (typeof draft?.text !== "string" || await owner.alive(draft.tab) || raw !== storage.getItem(name)) continue;
        const entry = { key: name, raw, draft, at: draft.at || "" };
        if (draft.text === text) remove(entry);
        else list.push(entry);
      }
    } catch { /* storage unavailable: a failed write will say so */ }
    return list.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }

  function write({ base, doc, sent, at }) {
    if (!storage) return false;
    owner.hold();
    const draft = { hash: base.hash, base: base.text.toString(), text: doc.toString(), at: new Date(at).toISOString(), tab: owner.id };
    // The answer to a write may be lost. The server could hold that
    // text already, even after more typing in this window.
    if (sent) draft.sent = sent.eq(doc) ? true : sent.toString();
    try {
      storage.setItem(key, JSON.stringify(draft));
      return true;
    } catch {
      // A full store may still have room for the actual text. Restoration
      // without a known base needs a choice if the disk version changed.
      try {
        storage.setItem(key, JSON.stringify({ ...draft, base: null, sent: sent ? true : undefined }));
        return true;
      } catch { return false; }
    }
  }
  return { offers, current, write, remove };
}
