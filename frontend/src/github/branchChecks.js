// Cache one tip per folder and branch in this account's workspace session. A visible
// owner checks only the branch name and repository identity in the background.
const CHECK_MS = 10 * 60 * 1000;

export function watchBranch(tips, key, read, show) {
  let timer, stopped = false;
  function schedule() {
    const tip = tips.get(key);
    if (tip?.head) show(tip.head);
    // A short first delay avoids requests while rapidly switching files.
    const delay = tip ? Math.max(0, tip.checked + CHECK_MS - Date.now()) : 1200;
    timer = setTimeout(async () => {
      if (tips.get(key) === tip) {
        try {
          const { head } = await read();
          // An explicit check, pull or push may have completed in the meantime.
          if (tips.get(key) === tip) tips.set(key, { head, checked: Date.now() });
        } catch {
          // The dialog reports errors. Back off here even while switching files.
          if (tips.get(key) === tip) tips.set(key, { head: tip?.head, checked: Date.now() });
        }
      }
      if (!stopped) schedule();
    }, delay);
  }
  schedule();
  return () => { stopped = true; clearTimeout(timer); };
}
