// In-app updates, VS Code style: check quietly a little after launch and
// every few hours, download in the background, and from the moment a newer
// version is found offer *Update now*: the shell bar's update icon (and a
// status line + button in the launcher's Settings). Pressed once the
// download is done it restarts into the update; pressed while it
// downloads, it restarts as soon as the download is done. The feed is the GitHub Release itself: electron-builder writes
// `latest.yml` / `latest-mac.yml` (+ installer blockmaps) next to the
// installers and the release workflow uploads them; electron-updater reads
// the newest non-prerelease `v<version>` tag from `publish` in
// electron-builder.cjs (baked into resources/app-update.yml).
//
// macOS: Squirrel.Mac refuses to install into an unsigned app ("Could not
// get code signature for running application"), so while the mac builds are
// unsigned the shell only NOTIFIES and hands the user the release page.
// Flip IN_APP_INSTALL to `true` for darwin once the release workflow signs
// and notarizes (docs/release.md); Windows NSIS updates work unsigned
// (electron-updater only verifies a publisher when one is configured).
// Windows (lib/stage.js): the install folder holds the launcher Gamma.exe
// and two version folders. In an install for one person the downloaded
// update is unpacked beside the running version and named in `current`
// once it is whole and on the disk, so whatever starts Gamma next (a quit
// and a start, a shutdown and the login item, Update now) starts it, and
// nothing runs at quit. Elsewhere (an install for all users, which needs
// an administrator for its registry wherever its folder is, and one where
// this person cannot write the folder; a flat install from before the two
// folders) Update now
// runs the silent installer, which puts the version in beside the old one
// the same way (assets/installer.nsh gammaStage), and restarts Gamma; in a
// folder too long for the two (chosen before the installer held the
// limit) it installs as the releases before did, the person waiting.
// Nothing installs on a quit on any platform: the NSIS installer of the
// releases before removed the old app before copying the new one in, and
// a shutdown right after a quit left the folder empty.
// Linux (.deb): resources/package-type says `deb`, so electron-updater uses
// its DebUpdater — the new .deb downloads in the background and *Update
// now* installs it with `dpkg -i` through pkexec (a password prompt),
// then relaunches. Reads `latest-linux.yml` (`latest-linux-arm64.yml` on
// arm64).
//
// Nothing here runs in dev (`app.isPackaged` false: electron-updater needs
// the packaged app-update.yml), under the test harness, or in a Microsoft
// Store install (`process.windowsStore`: the Store delivers updates and
// there is no installer for electron-updater to run). Nor in the Mac App
// Store build (`process.mas`), which may not update any other way than
// through the App Store (App Review 2.4.5) and is never told about a
// GitHub release.

const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const stage = require('./stage');

const REPO_URL = 'https://github.com/tim4431/Gamma';
const CHECK_DELAY_MS = 15_000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const IN_APP_INSTALL = process.platform !== 'darwin';
// The old version goes a minute after the new one starts (lib/stage.js cleanup).
const CLEANUP_DELAY_MS = 60_000;
// Beside the downloaded installer (assets/installer.nsh): the version folder
// this Gamma runs from, written as it hands the update over, and the
// installer's "<version> <code>" when it could not put its version in.
const RAN_FROM = 'gamma-ran-from';
const UPDATE_FAILED = 'gamma-update-failed';

let state = {
  // idle | unsupported | checking | up-to-date | available | downloading | downloaded | error
  status: 'idle',
  current: app.getVersion(),
  version: null, // the newer version once known
  percent: 0,
  error: null,
  installing: false, // Update now pressed while downloading: restart once it is done
  preparing: false, // Windows: the downloaded update being unpacked beside this version
  staged: false, // Windows: unpacked and named for the next start
  inApp: IN_APP_INSTALL, // false = "available" means: open the download page
  releaseUrl: REPO_URL + '/releases/latest',
  line: '', // what an update found offers, in words (lineOf)
};
let onChange = () => {};
let openExternal = () => {};
let updater = null;
// Windows: the two-folder install this runs from (lib/stage.js), null for
// a flat one; `stager` is that module (a stand-in under the tests); the
// update electron-updater downloaded, { version, file }.
let layout = null;
let stager = stage;
let downloaded = null;

// The one sentence every surface says of an update found (the bar's icon's
// title, the launcher's Updates row, Help → Check for Updates…'s box), ""
// while none is.
function lineOf(s) {
  const found = `Gamma ${s.version}`;
  if (s.status === 'available') return `${found} is available. This build cannot update itself; the download page opens in your browser.`;
  if (s.status === 'downloading' && s.preparing) return s.installing
    ? `${found} is being unpacked; Gamma restarts into it once it is done.`
    : `${found} is being unpacked. Update now restarts Gamma into it once it is done.`;
  if (s.status === 'downloading' && s.installing) return `${found} is downloading (${s.percent || 0}%); Gamma restarts into it once it is done.`;
  if (s.status === 'downloading') return `${found} is downloading (${s.percent || 0}%). Update now restarts Gamma into it once it is done.`;
  if (s.status === 'downloaded' && s.staged) return `${found} is ready and opens the next time Gamma starts. Update now restarts Gamma into it.`;
  if (s.status === 'downloaded' && s.error) return `${found} is not ready: ${s.error}. Update now tries again.`;
  if (s.status === 'downloaded') return `${found} is ready. Update now restarts Gamma into it.`;
  return '';
}

function set(patch) {
  state = { ...state, ...patch };
  state.line = lineOf(state);
  onChange(state);
}

function releaseUrlFor(version) {
  return version ? `${REPO_URL}/releases/tag/v${version}` : REPO_URL + '/releases/latest';
}

function init(opts = {}) {
  onChange = opts.onChange || onChange;
  openExternal = opts.openExternal || openExternal;
  if (process.env.GAMMA_SHELL_TEST || process.env.GAMMA_SHELL_NO_UPDATE) {
    set({ status: 'unsupported', error: 'disabled' });
    return;
  }
  if (!app.isPackaged) {
    set({ status: 'unsupported', error: 'dev build' });
    return;
  }
  if (process.windowsStore) {
    set({ status: 'unsupported', error: 'store' });
    return;
  }
  if (process.mas) {
    set({ status: 'unsupported', error: 'mas' });
    return;
  }
  let mod;
  try {
    mod = require('electron-updater');
  } catch (e) {
    set({ status: 'unsupported', error: String((e && e.message) || e) });
    return;
  }
  updater = mod.autoUpdater;
  stager = opts.stager || stager;
  layout = opts.layout !== undefined ? opts.layout : process.platform === 'win32' ? stage.layout() : null;
  if (layout) {
    const named = stager.readPointer(layout.root);
    layout = { ...layout, fellBack: Boolean(named) && named !== layout.running };
    // A minute on, the version before deleted, then what this version's
    // installer would have done (`afterUpdate`: File Explorer's entries,
    // which does nothing once it has for this version). An install for all
    // users is its installer's alone, even where its users can write.
    const afterUpdate = opts.afterUpdate || (() => {});
    const t = setTimeout(() => {
      inTurn(async () => {
        if ((await stager.installHive(layout.root)) !== 'HKLM') await stager.cleanup(layout, app.getVersion());
      }).catch(() => {}).then(() => afterUpdate()).catch(() => {});
    }, CLEANUP_DELAY_MS);
    if (t.unref) t.unref();
  }
  updater.autoDownload = IN_APP_INSTALL;
  updater.autoInstallOnAppQuit = false;
  updater.allowPrerelease = false;
  updater.on('checking-for-update', () => set({ status: 'checking', error: null }));
  updater.on('update-available', (info) =>
    set({
      status: IN_APP_INSTALL ? 'downloading' : 'available',
      version: info.version,
      percent: 0,
      staged: false,
      installing: false,
      releaseUrl: releaseUrlFor(info.version),
    })
  );
  updater.on('update-not-available', () => set({ status: 'up-to-date', version: null, checkedAt: Date.now() }));
  updater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', (info) => {
    if (layout) {
      downloaded = { version: info.version, file: info.downloadedFile };
      place();
      return;
    }
    set({ status: 'downloaded', version: info.version, percent: 100 });
    if (state.installing) restart();
  });
  updater.on('error', (e) => {
    // A failed check (offline, GitHub down) is not worth a dialog: the
    // launcher's Updates row shows it and the next periodic check retries.
    // A download that failed after Update now drops the press with it.
    const msg = String((e && e.message) || e).split('\n')[0];
    if (state.preparing) return; // place() reports its own
    set({ status: state.status === 'downloaded' ? 'downloaded' : 'error', error: msg, installing: false });
  });
  const t1 = setTimeout(check, CHECK_DELAY_MS);
  const t2 = setInterval(check, CHECK_EVERY_MS);
  if (t1.unref) t1.unref();
  if (t2.unref) t2.unref();
}

// Runs a check; resolves with the state once the check itself finished
// (a download, when one starts, continues in the background).
async function check() {
  if (!updater) return state;
  // One that could not be unpacked tries again (an old version's file
  // that was still in use); Update now does where it needs an administrator.
  if (state.status === 'downloaded' && layout && !state.staged && state.error) {
    await place();
    return state;
  }
  if (state.status === 'checking' || state.status === 'downloading' || state.status === 'downloaded') return state;
  try {
    await updater.checkForUpdates();
  } catch {
    // reported through the 'error' event
  }
  return state;
}

// Windows, an install for one person: the downloaded update unpacked
// beside this version and named in `current` (lib/stage.js), at once; then
// Update now, pressed meanwhile, restarts into it. An install for all
// users waits for Update now, which runs the installer (restart()).
let placing = null;
// The start's cleanup and a staging take turns: both take stage.lock, and
// a download done in a new version's first minute would otherwise find it
// held by the cleanup (or the cleanup find it held), a failure for no
// reason.
let turn = Promise.resolve();
function inTurn(fn) {
  const run = turn.then(fn);
  turn = run.catch(() => {});
  return run;
}
function place() {
  if (!placing) placing = placeNow().finally(() => { placing = null; });
  return placing;
}
async function placeNow() {
  const { version, file } = downloaded;
  let named = null; // the version named for the next start
  let byInstaller = false; // an install for all users: Update now runs the installer
  let error = null;
  set({ status: 'downloading', version, percent: 100, preparing: true, error: null });
  try {
    // Started by the launcher's fallback, the version `current` names would
    // not start: nothing is unpacked again until Update now asks, and then
    // the download replaces it.
    if (layout.fellBack && !state.installing) error = 'the new version would not start (an antivirus may have blocked it)';
    else {
      // Named for the next start already, by this Gamma or by another
      // person's on an install for all users: Update now restarts into it.
      await inTurn(async () => {
        named = layout.fellBack ? null : await stager.staged(layout);
        if (named) return;
        // An install for all users goes through its installer even in a
        // folder its users can write (C:\Gamma inherits their Modify): its
        // File Explorer entries and Apps & features are in HKLM.
        byInstaller = (await stager.installHive(layout.root)) === 'HKLM' || !(await stager.writable(layout.root));
        if (!byInstaller) named = await stager.stage(layout, { installer: file, version, again: layout.fellBack });
      });
      if (byInstaller) error = installerFailure(file, version);
    }
  } catch (e) {
    error = String((e && e.message) || e).split('\n')[0];
  }
  // The installer electron-updater downloads the next update against (its
  // differential base), which a full install refreshes itself: this one's,
  // once its version is named.
  if (named === version && path.basename(path.dirname(file)) === 'pending') {
    fs.promises.copyFile(file, path.join(path.dirname(path.dirname(file)), 'installer.exe')).catch(() => {});
  }
  const ready = Boolean(named) || byInstaller;
  set({ status: 'downloaded', version: named || version, percent: 100, preparing: false, staged: Boolean(named), error, installing: ready && state.installing });
  if (state.installing) restart();
}

// Why the installer's last run of `version` put nothing in, as it left it
// beside itself (assets/installer.nsh gammaStage), or null. It starts Gamma
// again either way; Update now tries again.
function installerFailure(file, version) {
  let said;
  try {
    said = fs.readFileSync(path.join(path.dirname(file), UPDATE_FAILED), 'utf8').trim().split(/\s+/);
  } catch {
    return null;
  }
  if (said[0] !== version) return null;
  if (said[1] === '3') return 'the other version\'s folder is in use (Gamma may be running for another person on this computer)';
  if (said[1] === '5') return 'the new version would not start (an antivirus may have blocked it)';
  return 'its installer could not put it in';
}

// Into the update: through the launcher, which starts what `current` names
// (an install for one person, the update named), or electron-updater's
// installer (an install for all users, a flat one, Linux). The installer
// is told which version folder this Gamma runs from, the one it keeps: the
// launcher may have started the one `current` does not name.
function restart() {
  setImmediate(() => {
    if (!layout || !state.staged) {
      if (layout && downloaded) {
        const pending = path.dirname(downloaded.file);
        try {
          // What an earlier run said is not this run's: a declined prompt
          // never reaches the part of the installer that writes or clears it.
          fs.rmSync(path.join(pending, UPDATE_FAILED), { force: true });
          fs.writeFileSync(path.join(pending, RAN_FROM), layout.running);
        } catch {
          // the installer then goes by `current`
        }
      }
      updater.quitAndInstall(true, true);
      return;
    }
    app.relaunch({ execPath: layout.launcher, args: [] });
    app.quit();
  });
}

// The one user action, Update now: restart into the downloaded update; while
// it still downloads or is unpacked, note the press and restart once it is
// done; on macOS (no in-app install) open the release page. Returns what it
// did.
function install() {
  if (state.status === 'downloaded' && updater && IN_APP_INSTALL) {
    if (layout && !state.staged) {
      set({ installing: true });
      place();
      return 'queued';
    }
    restart();
    return 'restart';
  }
  if (state.status === 'downloading') {
    if (!state.installing) set({ installing: true });
    return 'queued';
  }
  if (state.status === 'available' || state.status === 'downloaded') {
    openExternal(state.releaseUrl);
    return 'browser';
  }
  return 'noop';
}

module.exports = { init, check, install, state: () => state };
