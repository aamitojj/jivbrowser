'use strict';
// v0.12.0 "Plan tomorrow for a profit target", order-window Profit calculator, SL/target nudges, GTT payloads, OCO.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../../src/shared/trading/profitPlan');
const { legNet } = require('../../src/shared/trading/advisor');
const { aiTextIsSafe } = require('../../src/shared/trading/advisor');
const { Planner } = require('../../src/shared/trading/planner');
const { gttOco } = require('../../src/main/trading/kite');
const { createTrading } = require('../../src/main/trading/host');
const { Store } = require('../../src/main/store');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const onTick = (x, t = 0.05) => Math.abs(Math.round(x / t) * t - x) < 1e-6;
const OPEN = Date.UTC(2026, 10, 18, 5, 30); // Wed 11:00 IST

function candles(n = 80, start = 100, drift = 0.3) {
  const c = []; let p = start; for (let i = 0; i < n; i++) { p += Math.sin(i / 4) * 1.5 + drift; c.push({ date: i, open: p - 0.5, high: p + 1.5, low: p - 1.5, close: p, volume: 100000 + i * 1000 }); } return c;
}

test('roundTick / roundLot: ticks and lots, no float noise', () => {
  assert.equal(P.roundTick(101.234, 0.05), 101.25); assert.equal(P.roundTick(101.234, 0.05, 'down'), 101.2); assert.equal(P.roundTick(101.201, 0.05, 'up'), 101.25);
  assert.equal(P.roundTick(0.1 + 0.2, 0.05), 0.3); assert.equal(P.roundTick(2500.3, 1, 'up'), 2501);
  assert.equal(P.roundLot(149, 50, 'down'), 100); assert.equal(P.roundLot(101, 50, 'up'), 150); assert.equal(P.roundLot(7, 1), 7);
});

test('levels: ATR, nearest swing support below / resistance above, gap and volume ratio', () => {
  const lv = P.levels(candles());
  assert.ok(lv.atr > 0); assert.ok(lv.support < lv.close && lv.close < lv.resistance, JSON.stringify(lv));
  assert.equal(typeof lv.gapPct, 'number'); assert.ok(lv.volRatio > 0.9 && lv.volRatio < 1.2);
  assert.equal(P.levels([]), null);
});

test('size: quantity makes the profit AFTER charges; whole lots; never above max risk or capital', () => {
  const s = P.size({ side: 'BUY', entry: 1500, stop: 1470, target: 1560, product: 'MIS', profit: 1000, capital: 200000, maxRisk: 1000 });
  assert.equal(s.meetsGoal, true); assert.ok(s.profitAtTarget >= 1000);
  const one = legNet({ side: 'BUY', qty: s.qty - 1, entry: 1500, exitPx: 1560, product: 'MIS' }).net; assert.ok(one < 1000, 'the smallest such qty');
  assert.ok(s.lossAtStop <= 1000); assert.equal(s.rr, 2); assert.equal(s.margin, s.qty * 1500 * 0.2);
  // lots: F&O-style lot of 50
  const l = P.size({ side: 'SELL', entry: 200, stop: 204, target: 192, lot: 50, product: 'MIS', profit: 900, capital: 1e6, maxRisk: 5000 });
  assert.equal(l.qty % 50, 0); assert.ok(l.profitAtTarget >= 900);
  // risk cap: sized DOWN, says so, risk never exceeded
  const r = P.size({ side: 'BUY', entry: 1500, stop: 1470, target: 1560, product: 'MIS', profit: 3000, capital: 1e6, maxRisk: 600 });
  assert.equal(r.meetsGoal, false); assert.equal(r.limitedBy, 'risk'); assert.ok(r.lossAtStop <= 600, `${r.lossAtStop}`); assert.ok(r.needRisk > 600);
  assert.ok(legNet({ side: 'BUY', qty: r.qty + 1, entry: 1500, exitPx: 1470, product: 'MIS' }).net < -600, 'one more share would break the risk cap');
  assert.match(P.explainSize(r, { profit: 3000, maxRisk: 600, capital: 1e6 }), /^Capped at \d+ by your max risk: target ≈ ₹[\d,]+\.\d\d after charges \(₹[\d,]+\.\d\d gross\)/);
  assert.match(P.explainWhy(r, { profit: 3000, maxRisk: 600, capital: 1e6 }), /sized the trade down instead of raising your risk/);
  // capital cap (CNC = full value)
  const c = P.size({ side: 'BUY', entry: 1500, stop: 1470, target: 1560, product: 'CNC', profit: 5000, capital: 30000, maxRisk: 1e6 });
  assert.equal(c.qty, 20); assert.equal(c.limitedBy, 'capital');
  // one share already over the risk → not tradable
  const z = P.size({ side: 'BUY', entry: 1500, stop: 1400, target: 1700, product: 'MIS', profit: 500, capital: 1e6, maxRisk: 50 }); assert.equal(z.qty, 0);
  assert.match(P.explainSize(z, { profit: 500, maxRisk: 50, capital: 1e6 }), /Not tradable/);
});

test('bracket: stop at a swing level or ATR, target ≥ min R:R after tick rounding, all on tick', () => {
  for (const [side, minRR] of [['BUY', 2], ['SELL', 2], ['BUY', 3], ['SELL', 1.5]]) {
    const lv = { atr: 7.3, support: 1490.12, resistance: 1513.4 };
    const b = P.bracket({ side, entry: 1500.05, lv, tick: 0.05, minRR });
    assert.ok(onTick(b.stop) && onTick(b.target), JSON.stringify(b));
    const rr = Math.abs(b.target - 1500.05) / Math.abs(1500.05 - b.stop); assert.ok(rr >= minRR - 1e-9, `${side} rr ${rr}`);
    if (side === 'BUY') assert.ok(b.stop < 1500.05 && b.target > 1500.05); else assert.ok(b.stop > 1500.05 && b.target < 1500.05);
  }
  const sw = P.bracket({ side: 'BUY', entry: 1500, lv: { atr: 10, support: 1490 }, tick: 0.05 }); assert.equal(sw.stop, 1489); assert.match(sw.why[0], /swing low/);
  const at = P.bracket({ side: 'BUY', entry: 1500, lv: { atr: 10, support: 1400 }, tick: 0.05 }); assert.equal(at.stop, 1488); assert.match(at.why[0], /ATR/);
});

test('plan: direction rules (CNC never shorts, sentiment can veto), day plan within max risk/day, honest notes, ranking', () => {
  const lv = P.levels(candles());
  const rows = [
    { symbol: 'AAA', lv, bias: 'Bullish', confidence: 60 }, { symbol: 'BBB', lv, bias: 'Bearish', confidence: 70 },
    { symbol: 'CCC', lv, setup: { direction: 'BUY', confidence: 80 }, sentiment: { score: -0.6 } }, { symbol: 'DDD', lv, bias: 'Neutral' }, { symbol: 'EEE', lv: null, bias: 'Bullish' },
  ];
  const cnc = P.plan(rows, { profit: 500, capital: 500000, maxRiskTrade: 800, maxRiskDay: 900, product: 'CNC' });
  assert.deepEqual(cnc.candidates.map((c) => c.symbol), ['AAA']); assert.ok(cnc.skipped.some((s) => s.symbol === 'BBB' && /MIS/.test(s.reason)));
  assert.ok(cnc.skipped.some((s) => s.symbol === 'CCC' && /sentiment disagrees/.test(s.reason)));
  const mis = P.plan(rows, { profit: 500, capital: 500000, maxRiskTrade: 800, maxRiskDay: 400, product: 'MIS' });
  assert.deepEqual(mis.candidates.map((c) => c.symbol).sort(), ['AAA', 'BBB']);
  assert.ok(mis.day.riskUsed <= 400); assert.equal(mis.day.picked.length, 1, 'two trades would exceed ₹400 at the stops');
  for (const c of mis.candidates) { assert.ok(c.lossAtStop <= 400, 'per-trade risk ≤ min(trade, day)'); assert.ok(onTick(c.entry) && onTick(c.stop) && onTick(c.target)); assert.match(c.sizing, /shares: target ≈ ₹[\d,]+\.\d\d after charges/); }
  assert.equal(mis.candidates[0].confidence >= mis.candidates[1].confidence, true, 'both reach the goal → higher confidence first');
  const hard = P.plan(rows, { profit: 50000, capital: 500000, maxRiskTrade: 300, product: 'MIS' });
  assert.ok(hard.notes.some((n) => /won't raise your risk/.test(n))); assert.ok(hard.candidates.every((c) => !c.meetsGoal && c.lossAtStop <= 300));
  assert.equal(P.plan(rows, { profit: 0 }).ok, false);
  // Jiv's own limits are hard caps: max order value / max qty / daily loss
  const lim = P.plan(rows, { profit: 5000, capital: 1e6, maxRiskTrade: 5000, maxRiskDay: 9000, product: 'MIS', limits: { maxOrderValue: 25000, maxQty: 100, maxDailyLoss: 2000 } });
  for (const c of lim.candidates) { assert.ok(c.qty * c.entry <= 25000 && c.qty <= 100); assert.equal(c.limitedBy, 'limits'); assert.match(c.sizing, /Jiv order limits/); }
  assert.equal(lim.inputs.maxRiskDay, 2000); assert.ok(lim.notes.some((x) => /daily loss limit/.test(x))); assert.ok(lim.notes.some((x) => /Settings ▸ Limits/.test(x)));
  assert.match(mis.disclaimer, /not investment advice/i); assert.match(mis.disclaimer, /NOT guaranteed/);
});

test('calc (order-window Profit calculator): uses your stop, else ATR, else 1%; SELL mirrored', () => {
  const a = P.calc({ side: 'BUY', entry: 1500, stop: 1485, profit: 1000, rr: 2, product: 'MIS' }); assert.equal(a.basis, 'your stop-loss'); assert.equal(a.stop, 1485); assert.ok(a.target >= 1530, 'price 2:1 or wider'); assert.ok(a.profitAtTarget >= 2 * a.lossAtStop - 1e-6, 'net R:R ≥ 2 after charges'); assert.ok(a.profitAtTarget >= 1000);
  const b = P.calc({ side: 'BUY', entry: 1500, profit: 1000, atr: 25 }); assert.equal(b.stop, 1470); assert.ok(b.target >= 1560 && b.profitAtTarget >= 2 * b.lossAtStop - 1e-6); assert.match(b.basis, /ATR/);
  const c = P.calc({ side: 'SELL', entry: 1000, profit: 600 }); assert.equal(c.stop, 1010); assert.ok(c.target <= 980 && c.profitAtTarget >= 2 * c.lossAtStop - 1e-6); assert.match(c.basis, /1%/);
  const d = P.calc({ side: 'BUY', entry: 1500, stop: 1510, profit: 1000, atr: 25 }); assert.match(d.basis, /ATR/, 'a stop on the wrong side is ignored');
  const e = P.calc({ side: 'BUY', entry: 1500, stop: 1485, profit: 5000, maxRisk: 500 }); assert.equal(e.meetsGoal, false); assert.ok(e.lossAtStop <= 500);
  assert.equal(P.calc({ entry: 0, profit: 1 }).ok, false);
});

test('nudge / SL → cost: one tick at a time, never past the price, cost only when in profit', () => {
  assert.equal(P.nudge({ side: 'long', leg: 'sl', price: 1480, ticks: 1, tick: 0.05, ltp: 1500 }), 1480.05);
  assert.equal(P.nudge({ side: 'long', leg: 'target', price: 1530, ticks: -2, tick: 0.05, ltp: 1500 }), 1529.9);
  assert.throws(() => P.nudge({ side: 'long', leg: 'sl', price: 1499.95, ticks: 1, tick: 0.05, ltp: 1500 }), /below the last price/);
  assert.throws(() => P.nudge({ side: 'short', leg: 'target', price: 1480.05, ticks: 1, tick: 0.05, ltp: 1480 }), /below the last price/);
  assert.equal(P.slToCost({ side: 'long', avg: 1500.02, ltp: 1510, tick: 0.05 }), 1500.05);
  assert.equal(P.slToCost({ side: 'short', avg: 1500.02, ltp: 1490, tick: 0.05 }), 1500);
  assert.throws(() => P.slToCost({ side: 'long', avg: 1500, ltp: 1499 }), /not above your cost/);
});

test('AI ranking only reorders known symbols; notes with invented numbers dropped; bad reply → rules', () => {
  const lv = P.levels(candles()); const p = P.plan([{ symbol: 'AAA', lv, bias: 'Bullish', confidence: 50 }, { symbol: 'BBB', lv, bias: 'Bullish', confidence: 70 }], { profit: 300, capital: 1e6, maxRiskTrade: 1000, maxRiskDay: 5000 });
  assert.equal(p.candidates[0].symbol, 'BBB');
  const reply = JSON.stringify({ order: ['ZZZ', 'AAA', 'BBB'], notes: { AAA: `Cleaner trend with the stop under the swing low at ${p.candidates[1].stop}.`, BBB: 'Will surely hit 99999 tomorrow, guaranteed profit.' }, summary: 'AAA looks cleaner than BBB on these levels.' });
  const a = P.applyAi(p, 'sure: ' + reply, { isSafe: aiTextIsSafe });
  assert.equal(a.ranking, 'ai'); assert.deepEqual(a.candidates.map((c) => c.symbol), ['AAA', 'BBB']);
  assert.ok(a.candidates[0].aiNote); assert.equal(a.candidates[1].aiNote, null); assert.equal(a.candidates[0].qty, p.candidates[1].qty, 'numbers unchanged');
  assert.equal(P.applyAi(p, 'no json here').ranking, 'rules');
  const pay = JSON.stringify(P.aiPayload(p)); assert.doesNotMatch(pay, /apiKey|secret|token/i);
});

test('GTT OCO payload: CNC plan → two-leg GTT with tick-valid limits on the right side', () => {
  const g = gttOco({ exchange: 'NSE', tradingsymbol: 'INFY', ltp: 1500, qty: 7, product: 'CNC', side: 'BUY', target: 1561.3, stop: 1471.1, tick: 0.05 });
  assert.equal(g.type, 'two-leg'); assert.deepEqual(g.condition.trigger_values, [1471.1, 1561.3]);
  for (const o of g.orders) { assert.equal(o.transaction_type, 'SELL'); assert.equal(o.quantity, 7); assert.equal(o.product, 'CNC'); assert.ok(onTick(o.price), String(o.price)); }
  assert.ok(g.orders[0].price <= 1471.1 && g.orders[1].price <= 1561.3, 'SELL limits at/below their triggers so they fill');
  const s = gttOco({ exchange: 'NFO', tradingsymbol: 'X', ltp: 100, qty: 50, product: 'NRML', side: 'SELL', target: 90.02, stop: 104.97, tick: 0.05 });
  for (const o of s.orders) { assert.equal(o.transaction_type, 'BUY'); assert.ok(onTick(o.price)); }
  assert.ok(s.orders[1].price >= 104.97);
  // the Planner passes the instrument tick from a profit-plan candidate
  const pl = new Planner({ now: () => OPEN }); const c = { symbol: 'INFY', exchange: 'NSE', instrument_token: 408065, side: 'BUY', qty: 7, product: 'CNC', tick: 0.05, entry: 1500, stop: 1471.1, target: 1561.3 };
  const p = pl.create(P.toPlannerInput(c)); assert.equal(p.mode, 'server');
  const acts = pl.arm(p.id); assert.equal(acts[0].role, 'entry'); pl.onPlaced(p.id, 'entry', 'E1');
  const a2 = pl.onOrderUpdate({ order_id: 'E1', status: 'COMPLETE', filled_quantity: 7, average_price: 1500 });
  assert.equal(a2[0].op, 'gtt'); assert.equal(a2[0].params.tick, 0.05); assert.equal(a2[0].params.qty, 7); assert.equal(a2[0].params.stop, 1471.1);
});

test('MIS bracket OCO: entry → SL-M + LIMIT target after the fill; one fills → the other is cancelled', () => {
  for (const winner of ['target', 'sl']) {
    let t = OPEN; const pl = new Planner({ now: () => t });
    const c = { symbol: 'SBIN', exchange: 'NSE', instrument_token: 779521, side: 'BUY', qty: 40, product: 'MIS', tick: 0.05, entry: 812.35, stop: 806.1, target: 824.85 };
    const p = pl.create(P.toPlannerInput(c)); assert.equal(p.mode, 'local'); assert.deepEqual(pl.arm(p.id), []); assert.equal(p.state, 'armed');
    const e = pl.onTick({ instrument_token: 779521, last_price: 812.4 }); assert.equal(e.length, 1); assert.equal(e[0].order.order_type, 'LIMIT'); assert.equal(e[0].order.price, 812.35);
    pl.onPlaced(p.id, 'entry', 'E'); const prot = pl.onOrderUpdate({ order_id: 'E', status: 'COMPLETE', filled_quantity: 40, average_price: 812.35 });
    assert.deepEqual(prot.map((a) => [a.role, a.order.order_type, a.order.transaction_type, a.order.quantity]), [['sl', 'SL-M', 'SELL', 40], ['target', 'LIMIT', 'SELL', 40]]);
    assert.equal(prot[0].order.trigger_price, 806.1); assert.equal(prot[1].order.price, 824.85);
    pl.onPlaced(p.id, 'sl', 'S'); pl.onPlaced(p.id, 'target', 'G'); assert.equal(p.state, 'protected');
    const done = pl.onOrderUpdate({ order_id: winner === 'target' ? 'G' : 'S', status: 'COMPLETE', filled_quantity: 40, average_price: 820 });
    assert.deepEqual(done, [{ op: 'cancel', role: winner === 'target' ? 'sl' : 'target', orderId: winner === 'target' ? 'S' : 'G', plan: p.id }]);
    assert.equal(p.state, 'done'); assert.equal(p.outcome, winner === 'target' ? 'target' : 'stop');
  }
});

// ---------- host (PAPER path) ----------
const INST = [
  { instrument_token: 408065, exchange: 'NSE', tradingsymbol: 'INFY', tick_size: 0.05, lot_size: 1, last_price: 1500 },
  { instrument_token: 779521, exchange: 'NSE', tradingsymbol: 'SBIN', tick_size: 0.05, lot_size: 1, last_price: 812.35 },
];
function host({ aiAssisted, seedTomorrow } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv012-')); const store = new Store(dir, null);
  if (seedTomorrow) store.writeJson('trading.json', { tomorrow: seedTomorrow, disclaimerAccepted: true });
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: function () {}, session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {};
  try { const t = createTrading({ store, isPackaged: false, electron, userData: dir, providers: {}, activeProvider: () => null, aiAssisted }); t._internals.useInstruments(INST); return t; } finally { console.warn = warn; }
}

test('host: Normal mode / no AI → rule-based plan + calculator only; prefs remembered', async () => {
  const lv = P.levels(candles(80, 1450, 0.6));
  const t = host({ aiAssisted: () => false, seedTomorrow: { at: 1, forDate: '2026-11-21', rows: [{ symbol: 'INFY', exchange: 'NSE', instrument_token: 408065, lv, bias: 'Bullish', confidence: 55, tick_size: 0.05, lot_size: 1 }], cues: null } });
  const p = await t.H.profitPlan({ profit: 700, capital: 300000, maxRiskTrade: 900, maxRiskDay: 900, product: 'MIS', includeScanner: false });
  assert.equal(p.ok, true); assert.equal(p.ranking, 'rules'); assert.equal(p.aiError, undefined); assert.equal(p.candidates[0].symbol, 'INFY');
  assert.equal(t.H.profitPrefs().profit, 700); assert.equal(t.H.profitPrefs().includeScanner, false);
});

test('host: Place plan (PAPER) arms a local OCO bracket; ⏰ queue holds the entry until the next 09:15; needs a real click', async () => {
  const t = host(); const { planner } = t._internals; const lv = P.levels(candles(80, 1450, 0.6));
  const c = P.candidate({ symbol: 'INFY', exchange: 'NSE', instrument_token: 408065, lv, bias: 'Bullish', confidence: 60, tick_size: 0.05 }, P.normalise({ profit: 150, capital: 300000, maxRiskTrade: 900, maxRiskDay: 2000, limits: t._internals.guard.limits }).o);
  assert.ok(c.qty * c.entry <= t._internals.guard.limits.maxOrderValue);
  assert.ok(c.qty > 0);
  t._internals.setProfitPlan({ at: Date.now(), candidates: [{ ...c, inDayPlan: true }], inputs: {} });
  await assert.rejects(t.H.profitPlace({ symbols: ['INFY'], isTrusted: true }), /real click/);
  t._internals.lastInput.trading = Date.now();
  const r = await t.H.profitPlace({ symbols: ['INFY'], isTrusted: true }); assert.equal(r[0].ok, true, r[0].error);
  const p = planner.get(r[0].id); assert.equal(p.state, 'armed'); assert.equal(p.mode, 'local'); assert.equal(p.qty, c.qty);
  assert.equal(p.prebuilt.sl.order_type, 'SL-M'); assert.equal(p.prebuilt.sl.trigger_price, c.stop); assert.equal(p.prebuilt.target.price, c.target);
  const d = await t.H.profitPlace({ all: true, queue: true, isTrusted: true }); assert.equal(d[0].dup, true, 'already sent → not sent twice');
  const q = await t.H.profitPlace({ all: true, queue: true, replace: true, isTrusted: true }); const pq = planner.get(q[0].id);
  assert.ok(pq.notBefore > Date.now()); assert.equal(new Date(pq.notBefore).toISOString().slice(11, 16), '03:45', '09:15 IST');
});

test('host: −/+ tick and SL → cost move the PAPER stop-loss order of a position', async () => {
  const t = host(); const { paper } = t._internals; t._internals.lastInput.trading = Date.now();
  paper.setTick('NSE:INFY', { last_price: 1500 });
  paper.place({ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'BUY', quantity: 5, order_type: 'MARKET', product: 'MIS' });
  const sl = paper.place({ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'SELL', quantity: 5, order_type: 'SL-M', trigger_price: 1480, product: 'MIS' });
  const legs = await t.H.exitLegs(); assert.equal(legs['NSE:INFY:MIS:SELL'].sl, 1480);
  const r = await t.H.adjustExit({ tradingsymbol: 'INFY', product: 'MIS', leg: 'sl', ticks: 1, isTrusted: true }); assert.equal(r.to, 1480.05);
  assert.equal(paper.orders().find((o) => o.order_id === sl.order_id).trigger_price, 1480.05);
  await assert.rejects(t.H.adjustExit({ tradingsymbol: 'INFY', product: 'MIS', toCost: true, isTrusted: true }), /not above your cost/);
  paper.setTick('NSE:INFY', { last_price: 1512 });
  const avg = (await t.H.positions()).net.find((x) => x.tradingsymbol === 'INFY').average_price;
  const c2 = await t.H.adjustExit({ tradingsymbol: 'INFY', product: 'MIS', toCost: true, isTrusted: true }); assert.equal(c2.to, P.roundTick(avg, 0.05, 'up'));
  await assert.rejects(t.H.adjustExit({ tradingsymbol: 'INFY', product: 'MIS', leg: 'target', ticks: 1, isTrusted: true }), /No open target/);
});

test('renderer: plan card, profit calculator, SL/target nudges, skeleton, focus rings, cleaner header', () => {
  const js = read('src/renderer/trading/trading.js'); const css = read('src/renderer/trading/trading.css'); const html = read('src/renderer/trading/index.html'); const plan = read('src/renderer/trading/plan.js');
  assert.match(html, /<script src="plan\.js"><\/script>\s*(<script src="scalp\.js"><\/script>\s*)?<script src="trading\.js">/);
  assert.match(js, /if \(J\.profitPlanCard\) root\.append\(await J\.profitPlanCard\(\)\)/);
  assert.match(plan, /T\.invoke\('profitPlace', \{ symbols, all, queue, replace, reviewId: last\?\.reviewId, isTrusted: e\.isTrusted, \.\.\.\(fastEntry\.checked/); assert.match(plan, /Not guaranteed · not investment advice/);
  assert.match(js, /T\.invoke\('profitCalc', \{ exchange: inst\.exchange, tradingsymbol: inst\.tradingsymbol, side: sd, entry: px/);
  assert.match(js, /T\.invoke\('adjustExit', \{[^}]*isTrusted: e\.isTrusted/); assert.match(js, /'SL → cost'/);
  assert.match(js, /put\(view, skeleton\(\), root\)/); assert.match(css, /\.skel-view \{ opacity:0; animation:fadeIn 160ms ease-out 120ms forwards; \}/);
  assert.match(css, /:focus-visible \{ outline:none; box-shadow:var\(--ring\); \}/); assert.match(css, /prefers-reduced-motion/);
  assert.match(js, /const MAIN = \[\['dash', 'Dashboard'\], \['orders', 'Orders'\], \['positions', 'Positions'\]/);
  for (const v of ['depth', 'rules', 'journal', 'tools']) assert.match(js, new RegExp(`const MORE = \\[[^\\n]*\\['${v}',`));
});
