// electron-builder `beforePack` hook (wired in electron-builder.cjs): what
// has to exist before the app's files are copied.
//
// Windows: the launcher (scripts/build-launcher.cjs), which win.extraResources
// copies to resources\launcher.exe (electron-builder signs an executable it
// copies there, when signing is configured) and the installer puts at
// $INSTDIR\Gamma.exe (assets/installer.nsh gammaSlotLayout). Stamped with
// the version being built.

const { buildLauncher } = require('./build-launcher.cjs');

module.exports = async function beforePack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const version = context.packager.appInfo.version;
  const { exe } = buildLauncher({ version });
  console.log(`  • launcher  ${version} → ${exe}`);
};
