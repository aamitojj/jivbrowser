'use strict';
// v0.13 desktop QA round 1: form/hotkeys/clock/order time/review/backup min-qty/SL cushion/grace/mock stream/HUD typography.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const Q = require('../../src/shared/trading/scalp');
const F = require('../../src/shared/trading/failover');
const fmt = require('../../src/shared/trading/fmt');
const market = require('../../src/shared/trading/market');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const stream = require('../../src/shared/trading/qaStream');

test('orderTime: paper/Kite timestamps (epoch, ISO, Kite IST string) format in IST, never blank', () => {
  const ms = Date.parse('2026-12-02T07:32:47.761Z'); // 13:02:47 IST
  const s = fmt.orderTime(ms);
  assert.match(s, /13:02:47/); assert.notEqual(s, '–');
  assert.equal(fmt.orderTime(null), '–'); assert.equal(fmt.orderTime(''), '–');
  const kite = fmt.orderTime('2026-12-02 13:02:47'); assert.match(kite, /13:02:47/);
  const iso = fmt.orderTime('2026-12-02T07:32:47.761Z'); assert.match(iso, /13:02:47/);
  const paper = new PaperBroker({ now: () => ms });
  paper.setTick('NSE:SAIL', { last_price: 164 });
  const r = paper.place({ exchange: 'NSE', tradingsymbol: 'SAIL', transaction_type: 'BUY', quantity: 10, product: 'MIS', order_type: 'LIMIT', price: 164 });
  assert.match(r.order.order_timestamp, /^2026-12-02 13:02:47$/);
  assert.equal(r.order.placed_at, ms);
  assert.match(fmt.orderTime(r.order), /13:02:47/);
});

test('renderer: Orders TIME uses orderTime(o); Trade hotkeys ignore any editable field', () => {
  const ui = read('src/renderer/trading/ui.js'); const tr = read('src/renderer/trading/trading.js'); const pro = read('src/renderer/trading/pro.js');
  const guard = read('src/renderer/trading/guard.js'); // v0.13 QA round 2: the logic moved to guard.js
  assert.match(ui, /JGuard\.isTypingTarget/); assert.match(guard, /function isTypingTarget\(el\)/);
  assert.match(guard, /contenteditable/);
  assert.match(guard, /role="combobox"/);
  assert.match(tr, /J\.hotkeyOK\(e\)/);
  assert.match(tr, /orderTime\(o\)/);
  assert.doesNotMatch(tr, /o\.order_timestamp \|\| tm\(o\.ts\)/);
  assert.match(pro, /hotkeyOK\(e\)/);
});

test('renderer: Quick scalp never rebuilds a live form, validates the symbol, refreshes Arm/Start now on the clock, shows virtual + wall-clock open, review loading/empty, themed autocomplete', () => {
  const r = read('src/renderer/trading/scalp.js');
  assert.match(r, /never rebuild the form/);
  assert.match(r, /live\.host/);
  assert.match(r, /Enter a symbol \(or up to 5, comma-separated\)/);
  assert.match(r, /function paintBtns\(\)/);
  assert.match(r, /V\.scalp\.onClock/);
  assert.match(r, /virtual \$\{c\.vclock/);
  assert.match(r, /real open \$\{wall\} IST/);
  assert.match(r, /opened at \$\{wall\} IST/);
  assert.match(r, /Reviewing today/);
  assert.match(r, /Nothing to review yet/);
  assert.match(r, /Trade calculations run locally/);
  assert.match(r, /J\.acInput/);
  assert.doesNotMatch(r, /datalist/);
  assert.match(r, /₹ capital/);
  assert.match(r, /slCushionTicks/);
  assert.match(r, /slGraceMs/);
  assert.match(r, /minQty/);
});

test('QA simulated clock: virtual 09:xx and the wall-clock open time stay consistent', () => {
  const start = Date.UTC(2026, 11, 2, 7, 29, 47, 761); // 12:59:47 IST
  const openAt = Date.UTC(2026, 11, 2, 7, 32, 47, 761); // 13:02:47 IST
  market.setQaOpenAt(openAt, start);
  try {
    assert.equal(market.clockIst(openAt), '13:02:47');
    const a = market.preopenClock(start);
    assert.equal(a.vclock, '09:00:00'); assert.equal(a.openAtClock, '13:02:47'); assert.equal(a.phase, 'order-entry');
    const mid = market.preopenClock(start + 120e3); // 2 of 3 minutes → 09:10:00
    assert.equal(mid.vclock, '09:10:00'); assert.equal(mid.openAtClock, '13:02:47'); assert.equal(mid.phase, 'discovery');
    const open = market.preopenClock(openAt);
    assert.equal(open.phase, 'open'); assert.equal(open.vclock, '09:15:00'); assert.equal(open.openAtClock, '13:02:47');
    const host = read('src/main/trading/host.js');
    assert.match(host, /clock: market\.preopenClock\(now\(\)\)/);
    assert.match(host, /market\.clockIst\(qaOpenAt\)/);
  } finally { market.setQaOpenAt(0); }
});

test('backup qty: skip below break-even or a configured minimum, with a logged reason; margin scale is not applied to a different symbol', async () => {
  const { PaperBroker: PB } = require('../../src/shared/trading/paperBroker');
  const { Executor } = require('../../src/main/trading/executor');
  const { RiskGuard } = require('../../src/shared/trading/riskGuard');
  const { createDesk } = require('../../src/main/trading/desk');
  const qa = require('../../src/shared/trading/qaFaults');
  market.setQaMarketOpen(true);
  try {
    const guard = new RiskGuard({ maxQty: 5000, maxOrderValue: 5e6, maxOrdersPerDay: 500 });
    const paper = new PB({ faults: (o) => qa.faultFor(o) }); let sc = null;
    const exec = new Executor({ guard, paper, onUpdate: (u, t) => sc.onOrderUpdate(u, u.tag || (t && t.order && t.order.tag)) });
    const desk = createDesk({ exec, guard, paper });
    for (const [k, v] of Object.entries({ SAIL: 164, SBIN: 812.35, TCS: 3120.4, INFY: 1525.3 })) paper.setTick('NSE:' + k, { last_price: v });
    sc = new Q.Scalper({
      place: (o, { exit, role, scalpId, ltp }) => desk.placePaced(o, { source: 'scalp', exit, ltp, meta: { scalpId, role } }),
      cancel: (id) => exec.cancel(id), killed: () => false,
      quote: (ex, sym) => ({ ltp: paper.ltp.get('NSE:' + sym), tickSize: sym === 'SAIL' ? 0.01 : 0.05, lot: 1 }),
      setTimer: (f, ms) => 0,
    });
    // minQty 100: SAIL would fit 50 shares on a ₹25 budget but must be skipped
    const a = sc.add({ entryHow: 'limit', tradingsymbol: 'TCS', tick: 0.1, qty: 25, profit: 0.5, sl: 1, backups: ['SAIL'], failover: { minQty: 100 } });
    await sc.start(a.id); await new Promise((r) => setTimeout(r, 15));
    const v = sc.get(a.id);
    assert.match(v.log.map((l) => l.text).join('\n'), /SAIL skipped: qty \d+ is below your minimum 100 shares/);
    assert.equal(v.switches.length, 0);
    assert.notEqual(v.state, 'inTrade');
  } finally { market.setQaMarketOpen(false); }
});

test('exitOrders: default SL stays tight; cushionTicks places it further from the fill (widens risk)', () => {
  const tight = Q.exitOrders({ exchange: 'NSE', tradingsymbol: 'SAIL', side: 'BUY', qty: 100, fill: 164, profit: 0.5, sl: 0.5, tick: 0.01 });
  assert.equal(tight.target.price, 164.5); assert.equal(tight.stop.trigger_price, 163.5);
  const wide = Q.exitOrders({ exchange: 'NSE', tradingsymbol: 'SAIL', side: 'BUY', qty: 100, fill: 164, profit: 0.5, sl: 0.5, tick: 0.01, cushionTicks: 4 });
  assert.equal(wide.target.price, 164.5); assert.equal(wide.stop.trigger_price, 163.46);
  const sell = Q.exitOrders({ exchange: 'NSE', tradingsymbol: 'SAIL', side: 'SELL', qty: 100, fill: 164, profit: 0.5, sl: 0.5, tick: 0.01, cushionTicks: 4 });
  assert.equal(sell.stop.trigger_price, 164.54);
  const n = F.normCfg({ slCushionTicks: 99, slGraceMs: 99999, minQty: -3 });
  assert.equal(n.slCushionTicks, 20); assert.equal(n.slGraceMs, 5000); assert.equal(n.minQty, 0);
});

test('SL grace: the stop is not sent until slGraceMs after the fill; the target still goes at once', async () => {
  market.setQaMarketOpen(true);
  const timers = [];
  const placed = [];
  const sc = new Q.Scalper({
    now: () => Date.now(), hr: () => Date.now(),
    place: async (o, meta) => { placed.push({ o, meta, at: Date.now() }); const id = 'X' + placed.length; return { ok: true, order_id: id }; },
    cancel: async () => true, quote: () => ({ ltp: 164, bid: 163.99, ask: 164.01, tickSize: 0.01, lot: 1 }),
    setTimer: (f, ms) => { timers.push({ f, ms }); return timers.length; }, killed: () => false, mode: () => 'paper',
  });
  try {
    const s = sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 100, profit: 0.5, sl: 0.5, failover: { slGraceMs: 400, slCushionTicks: 2 } });
    const st = sc.get(s.id);
    sc.beginRound(st, 'BUY', 'jivstest', { order_type: 'LIMIT', price: 164 }, ['test']);
    await sc.onEntryFill(st, { average_price: 164, filled_quantity: 100, order_id: 'E1' }, Date.now());
    const roles = placed.map((p) => p.meta.role);
    assert.ok(roles.includes('target')); assert.ok(!roles.includes('stop'), 'SL waits for the grace timer');
    const g = timers.find((t) => t.ms === 400); assert.ok(g, 'grace timer armed');
    await g.f();
    assert.ok(placed.some((p) => p.meta.role === 'stop'));
    const stop = placed.find((p) => p.meta.role === 'stop').o;
    assert.equal(stop.trigger_price, 163.48); // 164 - 0.50 - 2 ticks
  } finally { market.setQaMarketOpen(false); }
});

test('opening stream: a mid-price rest period does not walk through a ₹0.50 stop; a burst can still reach a ₹0.50 target', () => {
  const tick = 0.01; const anchor = 164;
  // rest / no burst: slow ±0.15 + 0 noise → never ±0.50
  let maxAbs = 0;
  for (let t = 0; t <= 40000; t += 250) {
    const px = stream.pxAt({ anchor, tick, at: t, t0: 0, burst: { dir: 0, amp: 0, started: 0, until: 1e9 }, rand: () => 0.5, noiseTicks: 0 });
    maxAbs = Math.max(maxAbs, Math.abs(px - anchor));
  }
  assert.ok(maxAbs < 0.5, 'rest move ' + maxAbs);
  // burst +0.55 held, no noise
  const up = stream.pxAt({ anchor, tick, at: 200, t0: 0, burst: { dir: 1, amp: 0.55, started: 0, until: 4000 }, rand: () => 0.5, noiseTicks: 0 });
  assert.ok(up - anchor >= 0.5, 'burst reaches the target ' + up);
  // deterministic rand for stepBurst
  const r = (() => { let i = 0; const xs = [0.1, 0.2]; return () => xs[i++ % xs.length]; })();
  const b = stream.stepBurst(null, 0, r, { burstChance: 1, burstAmp: 0.55, burstHoldMs: 4000 });
  assert.equal(b.amp, 0.55); assert.ok(b.dir === 1 || b.dir === -1);
});

test('HUD: login dialog fonts bumped, composer/qty placeholders not clipped, autocomplete themed, no native datalist', () => {
  const hud = read('src/renderer/theme/hud.css'); const css = read('src/renderer/trading/trading.css');
  assert.match(hud, /kite-card input[\s\S]{0,240}font-size: 16px/);
  assert.match(hud, /#input::placeholder/);
  assert.match(hud, /#inputrow[\s\S]{0,200}clip-path: none/);
  assert.match(hud, /qs-in[\s\S]{0,200}clip-path: none/);
  assert.match(css, /\.ac-list/);
  assert.match(css, /qs-in::placeholder/);
});
