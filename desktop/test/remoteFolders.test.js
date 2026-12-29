// lib/remoteFolders.js under the shell harness (shellHarness.js): a synced
// folder of another server made from an empty folder there or by *Add a
// synced folder…* in its window, its tracking dialog over the window, its
// locked switches, and its end: detached by that server, or removed while
// that server cannot be reached. `npm test` in desktop/.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { dir, partitions, electron, windows, FakeView, FakeWindow, sidecar, shell, server, fresh, windowOn, until, vaultLink,
  previewOf, computerRoutes, revoked, trackDoneFrom } = require('./shellHarness');

test('a work folder its other server detached is forgotten here as Detach… forgets it, its token revoked there', async () => {
  fresh();
  const host = server('Host');
  const nas = server('NAS', [], { remote: 'http://nas.lan:9001' });
  const letGo = vaultLink({ workspace_id: 'team', remote_url: 'http://nas.lan:9001', token_id: 'vt', push: 'everything', work: false,
    let_go: true, mine: true, status: { stopped: 'the other server let go of this work folder (its mark is gone there): remove this vault' } });
  host.fake.vaults = [letGo, vaultLink({ id: 'v2', remote_url: 'http://nas.lan:9001', workspace_id: 'team', let_go: true, mine: false })];
  computerRoutes(host, nas);
  const routes = host.fake.routes;
  host.fake.routes = (p, init) => {
    if (p === '/api/folder-links/v1' && init.method === 'DELETE') {
      host.fake.vaults = host.fake.vaults.filter((l) => l.id !== 'v1');
      return { ok: true, kept: 0, trashed: 0 };
    }
    return routes(p, init);
  };
  const deletes = () => host.fake.calls.filter((c) => c.path.startsWith('/api/folder-links/v') && c.method === 'DELETE');
  electron.session.defaultSession.fetch = async (url, init = {}) => nas.fake.answer(new URL(url).pathname, init, new URL(url));
  try {
    await shell.refreshKeeping();
    assert.equal(shell.keeping().items.find((i) => i.id === 'v1').letGo, true);
    await until(() => revoked(nas).length > 0, 'its token revoked there');
    assert.deepEqual(deletes().map((c) => `${c.path}${c.query}`), ['/api/folder-links/v1?pages=keep'], 'another account\'s is not this shell\'s to forget');
    assert.deepEqual(revoked(nas), ['vt@team']);
    await until(() => /^Papers was detached on NAS/.test(shell.notice() || ''), 'the bar says so');
    assert.equal(shell.notice(), 'Papers was detached on NAS: this computer no longer syncs it; C:\\Papers stays as it is.');
  } finally {
    delete electron.session.defaultSession.fetch;
  }
});

test('a work folder of another server pushes everything and pulls: its switches refuse the rest; its library switch is the host\'s', async () => {
  fresh();
  const s = server('Host');
  s.fake.vaults = [vaultLink({ workspace_id: 'nas-ws', remote_url: 'http://nas.lan:9001', token_id: 't1', push: 'everything', work: true, mine: true })];
  s.fake.routes = (p, init) => (p === '/api/folder-links/v1' && init.method === 'PATCH' ? vaultLink() : null);
  const patches = () => s.fake.calls.filter((c) => c.path === '/api/folder-links/v1' && c.method === 'PATCH');
  await shell.refreshKeeping();
  const [item] = shell.keeping().items;
  assert.deepEqual([item.work, item.push, item.pull], [true, 'everything', true]);
  const rule = /^Error: A synced folder of another server pushes everything and pulls: stop syncing it to end that\.$/;
  await assert.rejects(shell.keepingAction('vault', s.srv.id, 'v1', 'pull', false), rule);
  await assert.rejects(shell.keepingAction('vault', s.srv.id, 'v1', 'push', 'pdfs'), rule);
  await assert.rejects(shell.keepingAction('vault', s.srv.id, 'v1', 'push', 'off'), rule);
  assert.deepEqual(patches(), [], 'nothing was changed');
  await shell.keepingAction('vault', s.srv.id, 'v1', 'library', true);
  assert.deepEqual(patches().map((c) => [c.body, c.headers['X-Gamma-Workspace']]), [[{ library: true }, undefined]], 'the account\'s, no workspace of the host');
});

// The window on NAS in its workspace `ws`, inside the app's window (a bar
// over the content), where the tracking dialog of a work folder there comes
// over the content: the window's session reaches the host and NAS.
function nasWindow(host, nas, ws = 'team') {
  const view = windowOn(host.fake, [{ origin: 'http://nas.lan:9001', fake: nas.fake }], ws);
  view.webContents.getURL = () => `http://nas.lan:9001/?ws=${ws}`;
  const w = new FakeWindow({ show: true });
  const bar = new FakeView();
  shell.pretendShown(nas.srv, view, w, bar);
  return { view, w, bar };
}

test('an empty folder of another server synced with a directory becomes a work folder there: a write token for the window\'s account, the host\'s vault made choosing and editable online, this computer shown, and the host\'s tracking dialog over the window, which stays on that server', async () => {
  fresh();
  const host = server('Host');
  const nas = server('NAS', [], { remote: 'http://nas.lan:9001' });
  const picked = fs.mkdtempSync(path.join(dir, 'FarWork-'));
  let refuse = null;
  let marker = null;
  host.fake.routes = (p, init) => {
    if (p === '/api/folder-links/preview') return previewOf(picked, { marker });
    if (p === '/api/folder-links' && init.method === 'POST') {
      if (refuse) return refuse;
      const body = JSON.parse(init.body);
      const made = vaultLink({ id: 'w1', folder_id: body.folder, path: picked, dest: picked, workspace_id: 'team', remote_url: 'http://nas.lan:9001',
        token_id: body.token_id, push: 'everything', work: true, choosing: true, mine: true, online_edit: true });
      host.fake.vaults = [made];
      return made;
    }
    return null;
  };
  const shown = computerRoutes(host, nas);
  const realStart = sidecar.start;
  sidecar.start = async () => ({ url: 'http://127.0.0.1:50999', port: 50999 });
  // a Cancel revokes with the window's session, signed into the remote
  electron.session.defaultSession.fetch = async (url, init = {}) => nas.fake.answer(new URL(url).pathname, init, new URL(url));
  const made = () => host.fake.calls.filter((c) => c.path === '/api/folder-links' && c.method === 'POST');
  process.env.GAMMA_SHELL_PICK_DIR = picked;
  try {
    const { view, w, bar } = nasWindow(host, nas);
    const link = await shell.addFolderVault('team', 'f2');
    assert.equal(link.id, 'w1');
    assert.equal(shell.vaultAsk(), null, 'nothing asked in the bar: its tracking dialog says what it tracks');
    const [vaultToken, computer] = shown.minted;
    assert.deepEqual([vaultToken.scope, vaultToken.expires_in_days, computer.scope], ['write', 365, 'computer'], 'a token that may write, then this computer\'s own');
    const mint = nas.fake.calls.find((c) => c.path === '/api/integrations/tokens' && c.method === 'POST');
    assert.deepEqual([mint.headers['X-Gamma-Workspace'], mint.headers['X-Gamma-User']], ['team', 'admin'], 'for the account the flow started with');
    const [create] = made();
    assert.deepEqual(create.body, { folder: 'f2', path: picked, notes: true, pull: true, push: 'everything', choose: true, online_edit: true,
      remote_url: 'http://nas.lan:9001', workspace: 'team', token: vaultToken.token, token_id: vaultToken.id });
    assert.equal(create.headers['X-Gamma-Shell'], shell.shellSecret, 'the shell\'s word, to the host');
    assert.equal(create.headers['X-Gamma-Workspace'], undefined, 'no workspace of the host');
    assert.equal(host.fake.calls.filter((c) => c.path === '/api/computer-links' && c.method === 'POST').length, 1, 'this computer shown there');
    for (const c of nas.fake.calls) {
      assert.equal(c.headers['X-Gamma-Shell'], undefined, 'the word never goes to the remote');
      assert.ok(!(c.body && JSON.stringify(c.body).includes(picked)), 'nor a path');
    }
    assert.equal(shell.registry.getSettings().folderHost, host.srv.id, 'the host is remembered for launch');

    // the dialog: the host's page in the host's own session, over the content and under the bar; the window stays on NAS
    assert.equal(shell.current().id, nas.srv.id);
    assert.deepEqual(view.loaded, [], 'the window goes nowhere');
    const overlay = shell.trackOverlay();
    const wc = overlay.view.webContents;
    const prefs = overlay.view.opts.webPreferences;
    assert.deepEqual([prefs.partition, prefs.sandbox, prefs.contextIsolation, prefs.nodeIntegration, prefs.additionalArguments],
      [`keeping-${host.srv.id}`, true, true, false, ['--gamma-track-overlay']]);
    const at = new URL(wc.url);
    assert.equal(at.origin, 'http://127.0.0.1:50999');
    assert.deepEqual([at.searchParams.get('dialog'), at.searchParams.get('link'), at.searchParams.get('ws')], ['track', 'w1', 'mine'], 'over the host\'s own workspace');
    assert.deepEqual(w.contentView.views, [overlay.view, bar], 'the bar stays on top');
    assert.equal(overlay.view.visible, false, 'shown once its page is there');
    wc.emit('did-finish-load');
    assert.equal(overlay.view.visible, true);
    assert.deepEqual(overlay.view.bounds, { x: 0, y: 38, width: 1360, height: 862 }, 'the content\'s bounds');
    // held to the host: no other address, no window, no permission, no download
    const event = () => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });
    for (const [name, url, held] of [['will-navigate', 'http://nas.lan:9001/?ws=team', true], ['will-redirect', 'https://elsewhere.example/', true],
      ['will-navigate', 'http://127.0.0.1:50999/?ws=mine', false]]) {
      const e = event();
      wc.emit(name, e, url);
      assert.equal(e.defaultPrevented, held, `${name} ${url}`);
    }
    const frame = { url: 'https://elsewhere.example/', preventDefault() { this.held = true; } };
    wc.emit('will-frame-navigate', frame);
    assert.equal(frame.held, true);
    assert.deepEqual(wc.openHandler({ url: 'https://elsewhere.example/' }), { action: 'deny' });
    const ses = partitions.get(`keeping-${host.srv.id}`);
    let granted = null;
    ses.request(wc, 'media', (ok) => { granted = ok; });
    assert.deepEqual([granted, ses.check(wc, 'clipboard-read')], [false, false]);
    const item = { cancel() { this.cancelled = true; } };
    ses.emit('will-download', {}, item);
    assert.equal(item.cancelled, true);

    // its word is taken from its own page only (shellSecurity.fromTrackOverlay, tested in shellSecurity.test.js), for its link; Saved, what the host says follows in the bar
    assert.equal(shell.trackDone({ sender: view.webContents, senderFrame: { url: wc.url } }, 'w1'), false, 'the window\'s page');
    assert.equal(trackDoneFrom(wc, 'other'), false, 'another link');
    assert.ok(shell.trackOverlay(), 'still up');
    host.fake.vaults = host.fake.vaults.map((v) => ({ ...v, choosing: false }));
    assert.equal(trackDoneFrom(wc, 'w1'), true);
    assert.equal(shell.trackOverlay(), null);
    assert.deepEqual(w.contentView.views, [bar]);
    assert.equal(wc.closed, true);
    await until(() => /pushes the files you chose to NAS/.test(shell.notice() || ''), 'said once the host says it saved');
    assert.deepEqual(revoked(nas), [], 'nothing revoked');
    assert.equal(trackDoneFrom(wc, 'w1'), false, 'answered once');

    // Choose files… from the panel opens the same dialog, the window staying where it is; a fresh dialog's Cancel removed the vault (the page's DELETE)
    host.fake.vaults = host.fake.vaults.map((v) => ({ ...v, choosing: true }));
    await shell.refreshKeeping();
    await shell.keepingAction('vault', host.srv.id, 'w1', 'choose');
    assert.equal(shell.current().id, nas.srv.id);
    assert.deepEqual(view.loaded, []);
    const again = shell.trackOverlay().view.webContents;
    assert.equal(new URL(again.url).searchParams.get('link'), 'w1');
    host.fake.vaults = [];
    assert.equal(trackDoneFrom(again, 'w1'), true);
    await until(() => shell.registry.getSettings().folderHost === '', 'the host keeps nothing of remotes now');
    assert.deepEqual(revoked(nas), [`${vaultToken.id}@team`, `${computer.id}@team`], 'its token revoked there, and this computer no longer shown');
    assert.equal(host.fake.calls.filter((c) => c.path === '/api/computer-links/c1' && c.method === 'DELETE').length, 1);
    assert.match(shell.notice(), /^“.+” is not synced with this computer\.$/, 'the folder there is the host\'s to tell');

    // a Cancel the host refused (NAS not reached) leaves it choosing, its token kept, the bar saying so; the window leaving closes the dialog
    assert.equal((await shell.addFolderVault('team', 'f2')).id, 'w1');
    const [tokenId, computerId] = shown.minted.slice(-2).map((m) => m.id); // this flow's write token and computer token
    assert.deepEqual(shell.registry.getSettings().freshLeft, { w1: { hostId: host.srv.id, name: 'Empty lab', remoteName: 'NAS',
      link: { id: 'w1', remote_url: 'http://nas.lan:9001', workspace_id: 'team', token_id: tokenId } } }, 'kept as fresh before its dialog opens, never its token');
    const kept = revoked(nas).length;
    assert.equal(trackDoneFrom(shell.trackOverlay().view.webContents, 'w1', true), true);
    await until(() => /could not be cancelled/.test(shell.notice() || ''), 'said');
    assert.equal(shell.notice(), '“Empty lab” could not be cancelled, NAS did not answer: it waits for its files to be chosen. '
      + 'Choose files… in the sync panel, or stop syncing it once NAS answers.');
    assert.equal(revoked(nas).length, kept, 'nothing revoked');
    // its page does not load: the bar keeps why, and nothing is revoked
    await shell.chooseFiles(host.srv.id, 'w1');
    const failing = shell.trackOverlay().view.webContents;
    const panelReads = () => host.fake.calls.filter((c) => c.path === '/api/mirrors').length;
    const panelRead = panelReads();
    failing.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', failing.url, true);
    assert.equal(shell.trackOverlay(), null);
    await until(() => panelReads() > panelRead, 'what became of it read on the host, then the panel read again');
    assert.equal(shell.notice(), 'Could not open Choose files…: ERR_CONNECTION_REFUSED');
    assert.equal(revoked(nas).length, kept, 'nothing revoked');
    await shell.chooseFiles(host.srv.id, 'w1');
    assert.ok(shell.trackOverlay());
    const reads = () => host.fake.calls.filter((c) => c.path === '/api/folder-links' && c.method === 'GET').length;
    const read = reads();
    shell.loadLauncher();
    assert.equal(shell.trackOverlay(), null, 'it was over what the window showed');
    await until(() => reads() > read, 'what became of it read on the host');
    await until(() => /^“[^”]+” waits for its files to be chosen: Choose files…/.test(shell.notice() || ''), 'a dialog torn down: it waits');
    await new Promise((r) => setImmediate(r));
    // its Cancel finished after all, after the dialog went: the next reading of the host's links releases it, once
    host.fake.vaults = [];
    await shell.refreshKeeping();
    await until(() => /is not synced with this computer/.test(shell.notice() || ''), 'released at the next reading');
    assert.deepEqual(revoked(nas).slice(kept), [`${tokenId}@team`, `${computerId}@team`], 'its token revoked there, and this computer no longer shown');
    assert.deepEqual(shell.registry.getSettings().freshLeft, {}, 'and forgotten');
    await shell.refreshKeeping();
    assert.equal(revoked(nas).length, kept + 2, 'released once');
    // one the app quit on, kept in the settings alone, is released at the next launch's first reading
    shell.registry.setSettings({ freshLeft: { w9: { hostId: host.srv.id, name: 'Gone lab', remoteName: 'NAS',
      link: { id: 'w9', remote_url: 'http://nas.lan:9001', workspace_id: 'team', token_id: 'tok9' } } } });
    await shell.refreshKeeping();
    await until(() => /^“Gone lab” is not synced with this computer\./.test(shell.notice() || ''), 'released from the settings');
    assert.equal(revoked(nas)[kept + 2], 'tok9@team');
    assert.deepEqual(shell.registry.getSettings().freshLeft, {});

    // what cannot be a work folder there is asked in the vault dialog, pushing nothing to start, the reason in the bar
    shell.pretendShown(nas.srv, view); // (no app window: the dialog lays nothing out)
    const refused = async (words) => {
      const flow = shell.addFolderVault('team', 'f2');
      await until(() => shell.vaultAsk(), 'the dialog is up');
      assert.deepEqual([shell.vaultAsk().remote, shell.vaultAsk().push, shell.vaultAsk().pull], [true, 'off', true]);
      assert.equal(shell.notice(), `“Empty lab” cannot be a synced folder of NAS: ${words} It can be synced as a vault that pulls instead.`);
      shell.answerVault(shell.vaultAsk().id, null);
      assert.equal(await flow, null);
      assert.equal(shell.current().id, nas.srv.id, 'the window stays');
    };
    // the host refuses it (that folder holds pages there after all): the token minted for it is revoked
    const before = made().length;
    refuse = { failWith: 409, body: { detail: 'That folder of NAS is not empty: a work folder of another server starts empty.' } };
    await refused('That folder of NAS is not empty: a work folder of another server starts empty.');
    assert.equal(revoked(nas).at(-1), `${shown.minted.at(-1).id}@team`);
    assert.equal(shown.minted.at(-1).scope, 'write');
    assert.equal(made().length, before + 1, 'asked of the host once');
    refuse = null;
    // that server keeps no work folders, or the account may only view there: nothing minted, nothing asked of the host
    const minted = shown.minted.length;
    shown.whoami = { user: 'admin', role: 'owner', scope: 'session' };
    await refused('NAS is older than this app and keeps no synced folders.');
    shown.whoami = { user: 'admin', role: 'owner', scope: 'session', work_folders: 1 }; // a release before files of every format
    await refused('NAS is older than this app: update it first.');
    shown.whoami = { user: 'admin', role: 'viewer', scope: 'session', work_folders: 1, source_files: 1 };
    await refused('Your account may only view this workspace there.');
    assert.deepEqual([shown.minted.length, made().length], [minted, before + 1]);
    const whoami = nas.fake.calls.filter((c) => c.path === '/api/sync/whoami');
    assert.equal(whoami.at(-1).headers['X-Gamma-Workspace'], 'team', 'asked of that workspace, with the window\'s session');
    // a directory that was a synced folder before (a marker no link holds): only this computer's vault takes it up, so nothing is made or asked
    marker = { id: 'm1', link_id: '' };
    assert.equal(await shell.addFolderVault('team', 'f2'), null);
    assert.equal(shell.notice(), `“Empty lab” cannot be synced with ${picked}: ${picked} was a synced folder before: only this computer takes it up again. Pick another directory.`);
    assert.equal(shell.vaultAsk(), null, 'no dialog whose every place would be shut');
    assert.deepEqual([shown.minted.length, made().length], [minted, before + 1]);
    marker = null;
    // another account signed in there since the flow started (its session read before the picker): nothing is made, nor asked, for it
    shown.whoami = { user: 'bob', role: 'owner', scope: 'session', work_folders: 1, source_files: 1 };
    await assert.rejects(shell.addFolderVault('team', 'f2'), /Another account than admin is signed in on NAS now: ask again there\./);
    assert.equal(shell.vaultAsk(), null);
    assert.deepEqual([shown.minted.length, made().length], [minted, before + 1]);
  } finally {
    sidecar.start = realStart;
    delete process.env.GAMMA_SHELL_PICK_DIR;
    delete electron.session.defaultSession.fetch;
    shell.pretendShown(null, null);
  }
});

test('the tracking dialog over the window goes with it: a window closed closes the dialog\'s page, which would otherwise live on detached', async () => {
  fresh();
  const host = server('Host');
  server('NAS', [], { remote: 'http://nas.lan:9001' });
  host.fake.vaults = [vaultLink({ id: 'w1', remote_url: 'http://nas.lan:9001', workspace_id: 'team', push: 'everything', work: true, mine: true, choosing: true })];
  try {
    await shell.showWindow();
    const w = windows.at(-1);
    await shell.chooseFiles(host.srv.id, 'w1');
    const overlay = shell.trackOverlay();
    assert.equal(w.contentView.views.at(-2), overlay.view, 'over the content, under the bar');
    w.close();
    assert.equal(shell.trackOverlay(), null);
    assert.equal(overlay.view.webContents.closed, true);
    await until(() => /waits for its files/.test(shell.notice() || ''), 'what became of it read on the host');
  } finally {
    shell.pretendShown(null, null);
  }
});

test('Add a synced folder… in the window of another server makes a new folder there: the vault dialog asks where, that server\'s workspaces the account writes in and this computer, starting on the one the window shows; its dialog over the window, whose Cancel removes the folder there', async () => {
  fresh();
  const host = server('Host');
  const nas = server('NAS', [], { remote: 'http://nas.lan:9001' });
  nas.fake.workspaces = [
    { id: 'alice', name: 'Alice', personal: true, role: 'owner', members: 1, access: 'private', mirror_of: '' },
    { id: 'team', name: 'Team', personal: false, role: 'editor', members: 3, access: 'members', mirror_of: '' },
    { id: 'board', name: 'Board', personal: false, role: 'viewer', members: 5, access: 'members', mirror_of: '' },
  ];
  const picked = fs.mkdtempSync(path.join(dir, 'Paper-'));
  const name = path.basename(picked);
  let refuse = null;
  host.fake.routes = (p, init) => {
    if (p === '/api/folder-links/preview') return previewOf(picked);
    if (p === '/api/folder-links' && init.method === 'POST') {
      if (refuse) return refuse;
      const body = JSON.parse(init.body);
      const made = vaultLink({ id: 'w2', folder_id: 'nf1', path: picked, dest: picked, workspace_id: body.workspace, remote_url: body.remote_url,
        token_id: body.token_id, push: 'everything', work: true, choosing: true, mine: true, online_edit: true });
      host.fake.vaults = [made];
      return made;
    }
    return null;
  };
  const shown = computerRoutes(host, nas);
  const realStart = sidecar.start;
  sidecar.start = async () => ({ url: 'http://127.0.0.1:50999', port: 50999 });
  electron.session.defaultSession.fetch = async (url, init = {}) => nas.fake.answer(new URL(url).pathname, init, new URL(url));
  const made = () => host.fake.calls.filter((c) => c.path === '/api/folder-links' && c.method === 'POST');
  process.env.GAMMA_SHELL_PICK_DIR = picked;
  try {
    const { view } = nasWindow(host, nas, 'team');
    const flow = shell.addSyncedFolder('team');
    await until(() => shell.vaultAsk(), 'the vault dialog is up');
    const ask = shell.vaultAsk();
    assert.deepEqual(ask.places.map((p) => [p.id, p.label]), [['alice', 'NAS · Alice'], ['team', 'NAS · Team'], ['this-computer', 'This computer']],
      'not a workspace the account only views');
    assert.equal(ask.place, 'team', 'the one the window shows');
    assert.equal(ask.sentences.team.text, `A new folder “${name}” is made in Team on NAS: the files you choose next are uploaded there, and what its editors change there is written to ${picked}. Gamma adds .gamma/ there, to know the directory again, and nothing else of its own.`);
    assert.match(ask.sentences['this-computer'].text, /is made in Mine on this computer, kept in step with/);
    assert.equal(shell.answerVault(ask.id, { place: 'board' }), false, 'a place it did not offer');
    assert.equal(shell.answerVault(ask.id, { place: 'team' }), true);
    assert.equal((await flow).id, 'w2');
    const [token] = shown.minted;
    assert.deepEqual(made()[0].body, { new_folder: true, path: picked, notes: true, pull: true, push: 'everything', choose: true, online_edit: true,
      remote_url: 'http://nas.lan:9001', workspace: 'team', token: token.token, token_id: token.id });
    const mint = nas.fake.calls.find((c) => c.path === '/api/integrations/tokens' && c.method === 'POST');
    assert.deepEqual([mint.headers['X-Gamma-Workspace'], mint.headers['X-Gamma-User']], ['team', 'admin'], 'for the account read before the dialog');
    assert.deepEqual(view.loaded, ['http://nas.lan:9001/?ws=team&folder=nf1'], 'the window opens the new folder there');
    const wc = shell.trackOverlay().view.webContents;
    assert.equal(new URL(wc.url).searchParams.get('link'), 'w2');
    // its Cancel removed the vault, and the folder made with it there (the host's DELETE)
    host.fake.vaults = [];
    assert.equal(trackDoneFrom(wc, 'w2'), true);
    await until(() => /is not synced with this computer/.test(shell.notice() || ''), 'said');
    assert.equal(shell.notice(), `“${name}” is not synced with this computer.`);
    assert.equal(revoked(nas)[0], `${token.id}@team`);

    // in a workspace the account only views, it starts on the account's own there
    nasWindow(host, nas, 'board');
    const own = shell.addSyncedFolder('board');
    await until(() => shell.vaultAsk(), 'asked');
    assert.equal(shell.vaultAsk().place, 'alice');
    // this computer: the host's own workspace, as with no server open, nothing minted on NAS
    const minted = shown.minted.length;
    refuse = { failWith: 400, body: { detail: 'A workspace has at most 10 synced folders.' } };
    assert.equal(shell.answerVault(shell.vaultAsk().id, { place: 'this-computer' }), true);
    await assert.rejects(own, /at most 10 synced folders/);
    assert.equal(made().at(-1).headers['X-Gamma-Workspace'], 'mine');
    assert.deepEqual(made().at(-1).body, { path: picked, new_folder: true, pull: true, push: 'everything', choose: true, adopt: false });
    assert.equal(shown.minted.length, minted);
    refuse = null;

    // a server of a release before files of every format: its places shut with why, nothing minted, the dialog on this computer
    shown.whoami = { user: 'admin', role: 'owner', scope: 'session', work_folders: 1 };
    nasWindow(host, nas, 'team');
    const older = shell.addSyncedFolder('team');
    await until(() => shell.vaultAsk(), 'asked');
    const shut = shell.vaultAsk();
    assert.equal(shut.place, 'this-computer');
    assert.deepEqual(shut.sentences.team, { ok: false, text: 'NAS is older than this app: update it first.' });
    assert.equal(shell.answerVault(shut.id, { place: 'team' }), false, 'not to be chosen');
    shell.answerVault(shut.id, null);
    assert.equal(await older, null);
    assert.equal(shown.minted.length, minted);
  } finally {
    sidecar.start = realStart;
    delete process.env.GAMMA_SHELL_PICK_DIR;
    delete electron.session.defaultSession.fetch;
    shell.pretendShown(null, null);
  }
});

test('removing a work folder of another server that cannot be reached: refused, then forgotten here only when asked', async () => {
  fresh();
  const host = server('Host');
  const nas = server('NAS', [], { remote: 'http://nas.lan:9001' });
  host.fake.vaults = [vaultLink({ workspace_id: 'team', remote_url: 'http://nas.lan:9001', token_id: 'vt', push: 'everything', work: true })];
  computerRoutes(host, nas);
  const routes = host.fake.routes;
  host.fake.routes = (p, init) => (p === '/api/folder-links/v1' && init.method === 'DELETE' ? { ok: true } : routes(p, init));
  // the host refuses a removal it cannot let go of there, unless forced
  const answer = host.fake.answer.bind(host.fake);
  host.fake.answer = async (p, init, url) => {
    if (p !== '/api/folder-links/v1' || init.method !== 'DELETE' || url.search.includes('force=1')) return answer(p, init, url);
    host.fake.calls.push({ path: p, query: url.search, method: 'DELETE', headers: init.headers || {}, body: null });
    return { ok: false, status: 409, json: async () => ({ detail: 'NAS cannot be reached: stop syncing it once it answers, or stop syncing the synced folder there' }) };
  };
  const deletes = () => host.fake.calls.filter((c) => c.path === '/api/folder-links/v1' && c.method === 'DELETE').map((c) => c.query);
  electron.session.defaultSession.fetch = async (url, init = {}) => nas.fake.answer(new URL(url).pathname, init, new URL(url));
  try {
    await shell.refreshKeeping();
    // the question takes Cancel under the harness: nothing forgotten
    assert.equal(await shell.removeVault(host.srv.id, 'v1', 'keep'), false);
    assert.deepEqual(deletes(), ['?pages=keep']);
    assert.match(shell.asked.at(-1), /^NAS cannot be reached: stop syncing “Papers” all the same\? NAS cannot be reached: stop syncing it once it answers/);
    shell.answers.push(0);
    assert.equal(await shell.removeVault(host.srv.id, 'v1', 'keep'), true);
    assert.deepEqual(deletes(), ['?pages=keep', '?pages=keep', '?pages=keep&force=1']);
    assert.deepEqual(revoked(nas), ['vt@team'], 'its token revoked there, as far as that server answers');
    assert.match(shell.notice(), /^Papers is no longer synced with this computer; on NAS its folder stays a synced folder until it stops syncing there\./);

    // asked from the panel: the host could not count its files there, so that question comes first, never the usual one
    host.fake.vaults = [vaultLink({ workspace_id: 'team', remote_url: 'http://nas.lan:9001', token_id: 'vt', push: 'everything', work: true })];
    host.fake.routes = (p, init) => (p === '/api/folder-links/v1/removal' ? { pages: 4, files: 0, in_library: 4, in_place: 0, bytes: 0, unreachable: true }
      : p === '/api/folder-links/v1' && init.method === 'DELETE' ? { ok: true } : routes(p, init));
    await shell.refreshKeeping();
    shell.asked.length = 0;
    assert.equal(await shell.removeVault(host.srv.id, 'v1'), false);
    assert.deepEqual(shell.asked, ['NAS cannot be reached: stop syncing “Papers” all the same? NAS does not answer. Stop syncing anyway, and this computer forgets it; the folder stays a synced folder on NAS, its files locked, until it stops syncing there. Or cancel, and stop syncing it once NAS answers.']);
    assert.equal(deletes().length, 3, 'nothing removed');
    shell.answers.push(0);
    assert.equal(await shell.removeVault(host.srv.id, 'v1'), true);
    assert.equal(shell.asked.length, 2, 'one question');
    assert.deepEqual(deletes().slice(3), ['?pages=keep&force=1'], 'forced at once, its files kept');
  } finally {
    delete electron.session.defaultSession.fetch;
  }
});
