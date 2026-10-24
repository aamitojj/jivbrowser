'use strict';
/**
 * Pure pixel helpers for screenshots (BGRA bitmaps as returned by Electron's nativeImage.toBitmap()).
 * Used by the composited screenshot (main/screenshot.js) and by the smoke test's visibility checks.
 */

function clampRect(r, w, h) {
  const x = Math.max(0, Math.floor(r.x)); const y = Math.max(0, Math.floor(r.y));
  const x2 = Math.min(w, Math.ceil(r.x + r.width)); const y2 = Math.min(h, Math.ceil(r.y + r.height));
  return { x, y, width: Math.max(0, x2 - x), height: Math.max(0, y2 - y) };
}

/** True if the bitmap looks premultiplied (no colour channel above its alpha). */
function isPremultiplied(buf) {
  for (let i = 0; i < buf.length; i += 4) { const a = buf[i + 3]; if (buf[i] > a || buf[i + 1] > a || buf[i + 2] > a) return false; }
  return true;
}

/**
 * Alpha-blend src (BGRA, sw×sh) onto dst (BGRA, dw×dh) at (ox, oy). dst is modified in place.
 * Handles premultiplied or straight alpha sources. Destination is treated as opaque.
 */
function blend(dst, dw, dh, src, sw, sh, ox, oy, { premultiplied } = {}) {
  const pre = premultiplied == null ? isPremultiplied(src) : premultiplied;
  ox = Math.round(ox); oy = Math.round(oy);
  for (let y = 0; y < sh; y++) {
    const dy = oy + y; if (dy < 0 || dy >= dh) continue;
    for (let x = 0; x < sw; x++) {
      const dx = ox + x; if (dx < 0 || dx >= dw) continue;
      const si = (y * sw + x) * 4; const di = (dy * dw + dx) * 4;
      const a = src[si + 3];
      if (a === 0) continue;
      if (a === 255) { dst[di] = src[si]; dst[di + 1] = src[si + 1]; dst[di + 2] = src[si + 2]; dst[di + 3] = 255; continue; }
      const ia = (255 - a) / 255;
      for (let c = 0; c < 3; c++) {
        const s = pre ? src[si + c] : src[si + c] * a / 255;
        dst[di + c] = Math.max(0, Math.min(255, Math.round(s + dst[di + c] * ia)));
      }
      dst[di + 3] = 255;
    }
  }
  return dst;
}

/** Count pixels in rect whose RGB is within tol (per channel) of rgb = [r,g,b]. */
function countNear(buf, w, h, rect, rgb, tol = 24) {
  const r = clampRect(rect, w, h); let n = 0;
  for (let y = r.y; y < r.y + r.height; y++) {
    for (let x = r.x; x < r.x + r.width; x++) {
      const i = (y * w + x) * 4;
      if (Math.abs(buf[i + 2] - rgb[0]) <= tol && Math.abs(buf[i + 1] - rgb[1]) <= tol && Math.abs(buf[i] - rgb[2]) <= tol) n++;
    }
  }
  return n;
}

/** Stats for a region: number of distinct (quantised) colours, share of dark pixels, share of near-white pixels. */
function regionStats(buf, w, h, rect, quant = 16) {
  const r = clampRect(rect, w, h); const colours = new Set(); let dark = 0; let white = 0; let total = 0;
  for (let y = r.y; y < r.y + r.height; y++) {
    for (let x = r.x; x < r.x + r.width; x++) {
      const i = (y * w + x) * 4; const b = buf[i]; const g = buf[i + 1]; const rr = buf[i + 2];
      colours.add(((rr / quant) | 0) * 65536 + ((g / quant) | 0) * 256 + ((b / quant) | 0));
      const lum = 0.299 * rr + 0.587 * g + 0.114 * b;
      if (lum < 90) dark++; if (lum > 245) white++; total++;
    }
  }
  return { total, distinct: colours.size, darkRatio: total ? dark / total : 0, whiteRatio: total ? white / total : 0 };
}

function hexToRgb(hex) { const m = /^#?([0-9a-f]{6})$/i.exec(hex); if (!m) return null; const n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

module.exports = { clampRect, isPremultiplied, blend, countNear, regionStats, hexToRgb };
