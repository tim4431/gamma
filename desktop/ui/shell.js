// Menu accelerators are also the hints in the shell bar. Native hosts
// bind the same keys and can additionally hide the bar by keyboard.
(() => {
  const accelerators = { launcher: 'CmdOrCtrl+Shift+L', reload: 'CmdOrCtrl+R' };

  function presentation(platform) {
    const names = {
      ipad: { device: 'this iPad', product: 'Gamma for iPad' },
      android: { device: 'this device', product: 'Gamma for Android' },
    };
    const native = names[platform];
    const hint = (key) => {
      if (platform === 'darwin') return key.replace('CmdOrCtrl+Shift+', '⇧⌘').replace('CmdOrCtrl+', '⌘');
      if (platform === 'ipad') return key.replace('CmdOrCtrl+', '⌘').replace('Shift+', '⇧');
      return key.replace('CmdOrCtrl', 'Ctrl');
    };
    const keys = { launcher: hint(accelerators.launcher), reload: hint(accelerators.reload) };
    keys.hideBar = hint('CmdOrCtrl+Shift+B');
    return { device: 'this computer', ...native, keys, touch: !!native };
  }

  if (typeof module === 'object' && module.exports) module.exports = { accelerators, presentation };
  else {
    const platform = window.gammaShell.platform;
    window.gammaChrome = presentation(platform);
    document.body.dataset.platform = platform;
    if (window.gammaChrome.touch) document.body.dataset.touch = '';
  }
})();
