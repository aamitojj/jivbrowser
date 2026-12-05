'use strict';
/**
 * Composited window screenshots.
 *
 * Why: BrowserWindow.webContents.capturePage() only captures the window's own web contents (the browser chrome UI).
 * Each tab and the Jiv mascot are separate WebContentsViews - separate compositor surfaces - so they are NOT in
 * that image (the page area came out blank and the mascot was missing, although both render on screen).
 * This helper captures the UI, then every visible child view, and alpha-blends them in z-order at their bounds.
 */
const { nativeImage } = require('electron');
const px = require('../shared/pixels');

async function captureComposite(win) {
  const base = await win.webContents.capturePage();
  const size = base.getSize();
  const [cw] = win.getContentSize();
  const scale = cw ? size.width / cw : 1;
  const dst = Buffer.from(base.toBitmap());
  const layers = [];
  for (const v of win.contentView.children) { // z-order: first = bottom
    try {
      if (v.getVisible && !v.getVisible()) continue;
      const wc = v.webContents; if (!wc || wc.isDestroyed()) continue;
      const b = v.getBounds(); if (!b.width || !b.height) continue;
      let img = await wc.capturePage();
      if (img.isEmpty()) continue;
      const tw = Math.round(b.width * scale); const th = Math.round(b.height * scale);
      const s = img.getSize();
      if (s.width !== tw || s.height !== th) img = img.resize({ width: tw, height: th, quality: 'best' });
      const bmp = img.toBitmap(); const is = img.getSize();
      px.blend(dst, size.width, size.height, bmp, is.width, is.height, b.x * scale, b.y * scale);
      layers.push({ url: wc.getURL(), bounds: b });
    } catch { /* view went away mid-capture */ }
  }
  const image = nativeImage.createFromBitmap(dst, { width: size.width, height: size.height, scaleFactor: 1 });
  return { image, bitmap: dst, width: size.width, height: size.height, scale, layers };
}

module.exports = { captureComposite };
