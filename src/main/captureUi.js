'use strict';
/**
 * v0.13 read-only design capture (dev builds only: JIV_CAPTURE_DIR set and the app not packaged).
 * Opens Jiv's own pages the way the app itself does (new tab, internal jiv:// pages, the trading window) and saves
 * capturePage() images plus the tab-content bounds so scripts/compose-shots.py can paste each page into the window
 * chrome. No clicks, no input events, no remote debugging. Quits when done if JIV_CAPTURE_QUIT=1.
 */
const fs = require('fs');
const path = require('path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitLoad = (wc, ms = 8000) => new Promise((r) => { if (!wc.isLoading()) return r(); const t = setTimeout(r, ms); wc.once('did-finish-load', () => { clearTimeout(t); r(); }); });

async function run(ctx) {
  const out = process.env.JIV_CAPTURE_DIR; const prefix = process.env.JIV_CAPTURE_PREFIX || 'shot';
  fs.mkdirSync(out, { recursive: true }); const meta = { at: new Date().toISOString(), prefix, shots: [] };
  const save = async (wc, name, extra = {}) => { try { const img = await wc.capturePage(); const f = path.join(out, `${prefix}-${name}.png`); fs.writeFileSync(f, img.toPNG()); meta.shots.push({ name, file: f, size: img.getSize(), ...extra }); } catch (e) { meta.shots.push({ name, error: e.message }); } };
  await sleep(Number(process.env.JIV_CAPTURE_WAIT_MS || 3500));
  const win = ctx.win(); if (!win) return;
  const ui = win.webContents;
  // 1) browser chrome + new-tab page (the new-tab page lives in the UI layer)
  await save(ui, 'browser-newtab');
  // 2) internal pages: chrome capture + tab content capture + bounds (composited later)
  for (const page of ['settings', 'search', 'itr', 'tor', 'history']) {
    const t = ctx.openInternal(page); if (!t) continue; await waitLoad(t.view.webContents); await sleep(1500);
    const b = t.view.getBounds(); await save(t.view.webContents, page + '-content', { bounds: b }); await save(ui, page + '-chrome', { bounds: b });
  }
  // 3) trading window, Quick scalp tab and dashboard
  if (ctx.trading) {
    for (const tab of ['scalp', 'dash']) {
      const tw = ctx.trading.win(); if (tw && !tw.isDestroyed()) { tw.destroy(); await sleep(400); }
      const w = ctx.trading.open({ tab }); await waitLoad(w.webContents); await sleep(3500); await save(w.webContents, 'trade-' + tab);
    }
  }
  fs.writeFileSync(path.join(out, `${prefix}-meta.json`), JSON.stringify(meta, null, 2));
  if (process.env.JIV_CAPTURE_QUIT === '1') setTimeout(() => ctx.app.quit(), 300);
}
module.exports = { run };
