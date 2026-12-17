// lib/vaults.js under the shell harness (shellHarness.js): a vault's panel
// actions in the vocabulary and the request each sends, a round followed
// to its end, a vault of a workspace its maker left, the switches of a
// vault of another server, a work folder made from a directory and its
// tracking dialog opened in the window, a folder with pages through the
// bar's dialog, the shell's word on the routes that take a path, and a
// vault of one file. `npm test` in desktop/.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const keeping = require('../lib/keeping');
const { dir, timers, electron, registry, sidecar, running, shell, server, fresh, windowOn, appWindow, until, vaultLink,
  previewOf, FOLDERS, computerRoutes, revoked } = require('./shellHarness');

test('a vault\'s panel actions: push is a word, Pull now and Push now narrow the round, a force and going on are asked first, removing asks with the counts', async () => {
  fresh();
  const s = server('Vaults');
  s.fake.vaults = [vaultLink()];
  const picked = fs.mkdtempSync(path.join(dir, 'moved-'));
  s.fake.routes = (p, init) => {
    if (p === '/api/folder-links/v1/removal') return { pages: 4, in_place: 0, bytes: 0 };
    if (p === '/api/folder-links/v1/sync') return { ...vaultLink(), status: { counts: { added: 1, sent: 2, unchanged: 5 } } };
    if (p === '/api/folder-links/v1/relink') return vaultLink({ path: picked, dest: picked });
    if (p === '/api/folder-links/v1' && init.method !== 'GET') return init.method === 'DELETE' ? { ok: true } : vaultLink();
    return null;
  };
  const sent = (p, method) => s.fake.calls.filter((c) => c.path === p && c.method === method);
  const rounds = () => sent('/api/folder-links/v1/sync', 'POST');
  await shell.refreshKeeping();
  const [item] = shell.keeping().items;
  assert.deepEqual([item.kind, item.scope, item.push, item.pull], ['vault', 'folder', 'off', true]);

  await shell.keepingAction('vault', s.srv.id, 'v1', 'push', 'pdfs');
  await shell.keepingAction('vault', s.srv.id, 'v1', 'pull', false);
  assert.deepEqual(sent('/api/folder-links/v1', 'PATCH').map((c) => c.body), [{ push: 'pdfs' }, { pull: false }]);
  assert.equal(shell.notice(), 'Papers no longer pulls: its files stay as they are.');
  await assert.rejects(shell.keepingAction('vault', s.srv.id, 'v1', 'push', true), /Push is off, pdfs or everything/, 'a flag is not a word');

  await shell.keepingAction('vault', s.srv.id, 'v1', 'pull-now');
  await shell.keepingAction('vault', s.srv.id, 'v1', 'push-now');
  await shell.keepingAction('vault', s.srv.id, 'v1', 'sync');
  assert.deepEqual(rounds().map((c) => c.query), ['?direction=pull', '?direction=push', '?direction=both'], 'no request held open for a round');
  assert.equal(shell.notice(), 'Papers is up to date: 1 added, 2 pushed.');
  for (const c of rounds()) assert.equal(c.headers['X-Gamma-Workspace'], 'mine', 'in the vault\'s workspace');

  // a force and going on are asked first; under the harness the question takes Cancel
  await shell.keepingAction('vault', s.srv.id, 'v1', 'force-pull');
  await shell.keepingAction('vault', s.srv.id, 'v1', 'go-on');
  assert.equal(rounds().length, 3, 'nothing ran');
  assert.equal(sent('/api/folder-links/v1/removal', 'GET').length, 1, 'the force counted the pages first');
  await shell.forceVault(s.srv.id, 'v1', 'push', true);
  await shell.goOnVault(s.srv.id, 'v1', true);
  assert.deepEqual(rounds().slice(3).map((c) => c.query), ['?force=push', '?confirm=1']);

  // Locate… names the directory with the shell's word
  process.env.GAMMA_SHELL_PICK_DIR = picked;
  try {
    await shell.keepingAction('vault', s.srv.id, 'v1', 'locate');
  } finally {
    delete process.env.GAMMA_SHELL_PICK_DIR;
  }
  const [relink] = sent('/api/folder-links/v1/relink', 'POST');
  assert.deepEqual(relink.body, { path: picked });
  assert.equal(relink.headers['X-Gamma-Shell'], shell.shellSecret);
  assert.equal(shell.notice(), `Papers is synced with ${picked} from now on.`);

  // removing asks with the counts, its pages staying (a kept folder's: nothing else to choose)
  await shell.keepingAction('vault', s.srv.id, 'v1', 'remove');
  await shell.removeVault(s.srv.id, 'v1', 'keep');
  assert.deepEqual(sent('/api/folder-links/v1', 'DELETE').map((c) => c.query), ['?pages=keep', '?pages=keep']);
  assert.equal(sent('/api/folder-links/v1/removal', 'GET').length, 2);
  for (const c of [...rounds(), ...sent('/api/folder-links/v1', 'PATCH'), ...sent('/api/folder-links/v1', 'DELETE')]) {
    assert.equal(c.headers['X-Gamma-Shell'], undefined, 'the shell\'s word goes only with a path');
  }
});

test('a vault synced from the panel is followed to the end of its round, then the bar says how it went', async () => {
  fresh();
  const s = server('Folders');
  const kept = vaultLink({ id: 'fl1', status: { last_sync: '2026-10-29T10:00:00Z', last_error: '', counts: {}, kept: [], folder_path: ['Kept lab'] } });
  s.fake.vaults = [kept];
  // a round 15 minutes in when it is asked for (a long first fill): followed all the same, until its running comes down
  const startedAt = Date.now() / 1000 - 900;
  const reads = [{ running: true, started_at: startedAt, progress: {} }, { running: true, started_at: startedAt, progress: {} },
    { running: false, last_sync: '2026-11-06T10:00:00Z', last_error: '', counts: { added: 2, unchanged: 5 }, kept: [] }];
  s.fake.routes = (p, init) => {
    if (p === '/api/folder-links/fl1/sync') return { ...kept, status: { ...kept.status, running: true, started_at: startedAt } };
    if (p === '/api/folder-links/fl1' && !init.method) return { ...kept, status: reads.shift() };
    return null;
  };
  const rounds = () => s.fake.calls.filter((c) => c.path === '/api/folder-links/fl1/sync').map((c) => `${c.method} ${c.query}`);
  // the next read of the link, a second on (the shell's timers of a second or more wait for the test)
  const next = () => timers.find((t) => !t.cleared && t.ms === 1000);
  const step = async () => {
    await until(() => next(), 'the link is read again a second on');
    const timer = next();
    timer.cleared = true;
    timer.fn();
  };

  const said = shell.notice();
  const synced = shell.syncVault(s.srv.id, 'fl1');
  await step();
  await step();
  assert.equal(shell.notice(), said, 'nothing said while the round still runs');
  await step();
  const after = await synced;
  assert.deepEqual(rounds(), ['POST ?direction=both'], 'the round is asked for, no request held open for it');
  assert.equal(after.status.last_sync, '2026-11-06T10:00:00Z', 'the answer is the link as the round left it');
  assert.equal(shell.notice(), 'Kept lab is up to date: 2 added.');
  assert.equal(reads.length, 0, 'read until its running came down, and no more');

  // forced: the force asked for; a round already over in the answer is not read again
  s.fake.routes = (p) => {
    if (p === '/api/folder-links/fl1/sync') return { ...kept, status: { ...kept.status, running: false, last_error: 'the folder is gone' } };
    if (p === '/api/folder-links/fl1') assert.fail('not read again');
    return null;
  };
  await shell.forceVault(s.srv.id, 'fl1', 'pull', true);
  assert.deepEqual(rounds(), ['POST ?direction=both', 'POST ?force=pull']);
  assert.equal(shell.notice(), 'Kept lab: the folder is gone');
});

test('a vault of a workspace its maker left is listed as no access, and its maker still pauses, counts and removes it; another account\'s opens nothing', async () => {
  fresh();
  const s = server('Left');
  s.fake.vaults = [vaultLink({ workspace_id: 'gone' }), vaultLink({ id: 'v2', path: '', dest: '' })];
  s.fake.routes = (p, init) => {
    if (p === '/api/folder-links/v1/removal') return { pages: 2, in_place: 0, bytes: 0 };
    if (p === '/api/folder-links/v1' && init.method !== 'GET') return init.method === 'DELETE' ? { ok: true } : vaultLink({ workspace_id: 'gone' });
    return null;
  };
  const sent = (p, method) => s.fake.calls.filter((c) => c.path === p && c.method === method);
  await shell.refreshKeeping();
  const [away, seen] = shell.keeping().items;
  assert.deepEqual([away.away, away.state, away.text], [true, 'error', 'No access to its workspace'], 'the session lists no workspace "gone"');
  assert.deepEqual([seen.away, seen.seen], [false, true]);

  await shell.keepingAction('vault', s.srv.id, 'v1', 'pause');
  assert.deepEqual(sent('/api/folder-links/v1', 'PATCH').map((c) => c.body), [{ paused: true }]);
  await shell.keepingAction('vault', s.srv.id, 'v1', 'remove');
  assert.equal(sent('/api/folder-links/v1/removal', 'GET').length, 1, 'counted first');
  assert.deepEqual(sent('/api/folder-links/v1', 'DELETE').map((c) => c.query), ['?pages=keep']);

  await assert.rejects(shell.keepingAction('vault', s.srv.id, 'v2', 'open'), /another account's/);
});

test('a vault of another server keeps pulling and pushes PDFs at most: its switches refuse the rest, as its dialog does', async () => {
  fresh();
  const s = server('Host');
  s.fake.vaults = [vaultLink({ workspace_id: 'nas-ws', remote_url: 'http://nas.lan:9001', token_id: 't1', work: false })];
  s.fake.routes = (p, init) => (p === '/api/folder-links/v1' && init.method === 'PATCH' ? vaultLink() : null);
  const patches = () => s.fake.calls.filter((c) => c.path === '/api/folder-links/v1' && c.method === 'PATCH').map((c) => c.body);
  await shell.refreshKeeping();
  await assert.rejects(shell.keepingAction('vault', s.srv.id, 'v1', 'pull', false), { message: keeping.REMOTE_RULE });
  await assert.rejects(shell.keepingAction('vault', s.srv.id, 'v1', 'push', 'everything'), /pushes PDFs at most/);
  assert.deepEqual(patches(), [], 'nothing was changed');
  await shell.keepingAction('vault', s.srv.id, 'v1', 'pull', true);
  assert.deepEqual(patches(), [{ pull: true }], 'turned on, as the rule wants');
});

test('a work folder choosing its files is shown so, its Choose files… opens its tracking dialog in the window, and its library switch is the server\'s', async () => {
  fresh();
  const s = server('Work');
  s.fake.vaults = [vaultLink({ push: 'everything', choosing: true, library: false, status: { paused_at: '2026-11-10T10:00:00Z' } })];
  s.fake.routes = (p, init) => (p === '/api/folder-links/v1' && init.method === 'PATCH' ? vaultLink({ push: 'everything', library: true }) : null);
  const view = windowOn(s.fake);
  shell.pretendShown(s.srv, view, appWindow);
  try {
    await shell.refreshKeeping();
    const [item] = shell.keeping().items;
    assert.deepEqual([item.work, item.choosing, item.state, item.text], [true, true, 'pending', 'Choosing files']);
    await shell.keepingAction('vault', s.srv.id, 'v1', 'choose');
    const at = new URL(view.loaded.at(-1));
    assert.deepEqual([at.searchParams.get('ws'), at.searchParams.get('folder'), at.searchParams.get('track')], ['mine', 'f1', 'v1']);
    await shell.keepingAction('vault', s.srv.id, 'v1', 'library', true);
    const patches = s.fake.calls.filter((c) => c.path === '/api/folder-links/v1' && c.method === 'PATCH');
    assert.deepEqual(patches.map((c) => c.body), [{ library: true }]);
    assert.equal(patches[0].headers['X-Gamma-Workspace'], 'mine');
    assert.match(shell.notice(), /from now on are added to the library too/);
  } finally {
    shell.pretendShown(null, null);
  }
});

test('a directory added becomes a work folder made to choose its files: nothing asked in the bar, the window goes to its tracking dialog, and the routes that take a path carry the shell\'s word', async () => {
  fresh();
  const host = server('Host');
  const picked = fs.mkdtempSync(path.join(dir, 'Reading-'));
  let found = previewOf(picked);
  let refuse = null;
  host.fake.routes = (p, init) => {
    if (p === '/api/folder-links/preview') return found;
    if (p === '/api/sync/folders') return FOLDERS;
    if (p === '/api/folder-links' && init.method === 'POST') {
      if (refuse) return refuse;
      const body = JSON.parse(init.body);
      return vaultLink({ id: 'w1', folder_id: body.folder || 'made', path: picked, dest: picked, push: 'everything', choosing: true });
    }
    return null;
  };
  const made = () => host.fake.calls.filter((c) => c.path === '/api/folder-links' && c.method === 'POST');
  const view = windowOn(host.fake);
  shell.pretendShown(host.srv, view, appWindow);
  process.env.GAMMA_SHELL_PICK_DIR = picked;
  const realStart = sidecar.start;
  try {
    const link = await shell.addSyncedFolder(); // the launcher's and the panel's, a local server open
    assert.equal(link.id, 'w1');
    assert.equal(shell.vaultAsk(), null, 'its tracking dialog says what it tracks, not the bar');
    const [create] = made();
    assert.deepEqual(create.body, { path: picked, new_folder: true, pull: true, push: 'everything', choose: true, adopt: false });
    assert.equal(create.headers['X-Gamma-Workspace'], 'mine', 'the account\'s own workspace');
    const [preview] = host.fake.calls.filter((c) => c.path === '/api/folder-links/preview');
    for (const c of [create, preview]) assert.equal(c.headers['X-Gamma-Shell'], shell.shellSecret, `${c.path} carries it`);
    assert.deepEqual(preview.body, { path: picked, folder: '', kind: 'folder' });
    const at = new URL(view.loaded.at(-1));
    assert.deepEqual([at.searchParams.get('ws'), at.searchParams.get('folder'), at.searchParams.get('track')], ['mine', 'made', 'w1']);

    // a folder with no pages synced with a directory of notes and PDFs: a work folder too, of that folder
    await shell.addFolderVault('mine', 'f2');
    assert.equal(shell.vaultAsk(), null);
    assert.deepEqual(made().at(-1).body, { path: picked, folder: 'f2', pull: true, push: 'everything', choose: true, adopt: false });
    assert.equal(new URL(view.loaded.at(-1)).searchParams.get('folder'), 'f2');
    // so is one synced with any directory, an empty one or a project with no PDF yet
    found = { ...previewOf(picked, { notes: 0 }), pdfs: 0, empty: true };
    await shell.addFolderVault('mine', 'f2');
    assert.equal(shell.vaultAsk(), null);
    assert.equal(made().length, 3);
    assert.equal(made().at(-1).body.push, 'everything');
    found = previewOf(picked);
    // one the server refuses (a clone's or a Zotero-linked workspace): the dialog asks instead, pushing nothing, the reason in the bar
    refuse = { failWith: 400, body: { detail: 'A vault in a Zotero-linked workspace pulls, or pushes PDFs, but cannot push everything.', error_kind: 'pushes' } };
    shell.pretendShown(host.srv, view); // the bar's dialog, no window to lay out
    const flow = shell.addFolderVault('mine', 'f2');
    await until(() => shell.vaultAsk(), 'the dialog is up');
    assert.deepEqual([shell.vaultAsk().push, shell.vaultAsk().pull], ['off', true]);
    assert.equal(shell.notice(), '“Empty lab” cannot be a synced folder of Host: A vault in a Zotero-linked workspace pulls, or pushes PDFs, but cannot push everything. It can be synced as a vault that pulls instead.');
    shell.answerVault(shell.vaultAsk().id, null);
    assert.equal(await flow, null);
    // one a vault that pushes less is refused too (the workspace's synced folders counted): the error, no dialog
    refuse = { failWith: 400, body: { detail: 'A workspace has at most 10 synced folders.' } };
    await assert.rejects(shell.addFolderVault('mine', 'f2'), /at most 10 synced folders/);
    assert.equal(shell.vaultAsk(), null);
    refuse = null;

    // a refusal the preview tells is said in the bar, and nothing is made
    found = previewOf(picked, { refusal: `${picked} holds the marker of the synced folder C:\\Other: was it copied?` });
    assert.equal(await shell.addSyncedFolder(), null);
    assert.equal(made().length, 5, 'nothing posted');
    assert.equal(shell.notice(), found.refusal);
    found = previewOf(picked);

    // asked in a workspace that takes no directory this way: made in the account's own, the bar saying where and why
    host.fake.workspaces = [...host.fake.workspaces, { id: 'team', name: 'Team', role: 'editor', members: 3, access: 'members', mirror_of: '' },
      { id: 'lab', name: 'Lab', role: 'owner', members: 1, access: 'private', mirror_of: 'Lab on NAS' }];
    assert.equal((await shell.addSyncedFolder('team')).id, 'w1');
    assert.equal(made().at(-1).headers['X-Gamma-Workspace'], 'mine');
    assert.equal(shell.notice(), `“${path.basename(picked)}” is a synced folder of your workspace Mine on Host: the workspace you were in is shared, `
      + 'and takes a directory through a folder\'s Sync with this computer….');
    sidecar.start = async () => ({ url: 'http://127.0.0.1:50999', port: 50999 }); // a clone's goes to the host, started for it
    assert.equal((await shell.addSyncedFolder('lab')).id, 'w1');
    assert.equal(shell.notice(), `“${path.basename(picked)}” is a synced folder of your workspace Mine on Host: the workspace you were in takes no synced folder of yours.`,
      'a clone is shared with no one, and takes no synced folder');
  } finally {
    sidecar.start = realStart;
    delete process.env.GAMMA_SHELL_PICK_DIR;
    shell.pretendShown(null, null);
  }
});

test('a work folder made with no server open: on the host, started with a word of its own that its routes carry', async () => {
  fresh();
  const host = server('Host', [], { running: false });
  const picked = fs.mkdtempSync(path.join(dir, 'Started-'));
  const infos = [];
  const realStart = sidecar.start;
  sidecar.start = async (ws, _settings, info) => {
    infos.push(info);
    running.add(ws.id);
    return { url: 'http://127.0.0.1:50999', port: 50999 };
  };
  host.fake.routes = (p, init) => {
    if (p === '/api/folder-links/preview') return previewOf(picked);
    if (p === '/api/folder-links' && init.method === 'POST') return { failWith: 400, body: { detail: 'A workspace has at most 10 synced folders.' } };
    return null;
  };
  process.env.GAMMA_SHELL_PICK_DIR = picked;
  try {
    await assert.rejects(shell.addSyncedFolder(), /at most 10 synced folders/, 'the server\'s refusal, and no window opened for it');
    assert.equal(infos.length, 1, 'the host was started');
    assert.ok(infos[0].shellSecret && infos[0].shellSecret.length >= 32, 'with a word of its own');
    assert.equal(infos[0].shellSecret, shell.shellSecret);
    const [create] = host.fake.calls.filter((c) => c.path === '/api/folder-links' && c.method === 'POST');
    assert.equal(create.headers['X-Gamma-Shell'], infos[0].shellSecret);
    assert.equal(create.headers['X-Gamma-Workspace'], 'mine', 'in the account\'s own workspace on the host');
  } finally {
    sidecar.start = realStart;
    delete process.env.GAMMA_SHELL_PICK_DIR;
  }
});

test('a folder with pages still asks in the bar: the vault dialog stays shown until it is answered, one ask runs at a time, and the shell\'s word goes to a running local server only', async () => {
  fresh();
  const host = server('Host');
  const picked = fs.mkdtempSync(path.join(dir, 'Once-'));
  host.fake.routes = (p, init) => {
    if (p === '/api/folder-links/preview') return previewOf(picked, { notes: 0, pages: 3 });
    if (p === '/api/sync/folders') return FOLDERS;
    if (p === '/api/folder-links' && init.method === 'POST') return vaultLink({ path: picked, dest: picked });
    return null;
  };
  const picks = () => host.fake.calls.filter((c) => c.path === '/api/folder-links/preview').length;
  shell.pretendShown(host.srv, windowOn(host.fake));
  process.env.GAMMA_SHELL_PICK_DIR = picked;
  try {
    const once = shell.oneAsk(shell.addFolderVault);
    const adding = once('mine', 'f1');
    await until(() => shell.vaultAsk(), 'the dialog is up');
    const ask = shell.vaultAsk();
    const { id } = ask;
    assert.deepEqual([ask.newFolder, ask.pull, ask.push, ask.folder, ask.server, ask.path],
      [false, true, 'off', 'Kept lab', 'Host', picked]);
    assert.equal(ask.resolve, undefined, 'the bar gets the dialog, never its promise');
    assert.match(ask.sentences['true:off'].text, /^Pull 3 pages into .+; nothing there is pushed\./);
    assert.equal(ask.sentences['false:off'].ok, false);
    assert.equal(shell.answerVault(id, { pull: false, push: 'off' }), false, 'an answer its sentence refuses');
    assert.equal(shell.answerVault(id + 1, { pull: true, push: 'off' }), false, 'another dialog\'s');
    // a press in the page shrinks the bar to its strip, but not while the dialog waits
    shell.setBarExpanded(false);
    assert.equal(shell.barExpanded(), true, 'the dialog is not hidden while it waits');
    // a second ask while the first runs (a double click, a page asking in a loop) is dropped
    assert.equal(await once('mine', 'f1'), null);
    assert.equal(picks(), 1, 'no second directory was looked at');
    assert.equal(shell.vaultAsk().id, id, 'and the dialog the user is answering stays');
    assert.equal(shell.answerVault(id, null), true);
    assert.equal(await adding, null);
    assert.equal(shell.barExpanded(), false, 'answered, the bar goes back to its strip');
    // once it settled, the next ask runs, and an answer makes the vault as it says
    const again = once('mine', 'f1');
    await until(() => shell.vaultAsk(), 'a later ask shows its dialog');
    shell.answerVault(shell.vaultAsk().id, { pull: true, push: 'pdfs' });
    assert.equal((await again).dest, picked);
    assert.equal(picks(), 2);
    const [create] = host.fake.calls.filter((c) => c.path === '/api/folder-links' && c.method === 'POST');
    assert.deepEqual(create.body, { folder: 'f1', path: picked, notes: true, pull: true, push: 'pdfs', adopt: false });
    // the whole library is never a work folder: its dialog starts pulling only, and pushing everything is refused
    const whole = once('mine', 'root');
    await until(() => shell.vaultAsk(), 'the whole library\'s dialog');
    assert.deepEqual([shell.vaultAsk().whole, shell.vaultAsk().push], [true, 'off']);
    assert.deepEqual(shell.vaultAsk().sentences['true:everything'], { ok: false, text: 'A vault of the whole library cannot push everything: make one of a folder.' });
    shell.answerVault(shell.vaultAsk().id, null);
    assert.equal(await whole, null);
  } finally {
    delete process.env.GAMMA_SHELL_PICK_DIR;
    shell.pretendShown(null, null);
  }
  assert.deepEqual(shell.shellWord('http://127.0.0.1:50999'), { 'X-Gamma-Shell': shell.shellSecret });
  registry.addRemote('NAS', 'http://nas.lan:9001');
  assert.throws(() => shell.shellWord('http://nas.lan:9001'), /only to a server on this computer/, 'never to a remote');
  running.clear();
  assert.throws(() => shell.shellWord('http://127.0.0.1:50999'), /only to a server on this computer/, 'nor to a port no server of this app holds now');
});

// A vault of one file as GET /api/folder-links lists it.
const fileLink = (id, file, more = {}) => vaultLink({ id, kind: 'file', folder_id: '', page_id: `page-${id}`, path: file, dest: file,
  pull: false, push: 'pdfs', ...more });

test('a third vault of one file in one directory asks first: sync the folder (its own dialog, no picker) or push this file only', async () => {
  fresh();
  const s = server('Here');
  const papers = fs.mkdtempSync(path.join(dir, 'Papers-'));
  const third = path.join(papers, 'c.pdf');
  s.fake.vaults = [fileLink('a', path.join(papers, 'a.pdf')), fileLink('elsewhere', path.join(dir, 'x.pdf')),
    fileLink('theirs', path.join(papers, 'b.pdf'), { workspace_id: 'team' })];
  s.fake.routes = (p, init) => {
    if (p === '/api/blocks/p3') return { id: 'p3', content: 'Paper C', properties: {} };
    if (p === '/api/folder-links/preview') {
      return { path: papers, notes: 0, pdfs: 3, pictures: 0, untracked: 0, empty: false, marker: null, refusal: '', pages: 0, will_write: ['.gamma/'] };
    }
    if (p === '/api/folder-links' && init.method === 'POST') return JSON.parse(init.body).kind === 'file' ? fileLink('c', third) : vaultLink({ path: papers, dest: papers });
    return null;
  };
  const made = () => s.fake.calls.filter((c) => c.path === '/api/folder-links' && c.method === 'POST').map((c) => c.body);
  // (the harness records a question with its detail)
  const question = `3 files in ${papers} are synced one by one. Sync the folder instead? A synced folder takes these files’ pages in, with their notes and highlights, and keeps every PDF and note in it in step, the ones added later too.`;
  shell.pretendShown(s.srv, windowOn(s.fake));
  process.env.GAMMA_SHELL_PICK_FILE = third;
  try {
    // a second file of the directory in this workspace: no question
    await shell.addFileVault('mine', 'p3');
    assert.deepEqual(shell.asked, []);
    assert.deepEqual(made(), [{ kind: 'file', page: 'p3', path: third }]);

    // the third: asked, and pushed from the file only when that is the answer (the harness's own)
    s.fake.vaults.push(fileLink('b', path.join(papers, 'B.pdf')));
    await shell.addFileVault('mine', 'p3');
    assert.deepEqual(shell.asked, [question]);
    assert.equal(made().length, 2);

    shell.answers.push(2); // Cancel
    assert.equal(await shell.addFileVault('mine', 'p3'), null);
    assert.equal(made().length, 2, 'cancelled: nothing made');

    // Sync the folder…: that directory becomes a work folder, with no picker asked; its tracking dialog takes the
    // file vaults in
    shell.answers.push(0);
    assert.equal((await shell.addFileVault('mine', 'p3')).dest, papers);
    assert.equal(shell.vaultAsk(), null);
    assert.deepEqual(made().at(-1), { path: papers, new_folder: true, pull: true, push: 'everything', choose: true, adopt: false });
    assert.equal(made().length, 3);

    // a workspace others see: a directory's vault would not land in it, so no folder is offered
    s.fake.workspaces = [{ ...s.fake.workspaces[0], members: 3 }];
    shell.asked.length = 0;
    await shell.addFileVault('mine', 'p3');
    assert.deepEqual(shell.asked, []);
    assert.deepEqual(made().at(-1), { kind: 'file', page: 'p3', path: third });
  } finally {
    delete process.env.GAMMA_SHELL_PICK_FILE;
    shell.pretendShown(null, null);
  }
});

test('a page of another server pushed from a file: a write token minted there with the window\'s session, the vault of one file made on the host with the shell\'s word, the host started at launch; one the host refuses revokes its token', async () => {
  fresh();
  const host = server('Host');
  const nas = server('NAS', [], { remote: 'http://nas.lan:9001' });
  const file = path.join(fs.mkdtempSync(path.join(dir, 'FarPdf-')), 'paper.pdf');
  fs.writeFileSync(file, '%PDF-1.4\n');
  let refuse = null;
  host.fake.routes = (p, init) => (p === '/api/folder-links' && init.method === 'POST'
    ? refuse || fileLink('f1', file, { workspace_id: 'team', remote_url: 'http://nas.lan:9001' }) : null);
  const shown = computerRoutes(host, nas);
  const routes = nas.fake.routes;
  nas.fake.routes = (p, init) => (p === '/api/blocks/p3' ? { id: 'p3', content: 'Paper C', properties: {} } : routes(p, init));
  const realStart = sidecar.start;
  sidecar.start = async () => ({ url: 'http://127.0.0.1:50999', port: 50999 });
  electron.session.defaultSession.fetch = async (url, init = {}) => nas.fake.answer(new URL(url).pathname, init, new URL(url));
  shell.pretendShown(nas.srv, windowOn(host.fake, [{ origin: 'http://nas.lan:9001', fake: nas.fake }], 'team'));
  process.env.GAMMA_SHELL_PICK_FILE = file;
  const made = () => host.fake.calls.filter((c) => c.path === '/api/folder-links' && c.method === 'POST');
  try {
    assert.equal((await shell.addFileVault('team', 'p3')).id, 'f1');
    const [token] = shown.minted;
    assert.deepEqual([token.scope, token.name], ['write', 'Gamma desktop: Paper C from paper.pdf']);
    const mint = nas.fake.calls.find((c) => c.path === '/api/integrations/tokens' && c.method === 'POST');
    assert.equal(mint.headers['X-Gamma-Workspace'], 'team');
    assert.deepEqual(made()[0].body, { kind: 'file', page: 'p3', path: file, remote_url: 'http://nas.lan:9001', workspace: 'team',
      token: token.token, token_id: token.id });
    assert.equal(made()[0].headers['X-Gamma-Shell'], shell.shellSecret, 'the shell\'s word, to the host');
    assert.equal(shell.registry.getSettings().folderHost, host.srv.id, 'the host is remembered for launch');
    assert.match(shell.notice(), /^“Paper C” is pushed from paper\.pdf: each new version becomes its PDF\./);
    for (const c of nas.fake.calls) assert.ok(!(c.body && JSON.stringify(c.body).includes(file)), 'no path goes to the remote');

    refuse = { failWith: 400, body: { detail: 'Only one vault pushes into a page.' } };
    await assert.rejects(shell.addFileVault('team', 'p3'), /Only one vault pushes into a page/);
    assert.equal(revoked(nas).at(-1), `${shown.minted.at(-1).id}@team`, 'the token minted for it revoked');
  } finally {
    sidecar.start = realStart;
    delete process.env.GAMMA_SHELL_PICK_FILE;
    delete electron.session.defaultSession.fetch;
    shell.pretendShown(null, null);
  }
});
