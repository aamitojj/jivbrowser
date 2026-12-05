'use strict';
/**
 * One small WebContentsView used for Chrome-style popovers that must float ABOVE web pages
 * (omnibox suggestions, downloads bubble, tab search, bookmark editor). Trusted local file,
 * sandboxed, its own preload with three channels. Everything it reports goes to the UI.
 */
const path = require('path');
const { WebContentsView, ipcMain } = require('electron');

function createPopup({ win, send, onAction }) {
  let view = null; let kind = null; let ready = null; let shownAt = 0; let lastHide = { kind: null, at: 0 };
  function ensure() {
    if (view) return view;
    // focusOnNavigation:false — a WebContentsView grabs keyboard focus when its first navigation commits (electron#42339,
    // #42578; option added in electron#49425, Electron 40+). The popover is created on the first omnibox keystroke, so
    // without this the next keystrokes went to the popover until focus came back.
    view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, '..', 'preload', 'popup-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, focusOnNavigation: false } });
    view.setBackgroundColor('#00000000');
    view.setVisible(false);
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', (e) => e.preventDefault());
    ready = new Promise((r) => view.webContents.once('did-finish-load', r));
    view.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'popup.html'));
    view.webContents.on('blur', () => { if (kind && kind !== 'suggest' && Date.now() - shownAt > 150) hide(true); });
    win().contentView.addChildView(view);
    return view;
  }
  ipcMain.on('popup:action', (e, a) => { if (!view || e.sender !== view.webContents || !a) return; onAction({ kind, ...a }); });
  ipcMain.on('popup:resize', (e, h) => {
    if (!view || e.sender !== view.webContents || !kind) return;
    const b = view.getBounds(); view.setBounds({ ...b, height: Math.max(20, Math.min(600, Math.round(Number(h) || b.height))) });
  });
  async function show({ kind: k, rect, data, focus = true, theme = 'light', tor = false }) {
    const w0 = win(); const uiHadFocus = !focus && !!(w0 && w0.webContents && w0.webContents.isFocused());
    ensure(); await ready;
    kind = k; shownAt = Date.now();
    const w = win(); w.contentView.removeChildView(view); w.contentView.addChildView(view); // on top of tabs + mascot
    const [W, H] = w.getContentSize();
    const r = { x: Math.max(0, Math.min(W - (rect.width || 300), Math.round(rect.x))), y: Math.round(rect.y), width: Math.round(rect.width || 300), height: Math.round(Math.min(rect.height || 300, H - rect.y)) };
    view.setBounds(r);
    view.webContents.send('popup:data', { kind, data, theme, tor: !!tor });
    view.setVisible(true);
    if (focus) view.webContents.focus();
    // Non-focus popovers (omnibox suggestions) must never take keyboard focus from the UI: re-adding a child view /
    // the first load of a fresh WebContents can move focus to it, which drops the address-bar keystrokes typed next.
    else if (uiHadFocus) restoreUiFocus(w);
    return true;
  }
  function restoreUiFocus(w) {
    try { if (w && !w.isDestroyed() && !w.webContents.isFocused()) { w.webContents.focus(); if (process.env.JIV_DEBUG_FOCUS) console.log('[popup] restored UI focus after non-focus popover'); } } catch { /* ignore */ }
  }
  function update(data) { if (view && kind) view.webContents.send('popup:data', { kind, data, update: true }); }
  function hide(notify = false) {
    if (!view || !kind) return;
    const k = kind; kind = null; lastHide = { kind: k, at: Date.now() }; view.setVisible(false);
    if (notify) send('popup:closed', { kind: k });
  }
  return { show, update, hide, lastHidden: () => lastHide, kind: () => kind, view: () => view, wc: () => view && view.webContents };
}
module.exports = { createPopup };
