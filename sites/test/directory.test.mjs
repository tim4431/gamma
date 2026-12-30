// What /extensions/ answers from the database: the index the servers read,
// the pages, and everything it leaves to the files. No network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/index.js';
import { files, openD1 } from './d1.mjs';

const manifest = (id, version, more) => ({ id, name: `The ${id}`, version, apiVersion: 2, description: 'Counts words.', ...more });
const [A, B, C] = ['a', 'b', 'c'].map(letter => letter.repeat(40));

function site() {
  const DB = openD1();
  const env = { DB, ASSETS: files('<title>{{title}}</title><link href="{{path}}"><main class="{{pageClass}}">{{content}}</main>{{source}}') };
  const get = (path, init) => worker.fetch(new Request(`https://gammapdf.com${path}`, { redirect: 'manual', ...init }), env);
  return { DB, env, get, text: async path => (await get(path)).text() };
}

test('the index has every extension in its section, the newest version first', async () => {
  const { DB, get } = site();
  assert.deepEqual(await (await get('/extensions/index.json')).json(), { schema: 1, official: {}, community: {} });
  DB.list('acme/tools', manifest('acme.tools', '1.9.0'), { sha: A });
  DB.list('acme/tools', manifest('acme.tools', '1.10.0', { name: 'New name', apiVersion: '^2.1.0' }), { sha: B, stars: 5, updated: '2026-12-01T00:00:00Z' });
  DB.list('gamma/daily', manifest('daily', '0.3.0'), { sha: C, official: 1, withdrawn: '' });
  const answer = await get('/extensions/index.json');
  assert.match(answer.headers.get('content-type'), /^application\/json/);
  assert.equal(answer.headers.get('x-content-type-options'), 'nosniff');
  const official = { daily: { name: 'The daily', repository: 'https://github.com/gamma/daily', manifest: manifest('daily', '0.3.0'),
    releases: [{ version: '0.3.0', apiVersion: 2, commit: C }], withdrawn: '' } };
  assert.deepEqual(await answer.json(), { schema: 1, official, community: {
    'acme.tools': { name: 'New name', repository: 'https://github.com/acme/tools', manifest: manifest('acme.tools', '1.10.0', { name: 'New name', apiVersion: '^2.1.0' }),
      releases: [{ version: '1.10.0', apiVersion: '^2.1.0', commit: B }, { version: '1.9.0', apiVersion: 2, commit: A }],
      stars: 5, updated: '2026-12-01T00:00:00Z' } } });
  assert.deepEqual(await (await get('/extensions/official.json')).json(), official);
});

test('a new listing is there at the next request, once it has a release', async () => {
  const { DB, get, text } = site();
  DB.sqlite.exec("INSERT INTO extensions (id, repository) VALUES ('acme.tools', 'https://github.com/acme/tools')");
  assert.deepEqual((await (await get('/extensions/index.json')).json()).community, {});
  assert.match(await text('/extensions/'), /None yet/);
  DB.list('acme/tools', manifest('acme.tools', '1.0.0'));
  assert.match(await text('/extensions/'), /href="\/extensions\/acme.tools\/"/);
  assert.match(await text('/extensions/acme.tools/'), /<title>The acme.tools · Extensions<\/title><link href="\/extensions\/acme.tools\/">/);
});

test('the Daily arXiv preview follows its active official listing', async () => {
  const { DB, text } = site();
  const repo = 'tim4431/gamma-daily-arxiv';
  const preview = /\/media\/daily-arxiv\.webp/;
  DB.list('gamma/other', manifest('other', '1.0.0'), { official: 1 });
  DB.list(repo, manifest('daily-arxiv', '1.0.0', { name: 'Daily arXiv' }));
  assert.doesNotMatch(await text('/extensions/'), preview);

  DB.list(repo, manifest('daily-arxiv', '1.1.0', { name: 'New feed' }), { official: 1, sha: B });
  const page = await text('/extensions/');
  assert.match(page, preview);
  assert.match(page, />New feed</);
  assert.match(page, /1\.1\.0/);

  DB.sqlite.exec("UPDATE extensions SET withdrawn = 'retired' WHERE id = 'daily-arxiv'");
  assert.doesNotMatch(await text('/extensions/'), preview);
});

test('a request reads the whole register only after it changed', async t => {
  const kept = new Map();
  globalThis.caches = { default: { match: async key => kept.get(key)?.clone(), put: async (key, response) => { kept.set(key, response); } } };
  t.after(() => { delete globalThis.caches; });
  const { DB, get, text } = site();
  const whole = t.mock.method(DB, 'batch');
  DB.list('acme/tools', manifest('acme.tools', '1.0.0'));
  const first = await get('/extensions/index.json');
  const index = await first.json();
  assert.deepEqual(await (await get('/extensions/index.json')).json(), index);
  assert.match(await text('/extensions/acme.tools/'), /The acme.tools/);
  assert.equal(whole.mock.callCount(), 1);
  const known = { headers: { 'If-None-Match': `W/${first.headers.get('etag')}` } };
  assert.equal((await get('/extensions/index.json', known)).status, 304);
  // A new version, new stars and a withdrawal each show at the next request.
  for (const [change, seen] of [
    [() => DB.list('acme/tools', manifest('acme.tools', '1.1.0')), entry => entry.releases.length === 2],
    [() => DB.sqlite.exec('UPDATE extensions SET stars = 5'), entry => entry.stars === 5],
    [() => DB.sqlite.exec("UPDATE extensions SET withdrawn = 'gone'"), entry => entry.withdrawn === 'gone'],
  ]) {
    change();
    const answer = await get('/extensions/index.json', known);
    assert.equal(answer.status, 200);
    assert.ok(seen((await answer.json()).community['acme.tools']));
  }
  assert.equal(whole.mock.callCount(), 4);
  assert.equal(new Set([...kept.keys()].map(key => new URL(key).pathname)).size, 4);
});

test('a page says what the extension asks for and what the assistant can do', async () => {
  const { DB, text } = site();
  DB.list('acme/tools', manifest('acme.tools', '1.0.0', { apiVersion: '^2.1.0', permissions: { ai: 'Writes a <b>digest</b>.' }, actions: [
    { id: 'list', title: 'List pages', chat: { description: 'Lists them', changes: false } },
    { id: 'count', title: 'Count a page', background: true, chat: { description: 'Counts it' } }, { id: 'read', title: 'Read' }] }));
  DB.list('acme/old', manifest('acme.old', '1.0.0', { actions: [{ id: 'read', title: 'Read' }] }));
  const page = await text('/extensions/acme.tools/');
  assert.match(page, /<dt>List pages<\/dt><dd>Server action\. For the assistant: reads only<\/dd>/);
  assert.match(page, /<dt>Count a page<\/dt><dd>Background action\. For the assistant: can change something<\/dd>/);
  assert.match(page, /<dt>Read<\/dt><dd>Server action<\/dd>/);
  assert.match(page, /<dt>Your AI model<\/dt><dd>Writes a &lt;b&gt;digest&lt;\/b&gt;\.<\/dd>/);
  assert.doesNotMatch(await text('/extensions/acme.old/'), /What it asks for|For the assistant/);
});

test('text of a stranger is text, and a withdrawn listing keeps only its page', async () => {
  const { DB, get, text } = site();
  const attack = '"><img src=x onerror=alert(1)> {{source}} $&';
  DB.list('acme/x', manifest('acme.x', '1.0.0', { name: attack, description: attack, views: [{ id: 'v', title: attack }], actions: [{ id: 'a', title: attack }] }));
  DB.list('acme/old', manifest('acme.old', '1.0.0'), { withdrawn: 'Its <b>account</b> was taken over.' });
  for (const path of ['/extensions/', '/extensions/acme.x/']) {
    const page = await text(path);
    assert.doesNotMatch(page, /<img/);
    assert.match(page, /&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt; {{source}} \$&amp;/);
  }
  assert.doesNotMatch(await text('/extensions/'), /acme.old/);
  const page = await text('/extensions/acme.old/');
  assert.match(page, /Its &lt;b&gt;account&lt;\/b&gt; was taken over/);
  assert.doesNotMatch(page, /data-open-extension/);
  const { headers } = await get('/extensions/acme.old/');
  assert.equal(headers.get('x-frame-options'), 'DENY', 'the pages have the headers of the files');
  assert.equal(headers.get('etag'), null);
});

test('everything else is left to the files', async () => {
  const { DB, env, get } = site();
  DB.list('acme/tools', manifest('acme.tools', '1.0.0'));
  for (const path of ['/extensions/publish/', '/extensions/nobody/', '/extensions/constructor/', '/extensions/index.json/', '/extensions/acme.tools/x', '/extensionsx', '/docs/']) {
    assert.equal(await (await get(path)).text(), `file ${path}`);
  }
  assert.equal(await (await get('/extensions/index.json', { method: 'POST' })).text(), 'file /extensions/index.json', 'it only reads');
  for (const path of ['/extensions', '/extensions/acme.tools']) {
    const answer = await get(`${path}?q=a`);
    assert.deepEqual([answer.status, answer.headers.get('location')], [307, `https://gammapdf.com${path}/?q=a`]);
  }
  const www = await worker.fetch(new Request('http://www.gammapdf.com/extensions/?a=1'), env);
  assert.deepEqual([www.status, www.headers.get('location')], [301, 'https://gammapdf.com/extensions/?a=1']);
});

test('a database that fails is an error, never an empty directory', async t => {
  const { env, get } = site();
  t.mock.method(console, 'error', () => {});
  env.DB = { prepare: () => ({ all: async () => { throw new Error('D1_ERROR'); } }) };
  for (const path of ['/extensions/index.json', '/extensions/']) {
    const answer = await get(path);
    assert.equal(answer.status, 503);
    assert.match(await answer.text(), /not available right now/);
  }
  assert.equal((await get('/extensions/publish/')).status, 200);
});
