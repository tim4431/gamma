// electron-builder `afterSign` hook (wired in electron-builder.cjs): runs once
// the app's files are final, after electron-builder edits Gamma.exe's
// resources and signs the executables (it runs for unsigned Windows builds
// too: the resource edit is part of the same step).
//
// The NSIS installer: resources\install-files.json, every file of the
// version and its size (lib/installFiles.js), which an in-app update checks
// a freshly unpacked version folder against before starting it
// (lib/stage.js).

const path = require('path');
const { writeList } = require('../lib/installFiles');

module.exports = async function afterSign(context) {
  if (context.electronPlatformName !== 'win32') return;
  if (!context.targets.some((target) => target.name === 'nsis')) return;
  const version = context.packager.appInfo.version;
  const list = writeList(context.appOutDir, version);
  console.log(`  • install files  ${list.files.length} files of ${version} → ${path.join('resources', 'install-files.json')}`);
};
