'use strict';
// v0.12.0 desktop QA round 1 – regressions for every item in the report.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../../src/shared/trading/profitPlan');
const { Planner, pendingLegs } = require('../../src/shared/trading/planner');
const { Kite } = require('../../src/main/trading/kite');
const { createTrading, parseCandles } = require('../../src/main/trading/host');
const { Store } = require('../../src/main/store');
const { startMockKite, historicalCandles, INSTRUMENTS } = require('../../scripts/mock-kite');
const WB = require('../../src/main/trading/winBounds');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const onTick = (x, t = 0.05) => Math.abs(Math.round(x / t) * t - x) < 1e-6;

// ---------- BLOCKER 1: historical candles ----------
test('B1 mock Kite: /instruments/historical returns the real Kite JSON shape (not the instruments CSV)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivh-'));
  const mk = await startMockKite({ port: 0, wsPort: 0, rtt: [0, 0], dir, seed: false, ticks: false });
  try {
    const k = new Kite({ apiKey: mk.MOCK.apiKey, accessToken: mk.MOCK.accessToken, root: mk.root, ca: mk.ca });
    const infy = INSTRUMENTS.find((i) => i.tradingsymbol === 'INFY');
    const data = await k.historical(infy.instrument_token, 'day', '2026-07-01', '2026-11-19');
    assert.ok(Array.isArray(data.candles) && data.candles.length >= 60, 'enough daily history for levels/ATR');
    for (const c of data.candles.slice(0, 5)) { assert.equal(c.length, 6); assert.match(c[0], /^\d{4}-\d{2}-\d{2}T00:00:00\+0530$/); assert.ok(c[2] >= c[1] && c[2] >= c[4] && c[3] <= c[1] && c[3] <= c[4]); }
    const rows = parseCandles(data); assert.equal(rows.length, data.candles.length); assert.ok(P.levels(rows).atr > 0);
    const m5 = await k.historical(infy.instrument_token, '5minute', '2026-11-19 09:15:00', '2026-11-19 15:30:00'); assert.ok(m5.candles.length > 50);
    k.destroy();
  } finally { await mk.close(); }
});

test('B1 parseCandles: real Kite {candles:[[ts,o,h,l,c,v]]}, bare arrays, objects, epoch; bad rows dropped; sorted', () => {
  const real = { candles: [['2026-11-19T00:00:00+0530', 1500, 1510, 1490, 1505, 12345], ['2026-11-18T00:00:00+0530', 1490, 1502, 1480, 1500, 999], ['bad', 'x'], null] };
  const r = parseCandles(real); assert.equal(r.length, 2); assert.ok(r[0].time < r[1].time, 'sorted ascending');
  assert.deepEqual([r[1].open, r[1].high, r[1].low, r[1].close, r[1].volume], [1500, 1510, 1490, 1505, 12345]);
  assert.equal(new Date(r[1].time * 1000).toISOString(), '2026-11-18T18:30:00.000Z', '+0530 stamps parsed as IST');
  assert.equal(parseCandles(real.candles).length, 2);
  assert.equal(parseCandles([{ date: 1763510400, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 }]).length, 1);
  assert.deepEqual(parseCandles(null), []); assert.deepEqual(parseCandles('date,open\n1,2'), []);
});

test('B1 Kite client: an HTTP 200 that is not JSON says so plainly – never "HTTP 200" as an error', async () => {
  const k = new Kite({ apiKey: 'k', accessToken: 't', transport: async () => ({ status: 200, text: 'instrument_token,exchange_token\n1,2' }) });
  await assert.rejects(k.historical(1, 'day', 'a', 'b'), (e) => /unexpected reply/.test(e.message) && !/HTTP 200/.test(e.message));
  const ok = new Kite({ apiKey: 'k', accessToken: 't', transport: async () => ({ status: 200, text: JSON.stringify({ status: 'success', data: { candles: [['2026-11-19T00:00:00+0530', 1, 2, 0.5, 1.5, 10]] } }) }) });
  assert.equal(parseCandles(await ok.historical(1, 'day', 'a', 'b')).length, 1);
});

test('B1 mock candles end at the LTP, on tick, weekdays only', () => {
  const i = INSTRUMENTS.find((x) => x.tradingsymbol === 'SBIN');
  const c = historicalCandles(i, 'day', '2026-08-01', '2026-11-19', 812.35);
  assert.ok(c.length > 60); assert.equal(c[c.length - 1][4], 812.35);
  for (const x of c) { assert.ok(onTick(x[4], i.tick_size)); const d = new Date(x[0].replace('+0530', '+05:30')); assert.ok(![0, 6].includes(new Date(d.getTime() + 5.5 * 3600e3).getUTCDay())); }
});

// ---------- BLOCKER 2: no literal null / undefined in the DOM ----------
test('B2 renderer: DOM insert methods drop null/undefined/false (no literal "null" in Plan results or Positions)', () => {
  const ui = read('src/renderer/trading/ui.js');
  for (const m of ['append', 'prepend', 'replaceChildren', 'before', 'after', 'replaceWith']) assert.ok(ui.includes(`'${m}'`), m);
  assert.match(ui, /__jivSafe/);
  // run the guard against a tiny fake DOM
  const calls = []; class El { } for (const m of ['append', 'prepend', 'replaceChildren', 'before', 'after', 'replaceWith']) El.prototype[m] = function (...a) { calls.push(a); };
  const src = ui.slice(ui.indexOf('/* v0.12 QA null guard */'), ui.indexOf('/* end null guard */'));
  assert.ok(src.length > 50, 'guard block is delimited');
  new Function('Element', 'DocumentFragment', src)(El, class { });
  new El().replaceChildren('a', null, undefined, false, ['b', null]);
  assert.deepEqual(calls.pop(), ['a', 'b']);
});

// ---------- BLOCKER 3: Add SL / Add target, linked OCO ----------
const INST = [{ instrument_token: 408065, exchange: 'NSE', tradingsymbol: 'INFY', tick_size: 0.05, lot_size: 1, last_price: 1500 }, { instrument_token: 779521, exchange: 'NSE', tradingsymbol: 'SBIN', tick_size: 0.05, lot_size: 1, last_price: 812.35 }];
function host() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivr1-')); const store = new Store(dir, null);
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: function () {}, session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {};
  try { const t = createTrading({ store, isPackaged: false, electron, userData: dir, providers: {}, activeProvider: () => null, aiAssisted: () => false }); t._internals.useInstruments(INST); return t; } finally { console.warn = warn; }
}

test('B3 defaultExit: SL 1.2×ATR (or 1%) past the worse of avg/LTP; target at R:R, always beyond the LTP; on tick', () => {
  assert.equal(P.defaultExit({ side: 'long', leg: 'sl', avg: 1500, ltp: 1510, atr: 20, tick: 0.05 }), 1476);
  assert.equal(P.defaultExit({ side: 'long', leg: 'target', avg: 1500, ltp: 1510, atr: 20, tick: 0.05, rr: 2 }), 1548);
  assert.equal(P.defaultExit({ side: 'long', leg: 'sl', avg: 1500, ltp: 1500, tick: 0.05 }), 1485, '1% without ATR');
  assert.equal(P.defaultExit({ side: 'short', leg: 'sl', avg: 3500, ltp: 3490, atr: 30, tick: 0.1 }), 3536);
  const t = P.defaultExit({ side: 'short', leg: 'target', avg: 3500, ltp: 3400, atr: 30, tick: 0.1, rr: 2 }); assert.ok(t < 3400 && onTick(t, 0.1), String(t));
  const up = P.defaultExit({ side: 'long', leg: 'target', avg: 100, ltp: 150, atr: 2, tick: 0.05 }); assert.ok(up > 150);
});

test('B3 host addExit (PAPER): Add SL then Add target → both orders placed, linked; target −/+ works; one fills → other cancelled', async () => {
  const t = host(); const { paper } = t._internals; t._internals.guard.limits.marketHoursOnly = false; // the test runs at any hour
  paper.setTick('NSE:INFY', { last_price: 1500 });
  paper.place({ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'BUY', quantity: 10, order_type: 'MARKET', product: 'CNC' });
  await assert.rejects(t.H.addExit({ tradingsymbol: 'INFY', product: 'CNC', leg: 'sl', isTrusted: true }), /real click/);
  t._internals.lastInput.trading = Date.now();
  let legs = await t.H.exitLegs(); assert.deepEqual(legs['NSE:INFY:CNC:SELL'] || {}, {});
  const sl = await t.H.addExit({ tradingsymbol: 'INFY', product: 'CNC', leg: 'sl', isTrusted: true });
  assert.ok(sl.price < 1500 && onTick(sl.price)); assert.equal(sl.linked, null);
  const tg = await t.H.addExit({ tradingsymbol: 'INFY', product: 'CNC', leg: 'target', isTrusted: true });
  assert.ok(tg.price > 1500 && onTick(tg.price)); assert.equal(tg.linked, String(sl.order_id));
  legs = await t.H.exitLegs(); assert.equal(legs['NSE:INFY:CNC:SELL'].sl, sl.price); assert.equal(legs['NSE:INFY:CNC:SELL'].target, tg.price);
  await assert.rejects(t.H.addExit({ tradingsymbol: 'INFY', product: 'CNC', leg: 'sl', isTrusted: true }), /already has a stop-loss/);
  const pace = () => new Promise((r) => setTimeout(r, 1100)); await pace(); // SEBI/Jiv order pacing stays on
  const m = await t.H.adjustExit({ tradingsymbol: 'INFY', product: 'CNC', leg: 'target', ticks: 1, isTrusted: true });
  assert.equal(m.to, Math.round((tg.price + 0.05) * 100) / 100);
  await pace(); const m2 = await t.H.adjustExit({ tradingsymbol: 'INFY', product: 'CNC', leg: 'target', ticks: -2, isTrusted: true }); assert.equal(m2.to, Math.round((tg.price - 0.05) * 100) / 100);
  assert.equal(t._internals.S.ocoLinks[String(tg.order_id)], String(sl.order_id));
  await t._internals.ocoOnUpdate({ order_id: tg.order_id, status: 'COMPLETE', tradingsymbol: 'INFY' });
  const slNow = paper.orders().find((o) => String(o.order_id) === String(sl.order_id)); assert.equal(slNow.status, 'CANCELLED');
  assert.deepEqual(t._internals.S.ocoLinks, {});
});

test('B3 Positions UI: missing legs show "+ Add SL" / "+ Add target"; set legs show −/+', () => {
  const s = read('src/renderer/trading/trading.js');
  assert.match(s, /T\.invoke\('addExit'/); assert.match(s, /'\+ Add SL' : '\+ Add target'/); assert.match(s, /adj\(e, p, \{ leg, ticks: 1 \}\)/);
  assert.doesNotMatch(s, /r\.legs\.replaceChildren\(nud/);
});

// ---------- 4: risk per trade > per day ----------
test('4 max risk per trade above max risk per day → clamped with a clear note (and a live warning in the form)', () => {
  const { o } = P.normalise({ profit: 500, capital: 1e5, maxRiskTrade: 900, maxRiskDay: 400 });
  assert.equal(o.maxRiskTrade, 400); assert.equal(o.riskClamped, 900);
  const lv = { atr: 10, support: 1480, resistance: 1530, close: 1500, gapPct: 0, volRatio: 1 };
  const p = P.plan([{ symbol: 'AAA', lv, bias: 'Bullish', confidence: 60 }], { profit: 500, capital: 1e6, maxRiskTrade: 900, maxRiskDay: 400 });
  assert.ok(p.notes.some((n) => /per trade \(₹900\.00\) was above max risk per day \(₹400\.00\).*capped at ₹400\.00/.test(n)), p.notes.join(' | '));
  assert.match(read('src/renderer/trading/plan.js'), /is above max risk per day/);
});

// ---------- 5: profit calculator wording ----------
test('5 calculator: "after charges" + gross; capped size → one line + a why expander; product remembered', () => {
  const r = P.calc({ side: 'BUY', entry: 1500, stop: 1485, profit: 5000, maxRisk: 500, product: 'MIS' });
  assert.match(r.text, /target ≈ ₹[\d,]+\.\d\d after charges \(₹[\d,]+\.\d\d gross\)/); assert.ok(r.grossAtTarget > r.profitAtTarget);
  assert.ok(!r.text.includes('\n') && r.text.length < 160, r.text); assert.match(r.why, /needs \d+ shares/);
  const ok = P.calc({ side: 'BUY', entry: 1500, stop: 1485, profit: 400, product: 'MIS' }); assert.equal(ok.why, null);
  const s = read('src/renderer/trading/trading.js');
  assert.match(s, /r\.why \? h\('details'/); assert.match(s, /jiv\.trade\.lastProduct/); assert.match(s, /preset\.product \|\| \(\['MIS', 'CNC'\]\.includes\(lastProd\)/);
  assert.match(read('src/renderer/trading/plan.js'), /product: c\.product|product: 'MIS'|preset|openOrder/);
});

// ---------- 6: pending child legs ----------
test('6 pendingLegs: a plan waiting for its entry lists its SL/target as "waits for entry fill"; gone once protected', () => {
  const pl = new Planner({ now: () => Date.UTC(2026, 10, 18, 5, 30) });
  const p = pl.create(P.toPlannerInput({ symbol: 'SBIN', exchange: 'NSE', instrument_token: 779521, side: 'BUY', qty: 40, product: 'MIS', tick: 0.05, entry: 812.35, stop: 806.1, target: 824.85 }));
  pl.arm(p.id);
  let b = pendingLegs(pl.list()); assert.equal(b.length, 1); assert.equal(b[0].entryOrderId, null); assert.equal(b[0].state, 'armed');
  assert.deepEqual(b[0].legs.map((l) => [l.role, l.order_type, l.transaction_type, l.quantity]), [['sl', 'SL-M', 'SELL', 40], ['target', 'LIMIT', 'SELL', 40]]);
  assert.equal(b[0].status, 'waits for entry fill');
  pl.onTick({ instrument_token: 779521, last_price: 812.4 }); pl.onPlaced(p.id, 'entry', 'E9');
  b = pendingLegs(pl.list()); assert.equal(b[0].entryOrderId, 'E9');
  pl.onOrderUpdate({ order_id: 'E9', status: 'COMPLETE', filled_quantity: 40, average_price: 812.35 }); pl.onPlaced(p.id, 'sl', 'S'); pl.onPlaced(p.id, 'target', 'G');
  assert.equal(pendingLegs(pl.list()).length, 0);
  const s = read('src/renderer/trading/trading.js'); assert.match(s, /T\.invoke\('pendingLegs'\)/); assert.match(s, /h\('tr', \{ class: 'child' \}/); assert.match(s, /waits for 09:15/);
});

// ---------- 7: tab badge / titles ----------
test('7 Plan tomorrow badge keeps its width at 0 (hidden, not removed) and counts plans; titles unified', () => {
  const s = read('src/renderer/trading/trading.js'); const css = read('src/renderer/trading/trading.css');
  assert.match(s, /id === 'tomorrow' \? tabBadge\(/); assert.match(s, /'badgeN' \+ \(Number\(n\) > 0 \? '' : ' zero'\)/);
  assert.match(css, /\.badgeN\.zero \{ visibility:hidden; \}/); assert.match(css, /\.badgeN \{ display:inline-block; min-width:18px/);
  assert.match(read('src/renderer/trading/plan.js'), /card\(\['🎯 Plan tomorrow',/); assert.match(s, /card\(\['Plan tomorrow',/);
  assert.doesNotMatch(s, /'font-size:18px' \}, 'Tomorrow'\)/);
});

// ---------- 8: price inputs, flash, focus block ----------
test('8 price inputs: 2 decimals on the tick; lighter flash; no ring around the empty watchlist area', () => {
  const ui = read('src/renderer/trading/ui.js');
  const fmt = new Function(`${ui.match(/const fmtPx = [^\n]+/)[0]}; return fmtPx;`)();
  assert.equal(fmt(1500, 0.05), '1500.00'); assert.equal(fmt(812.3333, 0.05), '812.35'); assert.equal(fmt(3500.04, 0.1), '3500.00'); assert.equal(fmt('', 0.05), ''); assert.equal(fmt(null), '');
  assert.match(read('src/renderer/trading/trading.js'), /J\.priceInput\(preset\.price/); assert.match(read('src/renderer/trading/fast.js'), /J\.priceInput\(o\.price/);
  assert.match(ui, /rgba\(20,160,107,\.12\)/); assert.doesNotMatch(ui, /rgba\(20,160,107,\.35\)/);
  assert.doesNotMatch(read('src/renderer/trading/trading.css'), /\.wl-list:focus-visible \{ box-shadow:inset var\(--ring\); \}/);
});

// ---------- 9: watchlist populates on state change; dashboard loading ----------
test('9 watchlist redraws whenever its contents change; seed pushes a refresh; dashboard shows loading, not "0 open positions"', () => {
  const s = read('src/renderer/trading/trading.js');
  assert.match(s, /if \(wlSig\(s\) !== before\) \{ renderWlTabs\(\); drawWl\(\);/); assert.doesNotMatch(s, /if \(!prevWl\) \{ renderWlTabs\(\); drawWl\(\); \}/);
  assert.match(s, /loadingPos \? 'loading positions…'/);
  const h = read('src/main/trading/host.js'); assert.match(h, /push\('trd:order', \{ seed: true \}\)/); assert.match(h, /ready: \{ instruments:/);
  assert.match(h, /\['RELIANCE', 'HDFCBANK', 'BHARTIARTL'(, 'SAIL')?\]/);
});

// ---------- 10: window placement ----------
test('10 Trade window: first open maximized; remembered size/position restored; off-screen → maximized', () => {
  const D = [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
  assert.deepEqual(WB.placement(null, D).maximize, true);
  assert.deepEqual(WB.placement({ x: 100, y: 50, width: 1300, height: 800, maximized: false }, D), { bounds: { x: 100, y: 50, width: 1300, height: 800 }, maximize: false });
  assert.equal(WB.placement({ x: 100, y: 50, width: 1300, height: 800, maximized: true }, D).maximize, true);
  assert.equal(WB.placement({ x: 5000, y: 50, width: 1300, height: 800 }, D).maximize, true, 'monitor gone');
  assert.equal(WB.placement({ x: 10, y: 10, width: 500, height: 400 }, D).bounds.width, WB.MIN_W);
  const w = { isMaximized: () => true, isFullScreen: () => false, getNormalBounds: () => ({ x: 1, y: 2, width: 1200, height: 700 }), getBounds: () => ({}) };
  assert.deepEqual(WB.snapshot(w), { x: 1, y: 2, width: 1200, height: 700, maximized: true });
  const h = read('src/main/trading/host.js'); assert.match(h, /winBounds\.placement\(S\.winBounds/); assert.match(h, /S\.winBounds = winBounds\.snapshot\(twin\)/);
});

// ---------- 11: dark contrast ----------
test('11 dark theme: text tokens reach WCAG AA (4.5:1) on panel and panel2', () => {
  const css = read('src/renderer/trading/trading.css'); const vars = {};
  for (const m of css.matchAll(/body\.dark \{([^}]*)\}/g)) for (const d of m[1].matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)) vars[d[1]] = d[2];
  const L = (hx) => { const c = [1, 3, 5].map((i) => parseInt(hx.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const x = L(a); const y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  for (const fg of ['text', 'strong', 'mut', 'acc', 'up', 'dn', 'warn']) for (const bg of ['panel', 'panel2']) assert.ok(ratio(vars[fg], vars[bg]) >= 4.5, `${fg} on ${bg}: ${ratio(vars[fg], vars[bg]).toFixed(2)}`);
});
