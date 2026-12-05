'use strict';
/**
 * Optional notification-area icon when "Keep downloading after closing the window"
 * is on. Explicit Quit always exits; Show restores the window. No auto-start.
 */
const { Menu } = require('electron');

function createDownloadTray({ Tray, nativeImage, getIconPath, onShow, onQuit, getActiveCount }) {
  let tray = null;

  function ensure() {
    if (tray) return tray;
    let img = null;
    try {
      const p = getIconPath && getIconPath();
      if (p) img = nativeImage.createFromPath(p);
    } catch { img = null; }
    if (!img || img.isEmpty()) {
      // 16x16 simple blue square fallback so Tray can still be created in tests / CI
      img = nativeImage.createEmpty();
    }
    try {
      tray = new Tray(img.isEmpty() ? nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAA4AAAAOCAYAAAAfSC3RAAAAHElEQVQoz2NgGAWjYBSMglEwCkbBKBgFo4AdAAB+OAH+0pQ2WgAAAABJRU5ErkJggg==') : img);
    } catch (e) {
      tray = null;
      return null;
    }
    tray.setToolTip('Jiv Browser');
    rebuild();
    tray.on('double-click', () => onShow && onShow());
    return tray;
  }

  function rebuild() {
    if (!tray) return;
    const n = typeof getActiveCount === 'function' ? getActiveCount() : 0;
    tray.setToolTip(n > 0 ? `Jiv Browser — ${n} download${n === 1 ? '' : 's'}` : 'Jiv Browser');
    const menu = Menu.buildFromTemplate([
      { label: n > 0 ? `Downloads in progress (${n})` : 'No active downloads', enabled: false },
      { type: 'separator' },
      { label: 'Show Jiv Browser', click: () => onShow && onShow() },
      { label: 'Quit Jiv Browser', click: () => onQuit && onQuit() },
    ]);
    tray.setContextMenu(menu);
  }

  function destroy() {
    if (tray) { try { tray.destroy(); } catch { /* ignore */ } tray = null; }
  }

  function setEnabled(on) {
    if (on) { ensure(); rebuild(); }
    else destroy();
    return !!tray;
  }

  return { ensure, rebuild, destroy, setEnabled, get: () => tray };
}

module.exports = { createDownloadTray };
