// One API instance per enabled package and workspace. All of its views,
// commands and activation hook observe the same state and storage version.
import { API, apiJson, jsonInit } from "../shared/lib/utils";
import { makeId } from "../shared/model/blockModel.js";
import { t } from "../shared/i18n/i18n.js";
import { pollMs } from "../tasks/taskModel.js";
import { libraryPages, libraryPapers } from "./papers.js";
import { createInteractions } from "./interactions.js";
import { viewsOf } from "./model.js";

export const base = API + "/extensions";

// How long an open view waits before it reads the package's state again,
// by the tasks store's rule (taskModel's pollMs): five seconds while a call
// runs or waits its turn; while its calls wait only for their `after`, until
// the soonest; else a minute, which catches another device's writes and
// ends this tab missed while it slept. An end seen here is read at once
// (ExtensionWindow's useJobEnd).
export function statePollMs(state, now = Date.now()) {
  const calls = (state.waiting || []).map((call) =>
    ({ state: "queued", params: { after: call.waitsFor === "time" ? call.after : null } }));
  if (state.running) calls.push({ state: "running" });
  return pollMs(calls, { fast: 5000, slow: 60000, now });
}

export function createClient(item, host) {
  const scope = host.context().scope;
  const url = base + "/" + item.id;
  // ES modules are cached by URL for the lifetime of the browser tab.
  // A fresh client must never inherit a previous account's module globals.
  const instance = makeId();
  const asset = (file) => url + "/assets/" + file + "?build=" + item.build + "&instance=" + instance;
  const listeners = new Set();
  const events = new Map();
  // `question`: a permission the package asks for now ({name, answered, settle}).
  let snapshot = { state: null, pending: false, error: "", question: null };
  let latestRead;
  let modulePromise;
  let attempts = 0;
  let disposed = false;
  function update(changes) {
    snapshot = { ...snapshot, ...changes };
    for (const fn of listeners) fn();
  }
  function current() {
    if (disposed || scope !== host.context().scope) throw new Error(t("This extension is no longer active."));
  }
  const interactions = createInteractions(item, { ...host, instance }, current, trace);
  const log = (phase, ...errors) => {
    if (!disposed) host.diagnostics?.record(item, phase, !!errors.length, errors[0]);
  };
  async function trace(phase, run) {
    if (!host.diagnostics) return run();
    const timing = { start: performance.now(), caller: new Error().stack };
    try {
      const result = await run();
      if (!disposed) host.diagnostics.record(item, phase, false, null, timing);
      return result;
    } catch (err) {
      if (!disposed) host.diagnostics.record(item, phase, true, err, timing);
      throw err;
    }
  }
  async function request(path = "", init) {
    current();
    try { return await apiJson(url + path, init); }
    catch (error) {
      if (!disposed && (error.status === 403 || error.status === 404)) host.reload();
      throw error;
    }
  }
  function load() {
    current();
    // An overlapping catalog refresh or poll can supersede this read.
    // Every caller waits for the winning revision before issuing writes.
    const read = request().then((state) => {
      current();
      if (read !== latestRead) return latestRead;
      update({ state, error: "" });
      return state;
    }, (error) => {
      if (read !== latestRead) return latestRead;
      if (!disposed) {
        log("read state", error);
        update({ error: error.message });
      }
      throw error;
    });
    latestRead = read;
    return read;
  }
  const reload = () => !disposed && load().catch(() => {});
  const stateNow = () => snapshot.state && !snapshot.error ? snapshot.state : load();

  // An action may change settings, storage, or job status. Await fresh
  // state before the next sequential call, even from a headless command.
  let pending = 0;
  async function change(operation) {
    current();
    ++pending;
    update({ pending: true });
    try {
      const state = await stateNow();
      current();
      // Also after a failure: an action keeps what it saved before it. A
      // failed refresh must not make the caller repeat an action that
      // already committed. The view reports the read error separately.
      try { return await operation(state); }
      finally { await reload(); }
    } finally {
      if (!--pending) update({ pending: false });
    }
  }
  const write = ({ set, delete: remove }, expected) => change((state) => {
    const { revision, storageVersion } = expected || state;
    return trace("write storage", () => request("/storage", jsonInit("PATCH", {
      revision, version: storageVersion, set, delete: remove,
    })));
  });
  function module() {
    current();
    if (!modulePromise) {
      // A failed module is cached by the browser as well as by this client.
      const url = asset("ui.js") + "&attempt=" + ++attempts;
      modulePromise = trace("import ui.js", () => import(/* @vite-ignore */ url)).catch((error) => {
        modulePromise = null;
        throw error;
      });
    }
    return modulePromise;
  }
  const check = (list, id) => {
    current();
    const entry = list.find((it) => it.id === id);
    if (!entry) throw new Error(t("Unknown extension contribution."));
    return entry;
  };
  // True once this person allows it. Closing the question is a no for now.
  async function permit(name) {
    current();
    if (!Object.hasOwn(item.permissions || {}, name)) throw new Error(t("This extension does not declare that permission."));
    let state;
    try { state = await load(); }
    catch (error) { if (!disposed) throw error; }
    if (disposed) return false;
    if (state.permissions[name]) return true;
    if (!snapshot.question) {
      let settle;
      const answered = new Promise((resolve) => { settle = resolve; });
      update({ question: { name, answered, settle } });
    }
    return snapshot.question.answered;
  }
  function conclude(granted) {
    const { question } = snapshot;
    update({ question: null });
    question?.settle(granted);
  }
  const importPdf = (url) => { current(); return host.importPdf(url); };
  const createPage = (title) => { current(); return host.createPage(title); };
  const listing = (kind, select) => () => trace("workspace." + kind, async () => {
    current();
    const data = await apiJson(API + "/blocks/root/children");
    current();
    return select(data);
  });
  const gamma = {
    id: item.id,
    ui: interactions.ui,
    getState: () => trace("getState", load),
    // Only what belongs to the package: a permission is the person's answer.
    configure: ({ settings, zone, schedules } = {}, expected) => change(async (state) => {
      await trace("configure", () => host.save({ ...item, revision: (expected || state).revision }, { settings, zone, schedules, enabled: true }));
    }),
    permissions: { request: (name) => trace("request permission", () => permit(name)) },
    storage: {
      async list() {
        current();
        return (await trace("storage.list", () => request("/storage"))).entries;
      },
      async get(name) {
        current();
        return (await trace("storage.get", () => request("/storage?name=" + encodeURIComponent(name)))).value;
      },
      set: (name, value, expected) => write({ set: { [name]: value } }, expected),
      delete: (name, expected) => write({ delete: [name] }, expected),
      update: write,
    },
    backend: {
      // A background action answers its job, `queued` when it waits its turn.
      call: (name, args = {}) => change(async (state) => {
        const action = check(item.actions, name);
        const answer = await trace("action " + name, () => request("/actions/" + name, jsonInit("POST", { revision: state.revision, args })));
        if (action.background && answer.task && !disposed && scope === host.context().scope) host.adopt(answer.task);
        return action.background ? { job: answer.job, queued: answer.queued } : answer.result;
      }),
      // One of this package's own calls, waiting or running.
      stop: (id) => change(async () => {
        await trace("stop job", () => request("/jobs/" + encodeURIComponent(String(id)) + "/stop", jsonInit("POST", {})));
      }),
    },
    commands: {
      async execute(name, args = {}) {
        check(item.commands, name);
        return trace("command " + name, async () => {
          const js = await module();
          current();
          if (!Object.hasOwn(js.commands || {}, name) || typeof js.commands[name] !== "function") {
            throw new Error(t("Missing command in ui.js: {name}", { name }));
          }
          return js.commands[name](gamma, args);
        });
      },
    },
    views: {
      open(id, target) {
        current();
        if (id && !viewsOf(item).some((view) => view.id === id)) {
          const error = new Error(t("Unknown extension view: {id}", { id: String(id) }));
          log("unknown view", error);
          throw error;
        }
        host.open(item.id, target, id);
      },
    },
    layouts: {
      apply(id) { host.applyLayout(check(item.layouts, id).slots); },
    },
    events: {
      on(name, listener) {
        current();
        if (!events.has(name)) events.set(name, new Set());
        const set = events.get(name);
        set.add(listener);
        return () => set.delete(listener);
      },
    },
    workspace: {
      get id() { current(); return host.context().workspaceId; },
      get pageId() { current(); return host.context().pageId; },
      openPage(id) { current(); return host.openPage(id); },
      papers: listing("papers", libraryPapers),
      pages: listing("pages", libraryPages),
      get importPdf() { current(); return host.context().canEdit ? importPdf : null; },
      get createPage() { current(); return host.context().canEdit ? createPage : null; },
    },
    // Into the open chat's composer as a quote. Only the person sends it.
    chat: { quote(text) { current(); host.quote(String(text)); } },
    showMessage(message) { current(); host.status(String(message)); },
  };
  return {
    get item() { return item; },
    gamma, asset, module, reload, instance, log, drafts: host.drafts,
    // Only a verified CSS-only update from the local preview can reuse
    // this client. Future settings writes and asset requests need its build.
    restyle(build, css) {
      current();
      item = { ...item, build, css };
      update({});
      log("reload CSS");
    },
    // The answer to `question`, stored before the package hears it.
    // `known`: the one the catalog has. A second no changes nothing, so it
    // leaves a running action alone, unless a yes came from elsewhere meanwhile.
    async answer(granted, known) {
      const { name } = snapshot.question;
      if (granted || known === undefined || (await load()).permissions[name]) await change((state) =>
        host.save({ ...item, revision: state.revision }, { enabled: true, grants: { [name]: granted } }));
      conclude(granted);
    },
    dismiss: () => conclude(false),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    snapshot: () => snapshot,
    emit(name, value) {
      for (const fn of [...(events.get(name) || [])]) {
        Promise.resolve().then(() => { if (!disposed && events.get(name)?.has(fn)) return fn(value); })
          .catch((error) => { if (!disposed) { log("event " + name, error); host.status(String(error?.message ?? error)); } });
      }
    },
    dispose() {
      if (disposed) return;
      log("dispose");
      disposed = true;
      interactions.dispose();
      snapshot.question?.settle(false);
      events.clear();
      listeners.clear();
    },
  };
}
