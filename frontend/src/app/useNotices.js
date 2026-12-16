// The red dot's feed: polls GET /api/notices slowly (and when someone comes
// back to the window, at most every 15 s), and records the ack when a
// Settings pane a notice points at is visited. `list` is the notices
// themselves (the account menu shows one row each). One instance, in App.jsx;
// SettingsDialog gets the value as a prop. Off in share views and for
// guests (the server answers an empty list for them anyway).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { API, apiJson } from "../shared/lib/utils";
import { onWake, WAKE_READ_MS } from "../shared/lib/wake.js";
import { summarizeNotices } from "./notices";

const POLL_MS = 5 * 60 * 1000;

export function useNotices(enabled) {
  const [list, setList] = useState([]);
  const listRef = useRef(list);
  listRef.current = list;
  const readAt = useRef(0); // when a read last came back
  const refresh = useCallback(async () => {
    if (!enabled) return;
    try {
      const data = await apiJson(`${API}/notices`);
      readAt.current = Date.now();
      const next = Array.isArray(data.notices) ? data.notices : [];
      // the same notices keep the list, and App renders nothing for them
      setList((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch {
      // stays as it was: the dot is a hint, never an error surface; the
      // next poll or wake tries again
    }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) { setList([]); return undefined; }
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    // Back in the window (shared/lib/wake.js): once per wake, and not within
    // WAKE_READ_MS of a read that came back.
    const stop = onWake(() => { if (Date.now() - readAt.current >= WAKE_READ_MS) refresh(); });
    return () => { clearInterval(timer); stop(); };
  }, [enabled, refresh]);
  // Visiting a pane resolves every notice pointing at it: the dot goes
  // right away, the server remembers the fingerprints so other tabs and
  // browsers agree on the next poll.
  const markSeen = useCallback((pane) => {
    const due = listRef.current.filter((n) => n.pane === pane);
    if (!due.length) return;
    setList((current) => current.filter((n) => n.pane !== pane));
    for (const notice of due) {
      apiJson(`${API}/notices/${encodeURIComponent(notice.id)}/seen`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fingerprint: notice.fingerprint }),
      }).catch(() => {});
    }
  }, []);
  const summary = useMemo(() => summarizeNotices(list), [list]);
  return useMemo(() => ({ ...summary, list, markSeen }), [summary, list, markSeen]);
}
