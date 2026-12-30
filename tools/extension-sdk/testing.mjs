// No DOM, timers, real service, browser credentials or disk state.
// Tests control answers, remote writes, failures and asynchronous completion.
export function mockGamma({ id = "test.extension", state: initial = {}, storage = {}, answers = [],
  actions = {}, commands = {}, pages = [], papers = [] } = {}) {
  const state = { revision: "0", settings: {}, storageVersion: 0, running: false, zone: "UTC",
    schedules: {}, permissions: {}, error: "", ...structuredClone(initial) };
  const data = new Map(Object.entries(structuredClone(storage)));
  const calls = [];
  const messages = new Map();
  const events = new Map();
  const replies = [...answers];
  const call = (method, ...args) => calls.push({ method, args });
  let next = 0;
  let notice;
  let revision = 0;
  function check(expected, write) {
    const kind = expected && (expected.revision !== state.revision ? "settings"
      : write && expected.storageVersion !== state.storageVersion ? "storage" : "");
    if (kind) throw Object.assign(new Error("Stale " + kind), { status: 409, data: { kind } });
  }
  async function update(changes, expected) {
    check(expected, true);
    const copy = structuredClone(changes);
    for (const [key, value] of Object.entries(copy.set || {})) data.set(key, value);
    for (const key of copy.delete || []) data.delete(key);
    return { version: ++state.storageVersion };
  }
  const ask = (method) => async (options) => {
    call("ui." + method, options);
    if (!replies.length) throw new Error("No mock answer for " + method);
    const answer = await replies.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  };
  function message(input, progress = false) {
    call(progress ? "ui.progress" : "ui.message", input);
    const key = ++next;
    if (!progress) {
      messages.delete(notice);
      notice = key;
    }
    const item = typeof input === "string" ? { text: input } : { ...input };
    messages.set(key, item);
    const close = () => { messages.delete(key); };
    if (item.action) item.action = { ...item.action, run: () => {
      if (!messages.has(key)) return;
      close();
      return input.action.run();
    } };
    return progress ? { close, update(text) { item.text = text; } } : { close };
  }
  const gamma = {
    id, calls, messages, answers: replies,
    ui: {
      prompt: ask("prompt"), pick: ask("pick"), confirm: ask("confirm"), form: ask("form"), dialog: ask("dialog"),
      message: (input) => message(input), progress: (text) => message(text, true),
    },
    showMessage: (text) => { call("showMessage", text); },
    async getState() { call("getState"); return structuredClone(state); },
    async configure(changes = {}, expected) {
      call("configure", changes);
      check(expected, false);
      for (const key of ["settings", "zone", "schedules"]) {
        if (changes[key] !== undefined) state[key] = structuredClone(changes[key]);
      }
      do { revision++; } while ("mock-" + revision === state.revision);
      state.revision = "mock-" + revision;
    },
    storage: {
      async list() { call("storage.list"); return [...data.keys()].map((key) => ({ key, updated: "" })); },
      async get(key) { call("storage.get", key); return structuredClone(data.get(key)); },
      set(key, value, expected) { call("storage.set", key, value); return update({ set: { [key]: value } }, expected); },
      delete(key, expected) { call("storage.delete", key); return update({ delete: [key] }, expected); },
      update(changes, expected) { call("storage.update", changes); return update(changes, expected); },
    },
    backend: {
      async call(name, args = {}) {
        call("backend.call", name, args);
        if (!Object.hasOwn(actions, name)) throw new Error("No mock action " + name);
        return actions[name](args);
      },
      async stop(job) { call("backend.stop", job); },
    },
    commands: { async execute(name, args = {}) {
      call("commands.execute", name, args);
      if (!Object.hasOwn(commands, name)) throw new Error("No mock command " + name);
      return commands[name](gamma, args);
    } },
    views: { open(view, target) { call("views.open", view, target); } },
    layouts: { apply(layout) { call("layouts.apply", layout); } },
    workspace: {
      id: "mock", pageId: null, importPdf: null, createPage: null,
      async pages() { return structuredClone(pages); }, async papers() { return structuredClone(papers); },
      async openPage(page) { call("workspace.openPage", page); gamma.workspace.pageId = page; },
    },
    events: { on(name, fn) {
      if (!events.has(name)) events.set(name, new Set());
      const set = events.get(name);
      set.add(fn);
      return () => set.delete(fn);
    } },
    async emit(name, page) { for (const fn of [...events.get(name) || []]) await fn(page); },
  };
  return gamma;
}
