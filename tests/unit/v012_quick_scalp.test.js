'use strict';
// v0.12 ⚡ Quick scalp (opening scalp): charges / break-even math, tick rounding, fill → target latency, OCO,
// repeat caps, pre-placed target, 09:15 queue integration, paper path through the host, live path over the mock Kite.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Q = require('../../src/shared/trading/scalp');
const { Executor } = require('../../src/main/trading/executor');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const { RiskGuard } = require('../../src/shared/trading/riskGuard');
const { createDesk } = require('../../src/main/trading/desk');
const { OpenQueue } = require('../../src/shared/trading/openQueue');
const market = require('../../src/shared/trading/market');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 2500) => { for (let i = 0; i < ms / 10 && !fn(); i++) await sleep(10); return fn(); };
const onTick = (x, t) => Math.abs(Math.round(x / t) * t - x) < 1e-6;

test('charges: SAIL 1000 @ ₹164, +₹0.50 → ₹500 gross, ₹105.49 Zerodha intraday charges, ₹394.51 net; stop −₹0.50 → −₹605.45', () => {
  const m = Q.math({ price: 164, qty: 1000, profit: 0.5, sl: 0.5, tick: 0.01 });
  assert.equal(m.gross, 500); assert.equal(m.charges, 105.49); assert.equal(m.net, 394.51); assert.equal(m.lossAtSl, 605.45);
  const b = m.breakdown; assert.equal(b.brokerage, 40, '₹20 cap × 2 orders'); assert.equal(b.stt, 41, '0.025% of the ₹1,64,500 sell'); assert.equal(b.txn, 10.08); assert.equal(b.sebi, 0.33); assert.equal(b.stamp, 5); assert.equal(b.gst, 9.07);
  assert.equal(m.winRateNeeded, 61); assert.equal(m.qtyFor100, 310); assert.deepEqual(m.warns, []);
  // small order: brokerage is 0.03% (not ₹20) on each side
  const s = Q.math({ price: 164, qty: 100, profit: 0.5, sl: 0.5, tick: 0.01 }); assert.equal(s.breakdown.brokerage, 9.86); assert.equal(s.net, 33.14);
});

test('break-even quantity: smallest qty where ₹0.50 is profitable after charges; null when charges per share ≥ profit', () => {
  const f = (q) => Q.netAt(812.35, q, 0.5, 'NSE').net;
  const be = Q.breakEvenQty({ price: 812.35, profit: 0.5 }); assert.ok(be > 100 && be < 400, String(be)); assert.ok(f(be) > 0); assert.ok(f(be - 1) <= 0);
  assert.equal(Q.breakEvenQty({ price: 2500, profit: 0.5 }), null, '₹0.50 on ₹2,500: STT + exchange + stamp alone exceed it');
  assert.equal(Q.breakEvenQty({ price: 164, profit: 0.5 }), 1);
  const w = Q.math({ price: 812.35, qty: 50, profit: 0.5, sl: 0.5 }); assert.ok(w.warns.some((x) => /too few: charges eat/.test(x) && new RegExp(`at least ${be} shares`).test(x)));
  const nv = Q.math({ price: 2500, qty: 100, profit: 0.5, sl: 0.5 }); assert.ok(nv.warns.some((x) => /can never beat the charges/.test(x)));
  assert.equal(Q.minProfitFor({ price: 812.35, qty: 50, tick: 0.05 }) > 0.5, true);
});

test('warnings: spread as big as the target, 1-tick target, Jiv limits (max qty / order value)', () => {
  assert.ok(Q.math({ price: 164, qty: 1000, profit: 0.5, sl: 0.5, tick: 0.01, bid: 163.9, ask: 164.4 }).warns.some((x) => /spread is ₹0\.50.*Unrealistic/.test(x)));
  assert.ok(Q.math({ price: 164, qty: 1000, profit: 0.5, sl: 0.5, tick: 0.01, bid: 164, ask: 164.3 }).warns.some((x) => /half or more/.test(x)));
  assert.ok(Q.math({ price: 164, qty: 1000, profit: 0.05, sl: 0.5, tick: 0.05 }).warns.some((x) => /just 1 tick/.test(x)));
  const l = Q.math({ price: 164, qty: 1000, profit: 0.5, sl: 0.5, tick: 0.01, limits: { maxQty: 100, maxOrderValue: 25000 } });
  assert.ok(l.warns.some((x) => /max 100 shares/.test(x))); assert.ok(l.warns.some((x) => /max order value ₹25,000\.00/.test(x)));
});

test('tick rounding: profit 0.05–₹5 in whole ticks; target at fill ± profit, SL-M at fill ∓ stop, all on tick', () => {
  assert.equal(Q.snapProfit(0.5, 0.05), 0.5); assert.equal(Q.snapProfit(0.53, 0.05), 0.55); assert.equal(Q.snapProfit(0.01, 0.05), 0.05); assert.equal(Q.snapProfit(9, 0.05), 5); assert.equal(Q.snapProfit(0.37, 0.01), 0.37);
  assert.equal(Q.roundTick(0.1 + 0.2, 0.05), 0.3); assert.equal(Q.roundTick(164.031, 0.01, 'up'), 164.04);
  const a = Q.exitOrders({ tradingsymbol: 'SAIL', side: 'BUY', qty: 1000, fill: 164.03, profit: 0.5, sl: 0.5, tick: 0.01 });
  assert.equal(a.target.price, 164.53); assert.equal(a.target.transaction_type, 'SELL'); assert.equal(a.target.order_type, 'LIMIT'); assert.equal(a.target.product, 'MIS');
  assert.equal(a.stop.order_type, 'SL-M'); assert.equal(a.stop.trigger_price, 163.53); assert.equal(a.stop.market_protection, -1);
  const b = Q.exitOrders({ tradingsymbol: 'SBIN', side: 'SELL', qty: 10, fill: 812.35, profit: 0.5, sl: 1, tick: 0.05 });
  assert.equal(b.target.price, 811.85); assert.equal(b.target.transaction_type, 'BUY'); assert.equal(b.stop.trigger_price, 813.35);
  const c = Q.exitOrders({ tradingsymbol: 'X', side: 'BUY', qty: 1, fill: 100.02, profit: 0.5, sl: 0.5, tick: 0.05 });
  assert.ok(c.target.price - 100.02 >= 0.5 - 1e-9, 'target never less than the profit'); assert.ok(100.02 - c.stop.trigger_price <= 0.5 + 1e-9, 'stop never wider than asked');
  for (const x of [c.target.price, c.stop.trigger_price]) assert.ok(onTick(x, 0.05));
  const e = Q.entryOrder({ tradingsymbol: 'SAIL', side: 'BUY', qty: 10, tick: 0.01, ltp: 164, bid: 163.99, ask: 164.01, tag: 't' }); assert.equal(e.order_type, 'LIMIT'); assert.equal(e.price, 164.01, 'buy at the offer');
  assert.equal(Q.entryOrder({ tradingsymbol: 'SAIL', side: 'SELL', qty: 10, tick: 0.01, ltp: 164, bid: 163.99, ask: 164.01 }).price, 163.99, 'sell at the bid');
  const mk = Q.entryOrder({ tradingsymbol: 'SAIL', side: 'BUY', qty: 10, how: 'market', ltp: 164 }); assert.equal(mk.order_type, 'MARKET'); assert.equal(mk.market_protection, -1);
});

test('auto direction: pre-open gap, buyers vs sellers, first-tick move; nothing clear → no side', () => {
  assert.equal(Q.bias({ last_price: 165, ohlc: { open: 165, close: 164 }, total_buy_quantity: 9000, total_sell_quantity: 5000 }, { tick: 0.01 }).side, 'BUY');
  assert.equal(Q.bias({ last_price: 163, ohlc: { open: 163, close: 164 }, total_buy_quantity: 4000, total_sell_quantity: 7000 }, { tick: 0.01 }).side, 'SELL');
  assert.equal(Q.bias({ last_price: 164, ohlc: { open: 164, close: 164 }, total_buy_quantity: 5000, total_sell_quantity: 4800 }, { tick: 0.01 }).side, null);
  assert.equal(Q.bias({ last_price: 164.05, ohlc: { open: 164, close: 164 } }, { ref: 164, tick: 0.01 }).side, 'BUY');
});

/** paper rig: the real Executor + PaperBroker + RiskGuard + desk (gate) + Scalper, like the host */
function rig({ guardLimits = {}, scalp = {} } = {}) {
  market.setQaMarketOpen(true);
  const guard = new RiskGuard({ maxQty: 5000, maxOrderValue: 1e6, maxOrdersPerDay: 500, ...guardLimits });
  const paper = new PaperBroker(); let sc = null; const logs = [];
  const exec = new Executor({ guard, paper, onUpdate: (u, t) => sc.onOrderUpdate(u, u.tag || (t && t.order && t.order.tag)) });
  const desk = createDesk({ exec, guard, paper });
  sc = new Q.Scalper({ place: (o, { exit, role, scalpId, ltp }) => desk.placePaced(o, { source: 'scalp', exit, ltp, meta: { scalpId, role } }), cancel: (id) => exec.cancel(id), quote: () => ({ ltp: paper.ltp.get('NSE:SAIL') }), killed: () => guard.killed, log: (e) => logs.push(e), ...scalp });
  const tick = (p) => exec.onPaperTick('NSE:SAIL', { last_price: p });
  paper.setTick('NSE:SAIL', { last_price: 164 });
  return { guard, paper, exec, desk, sc, tick, logs };
}

test('paper path: entry fill → target + SL-M within 50 ms of the fill event; target fill cancels the SL (OCO); net booked', async () => {
  const { sc, paper, tick } = rig();
  const s = sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 1000, profit: 0.5, sl: 0.5 });
  await sc.start(s.id); await sleep(5);
  const v = sc.get(s.id); assert.equal(v.state, 'inTrade'); assert.equal(v.cur.fill, 164);
  assert.ok(v.cur.latency.fillToSentMs < 50, `sent ${v.cur.latency.fillToSentMs} ms`); assert.ok(v.cur.latency.fillToAckMs < 50, `acked ${v.cur.latency.fillToAckMs} ms`);
  const open = paper.openOrders(); assert.equal(open.length, 2);
  const tg = open.find((o) => o.order_type === 'LIMIT'); const sl = open.find((o) => o.order_type === 'SL-M');
  assert.equal(tg.price, 164.5); assert.equal(tg.transaction_type, 'SELL'); assert.equal(sl.trigger_price, 163.5); assert.ok(/^jivs/.test(tg.tag) && tg.tag === sl.tag);
  tick(164.3); assert.equal(sc.get(s.id).state, 'inTrade'); tick(164.5); await sleep(5);
  assert.equal(paper.ordersById.get(sl.order_id).status, 'CANCELLED', 'OCO: stop-loss cancelled');
  const d = sc.get(s.id); assert.equal(d.state, 'done'); assert.equal(d.rounds.length, 1); assert.equal(d.rounds[0].how, 'target'); assert.equal(d.rounds[0].net, 394.51); assert.equal(d.net, 394.51);
  assert.match(d.status, /Booked \+₹500\.00 gross, \+₹394\.51 net \(charges ₹105\.49\)/);
  assert.equal(paper.positions().find((p) => p.tradingsymbol === 'SAIL').quantity, 0, 'flat');
});

test('OCO the other way: stop-loss fill cancels the target; SELL scalp mirrored', async () => {
  const { sc, paper, tick } = rig();
  const s = sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 500, profit: 0.5, sl: 0.3, side: 'SELL' });
  await sc.start(s.id); await sleep(5);
  const tg = paper.openOrders().find((o) => o.order_type === 'LIMIT'); assert.equal(tg.transaction_type, 'BUY'); assert.equal(tg.price, 163.5);
  tick(164.31); await sleep(5);
  assert.equal(paper.ordersById.get(tg.order_id).status, 'CANCELLED'); const d = sc.get(s.id);
  assert.equal(d.rounds[0].how, 'stop'); assert.ok(d.rounds[0].net < 0); assert.match(d.status, /Stop-loss hit/);
});

test('auto-repeat: OFF by default, capped at 10, stops at the daily profit target, the max loss or the kill switch', { timeout: 30000 }, async () => {
  assert.equal(Q.DEFAULTS.repeat, 0); assert.equal(Q.LIMITS.maxRepeat, 10);
  const timers = []; const r = rig({ scalp: { setTimer: (f, ms) => { if (ms === Q.LIMITS.repeatGapMs) timers.push(f); } } });
  const capped = r.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 10, repeat: 50 }); assert.equal(capped.repeat, 10, 'capped'); r.sc.remove(capped.id); // one slot per symbol (M9)
  // repeat 3, daily target ₹700: round 1 +394.51, round 2 +394 → ≥ 700 → stop after 2 rounds
  const s = r.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 1000, profit: 0.5, sl: 0.5, repeat: 3, dailyTarget: 700 });
  for (let k = 0; k < 4; k++) {
    if (k === 0) await r.sc.start(s.id); else { const f = timers.shift(); if (!f) break; f(); }
    await waitFor(() => r.sc.get(s.id).state === 'inTrade'); // a new round inside the same second waits for the ≤3 entries/s pacing
    const px = r.paper.ltp.get('NSE:SAIL'); r.tick(+(px + 0.5).toFixed(2)); await sleep(5);
    if (r.sc.get(s.id).state === 'done') break;
  }
  let d = r.sc.get(s.id); assert.equal(d.state, 'done'); assert.equal(d.rounds.length, 2); assert.match(d.status, /Daily profit target ₹700\.00 reached/);
  // max loss
  const m = r.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 1000, profit: 0.5, sl: 0.5, repeat: 5, maxLoss: 500 });
  await r.sc.start(m.id); await waitFor(() => r.sc.get(m.id).state === 'inTrade'); const px = r.paper.ltp.get('NSE:SAIL'); r.tick(+(px - 0.6).toFixed(2)); await sleep(5);
  d = r.sc.get(m.id); assert.equal(d.state, 'done'); assert.match(d.status, /Max loss ₹500\.00 reached/);
  // repeat count cap: repeat 1 → exactly 2 rounds
  const c = r.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 100, profit: 0.5, sl: 0.5, repeat: 1 }); timers.length = 0;
  await r.sc.start(c.id); await waitFor(() => r.sc.get(c.id).state === 'inTrade'); r.tick(+(r.paper.ltp.get('NSE:SAIL') + 0.5).toFixed(2)); await sleep(5); timers.shift()(); await waitFor(() => r.sc.get(c.id).state === 'inTrade'); r.tick(+(r.paper.ltp.get('NSE:SAIL') + 0.5).toFixed(2)); await sleep(5);
  d = r.sc.get(c.id); assert.equal(d.rounds.length, 2); assert.equal(d.state, 'done'); assert.match(d.status, /Repeated 1 time/); assert.equal(timers.length, 0, 'no third round scheduled');
  // kill switch blocks the next round
  const k = r.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 100, profit: 0.5, sl: 0.5, repeat: 3 }); timers.length = 0;
  await r.sc.start(k.id); await waitFor(() => r.sc.get(k.id).state === 'inTrade'); r.guard.kill('test'); r.tick(+(r.paper.ltp.get('NSE:SAIL') + 0.5).toFixed(2)); await sleep(5);
  assert.equal(r.sc.get(k.id).state, 'done'); assert.match(r.sc.get(k.id).status, /Kill switch/); r.guard.resume();
  await assert.rejects(async () => { r.guard.kill('x'); await r.sc.start(k.id); }, /Kill switch/); r.guard.resume();
});

test('pre-placed target goes out with the entry; a rejected entry cancels it; an unfilled limit entry is cancelled after the timeout', async () => {
  const r = rig({ guardLimits: {} });
  r.paper.setTick('NSE:SAIL', { last_price: 164 });
  // entry LIMIT at 164 fills at once in paper → pre-target path still yields exactly one target
  const s = r.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 100, profit: 0.5, sl: 0.5, preTarget: true }); await r.sc.start(s.id); await sleep(5);
  assert.equal(r.paper.openOrders().filter((o) => o.order_type === 'LIMIT').length, 1); assert.equal(r.paper.openOrders().filter((o) => o.order_type === 'SL-M').length, 1);
  // pre-target with an entry that does not fill: placed right after the entry ack
  const timers = []; const r2 = rig({ scalp: { setTimer: (f, ms) => timers.push({ f, ms }) } }); r2.paper.setTick('NSE:SAIL', { last_price: 164 });
  const placed = []; const place0 = r2.sc.d.place; r2.sc.d.place = async (o, x) => { placed.push(x.role); if (x.role === 'entry') return r2.desk.placePaced({ ...o, price: 163.5 }, { source: 'scalp' }); return place0(o, x); };
  const p = r2.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 100, profit: 0.5, sl: 0.5, preTarget: true }); await r2.sc.start(p.id); await sleep(5);
  assert.deepEqual(placed, ['entry', 'target']); assert.equal(r2.sc.get(p.id).state, 'entering'); assert.equal(r2.sc.get(p.id).cur.target.pre, true);
  const to = timers.find((x) => x.ms === 5000); assert.ok(to, 'entry timeout armed (5 s default)'); to.f(); await sleep(5);
  const v = r2.sc.get(p.id); assert.equal(v.state, 'stopped'); assert.match(v.status, /Missed/);
  assert.equal(r2.paper.openOrders().length, 0, 'entry and pre-placed target cancelled');
});

test('09:15 queue: a scalp item is built at fire time by the engine, never fires its placeholder, and is not restored after a restart', async () => {
  let t = Date.UTC(2026, 10, 23, 3, 44, 59, 900); const fired = []; let prepared = 0;
  const q = new OpenQueue({ now: () => t, fire: async (it) => { fired.push(it); return { ok: true, order_id: 'X1' }; }, setTimer: () => 0, clearTimer: () => {} });
  const it = q.add({ order: { exchange: 'NSE', tradingsymbol: 'SAIL', transaction_type: 'BUY', quantity: 10, order_type: 'LIMIT', price: 1 }, scalp: 'sc1', label: 'scalp' });
  assert.equal(it.scalp, 'sc1'); assert.equal(new Date(it.at).toISOString(), '2026-11-23T03:45:00.000Z', '09:15:00.000 IST');
  assert.equal(q.toJSON()[0].scalp, 'sc1');
  const q2 = new OpenQueue({ now: () => t, fire: async () => ({ ok: true }), setTimer: () => 0, clearTimer: () => {} }); q2.restore(q.toJSON()); assert.equal(q2.pending().length, 0, 'not restored');
  // desk fire: with the engine → engine order; without → refused
  const r = rig(); const s = r.sc.add({ entryHow: 'market', tradingsymbol: 'SAIL', tick: 0.01, qty: 100, profit: 0.5, sl: 0.5 });
  const desk2 = createDesk({ exec: r.exec, guard: r.guard, paper: r.paper, prepare: (x) => { prepared++; return r.sc.prepare(x.scalp, x.tag); }, setTimer: () => 0, clearTimer: () => {} });
  const qi = desk2.queue.add({ order: { exchange: 'NSE', tradingsymbol: 'SAIL', transaction_type: 'BUY', quantity: 100, order_type: 'LIMIT', price: 1 }, at: Date.now() + 60000, scalp: s.id });
  r.sc.markQueued(s.id, { at: qi.at, tag: qi.tag, queueId: qi.id }); assert.equal(r.sc.get(s.id).state, 'queued');
  const item = desk2.queue.items.find((x) => x.id === qi.id); item.at = Date.now() - 1; await desk2.queue.fireDue(); await sleep(5);
  assert.equal(prepared, 1); assert.equal(item.state, 'sent'); const v = r.sc.get(s.id); assert.equal(v.state, 'inTrade'); assert.equal(v.cur.fill, 164, 'entry at the live price, not the placeholder ₹1');
  const desk3 = createDesk({ exec: r.exec, guard: r.guard, paper: r.paper, setTimer: () => 0, clearTimer: () => {} });
  const q3 = desk3.queue.add({ order: { exchange: 'NSE', tradingsymbol: 'SAIL', transaction_type: 'BUY', quantity: 1, order_type: 'LIMIT', price: 1 }, at: Date.now() + 60000, scalp: 'zzz' });
  const i3 = desk3.queue.items.find((x) => x.id === q3.id); i3.at = Date.now() - 1; await desk3.queue.fireDue(); assert.equal(i3.state, 'failed'); assert.match(i3.result.reason, /not sent/);
});

test('host: ⚡ Quick scalp IPC – real click, Start now in PAPER books a round, Arm queues for 09:15, kill switch stops it, math example', async () => {
  const { createTrading } = require('../../src/main/trading/host'); const { Store } = require('../../src/main/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivqs-')); const store = new Store(dir, null);
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: Object.assign(function () { return { show() {} }; }, { isSupported: () => false }), session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {}; let t;
  try { t = createTrading({ store, isPackaged: false, electron, userData: dir, providers: {}, activeProvider: () => null }); t._internals.useInstruments([{ instrument_token: 758529, exchange: 'NSE', tradingsymbol: 'SAIL', tick_size: 0.01, lot_size: 1, last_price: 164.2 }]); } finally { console.warn = warn; }
  market.setQaMarketClosed(false); market.setQaMarketOpen(true);
  const m = await t.H.scalpMath({ symbols: 'SAIL', qty: 100, profit: 0.5, sl: 0.5 }); assert.equal(m.rows[0].symbol, 'SAIL'); assert.equal(m.example.net, 394.51); assert.equal(m.example.charges, 105.49);
  await assert.rejects(t.H.scalpGo({ symbols: 'SAIL', qty: 100, profit: 0.5, sl: 0.5, side: 'BUY', when: 'now', isTrusted: true }), /real click/);
  t._internals.lastInput.trading = Date.now();
  t._internals.onTicks([{ instrument_token: 758529, last_price: 164.2, recv_ts: Date.now() }]);
  const r = await t.H.scalpGo({ symbols: 'SAIL', qty: 100, profit: 0.5, sl: 0.5, side: 'BUY', when: 'now', isTrusted: true }); await sleep(5);
  const s = t._internals.scalper.get(r.made[0]); assert.equal(s.state, 'inTrade'); assert.equal(s.mode, 'paper'); assert.ok(s.cur.latency.fillToSentMs < 50);
  t._internals.onTicks([{ instrument_token: 758529, last_price: 164.7, recv_ts: Date.now() }]); await sleep(5);
  assert.equal(t._internals.scalper.get(s.id).state, 'done'); assert.ok(t._internals.scalper.get(s.id).net > 0);
  // limits still apply: 1000 shares > max qty 100 → entry blocked by RiskGuard
  const big = await t.H.scalpGo({ symbols: 'SAIL', qty: 1000, profit: 0.5, sl: 0.5, side: 'BUY', when: 'now', isTrusted: true });
  const b = t._internals.scalper.get(big.made[0]); assert.equal(b.state, 'failed'); assert.match(b.status, /exceeds your max 100/);
  // Arm for 09:15 with the market closed → queue item with the scalp id; kill switch stops it
  market.setQaMarketOpen(false); market.setQaMarketClosed(true);
  await assert.rejects(t.H.scalpGo({ symbols: 'SAIL', qty: 100, profit: 0.5, sl: 0.5, side: 'AUTO', when: 'now', isTrusted: true }), /Arm for 09:15/);
  const a = await t.H.scalpGo({ symbols: 'SAIL', qty: 100, profit: 0.5, sl: 0.5, side: 'AUTO', when: 'open', isTrusted: true });
  const qs = t._internals.scalper.get(a.made[0]); assert.equal(qs.state, 'queued');
  const qi = t._internals.desk.queue.list().find((x) => x.label.includes('Quick scalp SAIL')); assert.ok(qi); assert.equal(new Date(qi.at).toISOString().slice(11, 23), '03:45:00.000');
  await t.kill('test'); assert.equal(t._internals.scalper.get(qs.id).state, 'stopped');
  assert.equal(t.H.scalpState().algoNote.includes('10 orders/second'), true);
  market.setQaMarketClosed(false); t.stop();
});

test('live path over the mock Kite (verified TLS, WS order postbacks, ±paisa opening stream): target sent < 50 ms after the fill event', { skip: typeof globalThis.WebSocket !== 'function' ? 'needs WebSocket' : false, timeout: 40000 }, async (tt) => {
  const { startMockKite } = require('../../scripts/mock-kite'); const { Kite } = require('../../src/main/trading/kite'); const { TickerConn } = require('../../src/main/trading/tickerConn');
  const mock = await startMockKite({ rtt: [0, 2], seed: false, ticks: false, fillMs: [1, 3], openStream: { symbols: ['SAIL'], everyMs: 40, amp: 1.2, periodMs: 2400, noiseTicks: 1 }, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'jivmock-')) }); tt.after(() => mock.close());
  const kite = new Kite({ apiKey: mock.MOCK.apiKey, accessToken: mock.MOCK.accessToken, root: mock.root, ca: mock.ca }); tt.after(() => kite.destroy());
  const guard = new RiskGuard({ maxQty: 5000, maxOrderValue: 1e6, marketHoursOnly: false, maxOrdersPerDay: 100 }); let sc; let ltp = null;
  const exec = new Executor({ guard, paper: new PaperBroker(), kite: () => kite, mode: () => 'live', onUpdate: (u, t) => sc.onOrderUpdate(u, u.tag || (t && t.order && t.order.tag)) });
  const desk = createDesk({ exec, guard, paper: exec.paper, kite: () => kite, live: () => true });
  const tc = new TickerConn({ apiKey: mock.MOCK.apiKey, accessToken: mock.MOCK.accessToken, url: mock.ws, onTicks: (ts) => { for (const x of ts) ltp = x.last_price; }, onText: (m) => { if (m.type === 'order') exec.onKiteOrder(m.data); } }); tt.after(() => tc.close());
  tc.subscribe([758529], 'quote'); tc.connect(); for (let i = 0; i < 150 && (tc.state !== 'connected' || ltp == null); i++) await sleep(20);
  assert.ok(ltp > 160 && ltp < 170, 'SAIL streams around ₹164');
  sc = new Q.Scalper({ mode: () => 'live', place: (o, { exit, role, scalpId, ltp }) => desk.placePaced(o, { source: 'scalp', exit, ltp, meta: { scalpId, role } }), cancel: (id) => exec.cancel(id), quote: () => ({ ltp }) });
  const s = sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 1000, profit: 0.5, sl: 1.5, entryTimeoutMs: 0 });
  await sc.start(s.id); for (let i = 0; i < 600 && sc.get(s.id).state !== 'done'; i++) await sleep(20);
  const d = sc.get(s.id); assert.equal(d.state, 'done', d.status); const L = d.rounds[0].latency;
  assert.ok(L.fillToSentMs < 50, `target+SL sent ${L.fillToSentMs} ms after the fill event`); assert.ok(L.fillToAckMs < 200, `acked ${L.fillToAckMs} ms`);
  const book = await kite.orders();
  const legs = book.filter((o) => /^jivs/.test(o.tag || '')); assert.equal(legs.length, 3, 'entry + target + SL-M');
  assert.equal(legs.filter((o) => o.status === 'COMPLETE').length, 2); assert.equal(legs.filter((o) => o.status === 'CANCELLED').length, 1, 'OCO cancelled the other leg at Zerodha');
});

test('renderer: one big Quick scalp panel (symbol · ₹/share · SL · qty · direction · Arm / Start now · status line), X exits, SEBI note', () => {
  const r = read('src/renderer/trading/scalp.js'); const tr = read('src/renderer/trading/trading.js'); const html = read('src/renderer/trading/index.html');
  assert.match(html, /<script src="scalp\.js"><\/script>\s*<script src="trading\.js">/);
  assert.match(tr, /\['scalp', '⚡ Quick scalp'\]/); assert.match(tr, /V\.scalp = async \(root\) => J\.scalpView\(root\);/);
  assert.match(tr, /e\.key === 'x' && !e\.shiftKey && S\.tab === 'scalp'\) \{ e\.preventDefault\(\); J\.scalpExit\(e\.isTrusted\); \}/);
  for (const lab of ["'Symbol'", "'₹ per share'", "'Stop-loss ₹'", "'Quantity'", "'Direction'", "'⏰ Arm for 09:15'", "'▶ Start now'"]) assert.ok(r.includes(lab), lab);
  assert.match(r, /\[\['queued', 'Queued'\], \['entered', 'Entered'\], \['exits', 'Target \+ SL placed'\], \['booked', 'Booked'\]\]/);
  assert.match(r, /Booked \$\{signed\(r\.net\)\} net/); assert.match(r, /st\.algoNote/); assert.match(r, /I understand auto-repeat, backup trades and AI Assist are automated trading/); assert.match(r, /whitelisted static IP/);
  assert.match(read('src/main/trading/host.js'), /SEBI\\'s retail algo framework[\s\S]{0,200}under 10 orders\/second/);
  assert.match(read('src/renderer/trading/fast.js'), /J\.exitPositions = exitPositions;/);
});
