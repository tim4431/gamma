// lib/agentAskBar.js under the shell harness (shellHarness.js): a work
// folder of another server while its agent may ask (setAgentRuns 'ask'),
// and the card the host's asks draw in the bar: over the whole window, the
// content view hidden, armed after a quiet focused second, answered only
// for a press made since, and what the bar says of each answer.
// `npm test` in desktop/.

const test = require('node:test');
const assert = require('node:assert/strict');
const { timers, noop, windows, registry, running, shell, fresh, until, vaultLink, codexRuns, SHOWN, askingWindow, closeAsking } = require('./shellHarness');

// A work folder of NAS kept by the host, Codex working there.
const farWork = (more = {}) => vaultLink({ workspace_id: 'nas-ws', remote_url: 'https://nas.lab:5001', plain: '', token_id: 't1',
  push: 'everything', work: true, mine: true, agent: { name: 'codex', label: 'Codex', ready: true, problem: '', running: null }, ...more });

// An ask as the host lists it (`GET /api/local-agents/asks`).
const askOf = (id, more = {}) => ({
  id, turn_id: 't1', link_id: 'v1', agent: 'codex', label: 'Codex', kind: 'command', command: 'curl -L https://example.org/refs.bib -o refs.bib',
  dir: 'C:\\Papers', folder: 'C:\\Papers', file: '', host: 'example.org', reason: 'Fetch the bibliography the paper cites.',
  server: { origin: 'https://nas.lab:5001', account: 'alice' }, at: '2026-11-13T10:02:00Z', expires_at: '2026-11-13T10:12:00Z', ...more,
});

// The arming timer lib/agentAskBar.js set last, still due.
const armTimer = () => timers.filter((t) => !t.cleared && t.ms === 1000).at(-1);
// A timer run, as it comes due: it is not due again.
const fire = (t) => { t.cleared = true; t.fn(); };

// The card shown `key`, drawn by the bar and armed.
function armedCard(key) {
  assert.equal(shell.agentAskDrawn(key), true);
  fire(armTimer());
  assert.equal(shell.agentAsk().armed, true);
}

test('a card covers the whole window with the page hidden and the title Gamma, waits behind the one shown, and goes with the queue', async () => {
  fresh();
  registry.addRemote('NAS', 'https://nas.lab:5001');
  const { w, content, bar } = await askingWindow();
  try {
    assert.deepEqual([bar.bounds.height, content.visible], [38, true]);
    let card = shell.pretendAsks([askOf('a1')]);
    assert.deepEqual([card.key, card.title, card.armed, card.count], ['a1', 'Codex wants to run a command', false, '']);
    assert.deepEqual([bar.bounds.height, content.visible, w.title], [900, false, 'Gamma'], 'the bar over the whole window, the page hidden');
    const sent = bar.webContents.sent.filter(([ch]) => ch === 'shell:state').at(-1)[1];
    assert.equal(sent.agentAsk.key, 'a1', 'the bar is handed the card');
    content.webContents.emit('page-title-updated', {}, 'Secret page title');
    assert.equal(w.title, 'Gamma', 'the page names nothing meanwhile');
    // an older ask that comes after waits behind it; the count says so
    card = shell.pretendAsks([askOf('a0', { at: '2026-11-13T10:00:00Z' }), askOf('a1')]);
    assert.deepEqual([card.key, card.count], ['a1', '1 of 2 waiting']);
    // a page's download meanwhile is cancelled
    let cancelled = 0;
    content.webContents.session.emit('will-download', {}, { cancel: () => { cancelled += 1; }, getFilename: () => 'x.zip', setSavePath: noop });
    assert.equal(cancelled, 1);
    // the shown ask goes unanswered here (withdrawn, Stop on the NAS): the next one is drawn afresh and says so
    shell.agentAskDrawn('a1');
    card = shell.pretendAsks([askOf('a0', { at: '2026-11-13T10:00:00Z' })]);
    assert.deepEqual([card.key, card.armed, armTimer()], ['a0', false, undefined]);
    assert.ok(card.notes.includes('The question before this one went away: this is another one.'));
    // the launcher meanwhile keeps it
    shell.loadLauncher();
    assert.equal(shell.agentAsk().key, 'a0');
    // none left: the strip again, the page shown, its title back
    shell.pretendAsks([]);
    assert.equal(shell.agentAsk(), null);
    assert.deepEqual([bar.bounds.height, content.visible, w.title], [38, true, 'Secret page title']);
  } finally {
    closeAsking();
  }
});

test('the buttons arm a quiet, focused second after the bar drew the card; a press before that counts the second again, an answer needs a press after it, a blur disarms', async () => {
  fresh();
  const { host, w } = await askingWindow({ focused: false });
  const posts = () => host.fake.calls.filter((c) => c.path.startsWith('/api/local-agents/asks/') && c.method === 'POST');
  try {
    shell.pretendAsks([askOf('a1')]);
    assert.equal(armTimer(), undefined, 'nothing counts before the bar drew it');
    shell.agentAskDrawn('a1');
    assert.equal(armTimer(), undefined, 'nor while the window has not the focus');
    w.focus();
    const first = armTimer();
    assert.ok(first, 'the focus starts the count');
    shell.pressed('mouseDown'); // a press at 900 ms
    assert.equal(first.cleared, true, 'counted again');
    const second = armTimer();
    assert.notEqual(second, first);
    assert.equal(shell.agentAsk().armed, false, 'not armed at 1100 ms either');
    assert.equal(await shell.answerAgentAsk('a1', 'once'), false, 'an answer before arming is no answer');
    fire(second);
    assert.equal(shell.agentAsk().armed, true);
    assert.equal(await shell.answerAgentAsk('a1', 'once'), false, 'nor one whose press came before arming');
    shell.pressed('mouseDown');
    assert.equal(await shell.answerAgentAsk('a0', 'once'), false, 'nor another card\'s');
    assert.equal(await shell.answerAgentAsk('a1', 'always'), false, 'nor another decision');
    assert.deepEqual(posts(), []);
    // a blur disarms; the focus counts afresh
    w.blur();
    assert.equal(shell.agentAsk().armed, false);
    w.focus();
    fire(armTimer());
    shell.pressed('mouseDown');
    assert.equal(await shell.answerAgentAsk('a1', 'once'), true);
    const [post] = posts();
    assert.deepEqual([post.path, post.body, post.headers['X-Gamma-Shell']], ['/api/local-agents/asks/a1', { decision: 'once' }, shell.shellSecret]);
    assert.equal(shell.notice(), 'Allowed. Codex goes on…');
    assert.equal(shell.agentAsk(), null, 'answered, the card goes');
    // a resize or a move counts the second again too
    shell.pretendAsks([askOf('a2')]);
    shell.agentAskDrawn('a2');
    const t = armTimer();
    w.emit('resize');
    assert.equal(t.cleared, true);
    w.emit('move');
    const moved = armTimer();
    assert.ok(moved);
    // a key (Chromium's rawKeyDown) and a wheel too; a button let go does not
    shell.pressed('rawKeyDown');
    assert.equal(moved.cleared, true, 'a key counts it again');
    const keyed = armTimer();
    shell.pressed('mouseWheel');
    assert.equal(keyed.cleared, true, 'a wheel too');
    const wheeled = armTimer();
    shell.pressed('mouseUp');
    assert.equal(wheeled.cleared, false);
    // a tap on a touchscreen reaches the bar as touchStart (its click is made in the page): it counts again, and it answers
    shell.pressed('touchStart');
    assert.equal(wheeled.cleared, true, 'a tap counts it again');
    fire(armTimer());
    shell.pressed('touchStart');
    assert.equal(await shell.answerAgentAsk('a2', 'deny'), true, 'a tap is the press an answer needs');
    assert.equal(shell.notice(), 'Not allowed. Codex goes on without it…');
  } finally {
    closeAsking();
  }
});

test('a window closed and made again draws the card again, disarmed until drawn; a card with no window makes one on the launcher, inactive, flashed, notified, with the tray\'s line', async () => {
  fresh();
  registry.addRemote('NAS', 'https://nas.lab:5001');
  const { w } = await askingWindow();
  try {
    shell.pretendAsks([askOf('a1')]);
    armedCard('a1');
    w.close();
    assert.equal(shell.hasWindow(), false);
    await shell.showWindow();
    windows.at(-1).focused = true;
    assert.equal(shell.agentAsk().armed, false, 'a new window starts disarmed');
    assert.equal(armTimer(), undefined);
    shell.agentAskDrawn('a1');
    assert.ok(armTimer(), 'armed once the new bar drew it');
    windows.at(-1).close();

    // no window at all: one made for the card
    shell.notifications.length = 0;
    shell.pretendAsks([]);
    shell.pretendAsks([askOf('a2', { folder: 'C:\\Users\\tim\\Papers\\cavity' })]);
    assert.equal(shell.hasWindow(), true);
    const made = windows.at(-1);
    assert.deepEqual([made.opts.show, made.inactive], [false, 1], 'shown without the focus');
    assert.match(shell.launcherUrl(), /\/ui\/launcher\.html\?/, 'on the launcher: bundled, nothing loaded from a server');
    assert.deepEqual(made.flashed, [true]);
    assert.deepEqual(shell.notifications, [{ title: 'Codex asks to run a command', body: 'From NAS, in cavity. Answer it in Gamma\'s window.' }]);
    assert.equal(shell.surfaced.at(-1), 'a2');
    // the tray's first line while it waits
    assert.deepEqual(shell.trayMenu().slice(0, 2).map((i) => i.label || i.type), ['Answer Codex…', 'separator']);
    // a second card within the minute raises no second notification, the window not focused since
    shell.pretendAsks([askOf('a3')]);
    assert.equal(shell.notifications.length, 1);
    assert.deepEqual(shell.trayMenu()[0].label, 'Answer Codex…');
  } finally {
    closeAsking();
  }
});

test('what an answer says: gone meanwhile nothing was allowed and a list read before it does not bring it back; a timeout after it left is unsure; a refusal keeps the card and arms again; Stop declines, then the agent asks no more', async () => {
  fresh();
  registry.addRemote('NAS', 'https://nas.lab:5001');
  const { host } = await askingWindow();
  const posts = () => host.fake.calls.filter((c) => c.path.startsWith('/api/local-agents/asks/') && c.method === 'POST');
  try {
    // 409: the agent no longer waits for it
    host.fake.fail = () => ({ failWith: 409, body: { detail: 'Codex no longer waits for that.' } });
    shell.pretendAsks([askOf('a1'), askOf('a2', { at: '2026-11-13T10:05:00Z' })]);
    armedCard('a1');
    shell.pressed('mouseDown');
    await shell.answerAgentAsk('a1', 'deny');
    assert.equal(shell.notice(), 'Codex no longer waits for that: nothing was allowed here.');
    assert.equal(shell.agentAsk().key, 'a2');
    assert.equal(shell.agentAsk().notes.some((n) => /went away/.test(n)), false, 'answered here: no replacement to say');
    shell.pretendAsks([askOf('a1'), askOf('a2', { at: '2026-11-13T10:05:00Z' })]);
    assert.equal(shell.agentAsk().key, 'a2', 'a list read before the answer does not bring it back');

    // a timeout after the request left: unsure, the card stays and arms again
    host.fake.fail = () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); };
    armedCard('a2');
    shell.pressed('mouseDown');
    await shell.answerAgentAsk('a2', 'once');
    assert.equal(shell.notice(), 'Gamma did not hear whether Codex got your answer: see the chat on NAS.');
    assert.equal(shell.agentAsk().key, 'a2');
    assert.ok(armTimer(), 'armed again');
    // refused by the host (a 403): could not answer, the card stays
    host.fake.fail = () => ({ failWith: 403, body: { detail: 'Only the desktop app answers on this computer.' } });
    fire(armTimer());
    shell.pressed('mouseDown');
    await shell.answerAgentAsk('a2', 'once');
    assert.match(shell.notice(), /^Could not answer Codex: Only the desktop app answers on this computer\. Without an answer it is declined at .+\.$/);
    assert.equal(shell.agentAsk().key, 'a2');

    // Stop asking: a decline, then what the agent may run back to never, its owner's alone
    host.fake.fail = null;
    fire(armTimer());
    shell.pressed('mouseDown');
    await shell.answerAgentAsk('a2', 'stop');
    assert.deepEqual(posts().at(-1).body, { decision: 'deny' });
    const patch = host.fake.calls.filter((c) => c.path === '/api/local-agents/codex' && c.method === 'PATCH').at(-1);
    assert.deepEqual([patch.body, patch.headers['X-Gamma-Shell']], [{ runs: 'never' }, undefined]);
    assert.equal(shell.notice(), 'Not allowed, and Codex no longer asks to run more, here or in the chat.');
    assert.equal(shell.agentAsk(), null);

    // an answer left unsure, then a 409 for the next one: the first may be the one taken, so never "nothing was allowed"
    shell.pretendAsks([askOf('a5')]);
    host.fake.fail = () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); };
    armedCard('a5');
    shell.pressed('mouseDown');
    await shell.answerAgentAsk('a5', 'once');
    assert.equal(shell.notice(), 'Gamma did not hear whether Codex got your answer: see the chat on NAS.');
    host.fake.fail = () => ({ failWith: 409, body: { detail: 'Codex no longer waits for that.' } });
    fire(armTimer());
    shell.pressed('mouseDown');
    await shell.answerAgentAsk('a5', 'deny');
    assert.equal(shell.notice(), 'Gamma did not hear whether Codex got your answer: see the chat on NAS.');
    assert.equal(shell.agentAsk(), null, 'the ask is gone all the same');
    host.fake.fail = null;

    // the host not running: could not answer, nothing sent
    shell.pretendAsks([askOf('a3')]);
    armedCard('a3');
    shell.pressed('mouseDown');
    running.clear();
    const before = posts().length;
    await shell.answerAgentAsk('a3', 'once');
    assert.match(shell.notice(), /^Could not answer Codex: That server is not running\./);
    assert.equal(posts().length, before);
  } finally {
    closeAsking();
  }
});

test('the asks are followed on the host while it answers another server or keeps a work folder of one and an agent may ask, with the shell\'s word, each read held; the host stopping empties the queue', async () => {
  fresh();
  registry.addRemote('NAS', 'https://nas.lab:5001');
  const { host } = await askingWindow();
  const reads = () => host.fake.calls.filter((c) => c.path === '/api/local-agents/asks' && c.method === 'GET');
  let release = () => {};
  let held = null;
  try {
    Object.assign(host.fake, { vaults: [farWork()], agents: codexRuns('never') });
    await shell.refreshKeeping();
    assert.equal(shell.following(), '', 'no agent may ask: nothing followed');
    Object.assign(host.fake, { vaults: [farWork({ remote_url: '', workspace_id: 'mine' })], agents: codexRuns('ask'),
      shown: { links: [] } });
    await shell.refreshKeeping();
    assert.equal(shell.following(), '', 'a work folder of the host\'s own asks in the chat: nothing followed');
    Object.assign(host.fake, { vaults: [], shown: SHOWN });
    await shell.refreshKeeping();
    assert.equal(shell.following(), host.srv.id, 'a server this computer answers, no vault of it: any chat there asks here');
    shell.stopAsks();
    // the host holds a read until its list changes
    const answerOf = host.fake.answer.bind(host.fake);
    host.fake.answer = async (p, init, url) => {
      if (p === '/api/local-agents/asks' && new URLSearchParams(url.search).get('after') === String(host.fake.version)) {
        await new Promise((r) => { release = r; held = url; });
      }
      return answerOf(p, init, url);
    };
    Object.assign(host.fake, { vaults: [farWork()], version: 1, asks: [askOf('a1')] });
    await shell.refreshKeeping();
    assert.equal(shell.following(), host.srv.id);
    await until(() => shell.agentAsk() && held, 'the first read gives the list, the next one is held');
    const q = new URLSearchParams(reads()[0].query);
    assert.deepEqual([q.get('after'), q.get('wait'), reads()[0].headers['X-Gamma-Shell']], ['-1', '20', shell.shellSecret],
      'the first read answered at once');
    assert.equal(new URLSearchParams(held.search).get('after'), '1');
    // the ask goes there (answered elsewhere, Stop on the NAS): the held read gives the new list
    Object.assign(host.fake, { version: 2, asks: [] });
    release();
    await until(() => !shell.agentAsk(), 'the card goes with the list');
    await until(() => new URLSearchParams(held.search).get('after') === '2', 'held again');
    // the host stops: the read fails, the queue empties, nothing is followed
    shell.pretendAsks([askOf('a9')]);
    host.fake.answer = async () => { throw new Error('net::ERR_CONNECTION_RESET'); };
    running.clear();
    Object.assign(host.fake, { version: 3 });
    release();
    await until(() => shell.following() === '', 'the follower ends with the host');
    assert.equal(shell.agentAsk(), null, 'nothing shown can be answered');
  } finally {
    release();
    closeAsking();
  }
});
