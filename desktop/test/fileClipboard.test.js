// lib/fileClipboard.js: the file a page's Copy PDF puts on the clipboard,
// in each system's own form.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { copyDocument, putFile, WINDOWS_SET } = require('../lib/fileClipboard');

class ClipboardItem {
  constructor(data) { this.data = data; }
}

for (const platform of ['darwin', 'linux']) {
  test(`${platform} writes an Electron file list with one percent-encoded file URL`, async () => {
    const written = [];
    const clipboard = { write: async (items) => written.push(...items) };
    await putFile('/tmp/gamma-copy-x/Rydberg atoms — été #1 %.pdf', { clipboard, ClipboardItem, platform });
    assert.deepEqual(written, [new ClipboardItem({
      'text/uri-list': 'file:///tmp/gamma-copy-x/Rydberg%20atoms%20%E2%80%94%20%C3%A9t%C3%A9%20%231%20%25.pdf\r\n',
    })]);
  });
}

test('Copy PDF keeps a visible filename, the original bytes and the previous copy if the next write fails', async (t) => {
  const bytes = Buffer.from([0, 1, 127, 255]);
  const first = await copyDocument('.Paper.PDF', '.pdf', bytes, async () => {});
  t.after(() => fs.rmSync(path.dirname(first), { recursive: true, force: true }));
  assert.equal(path.basename(first), 'Paper.pdf');
  let failed;
  const clipboard = { write: async () => { throw new Error('Clipboard refused the copy'); } };
  await assert.rejects(copyDocument('Other', '.pdf', bytes, (file) => {
    failed = file;
    return putFile(file, { clipboard, ClipboardItem, platform: 'darwin' });
  }), /Clipboard refused/);
  assert.equal(fs.existsSync(path.dirname(failed)), false);
  assert.deepEqual(fs.readFileSync(first), bytes);
});

test('Windows sets the file list through PowerShell, the path in the environment and never in the script', async () => {
  const runs = [];
  const name = "C:\\Temp\\gamma-copy-x\\it's $(Remove-Item C:\\x).pdf";
  const run = (cmd, args, opts, done) => { runs.push({ cmd, args, file: opts.env.GAMMA_CLIPBOARD_FILE, hide: opts.windowsHide }); done(null, '', ''); };
  await putFile(name, { clipboard: null, platform: 'win32', run });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].cmd, 'powershell.exe');
  assert.equal(runs[0].args[runs[0].args.length - 1], WINDOWS_SET);
  assert(!runs[0].args.some((a) => a.includes('Remove-Item')), 'the name is no part of the command');
  assert.equal(runs[0].file, name);
  assert.equal(runs[0].hide, true);
  const failing = (cmd, args, opts, done) => done(new Error('exit 1'), '', 'Set-Clipboard: access denied');
  await assert.rejects(putFile(name, { platform: 'win32', run: failing }), /access denied/);
});
