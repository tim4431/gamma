// Privileged chrome is a specific bundled page in a specific top-level view,
// never an arbitrary file: URL or a subframe claiming the chrome's address.
const path = require('path');
const { pathToFileURL } = require('url');

const pages = Object.fromEntries(['bar', 'launcher'].map((name) =>
  [name, pathToFileURL(path.join(__dirname, '..', 'ui', `${name}.html`)).href]));

function isShellPage(raw, name) {
  try {
    const url = new URL(raw);
    url.search = '';
    url.hash = '';
    return url.href === pages[name];
  } catch { return false; }
}

function trustedShellSender(event, bar, content) {
  if (!event.senderFrame || !event.sender || event.senderFrame !== event.sender.mainFrame) return false;
  return (event.sender === bar?.webContents && isShellPage(event.senderFrame.url, 'bar'))
    || (event.sender === content?.webContents && isShellPage(event.senderFrame.url, 'launcher'));
}

// The tracking dialog over the window (main.js openTrackOverlay) is a
// host's page held to that host: an address it may go to, of that origin
// (`origin`) over http(s) only.
function trackPageAllows(raw, origin) {
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol) && url.origin === origin;
  } catch { return false; }
}

// A word from that dialog (`overlay`: `{ view, origin }`, null when none is
// up): its own view's main frame, at the host's origin.
function fromTrackOverlay(event, overlay) {
  if (!overlay || !event.sender || event.sender !== overlay.view.webContents) return false;
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false;
  return trackPageAllows(event.senderFrame.url, overlay.origin);
}

module.exports = { pages, isShellPage, trustedShellSender, trackPageAllows, fromTrackOverlay };
