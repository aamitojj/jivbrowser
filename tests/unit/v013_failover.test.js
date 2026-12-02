'use strict';
// v0.13 backup trades (failover): reject parsing, budget-capped quantity, gap checks, and the Quick-scalp state machine
// (reject → backup, no fill → backup, run-away → backup, early stop → backup, pre-open gap swap, attempts/budget caps).
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../../src/shared/trading/failover');
const Q = require('../../src/shared/trading/scalp');
const qa = require('../../src/shared/trading/qaFaults');
const { Executor } = require('../../src/main/trading/executor');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const { RiskGuard } = require('../../src/shared/trading/riskGuard');
const { createDesk } = require('../../src/main/trading/desk');
const market = require('../../src/shared/trading/market');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('classify: Kite reject texts → kind / switchable / plain', () => {
  const m = F.classify(qa.rejectText('margin', { price: 3120.4, qty: 100 }));
  assert.equal(m.kind, 'margin'); assert.equal(m.switchable, true); assert.equal(m.scale, undefined, 'no dead margin scale'); assert.match(m.plain, /Not enough margin \(needs ₹/);
  assert.equal(F.classify('RMS:Margin Exceeds,Required:12000.00, Available:5000.00 for entity account').kind, 'margin');
  const c = F.classify(qa.rejectText('circuit', { price: 1688.2, side: 'BUY' })); assert.equal(c.kind, 'circuit'); assert.match(c.plain, /upper circuit/);
  assert.equal(F.classify('Quantity exceeds the freeze limit').kind, 'freeze');
  assert.equal(F.classify('This stock is in ASM stage, MIS not allowed').kind, 'blocked');
  for (const t of ['Incorrect `api_key` or `access_token`.', 'Markets are closed right now.', 'Too many requests']) assert.equal(F.classify(t).switchable, false, t);
});

test('budgetQty: never more ₹ at risk than the budget left, never more capital than the primary', () => {
  // primary SAIL 1000 × ₹0.50 stop = ₹500 budget, notional ₹1,64,000 → SBIN @ ₹812: capital caps it at 201, budget allows 1000
  assert.equal(F.budgetQty({ budgetLeft: 500, sl: 0.5, price: 812.35, notional: 164000 }), 201);
  assert.equal(F.budgetQty({ budgetLeft: 100, sl: 0.5, price: 164, notional: 164000 }), 200, 'after a ₹400 loss only ₹100 is left');
  assert.equal(F.budgetQty({ budgetLeft: 500, sl: 0.5, price: 164, notional: 0, capQty: 300 }), 300, 'no notional → capped at the primary qty');
  assert.equal(F.budgetQty({ budgetLeft: 0.3, sl: 0.5, price: 164, notional: 1e6 }), 0);
  assert.equal(F.budgetQty({ budgetLeft: 5000, sl: 1, price: 100, notional: 1e6, lot: 75 }), 4950, 'whole lots');
});

test('gapCheck / pickNext: beyond the gap limit or 2× the stop against the trade → invalid; skips tried / in-use / bad gaps', () => {
  assert.equal(F.gapCheck({ side: 'BUY', prevClose: 100, open: 102, gapMaxPct: 1.5 }).ok, false);
  assert.equal(F.gapCheck({ side: 'BUY', prevClose: 164, open: 162.9, sl: 0.5, gapMaxPct: 1.5 }).ok, false, '₹1.10 against > 2 × ₹0.50');
  assert.equal(F.gapCheck({ side: 'SELL', prevClose: 164, open: 162.9, sl: 0.5 }).ok, true);
  const p = F.pickNext([{ tradingsymbol: 'A' }, { tradingsymbol: 'B' }, { tradingsymbol: 'C' }, { tradingsymbol: 'D' }], { tried: new Set(['A']), inUse: new Set(['B']), check: (b) => ({ ok: b.tradingsymbol !== 'C', why: 'gap' }) });
  assert.equal(p.backup.tradingsymbol, 'D'); assert.deepEqual(p.skipped, [{ symbol: 'C', why: 'gap' }]);
  const n = F.normCfg({ maxAttempts: 99, runTicks: 1, earlySlS: 9999 }); assert.equal(n.maxAttempts, 5); assert.equal(n.runTicks, 2); assert.equal(n.earlySlS, 600);
});

/** paper rig with QA faults (TCS margin reject, HDFCBANK circuit reject, BHARTIARTL slow fill) */
function rig({ scalp = {}, faults = true } = {}) {
  market.setQaMarketOpen(true);
  const guard = new RiskGuard({ maxQty: 5000, maxOrderValue: 5e6, maxOrdersPerDay: 500 });
  const paper = new PaperBroker({ faults: faults ? (o) => qa.faultFor(o) : null }); let sc = null; const timers = [];
  const exec = new Executor({ guard, paper, onUpdate: (u, t) => sc.onOrderUpdate(u, u.tag || (t && t.order && t.order.tag)) });
  const desk = createDesk({ exec, guard, paper });
  const px = { SAIL: 164, SBIN: 812.35, TCS: 3120.4, HDFCBANK: 1688.2, BHARTIARTL: 1890.6, INFY: 1525.3 }; const tick = { SAIL: 0.01, SBIN: 0.05 };
  const ohlc = {};
  px.NMDC = px.NMDC || 77; tick.NMDC = tick.NMDC || 0.05;
  for (const [k, v] of Object.entries(px)) paper.setTick('NSE:' + k, { last_price: v });
  sc = new Q.Scalper({ place: (o, { exit, role, scalpId, ltp }) => desk.placePaced(o, { source: 'scalp', exit, ltp, meta: { scalpId, role } }), cancel: (id) => exec.cancel(id), killed: () => guard.killed,
    quote: (ex, sym) => ({ ltp: paper.ltp.get('NSE:' + sym), tickSize: tick[sym] || 0.1, lot: 1, tick: { last_price: paper.ltp.get('NSE:' + sym), ohlc: ohlc[sym] || {} } }), setTimer: (f, ms) => { timers.push({ f, ms }); return timers.length; }, ...scalp });
  const set = (sym, p) => exec.onPaperTick('NSE:' + sym, { last_price: p });
  return { sc, paper, exec, guard, set, timers, ohlc };
}

test('reject → backup at once: TCS margin reject; unprofitable backups skipped; SAIL fills inside the budget', async () => {
  const r = rig();
  const s = r.sc.add({ entryHow: 'limit', tradingsymbol: 'TCS', tick: 0.1, qty: 50, profit: 0.5, sl: 1, backups: [{ tradingsymbol: 'HDFCBANK', tick: 0.1 }, { tradingsymbol: 'SBIN', tick: 0.05 }, { tradingsymbol: 'SAIL', tick: 0.01 }] });
  assert.equal(s.riskBudget, 50); assert.equal(s.notional, 156020);
  await r.sc.start(s.id); await sleep(10);
  let v = r.sc.get(s.id);
  // HDFCBANK / SBIN at this size cannot beat charges on a ₹0.50 target – skipped with a reason, not fired as a tiny trade
  const log = v.log.map((l) => l.text).join('\n');
  assert.match(log, /HDFCBANK skipped: .*charges/);
  assert.match(log, /SBIN skipped: qty \d+ is below the break-even/);
  assert.equal(v.switches.length, 1); assert.deepEqual(v.switches.map((x) => [x.from, x.to, x.kind]), [['TCS', 'SAIL', 'margin']]);
  assert.equal(v.tradingsymbol, 'SAIL'); assert.equal(v.state, 'inTrade'); assert.equal(v.attempts, 2);
  assert.ok(v.qty >= Q.breakEvenQty({ price: 164, profit: 0.5, tick: 0.01 }) && v.qty * v.sl <= 50 + 1e-9, `qty ${v.qty} meaningful and inside the ₹50 budget`);
  assert.ok(v.switches.every((x) => x.switchMs != null && x.switchMs < 50), JSON.stringify(v.switches.map((x) => x.switchMs)));
  assert.match(log, /Backup 1\/2: TCS → SAIL \(rejected – Not enough margin/);
  const sw = r.sc.switchStats(); assert.equal(sw.count, 1);
});

test('no fill in X s → cancel → backup; price running Y ticks past the entry → cancel → backup', async () => {
  const r = rig();
  const s = r.sc.add({ entryHow: 'limit', tradingsymbol: 'BHARTIARTL', tick: 0.1, qty: 20, profit: 0.5, sl: 1, entryTimeoutMs: 3000, backups: ['SAIL'] });
  await r.sc.start(s.id); await sleep(5); assert.equal(r.sc.get(s.id).state, 'entering', 'slow fill');
  const to = r.timers.find((x) => x.ms === 3000); to.f(); await sleep(10);
  let v = r.sc.get(s.id); assert.equal(v.switches[0].kind, 'nofill'); assert.match(v.switches[0].reason, /no fill in 3 s/); assert.equal(v.tradingsymbol, 'SAIL'); assert.equal(v.state, 'inTrade');
  // run-away: entry LIMIT never fills while the price runs 6 ticks up
  const r2 = rig({ faults: false }); const place0 = r2.sc.d.place;
  r2.sc.d.place = (o, x) => place0(x.role === 'entry' && o.tradingsymbol === 'SAIL' ? { ...o, price: 163.95 } : o, x);
  const a = r2.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 100, profit: 0.5, sl: 0.5, entryTimeoutMs: 0, backups: ['NMDC'] }); await r2.sc.start(a.id); await sleep(5);
  r2.sc.get(a.id).cur.entry.price = 163.95; r2.set('SAIL', 164.0); r2.sc.onTick({ last_price: 164.0 }); assert.equal(r2.sc.get(a.id).state, 'entering', '5 ticks: still waiting');
  r2.set('SAIL', 164.01); r2.sc.onTick({ last_price: 164.01 }); await sleep(5); assert.equal(r2.sc.get(a.id).switches.length, 1, '6 ticks of ₹0.01 past ₹163.95');
  v = r2.sc.get(a.id); assert.equal(v.switches[0].kind, 'ran'); assert.equal(v.tradingsymbol, 'NMDC');
});

test('early stop-loss → backup with the budget minus the loss; a stop after earlySlS → normal finish', async () => {
  // without a max loss the budget is one stop (₹500): the stop plus charges uses it up → no backup, nothing more sent
  const r = rig({ faults: false });
  const s0 = r.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 1000, profit: 0.5, sl: 0.5, backups: ['SBIN'], failover: { earlySlS: 60 } });
  await r.sc.start(s0.id); await sleep(5); r.set('SAIL', 163.5); await sleep(10);
  let v = r.sc.get(s0.id); assert.equal(v.switches.length, 0); assert.ok(v.lossBooked > 500, 'loss incl. charges'); assert.equal(v.state, 'failed'); assert.match(v.status, /no backup left inside the risk budget/);
  // with "stop at loss ₹1,500" the slot budget is ₹1,500: ₹894.55 left, but one backup never risks more than the primary's ₹500 → NMDC 1000
  const r2 = rig({ faults: false });
  const s = r2.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 1000, profit: 0.5, sl: 0.5, maxLoss: 1500, backups: ['NMDC'], failover: { earlySlS: 60 } }); assert.equal(s.riskBudget, 1500);
  await r2.sc.start(s.id); await sleep(5); r2.set('SAIL', 163.5); await sleep(10);
  v = r2.sc.get(s.id);
  assert.equal(v.switches.length, 1); assert.equal(v.switches[0].kind, 'earlySl'); assert.equal(v.tradingsymbol, 'NMDC'); assert.equal(v.qty, 1000); assert.ok(v.qty * v.sl <= v.riskPerTrade, 'per-trade risk ≤ the primary'); assert.equal(Math.round((v.riskBudget - v.lossBooked) * 100) / 100, 894.55);
  // a stop after earlySlS → no switch (normal finish)
  const r3 = rig({ faults: false }); let t = Date.now(); r3.sc.d.now = () => t;
  const s3 = r3.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 100, profit: 0.5, sl: 0.5, maxLoss: 1500, backups: ['SBIN'], failover: { earlySlS: 60 } });
  await r3.sc.start(s3.id); await sleep(5); t += 61000; r3.set('SAIL', 163.5); await sleep(10);
  assert.equal(r3.sc.get(s3.id).switches.length, 0); assert.notEqual(r3.sc.get(s3.id).tradingsymbol, 'SBIN');
});

test('pre-open: gap invalidation swaps the queued primary before anything is sent; Auto direction from the pre-open; skip', async () => {
  const r = rig({ faults: false });
  r.ohlc.RELIANCE = { open: 1452.05, close: 1412.5 }; r.paper.setTick('NSE:RELIANCE', { last_price: 1412.5 }); r.ohlc.SAIL = { open: 164.74, close: 164 };
  const s = r.sc.add({ entryHow: 'market', tradingsymbol: 'RELIANCE', tick: 0.1, qty: 10, profit: 0.5, sl: 2, side: 'BUY', backups: ['SAIL'] });
  r.sc.markQueued(s.id, { at: Date.now() + 1000, tag: 'jivqx1', queueId: 'q1' });
  const p = r.sc.prepare(s.id, 'jivqx1'); assert.ok(p.order, 'swapped and built'); assert.equal(p.order.tradingsymbol, 'SAIL');
  const v = r.sc.get(s.id); assert.equal(v.switches[0].kind, 'gap'); assert.match(v.switches[0].reason, /gap invalidated RELIANCE: gap \+2\.8% is beyond your 1\.5% limit/); assert.equal(v.attempts, 1, 'no attempt used before the open');
  // SAIL is now the swapped slot's symbol (M9: one active slot per symbol)
  const a = r.sc.add({ entryHow: 'market', tradingsymbol: 'NMDC', tick: 0.05, qty: 100, profit: 0.5, sl: 0.5, side: 'AUTO' }); r.sc.markQueued(a.id, { at: Date.now() + 1000, tag: 'jivqx2', queueId: 'q2' });
  r.sc.preopenApply(a.id, { action: 'side', side: 'SELL', why: ['sellers 1.6× buyers'], phase: 'discovery' });
  assert.equal(r.sc.preopenApply(a.id, { action: 'side', side: 'BUY', phase: 'discovery' }).preSide, 'SELL', 'once per phase');
  assert.equal(r.sc.prepare(a.id, 'jivqx2').order.transaction_type, 'SELL');
  const k = r.sc.add({ entryHow: 'limit', tradingsymbol: 'SBIN', tick: 0.05, qty: 10, profit: 0.5, sl: 1, backups: ['INFY', 'SAIL'] }); r.sc.markQueued(k.id, { at: Date.now() + 1000, tag: 'jivqx3', queueId: 'q3' });
  r.sc.preopenApply(k.id, { action: 'keep', backups: ['SAIL', 'INFY'], phase: 'discovery' }); assert.deepEqual(r.sc.get(k.id).backups.map((b) => b.tradingsymbol), ['SAIL', 'INFY']);
  r.sc.preopenApply(k.id, { action: 'skip', why: ['AI: skip'], by: 'ai', phase: 'buffer' }); assert.equal(r.sc.get(k.id).state, 'stopped'); assert.match(r.sc.get(k.id).status, /AI Assist: skipped/);
});

test('a non-switchable reject (session expired) or the kill switch never fires a backup; one symbol is never used by two slots', async () => {
  const r = rig({ faults: false }); r.paper.faults = (o) => (o.tradingsymbol === 'SAIL' ? { reject: 'Incorrect `api_key` or `access_token`.' } : null);
  const s = r.sc.add({ entryHow: 'limit', tradingsymbol: 'SAIL', tick: 0.01, qty: 100, profit: 0.5, sl: 0.5, backups: ['SBIN'] }); await r.sc.start(s.id); await sleep(5);
  assert.equal(r.sc.get(s.id).state, 'failed'); assert.equal(r.sc.get(s.id).switches.length, 0);
  const r2 = rig(); const a = r2.sc.add({ entryHow: 'limit', tradingsymbol: 'SBIN', tick: 0.05, qty: 10, profit: 0.5, sl: 1, backups: ['SAIL'] });
  await r2.sc.start(a.id); await sleep(5); assert.equal(r2.sc.get(a.id).state, 'inTrade');
  const b = r2.sc.add({ entryHow: 'limit', tradingsymbol: 'TCS', tick: 0.1, qty: 10, profit: 0.5, sl: 1, backups: ['SBIN', 'SAIL'] }); await r2.sc.start(b.id); await sleep(10);
  assert.equal(r2.sc.get(b.id).tradingsymbol, 'SAIL', 'SBIN is busy in another slot');
  r2.guard.kill('t'); const c = r2.sc.add({ entryHow: 'limit', tradingsymbol: 'HDFCBANK', tick: 0.1, qty: 5, profit: 0.5, sl: 1, backups: ['SAIL'] }); assert.equal(r2.sc.canSwitch(r2.sc.get(c.id)), false); r2.guard.resume();
});
