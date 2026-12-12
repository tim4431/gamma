// The Windows launcher (native/launcher/), built and run as the installer
// lays it out: Gamma.exe in an install folder beside `current` and the two
// version folders, app-a\ and app-b\, each holding the record.exe built as
// its Gamma.exe, which writes down where it ran from, its working folder and
// its command line. Windows only, with a C++ compiler
// (scripts/build-launcher.cjs: MSVC or MinGW-w64); skipped elsewhere.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { toolchain } = require('../scripts/build-open-with.cjs');
const { buildLauncher } = require('../scripts/build-launcher.cjs');

const skip = process.platform !== 'win32' ? 'Windows only' : !toolchain() ? 'no C++ compiler' : false;

let harness = null;
function built() {
  if (!harness) harness = buildLauncher({ test: true }).test;
  return harness;
}

// An install folder (with a space and a non-ASCII letter in its name, as a
// chosen one may have) holding the launcher, `current` with `pointer` (none
// when null), and the version folders `slots` names.
function install({ pointer, slots = ['app-a', 'app-b'] }) {
  const dir = built();
  const root = path.join(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gamma-launcher-'))), 'Gamma é');
  fs.mkdirSync(root);
  fs.copyFileSync(path.join(dir, 'Gamma.exe'), path.join(root, 'Gamma.exe'));
  for (const slot of slots) {
    fs.mkdirSync(path.join(root, slot));
    fs.copyFileSync(path.join(dir, 'record.exe'), path.join(root, slot, 'Gamma.exe'));
  }
  if (pointer !== null) fs.writeFileSync(path.join(root, 'current'), pointer);
  return root;
}

async function recorded(root) {
  const file = path.join(root, 'record.txt');
  for (let i = 0; i < 100; i++) {
    if (fs.existsSync(file)) {
      const fields = { arg: [] };
      for (const line of fs.readFileSync(file, 'utf8').split('\n').slice(0, -2)) {
        const at = line.indexOf('=');
        const key = line.slice(0, at);
        if (key === 'arg') fields.arg.push(line.slice(at + 1));
        else fields[key] = line.slice(at + 1);
      }
      return fields;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the app never started');
}

// Runs the launcher with `tail` as its arguments, exactly as written, from
// the working folder `cwd`; its own path quoted, as a shortcut or a file
// type's command gives it, unless `bare`.
function launch(root, tail = '', cwd = os.tmpdir(), { bare = false } = {}) {
  const exe = path.join(root, 'Gamma.exe');
  const r = spawnSync(exe, tail ? [tail] : [], {
    cwd, windowsVerbatimArguments: true, timeout: 10_000, argv0: bare ? exe : `"${exe}"`,
  });
  return r.status;
}

const cleanup = (root) => fs.rmSync(path.dirname(root), { recursive: true, force: true });

test('starts the version `current` names, with the arguments as given and the working folder kept', { skip }, async () => {
  const root = install({ pointer: 'app-b\r\n' });
  // its long name, as install() takes the root's: a runner's TEMP is the 8.3
  // short one (C:\Users\RUNNER~1\...), which the launcher passes on as given
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gamma-launcher-cwd-')));
  try {
    // Quotes, spaces, a closing backslash before a quote, an empty argument,
    // a switch and a non-ASCII name: the app must read them as typed.
    const tail = '"C:\\a folder\\\\" --hidden "" 论文.pdf "x \\"y\\" z"';
    assert.strictEqual(launch(root, tail, cwd), 0);
    const got = await recorded(root);
    assert.strictEqual(got.slot, 'app-b');
    assert.strictEqual(got.cwd.toLowerCase(), cwd.toLowerCase());
    assert.strictEqual(got.line, `"${path.join(root, 'app-b', 'Gamma.exe')}" ${tail}`);
    assert.deepStrictEqual(got.arg, ['C:\\a folder\\', '--hidden', '', '论文.pdf', 'x "y" z']);
  } finally {
    cleanup(root);
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('with no arguments the app gets none', { skip }, async () => {
  const root = install({ pointer: 'app-a' });
  try {
    assert.strictEqual(launch(root), 0);
    const got = await recorded(root);
    assert.strictEqual(got.slot, 'app-a');
    assert.strictEqual(got.line, `"${path.join(root, 'app-a', 'Gamma.exe')}"`);
    assert.deepStrictEqual(got.arg, []);
  } finally {
    cleanup(root);
  }
});

test('a caller that gives the launcher\'s own path unquoted, spaces and all, passes only the arguments', { skip }, async () => {
  const root = install({ pointer: 'app-a' });
  try {
    assert.strictEqual(launch(root, 'a.pdf --hidden', os.tmpdir(), { bare: true }), 0);
    assert.deepStrictEqual((await recorded(root)).arg, ['a.pdf', '--hidden']);
  } finally {
    cleanup(root);
  }
});

test('falls back to app-a when `current` is missing or names neither folder', { skip }, async () => {
  for (const pointer of [null, '', '..\\..\\Windows', 'app-c', 'app-b-x']) {
    const root = install({ pointer });
    try {
      assert.strictEqual(launch(root, 'x.pdf'), 0);
      const got = await recorded(root);
      assert.strictEqual(got.slot, 'app-a', `pointer ${JSON.stringify(pointer)}`);
      assert.deepStrictEqual(got.arg, ['x.pdf']);
    } finally {
      cleanup(root);
    }
  }
});

test('starts the other folder when the one `current` names has no Gamma.exe', { skip }, async () => {
  for (const [pointer, present] of [['app-a', 'app-b'], ['app-b', 'app-a']]) {
    const root = install({ pointer, slots: [present] });
    try {
      assert.strictEqual(launch(root), 0);
      assert.strictEqual((await recorded(root)).slot, present);
    } finally {
      cleanup(root);
    }
  }
});
