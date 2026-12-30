// main.js's own parts under the shell harness (shellHarness.js): one start
// per local server however many ask, a clone kept offline and what a
// failed create leaves, a start that names a file or a folder never hidden
// in the tray, and the window's guard on a redirect to this computer's
// server. The sections in lib/ have a test file each. `npm test` in
// desktop/.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { dir, registry, sidecar, shell, link, server, fresh, windowOn, appWindow, until, computerRoutes, revoked, askingWindow,
  closeAsking } = require('./shellHarness');

test('a server is started once however many ask while it starts: the launch, then the user opening it', async () => {
  fresh();
  const z = server('Zotero', [link('w1')], { running: false });
  server('Idle', [], { running: false });
  registry.addRemote('NAS', 'http://nas.lan:9001');
  registry.setZoteroHost(z.srv.id, true);

  const realStart = sidecar.start;
  const starts = [];
  sidecar.start = (ws) => new Promise((resolve, reject) => starts.push({ id: ws.id, resolve, reject }));
  try {
    shell.startBackgroundHosts();
    await until(() => starts.length === 1, 'the launch starts the Zotero host');
    assert.equal(starts[0].id, z.srv.id, 'and no other server');
    const opened = shell.startLocal(registry.get(z.srv.id));
    const again = shell.startLocal(z.srv);
    await new Promise((r) => setImmediate(r));
    assert.equal(starts.length, 1, 'opening it waits for the start under way');

    const entry = { url: 'http://127.0.0.1:50123', port: 50123 };
    starts[0].resolve(entry);
    assert.equal(await opened, entry);
    assert.equal(await again, entry);
    assert.equal(registry.get(z.srv.id).port, 50123, 'the port it got is remembered');

    // once that start has ended, or failed, the next call starts again
    const later = shell.startLocal(z.srv);
    await until(() => starts.length === 2, 'a call after the start ended starts again');
    starts[1].reject(new Error('could not bind'));
    await assert.rejects(later, /could not bind/);
    const retry = shell.startLocal(z.srv);
    await until(() => starts.length === 3, 'a call after a failed start starts again');
    starts[2].resolve(entry);
    assert.equal(await retry, entry);
  } finally {
    sidecar.start = realStart;
  }
});

test('a local server is opened to the network once the person agrees, on the port typed, and starts again; a port another program holds changes nothing', async (t) => {
  fresh();
  const { srv } = server('Library');
  const other = server('Other', [], { running: false }).srv;
  registry.setPort(srv.id, 50999);
  registry.setPort(other.id, 50998);
  const done = []; // each stop, and each start as the registry then had the server
  t.mock.method(sidecar, 'stop', async (id) => { done.push(['stop', id]); });
  t.mock.method(sidecar, 'start', async (ws) => {
    done.push(['start', ws.id, Boolean(ws.lan), ws.port]);
    return { url: `http://127.0.0.1:${ws.port}`, port: ws.port, lan: Boolean(ws.lan) };
  });
  const free = t.mock.method(sidecar, 'portFree', async () => true);
  const kept = () => { const { lan, port } = registry.get(srv.id); return { lan, port }; };

  shell.answers.push(1);
  assert.equal(await shell.setLan(srv.id, { on: true, port: '50100' }), false, 'cancelled');
  assert.match(shell.asked.at(-1), /Let other devices on this network open Library\?.*not encrypted/s);
  await assert.rejects(shell.setLan(srv.id, { on: true, port: '50998' }), /Another local server has port 50998/);
  free.mock.mockImplementationOnce(async () => false);
  await assert.rejects(shell.setLan(srv.id, { on: true, port: '50100' }), /Another program uses port 50100/);
  assert.deepEqual([kept(), done], [{ lan: undefined, port: 50999 }, []], 'nothing changed yet');

  shell.answers.push(0);
  assert.equal(await shell.setLan(srv.id, { on: true, port: '50100' }), true);
  assert.deepEqual(kept(), { lan: true, port: 50100 });
  assert.deepEqual(done.splice(0), [['stop', srv.id], ['start', srv.id, true, 50100]]);

  // saved again as it is: no question, no restart
  const asked = shell.asked.length;
  await shell.setLan(srv.id, { on: true, port: '50100' });
  assert.deepEqual([shell.asked.length, done], [asked, []]);

  await shell.setLan(srv.id, { on: false, port: '50100' });
  assert.deepEqual(kept(), { lan: undefined, port: 50100 });
  assert.deepEqual(done, [['stop', srv.id], ['start', srv.id, false, 50100]]);
});

test('a server opened while it starts again waits for the new process: never a second one on its data directory', async (t) => {
  fresh();
  const { srv } = server('Library');
  registry.setPort(srv.id, 50999);
  let exited;
  let starts = 0;
  t.mock.method(sidecar, 'stop', () => new Promise((resolve) => { exited = resolve; }));
  t.mock.method(sidecar, 'start', async () => { starts += 1; return { url: 'http://127.0.0.1:50999', port: 50999, lan: true }; });
  shell.answers.push(0);
  const turned = shell.setLan(srv.id, { on: true, port: '' });
  await until(() => exited, 'the old process is asked to stop');
  const opened = shell.startLocal(srv);
  await new Promise((r) => setImmediate(r));
  assert.equal(starts, 0, 'nothing starts before it has exited');
  exited();
  await Promise.all([turned, opened]);
  assert.equal(starts, 1);
});

test('a server open to the network that had to start on another port keeps the one the other devices were given', async (t) => {
  fresh();
  const { srv } = server('Library', [], { running: false });
  registry.setLan(srv.id, true, 50100);
  t.mock.method(sidecar, 'start', async () => ({ url: 'http://127.0.0.1:50222', port: 50222, lan: false }));
  await shell.startLocal(srv);
  assert.equal(registry.get(srv.id).port, 50100);
});

async function cloneServers(t) {
  fresh();
  const origin = 'https://lab.example';
  const host = server('Local');
  const remote = server('Lab', [], { remote: origin });
  const view = windowOn(host.fake, [{ origin, fake: remote.fake }]);
  view.webContents.getURL = () => view.loaded.at(-1) || origin + '/?ws=mine';
  t.mock.method(sidecar, 'start', async () => sidecar.status(host.srv.id));
  shell.pretendShown(remote.srv, view, appWindow);
  const { minted } = computerRoutes(host, remote);
  shell.refreshGamma();
  await until(() => shell.gamma()?.user, 'signed in');
  const copy = { workspace_id: 'copy', remote_url: origin, remote_ws: 'mine', name: 'Lab (clone)' };
  return { host, remote, minted, copy };
}

test('the host is checked before minting, even when the registry has no copy', async (t) => {
  const { host, minted, copy } = await cloneServers(t);
  const routes = host.fake.routes;
  let available = false;
  host.fake.routes = (p, init) => {
    if (p !== '/api/mirrors') return routes(p, init);
    return available ? { mirrors: [copy] } : { failWith: 503 };
  };
  await assert.rejects(shell.keepOffline('mine'), /check this server/);
  available = true;
  assert.equal((await shell.keepOffline('mine')).workspace, 'copy');
  assert.equal(minted.length, 0);
  assert.ok(!host.fake.calls.some((c) => c.path === '/api/mirrors' && c.method === 'POST'));
});

test('a malformed token reply never sends an incomplete create or delete', async (t) => {
  const { host, remote } = await cloneServers(t);
  const routes = remote.fake.routes;
  remote.fake.routes = (p, init) => p === '/api/integrations/tokens' ? {} : routes(p, init);
  await assert.rejects(shell.keepOffline('mine'), /no usable token/);
  assert.deepEqual(revoked(remote), []);
  assert.ok(!host.fake.calls.some((c) => c.path === '/api/mirrors' && c.method === 'POST'));
});

test('an unanswered token request has a deadline and releases Clone for another try', async (t) => {
  const { host, remote, minted, copy } = await cloneServers(t);
  const routes = remote.fake.routes;
  remote.fake.routes = (path, init) => {
    if (path !== '/api/integrations/tokens') return routes(path, init);
    assert.ok(init.signal instanceof AbortSignal);
    throw new DOMException('Timed out', 'TimeoutError');
  };
  await assert.rejects(shell.keepOffline('mine'), /Timed out/);
  remote.fake.routes = routes;
  const local = host.fake.routes;
  host.fake.routes = (p, init) => p === '/api/mirrors' && init.method === 'POST' ? copy : local(p, init);
  assert.deepEqual(await shell.keepOffline('mine'), { workspace: 'copy', server: host.srv.id });
  assert.equal(minted.length, 1);
});

test('a confirmed clone keeps its token and opens on the host', async (t) => {
  const { host, remote, minted, copy } = await cloneServers(t);
  const routes = host.fake.routes;
  let created = false;
  host.fake.routes = (p, init) => {
    if (p !== '/api/mirrors') return routes(p, init);
    if (init.method === 'POST') {
      assert.ok(init.signal instanceof AbortSignal);
      created = true;
      return copy;
    }
    return { mirrors: created ? [copy] : [] };
  };
  assert.deepEqual(await shell.keepOffline('mine'), { workspace: 'copy', server: host.srv.id });
  assert.equal(minted.length, 1);
  assert.equal(minted[0].scope, 'write');
  assert.deepEqual(revoked(remote), []);
});

// The same failed creates as the Android and iPad shells (ClonesTest, ClonesTests).
const recovery = JSON.parse(fs.readFileSync(path.join(__dirname, '../../tests/shared/kept.json'), 'utf8')).recovery;
for (const example of recovery) test('clone recovery: ' + example.case, async (t) => {
  const { host, remote, copy } = await cloneServers(t);
  const routes = host.fake.routes;
  let attempted = false;
  host.fake.routes = (p, init) => {
    if (p !== '/api/mirrors') return routes(p, init);
    if (init.method === 'POST') {
      attempted = true;
      if (example.status === 200) return {};
      if (example.status) return { failWith: example.status };
      throw new Error('lost reply');
    }
    if (attempted && example.list === 'unavailable') throw new Error('no list');
    return { mirrors: attempted && example.list === 'copy' ? [copy] : [] };
  };
  const cloning = shell.keepOffline('mine');
  if (example.open) assert.equal((await cloning).workspace, 'copy');
  else await assert.rejects(cloning, example.revoke ? /HTTP/ : /Integrations/);
  assert.ok(attempted);
  assert.deepEqual(revoked(remote), example.revoke ? ['t1@mine'] : []);
  for (const call of remote.fake.calls.filter((c) => c.path.startsWith('/api/integrations/tokens'))) {
    assert.equal(call.headers['X-Gamma-User'], 'admin');
  }
});

test('a start that names a file or a folder never goes hidden into the tray, a login start with the background on does', () => {
  fresh();
  registry.setSettings({ background: true });
  process.argv.push('--hidden');
  try {
    assert.equal(shell.bootHidden([]), true);
    assert.equal(shell.bootHidden([dir]), false, 'a folder handed over shows the window');
  } finally {
    process.argv.pop();
    registry.setSettings({ background: false });
  }
});

test('a redirect to this computer\'s server is judged by the address it comes from: a remote server\'s goes nowhere, opened from the launcher or reloaded; a local server\'s within itself passes', async () => {
  fresh();
  const { content } = await askingWindow();
  const wc = content.webContents;
  const LOCAL = 'http://127.0.0.1:50999';
  const NAS = 'https://nas.lab:5001';
  for (const o of [LOCAL, NAS]) shell.allowedOrigins.add(o); // both opened before: the host's origin stays allowed
  // a main-frame load from `from` (the shell's own: no initiator) redirected to `to`, after `hops`; whether the guard refused it
  const refused = (from, to, hops = []) => {
    wc.emit('did-start-navigation', {}, from, false, true);
    for (const hop of hops) wc.emit('did-redirect-navigation', {}, hop, false, true);
    const event = { initiator: null, isMainFrame: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    wc.emit('will-redirect', event, to);
    return event.defaultPrevented;
  };
  const opens = shell.externalOpens.length;
  try {
    assert.match(wc.getURL(), /\/ui\/launcher\.html/, 'the launcher is shown: a page of this computer\'s');
    assert.equal(refused(`${NAS}/`, `${LOCAL}/?ws=mine&page=p1`), true, 'the NAS opened from the launcher sends the window to the host');
    wc.url = `${NAS}/?ws=nas-ws`;
    assert.equal(refused(`${NAS}/?ws=nas-ws`, `${LOCAL}/?ws=mine`), true, 'nor on Reload of a NAS page');
    assert.equal(refused(`${LOCAL}/`, `${LOCAL}/?ws=mine`, [`${NAS}/`]), true, 'nor through a hop of its own');
    assert.equal(shell.externalOpens.length, opens, 'and nothing is opened for it');
    // the host's own redirect within itself, whatever the page shown; a frame's start is not the window's
    assert.equal(refused(`${LOCAL}/`, `${LOCAL}/?ws=mine`), false);
    wc.emit('did-start-navigation', {}, `${NAS}/frame`, false, false);
    const event = { initiator: null, isMainFrame: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    wc.emit('will-redirect', event, `${LOCAL}/?ws=lab`);
    assert.equal(event.defaultPrevented, false);
  } finally {
    for (const o of [LOCAL, NAS]) shell.allowedOrigins.delete(o);
    closeAsking();
  }
});
