// lib/thisComputer.js under the shell harness (shellHarness.js): a work
// folder's Stop syncing… from the panel, the agents of this computer set
// from a page, this computer shown on the servers its vaults sync with, the
// servers whose turns it answers, the focus hint, and a page's Continue in
// a terminal. `npm test` in desktop/.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const keeping = require('../lib/keeping');
const { dir, electron, registry, sidecar, shell, server, fresh, windowOn, until, vaultLink, previewOf, computerRoutes, revoked } = require('./shellHarness');

test('a work folder\'s Stop syncing… in the panel asks the web app\'s choice in its words, and sends it', async () => {
  fresh();
  const s = server('Detach');
  s.fake.vaults = [vaultLink({ push: 'everything', work: true, status: { last_sync: '2026-11-01T10:00:00Z', folder_path: ['Paper'] } })];
  s.fake.routes = (p, init) => {
    if (p === '/api/folder-links/v1/removal') return { pages: 5, files: 5, in_library: 2, too_large: 1, in_place: 3, bytes: 2_000_000 };
    if (p === '/api/folder-links/v1' && init.method === 'DELETE') return { ok: true, kept: 2, trashed: 3 };
    return null;
  };
  const deletes = () => s.fake.calls.filter((c) => c.path === '/api/folder-links/v1' && c.method === 'DELETE').map((c) => c.query);
  await shell.refreshKeeping();
  shell.asked.length = 0;
  shell.answers.push(1);
  assert.equal(await shell.removeVault(s.srv.id, 'v1'), true);
  assert.deepEqual(shell.asked, [`Stop syncing “Paper” with ${os.hostname()}? Gamma stops syncing it with ${os.hostname()}. It has 5 files. `
    + '2 of them are in your library and stay there either way. Keep the files in Gamma: Each file becomes an ordinary page, filed '
    + 'where it is. A copy of each file is stored in Gamma (2 MB). 1 file is too large to store: it stays listed by name only. '
    + 'Remove them from Gamma: 3 files go to Recently deleted. '
    + `The directory on ${os.hostname()} stays as it is: only Gamma's own .gamma folder goes.`]);
  assert.deepEqual(deletes(), ['?pages=remove']);
  assert.equal(shell.notice(), 'Stopped syncing Paper: its files not in the library went to Recently deleted; C:\\Papers stays as it is.');
  shell.answers.push(0);
  assert.equal(await shell.removeVault(s.srv.id, 'v1'), true);
  assert.deepEqual(deletes(), ['?pages=remove', '?pages=keep']);
  assert.equal(shell.notice(), 'Stopped syncing Paper: its files stay in Gamma as pages; C:\\Papers stays as it is.');
});

// The host's agents as `GET /api/local-agents` lists them (`agents`, each
// `{name, enabled, runs}` over the catalog's found ones; `dirs`), and its
// PATCH and PUT answering from them: what Settings → AI asks the shell.
function agentsHost(name, agents, dirs = []) {
  const s = server(name);
  s.fake.agents = agents;
  s.fake.dirs = dirs;
  s.fake.routes = (p, init) => {
    if (p === '/api/local-agents') return { agents: s.fake.agents, dirs: s.fake.dirs };
    const agent = /^\/api\/local-agents\/(codex|claude|antigravity)$/.exec(p);
    if (agent && init.method === 'PATCH') {
      const body = JSON.parse(init.body);
      s.fake.agents = s.fake.agents.map((a) => (a.name !== agent[1] ? a : {
        ...a, ...(body.enabled !== undefined ? { enabled: body.enabled, runs: 'never' } : {}), ...(body.runs ? { runs: body.runs } : {}) }));
      return { ...s.fake.agents.find((a) => a.name === agent[1]) };
    }
    if (p === '/api/local-agents/dirs' && init.method === 'PUT') {
      s.fake.dirs = JSON.parse(init.body).map((d, n) => ({ id: d.id || `d${n + 9}`, path: d.path, name: d.name || path.basename(d.path), added_at: '' }));
      return { dirs: s.fake.dirs };
    }
    return null;
  };
  return s;
}

const FOUND = [{ name: 'codex', label: 'Codex', found: true, version: '0.167.0', ready: true, problem: '', enabled: false, runs: 'never', mine: false },
  { name: 'claude', label: 'Claude Code', found: true, version: '2.1.318', ready: true, problem: '', enabled: false, runs: 'never', mine: false }];

test('Antigravity sign-in needs a local page, a signed-out CLI and a separate native confirmation', async () => {
  fresh();
  const agy = { name: 'antigravity', label: 'Antigravity', code: 'signed_out', ready: false, enabled: false, mine: false };
  const s = agentsHost('Google', [agy]);
  const routes = s.fake.routes;
  s.fake.routes = (p, init) => {
    if (p !== '/api/local-agents/antigravity/login') return routes(p, init);
    if (s.fake.loginFails) return { failWith: 409, body: { detail: 'Try agy login.' } };
    return { ...s.fake.agents[0], ready: true };
  };
  shell.pretendShown(s.srv, windowOn(s.fake));
  const writes = () => s.fake.calls.filter((c) => c.method !== 'GET');
  const login = () => shell.signInAgentFromPage('mine', 'antigravity', true); // a page cannot answer the question
  try {
    await assert.rejects(shell.signInAgentFromPage('mine', 'codex'), /Only Antigravity/);
    for (const changed of [{ code: 'missing' }, { code: '', ready: true }, { enabled: true, mine: false }]) {
      s.fake.agents = [{ ...agy, ...changed }];
      await assert.rejects(login(), /unavailable for sign-in/);
    }
    assert.equal(shell.asked.length, 0);
    s.fake.agents = [agy];
    assert.equal(await login(), null);
    assert.match(shell.asked.at(-1), /Sign in to Antigravity.*Google in your browser/);
    assert.deepEqual(writes(), []);
    shell.answers.push(0);
    assert.equal(await login(), true);
    const [sent] = writes();
    assert.deepEqual([sent.method, sent.path, sent.body], ['POST', '/api/local-agents/antigravity/login', null]);
    assert.equal(sent.headers['X-Gamma-Shell'], shell.shellSecret);
    assert.equal(writes().length, 1, 'sign-in does not turn the agent on');
    assert.match(shell.notice(), /Turn on Antigravity/);
    s.fake.agents = [{ ...agy, enabled: true, mine: true }];
    s.fake.loginFails = true;
    shell.answers.push(0);
    await assert.rejects(login(), /Try agy login/);
    const remote = server('NAS', [], { remote: 'https://nas.example' });
    shell.pretendShown(remote.srv, windowOn(s.fake, [{ origin: 'https://nas.example', fake: remote.fake }]));
    await assert.rejects(login(), /set from a server on this computer/);
    assert.equal(remote.fake.calls.length, 0);
  } finally {
    shell.pretendShown(null, null);
  }
});

test('an agent of this computer from Settings: the page asks the shell, turning one on is asked first and carries the shell\'s word, off asks nothing and carries the word too', async () => {
  fresh();
  const s = agentsHost('Agents', FOUND);
  shell.pretendShown(s.srv, windowOn(s.fake));
  const patches = () => s.fake.calls.filter((c) => c.path.startsWith('/api/local-agents/') && c.method === 'PATCH');
  try {
    // asked first, with what it does here and what a server it is shown on can then do; under the harness the question takes Cancel
    assert.equal(await shell.setAgentFromPage('mine', 'codex', true), null);
    assert.deepEqual(patches(), [], 'nothing turned on');
    assert.equal(shell.asked.at(-1), `Turn on Codex on this computer? ${keeping.agentAsk('codex').detail}`);

    shell.answers.push(0);
    assert.equal(await shell.setAgentFromPage('mine', 'codex', true), true);
    const [on] = patches();
    assert.deepEqual([on.path, on.body], ['/api/local-agents/codex', { enabled: true }]);
    assert.equal(on.headers['X-Gamma-Shell'], shell.shellSecret, 'turning an agent on is the computer\'s word');
    assert.equal(shell.notice(), 'Codex is on: it talks with you in the chat and answers the comments you send it.');

    // on already changes nothing; a name that is none is refused; off asks nothing and carries the word, so it turns off another account's
    const asks = shell.asked.length;
    assert.equal(await shell.setAgent(s.srv.id, 'codex', true), false);
    await assert.rejects(shell.setAgent(s.srv.id, 'gpt', true), /knows no agent named gpt/);
    assert.equal(await shell.setAgentFromPage('mine', 'codex', false), true);
    const off = patches().at(-1);
    assert.deepEqual(off.body, { enabled: false });
    assert.equal(off.headers['X-Gamma-Shell'], shell.shellSecret);
    assert.equal(shell.asked.length, asks, 'nothing asked');
    assert.equal(shell.notice(), 'Codex is off on this computer.');

    // a remote server's page is not asked of
    const remote = server('NAS', [], { remote: 'https://nas.example' });
    shell.pretendShown(remote.srv, windowOn(s.fake, [{ origin: 'https://nas.example', fake: remote.fake }]));
    await assert.rejects(shell.setAgentFromPage('mine', 'codex', true), /set from a server on this computer/);
    assert.equal(remote.fake.calls.length, 0);
  } finally {
    shell.pretendShown(null, null);
  }
});

test('what an agent of this computer may run: Ask is asked first with the risk here and from a server it is shown on, Cancel the default, and carries the shell\'s word; Never asks nothing', async () => {
  fresh();
  const s = agentsHost('Asking', [FOUND[0], { ...FOUND[1], enabled: true, mine: true }]);
  shell.pretendShown(s.srv, windowOn(s.fake));
  const patches = () => s.fake.calls.filter((c) => c.path === '/api/local-agents/claude' && c.method === 'PATCH');
  try {
    assert.equal(await shell.agentRunsFromPage('mine', 'claude', true), null);
    assert.deepEqual(patches(), [], 'Cancel, the default, under the harness');
    assert.equal(shell.asked.at(-1), `Let Claude Code ask to run more? ${keeping.runsAsk('claude').detail}`);

    shell.answers.push(0);
    await shell.agentRunsFromPage('mine', 'claude', true);
    const [on] = patches();
    assert.deepEqual(on.body, { runs: 'ask' });
    assert.equal(on.headers['X-Gamma-Shell'], shell.shellSecret, 'letting an agent ask is the computer\'s word');
    assert.equal(shell.notice(), 'Claude Code may now ask you to run more.');

    // the same again changes nothing; another word is refused; never asks nothing and carries no word; an agent off is refused
    const asks = shell.asked.length;
    assert.equal(await shell.setAgentRuns(s.srv.id, 'claude', 'ask'), false);
    await assert.rejects(shell.setAgentRuns(s.srv.id, 'claude', 'always'), /never or ask, not always/);
    await shell.agentRunsFromPage('mine', 'claude', false);
    const off = patches().at(-1);
    assert.deepEqual([off.body, off.headers['X-Gamma-Shell']], [{ runs: 'never' }, undefined]);
    assert.equal(shell.asked.length, asks, 'nothing asked');
    assert.equal(shell.notice(), 'Claude Code no longer asks to run more: it keeps to its confinement.');
    await assert.rejects(shell.setAgentRuns(s.srv.id, 'codex', 'ask', true), /^Error: Turn Codex on first\.$/);
    assert.equal(patches().length, 2);
  } finally {
    shell.pretendShown(null, null);
  }
});

test('a directory offered to the agents is picked with the native dialog and put with the shell\'s word; one offered is moved in place', async () => {
  fresh();
  const s = agentsHost('Dirs', FOUND, [{ id: 'd1', path: path.join(dir, 'old'), name: 'Old', added_at: '' }]);
  shell.pretendShown(s.srv, windowOn(s.fake));
  const puts = () => s.fake.calls.filter((c) => c.path === '/api/local-agents/dirs' && c.method === 'PUT');
  const picked = fs.mkdtempSync(path.join(dir, 'Offered-'));
  process.env.GAMMA_SHELL_PICK_DIR = picked;
  try {
    const added = await shell.agentDirsFromPage('mine', 'new');
    assert.deepEqual(puts()[0].body, [{ id: 'd1', path: path.join(dir, 'old'), name: 'Old' }, { path: picked, name: '' }]);
    assert.equal(puts()[0].headers['X-Gamma-Shell'], shell.shellSecret, 'only the shell names a path');
    assert.deepEqual(added.map((d) => d.path), [path.join(dir, 'old'), picked]);
    assert.equal(shell.notice(), `${picked} is offered to the agents: a chat whose page is in no synced folder can work in it.`);

    const moved = fs.mkdtempSync(path.join(dir, 'Moved-'));
    process.env.GAMMA_SHELL_PICK_DIR = moved;
    await shell.agentDirsFromPage('mine', 'd1');
    assert.deepEqual(puts()[1].body.map((d) => [d.id, d.path, d.name]), [['d1', moved, 'Old'], ['d10', picked, path.basename(picked)]]);
    assert.equal(shell.notice(), `The agents work in ${moved} from now on, in place of the directory offered before.`);
    await assert.rejects(shell.agentDirs(s.srv.id, 'noSuchDir'), /no longer offered/);
  } finally {
    delete process.env.GAMMA_SHELL_PICK_DIR;
    shell.pretendShown(null, null);
  }
});

test('a person who may use an agent of this computer is named with the shell\'s word, after a question naming them as the server does, with the consent of the account\'s terms', async () => {
  fresh();
  const s = agentsHost('People', [{ ...FOUND[0], enabled: true, mine: true, people: [] }, FOUND[1],
    { ...FOUND[1], name: 'antigravity', label: 'Antigravity', enabled: true, mine: true, lends: false, people: [] }]);
  const places = [{ server: '', workspace_id: 'ws_lab', name: 'Lab', origin: '', people: [{ id: 'u_bob', username: 'bob', role: 'editor' }], error: '' },
    { server: 'https://nas.example', workspace_id: 'ws_nas', name: 'Group', origin: 'https://nas.example', people: [{ id: 'u_carol', username: 'carol', role: 'owner' }], error: '' }];
  const routes = s.fake.routes;
  s.fake.routes = (p, init) => {
    if (p === '/api/local-agents/people') return { places };
    if (p === '/api/local-agents/codex/people' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      s.fake.agents = s.fake.agents.map((a) => (a.name === 'codex' ? { ...a, people: [...a.people, { ...body, agent: 'codex' }] } : a));
      return { people: s.fake.agents[0].people };
    }
    return routes(p, init);
  };
  shell.pretendShown(s.srv, windowOn(s.fake));
  const posts = () => s.fake.calls.filter((c) => c.path === '/api/local-agents/codex/people' && c.method === 'POST');
  try {
    // asked first, Cancel the default under the harness: nothing named
    assert.equal(await shell.agentPersonFromPage('mine', 'codex', false, 'ws_nas', 'u_carol'), null);
    assert.deepEqual(posts(), []);
    const q = keeping.personAsk('codex', 'carol', '“Group” on https://nas.example');
    assert.equal(shell.asked.at(-1), `${q.message} ${q.detail}`);
    assert.match(q.detail, /OpenAI's terms for ChatGPT plans say you may not make your account available to anyone else, and you are responsible for keeping to your account's terms\.$/);
    assert.match(keeping.personAsk('claude', 'bob', '“Lab”').detail, /Anthropic's terms for Claude plans say you may not make your account available to anyone else/);

    shell.answers.push(0);
    assert.equal(await shell.agentPersonFromPage('mine', 'codex', false, 'ws_nas', 'u_carol'), true);
    const [named] = posts();
    assert.deepEqual(named.body, { server: 'https://nas.example', workspace_id: 'ws_nas', account: 'u_carol' }, 'the server the shell read, never the page\'s');
    assert.equal(named.headers['X-Gamma-Shell'], shell.shellSecret);
    assert.equal(shell.notice(), 'carol may now use Codex on this computer.');

    // named already: nothing asked; a person of no shared workspace, or an agent not the account's, refused
    const asks = shell.asked.length;
    assert.equal(await shell.agentPerson(s.srv.id, 'codex', 'ws_nas', 'u_carol'), false);
    assert.equal(shell.asked.length, asks);
    await assert.rejects(shell.agentPerson(s.srv.id, 'codex', 'ws_lab', 'u_carol'), /does not edit a workspace you share/);
    await assert.rejects(shell.agentPerson(s.srv.id, 'claude', 'ws_lab', 'u_bob'), /^Error: Turn Claude Code on first\.$/);
    // an agent that serves its owner alone: refused before any question
    await assert.rejects(shell.agentPerson(s.srv.id, 'antigravity', 'ws_lab', 'u_bob'), /^Error: Antigravity works for you alone/);
    assert.equal(shell.asked.length, asks);
    assert.equal(posts().length, 1);
  } finally {
    shell.pretendShown(null, null);
  }
});

test('a vault of another server shows this computer there: a computer token minted with the window\'s session, handed to the host with the shell\'s word, once per server, workspace and account; a failure revokes it and the vault stays', async () => {
  fresh();
  const host = server('Host');
  const nas = server('NAS', [], { remote: 'http://nas.lan:9001' });
  const picked = fs.mkdtempSync(path.join(dir, 'Far-'));
  host.fake.routes = (p, init) => {
    if (p === '/api/folder-links/preview') return previewOf(picked, { notes: 0, pages: 3 });
    if (p === '/api/folder-links' && init.method === 'POST') {
      return vaultLink({ path: picked, dest: picked, workspace_id: 'team', remote_url: 'http://nas.lan:9001', token_id: JSON.parse(init.body).token_id });
    }
    return null;
  };
  const shown = computerRoutes(host, nas, { replace: { token_id: 'old' } });
  const realStart = sidecar.start;
  sidecar.start = async () => ({ url: 'http://127.0.0.1:50999', port: 50999 });
  shell.pretendShown(nas.srv, windowOn(host.fake, [{ origin: 'http://nas.lan:9001', fake: nas.fake }], 'team'));
  process.env.GAMMA_SHELL_PICK_DIR = picked;
  const add = async () => {
    const adding = shell.addFolderVault('team', 'f1');
    await until(() => shell.vaultAsk(), 'the dialog is up');
    shell.answerVault(shell.vaultAsk().id, { pull: true, push: 'off' });
    return adding;
  };
  const handed = () => host.fake.calls.filter((c) => c.path === '/api/computer-links' && c.method === 'POST');
  try {
    await add();
    const [vaultToken, computer] = shown.minted;
    assert.deepEqual([vaultToken.scope, computer.scope], ['read', 'computer'], 'a token of its own, never the vault\'s');
    assert.equal(computer.name, `Gamma desktop: ${shell.computerName}`);
    assert.equal(computer.expires_in_days, 365);
    const mint = nas.fake.calls.filter((c) => c.path === '/api/integrations/tokens' && c.method === 'POST')[1];
    assert.equal(mint.headers['X-Gamma-Workspace'], 'team', 'for the vault\'s workspace');
    const [hand] = handed();
    assert.deepEqual(hand.body, { remote_url: 'http://nas.lan:9001', workspace: 'team', token: computer.token, token_id: computer.id });
    assert.equal(hand.headers['X-Gamma-Shell'], shell.shellSecret, 'the shell\'s word');
    assert.deepEqual(revoked(nas), ['old@team'], 'the token the host replaced, and no other');
    assert.equal(shell.notice(), `Kept lab is synced with ${picked}`);
    for (const c of nas.fake.calls) assert.equal(c.headers['X-Gamma-Shell'], undefined, 'the word never goes to the remote');
    assert.ok(!nas.fake.calls.some((c) => c.body && JSON.stringify(c.body).includes(picked)), 'nor a path');

    // another vault of that server and workspace: the host shows this computer there for the account already
    await add();
    assert.equal(shown.minted.length, 3, 'only the vault\'s token');
    assert.equal(handed().length, 1);
    // signed in there as another account: the link stays the first one's, nothing minted for it
    nas.fake.user = 'bob';
    await add();
    assert.equal(shown.minted.length, 4, 'only the vault\'s token');
    assert.equal(handed().length, 1);
    assert.equal(shell.notice(), `Kept lab is synced with ${picked}. ${shell.computerName} is shown on NAS to admin, not to the account signed in there now: sign in there as admin, or Stop showing first.`);
    nas.fake.user = '';

    // one the server refused is handed a new token; a hand-over that fails revokes it, the vault made all the same
    shown.links = shown.links.map((c) => ({ ...c, status: { state: 'refused', error: '', at: '' } }));
    shown.fail = { failWith: 502, body: { detail: 'Cannot reach http://nas.lan:9001' } };
    const made = await add();
    assert.equal(made.dest, picked);
    const minted = shown.minted.at(-1);
    assert.equal(minted.scope, 'computer');
    assert.deepEqual(revoked(nas), ['old@team', `${minted.id}@team`], 'the token the host did not take is revoked');
    assert.equal(shell.notice(), `Kept lab is synced with ${picked}. NAS cannot show this computer: Cannot reach http://nas.lan:9001`);

    // a server older than this app knows no such scope
    shown.links = [];
    shown.fail = null;
    const routes = nas.fake.routes;
    nas.fake.routes = (p, init) => (p === '/api/integrations/tokens' && init.method === 'POST' && JSON.parse(init.body).scope === 'computer'
      ? { failWith: 422, body: { detail: [{ msg: 'string does not match pattern' }] } } : routes(p, init));
    await add();
    assert.equal(shell.notice(), `Kept lab is synced with ${picked}. NAS is older than this app: it cannot show this computer.`);
    assert.equal(handed().length, 2, 'nothing handed to the host');
  } finally {
    sidecar.start = realStart;
    delete process.env.GAMMA_SHELL_PICK_DIR;
    shell.pretendShown(null, null);
  }
});

test('from the panel, Show this computer there and Stop showing on a vault of another server; the last vault of that server and workspace removed stops showing it', async () => {
  fresh();
  const host = server('Host');
  const nas = server('NAS', [], { remote: 'http://nas.lan:9001' });
  const far = (id, ws = 'team') => vaultLink({ id, workspace_id: ws, remote_url: 'http://nas.lan:9001', token_id: `vt-${id}` });
  host.fake.vaults = [far('v1'), far('v2'), far('v3', 'lab')];
  host.fake.routes = (p, init) => {
    const m = p.match(/^\/api\/folder-links\/([^/]+)$/);
    if (m && init.method === 'DELETE') {
      host.fake.vaults = host.fake.vaults.filter((v) => v.id !== m[1]);
      return { ok: true };
    }
    return null;
  };
  const shown = computerRoutes(host, nas);
  // the panel mints and revokes with the window's session, signed into the remote
  electron.session.defaultSession.fetch = async (url, init = {}) => nas.fake.answer(new URL(url).pathname, init, new URL(url));
  const linkCalls = (method) => host.fake.calls.filter((c) => c.path.startsWith('/api/computer-links') && c.method === method);
  try {
    await shell.refreshKeeping();
    let [item] = shell.keeping().items;
    assert.deepEqual([item.computer.text, item.computer.button], ['Not shown on NAS', 'Show this computer there']);

    await shell.keepingAction('vault', host.srv.id, 'v1', 'show-computer');
    const [minted] = shown.minted;
    assert.deepEqual([minted.scope, minted.name], ['computer', `Gamma desktop: ${shell.computerName}`]);
    const [hand] = linkCalls('POST');
    assert.deepEqual(hand.body, { remote_url: 'http://nas.lan:9001', workspace: 'team', token: minted.token, token_id: minted.id });
    assert.equal(hand.headers['X-Gamma-Shell'], shell.shellSecret);
    assert.equal(shell.notice(), `${shell.computerName} is shown on NAS: only your account there sees it, with the vaults it keeps and the assistants here.`);
    await shell.refreshKeeping();
    [item] = shell.keeping().items;
    assert.deepEqual([item.computer.text, item.computer.button], [`Shown on NAS as ${shell.computerName} · connected`, 'Stop showing']);
    assert.equal(shell.keeping().items.find((i) => i.id === 'v3').computer.text, 'Not shown on NAS', 'another workspace of that server is its own');

    await shell.keepingAction('vault', host.srv.id, 'v1', 'hide-computer');
    const [stop] = linkCalls('DELETE');
    assert.equal(stop.path, '/api/computer-links/c1');
    assert.equal(stop.headers['X-Gamma-Shell'], shell.shellSecret);
    assert.deepEqual(revoked(nas), [`${minted.id}@team`], 'its token revoked on the remote');
    assert.equal(shell.notice(), `${shell.computerName} is no longer shown on NAS; its token there is revoked.`);
    assert.deepEqual(host.fake.vaults.map((v) => v.id), ['v1', 'v2', 'v3'], 'the vaults stay');

    // removing a vault while another of that server and workspace stays keeps showing it; the last one stops
    await shell.keepingAction('vault', host.srv.id, 'v2', 'show-computer');
    await shell.removeVault(host.srv.id, 'v1', 'keep');
    assert.equal(linkCalls('DELETE').length, 1, 'v2 keeps it shown');
    assert.deepEqual(revoked(nas).slice(1), ['vt-v1@team'], 'the vault\'s own token');
    await shell.removeVault(host.srv.id, 'v2', 'keep');
    assert.equal(linkCalls('DELETE').at(-1).path, '/api/computer-links/c1');
    assert.deepEqual(revoked(nas).slice(2), ['vt-v2@team', `${shown.minted[1].id}@team`]);
    assert.deepEqual(shown.links, []);

    // a token that server did not revoke (another account signed in there) is said, never claimed revoked
    host.fake.vaults = [far('v4')];
    await shell.refreshKeeping();
    await shell.keepingAction('vault', host.srv.id, 'v4', 'show-computer');
    const routes = nas.fake.routes;
    nas.fake.routes = (p, init) => (p.startsWith('/api/integrations/tokens/') && init.method === 'DELETE' ? { ok: true, revoked: false } : routes(p, init));
    await shell.keepingAction('vault', host.srv.id, 'v4', 'hide-computer');
    assert.equal(shell.notice(), `${shell.computerName} is no longer shown on NAS, but its token there could not be revoked: remove “Gamma desktop: ${shell.computerName}” in NAS's Settings → Integrations, signed in as the account that made it.`);
    nas.fake.routes = routes;
  } finally {
    delete electron.session.defaultSession.fetch;
  }
});

test('Settings → AI\'s servers this computer answers: Add a server… asks which and for which workspace and mints with the window\'s session, no vault needed; one refused gets a new token; letting it answer the asks is asked first with the shell\'s word; Remove revokes its token there', async () => {
  fresh();
  const host = server('Host');
  const nas = server('NAS', [], { remote: 'http://nas.lan:9001' });
  nas.fake.workspaces = [{ id: 'team', name: 'Team', personal: false, role: 'editor', mirror_of: '' },
    { id: 'nas_mine', name: 'My NAS', personal: true, role: 'owner', mirror_of: '' },
    { id: 'clone', name: 'A clone', personal: false, role: 'owner', mirror_of: 'http://elsewhere' }];
  const shown = computerRoutes(host, nas);
  // the window's session is signed into NAS, as in the launcher
  electron.session.defaultSession.fetch = async (url, init = {}) => nas.fake.answer(new URL(url).pathname, init, new URL(url));
  shell.pretendShown(host.srv, windowOn(host.fake));
  const linkCalls = (method) => host.fake.calls.filter((c) => c.path.startsWith('/api/computer-links') && c.method === method);
  try {
    // which server (the only one), then which workspace: the personal one first, a clone never
    shell.answers.push(0, 1);
    assert.equal(await shell.addServerFromPage('mine', 'new'), true);
    const pick = keeping.serverAsk([{ name: 'NAS' }], shell.computerName);
    assert.deepEqual(shell.asked.slice(-2), [`${pick.message} ${pick.detail}`,
      `${keeping.serverPlaceAsk('NAS', []).message} ${keeping.serverPlaceAsk('NAS', []).detail}`]);
    assert.deepEqual(keeping.serverPlaceAsk('NAS', [{ name: 'My NAS' }, { name: 'Team' }]).buttons, ['My NAS', 'Team', 'Cancel']);
    const [minted] = shown.minted;
    assert.deepEqual([minted.scope, minted.name], ['computer', `Gamma desktop: ${shell.computerName}`]);
    const mint = nas.fake.calls.find((c) => c.path === '/api/integrations/tokens' && c.method === 'POST');
    assert.equal(mint.headers['X-Gamma-Workspace'], 'team');
    const [hand] = linkCalls('POST');
    assert.deepEqual(hand.body, { remote_url: 'http://nas.lan:9001', workspace: 'team', token: minted.token, token_id: minted.id });
    assert.equal(hand.headers['X-Gamma-Shell'], shell.shellSecret);
    assert.equal(shell.notice(), `${shell.computerName} is shown on NAS: only your account there sees it, with the vaults it keeps and the assistants here.`);
    assert.equal(shell.registry.getSettings().folderHost, host.srv.id, 'its channel runs at launch');
    for (const c of nas.fake.calls) assert.equal(c.headers['X-Gamma-Shell'], undefined, 'the word never goes to the remote');

    // letting NAS answer the agents' asks: asked first, Cancel the default under the harness
    assert.equal(await shell.linkAsksFromPage('mine', 'c1', true), null);
    assert.deepEqual(linkCalls('PATCH'), []);
    assert.equal(shell.asked.at(-1), `${keeping.linkAsksAsk('NAS').message} ${keeping.linkAsksAsk('NAS').detail}`);
    shell.answers.push(0);
    assert.equal(await shell.linkAsksFromPage('mine', 'c1', true), true);
    const [on] = linkCalls('PATCH');
    assert.deepEqual([on.path, on.body, on.headers['X-Gamma-Shell']], ['/api/computer-links/c1', { asks: true }, shell.shellSecret]);
    assert.equal(shell.notice(), 'NAS may now answer what the agents here ask to run.');
    const asks = shell.asked.length;
    assert.equal(await shell.setLinkAsks(host.srv.id, 'c1', true), false, 'so already');
    assert.equal(await shell.linkAsksFromPage('mine', 'c1', false), true);
    const off = linkCalls('PATCH').at(-1);
    assert.deepEqual([off.body, off.headers['X-Gamma-Shell']], [{ asks: false }, undefined]);
    assert.equal(shell.asked.length, asks, 'off asks nothing');
    assert.equal(shell.notice(), 'What the agents here ask to run is answered on this computer only, not on NAS.');
    await assert.rejects(shell.setLinkAsks(host.srv.id, 'gone', true, true), /no longer answers that server/);

    // a link NAS refused is handed a new token, asked nothing
    shown.links = shown.links.map((c) => ({ ...c, status: { state: 'refused', error: '', at: '' } }));
    const before = shell.asked.length;
    assert.equal(await shell.addServerFromPage('mine', 'c1'), true);
    assert.equal(shell.asked.length, before);
    assert.equal(shown.minted.length, 2);
    assert.deepEqual(linkCalls('POST').at(-1).body.workspace, 'team');

    // signed out of NAS: it offers to open NAS to sign in (Cancel under the harness), and mints nothing
    const routes = nas.fake.routes;
    nas.fake.routes = (p, init) => (p === '/api/session' ? { user: null } : routes(p, init));
    assert.equal(await shell.addServerFromPage('mine', 'new'), null);
    assert.match(shell.asked.at(-1), /^Sign in to NAS first You are not signed in to NAS in this window\./);
    assert.equal(shown.minted.length, 2);
    nas.fake.routes = routes;

    // Remove: the link forgotten with the shell's word, its token revoked on NAS; the host no longer starts at launch for it
    const id = shown.links[0].id;
    const tokenId = shown.links[0].token_id;
    assert.equal(await shell.removeLinkedServer(host.srv.id, id), true);
    const stop = linkCalls('DELETE').at(-1);
    assert.deepEqual([stop.path, stop.headers['X-Gamma-Shell']], [`/api/computer-links/${id}`, shell.shellSecret]);
    assert.deepEqual(revoked(nas), [`${tokenId}@team`]);
    assert.equal(shell.notice(), `${shell.computerName} is no longer shown on NAS; its token there is revoked.`);
    assert.equal(shell.registry.getSettings().folderHost, '');
    assert.equal(await shell.removeLinkedServer(host.srv.id, id), false, 'gone already');

    // no remote server in the launcher: nothing to answer
    shell.registry.remove(nas.srv.id);
    await assert.rejects(shell.addServerFromPage('mine', 'new'), /Add the other server in the launcher first/);
  } finally {
    delete electron.session.defaultSession.fetch;
    shell.pretendShown(null, null);
  }
});

test('a window getting the focus asks each running local server to look at its vaults, at most every ten seconds', async () => {
  fresh();
  const a = server('A');
  const b = server('B');
  const off = server('Off', [], { running: false });
  registry.addRemote('NAS', 'http://nas.lan:9001');
  const hints = (s) => s.fake.calls.filter((c) => c.path === '/api/folder-links/hint' && c.method === 'POST').length;
  shell.hintServers();
  await until(() => hints(a) === 1 && hints(b) === 1, 'both running servers hinted');
  assert.equal(off.fake.calls.length, 0, 'a stopped server is not started for it');
  shell.hintServers();
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual([hints(a), hints(b)], [1, 1], 'a second focus soon after asks nothing');
});

test('a page\'s Continue in a terminal: the command is the open server\'s answer, asked in the page\'s workspace, its refusals said in the notice', async () => {
  fresh();
  const terminal = require('../lib/terminal');
  const realOnPath = terminal.onPath;
  terminal.onPath = (name) => (name === 'osascript' ? null : `/found/${name}`); // a terminal on every platform
  try {
    const s = server('Local');
    const argv = [path.join(dir, 'codex'), 'resume', 'thread-1'];
    let answer = { cwd: dir, argv, agent: 'codex', label: 'Codex' };
    s.fake.routes = (p) => (p === '/api/local-agents/chat/terminal' ? answer : null);
    shell.pretendShown(s.srv, windowOn(s.fake));
    const asks = () => s.fake.calls.filter((c) => c.path === '/api/local-agents/chat/terminal');

    const run = await shell.terminalFromPage('mine', 'p1');
    const [call] = asks();
    assert.deepEqual([call.query, call.method, call.headers['X-Gamma-Workspace']], ['?bucket=p1', 'GET', 'mine']);
    assert.deepEqual(shell.terminals.at(-1), run);
    assert.equal(run.options.cwd, dir);
    assert.ok(run.args.includes('thread-1'), 'the session resumed');
    assert.equal(shell.notice(), 'Opened Codex’s conversation in a terminal.');

    // the server's refusals, said as they are; nothing opened
    const opened = shell.terminals.length;
    for (const [status, detail] of [[409, 'Codex is still working: stop it first.'], [404, 'This conversation has no session to continue.']]) {
      s.fake.routes = (p) => (p === '/api/local-agents/chat/terminal' ? { failWith: status, body: { detail } } : null);
      assert.equal(await shell.terminalFromPage('mine', 'p1'), null);
      assert.equal(shell.notice(), detail);
    }
    // an answer that is no command, or a directory not there
    s.fake.routes = (p) => (p === '/api/local-agents/chat/terminal' ? answer : null);
    answer = { cwd: dir, argv: 'codex resume thread-1', label: 'Codex' };
    assert.equal(await shell.terminalFromPage('mine', 'p1'), null);
    assert.equal(shell.notice(), 'The answer names no command to run in the terminal.');
    const gone = path.join(dir, 'gone');
    answer = { cwd: gone, argv, label: 'Codex' };
    assert.equal(await shell.terminalFromPage('mine', 'p1'), null);
    assert.equal(shell.notice(), `${gone} is not on this computer any more.`);
    assert.equal(shell.terminals.length, opened);

    // a remote server's page is not asked of
    const remote = server('NAS', [], { remote: 'https://nas.example' });
    shell.pretendShown(remote.srv, windowOn(s.fake, [{ origin: 'https://nas.example', fake: remote.fake }]));
    assert.equal(await shell.terminalFromPage('mine', 'p1'), null);
    assert.equal(remote.fake.calls.length, 0);
    assert.equal(shell.terminals.length, opened);
  } finally {
    terminal.onPath = realOnPath;
    shell.pretendShown(null, null);
  }
});
