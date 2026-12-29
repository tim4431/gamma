// main.js under plain Node, for the tests of the shell and of its sections
// in lib/ (main.test.js and a test file per section): Electron replaced by
// a stand-in and each local server by a fake answering the shell's API
// calls, the GAMMA_SHELL_TEST hooks (`shell`) reaching the shell's
// internals. Each test file that requires it runs main.js in a process of
// its own, so what a test leaves in the shell (its window, its timers, the
// origins it let the window to) reaches only the tests after it in that
// file. A test calls fresh() before it makes its servers, which empties
// the registry and the fakes and shows no server, and puts back in a
// `finally` what else it changed, so each test passes run alone.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamma-shell-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// The shell's timers of a second or more (the next reading, a notice going)
// are kept and run only when a test runs one, so a reading happens only
// when a test asks for it or when the shell starts one at once.
const realSetTimeout = global.setTimeout;
const realClearTimeout = global.clearTimeout;
const timers = []; // { ms, fn, cleared }, in the order they were set
global.setTimeout = (fn, ms, ...args) => {
  if (!(ms >= 1000)) return realSetTimeout(fn, ms, ...args);
  const timer = { ms, fn, cleared: false };
  timers.push(timer);
  return timer;
};
global.clearTimeout = (timer) => {
  if (timers.includes(timer)) timer.cleared = true;
  else realClearTimeout(timer);
};

// Electron: what main.js touches when it loads, and the sessions it reads
// the local servers through (`keeping-<server id>`).
const fakes = new Map(); // server id -> fake server
const partitions = new Map(); // partition name -> its session, with the handlers main.js set on it
const noop = () => {};
const stub = (props = {}) => new Proxy(props, { get: (t, k) => (k in t ? t[k] : noop) });
const electron = {
  app: stub({
    whenReady: () => new Promise(noop), requestSingleInstanceLock: () => true, isPackaged: false,
    getPath: () => dir, getVersion: () => '0.0.0',
  }),
  session: {
    defaultSession: stub(),
    fromPartition: (name) => {
      if (!partitions.has(name)) {
        partitions.set(name, Object.assign(new Emitter(), {
          fetch: async (url, init = {}) => fakes.get(name.replace(/^keeping-/, '')).answer(new URL(url).pathname, init, new URL(url)),
          setPermissionRequestHandler(fn) { this.request = fn; },
          setPermissionCheckHandler(fn) { this.check = fn; },
        }));
      }
      return partitions.get(name);
    },
  },
};
for (const name of ['BaseWindow', 'WebContentsView', 'Menu', 'Tray', 'clipboard', 'nativeImage', 'nativeTheme',
  'shell', 'ipcMain', 'net', 'systemPreferences']) {
  electron[name] = stub();
}
electron.dialog = stub({ showMessageBox: async () => ({ response: 0 }) }); // an error box (errorBox), shown to no one
electron.Menu = stub({ buildFromTemplate: (template) => template }); // a menu is its template, to be read

// The window main.js makes (createWindow) and its two views, recorded in
// `windows`: each emits what a test makes it emit (`focus`, `blur`,
// `resize`, `closed`; a view's webContents its `input-event`s and its
// session's `will-download`), and keeps what main.js did to it.
class Emitter {
  constructor() { this.handlers = new Map(); }
  on(ev, fn) {
    if (!this.handlers.has(ev)) this.handlers.set(ev, []);
    this.handlers.get(ev).push(fn);
    return this;
  }
  emit(ev, ...args) { for (const fn of this.handlers.get(ev) || []) fn(...args); }
}
const windows = [];
class FakeContents extends Emitter {
  constructor() {
    super();
    Object.assign(this, { url: '', sent: [], session: new Emitter() });
  }
  isDestroyed() { return false; }
  isLoading() { return false; }
  getURL() { return this.url; }
  async loadFile(file) { this.url = require('url').pathToFileURL(file).href; }
  async loadURL(url) { this.url = url; }
  send(channel, state) { this.sent.push([channel, state]); }
  setWindowOpenHandler(fn) { this.openHandler = fn; }
  focus() {}
  close() { this.closed = true; }
}
class FakeView {
  constructor(opts = {}) { Object.assign(this, { opts, bounds: null, visible: true, webContents: new FakeContents() }); }
  setBounds(b) { this.bounds = b; }
  getBounds() { return this.bounds; }
  setVisible(on) { this.visible = on; }
  setBackgroundColor() {}
}
class FakeWindow extends Emitter {
  constructor(opts) {
    super();
    const views = { views: [], addChildView: (v) => views.views.push(v),
      removeChildView: (v) => { views.views = views.views.filter((x) => x !== v); } };
    Object.assign(this, { opts, focused: false, visible: Boolean(opts.show), minimized: false, title: opts.title, flashed: [], inactive: 0,
      destroyed: false });
    // as Electron's: a closed window's views are no longer there to ask for
    Object.defineProperty(this, 'contentView', { get: () => { if (this.destroyed) throw new Error('Object has been destroyed'); return views; } });
    windows.push(this);
  }
  isDestroyed() { return this.destroyed; }
  isMinimized() { return this.minimized; }
  isMaximized() { return false; }
  isVisible() { return this.visible; }
  isFocused() { return this.focused; }
  getContentSize() { return [1360, 900]; }
  getNormalBounds() { return { x: 0, y: 0, width: 1360, height: 900 }; }
  setTitle(t) { this.title = t; }
  flashFrame(on) { this.flashed.push(on); }
  showInactive() { this.inactive += 1; this.visible = true; this.minimized = false; }
  show() { this.visible = true; }
  focus() { this.focused = true; this.emit('focus'); }
  blur() { this.focused = false; this.emit('blur'); }
  close() { this.emit('close'); this.destroyed = true; this.emit('closed'); }
  restore() {}
  minimize() { this.minimized = true; }
  maximize() {}
  setBackgroundColor() {}
  setTitleBarOverlay() {}
  setFocusable() {}
}
electron.BaseWindow = FakeWindow;
electron.WebContentsView = FakeView;
require('./stubModules')({ electron });

process.env.GAMMA_SHELL_TEST = '1';
const registry = require('../lib/registry');
const sidecar = require('../lib/sidecar');
registry.init(dir);
const running = new Set(); // ids of the local servers that answer
sidecar.status = (id) => (running.has(id) ? { url: 'http://127.0.0.1:50999', port: 50999 } : null);
require('../main.js');
const shell = global.__gammaShell;

// A Zotero link as GET /api/zotero/links lists it, and one detached.
const synced = { last_sync: '2026-10-29T10:00:00Z', backlog: 0 };
const link = (ws, more = {}) => ({
  kind: 'zotero', workspace_id: ws, name: ws, library: 'users/1', library_name: 'My Library',
  mode: 'two-way', detached: false, status: synced, ...more,
});
const detached = (ws) => link(ws, { mode: 'off', detached: true, status: { ...synced, detached_mode: 'two-way' } });

// A local server holding `links` (Zotero links) and `vaults` (its synced
// vaults, `GET /api/folder-links`). `zotero` is how its link list answers:
// 'list', 404 (a server from before the Zotero links) or 'fail' (no
// answer); `broken`, its list of clones fails. The list is read as the
// links are when it is asked for, then `gate()` may hold the answer back.
// Every call is recorded (`calls`: path, query, method, headers, the JSON
// body, the form); `routes(path, init)` answers the vault routes a test sets
// up: a body (a Buffer reads as bytes), or `{ failWith: status, body? }`.
// `remote`, the address of a remote server the fake is instead.
function server(name, links = [], { zotero = 'list', running: on = true, broken = false, remote = '' } = {}) {
  const srv = remote ? registry.addRemote(name, remote) : registry.addLocal(name);
  const ok = (body) => ({ ok: true, status: 200, json: async () => body, arrayBuffer: async () => body });
  const fails = (code, body = { detail: `HTTP ${code}` }) => ({ ok: false, status: code, json: async () => body });
  const fake = {
    links, zotero, reads: 0, gate: async () => {}, vaults: [], calls: [], routes: () => null,
    workspaces: [{ id: 'mine', name: 'Mine', personal: true, role: 'owner', members: 1, access: 'private', mirror_of: '' }],
    async answer(p, init, url) {
      let body = null;
      try { body = typeof init.body === 'string' ? JSON.parse(init.body) : null; } catch {}
      const form = init.body instanceof FormData ? init.body : null;
      fake.calls.push({ path: p, query: url ? url.search : '', method: init.method || 'GET', headers: init.headers || {}, body, form });
      const routed = fake.routes(p, init);
      if (routed && routed.failWith) return fails(routed.failWith, routed.body);
      if (routed) return ok(routed);
      if (p === '/api/session') return ok({ user: fake.user || 'admin', default_workspace: 'mine', workspaces: fake.workspaces });
      if (p === '/api/sync/changes') return ok({ format: 51, changes: [] });
      if (p === '/api/mirrors') return broken ? fails(500) : ok({ mirrors: [] });
      if (p === '/api/folder-links') return ok({ links: fake.vaults });
      if (p === '/api/zotero/links') {
        fake.reads += 1;
        const now = fake.links.map((l) => ({ ...l }));
        await fake.gate();
        if (fake.zotero === 'fail') throw new Error('ECONNRESET');
        return fake.zotero === 404 ? fails(404) : ok({ links: now });
      }
      const m = p.match(/^\/api\/zotero\/links\/([^/]+)\/(relink|detach)$/);
      if (m && init.method === 'POST') {
        const ws = decodeURIComponent(m[1]);
        fake.links = fake.links.map((l) => (l.workspace_id !== ws ? l : m[2] === 'relink' ? link(ws) : detached(ws)));
        return ok({});
      }
      return fails(404);
    },
  };
  fakes.set(srv.id, fake);
  if (on && !remote) running.add(srv.id);
  return { srv, fake, recorded: () => Boolean(registry.get(srv.id).zoteroHost) };
}

function fresh() {
  fs.rmSync(path.join(dir, 'servers.json'), { force: true });
  fakes.clear();
  running.clear();
  shell.pretendShown(null, null);
  shell.asked.length = 0;
  shell.answers.length = 0;
  shell.waiting.length = 0;
  shell.errorBoxes.length = 0;
  shell.pretendBooted(true);
}

// The window's content view on local server `local` (a fake of server()),
// its workspace `ws`: its session reaches that server at the sidecar's
// address and each remote of `remotes` (fakes) at its own. `loaded` records
// the addresses the shell loads into it.
function windowOn(local, remotes = [], ws = 'mine') {
  const at = (origin) => (origin === 'http://127.0.0.1:50999' ? local : remotes.find((r) => r.origin === origin).fake);
  const loaded = [];
  return {
    loaded,
    setBounds: noop,
    setVisible: noop,
    webContents: {
      isDestroyed: () => false,
      isLoading: () => false,
      getURL: () => `http://127.0.0.1:50999/?ws=${ws}`,
      loadURL: async (url) => { loaded.push(url); },
      executeJavaScript: async () => 'already:admin',
      on: noop, removeListener: noop, focus: noop,
      session: { fetch: async (url, init = {}) => at(new URL(url).origin).answer(new URL(url).pathname, init, new URL(url)) },
    },
  };
}

// The app's window, for a flow that brings it forward.
const appWindow = { isDestroyed: () => false, isMinimized: () => false, show: noop, focus: noop, restore: noop };

// Turns of the event loop until `cond` holds; fails rather than hangs.
async function until(cond, what) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(cond(), what);
}

// A synced vault of a folder as GET /api/folder-links lists it.
const vaultLink = (more = {}) => ({
  id: 'v1', kind: 'folder', workspace_id: 'mine', folder_id: 'f1', page_id: '', path: 'C:\\Papers', dest: 'C:\\Papers', notes: true,
  pull: true, push: 'off', remote_url: '', token_id: '', status: { last_sync: '2026-11-01T10:00:00Z', folder_path: ['Papers'] }, ...more,
});

// What `POST /api/folder-links/preview` finds in the directory `picked`:
// `pages` in the folder, `notes` in the directory, `refusal` why it may not be.
const previewOf = (picked, { notes = 2, pages = 0, refusal = '', marker = null } = {}) => ({
  path: picked, notes, pdfs: 1, pictures: 0, untracked: 0, empty: false, marker, refusal, pages, will_write: ['.gamma/'],
  gammaignore: { exists: false, ours: false },
});

// The folders of the workspace the window shows, as `GET /api/sync/folders` lists them.
const FOLDERS = { folders: [{ id: 'f1', path: ['Kept lab'] }, { id: 'f2', path: ['Empty lab'] }] };

// The host's computer links (GET /api/computer-links) and the NAS's tokens,
// for the tests of this computer shown on a remote: `host` and `nas` fakes
// of server(). The NAS mints `t<n>`; the host keeps the links it is handed
// (POST, its answer `replaced` as `replace` says, or `fail`), forgets one on
// DELETE and answers its token. The NAS's whoami is `state.whoami`.
function computerRoutes(host, nas, { replace = null, fail = null } = {}) {
  const state = { links: [], minted: [], fail, whoami: { user: 'admin', role: 'owner', scope: 'session', work_folders: 1, source_files: 1 } };
  const routes = host.fake.routes;
  host.fake.routes = (p, init) => {
    if (p === '/api/computer-links' && init.method === 'POST') {
      if (state.fail) return state.fail;
      const body = JSON.parse(init.body);
      const link = { id: `c${state.links.length + 1}`, remote_url: body.remote_url, workspace_id: body.workspace, account: 'admin', username: 'admin', asks: false,
        status: { state: 'connected', error: '', at: '2026-11-13T10:00:00Z' }, created_at: '2026-11-13T10:00:00Z', token_id: body.token_id };
      state.links = [...state.links.filter((c) => !(c.remote_url === link.remote_url && c.workspace_id === link.workspace_id)), link];
      const { token_id: _t, ...listed } = link;
      return { link: listed, replaced: replace };
    }
    if (p === '/api/computer-links') return { links: state.links.map(({ token_id: _t, ...c }) => c) };
    const gone = p.match(/^\/api\/computer-links\/([^/]+)$/);
    if (gone && init.method === 'DELETE') {
      const link = state.links.find((c) => c.id === decodeURIComponent(gone[1]));
      state.links = state.links.filter((c) => c !== link);
      return { ok: true, token_id: link.token_id };
    }
    if (gone && init.method === 'PATCH') {
      state.links = state.links.map((c) => (c.id === decodeURIComponent(gone[1]) ? { ...c, asks: JSON.parse(init.body).asks } : c));
      return state.links.find((c) => c.id === decodeURIComponent(gone[1]));
    }
    return routes(p, init);
  };
  nas.fake.routes = (p, init) => {
    if (p === '/api/integrations/tokens' && init.method === 'POST') {
      const minted = { id: `t${state.minted.length + 1}`, token: `gamma_${state.minted.length + 1}`, ...JSON.parse(init.body) };
      state.minted.push(minted);
      return minted;
    }
    if (p.startsWith('/api/integrations/tokens/') && init.method === 'DELETE') return { ok: true };
    if (p === '/api/sync/whoami') return state.whoami;
    if (p === '/api/sync/folders') return FOLDERS;
    // Kept lab holds pages there; Empty lab none
    if (p === '/api/sync/folders/f1') return { pages: [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }] };
    return null;
  };
  return state;
}

// The tokens revoked on fake `nas`, each `id@workspace`.
const revoked = (nas) => nas.fake.calls.filter((c) => c.method === 'DELETE' && c.path.startsWith('/api/integrations/tokens/'))
  .map((c) => `${c.path.split('/').pop()}@${c.headers['X-Gamma-Workspace']}`);

// The tracking dialog's word that it closed, from its own page (`refused`:
// its Cancel the host refused).
const trackDoneFrom = (wc, linkId, refused = false) => {
  wc.mainFrame = { url: wc.url };
  return shell.trackDone({ sender: wc, senderFrame: wc.mainFrame }, linkId, refused);
};

// The host's Codex, on, and what it may run.
const codexRuns = (runs) => [{ name: 'codex', label: 'Codex', found: true, ready: true, problem: '', enabled: true, runs, mine: true }];
const SHOWN = { links: [{ id: 'c1', remote_url: 'https://nas.lab:5001', workspace_id: 'nas-ws', account: 'u_1', username: 'alice',
  status: { state: 'connected', error: '', at: '2026-11-13T10:00:00Z' } }] };

// The host, and a window made as the app makes it (showWindow: on the
// launcher), `focused` or not, with its two views. The host lists `asks`
// at `version`; its answer route answers `answerWith(id, body)`.
async function askingWindow({ focused = true } = {}) {
  const host = server('Host');
  Object.assign(host.fake, { asks: [], version: 0, fail: null, agents: codexRuns('ask'), shown: SHOWN });
  shell.forgetSurfaced();
  host.fake.routes = (p, init) => {
    if (p === '/api/local-agents/asks') return { version: host.fake.version, asks: host.fake.asks };
    if (p.startsWith('/api/local-agents/asks/') && init.method === 'POST') {
      if (host.fake.fail) return host.fake.fail();
      host.fake.version += 1;
      return { answered: true, version: host.fake.version };
    }
    if (p === '/api/computer-links') return host.fake.shown;
    if (p === '/api/local-agents') return { agents: host.fake.agents, dirs: [] };
    if (p === '/api/local-agents/codex' && init.method === 'PATCH') return codexRuns('never')[0];
    return null;
  };
  await shell.showWindow();
  const w = windows.at(-1);
  w.focused = focused;
  const [content, bar] = w.contentView.views;
  return { host, w, content, bar };
}

function closeAsking() {
  shell.stopAsks();
  if (shell.hasWindow()) windows.at(-1).close();
  shell.pretendShown(null, null);
}

module.exports = {
  dir, timers, partitions, noop, electron, windows, FakeView, FakeWindow, registry, sidecar, running, shell,
  synced, link, detached, server, fresh, windowOn, appWindow, until, vaultLink, previewOf, FOLDERS, computerRoutes, revoked,
  trackDoneFrom, codexRuns, SHOWN, askingWindow, closeAsking,
};
