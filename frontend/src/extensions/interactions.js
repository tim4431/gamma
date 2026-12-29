import { normalizeDialog, normalizeForm } from "./forms.js";

// Top-level questions share a FIFO across the workspace. A mounted form
// or custom dialog may itself await a question from the same client.
// Queue those under it, keeping sibling order and the parent's draft.
export function createQuestions() {
  const listeners = new Set();
  const roots = [];
  let top = null;
  let serial = 0;
  function show(question) {
    top = question;
    for (const fn of listeners) fn();
  }
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    snapshot: () => top,
    ask(owner, item, kind, options) {
      return new Promise((resolve) => {
        let parent = top?.owner === owner ? top : null;
        while (parent && !parent.mounted) parent = parent.parent;
        const queue = parent ? parent.children : roots;
        const question = {
          owner, item, kind, options, id: ++serial, parent, children: [],
          mount() {
            question.mounted = kind === "form" || kind === "dialog";
            return () => { question.mounted = false; };
          },
          cancel() {
            for (const child of question.children) child.cancel();
            resolve(kind === "confirm" ? false : null);
          },
          answer(value) {
            if (top !== question) return;
            queue.shift();
            resolve(value);
            show(queue[0] || parent);
          },
        };
        queue.push(question);
        if (parent === top) show(question);
      });
    },
    cancel(owner) {
      for (let i = roots.length - 1; i >= 0; i--) {
        const question = roots[i];
        if (question.owner !== owner) continue;
        question.cancel();
        roots.splice(i, 1);
      }
      if (top?.owner === owner) show(roots[0] || null);
    },
  };
}

// Copy only the fields the host renders. A package can keep editing its
// draft without changing a question that is waiting behind another one.
function questionOptions(kind, input) {
  if (typeof input === "string") input = { [kind === "prompt" ? "label" : "message"]: input };
  if (!input || typeof input !== "object") throw new TypeError("Expected question options.");
  const opts = {};
  for (const key of ["title", "message", "label", "value", "placeholder", "confirmLabel", "cancelLabel"]) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "string") throw new TypeError(key + " must be text.");
    opts[key] = input[key];
  }
  for (const key of ["required", "multiline", "danger"]) opts[key] = input[key] === true;
  if (kind === "prompt" && input.maxLength !== undefined) {
    if (!Number.isSafeInteger(input.maxLength) || input.maxLength < 1 || opts.value?.length > input.maxLength) {
      throw new TypeError("maxLength must be positive and fit the initial value.");
    }
    opts.maxLength = input.maxLength;
  }
  if (kind === "pick") {
    if (!Array.isArray(input.items)) throw new TypeError("Expected items for pick.");
    const values = new Set();
    opts.items = input.items.map((it) => {
      const row = typeof it === "string" ? { label: it, value: it } : it;
      if (typeof row?.label !== "string" || !row.label.trim() || typeof row.value !== "string" || values.has(row.value)) {
        throw new TypeError("Each choice needs a label and a unique string value.");
      }
      values.add(row.value);
      return { label: row.label, value: row.value, disabled: row.disabled === true,
        description: typeof row.description === "string" ? row.description : "" };
    });
    if (!opts.items.some((it) => !it.disabled)) throw new TypeError("Expected at least one enabled choice.");
  }
  return opts;
}

export function createInteractions(item, host, current, trace = (_, run) => run()) {
  const owner = {};
  let disposed = false;
  const ask = (kind, normalize = (input) => questionOptions(kind, input)) => async (input) => {
    current();
    return trace("ui." + kind, () => host.questions.ask(owner, item, kind, normalize(input)));
  };
  // A new notice supersedes the previous notice from this client. Progress
  // entries can coexist and remain until the caller finishes or goes away.
  const live = new Set();
  let notice;
  let next = 0;
  const channel = "extension:" + item.id + ":" + host.instance + ":";
  function message(input, progress = false) {
    current();
    const { text, level = "info", action, duration = action || level === "error" ? 8000 : 3000 } =
      typeof input === "string" ? { text: input } : input;
    if (typeof text !== "string" || !text.trim()) throw new TypeError("Expected a message.");
    if (!["success", "info", "warning", "error"].includes(level)) throw new TypeError("Unknown message level.");
    if (!Number.isFinite(duration) || duration < 0 || duration > 2147483647) throw new TypeError("Invalid message duration.");
    if (action && (typeof action.label !== "string" || !action.label.trim() || typeof action.run !== "function")) {
      throw new TypeError("Expected an action with a label and run function.");
    }
    if (!progress) notice?.close();
    const key = channel + ++next;
    let timer;
    function close() {
      if (!live.delete(close)) return;
      if (notice?.close === close) notice = null;
      clearTimeout(timer);
      host.postPill(key, null);
    }
    const button = action && { label: action.label, run: async () => {
      if (!live.has(close)) return;
      close();
      try { current(); await trace("message action", () => action.run()); }
      catch (err) {
        if (disposed) return;
        try { current(); } catch { return; }
        host.status(String(err?.message ?? err));
      }
    } };
    function update(msg) {
      if (!live.has(close)) return;
      current();
      host.postPill(key, { msg: String(msg), level, error: level === "error", spinner: progress, question: !progress, action: button,
        dismiss: !progress && !duration ? close : undefined, extension: item.id });
    }
    live.add(close);
    update(text);
    if (!progress) {
      notice = { close };
      if (duration) timer = setTimeout(close, duration);
      return { close };
    }
    return { update, close };
  }
  return {
    ui: { prompt: ask("prompt"), confirm: ask("confirm"), pick: ask("pick"),
      form: ask("form", normalizeForm), dialog: ask("dialog", normalizeDialog),
      message: (input) => message(input), progress: (text) => message({ text }, true) },
    dispose() {
      disposed = true;
      host.questions?.cancel(owner);
      for (const close of live) close();
    },
  };
}
