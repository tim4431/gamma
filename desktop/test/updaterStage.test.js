// lib/updater.js on Windows in a two-folder install (lib/stage.js), under
// plain Node with Electron, electron-updater and the stager replaced by
// stand-ins: a downloaded update is unpacked beside the running version at
// once and opens at the next start, Update now restarts through the
// launcher, nothing installs on a quit, an install for all users has
// Update now run the installer, which stages it itself and says when it
// could not, and the start's cleanup and a staging take turns. `npm test`
// in desktop/.

const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const stubModules = require('./stubModules');

Object.defineProperty(process, 'platform', { value: 'win32' });
delete process.env.GAMMA_SHELL_TEST;
delete process.env.GAMMA_SHELL_NO_UPDATE;

const autoUpdater = Object.assign(new EventEmitter(), {
  installs: 0,
  async checkForUpdates() {},
  quitAndInstall() { this.installs += 1; },
});
const app = {
  getVersion: () => '1.0.0',
  isPackaged: true,
  relaunches: [],
  quits: 0,
  relaunch(o) { this.relaunches.push(o); },
  quit() { this.quits += 1; },
};
stubModules({ electron: { app }, 'electron-updater': { autoUpdater } });

const layout = { root: 'C:\\Gamma', running: 'app-a', launcher: 'C:\\Gamma\\Gamma.exe' };
// electron-updater's folder for the download; the installer's notes go
// beside it.
const PENDING = fs.mkdtempSync(path.join(os.tmpdir(), 'gamma-pending-'));
const fileOf = (version) => path.join(PENDING, `Gamma-${version}.exe`);
// lib/stage.js as the updater sees it: `named` is the version `current`
// names in the other folder, which staged() reports and stage() keeps
// unless asked `again`.
const stager = {
  calls: [],
  canWrite: true,
  hive: 'HKCU', // whose install: one person's
  fail: null,
  named: null,
  waiting: null, // a promise stage() waits on
  readPointer: () => 'app-a',
  async staged() { return this.named; },
  async writable() { return this.canWrite; },
  async installHive() { return this.hive; },
  async stage(at, o) {
    this.calls.push(['stage', o.version, o.installer]);
    if (this.named && !o.again) return this.named;
    if (this.waiting) await this.waiting;
    if (this.fail) throw new Error(this.fail);
    this.named = o.version;
    return o.version;
  },
  cleanups: [],
  async cleanup(at, version) {
    this.cleanups.push([at.running, version]);
  },
};

const updater = require('../lib/updater');
const afterUpdates = [];
// The start's timers: the first check, and a minute on the cleanup.
mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
updater.init({ onChange: () => {}, openExternal: () => {}, layout, stager, afterUpdate: () => afterUpdates.push(true) });
mock.timers.tick(59_999);
const cleanupsBeforeTheMinute = stager.cleanups.length;
mock.timers.tick(1);
mock.timers.reset();
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const download = async (version) => {
  autoUpdater.emit('update-available', { version });
  autoUpdater.emit('update-downloaded', { version, downloadedFile: fileOf(version) });
  await settle();
};

test('a minute after a start, the version before goes, then what its installer would do (File Explorer\'s entries, once a version)', async () => {
  await settle();
  assert.equal(cleanupsBeforeTheMinute, 0, 'nothing removed before the minute');
  assert.deepEqual(stager.cleanups, [['app-a', '1.0.0']]);
  assert.deepEqual(afterUpdates, [true]);
});

test('a downloaded update is unpacked at once and opens at the next start; Update now restarts through the launcher', async () => {
  let done;
  stager.waiting = new Promise((resolve) => { done = resolve; });
  autoUpdater.emit('update-available', { version: '2.0.0' });
  autoUpdater.emit('update-downloaded', { version: '2.0.0', downloadedFile: fileOf('2.0.0') });
  await settle();
  assert.equal(updater.state().status, 'downloading');
  assert.equal(updater.state().line, 'Gamma 2.0.0 is being unpacked. Update now restarts Gamma into it once it is done.');
  assert.equal(updater.install(), 'queued', 'pressed while it is unpacked');
  stager.waiting = null;
  done();
  await settle();
  assert.deepEqual(stager.calls, [['stage', '2.0.0', fileOf('2.0.0')]]);
  assert.equal(updater.state().line, 'Gamma 2.0.0 is ready and opens the next time Gamma starts. Update now restarts Gamma into it.');
  assert.deepEqual(app.relaunches, [{ execPath: 'C:\\Gamma\\Gamma.exe', args: [] }], 'restarted through the launcher');
  assert.equal(app.quits, 1);
  assert.equal(autoUpdater.installs, 0, 'no installer run');
  assert.equal(autoUpdater.autoInstallOnAppQuit, false, 'nothing at quit');
});

test('one that cannot be unpacked says why; the next check and Update now try again', async () => {
  stager.calls = [];
  stager.named = null; // started again, in 2.0.0
  app.relaunches = [];
  stager.fail = 'app-b is in use';
  await download('2.1.0');
  assert.equal(updater.state().status, 'downloaded');
  assert.equal(updater.state().staged, false);
  assert.equal(updater.state().line, 'Gamma 2.1.0 is not ready: app-b is in use. Update now tries again.');
  await updater.check();
  assert.deepEqual(stager.calls.map((c) => c[0] + c[1]), ['stage2.1.0', 'stage2.1.0']);
  assert.equal(updater.install(), 'queued');
  await settle();
  assert.deepEqual(app.relaunches, [], 'still failing: no restart into the old version');
  assert.equal(updater.state().installing, false);
  stager.fail = null;
  assert.equal(updater.install(), 'queued');
  await settle();
  assert.equal(stager.calls.length, 4);
  assert.deepEqual(app.relaunches, [{ execPath: 'C:\\Gamma\\Gamma.exe', args: [] }]);
});

test('an install for all users: Update now runs the installer, which stages it itself', async () => {
  stager.calls = [];
  stager.named = null;
  app.relaunches = [];
  stager.canWrite = false;
  await download('2.2.0');
  assert.deepEqual(stager.calls, [], 'nothing unpacked without an administrator');
  assert.equal(updater.state().line, 'Gamma 2.2.0 is ready. Update now restarts Gamma into it.');
  assert.equal(autoUpdater.installs, 0);
  updater.install();
  await settle();
  assert.equal(autoUpdater.installs, 1, 'the installer, at Update now only');
  assert.deepEqual(app.relaunches, []);
  assert.equal(fs.readFileSync(path.join(PENDING, 'gamma-ran-from'), 'utf8'), 'app-a', 'told the folder to keep');
});

test('an install for all users in a folder its users can write (C:\\Gamma) still updates through its installer: its registry is the machine\'s', async () => {
  stager.calls = [];
  stager.named = null;
  autoUpdater.installs = 0;
  stager.canWrite = true;
  stager.hive = 'HKLM';
  await download('2.2.0');
  assert.deepEqual(stager.calls, [], 'nothing unpacked by the app');
  assert.equal(updater.state().line, 'Gamma 2.2.0 is ready. Update now restarts Gamma into it.');
  updater.install();
  await settle();
  assert.equal(autoUpdater.installs, 1);
  stager.hive = 'HKCU';
});

test('an install for all users whose installer could not put the version in: the Gamma it starts again says why, and Update now tries again', async () => {
  stager.calls = [];
  stager.named = null;
  autoUpdater.installs = 0;
  stager.canWrite = false;
  fs.writeFileSync(path.join(PENDING, 'gamma-update-failed'), '2.2.0 3');
  await download('2.2.0');
  assert.equal(updater.state().line, 'Gamma 2.2.0 is not ready: the other version\'s folder is in use (Gamma may be running for another person on this computer). Update now tries again.');
  updater.install();
  await settle();
  assert.equal(autoUpdater.installs, 1);
  assert.equal(fs.existsSync(path.join(PENDING, 'gamma-update-failed')), false, 'what the last run said goes as the next starts: a declined prompt says nothing');
  fs.writeFileSync(path.join(PENDING, 'gamma-update-failed'), '2.2.0 3');
  await download('2.2.2');
  assert.equal(updater.state().line, 'Gamma 2.2.2 is ready. Update now restarts Gamma into it.', 'what another version\'s installer said is not this one\'s');
  fs.rmSync(path.join(PENDING, 'gamma-update-failed'));
});

test('an install for all users whose update someone else put in: Update now restarts into it, no administrator asked', async () => {
  stager.calls = [];
  app.relaunches = [];
  autoUpdater.installs = 0;
  stager.canWrite = false;
  stager.named = '2.2.1'; // an administrator's Gamma named it; this one runs on
  await download('2.2.1');
  assert.equal(updater.state().staged, true);
  assert.equal(updater.state().line, 'Gamma 2.2.1 is ready and opens the next time Gamma starts. Update now restarts Gamma into it.');
  updater.install();
  await settle();
  assert.equal(autoUpdater.installs, 0, 'no installer');
  assert.deepEqual(app.relaunches, [{ execPath: 'C:\\Gamma\\Gamma.exe', args: [] }], 'through the launcher');
});

// A second updater module: another start of the app, with its own
// `current` and its own stand-ins for the cleanup and the staging.
function start({ pointer, named = '2.2.9', hive = 'HKCU', cleanup = async () => {}, stage }) {
  delete require.cache[require.resolve('../lib/updater')];
  const fresh = require('../lib/updater');
  const after = [];
  const stand = { ...stager, canWrite: true, named, hive, readPointer: () => pointer, cleanup, stage };
  autoUpdater.removeAllListeners();
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  fresh.init({ onChange: () => {}, openExternal: () => {}, layout, stager: stand, afterUpdate: () => after.push(true) });
  mock.timers.tick(60_000);
  mock.timers.reset();
  return { updater: fresh, after };
}

test('a download done during the start\'s cleanup waits for it, and no staging fails for the lock the cleanup holds', async () => {
  const order = [];
  let finish;
  const { updater: next, after } = start({
    pointer: 'app-a',
    named: null,
    cleanup: async () => { order.push('cleanup'); await new Promise((resolve) => { finish = resolve; }); order.push('cleaned'); },
    async stage(at, o) { order.push(`stage ${o.version}`); return o.version; },
  });
  await settle();
  autoUpdater.emit('update-available', { version: '2.4.0' });
  autoUpdater.emit('update-downloaded', { version: '2.4.0', downloadedFile: fileOf('2.4.0') });
  await settle();
  assert.deepEqual(order, ['cleanup']);
  assert.equal(next.state().preparing, true);
  finish();
  await settle();
  assert.deepEqual(order, ['cleanup', 'cleaned', 'stage 2.4.0']);
  assert.equal(next.state().staged, true);
  assert.deepEqual(after, [true], 'File Explorer\'s entries after the cleanup, each start (refresh() keeps it to once a version)');
});

test('an install for all users is its installer\'s alone: no cleanup by the app, even where its users can write', async () => {
  const cleanups = [];
  const { after } = start({ pointer: 'app-a', hive: 'HKLM', cleanup: async () => { cleanups.push(true); } });
  await settle();
  assert.deepEqual(cleanups, []);
  assert.deepEqual(after, [true], 'refresh() itself leaves the machine\'s entries to the installer');
});

test('started by the launcher\'s fallback (the version `current` names would not start): no restaging until Update now, which replaces it', async () => {
  const calls = [];
  const { updater: fallen } = start({ pointer: 'app-b', async stage(at, o) { calls.push([o.version, o.again]); return o.version; } });
  autoUpdater.emit('update-available', { version: '2.3.0' });
  autoUpdater.emit('update-downloaded', { version: '2.3.0', downloadedFile: fileOf('2.3.0') });
  await settle();
  assert.deepEqual(calls, []);
  assert.match(fallen.state().line, /^Gamma 2\.3\.0 is not ready: the new version would not start/);
  app.relaunches = [];
  fallen.install();
  await settle();
  assert.deepEqual(calls, [['2.3.0', true]], 'Update now unpacks the download over the version that would not start');
  assert.equal(fallen.state().staged, true);
  assert.deepEqual(app.relaunches, [{ execPath: 'C:\\Gamma\\Gamma.exe', args: [] }]);
});
