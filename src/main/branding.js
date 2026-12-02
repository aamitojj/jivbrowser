// Jiv Browser branding: app icon paths, startup splash with the animated logo, optional animated taskbar icon.
// Windows .exe / shortcut / installer icons are static resources and cannot be animated; only the running
// window's taskbar button can change, via BrowserWindow.setIcon (prerendered frames, low frame rate, default off).
const { BrowserWindow, nativeImage, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..', '..');
const BUILD = path.join(ROOT, 'build');

function iconPath() {
  return process.platform === 'win32' ? path.join(BUILD, 'icon.ico') : path.join(BUILD, 'icons', 'icon-256.png');
}

function prefersReducedMotion() {
  try { return !!(systemPreferences.getAnimationSettings && systemPreferences.getAnimationSettings().prefersReducedMotion); } catch { return false; }
}

// Frameless splash shown while the main UI loads; closes itself after the UI is ready (minimum visible time).
function createSplash({ version, minMs = 1100, maxMs = 6000 } = {}) {
  const splash = new BrowserWindow({ width: 360, height: 320, frame: false, resizable: false, movable: true, skipTaskbar: true, alwaysOnTop: true, center: true,
    show: false, backgroundColor: '#07080a', icon: iconPath(), title: 'Jiv Browser',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  splash.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  splash.webContents.on('will-navigate', (e) => e.preventDefault());
  splash.loadFile(path.join(ROOT, 'src', 'renderer', 'splash.html'), { hash: `v=${encodeURIComponent(version || '')}` });
  splash.once('ready-to-show', () => { if (!splash.isDestroyed()) splash.show(); });
  const shownAt = Date.now();
  let closing = false;
  const close = () => {
    if (closing) return; closing = true;
    setTimeout(() => { if (!splash.isDestroyed()) splash.destroy(); }, Math.max(0, minMs - (Date.now() - shownAt)));
  };
  const hard = setTimeout(close, maxMs);
  splash.on('closed', () => clearTimeout(hard));
  return { win: splash, close };
}

function loadFrames(size = 32) {
  const dir = path.join(BUILD, 'taskbar');
  const out = [];
  for (let i = 0; i < 32; i++) {
    const f = path.join(dir, `frame-${i}-${size}.png`);
    if (!fs.existsSync(f)) break;
    const img = nativeImage.createFromPath(f);
    const big = path.join(dir, `frame-${i}-${size * 2}.png`);
    if (fs.existsSync(big)) img.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(big) });
    if (!img.isEmpty()) out.push(img);
  }
  return out;
}

// Cycles prerendered frames on the window icon (= taskbar button on Windows) at ~4 fps. Off by default.
function createTaskbarAnimator(getWin, { fps = 4 } = {}) {
  let timer = null; let frames = null; let i = 0; let ticks = 0; let reason = '';
  const staticIcon = () => nativeImage.createFromPath(iconPath());
  function stop() {
    if (timer) clearInterval(timer); timer = null;
    const w = getWin(); if (w && !w.isDestroyed()) w.setIcon(staticIcon());
  }
  function start() {
    if (timer) return true;
    if (prefersReducedMotion()) { reason = 'The system asks for reduced motion, so the taskbar icon stays still.'; return false; }
    frames = frames || loadFrames(32);
    if (frames.length < 2) { reason = 'Taskbar animation frames are missing from this build.'; return false; }
    reason = '';
    timer = setInterval(() => {
      const w = getWin(); if (!w || w.isDestroyed()) return stop();
      i = (i + 1) % frames.length; ticks++;
      w.setIcon(frames[i]);
    }, Math.round(1000 / fps));
    return true;
  }
  function apply(enabled) { if (enabled) return start(); stop(); return false; }
  return { start, stop, apply, status: () => ({ running: !!timer, frame: i, ticks, frames: frames ? frames.length : 0, fps, reason }) };
}

module.exports = { iconPath, createSplash, createTaskbarAnimator, prefersReducedMotion, loadFrames };
