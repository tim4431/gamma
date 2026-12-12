// lib/updater.js on Windows under plain Node, Electron and electron-updater
// replaced by stand-ins, in an install without version folders (this
// process's own path is not one): a downloaded update never installs on a
// quit, since the silent NSIS run of the releases before removed the old app
// before it copied the new one in and a shutdown right after a quit left the
// install folder empty; Update now still restarts into it. The staged path
// is updaterStage.test.js's. `npm test` in desktop/.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const stubModules = require('./stubModules');

Object.defineProperty(process, 'platform', { value: 'win32' });
delete process.env.GAMMA_SHELL_TEST;
delete process.env.GAMMA_SHELL_NO_UPDATE;

// electron-updater's quit hook installs when autoInstallOnAppQuit is set as
// Gamma quits (BaseUpdater.addQuitHandler); `quit()` plays that part.
const autoUpdater = Object.assign(new EventEmitter(), {
  installs: [],
  async checkForUpdates() {},
  quitAndInstall(silent, runAfter) { this.installs.push({ silent, runAfter }); },
  quit() { if (this.autoInstallOnAppQuit) this.installs.push({ silent: true, runAfter: false }); },
});
stubModules({
  electron: { app: { getVersion: () => '1.0.0', isPackaged: true } },
  'electron-updater': { autoUpdater },
});

const updater = require('../lib/updater');
updater.init({ onChange: () => {}, openExternal: () => {} });
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('a downloaded update waits for Update now: quitting Gamma installs nothing', async () => {
  autoUpdater.emit('update-available', { version: '2.0.0' });
  autoUpdater.emit('update-downloaded', { version: '2.0.0' });
  assert.equal(updater.state().status, 'downloaded');
  assert.equal(updater.state().line, 'Gamma 2.0.0 is ready. Update now restarts Gamma into it.');
  autoUpdater.quit();
  assert.deepEqual(autoUpdater.installs, [], 'no installer starts as Gamma quits');
  assert.equal(updater.install(), 'restart');
  await tick();
  assert.deepEqual(autoUpdater.installs, [{ silent: true, runAfter: true }], 'Update now installs and relaunches');
});
