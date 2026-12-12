// The NSIS installer's hooks (assets/installer.nsh): they put in the
// generated File Explorer macros (assets/openwith.nsh), the app fits
// beneath the longest install folder the directory page accepts
// (scripts/install-depth.cjs) and its version folder, the install becomes
// the two-folder one (lib/stage.js) and the installer unpacks a version for
// an update without installing it, an update undoes
// nothing, and the uninstaller deletes Gamma's data only when the person
// ticks its box, and then only Gamma's own folders (docs/architecture.md
// "Shell state").
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DESKTOP = path.resolve(__dirname, '..');
const config = require('../electron-builder.cjs');
const openwith = require('../scripts/openwith.cjs');
const TEXT = fs.readFileSync(path.join(DESKTOP, config.directories.buildResources, config.nsis.include), 'utf8').replace(/\r\n/g, '\n');

function macroText(name) {
  const m = new RegExp(`^!macro ${name}\\n([\\s\\S]*?)^!macroend`, 'm').exec(TEXT);
  assert.ok(m, `no ${name}`);
  return m[1];
}
const code = (s) => s.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith(';'));

test('the hooks put in the generated macros, from the file beside this one', () => {
  assert.strictEqual(path.basename(openwith.FILES.nsis), 'openwith.nsh');
  assert.strictEqual(path.dirname(path.join(DESKTOP, openwith.FILES.nsis)), path.join(DESKTOP, config.directories.buildResources));
  assert.ok(code(TEXT).includes('!include "${__FILEDIR__}\\openwith.nsh"'));
  assert.deepStrictEqual(code(macroText('customPageAfterChangeDir')), ['!insertmacro gammaInstallFolderLimit', '!insertmacro gammaOpenWithPage']);
  assert.deepStrictEqual(code(macroText('customInstall')), ['!insertmacro gammaSlotLayout', '!insertmacro gammaOpenWithInstall']);
  assert.deepStrictEqual(code(macroText('preInit')), ['!ifndef BUILD_UNINSTALLER', '!insertmacro gammaExtractOnly', '!endif']);
  assert.deepStrictEqual(code(macroText('customInit')), ['!insertmacro gammaStage']);
  const generated = openwith.nsis();
  for (const m of ['gammaOpenWithPage', 'gammaOpenWithInstall', 'gammaOpenWithUnInstall']) assert.match(generated, new RegExp(`^!macro ${m}$`, 'm'));
  // Each hook once: electron-builder inserts one macro of each name.
  for (const hook of ['preInit', 'customInit', 'customPageAfterChangeDir', 'customInstall', 'customUnInstall', 'customUnWelcomePage']) {
    assert.strictEqual(TEXT.match(new RegExp(`^!macro ${hook}$`, 'gm')).length, 1, hook);
    assert.doesNotMatch(generated, new RegExp(`^!macro ${hook}\\b`, 'm'));
  }
});

test('the app fits beneath the longest install folder the directory page accepts, or the build fails', () => {
  const { PATH_MAX, SLOT, instdirMax, checkInstallDepth } = require('../scripts/install-depth.cjs');
  const max = instdirMax();
  assert.strictEqual(SLOT, '\\app-a'.length);
  const room = PATH_MAX - max - SLOT - 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamma-depth-'));
  try {
    const deep = (n) => {
      const rel = path.join('resources', 'x'.repeat(n - 'resources'.length - 1));
      fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), '');
      return rel;
    };
    const fits = deep(room);
    assert.deepStrictEqual(checkInstallDepth(dir, max), { deepest: fits, room });
    const over = deep(room + 1);
    assert.throws(() => checkInstallDepth(dir, max), (e) => e.message.startsWith(`${over} is ${room + 1} characters deep`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // The check counts what electron-builder adds to a folder not naming the app, and lets an update and a silent install be.
  const check = code(macroText('gammaInstallFolderLimit'));
  assert.ok(check.includes('${StrContains} $1 "${APP_FILENAME}" $INSTDIR'));
  assert.ok(check.includes('${If} $0 > ${GAMMA_INSTDIR_MAX}'));
  assert.deepStrictEqual(check.slice(1, 5), ['Function .onVerifyInstDir', '${If} ${Silent}', '${OrIf} ${isUpdated}', 'Return']);
});

test('a version goes into the folder Gamma did not run from, and names itself with --gamma-commit', () => {
  const into = code(macroText('gammaStageInto'));
  assert.ok(into.includes('FileOpen $R3 "$INSTDIR\\current" r'));
  assert.ok(into.includes('StrCpy $R1 "$INSTDIR\\app-b"'));
  // The folder Gamma said it ran from, if it holds a Gamma.exe, is kept
  // (the launcher's fallback).
  const said = into.indexOf('FileOpen $R3 "$EXEDIR\\${GAMMA_RAN_FROM}" r');
  assert.ok(said > 0 && into.indexOf('${If} ${FileExists} "$INSTDIR\\$R2\\${APP_EXECUTABLE_FILENAME}"') > said);
  // A program running in the folder keeps it, and `current` as it was: the
  // deletes that would fail come before `current` is named again and
  // before anything is removed.
  const probe = into.indexOf('Delete "$R1\\${APP_EXECUTABLE_FILENAME}"');
  const server = into.indexOf('Delete "$R1\\resources\\gamma-server\\gamma-server.exe"');
  const renamed = into.indexOf('System::Call \'kernel32::MoveFileExW(w "$INSTDIR\\current.new", w "$INSTDIR\\current", i 9) i .R3\'');
  const wipe = into.indexOf('RMDir /r "$R1"');
  assert.ok(probe > said && server > probe && renamed > server && wipe > renamed);
  const unpack = into.indexOf('!insertmacro gammaUnpack');
  const commit = into.indexOf(`ExecWait '"$R1\\\${APP_EXECUTABLE_FILENAME}" --gamma-commit' $R5`);
  assert.ok(unpack > wipe && commit > unpack, 'named only by the version itself, once unpacked');
  // A full install: the flat install stays when that fails, and a folder
  // too deep for the extra level stays flat.
  const layout = code(macroText('gammaSlotLayout'));
  assert.deepStrictEqual(layout.slice(0, 2), ['StrLen $R2 $INSTDIR', '${If} $R2 <= ${GAMMA_INSTDIR_MAX}']);
  assert.ok(layout.includes('!insertmacro gammaStageInto'));
  // electron-builder adds the launcher in the Windows build.
  assert.deepStrictEqual(config.win.extraResources, [{ from: 'native/build/launcher.exe', to: 'launcher.exe' }]);
  assert.strictEqual(config.beforePack, 'scripts/before-pack.cjs');
  assert.strictEqual(config.afterSign, 'scripts/after-sign.cjs');
});

test('an update by the installer never reaches the install section, whose first step empties the folder', () => {
  const stage = code(macroText('gammaStage'));
  assert.deepStrictEqual(stage.slice(0, 4), ['StrLen $R2 $INSTDIR', '${If} ${isUpdated}', '${AndIf} ${Silent}', '${AndIf} $R2 <= ${GAMMA_INSTDIR_MAX}']);
  // An install for all users without an administrator goes on to the install
  // section, which asks for one and runs the installer again, elevated.
  assert.deepStrictEqual(stage.slice(4, 7), ['${If} $installMode != "all"', '${OrIf} ${UAC_IsAdmin}', '!insertmacro gammaStageInto']);
  // Every way through the staging quits: 1 when nothing was named, with why
  // beside the installer for the Gamma it starts, 0 after; --force-run
  // starts Gamma again on both, as the person signed in.
  const restart = '${StdUtils.ExecShellAsUser} $0 "$INSTDIR\\${APP_EXECUTABLE_FILENAME}" "open" ""';
  const body = stage.slice(stage.indexOf('!insertmacro gammaStageInto'));
  assert.deepStrictEqual(body.slice(1, 15), [
    '${If} $R5 != 0', 'ClearErrors', 'FileOpen $R3 "$EXEDIR\\${GAMMA_UPDATE_FAILED}" w', '${IfNot} ${Errors}', 'FileWrite $R3 "${VERSION} $R5"', 'FileClose $R3', '${EndIf}',
    '${If} ${isForceRun}', restart, '${EndIf}', 'SetErrorLevel 1', 'Quit', '${EndIf}', 'Delete "$EXEDIR\\${GAMMA_UPDATE_FAILED}"',
  ]);
  assert.deepStrictEqual(body.slice(-7), ['${If} ${isForceRun}', restart, '${EndIf}', 'SetErrorLevel 0', 'Quit', '${EndIf}', '${EndIf}']);
  assert.ok(body.includes('!insertmacro gammaOpenWithInstall'), 'File Explorer\'s entries as a full install leaves them');
  assert.ok(!code(TEXT).some((l) => /^Exec\b/.test(l)), 'nothing started with the installer\'s token, which may be an administrator\'s');
  // The notes beside the installer are the ones lib/updater.js writes and reads.
  const updaterText = fs.readFileSync(path.join(DESKTOP, 'lib', 'updater.js'), 'utf8');
  for (const [define, constant] of [['GAMMA_RAN_FROM', 'RAN_FROM'], ['GAMMA_UPDATE_FAILED', 'UPDATE_FAILED']]) {
    const nsis = new RegExp(`^!define ${define} "([^"]+)"`, 'm').exec(TEXT)[1];
    assert.strictEqual(new RegExp(`^const ${constant} = '([^']+)';`, 'm').exec(updaterText)[1], nsis);
  }
  // The install section's own elevation, which the run without an
  // administrator reaches: electron-builder's for a silent update of an
  // install for all users.
  const nsi = path.join(DESKTOP, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'installer.nsi');
  if (fs.existsSync(nsi)) {
    const section = fs.readFileSync(nsi, 'utf8').replace(/\r\n/g, '\n');
    assert.match(section, /\$\{if\} \$hasPerMachineInstallation == "1"[^]*?\$\{andIf\} \$\{Silent\}[^]*?\$\{ifNot\} \$\{UAC_IsAdmin\}[^]*?!insertmacro UAC_RunElevated/);
  }
});

// electron-builder's flag tests (${isUpdated}, ${isForceRun}, …) are
// `${StdUtils.TestParameter} $R9 "<flag>"`: a mode kept in $R9 across one
// read "false" as set, and a fresh install took the update's path, with no
// registry entries and no shortcuts.
test('no hook keeps a value in $R9, where electron-builder\'s flag tests write their answer', () => {
  assert.deepStrictEqual(code(TEXT).filter((l) => /\$R9\b/.test(l)), []);
});

test('--gamma-extract unpacks into the version folder its environment names and quits, before the installer\'s mutex', () => {
  const extract = code(macroText('gammaExtractOnly'));
  assert.ok(extract.includes('${GetOptions} $R0 "--gamma-extract" $R1'));
  assert.ok(extract.includes('ReadEnvStr $R1 GAMMA_EXTRACT_DIR'));
  // Anything but a version folder quits too, never installing.
  assert.ok(extract.includes('${If} $R3 != "\\app-a"') && extract.includes('${AndIf} $R3 != "\\app-b"'));
  assert.deepStrictEqual(extract.slice(-4), ['!insertmacro gammaUnpack', 'SetErrorLevel 0', 'Quit', '${EndIf}']);
  assert.ok(code(macroText('gammaUnpack')).includes('Nsis7z::Extract "$R2"'));
  // Nothing of the install: no $INSTDIR, no registry, no uninstaller run.
  assert.ok(![...extract, ...code(macroText('gammaUnpack'))].some((l) => /\$INSTDIR|Reg|uninstallOldVersion|Exec/.test(l)));
});

test('an update undoes nothing: the uninstall of the entries and of the data are both inside ${ifNot} ${isUpdated}', () => {
  const lines = code(macroText('customUnInstall'));
  assert.strictEqual(lines[0], '${ifNot} ${isUpdated}');
  assert.strictEqual(lines[lines.length - 1], '${endIf}');
  // Nothing but that block, and its own if/endIf pairs inside.
  let depth = 0;
  lines.forEach((l, i) => {
    if (/^\$\{if(Not)?\}/.test(l)) depth++;
    if (l === '${endIf}') depth--;
    if (i < lines.length - 1) assert.ok(depth >= 1, `outside the update guard: ${l}`);
  });
  assert.strictEqual(depth, 0);
  assert.ok(lines.includes('!insertmacro gammaOpenWithUnInstall'));
});

test('the data box is never ticked by itself, and only a tick deletes', () => {
  const page = macroText('customUnWelcomePage');
  assert.match(page, /^\s+!insertmacro MUI_UNPAGE_WELCOME\n/);
  assert.match(page, /UninstPage custom un\.gammaDataShow un\.gammaDataLeave/);
  assert.doesNotMatch(page, /NSD_Check|NSD_SetState/);
  assert.match(page, /\$\{NSD_GetState\} \$gammaDeleteDataBox \$gammaDeleteData/);
  // Every deletion of a folder sits under the tick.
  const lines = code(macroText('customUnInstall'));
  const tick = lines.indexOf('${if} $gammaDeleteData = 1');
  assert.ok(tick > 0);
  const rmdirs = lines.map((l, i) => [l, i]).filter(([l]) => l.startsWith('RMDir'));
  assert.ok(rmdirs.length > 0);
  for (const [, i] of rmdirs) assert.ok(i > tick, 'a folder deleted outside the tick');
  // Elsewhere only the install's own files go: a version folder ($R1, under
  // $INSTDIR), the installer's copy of its payload ($R2), and its notes
  // with the Gamma that handed it the update, beside it.
  let rest = TEXT.replace(macroText('customUnInstall'), '');
  for (const name of ['gammaSlotLayout', 'gammaStageInto', 'gammaUnpack', 'gammaStage']) {
    const m = macroText(name);
    for (const l of code(m).filter((x) => /^(RMDir|Delete) /.test(x))) {
      assert.match(l, /^(RMDir|Delete)( \/r)? "(\$INSTDIR\\|\$R1|\$R2"|\$EXEDIR\\\$\{GAMMA_(RAN_FROM|UPDATE_FAILED)\}"$)/, l);
    }
    rest = rest.replace(m, '');
  }
  assert.doesNotMatch(rest, /RMDir|Delete /, 'no deletion anywhere else');
});

test('the data deleted is Gamma\'s own: Electron\'s userData and the updater\'s cache, of the person uninstalling', () => {
  const lines = code(macroText('customUnInstall'));
  const tick = lines.indexOf('${if} $gammaDeleteData = 1');
  const block = lines.slice(tick + 1, lines.indexOf('${endIf}', tick));
  assert.strictEqual(block[0], 'SetShellVarContext current', 'per user, whatever the install mode');
  assert.deepStrictEqual(block.filter((l) => l.startsWith('RMDir')), [
    'RMDir /r "$APPDATA\\${APP_PACKAGE_NAME}"',
    'RMDir /r "$LOCALAPPDATA\\${APP_PACKAGE_NAME}-updater"',
  ]);
  // The context goes back for an install for all users, as electron-builder's own deletion does.
  assert.ok(lines.slice(tick).join('\n').includes('${if} $installMode == "all"\nSetShellVarContext all'));
  // APP_PACKAGE_NAME is package.json's name, which Electron names userData
  // after and electron-updater its cache (`<name>-updater`); a productName
  // there would move userData away from what this deletes.
  assert.ok(!('productName' in require('../package.json')));
  assert.ok(TEXT.includes('(%APPDATA%\\${APP_PACKAGE_NAME})'), 'the page names the folder it deletes');
});
