// lib/shellSecurity.js: which page in which view the shell trusts, the
// bundled bar and launcher in their own top-level frames, and the tracking
// dialog over the window, held to its host's origin. `npm test` in
// desktop/.

const test = require('node:test');
const assert = require('node:assert/strict');
const { pages: shellPages, trustedShellSender, trackPageAllows, fromTrackOverlay } = require('../lib/shellSecurity');

test('shell IPC accepts only its bundled page in the correct top-level view', () => {
  const bar = { webContents: { mainFrame: { url: shellPages.bar } } };
  const content = { webContents: { mainFrame: { url: shellPages.launcher + '?theme=dark&error=message#status' } } };
  const eventFor = (view) => ({ sender: view.webContents, senderFrame: view.webContents.mainFrame });
  assert.equal(trustedShellSender(eventFor(bar), bar, content), true);
  assert.equal(trustedShellSender(eventFor(content), bar, content), true);
  for (const url of ['file:///tmp/attacker.html', shellPages.launcher + '.html', 'https://gamma.invalid/', shellPages.bar]) {
    content.webContents.mainFrame.url = url;
    assert.equal(trustedShellSender(eventFor(content), bar, content), false, url);
  }
  assert.equal(trustedShellSender({ sender: bar.webContents, senderFrame: { url: shellPages.bar } }, bar, content), false, 'subframe');
  const other = { webContents: { mainFrame: { url: shellPages.bar } } };
  assert.equal(trustedShellSender(eventFor(other), bar, content), false, 'another window');
  assert.equal(trustedShellSender({}, bar, content), false, 'missing frame');
});

test('the tracking dialog over the window goes nowhere but its host, and its word is taken only from its own view\'s main frame there', () => {
  const host = 'http://127.0.0.1:50999';
  assert.equal(trackPageAllows(`${host}/?dialog=track&link=w1`, host), true);
  for (const url of ['http://127.0.0.1:50998/', 'https://nas.lan/', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url']) {
    assert.equal(trackPageAllows(url, host), false, url);
  }
  const view = { webContents: { mainFrame: { url: `${host}/?dialog=track` } } };
  const overlay = { view, origin: host };
  const from = (sender, frame) => ({ sender, senderFrame: frame });
  assert.equal(fromTrackOverlay(from(view.webContents, view.webContents.mainFrame), overlay), true);
  assert.equal(fromTrackOverlay(from(view.webContents, view.webContents.mainFrame), null), false, 'no dialog up');
  assert.equal(fromTrackOverlay(from(view.webContents, { url: `${host}/` }), overlay), false, 'a subframe');
  const content = { mainFrame: { url: `${host}/` } };
  assert.equal(fromTrackOverlay(from(content, content.mainFrame), overlay), false, 'the window\'s own page');
  view.webContents.mainFrame.url = 'https://nas.lan/';
  assert.equal(fromTrackOverlay(from(view.webContents, view.webContents.mainFrame), overlay), false, 'navigated away');
  assert.equal(fromTrackOverlay({}, overlay), false, 'no frame');
});
