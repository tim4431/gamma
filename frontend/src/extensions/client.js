// One API instance per enabled package and workspace. All of its views,
// commands and activation hook observe the same state and storage version.
import { API, apiJson, jsonInit } from "../shared/lib/utils";
import { makeId } from "../shared/model/blockModel.js";
import { t } from "../shared/i18n/i18n.js";

export const base = API + "/extensions";

export function createClient(item, host) {
  const scope = host.context().scope;
  const url = base + "/" + item.id;
  // ES modules are cached by URL for the lifetime of the browser tab.
  // A fresh client must never inherit a previous account's module globals.
  const instance = makeId();
  const asset = (file) => url + "/assets/" + file + "?build=" + item.build + "&instance=" + instance;
  const listeners = new Set();
  const events = new Map();
  let snapshot = { state: null, pending: false, error: "" };
  let latestRead;
  let modulePromise;
  let disposed = false;
  function update(changes) {
    snapshot = { ...snapshot, ...changes };
    for (const fn of listeners) fn();
  }
  function current() {
    if (disposed || scope !== host.context().scope) throw new Error(t("This extension is no longer active."));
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
      if (!disposed) update({ error: error.message });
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
      const result = await operation(state);
      // A failed refresh must not make the caller repeat an action that
      // already committed. The view reports the read error separately.
      await reload();
      return result;
    } catch (error) {
      if (error.status === 409) await reload();
      throw error;
    } finally {
      if (!--pending) update({ pending: false });
    }
  }
  const write = ({ set, delete: remove }, expected) => change((state) => {
    const { revision, storageVersion } = expected || state;
    return request("/storage", jsonInit("PATCH", { revision, version: storageVersion, set, delete: remove }));
  });
  function module() {
    current();
    if (!modulePromise) modulePromise = import(/* @vite-ignore */ asset("ui.js"));
    return modulePromise;
  }
  const check = (list, id) => {
    current();
    const entry = list.find((it) => it.id === id);
    if (!entry) throw new Error(t("Unknown extension contribution."));
    return entry;
  };
  const importPdf = (url) => { current(); return host.importPdf(url); };
  const createPage = (title) => { current(); return host.createPage(title); };
  const gamma = {
    id: item.id,
    getState: async () => load(),
    configure: (changes, expected) => change(async (state) => {
      await host.save({ ...item, revision: (expected || state).revision }, { ...changes, enabled: true });
    }),
    storage: {
      async list() {
        current();
        return (await request("/storage")).entries;
      },
      async get(name) {
        current();
        return (await request("/storage?name=" + encodeURIComponent(name))).value;
      },
      set: (name, value, expected) => write({ set: { [name]: value } }, expected),
      delete: (name, expected) => write({ delete: [name] }, expected),
      update: write,
    },
    backend: {
      call: (name, args = {}) => change(async (state) => {
        const action = check(item.actions, name);
        const answer = await request("/actions/" + name, jsonInit("POST", { revision: state.revision, args }));
        if (action.background && answer.task && !disposed && scope === host.context().scope) host.adopt(answer.task);
        return action.background ? { job: answer.job } : answer.result;
      }),
    },
    commands: {
      async execute(name, args = {}) {
        check(item.commands, name);
        const js = await module();
        current();
        if (!Object.hasOwn(js.commands || {}, name) || typeof js.commands[name] !== "function") {
          throw new Error(t("Unknown extension contribution."));
        }
        return js.commands[name](gamma, args);
      },
    },
    views: {
      open(id, target) { current(); host.open(item.id, target, id); },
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
      get importPdf() { current(); return host.context().canEdit ? importPdf : null; },
      get createPage() { current(); return host.context().canEdit ? createPage : null; },
    },
    showMessage(message) { current(); host.status(String(message)); },
  };
  return {
    item, gamma, asset, module, reload,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    snapshot: () => snapshot,
    emit(name, value) {
      for (const fn of [...(events.get(name) || [])]) {
        Promise.resolve().then(() => { if (!disposed && events.get(name)?.has(fn)) return fn(value); })
          .catch((error) => host.status(error.message));
      }
    },
    dispose() { disposed = true; events.clear(); listeners.clear(); },
  };
}
