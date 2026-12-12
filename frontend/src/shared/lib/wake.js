// Coming back to the window: what another tab, device or member changed
// meanwhile is read again when the window takes the focus or its page is
// shown again. A tab or window brought back fires both, a moment apart
// (visibilitychange, then focus): they are one wake, and a read that
// listens to both makes one request for it, not two.

// How close two events are to be the same wake.
export const WAKE_PAIR_MS = 1000;
// The least time a listing read on each wake waits after its last read that
// succeeded (useReminders.js, useNotices.js), as App's own wake pulls do.
export const WAKE_READ_MS = 15000;

// `fn()` on each wake, never while the page is hidden; returns what stops it.
export function onWake(fn) {
  let last = -Infinity;
  const wake = () => {
    if (document.visibilityState === "hidden") return;
    const now = Date.now();
    if (now - last < WAKE_PAIR_MS) return;
    last = now;
    fn();
  };
  window.addEventListener("focus", wake);
  document.addEventListener("visibilitychange", wake);
  return () => {
    window.removeEventListener("focus", wake);
    document.removeEventListener("visibilitychange", wake);
  };
}
