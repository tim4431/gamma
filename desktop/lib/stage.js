// Windows updates that switch in one step (docs/architecture.md "In-app
// updates"). The install folder holds two versions and a launcher:
//
//   Gamma.exe        the launcher (native/launcher): starts the version
//                    `current` names; every shortcut, file type, folder verb
//                    and the login item point at it
//   current          "app-a" or "app-b"
//   app-a\, app-b\   a whole Electron app each: the version `current` names
//                    and the one before or after it
//
// A version is unpacked into the folder `current` does not name, checked
// against its file list (lib/installFiles.js), flushed to the disk, and only
// then named in `current`, by one rename. Whatever starts Gamma next starts
// it. Nothing is emptied in place, so a shutdown at any moment leaves
// `current` naming a whole version; a cut-off unpack is wiped by the next
// try. The version `current` names deletes the other one a minute after it
// starts.
//
// Two ways in:
// - stage(): an install for one person, while Gamma runs (lib/updater.js):
//   the downloaded installer unpacks the version (`--gamma-extract`,
//   assets/installer.nsh) and this process checks and names it. The update
//   applies after close: at the next start, or at once with Update now.
// - commitSelf(): the installer for everything else (an install for all
//   users at Update now, the first update of an install from before the two
//   folders, a full install) unpacks the version itself and runs its
//   Gamma.exe with `--gamma-commit`, so the version being installed checks
//   and names itself.
//
// A folder is wiped only once each program in it is deleted: Windows
// refuses to delete a program that runs, so a version still running there
// (for another person on an install for all users, or a server left behind
// by a crash) stops the wipe before anything else goes.

// Electron's fs reads app.asar as a folder: the archive's own size, its
// deletion and its flush need the file system as it is.
const fs = process.versions.electron ? require('original-fs') : require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile, spawn } = require('child_process');
const installFiles = require('./installFiles');

const SLOTS = ['app-a', 'app-b'];
const POINTER = 'current';
const LAUNCHER = 'Gamma.exe';
const UNINSTALLER = 'Uninstall Gamma.exe';
const LOCK = 'stage.lock';
// The installer's temporary folder while it unpacks (its 7z, ~110 MB), ours
// to empty: a cut-off unpack leaves it behind.
const TMP = 'stage-tmp';
// What the install folder holds besides the versions; anything else is a
// flat install's leftovers once a version folder is named.
const ROOT_FILES = new Set([...SLOTS, POINTER, LAUNCHER, UNINSTALLER, 'uninstallerIcon.ico', LOCK, TMP].map((n) => n.toLowerCase()));
// Files a version needs that its list, written before electron-builder's
// NSIS target adds them, leaves out.
const EXTRAS = [UNINSTALLER, 'resources/elevate.exe'];
// electron-builder's key for the app (UUID v5 of the appId), under which the
// installer writes its Apps & features entry and InstallLocation.
const GUID = '0616e324-4f93-5470-b327-93783e4d02d4';
const EXTRACT_TIMEOUT_MS = 10 * 60 * 1000;
// libuv's UV_FS_O_EXLOCK: the file opened with no sharing, so a second open
// fails (EBUSY) in this process or any other until every handle is closed,
// the extractor's inherited one included. Windows only.
const EXLOCK = process.platform === 'win32' ? 0x10000000 : 0;
const SYSTEM32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const REG = path.join(SYSTEM32, 'reg.exe');
// Apps & features' name for the install, electron-builder's
// uninstallDisplayName ("${productName} ${version}").
const PRODUCT = 'Gamma';

const otherSlot = (slot) => (slot === SLOTS[0] ? SLOTS[1] : SLOTS[0]);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The install this program runs from, when it sits in a version folder
// beside a Gamma.exe: { root, running, launcher }; null for a flat install,
// win-unpacked and the Store.
function layout(execPath = process.execPath) {
  const dir = path.dirname(execPath);
  const running = SLOTS.find((s) => s === path.basename(dir).toLowerCase());
  if (!running) return null;
  const root = path.dirname(dir);
  const launcher = path.join(root, LAUNCHER);
  if (!fs.existsSync(launcher)) return null;
  return { root, running, launcher };
}

// The folder `current` names, read as the launcher reads it; null when it
// names none.
function readPointer(root) {
  try {
    const name = fs.readFileSync(path.join(root, POINTER), 'latin1').replace(/[ \t\r\n]+$/, '');
    return SLOTS.includes(name) ? name : null;
  } catch {
    return null;
  }
}

// Windows refuses a rename onto a file, or a delete, while anything has it
// open, with every share mode too (the launcher reading `current`, Explorer
// reading Gamma.exe's icon, an antivirus scan): a few tries.
async function retry(fn, tries = 20, ms = 250) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await wait(ms);
    }
  }
}

// A file of the install folder's root replaced whole: written beside it,
// flushed, renamed over it.
async function replace(file, data, tries) {
  const tmp = `${file}.new`;
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await retry(() => fsp.rename(tmp, file), tries);
}

const writePointer = (root, slot) => replace(path.join(root, POINTER), slot);

// One staging at a time in an install: `stage.lock` held open with no
// sharing, so Windows lets go of it with the last handle, a crash's too.
// → its fd; throws `busy` while another holds it, EPERM/EACCES where this
// user cannot write the folder.
function lock(root) {
  try {
    return fs.openSync(path.join(root, LOCK), fs.constants.O_RDWR | fs.constants.O_CREAT | EXLOCK);
  } catch (e) {
    if (e.code !== 'EBUSY') throw e;
    const err = new Error('another update is being prepared');
    err.busy = true;
    throw err;
  }
}

// Whether this user can write the install folder (an install for all users
// needs an administrator).
async function writable(root) {
  const probe = path.join(root, `${LOCK}.${process.pid}`);
  try {
    await fsp.writeFile(probe, '');
    await fsp.rm(probe, { force: true });
    return true;
  } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') return false;
    throw e;
  }
}

// Deletes the version folder `dir`: each program in it first, Gamma.exe
// before the others, since a program that runs cannot be deleted; throws
// `inUse` at the first that will not go, before anything else does.
async function wipe(dir) {
  let programs = [];
  try {
    programs = fs.readdirSync(dir, { recursive: true }).filter((p) => /\.exe$/i.test(p));
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  programs.sort((a, b) => (a === LAUNCHER ? -1 : b === LAUNCHER ? 1 : 0));
  for (const p of programs) {
    try {
      await retry(() => fsp.unlink(path.join(dir, p)), 8);
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      const err = new Error(`${path.basename(dir)} is in use (${p})`);
      err.inUse = true;
      throw err;
    }
  }
  await fsp.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}

// The update's installer unpacking its version into `dir`
// (assets/installer.nsh gammaExtractOnly; the folder goes in the
// environment, which no command-line quoting can cut short). It inherits
// the lock, which so lasts as long as it writes.
function extract(installer, dir, { fd, tmp }) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, GAMMA_EXTRACT_DIR: dir, TMP: tmp, TEMP: tmp };
    const child = spawn(installer, ['/S', '--gamma-extract'], { env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', fd] });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('the installer did not finish unpacking'));
    }, EXTRACT_TIMEOUT_MS);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`the installer stopped unpacking (exit ${code})`));
    });
  });
}

// → { list } when `dir` holds a whole version (`version`, when given), else
// { error } in words.
async function check(dir, version) {
  const list = installFiles.readList(dir);
  if (!list) return { error: 'no file list' };
  if (version && list.version !== version) return { error: `holds ${list.version}, not ${version}` };
  const wrong = await installFiles.checkFiles(dir, list);
  if (wrong) return { error: wrong };
  for (const rel of EXTRAS) {
    if (!fs.existsSync(path.join(dir, ...rel.split('/')))) return { error: `missing ${rel}` };
  }
  return { list };
}

// Every file of the list flushed to the disk, a few at a time. `ownBusy`:
// this process runs from `dir` (--gamma-commit), and the files its Chromium
// holds open, which refuse a write handle, were flushed by the installer.
async function flush(dir, list, ownBusy = false) {
  const files = [...list.files.map(([rel]) => rel), ...EXTRAS].map((rel) => path.join(dir, ...rel.split('/')));
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      let fh;
      try {
        fh = await fsp.open(files[next++], 'r+');
      } catch (e) {
        if (ownBusy && e.code === 'EBUSY') continue;
        throw e;
      }
      try {
        await fh.sync();
      } finally {
        await fh.close();
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
}

// The version `current` names but this process does not run from, when it
// is whole: an update named for the next start (by this Gamma, or by
// another person's on an install for all users). → its version, or null.
async function staged({ root, running }) {
  const other = otherSlot(running);
  if (readPointer(root) !== other) return null;
  const { list } = await check(path.join(root, other));
  return list ? list.version : null;
}

// The install folder's own files from version folder `slot`: the launcher
// and the uninstaller where their bytes differ. Best effort: the ones there
// still work, and the next start tries again.
async function refreshRoot(root, slot, tries) {
  for (const [from, to] of [[path.join('resources', 'launcher.exe'), LAUNCHER], [UNINSTALLER, UNINSTALLER]]) {
    try {
      const [a, b] = await Promise.all([fsp.readFile(path.join(root, slot, from)), fsp.readFile(path.join(root, to)).catch(() => null)]);
      if (!b || !a.equals(b)) await replace(path.join(root, to), a, tries);
    } catch (e) {
      console.error(`[update] ${to} kept: ${e.message || e}`);
    }
  }
}

// reg.exe → its output, null when it failed. Read for ASCII alone: it
// writes in the console's code page.
function reg(args) {
  return new Promise((resolve) => {
    execFile(REG, args, { windowsHide: true, encoding: 'latin1', cwd: SYSTEM32 }, (err, stdout) => resolve(err ? null : String(stdout || '')));
  });
}

// Whose install `root` is: 'HKCU' for one person's, 'HKLM' for all users',
// by the hive whose `Software\<GUID>` InstallLocation is this folder, or
// null (no installer's record: an unpacked build). reg.exe matches the
// folder itself (`/f … /d /e`, exit 0 on a match): the folder would not
// survive its output's code page in another script. `base` puts the keys
// under a throwaway one (the tests).
async function installHive(root, base = '') {
  for (const hive of ['HKCU', 'HKLM']) {
    if ((await reg(['query', `${hive}\\${base}Software\\${GUID}`, '/f', path.resolve(root), '/d', '/e'])) !== null) return hive;
  }
  return null;
}

// Apps & features' entry of the install at `root`: the version that
// starts and the name that carries it, so Apps & features and winget read
// what runs.
async function recordVersion(root, version, base = '') {
  const hive = await installHive(root, base);
  if (!hive) return;
  const key = `${hive}\\${base}Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${GUID}`;
  const out = await reg(['query', key]);
  if (out === null) return;
  for (const [name, value] of [['DisplayVersion', version], ['DisplayName', `${PRODUCT} ${version}`]]) {
    const now = new RegExp(`^\\s+${name}\\s+REG_SZ\\s+(.+?)\\s*$`, 'm').exec(out);
    if (!now || now[1] !== value) await reg(['add', key, '/v', name, '/t', 'REG_SZ', '/d', value, '/f']);
  }
}

const launcherInPlace = async (root, slot) =>
  (await fsp.readFile(path.join(root, slot, 'resources', 'launcher.exe'))).equals(await fsp.readFile(path.join(root, LAUNCHER)));

// Names the checked version folder `slot` in `current`, its files on the
// disk first. The launcher and the uninstaller go in before: until the
// naming, the launcher starts what it started before (`current` naming the
// old folder), or app-a where `current` names none (a flat install's first,
// app-a being this one). In a flat install the launcher has to be in place
// for the naming to mean anything (`flat`: throws, nothing named, while the
// flat Gamma.exe still runs). Apps & features follows.
async function commit(root, slot, list, { tries, ownBusy = false, flat = false } = {}) {
  await flush(path.join(root, slot), list, ownBusy);
  await refreshRoot(root, slot, tries);
  if (flat && !(await launcherInPlace(root, slot))) throw new Error('the launcher is not in place: Gamma.exe still runs');
  await writePointer(root, slot);
  await recordVersion(root, list.version);
}

// Unpacks `version` from its downloaded `installer` into the folder
// `current` does not name, and names it. → the version named for the next
// start: `version`, or the one already named there, which is left as it
// is (it starts next, and its own updater takes it from there), unless
// `again`: that one would not start (the launcher's fallback), and goes.
// Throws, with `current` naming a whole version, when anything before the
// naming fails. `unpack` stands in for the installer (the tests).
async function stage(at, { installer, version, again = false, unpack = extract }) {
  const { root, running } = at;
  const target = otherSlot(running);
  const dir = path.join(root, target);
  const fd = lock(root);
  try {
    const named = readPointer(root);
    if (named === target && !again) {
      const { list } = await check(dir);
      if (list) return list.version;
    }
    // A `current` that names no whole folder, or one that would not start:
    // this version, which runs.
    if (named !== running) await writePointer(root, running);
    await wipe(dir);
    const tmp = path.join(root, TMP);
    await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 4 });
    await fsp.mkdir(tmp, { recursive: true });
    await unpack(installer, dir, { fd, tmp });
    await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
    const { list, error } = await check(dir, version);
    if (error) throw new Error(`${target}: ${error}`);
    await commit(root, target, list);
    return version;
  } finally {
    fs.closeSync(fd);
  }
}

// A flat install's files, once the launcher in the root starts the
// version folders: whatever the root holds besides them. Best effort: what
// is in use stays for the next start.
async function removeFlat(root, slot) {
  try {
    const launcher = await fsp.readFile(path.join(root, slot, 'resources', 'launcher.exe'));
    if (!launcher.equals(await fsp.readFile(path.join(root, LAUNCHER)))) return;
  } catch {
    return;
  }
  for (const name of fs.readdirSync(root)) {
    if (ROOT_FILES.has(name.toLowerCase())) continue;
    await fsp.rm(path.join(root, name), { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }
}

// At start, once `current` names this version (`version`): the one before
// goes, with what a cut-off staging or a flat install left, and the root's
// files and Apps & features catch up if a shutdown came between the naming
// and them. Nothing while `current` names the other folder (this is the
// old version, still running), while a staging runs, or where this user
// cannot write; the updater runs none in an install for all users, its
// installer's alone.
async function cleanup({ root, running }, version) {
  if (readPointer(root) !== running) return;
  let fd;
  try {
    fd = lock(root);
  } catch {
    return;
  }
  try {
    await wipe(path.join(root, otherSlot(running)));
    for (const name of [`${POINTER}.new`, `${LAUNCHER}.new`, `${UNINSTALLER}.new`, TMP]) {
      await fsp.rm(path.join(root, name), { recursive: true, force: true }).catch(() => {});
    }
    await refreshRoot(root, running);
    await removeFlat(root, running);
    await recordVersion(root, version);
  } catch (e) {
    console.error(`[update] the version before is kept for now: ${e.message || e}`);
  } finally {
    fs.closeSync(fd);
  }
}

// `Gamma.exe --gamma-commit`, run by the installer (assets/installer.nsh
// gammaStage) once it has unpacked this version into a version folder:
// checks this folder, puts the launcher in the root, where a flat install's
// Gamma.exe may still be quitting (a minute's tries), and names it; then
// removes a flat install's files. → the exit code: 0 once named, 1 with
// `current` as it was. `tries` stands in for the minute (the tests).
async function commitSelf(execPath = process.execPath, { tries = 240 } = {}) {
  const dir = path.dirname(execPath);
  const slot = SLOTS.find((s) => s === path.basename(dir).toLowerCase());
  if (!slot) return 2;
  const root = path.dirname(dir);
  let fd;
  try {
    fd = lock(root);
  } catch (e) {
    console.error(`[update] ${e.message || e}`);
    return 1;
  }
  try {
    const { list, error } = await check(dir);
    if (error) throw new Error(`${slot}: ${error}`);
    const flat = fs.existsSync(path.join(root, 'resources', 'app.asar'));
    await commit(root, slot, list, { tries, ownBusy: true, flat });
  } catch (e) {
    console.error(`[update] ${e.message || e}`);
    return 1;
  } finally {
    fs.closeSync(fd);
  }
  await removeFlat(root, slot);
  return 0;
}

module.exports = { SLOTS, GUID, layout, readPointer, writePointer, writable, installHive, wipe, staged, stage, cleanup, commitSelf, recordVersion };
