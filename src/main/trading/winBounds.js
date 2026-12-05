'use strict';
// v0.12 QA (#10): where the Trade window opens. First open (or a saved spot that is no longer on any screen) → maximized;
// otherwise the size / position / maximized state from last time.
const MIN_W = 1000; const MIN_H = 640; const DEF = { width: 1440, height: 920 };

function visibleOn(b, displays) {
  return (displays || []).some((d) => { const a = d.workArea || d.bounds || d; const w = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x); const h = Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y); return w >= 120 && h >= 80; });
}
/** → { bounds: {x?,y?,width,height}, maximize } */
function placement(saved, displays) {
  const ok = saved && [saved.x, saved.y, saved.width, saved.height].every((v) => Number.isFinite(Number(v))) && saved.width >= 400 && saved.height >= 300;
  if (!ok || !visibleOn(saved, displays)) return { bounds: { ...DEF }, maximize: true };
  return { bounds: { x: Math.round(saved.x), y: Math.round(saved.y), width: Math.max(MIN_W, Math.round(saved.width)), height: Math.max(MIN_H, Math.round(saved.height)) }, maximize: !!saved.maximized };
}
/** What to remember on close (normal bounds even while maximized, so un-maximizing restores the last size). */
function snapshot(win) {
  const b = win.isMaximized() || win.isFullScreen() ? win.getNormalBounds() : win.getBounds();
  return { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() || win.isFullScreen() };
}
module.exports = { placement, snapshot, visibleOn, MIN_W, MIN_H };
