'use strict';
const test = require('node:test'); const assert = require('node:assert');
const SW = require('../../src/shared/swipeNav');
const BS = require('../../src/shared/browserSettings');
const SIM = require('../../src/shared/trading/sim');
const { migrateDemoWatchlists } = require('../../src/main/trading/host');
const fs = require('fs'); const path = require('path');

// helper: run a burst of wheel events 16 ms apart, then lift
function burst(rec, deltas, { t0 = 1000, first = {}, every = {} } = {}) {
  let t = t0; const states = [];
  deltas.forEach(([dx, dy], i) => { states.push(rec.feed({ t, dx, dy, ...(i === 0 ? first : {}), ...every })); t += 16; });
  const end = rec.end(t + 200); return { states, end, t: t + 200 };
}
const steps = (n, dx, dy = 0) => Array.from({ length: n }, () => [dx, dy]);

test('swipe: right-moving fingers (negative deltaX) past threshold go Back once, on lift', () => {
  const r = SW.createRecognizer();
  const { states, end } = burst(r, steps(12, -20));
  assert.equal(states[0].state, 'preview'); assert.equal(states[0].dir, 'back');
  assert.ok(states.at(-1).progress >= 1);
  assert.deepEqual(end, { state: 'fire', dir: 'back' });
});
test('swipe: positive deltaX goes Forward; short burst does nothing', () => {
  assert.equal(burst(SW.createRecognizer(), steps(12, 20)).end.dir, 'forward');
  assert.equal(burst(SW.createRecognizer(), steps(3, 20)).end.state, 'cancel');
});
test('swipe: cooldown swallows momentum events after firing; one action per burst', () => {
  const r = SW.createRecognizer();
  const a = burst(r, steps(12, -20));
  assert.equal(a.end.state, 'fire');
  const m = burst(r, steps(20, -20), { t0: a.t + 50 }); // momentum tail arrives right after
  assert.ok(m.states.every((s) => s.state === 'cooldown')); assert.equal(m.end.state, 'idle');
  const later = burst(r, steps(12, -20), { t0: m.t + 2000 });
  assert.equal(later.end.state, 'fire');
});
test('swipe: vertical scroll never navigates; diagonal that turns vertical cancels', () => {
  assert.equal(burst(SW.createRecognizer(), steps(12, 0, 40)).end.state, 'idle');
  assert.equal(burst(SW.createRecognizer(), steps(12, -10, 30)).end.state, 'idle');
  const r = SW.createRecognizer(); const b = burst(r, [...steps(4, -20), ...steps(6, -2, 40)]);
  assert.ok(b.states.some((s) => s.state === 'cancel' && s.reason === 'vertical')); assert.equal(b.end.state, 'idle');
});
test('swipe: reversal cancels', () => {
  const b = burst(SW.createRecognizer(), [...steps(10, -20), ...steps(8, 20)]);
  assert.ok(b.states.some((s) => s.state === 'cancel')); assert.equal(b.end.state, 'idle');
});
test('swipe: modifiers (ctrl pinch-zoom, shift, alt, meta) and page preventDefault opt out', () => {
  for (const m of ['ctrl', 'shift', 'alt', 'meta', 'defaultPrevented']) {
    assert.equal(burst(SW.createRecognizer(), steps(12, -20), { first: { [m]: true } }).end.state, 'idle', m);
  }
  const b = burst(SW.createRecognizer(), steps(12, -20), { every: { defaultPrevented: false } });
  assert.equal(b.end.state, 'fire');
  const r = SW.createRecognizer(); r.feed({ t: 0, dx: -20, dy: 0 }); assert.equal(r.feed({ t: 16, dx: -20, dy: 0, ctrl: true }).state, 'cancel');
});
test('swipe: a burst the page owns at its start is never stolen, even when it reaches the edge', () => {
  assert.equal(burst(SW.createRecognizer(), steps(30, -20), { first: { pageOwned: true } }).end.state, 'idle');
  assert.equal(burst(SW.createRecognizer(), steps(30, -20), { first: { blocked: 'overscroll-behavior' } }).end.state, 'idle');
});

// ---- DOM-shaped boundary checks (plain objects) ----
const el = (o) => ({ tagName: 'DIV', scrollWidth: 1000, clientWidth: 400, scrollLeft: 0, parentElement: null, getAttribute: () => null, ...o });
const styleMap = (m) => (e) => m.get(e) || {};
test('boundaries: LTR scroller at start can scroll right but not left', () => {
  const c = el({ scrollLeft: 0 }); const st = () => ({ overflowX: 'auto' });
  assert.equal(SW.canScrollX(c, -1, st), false); assert.equal(SW.canScrollX(c, +1, st), true);
  c.scrollLeft = 600; assert.equal(SW.canScrollX(c, +1, st), false); assert.equal(SW.canScrollX(c, -1, st), true);
  assert.equal(SW.canScrollX(el({ scrollLeft: 100 }), -1, () => ({ overflowX: 'hidden' })), false);
});
test('boundaries: RTL uses negative scrollLeft (Chromium)', () => {
  const st = () => ({ overflowX: 'auto', direction: 'rtl' });
  assert.equal(SW.canScrollX(el({ scrollLeft: 0 }), +1, st), false);
  assert.equal(SW.canScrollX(el({ scrollLeft: 0 }), -1, st), true);
  assert.equal(SW.canScrollX(el({ scrollLeft: -600 }), -1, st), false);
});
test('classify: nested carousel that can scroll owns the burst; at its edge the walk continues to root', () => {
  const root = el({ tagName: 'HTML', scrollWidth: 400 });
  const carousel = el({ scrollLeft: 200, parentElement: root }); const item = el({ scrollWidth: 0, clientWidth: 0, parentElement: carousel });
  const st = styleMap(new Map([[carousel, { overflowX: 'auto' }]]));
  assert.deepEqual(SW.classifyTarget(item, -1, { getStyle: st, root }), { pageOwned: true, blocked: false });
  carousel.scrollLeft = 0;
  assert.deepEqual(SW.classifyTarget(item, -1, { getStyle: st, root }), { pageOwned: false, blocked: false });
  const wideRoot = el({ tagName: 'HTML', scrollLeft: 50 }); item.parentElement = wideRoot;
  assert.equal(SW.classifyTarget(item, -1, { getStyle: () => ({}), root: wideRoot }).pageOwned, true);
});
test('classify: canvas/maps, role=application, iframes, editables, selection and overscroll-behavior opt out', () => {
  const root = el({ tagName: 'HTML', scrollWidth: 400 });
  assert.equal(SW.classifyTarget(el({ tagName: 'CANVAS', parentElement: root }), -1, { getStyle: () => ({}), root }).blocked, 'interactive');
  assert.equal(SW.classifyTarget(el({ getAttribute: (a) => (a === 'role' ? 'application' : null), parentElement: root }), -1, { getStyle: () => ({}), root }).blocked, 'interactive');
  assert.equal(SW.classifyTarget(el({ parentElement: root }), -1, { getStyle: () => ({}), root, isEditable: () => true }).blocked, 'editable');
  assert.equal(SW.classifyTarget(el({ parentElement: root }), -1, { getStyle: () => ({}), root, hasSelection: () => true }).blocked, 'selection');
  assert.equal(SW.classifyTarget(root, -1, { getStyle: () => ({ overscrollBehaviorX: 'none' }), root }).blocked, 'overscroll-behavior');
});
test('settings: touchpad swipe defaults ON, can be turned off and stays off; right-drag gestures stay OFF', () => {
  const d = BS.merge({}); assert.deepEqual(d.touchpadSwipe, { enabled: true }); assert.equal(d.mouseGestures.enabled, false);
  const off = BS.merge({ touchpadSwipe: { enabled: false } }); assert.equal(off.touchpadSwipe.enabled, false);
  assert.equal(SW.sanitizeConfig(undefined).enabled, true); assert.equal(SW.sanitizeConfig({ enabled: false }).enabled, false);
});
test('wiring: privileged swipe IPC only accepts back/forward from a tab main frame with history; preload uses trusted passive wheel', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../src/main/main.js'), 'utf8');
  const pre = fs.readFileSync(path.join(__dirname, '../../src/preload/page-preload.js'), 'utf8');
  assert.match(main, /swipeSender = \(e\) => isTabWc\(e\.sender\) && e\.senderFrame && e\.senderFrame === e\.sender\.mainFrame && swipeConfigFor\(e\.sender\)\.allowed/);
  assert.match(main, /if \(dir !== 'back' && dir !== 'forward'\) return \{ ok: false, reason: 'denied' \}/);
  assert.match(main, /canGoBack\(\) : !h\.canGoForward\(\)\) return \{ ok: false, reason: 'no-history' \}/);
  assert.match(pre, /if \(!e\.isTrusted \|\| !swipeOn\(\)\) return;/);
  assert.match(pre, /\}, \{ passive: true \}\);/);
});

// ---- Trade: no demo ----
test('trade: synthetic demo market is off unless explicitly enabled (smoke only)', () => {
  assert.equal(SIM.enabled(), false); assert.deepEqual(SIM.DEMO, []);
  SIM.setEnabled(true); assert.equal(SIM.DEMO.length, 5); SIM.setEnabled(false); assert.deepEqual(SIM.DEMO, []);
  const host = fs.readFileSync(path.join(__dirname, '../../src/main/trading/host.js'), 'utf8');
  assert.match(host, /sim\.setEnabled\(!!SMOKE\)/); assert.match(host, /mode: 'paper'/);
});
test('trade: seeded Demo watchlist migrates to an empty Watchlist; user lists and user symbols are kept', () => {
  const seeded = { name: 'Demo', items: [{ exchange: 'NSE', tradingsymbol: 'DEMO-RELIANCE', instrument_token: 9000001 }, { exchange: 'NSE', tradingsymbol: 'DEMO-INFY', instrument_token: 9000002 }] };
  assert.deepEqual(migrateDemoWatchlists([seeded]), [{ name: 'Watchlist', items: [] }]);
  const mixed = { name: 'Demo', items: [...seeded.items, { exchange: 'NSE', tradingsymbol: 'INFY', instrument_token: 408065 }] };
  assert.deepEqual(migrateDemoWatchlists([mixed]), [{ name: 'Demo', items: [{ exchange: 'NSE', tradingsymbol: 'INFY', instrument_token: 408065 }] }]);
  const mine = { name: 'Swing', items: [{ exchange: 'NSE', tradingsymbol: 'TCS', instrument_token: 2953217 }] };
  assert.deepEqual(migrateDemoWatchlists([mine]), [mine]);
  assert.deepEqual(migrateDemoWatchlists(undefined), [{ name: 'Watchlist', items: [] }]);
});
test('trade UI: no demo entry points or demo wording in production paths', () => {
  const R = (f) => fs.readFileSync(path.join(__dirname, '../../src/renderer/trading', f), 'utf8');
  assert.doesNotMatch(R('trading.js'), /Demo data \(no Kite key\)|demo: DEMO-RELIANCE/);
  assert.doesNotMatch(R('connect.js'), /You are on demo data/);
  assert.doesNotMatch(R('pro.js'), /'DEMO-RELIANCE'/);
  assert.match(R('pro.js'), /S\.ST && S\.ST\.demoData \? h\('button', \{ onclick: async \(\) => \{ await call\('ledgerDemo'/);
});
