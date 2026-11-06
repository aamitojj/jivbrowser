'use strict';
/**
 * Where the Jiv chat panel goes. Pure; used by the renderer (window.JivDockLayout) and unit tests.
 * Side panel on the right by default; falls back to the classic bottom dock when the window is too narrow for both
 * the page and the panel (tab views are native views, so the HTML panel must never sit on top of them).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.JivDockLayout = api;
}(typeof self !== 'undefined' ? self : this, () => {
  const SIDE_MIN = 300; const SIDE_MAX = 560; const SIDE_DEFAULT = 380; const PAGE_MIN_W = 480; const PAGE_MIN_H = 200; const BOTTOM_MIN = 140;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function compute({ pref = 'side', open = true, fullscreen = false, winW = 1200, winH = 800, sideW = SIDE_DEFAULT, bottomH = 290, chromeH = 90 } = {}) {
    if (fullscreen) return { layout: 'hidden', open: false, reason: 'fullscreen' };
    const w = Number(winW) || 0; const h = Number(winH) || 0;
    let layout = pref === 'bottom' ? 'bottom' : 'side'; let reason = null;
    if (layout === 'side' && open) {
      const maxSide = Math.min(SIDE_MAX, w - PAGE_MIN_W);
      if (maxSide < SIDE_MIN) { layout = 'bottom'; reason = 'narrow'; } else sideW = clamp(Number(sideW) || SIDE_DEFAULT, SIDE_MIN, maxSide);
    }
    if (layout === 'side') return { layout, open: !!open, sideW: open ? Math.round(clamp(Number(sideW) || SIDE_DEFAULT, SIDE_MIN, SIDE_MAX)) : 0, reason };
    const maxB = Math.max(BOTTOM_MIN, h - chromeH - PAGE_MIN_H);
    return { layout: 'bottom', open: !!open, bottomH: Math.round(clamp(Number(bottomH) || 290, BOTTOM_MIN, maxB)), reason };
  }
  /** CSS px rect → DIP bounds for setBounds (UI zoom factor), sanitised. */
  function toBounds(r, zoom = 1) {
    const z = Number(zoom) > 0 && Number.isFinite(Number(zoom)) ? Number(zoom) : 1;
    const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    return { x: Math.max(0, Math.round(n(r && r.x) * z)), y: Math.max(0, Math.round(n(r && r.y) * z)), width: Math.max(0, Math.round(n(r && r.width) * z)), height: Math.max(0, Math.round(n(r && r.height) * z)) };
  }
  return { compute, toBounds, SIDE_MIN, SIDE_MAX, SIDE_DEFAULT, PAGE_MIN_W };
}));
