'use strict';
/**
 * Multi-monitor workspace layouts: saved per display arrangement; restored onto the same display id, else a display
 * with the same size, else clamped onto the primary display.  Displays: [{id, bounds:{x,y,width,height}, workArea, primary?}]
 */
const POPS = Object.freeze({ chart: 'Chart', options: 'Option chain', positions: 'Positions', depth: 'Market depth', oipro: 'OI Pro', radar: 'Event Radar', pulse: 'Market Pulse' });
const signature = (displays) => (displays || []).map((d) => `${d.bounds.width}x${d.bounds.height}@${d.bounds.x},${d.bounds.y}`).sort().join('|') || 'none';
const inside = (b, wa) => b.x >= wa.x && b.y >= wa.y && b.x + b.width <= wa.x + wa.width && b.y + b.height <= wa.y + wa.height;
function clamp(b, wa) { const width = Math.min(Math.max(320, b.width), wa.width); const height = Math.min(Math.max(240, b.height), wa.height); const x = Math.min(Math.max(wa.x, b.x), wa.x + wa.width - width); const y = Math.min(Math.max(wa.y, b.y), wa.y + wa.height - height); return { x, y, width, height }; }
const wa = (d) => d.workArea || d.bounds;
/** where a window is: {view, displayId, rel:{x,y} offset within display workArea, width, height} */
function capture(view, bounds, displays) {
  const c = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  const d = (displays || []).find((x) => c.x >= x.bounds.x && c.x < x.bounds.x + x.bounds.width && c.y >= x.bounds.y && c.y < x.bounds.y + x.bounds.height) || (displays || []).find((x) => x.primary) || (displays || [])[0];
  const w = d ? wa(d) : { x: 0, y: 0 };
  return { view, displayId: d ? d.id : null, displaySize: d ? `${d.bounds.width}x${d.bounds.height}` : null, rel: { x: bounds.x - w.x, y: bounds.y - w.y }, width: bounds.width, height: bounds.height };
}
/** one saved window → absolute bounds on the current displays; {bounds, displayId, how:'same'|'size'|'primary'} */
function place(win, displays) {
  const ds = displays || []; if (!ds.length) return { bounds: { x: 0, y: 0, width: win.width, height: win.height }, displayId: null, how: 'none' };
  let d = ds.find((x) => x.id === win.displayId); let how = 'same';
  if (!d) { d = ds.find((x) => `${x.bounds.width}x${x.bounds.height}` === win.displaySize && !x.primary) || ds.find((x) => `${x.bounds.width}x${x.bounds.height}` === win.displaySize); how = 'size'; }
  if (!d) { d = ds.find((x) => x.primary) || ds[0]; how = 'primary'; }
  const w = wa(d); const b = { x: w.x + win.rel.x, y: w.y + win.rel.y, width: win.width, height: win.height };
  return { bounds: inside(b, w) ? b : clamp(b, w), displayId: d.id, how };
}
function restore(layout, displays) { return (layout && layout.windows ? layout.windows : []).filter((w) => POPS[w.view] || w.view === 'main').map((w) => ({ view: w.view, ...place(w, displays) })); }
/** layouts store: {[signature]: {name, windows, savedAt}}; pick the one for this arrangement, else the newest */
function pick(store, displays) { const s = signature(displays); if (store && store[s]) return { key: s, layout: store[s], exact: true }; const all = Object.entries(store || {}).sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0)); return all.length ? { key: all[0][0], layout: all[0][1], exact: false } : null; }
module.exports = { POPS, signature, capture, place, restore, pick, clamp };
