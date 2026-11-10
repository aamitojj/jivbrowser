'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const SW = require('../../src/shared/swipeNav');
const ROOT = path.join(__dirname, '..', '..');

// Time-aware fake scheduler: timers run when the clock passes their due time (like the browser's task queue).
function harness({ classify = () => ({ pageOwned: false, blocked: false }), page = { w: 1200, h: 800 } } = {}) {
  let now = 0; let id = 0; const q = []; const fired = []; const dbg = [];
  const pipe = SW.createWheelPipeline({
    rec: SW.createRecognizer(), isAllowed: () => true, classify, pageSize: () => page, debug: (w, i) => dbg.push([w, i]),
    schedule: (fn, ms) => { const h = ++id; q.push({ h, fn, due: now + ms }); return h; },
    unschedule: (h) => { const i = q.findIndex((x) => x.h === h); if (i >= 0) q.splice(i, 1); },
    onFire: (d) => fired.push(d),
  });
  const advance = (to) => { for (;;) { q.sort((a, b) => a.due - b.due || a.h - b.h); const x = q[0]; if (!x || x.due > to) break; q.shift(); now = x.due; x.fn(); } now = Math.max(now, to); };
  const wheel = (t, dx, extra = {}) => { advance(t); pipe.handle({ isTrusted: true, deltaX: dx, deltaY: 0, deltaMode: 0, target: {}, defaultPrevented: false, ...extra }, t); advance(t); };
  return { wheel, advance, fired, dbg };
}

test('swipe fix: deltaMode lines/pages are converted to pixels', () => {
  assert.equal(SW.toPx(-3, 1), -120); assert.equal(SW.PX_PER_LINE, 40);
  assert.equal(SW.toPx(-1, 2, 1000), -1000); assert.equal(SW.toPx(-12, 0), -12); assert.equal(SW.toPx(undefined, 0), 0);
});
test('swipe fix: realistic precision-touchpad burst (20 × −12 px over ~250 ms) fires Back exactly once', () => {
  const h = harness();
  for (let i = 0; i < 20; i++) h.wheel(1000 + i * 13, -12);
  h.advance(5000); // fingers lifted
  assert.deepEqual(h.fired, ['back']);
  // momentum tail right after the fire is swallowed by the cooldown
  for (let i = 0; i < 10; i++) h.wheel(1500 + i * 16, -6);
  h.advance(9000); assert.deepEqual(h.fired, ['back']);
});
test('swipe fix: line-mode wheel (deltaMode=1) bursts now reach the threshold instead of staying at a few "px"', () => {
  const h = harness();
  for (let i = 0; i < 3; i++) h.wheel(1000 + i * 30, -2, { deltaMode: 1 }); // 3 × 2 lines = 240 px
  h.advance(5000); assert.deepEqual(h.fired, ['back']);
  const before = harness(); // the old behaviour (raw deltas) would have summed to 6 "px": prove the conversion is what matters
  for (let i = 0; i < 3; i++) before.wheel(1000 + i * 30, -2); before.advance(5000); assert.deepEqual(before.fired, []);
});
test('swipe fix: page-mode wheel (deltaMode=2) is converted, not blocked', () => {
  const h = harness(); h.wheel(1000, -1, { deltaMode: 2 }); h.advance(5000); assert.deepEqual(h.fired, ['back']);
});
test('swipe fix: ONE discrete tilt-wheel click (~53–120 px) never navigates; several quick clicks in one burst do', () => {
  for (const px of [53, 100, 120]) { const h = harness(); h.wheel(1000, -px); h.advance(5000); assert.deepEqual(h.fired, [], `${px}px single click`); }
  const slow = harness(); for (let i = 0; i < 5; i++) slow.wheel(1000 + i * 400, -120); slow.advance(9000); assert.deepEqual(slow.fired, [], 'clicks further apart than the burst gap are separate bursts');
  const quick = harness(); for (let i = 0; i < 5; i++) quick.wheel(1000 + i * 40, -53); quick.advance(9000); assert.deepEqual(quick.fired, ['back']);
});
test('swipe fix: debug hook reports burst start, feeds and the end decision', () => {
  const h = harness(); for (let i = 0; i < 4; i++) h.wheel(1000 + i * 40, -53); h.advance(5000);
  assert.deepEqual(h.dbg.map(([w]) => w).filter((w, i, a) => a.indexOf(w) === i), ['burst-start', 'feed', 'end']);
  assert.equal(h.dbg.find(([w]) => w === 'end')[1].state, 'fire');
});
test('swipe fix: swipe.html "plain area" (box 8) is not judged page-owned when the page does not overflow sideways', () => {
  const styles = new Map();
  const root = { tagName: 'HTML', scrollWidth: 1200, clientWidth: 1200, scrollLeft: 0, parentElement: null };
  const body = { tagName: 'BODY', scrollWidth: 1168, clientWidth: 1168, scrollLeft: 0, parentElement: root };
  const box = { tagName: 'DIV', scrollWidth: 1164, clientWidth: 1164, scrollLeft: 0, parentElement: body, getAttribute: () => null };
  styles.set(box, { overflowX: 'visible' }); styles.set(body, { overflowX: 'visible' }); styles.set(root, { overflowX: 'visible' });
  const c = SW.classifyTarget(box, -1, { getStyle: (el) => styles.get(el) || {}, root });
  assert.deepEqual(c, { pageOwned: false, blocked: false });
  // …while the carousel (overflow-x:auto, scrolled right) owns a leftward swipe
  const row = { tagName: 'DIV', scrollWidth: 1344, clientWidth: 500, scrollLeft: 200, parentElement: box, getAttribute: () => null };
  styles.set(row, { overflowX: 'auto' });
  assert.equal(SW.classifyTarget(row, -1, { getStyle: (el) => styles.get(el) || {}, root }).pageOwned, true);
});

// ---------- root cause: sandboxed preload could not load the shared modules ----------
test('preload bundle: tabs load the bundled preload (sandbox stays on); it needs only `electron`', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  assert.match(main, /preload: path\.join\(__dirname, '\.\.', 'preload', 'page-preload\.bundle\.js'\)/);
  assert.match(main, /contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInSubFrames: true/);
  const src = fs.readFileSync(path.join(ROOT, 'src/preload/page-preload.js'), 'utf8');
  // the source still uses local requires – a sandboxed preload cannot resolve them (Electron sandbox docs)
  assert.ok(/require\('\.\.\/shared\/swipeNav'\)/.test(src));
  const bundle = fs.readFileSync(path.join(ROOT, 'src/preload/page-preload.bundle.js'), 'utf8');
  const reqs = [...bundle.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(reqs)], ['electron']);
  for (const sym of ['createRecognizer', 'createWheelPipeline', 'classifyTarget', 'pageAllowsGestures', 'toPx']) assert.ok(bundle.includes(sym), sym);
  // every preload that runs sandboxed is free of local requires
  for (const f of fs.readdirSync(path.join(ROOT, 'src/preload'))) {
    if (!f.endsWith('.js') || f === 'page-preload.js') continue;
    const t = fs.readFileSync(path.join(ROOT, 'src/preload', f), 'utf8');
    assert.ok(!/\brequire\(\s*["']\.{1,2}\//.test(t), `${f} must not require local files`);
  }
});
test('preload bundle: committed bundle is up to date with src (run `npm run build:preload`)', () => {
  const { build, OUT } = require('../../scripts/build-preload');
  assert.equal(build({ write: false }), fs.readFileSync(OUT, 'utf8'));
});
