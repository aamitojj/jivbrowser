'use strict';
/* global window */
/**
 * Privacy Shield – fingerprinting protection (v0.14.0). Runs in the page's MAIN world (injected by the preload with
 * contextBridge.executeInMainWorld before page scripts run).
 *
 *  - "farbling": canvas, WebGL readouts and audio output get tiny, deterministic noise derived from a per-session seed
 *    and the site, so one site sees a stable value (pages don't break on re-read) but two sites can't link you, and the
 *    value changes every time Jiv starts.
 *  - Private/Tor windows get their own seed, and strict mode also reports common hardware / screen values.
 *  - Patched functions report a native-looking toString.
 *  - Attempts are reported to the isolated-world preload with a DOM event whose name is random per session.
 *
 * The function is serialised, so it must not reference anything outside itself.
 */
function jivFingerprintShield(o, win) {
  win = win || window;
  try { if (Object.prototype.hasOwnProperty.call(win, o.mark)) return; Object.defineProperty(win, o.mark, { value: true, enumerable: false }); } catch { return; }
  const strict = o.level === 'strict';

  // native-looking toString
  const FP = win.Function.prototype;
  const origToString = FP.toString;
  const nativeStr = new WeakMap();
  try {
    const toString = function toString() { return nativeStr.has(this) ? nativeStr.get(this) : origToString.call(this); };
    nativeStr.set(toString, origToString.call(origToString));
    Object.defineProperty(FP, 'toString', { value: toString, writable: true, configurable: true });
  } catch { /* ignore */ }
  const markNative = (fn, orig) => { try { nativeStr.set(fn, origToString.call(orig)); } catch { /* */ } return fn; };

  const wrap = (proto, name, make) => {
    if (!proto) return;
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (!d || typeof d.value !== 'function' || !d.configurable) return;
    const orig = d.value;
    const fn = make(orig);
    markNative(fn, orig);
    try { Object.defineProperty(fn, 'name', { value: name }); } catch { /* */ }
    try { Object.defineProperty(proto, name, { ...d, value: fn }); } catch { /* */ }
  };
  const getter = (proto, name, get) => {
    if (!proto) return;
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (!d || typeof d.get !== 'function' || !d.configurable) return;
    const g = function () { return get(d.get.bind(this)); };
    markNative(g, d.get);
    try { Object.defineProperty(proto, name, { ...d, get: g }); } catch { /* */ }
  };

  const reported = new Set();
  const report = (kind) => {
    if (reported.has(kind)) return;
    reported.add(kind);
    try { win.document.dispatchEvent(new win.CustomEvent(o.evt, { detail: kind })); } catch { /* */ }
  };

  // deterministic PRNG from seed + site
  let h = 2166136261 >>> 0;
  const siteKey = String(o.seed || '') + '|' + String(win.location && win.location.hostname || '');
  for (let i = 0; i < siteKey.length; i++) { h ^= siteKey.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  const rand = (i) => { let x = (h ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0; x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };

  // Canvas: flip the lowest bit of a few colour channels, seeded
  const noisify = (img) => {
    try {
      const d = img.data; const n = d.length / 4;
      if (!n) return img;
      const count = Math.min(64, Math.max(4, Math.floor(n / 50)));
      for (let k = 0; k < count; k++) {
        const px = Math.floor(rand(k) * n) * 4;
        const ch = Math.floor(rand(k + 1000) * 3);
        d[px + ch] = d[px + ch] ^ 1;
      }
    } catch { /* */ }
    return img;
  };
  const noisyCopy = (canvas) => {
    try {
      const w = canvas.width; const ht = canvas.height;
      if (!w || !ht || w * ht > 4096 * 4096) return null;
      const c = win.document.createElement('canvas'); c.width = w; c.height = ht;
      const ctx = c.getContext('2d'); if (!ctx) return null;
      ctx.drawImage(canvas, 0, 0);
      ctx.putImageData(noisify(ctx.getImageData(0, 0, w, ht)), 0, 0);
      return c;
    } catch { return null; }
  };
  const HC = win.HTMLCanvasElement && win.HTMLCanvasElement.prototype;
  wrap(HC, 'toDataURL', (orig) => function (...a) { report('canvas'); return orig.apply(noisyCopy(this) || this, a); });
  wrap(HC, 'toBlob', (orig) => function (...a) { report('canvas'); return orig.apply(noisyCopy(this) || this, a); });
  const C2D = win.CanvasRenderingContext2D && win.CanvasRenderingContext2D.prototype;
  wrap(C2D, 'getImageData', (orig) => function (...a) { report('canvas'); return noisify(orig.apply(this, a)); });

  // WebGL: noise readPixels output; generic vendor/renderer only in strict mode
  const patchGL = (GL) => {
    if (!GL) return;
    wrap(GL, 'readPixels', (orig) => function (...a) {
      const r = orig.apply(this, a);
      const px = a[6];
      if (px && px.length && px.BYTES_PER_ELEMENT === 1) { report('webgl'); for (let i = 0; i < px.length; i += 4) if (rand(i) < 0.02) px[i] = px[i] ^ 1; }
      return r;
    });
    if (strict) {
      wrap(GL, 'getParameter', (orig) => function (p) {
        if (p === 37445) { report('webgl'); return 'WebKit'; }
        if (p === 37446) { report('webgl'); return 'WebKit WebGL'; }
        return orig.call(this, p);
      });
    }
  };
  patchGL(win.WebGLRenderingContext && win.WebGLRenderingContext.prototype);
  patchGL(win.WebGL2RenderingContext && win.WebGL2RenderingContext.prototype);

  // Audio
  const AB = win.AudioBuffer && win.AudioBuffer.prototype;
  const touched = new WeakSet();
  wrap(AB, 'getChannelData', (orig) => function (...a) {
    const d = orig.apply(this, a);
    try { if (!touched.has(d)) { touched.add(d); report('audio'); for (let i = 0; i < d.length; i += 100) d[i] += (rand(i) - 0.5) * 1e-7; } } catch { /* */ }
    return d;
  });
  wrap(AB, 'copyFromChannel', (orig) => function (dest, ...a) {
    const r = orig.call(this, dest, ...a);
    try { report('audio'); for (let i = 0; i < dest.length; i += 100) dest[i] += (rand(i + 7) - 0.5) * 1e-7; } catch { /* */ }
    return r;
  });

  if (strict) {
    const NP = win.Navigator && win.Navigator.prototype;
    getter(NP, 'hardwareConcurrency', () => { report('hardware'); return 8; });
    getter(NP, 'deviceMemory', (orig) => { report('hardware'); const v = orig(); return v === undefined ? v : 8; });
    const SP = win.Screen && win.Screen.prototype;
    getter(SP, 'width', (orig) => { report('screen'); return orig(); });
    getter(SP, 'colorDepth', () => 24);
    getter(SP, 'pixelDepth', () => 24);
  }

  // Same-origin iframes created by script (about:blank) get the same protection
  const IF = win.HTMLIFrameElement && win.HTMLIFrameElement.prototype;
  const self = jivFingerprintShield;
  const patchFrame = (w) => { try { if (w && !Object.prototype.hasOwnProperty.call(w, o.mark)) self(o, w); } catch { /* cross-origin */ } };
  if (IF) {
    const dcw = Object.getOwnPropertyDescriptor(IF, 'contentWindow');
    if (dcw && dcw.get && dcw.configurable) {
      const g = function () { const w = dcw.get.call(this); patchFrame(w); return w; };
      markNative(g, dcw.get);
      try { Object.defineProperty(IF, 'contentWindow', { ...dcw, get: g }); } catch { /* */ }
    }
  }
}

module.exports = { jivFingerprintShield };
