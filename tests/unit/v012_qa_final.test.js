'use strict';
// v0.12.0 final desktop QA: Open queue lists queued plans, net R:R ≥ min (target widened) or row excluded,
// stop-limit AMO entry explained in words, one friendly "best achievable profit" line.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../../src/shared/trading/profitPlan');
const { createTrading } = require('../../src/main/trading/host');
const { Store } = require('../../src/main/store');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const INST = [{ instrument_token: 408065, exchange_token: 1594, tradingsymbol: 'INFY', name: 'INFOSYS', exchange: 'NSE', segment: 'NSE', instrument_type: 'EQ', tick_size: 0.05, lot_size: 1 }];
function candles(n = 80, start = 100, drift = 0.3) {
  const c = []; let p = start; for (let i = 0; i < n; i++) { p += Math.sin(i / 4) * 1.5 + drift; c.push({ date: i, open: p - 0.5, high: p + 1.5, low: p - 1.5, close: p, volume: 100000 + i * 1000 }); } return c;
}
function host() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv012f-')); const store = new Store(dir, null);
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: function () {}, session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {};
  try { const t = createTrading({ store, isPackaged: false, electron, userData: dir, providers: {}, activeProvider: () => null }); t._internals.useInstruments(INST); return t; } finally { console.warn = warn; }
}

test('#1 host: queueList returns queued plans (Jiv 09:15 queue and AMO entries), not only queued orders', async () => {
  const t = host(); const { planner } = t._internals; const lv = P.levels(candles(80, 1450, 0.6));
  const c = P.candidate({ symbol: 'INFY', exchange: 'NSE', instrument_token: 408065, lv, bias: 'Bullish', confidence: 60, tick_size: 0.05 }, P.normalise({ profit: 150, capital: 300000, maxRiskTrade: 900, maxRiskDay: 2000, limits: t._internals.guard.limits }).o);
  t._internals.setProfitPlan({ at: Date.now(), candidates: [{ ...c, inDayPlan: true }], inputs: {} });
  t._internals.lastInput.trading = Date.now();
  assert.equal((await t.H.queueList()).plans.length, 0);
  const r = await t.H.profitPlace({ all: true, queue: true, isTrusted: true }); assert.equal(r[0].ok, true, r[0].error);
  const q = await t.H.queueList(); assert.equal(q.plans.length, 1, 'the queued plan is listed');
  const x = q.plans[0]; assert.equal(x.kind, 'local'); assert.equal(x.symbol, 'INFY'); assert.equal(x.state, 'waits for 09:15'); assert.equal(x.qty, c.qty);
  assert.equal(new Date(x.at).toISOString().slice(11, 16), '03:45', '09:15 IST'); assert.ok(x.stop > 0 && x.target > 0);
  // an AMO entry already at Zerodha is listed too, with the time Zerodha sends it (stop-limit AMOs: 09:15)
  const p = planner.get(r[0].id); p.state = 'entry_pending'; p.variety = 'amo'; p.orders = { entry: '2611' }; p.prebuilt.entry = { ...p.prebuilt.entry, order_type: 'SL', trigger_price: 1500, price: 1503 };
  const a = (await t.H.queueList()).plans; assert.equal(a.length, 1); assert.equal(a[0].kind, 'amo'); assert.equal(a[0].orderId, '2611');
  assert.match(a[0].how, /09:15/); assert.equal(new Date(a[0].at).toISOString().slice(11, 16), '03:45');
});

test('#1 renderer: Open queue panel renders plan rows, counts them in the badge, refreshes on order events, Cancel uses planCancel', () => {
  const F = read('src/renderer/trading/fast.js');
  assert.match(F, /const planRow = \(x\) => h\('tr', \{ class: 'qplan'/);
  assert.match(F, /const n = q\.list\.length \+ plans\.length;/); assert.match(F, /\[\.\.\.plans\.map\(planRow\), \.\.\.q\.list\.map\(row\)\]/);
  assert.match(F, /c\.badge\.textContent = n \?/); assert.match(F, /T\.invoke\('planCancel', \{ id: x\.id \}\)/);
  assert.match(F, /T\.on\('trd:order', async \(\) => \{ if \(!qLive/); assert.equal((F.match(/T\.on\('trd:queue'/g) || []).length, 1);
  assert.match(read('src/main/trading/host.js'), /queueList: \(\) => \(\{ plans: queuedPlans\(\),/);
});

test('#2 net R:R after charges is never below min R:R: the target is widened (whole ticks), qty re-sized', () => {
  const lv = P.levels(candles(80, 1450, 0.6));
  for (const minRR of [1.5, 2, 3]) for (const profit of [150, 1000, 3000]) for (const product of ['MIS', 'CNC']) {
    const o = P.normalise({ profit, capital: 500000, maxRiskTrade: 1500, maxRiskDay: 3000, minRR, product }).o;
    const c = P.candidate({ symbol: 'INFY', exchange: 'NSE', lv, bias: 'Bullish', confidence: 60, tick_size: 0.05 }, o);
    if (!(c.qty > 0)) continue;
    if (!c.belowMinRR) { assert.ok(c.profitAtTarget >= minRR * c.lossAtStop - 1e-6, `${minRR}/${profit}/${product}: ${c.profitAtTarget} vs ${c.lossAtStop}`); assert.ok(c.rrNet >= minRR, 'shown net R:R never below min'); }
    assert.ok(Math.abs(Math.round(c.target / 0.05) * 0.05 - c.target) < 1e-6, 'target on tick');
  }
  const w = P.widenToNet({ side: 'BUY', entry: 1500, stop: 1485, target: 1530, lot: 1, product: 'MIS', exchange: 'NSE', profit: 1000, capital: 1e12, maxRisk: 1e12 }, 2, 0.05);
  assert.equal(w.widened, true, 'price-2:1 target is 1:1.9 after charges → widened'); assert.ok(w.target > 1530); assert.equal(w.ok, true);
  const s = w.s; assert.ok(s.profitAtTarget >= 2 * s.lossAtStop); assert.ok(s.rrNet >= 2);
  // SELL mirrored
  const ws = P.widenToNet({ side: 'SELL', entry: 1000, stop: 1010, target: 980, lot: 1, product: 'MIS', exchange: 'NSE', profit: 600, capital: 1e12, maxRisk: 1e12 }, 2, 0.05);
  assert.ok(ws.target <= 980 && ws.s.profitAtTarget >= 2 * ws.s.lossAtStop);
});

test('#2 rows that still cannot reach min R:R are marked "below your min R:R" and left out of the day plan', () => {
  const lo = { symbol: 'LO', qty: 10, lossAtStop: 100, profitAtTarget: 150, confidence: 90, rr: 2, meetsGoal: true, belowMinRR: true };
  const ok = { symbol: 'OK', qty: 10, lossAtStop: 100, profitAtTarget: 210, confidence: 50, rr: 2, meetsGoal: true, belowMinRR: false };
  const d = P.dayPick([lo, ok], { maxTrades: 3, maxRiskDay: 1000 }); assert.deepEqual(d.picked, ['OK']);
  const pl = read('src/renderer/trading/plan.js'); assert.match(pl, /c\.belowMinRR \? h\('span', \{ class: 'tag warn'[^)]*\}, 'below your min R:R'\)/);
  assert.match(read('src/shared/trading/profitPlan.js'), /below your min R:R/);
});

test('also: unreachable profit target → one friendly line with the best achievable profit', () => {
  const lv = P.levels(candles(80, 1450, 0.6));
  const r = P.plan([{ symbol: 'INFY', exchange: 'NSE', lv, bias: 'Bullish', confidence: 60, tick_size: 0.05 }, { symbol: 'TCS', exchange: 'NSE', lv: P.levels(candles(80, 3400, 1.2)), bias: 'Bullish', confidence: 55, tick_size: 0.05 }],
    { profit: 100000, capital: 300000, maxRiskTrade: 500, maxRiskDay: 1000, product: 'MIS' });
  const n = r.notes.find((x) => /No candidate reaches/.test(x)); assert.ok(n, 'kept');
  assert.match(n, /^No candidate reaches ₹1,00,000\.00 within your ₹500\.00 risk per trade – the best single trade makes about ₹[\d,]+\.\d\d after charges \((INFY|TCS)\)/);
  assert.doesNotMatch(n, /\n/); assert.match(n, /won't raise your risk/); assert.equal(n.split(/[.;](\s|$)/).filter((x) => x && x.trim().length > 3).length <= 3, true);
});

test('#3 stop-limit entries explained in words (Orders, Open queue, plan rows); SL AMO kept – valid on Kite (sent at 09:15)', () => {
  const src = read('src/renderer/trading/ui.js');
  const m = src.match(/const entryText = \(e, side\) => \{[\s\S]*?\n {2}\};/); assert.ok(m);
  const rupee = (x) => '₹' + Number(x).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const entryText = new Function('rupee', `${m[0]}; return entryText;`)(rupee);
  assert.equal(entryText({ order_type: 'SL', trigger_price: 1599.1, price: 1602.3 }, 'BUY'), 'Stop-limit: buys only if the price rises to ₹1,599.10 (limit ₹1,602.30)');
  assert.equal(entryText({ order_type: 'SL', trigger_price: 800, price: 798.4 }, 'SELL'), 'Stop-limit: sells only if the price falls to ₹800.00 (limit ₹798.40)');
  assert.match(entryText({ order_type: 'LIMIT', price: 100, auto: true }, 'BUY'), /^Limit ₹100\.00 – becomes a stop-limit if the price is below it when sent$/);
  const tr = read('src/renderer/trading/trading.js');
  assert.match(tr, /o\.order_type === 'SL' \? h\('div', \{ class: 'mut sm otx' \}, J\.entryText\(o, o\.transaction_type\) \+ \(o\.variety === 'amo' \? ' · AMO: Zerodha sends it at 09:15' : ''\)\)/);
  assert.match(read('src/renderer/trading/fast.js'), /J\.entryText\(x\.entry, x\.side\)/);
  assert.match(read('src/renderer/trading/plan.js'), /Jiv uses a stop-limit \(\$\{c\.side === 'BUY' \? 'buys only if the price rises'/);
  // Zerodha: SL / SL-M equity AMOs are accepted and sent at 09:15 (they skip the 09:00 pre-open) → the planner keeps SL for AMO
  assert.match(read('src/main/trading/host.js'), /stop-limit AMOs skip the pre-open/);
});
