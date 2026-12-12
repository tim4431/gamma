// Builds the Windows launcher (native/launcher/launcher.cpp, installed as
// $INSTDIR\Gamma.exe; docs/architecture.md "In-app updates") into
// native/build/launcher.exe, with Gamma's icon (a multi-size .ico made from
// assets/icons/*.png), its version and an asInvoker manifest; with `test`
// also its harness into native/build/launcher-test/: record.exe, which
// stands in for the app (read by test/launcher.test.js). x64, with MSVC
// when Visual Studio's C++ tools are installed (the release workflow's
// Windows runner), else MinGW-w64 on PATH (MSYS2's ucrt64), as
// scripts/build-open-with.cjs. scripts/before-pack.cjs calls it for each
// Windows build; by hand: `node scripts/build-launcher.cjs [--test]`.
//
// Build time only: scripts/ and native/ are not in the app's files.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { toolchain } = require('./build-open-with.cjs');

const DESKTOP = path.join(__dirname, '..');
const SRC = path.join(DESKTOP, 'native', 'launcher');
const OUT = path.join(DESKTOP, 'native', 'build');
const ICONS = path.join(DESKTOP, 'assets', 'icons');
const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256];

// An .ico holding each size's PNG as it is (Windows reads PNG entries since
// Vista).
function icoFromPngs(files) {
  const images = files.map(({ size, file }) => ({ size, data: fs.readFileSync(file) }));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.data)]);
}

// The resource script: icon 1 (Explorer shows a program's first icon, and
// the file types and the Uninstall entry name `Gamma.exe,0`), the version
// block and the manifest.
function resourceScript({ ico, manifest, version }) {
  const [major = 0, minor = 0, patch = 0] = String(version).split('-')[0].split('.').map((n) => Number(n) || 0);
  const quad = `${major},${minor},${patch},0`;
  const esc = (p) => p.replace(/\\/g, '\\\\');
  return [
    '#include <windows.h>',
    `1 ICON "${esc(ico)}"`,
    `1 RT_MANIFEST "${esc(manifest)}"`,
    'VS_VERSION_INFO VERSIONINFO',
    `FILEVERSION ${quad}`,
    `PRODUCTVERSION ${quad}`,
    'FILEOS VOS_NT_WINDOWS32',
    'FILETYPE VFT_APP',
    'BEGIN',
    '  BLOCK "StringFileInfo"',
    '  BEGIN',
    '    BLOCK "040904B0"',
    '    BEGIN',
    '      VALUE "CompanyName", "Tim"',
    '      VALUE "FileDescription", "Gamma"',
    `      VALUE "FileVersion", "${version}"`,
    '      VALUE "InternalName", "Gamma launcher"',
    '      VALUE "OriginalFilename", "Gamma.exe"',
    '      VALUE "ProductName", "Gamma"',
    `      VALUE "ProductVersion", "${version}"`,
    '    END',
    '  END',
    '  BLOCK "VarFileInfo"',
    '  BEGIN',
    '    VALUE "Translation", 0x409, 1200',
    '  END',
    'END',
    '',
  ].join('\r\n');
}

const quote = (s) => `"${s}"`;

// Objects of its own: build-open-with.cjs compiles record.cpp too, into
// native/build/obj, and the two test files build at the same time.
const OBJ = path.join(OUT, 'obj', 'launcher');

// A GUI program from `src` (and the compiled resource script `rc`, when
// given), linked statically so it needs no runtime DLL.
function compile(tools, { src, out, rc = null, libs }) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const name = path.parse(out).name;
  if (tools.kind === 'msvc') {
    const obj = path.join(OBJ, `${name}.obj`);
    const res = path.join(OBJ, `${name}.res`);
    fs.mkdirSync(path.dirname(obj), { recursive: true });
    const steps = [];
    if (rc) steps.push(['rc', '/nologo', `/fo${quote(res)}`, quote(rc)].join(' '));
    steps.push([
      'cl', '/nologo', '/O2', '/MT', '/EHsc', '/W4', '/std:c++17', '/DUNICODE', '/D_UNICODE',
      `/Fo${quote(obj)}`, quote(src), ...(rc ? [quote(res)] : []),
      '/link', `/OUT:${quote(out)}`, '/SUBSYSTEM:WINDOWS', ...(rc ? ['/MANIFEST:NO'] : []),
      ...libs.map((l) => `${l}.lib`),
    ].join(' '));
    const line = `"call ${quote(tools.vcvars)} >nul && ${steps.join(' && ')}"`;
    execFileSync('cmd.exe', ['/d', '/s', '/c', line], { stdio: 'inherit', windowsVerbatimArguments: true });
  } else {
    const objs = [];
    if (rc) {
      const res = path.join(OBJ, `${name}.res.o`);
      fs.mkdirSync(path.dirname(res), { recursive: true });
      execFileSync('windres', ['-O', 'coff', '-i', rc, '-o', res], { stdio: 'inherit' });
      objs.push(res);
    }
    execFileSync('g++', [
      '-O2', '-std=c++17', '-Wall', '-DUNICODE', '-D_UNICODE', '-static', '-static-libgcc', '-static-libstdc++', '-s',
      '-mwindows', '-o', out, src, ...objs, ...libs.map((l) => `-l${l}`),
    ], { stdio: 'inherit' });
  }
  if (!fs.existsSync(out)) throw new Error(`The build wrote no ${out}`);
}

/**
 * Builds the launcher stamped with `version`; returns { exe, test? }, its
 * path and the harness's directory. Throws without a compiler.
 */
function buildLauncher({ version = require('../package.json').version, test = false } = {}) {
  const tools = toolchain();
  if (!tools) {
    throw new Error('The Windows installer\'s launcher is a program built here, and no C++ compiler was found: '
      + 'install Visual Studio\'s C++ build tools, or MSYS2 with mingw-w64-ucrt-x86_64-gcc on PATH.');
  }
  const gen = path.join(OUT, 'launcher-res');
  fs.mkdirSync(gen, { recursive: true });
  const ico = path.join(gen, 'gamma.ico');
  fs.writeFileSync(ico, icoFromPngs(ICON_SIZES.map((size) => ({ size, file: path.join(ICONS, `${size}x${size}.png`) }))));
  const rc = path.join(gen, 'launcher.rc');
  fs.writeFileSync(rc, resourceScript({ ico, manifest: path.join(SRC, 'launcher.manifest'), version }));
  const exe = path.join(OUT, 'launcher.exe');
  compile(tools, { src: path.join(SRC, 'launcher.cpp'), out: exe, rc, libs: ['user32'] });
  if (!test) return { exe };
  const dir = path.join(OUT, 'launcher-test');
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(exe, path.join(dir, 'Gamma.exe'));
  compile(tools, { src: path.join(SRC, 'test', 'record.cpp'), out: path.join(dir, 'record.exe'), libs: ['shell32'] });
  return { exe, test: dir };
}

module.exports = { buildLauncher, icoFromPngs };

if (require.main === module) {
  const built = buildLauncher({ test: process.argv.includes('--test') });
  console.log(`built ${path.relative(DESKTOP, built.exe)} (${toolchain().kind})`);
  if (built.test) console.log(`harness in ${path.relative(DESKTOP, built.test)}`);
}
