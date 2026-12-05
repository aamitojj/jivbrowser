'use strict';
/**
 * Renders PDF pages to PNG in Chromium (pdf.js in a hidden, sandboxed window) so scanned pages can be OCR'd.
 * Why not node-canvas: @napi-rs/canvas has no bundled Windows binary here; Chromium's canvas is always available.
 * The window has no preload, no Node, contextIsolation + sandbox, an in-memory session that blocks every
 * non-file:// request, and it cannot navigate or open windows. The PDF bytes stay in memory.
 */
const path = require('path');
const { BrowserWindow, session } = require('electron');

let sess = null;
function rasterSession() {
  if (sess) return sess;
  sess = session.fromPartition('jiv-raster'); // not persisted
  sess.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|data|blob):/i.test(d.url) }));
  sess.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  return sess;
}

/**
 * @param {Buffer} bytes PDF
 * @param {number[]} pages 1-based page numbers
 * @param {{maxWidth?:number, onProgress?:(p:{page:number, of:number})=>void, timeoutMs?:number}} opts
 * @returns {Promise<{page:number,width:number,height:number,png:Buffer}[]>}
 */
async function rasterize(bytes, pages, { maxWidth = 2000, onProgress, timeoutMs = 120000 } = {}) {
  const w = new BrowserWindow({
    show: false, width: 400, height: 300,
    webPreferences: { session: rasterSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false, webgl: false },
  });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  const timer = setTimeout(() => { try { w.destroy(); } catch { /* */ } }, timeoutMs);
  try {
    await w.loadFile(path.join(__dirname, '..', 'renderer', 'raster.html'));
    for (let i = 0; i < 50 && !(await w.webContents.executeJavaScript('!!window.jivReady')); i++) await new Promise((r) => setTimeout(r, 100));
    await w.webContents.executeJavaScript(`jivOpen(${JSON.stringify(Buffer.from(bytes).toString('base64'))})`);
    const out = [];
    for (let i = 0; i < pages.length; i++) {
      if (onProgress) onProgress({ page: i + 1, of: pages.length });
      const r = await w.webContents.executeJavaScript(`jivRender(${Number(pages[i])}, ${Number(maxWidth)})`);
      out.push({ page: r.page, width: r.width, height: r.height, png: Buffer.from(String(r.png).replace(/^data:image\/png;base64,/, ''), 'base64') });
    }
    await w.webContents.executeJavaScript('jivClose()').catch(() => {});
    return out;
  } catch (e) {
    if (w.isDestroyed()) throw new Error('PDF rendering timed out.');
    throw e;
  } finally { clearTimeout(timer); if (!w.isDestroyed()) w.destroy(); }
}

module.exports = { rasterize };
