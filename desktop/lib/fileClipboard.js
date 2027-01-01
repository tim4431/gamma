// A file on the system clipboard as a file manager's Copy leaves it, so a
// paste in Finder, Explorer, a file manager or a chat app takes the file
// itself: a Gamma page's Copy PDF (lib/thisComputer.js copyFileFromPage).
//
// - macOS and Linux: Electron maps a ClipboardItem's text/uri-list to
//   the native file list that Finder and other file managers paste.
// - Windows: CF_HDROP, the list Explorer's Copy makes, through Windows
//   PowerShell's `Set-Clipboard -LiteralPath` (the 5.1 every Windows has;
//   PowerShell 7 dropped the parameter). The path goes in the environment,
//   never on the command line, so no name is read as script.
//
// `deps` stand in for Electron's clipboard and child_process in the tests.

const { execFile } = require('child_process');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const WINDOWS_SET = 'Set-Clipboard -LiteralPath $env:GAMMA_CLIPBOARD_FILE';

function putFile(file, { clipboard, ClipboardItem, platform = process.platform, run = execFile } = {}) {
  if (platform === 'win32') {
    return new Promise((resolve, reject) => {
      run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SET],
        { env: { ...process.env, GAMMA_CLIPBOARD_FILE: file }, windowsHide: true, timeout: 20_000 },
        (err, _stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim() || 'PowerShell could not set the clipboard.')) : resolve()));
    });
  }
  const url = pathToFileURL(file, { windows: false }).href;
  return clipboard.write([new ClipboardItem({ 'text/uri-list': `${url}\r\n` })]);
}

// The clipboard points to a file, so keep the previous one until the
// replacement is accepted. On a failed write only the new copy goes.
let copyDir = '';
async function copyDocument(title, ext, bytes, copy) {
  // An imported page often has its filename as its title. Keep one
  // extension and avoid a leading dot, which would hide it in Finder.
  let stem = String(title || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
  if (stem.toLowerCase().endsWith(ext)) stem = stem.slice(0, -ext.length);
  stem = stem.replace(/^[. ]+/, '').slice(0, 120) || 'Gamma file';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gamma-copy-'));
  const file = path.join(dir, stem + ext);
  try {
    await fs.writeFile(file, bytes);
    await copy(file);
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  if (copyDir) fs.rm(copyDir, { recursive: true, force: true }).catch(() => {});
  copyDir = dir;
  return file;
}

module.exports = { copyDocument, putFile, WINDOWS_SET };
