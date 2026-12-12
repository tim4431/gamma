// lib/stage.js against a two-folder install in a temp folder, the update's
// installer replaced by a stand-in that writes a version's files and list:
// `current` names a folder only once it holds the whole version, a failure
// at any step leaves it as it was, a version already named is never
// replaced, and a folder something runs from is never wiped. `npm test` in
// desktop/.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const stage = require('../lib/stage');
const installFiles = require('../lib/installFiles');

const LAUNCHER = 'launcher v1';
const windows = { skip: process.platform !== 'win32' };

// A version folder's files: Gamma.exe, a resource, the launcher, the
// uninstaller and elevate.exe (which the list leaves out), the list.
function writeVersion(dir, version, { launcher = LAUNCHER, skip = null } = {}) {
  fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Gamma.exe'), `app ${version}`);
  fs.writeFileSync(path.join(dir, 'resources', 'app.asar'), `asar ${version}`.repeat(50));
  fs.writeFileSync(path.join(dir, 'resources', 'launcher.exe'), launcher);
  installFiles.writeList(dir, version);
  fs.writeFileSync(path.join(dir, 'resources', 'elevate.exe'), 'elevate');
  fs.writeFileSync(path.join(dir, 'Uninstall Gamma.exe'), `uninstaller ${version}`);
  if (skip) fs.rmSync(path.join(dir, skip));
}

// An install running 1.0.0 from app-a.
function install() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gamma-stage-'));
  writeVersion(path.join(root, 'app-a'), '1.0.0');
  fs.writeFileSync(path.join(root, 'Gamma.exe'), LAUNCHER);
  fs.writeFileSync(path.join(root, 'Uninstall Gamma.exe'), 'uninstaller 1.0.0');
  fs.writeFileSync(path.join(root, 'current'), 'app-a');
  return { root, running: 'app-a', launcher: path.join(root, 'Gamma.exe') };
}

const unpacking = (version, opts) => async (_installer, dir) => writeVersion(dir, version, opts);
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const rootNames = (root) => fs.readdirSync(root).filter((n) => n !== 'stage.lock').sort();

test('layout: a version folder beside the launcher; anything else is not one', () => {
  const at = install();
  assert.deepEqual(stage.layout(path.join(at.root, 'app-a', 'Gamma.exe')), at);
  assert.equal(stage.layout(path.join(at.root, 'APP-B', 'Gamma.exe')).running, 'app-b');
  assert.equal(stage.layout(path.join(at.root, 'Gamma.exe')), null, 'a flat install');
  assert.equal(stage.layout(path.join(at.root, 'app-a', 'resources', 'x.exe')), null);
  fs.rmSync(at.launcher);
  assert.equal(stage.layout(path.join(at.root, 'app-a', 'Gamma.exe')), null, 'no launcher');
});

test('readPointer reads `current` as the launcher does', () => {
  const at = install();
  for (const [text, want] of [['app-b\r\n', 'app-b'], ['app-a  \n', 'app-a'], [' app-a', null], ['app-c', null], ['', null], ['..\\x', null]]) {
    fs.writeFileSync(path.join(at.root, 'current'), text);
    assert.equal(stage.readPointer(at.root), want, JSON.stringify(text));
  }
  fs.rmSync(path.join(at.root, 'current'));
  assert.equal(stage.readPointer(at.root), null);
});

test('an update is unpacked into the other folder, checked, and then named in `current`', async () => {
  const at = install();
  let pointerWhileUnpacking;
  const named = await stage.stage(at, {
    installer: 'x.exe', version: '2.0.0',
    unpack: async (installer, dir, { tmp }) => {
      assert.equal(installer, 'x.exe');
      assert.equal(dir, path.join(at.root, 'app-b'));
      assert.equal(tmp, path.join(at.root, 'stage-tmp'), 'the installer\'s temporary folder is ours');
      fs.writeFileSync(path.join(tmp, 'nsA1.tmp'), 'x');
      pointerWhileUnpacking = stage.readPointer(at.root);
      writeVersion(dir, '2.0.0', { launcher: 'launcher v2' });
    },
  });
  assert.equal(named, '2.0.0');
  assert.equal(pointerWhileUnpacking, 'app-a', 'nothing switches before the folder is whole');
  assert.equal(read(at.root, 'current'), 'app-b');
  assert.equal(read(at.root, 'Gamma.exe'), 'launcher v2', 'the launcher is the new version\'s');
  assert.equal(read(at.root, 'Uninstall Gamma.exe'), 'uninstaller 2.0.0');
  assert.equal(read(at.root, 'app-a', 'Gamma.exe'), 'app 1.0.0', 'the running version is untouched');
  assert.deepEqual(rootNames(at.root), ['Gamma.exe', 'Uninstall Gamma.exe', 'app-a', 'app-b', 'current']);
  assert.equal(await stage.staged(at), '2.0.0');
});

test('a folder that is not whole is never named: `current` stays, the next try wipes it', async () => {
  const at = install();
  const tries = [
    [unpacking('2.0.0', { skip: 'resources/app.asar' }), /missing resources\/app\.asar/],
    [unpacking('2.0.0', { skip: 'resources/elevate.exe' }), /missing resources\/elevate\.exe/],
    [unpacking('2.0.0', { skip: 'Uninstall Gamma.exe' }), /missing Uninstall Gamma\.exe/],
    [unpacking('1.9.0'), /holds 1\.9\.0, not 2\.0\.0/],
    [async (_i, dir) => { writeVersion(dir, '2.0.0'); fs.appendFileSync(path.join(dir, 'Gamma.exe'), 'x'); }, /Gamma\.exe is \d+ bytes/],
    [async (_i, dir) => { writeVersion(dir, '2.0.0'); fs.rmSync(installFiles.listPath(dir)); }, /no file list/],
    [async (_i, dir) => { writeVersion(dir, '2.0.0', { skip: 'Gamma.exe' }); throw new Error('exit 2'); }, /exit 2/],
  ];
  for (const [unpack, error] of tries) {
    await assert.rejects(stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack }), error);
    assert.equal(read(at.root, 'current'), 'app-a');
    assert.equal(read(at.root, 'Gamma.exe'), LAUNCHER);
    assert.equal(await stage.staged(at), null);
  }
  fs.writeFileSync(path.join(at.root, 'app-b', 'left over'), 'x');
  await stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack: unpacking('2.0.0') });
  assert.equal(read(at.root, 'current'), 'app-b');
  assert.equal(fs.existsSync(path.join(at.root, 'app-b', 'left over')), false, 'unpacked into a wiped folder');
});

test('a version already named for the next start is left as it is, even for a newer download', async () => {
  const at = install();
  await stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack: unpacking('2.0.0') });
  let unpacked = false;
  const named = await stage.stage(at, { installer: 'y.exe', version: '2.1.0', unpack: async () => { unpacked = true; } });
  assert.equal(named, '2.0.0', 'it starts next; its own updater takes 2.1.0');
  assert.equal(unpacked, false);
  assert.equal(read(at.root, 'current'), 'app-b');
  // One that is no longer whole (an antivirus took a file) is repaired:
  // `current` names the running version while the folder is replaced.
  fs.rmSync(path.join(at.root, 'app-b', 'resources', 'app.asar'));
  let pointer;
  await stage.stage(at, { installer: 'y.exe', version: '2.1.0', unpack: async (_i, dir) => { pointer = stage.readPointer(at.root); writeVersion(dir, '2.1.0'); } });
  assert.equal(pointer, 'app-a');
  assert.equal(read(at.root, 'current'), 'app-b');
  assert.equal(await stage.staged(at), '2.1.0');
});

test('a `current` that names no folder names the running version first', async () => {
  const at = { ...install(), running: 'app-b' };
  fs.renameSync(path.join(at.root, 'app-a'), path.join(at.root, 'app-b'));
  fs.writeFileSync(path.join(at.root, 'current'), 'garbage'); // the launcher would start app-a
  let pointer;
  await stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack: async (_i, dir) => { pointer = stage.readPointer(at.root); writeVersion(dir, '2.0.0'); } });
  assert.equal(pointer, 'app-b', 'not the folder being unpacked');
  assert.equal(read(at.root, 'current'), 'app-a');
});

test('one staging at a time; the start\'s cleanup waits for it', windows, async () => {
  const at = install();
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const first = stage.stage(at, {
    installer: 'x.exe', version: '2.0.0',
    unpack: async (_i, dir, { tmp }) => {
      writeVersion(dir, '2.0.0');
      fs.writeFileSync(path.join(tmp, 'nsA1.tmp'), 'x');
      await held;
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  await assert.rejects(stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack: unpacking('2.0.0') }), /another update is being prepared/);
  // The cleanup of this same process would wipe app-b, the folder being
  // unpacked, and the installer's temporary files: it finds the lock held.
  await stage.cleanup(at, '1.0.0');
  assert.equal(read(at.root, 'app-b', 'Gamma.exe'), 'app 2.0.0');
  assert.equal(fs.existsSync(path.join(at.root, 'stage-tmp', 'nsA1.tmp')), true);
  release();
  assert.equal(await first, '2.0.0');
  assert.equal(read(at.root, 'current'), 'app-b');
});

test('the installer holds the lock with the handle it inherits, after Gamma lets go of its own', windows, async () => {
  const at = install();
  let child;
  // An unpacking cut off by Gamma's own failure, the installer still running.
  await assert.rejects(stage.stage(at, {
    installer: 'x.exe', version: '2.0.0',
    unpack: async (_i, _dir, { fd }) => {
      child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
      await new Promise((resolve) => child.on('spawn', resolve));
      throw new Error('cut off');
    },
  }), /cut off/);
  await assert.rejects(stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack: unpacking('2.0.0') }), /another update is being prepared/);
  await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(await stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack: unpacking('2.0.0') }), '2.0.0');
});

test('after the launcher\'s fallback, a version named for the next start is unpacked anew when asked (`again`)', async () => {
  const at = install();
  await stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack: unpacking('2.0.0') });
  let pointerWhileUnpacking;
  const named = await stage.stage(at, {
    installer: 'y.exe', version: '2.1.0', again: true,
    unpack: async (_i, dir) => { pointerWhileUnpacking = stage.readPointer(at.root); writeVersion(dir, '2.1.0'); },
  });
  assert.equal(named, '2.1.0');
  assert.equal(pointerWhileUnpacking, 'app-a', 'the running version named meanwhile, never the folder being unpacked');
  assert.equal(read(at.root, 'current'), 'app-b');
  assert.equal(read(at.root, 'app-b', 'Gamma.exe'), 'app 2.1.0');
});

test('cleanup: the version `current` names removes the other and catches the root up; an old one still running changes nothing', async () => {
  const at = install();
  await stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack: unpacking('2.0.0', { launcher: 'launcher v2' }) });
  await stage.cleanup(at, '1.0.0'); // app-a, the old version, still running
  assert.equal(fs.existsSync(path.join(at.root, 'app-b', 'Gamma.exe')), true);
  // A shutdown came between the naming and the root's files.
  fs.writeFileSync(at.launcher, LAUNCHER);
  fs.writeFileSync(path.join(at.root, 'current.new'), 'app-');
  fs.mkdirSync(path.join(at.root, 'stage-tmp'));
  await stage.cleanup({ ...at, running: 'app-b' }, '2.0.0');
  assert.deepEqual(rootNames(at.root), ['Gamma.exe', 'Uninstall Gamma.exe', 'app-b', 'current']);
  assert.equal(read(at.launcher), 'launcher v2');
});

test('a folder a program runs from is not wiped: the programs before the busy one may go, nothing else (Windows refuses to delete a running program)', windows, async () => {
  const at = install();
  // A server left running in app-b by a crashed old version: its Gamma.exe
  // is gone, the server's program is not.
  const dir = path.join(at.root, 'app-b');
  writeVersion(dir, '0.9.0');
  fs.rmSync(path.join(dir, 'Gamma.exe'));
  const server = path.join(dir, 'resources', 'gamma-server', 'gamma-server.exe');
  fs.mkdirSync(path.dirname(server), { recursive: true });
  fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'PING.EXE'), server);
  const old = spawn(server, ['-n', '30', '127.0.0.1'], { stdio: 'ignore' });
  try {
    await new Promise((resolve) => old.on('spawn', resolve));
    await assert.rejects(stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack: unpacking('2.0.0') }), /app-b is in use/);
    assert.equal(read(at.root, 'current'), 'app-a');
    assert.equal(read(dir, 'resources', 'app.asar'), 'asar 0.9.0'.repeat(50), 'no file but programs removed');
    assert.ok(fs.existsSync(installFiles.listPath(dir)));
  } finally {
    old.kill();
  }
  await new Promise((resolve) => old.on('exit', resolve));
  await stage.stage(at, { installer: 'x.exe', version: '2.0.0', unpack: unpacking('2.0.0') });
  assert.equal(read(at.root, 'current'), 'app-b');
});

test('--gamma-commit: the installer\'s version names itself, puts the launcher in, and removes a flat install', async () => {
  // A flat 1.0.0 install, with 2.0.0 unpacked beside it into app-a.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gamma-commit-'));
  fs.writeFileSync(path.join(root, 'Gamma.exe'), 'flat app 1.0.0');
  fs.writeFileSync(path.join(root, 'ffmpeg.dll'), 'dll');
  fs.mkdirSync(path.join(root, 'resources'));
  fs.writeFileSync(path.join(root, 'resources', 'app.asar'), 'asar 1.0.0');
  fs.writeFileSync(path.join(root, 'Uninstall Gamma.exe'), 'uninstaller 1.0.0');
  fs.writeFileSync(path.join(root, 'uninstallerIcon.ico'), 'ico');
  writeVersion(path.join(root, 'app-a'), '2.0.0', { skip: 'resources/app.asar' });
  assert.equal(await stage.commitSelf(path.join(root, 'app-a', 'Gamma.exe')), 1, 'not whole: not named');
  assert.equal(fs.existsSync(path.join(root, 'current')), false);
  assert.equal(read(root, 'Gamma.exe'), 'flat app 1.0.0', 'the flat install still starts');
  writeVersion(path.join(root, 'app-a'), '2.0.0');
  assert.equal(await stage.commitSelf(path.join(root, 'app-a', 'Gamma.exe')), 0);
  assert.equal(read(root, 'current'), 'app-a');
  assert.equal(read(root, 'Gamma.exe'), LAUNCHER);
  assert.equal(read(root, 'Uninstall Gamma.exe'), 'uninstaller 2.0.0');
  assert.deepEqual(rootNames(root), ['Gamma.exe', 'Uninstall Gamma.exe', 'app-a', 'current', 'uninstallerIcon.ico']);
  assert.equal(await stage.commitSelf(path.join(root, 'Gamma.exe')), 2, 'not run from a version folder');
});

test('--gamma-commit over a flat install whose Gamma.exe still runs names nothing: the flat install starts as before', windows, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gamma-commit-'));
  fs.writeFileSync(path.join(root, 'Gamma.exe'), 'flat app 1.0.0');
  fs.mkdirSync(path.join(root, 'resources'));
  fs.writeFileSync(path.join(root, 'resources', 'app.asar'), 'asar 1.0.0');
  writeVersion(path.join(root, 'app-a'), '2.0.0');
  // Held as a running program holds its file: no rename over it.
  const busy = fs.openSync(path.join(root, 'Gamma.exe'), fs.constants.O_RDONLY | 0x10000000);
  try {
    assert.equal(await stage.commitSelf(path.join(root, 'app-a', 'Gamma.exe'), { tries: 2 }), 1);
  } finally {
    fs.closeSync(busy);
  }
  assert.equal(fs.existsSync(path.join(root, 'current')), false, 'not named');
  assert.equal(read(root, 'Gamma.exe'), 'flat app 1.0.0');
  assert.ok(fs.existsSync(path.join(root, 'resources', 'app.asar')));
  assert.equal(await stage.commitSelf(path.join(root, 'app-a', 'Gamma.exe'), { tries: 2 }), 0, 'once it has quit');
  assert.equal(read(root, 'current'), 'app-a');
});

test('Apps & features: the install\'s entry, matched by its folder in any script, gets the version and the name', windows, async () => {
  const { execFileSync } = require('child_process');
  const reg = (...args) => execFileSync('reg.exe', args, { encoding: 'latin1', windowsHide: true });
  const base = `Software\\GammaTest-${process.pid}\\`;
  const root = path.join(os.tmpdir(), 'Jörg 张三', 'Gamma');
  const uninstall = `HKCU\\${base}Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${stage.GUID}`;
  const value = (name) => new RegExp(`${name}\\s+REG_SZ\\s+(.+?)\\s*$`, 'm').exec(reg('query', uninstall, '/v', name))[1];
  try {
    reg('add', `HKCU\\${base}Software\\${stage.GUID}`, '/v', 'InstallLocation', '/t', 'REG_SZ', '/d', root, '/f');
    reg('add', uninstall, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', '1.0.0', '/f');
    reg('add', uninstall, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', 'Gamma 1.0.0', '/f');
    assert.equal(await stage.installHive(root, base), 'HKCU', 'one person\'s install');
    assert.equal(await stage.installHive(path.join(os.tmpdir(), 'Jörg', 'Gamma'), base), null);
    await stage.recordVersion(path.join(os.tmpdir(), 'Jörg', 'Gamma'), '2.0.0', base);
    assert.equal(value('DisplayVersion'), '1.0.0', 'another folder: not this entry');
    await stage.recordVersion(root.toUpperCase(), '2.0.0', base);
    assert.equal(value('DisplayVersion'), '2.0.0');
    assert.equal(value('DisplayName'), 'Gamma 2.0.0');
  } finally {
    try { reg('delete', `HKCU\\Software\\GammaTest-${process.pid}`, '/f'); } catch {}
  }
});

function uuidV5(name, namespace) {
  const h = crypto.createHash('sha1').update(Buffer.concat([Buffer.from(namespace.replace(/-/g, ''), 'hex'), Buffer.from(name)])).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return [x.slice(0, 8), x.slice(8, 12), x.slice(12, 16), x.slice(16, 20), x.slice(20)].join('-');
}

test('GUID is electron-builder\'s key for the appId', () => {
  const appId = require('../electron-builder.cjs').appId;
  // its namespace, ELECTRON_BUILDER_NS_UUID in app-builder-lib's NsisTarget
  assert.equal(stage.GUID, uuidV5(appId, '50e065bc-3134-11e6-9bab-38c9862bdaf3'));
});
