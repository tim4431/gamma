// Enabled only in the local development server or with ?extensions=debug.
// The copyable log contains host metadata. Keep the original exception,
// which may contain user input, in the developer's console.
export function createDiagnostics() {
  let lines = [];
  let seq = 0;
  const listeners = new Set();
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    snapshot: () => lines,
    record(item, phase, failed, error, timing) {
      const location = (stack) => typeof stack === "string" && stack.match(/ui\.js(?:\?[^\s:()]*)?:(\d+):(\d+)/);
      const source = location(error?.stack) || location(timing?.caller);
      const where = source ? " ui.js:" + source[1] + ":" + source[2] : "";
      const code = Number.isInteger(error?.status) ? " HTTP " + error.status : "";
      const kind = ["storage", "build", "settings"].includes(error?.data?.kind) ? " " + error.data.kind : "";
      const result = failed ? "failed" + code + kind : "ok";
      const elapsed = timing ? " · " + Math.round(performance.now() - timing.start) + " ms" : "";
      const text = item.id + "@" + item.build + " · " + phase + " · " + result + where + elapsed;
      if (failed) console.warn(text, error);
      lines = [...lines.slice(-199), { key: ++seq, timeMs: Date.now(), text, tone: failed ? "error" : "" }];
      for (const fn of listeners) fn();
    },
  };
}
