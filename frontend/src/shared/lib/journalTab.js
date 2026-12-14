// A draft belongs to the tab still working on it. The lock dies with
// that tab, including on a crash. Without Web Locks the recovery offer
// can include a live tab's draft, but each tab still writes its own key.
export function journalOwner(prefix) {
  const id = Math.random().toString(36).slice(2, 12);
  let held = false;
  function hold() {
    if (held) return;
    held = true;
    try {
      globalThis.navigator?.locks?.request?.(prefix + id, () => new Promise(() => {}))?.catch?.(() => {});
    } catch { /* no Web Locks */ }
  }
  async function alive(tab) {
    if (!tab) return false;
    if (tab === id) return true;
    try {
      const state = await globalThis.navigator?.locks?.query?.();
      return !!state?.held?.some((lock) => lock.name === prefix + tab);
    } catch { return false; }
  }
  return { id, hold, alive };
}
