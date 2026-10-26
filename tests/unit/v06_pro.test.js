'use strict';
// v0.6.0 pro trader features: discipline lock, reliable exits, risk badge/tip check, OI Pro, ledger/tax,
// event radar, telegram (outbound only), layouts, market pulse.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Discipline, sessionOf, nextTradingDay, netMtm } = require('../../src/shared/trading/discipline');
const { trailStop, TrailManager, SlGuard, gttRejections, MAX_MODIFY } = require('../../src/shared/trading/trail');
const RB = require('../../src/shared/trading/riskBadge');
const OI = require('../../src/shared/trading/oiPro');
const LG = require('../../src/shared/trading/ledger');
const RD = require('../../src/shared/trading/radar');
const TG = require('../../src/shared/trading/telegram');
const LY = require('../../src/shared/trading/layout');
const PU = require('../../src/shared/trading/pulse');
const FX = (f) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'v06', f), 'utf8');
const at = (s) => Date.parse(s + '+05:30');

// ---------------- Discipline ----------------
test('discipline: limits free before 09:15, only tighter after; switching on allowed', () => {
  let t = at('2026-10-14T09:00:00'); const d = new Discipline({}, { now: () => t });
  assert.equal(d.frozen(), false);
  assert.ok(d.setLimits({ maxLoss: 5000, maxTrades: 10 }).ok);
  assert.ok(d.setLimits({ maxLoss: 8000 }).ok, 'raising allowed pre-open');
  t = at('2026-10-14T09:15:00'); assert.equal(d.frozen(), true);
  const r = d.setLimits({ maxLoss: 12000, maxTrades: 20 }); assert.equal(r.ok, false); assert.equal(r.refused.length, 2); assert.equal(d.limits.maxLoss, 8000);
  assert.equal(d.setLimits({ maxLoss: 0 }).ok, false, 'cannot switch a limit off after open');
  assert.ok(d.setLimits({ maxLoss: 4000 }).ok); assert.equal(d.limits.maxLoss, 4000);
  assert.ok(d.setLimits({ maxProfit: 9000 }).ok, 'switching an OFF limit ON is tightening');
  assert.equal(d.setLimits({ coolMin: 5 }).ok, false, 'shorter cool-down is looser'); assert.ok(d.setLimits({ coolMin: 30 }).ok);
});
test('discipline: breach must persist 5 s, locks once, until next session; exits still allowed', () => {
  let t = at('2026-10-14T10:00:00'); const d = new Discipline({ limits: { maxLoss: 3000 } }, { now: () => t });
  assert.equal(d.onPnl(-3100), null); t += 3000; assert.equal(d.onPnl(-3050), null);
  t += 1000; assert.equal(d.onPnl(-2000), null, 'recovered → breach timer reset');
  t += 1000; d.onPnl(-3200); t += 4999; assert.equal(d.onPnl(-3200), null); t += 1;
  const a = d.onPnl(-3300); assert.equal(a.op, 'lock'); assert.equal(a.until, '2026-10-15');
  assert.equal(d.onPnl(-5000), null, 'fires once');
  assert.equal(d.canPlace({}).ok, false); assert.equal(d.canPlace({}).code, 'discipline'); assert.ok(d.canPlace({}, { exit: true }).ok);
  assert.equal(d.setLimits({ maxLoss: 10000 }).ok, false, 'cannot raise to escape');
  t = at('2026-10-14T15:45:00'); assert.equal(d.canPlace({}).ok, false, 'still locked after close');
  t = at('2026-10-15T08:30:00'); assert.ok(d.canPlace({}).ok, 'next session unlocks'); assert.equal(d.history.length, 1);
  // restored from disk keeps the lock
  t = at('2026-10-14T12:00:00'); const d2 = new Discipline({ limits: { maxLoss: 100 }, day: '2026-10-14', lock: { reason: 'x', until: '2026-10-15' } }, { now: () => t });
  assert.equal(d2.canPlace({}).ok, false);
  assert.match(d.status().note, /cannot switch on Zerodha/);
});
test('discipline: weekend/holiday sessions, profit target, trail floor, max trades, cool-down, warnings', () => {
  assert.equal(nextTradingDay('2026-10-16'), '2026-10-19'); // Fri → Mon
  assert.deepEqual(sessionOf(at('2026-10-17T11:00:00')), { date: '2026-10-19', started: false });
  let t = at('2026-10-14T10:00:00'); const d = new Discipline({ limits: { maxProfit: 5000, trailActivate: 2000, trailGivebackPct: 50, maxTrades: 2, coolLosses: 2, coolMin: 15 } }, { now: () => t });
  d.onPnl(2500); assert.equal(d.floor(), 1250); d.onPnl(1200); t += 5000; assert.equal(d.onPnl(1100).op, 'lock');
  t = at('2026-10-15T10:00:00'); assert.ok(d.canPlace({}).ok); d.onEntry(); d.onEntry(); assert.equal(d.canPlace({}).code, 'maxTrades');
  t = at('2026-10-16T10:00:00'); d.onTradeClosed(-100); assert.equal(d.onTradeClosed(-50).op, 'cooldown'); assert.equal(d.canPlace({}).code, 'cooldown');
  const w = d.warnings({ transaction_type: 'BUY', tradingsymbol: 'X' }, { position: { quantity: 10, average_price: 100, last_price: 90 } });
  assert.deepEqual(w.map((x) => x.code), ['averaging', 'revenge']); assert.ok(w[1].needsTag);
  t += 16 * 60000; assert.ok(d.canPlace({}).ok);
  assert.equal(netMtm([{ pnl: 1000 }, { pnl: -200 }], () => 50), 700);
});

// ---------------- Reliable exits ----------------
test('trailing SL maths ratchets only in your favour (points / % / ATR, long & short)', () => {
  assert.equal(trailStop({ side: 'long', stop: 95, peak: 110, mode: 'points', value: 5 }), 105);
  assert.equal(trailStop({ side: 'long', stop: 105, peak: 108, mode: 'points', value: 5 }), 105, 'never lowers');
  assert.equal(trailStop({ side: 'long', stop: 90, peak: 200, mode: 'pct', value: 2 }), 196);
  assert.equal(trailStop({ side: 'long', stop: 90, peak: 100, mode: 'atr', value: 1.5, atr: 2 }), 97);
  assert.equal(trailStop({ side: 'short', stop: 110, peak: 95, mode: 'points', value: 4 }), 99);
  assert.equal(trailStop({ side: 'short', stop: 99, peak: 97, mode: 'points', value: 4 }), 99);
});
test('TrailManager issues broker modify calls (mocked) with gap, min step and the 25-modify cap', async () => {
  let t = 0; const tm = new TrailManager({ now: () => t, minGapMs: 2000 }); const broker = { calls: [], modifyOrder: async (v, id, p) => { broker.calls.push({ v, id, p }); return { order_id: id }; } };
  const it = tm.add({ orderId: 'SL1', sym: 'INFY', side: 'long', qty: 10, stop: 1450, mode: 'points', value: 20, tick: 0.05, orderType: 'SL-M' });
  const run = async (ltp) => { for (const a of tm.onTick('INFY', ltp)) { if (a.op !== 'modify') continue; await broker.modifyOrder(a.variety, a.orderId, { trigger_price: a.trigger_price }); tm.onModified(a.id, true, a.trigger_price); } };
  await run(1465); assert.equal(broker.calls.length, 0, 'trail 1445 < stop');
  await run(1480); assert.equal(broker.calls.length, 1); assert.deepEqual(broker.calls[0], { v: 'regular', id: 'SL1', p: { trigger_price: 1460 } });
  await run(1490); assert.equal(broker.calls.length, 1, 'min gap');
  t = 5000; await run(1475); assert.equal(broker.calls.length, 2, 'peak 1490 seen during the gap is honoured'); assert.equal(it.stop, 1470); await run(1472); assert.equal(broker.calls.length, 2, 'price fell: no modify'); t = 8000; await run(1495); assert.equal(broker.calls.length, 3); assert.equal(it.stop, 1475);
  it.mods = MAX_MODIFY - 1; t = 99000; const out = tm.onTick('INFY', 1600); assert.equal(out[0].op, 'alert'); assert.equal(it.active, false);
  const sl = new TrailManager({ now: () => 0, minGapMs: 0 }); sl.add({ orderId: 'S2', sym: 'A', side: 'long', stop: 100, mode: 'points', value: 5, orderType: 'SL' }); const a = sl.onTick('A', 120)[0]; assert.equal(a.trigger_price, 115); assert.ok(a.price < 115, 'SL-limit gets a limit below trigger');
  tm.onOrder({ order_id: 'SL1', status: 'COMPLETE' }); assert.equal(it.endedBy, 'COMPLETE');
});
test('SL-limit not-filled guard converts to MARKET once after N seconds', () => {
  let t = 0; const g = new SlGuard({ now: () => t, afterMs: 3000 }); g.watch({ orderId: 'O1', sym: 'SBIN', side: 'SELL', trigger: 800, price: 799, qty: 10 });
  assert.equal(g.onTick('SBIN', 805).length, 0); t = 1000; assert.equal(g.onTick('SBIN', 799.5).length, 0, 'just triggered');
  t = 3500; assert.equal(g.onTick('SBIN', 796).length, 0); t = 4000; const a = g.onTick('SBIN', 795); assert.equal(a.length, 1); assert.equal(a[0].order_type, 'MARKET'); assert.equal(a[0].orderId, 'O1');
  t = 9000; assert.equal(g.onTick('SBIN', 790).length, 0, 'once');
  g.watch({ orderId: 'O2', sym: 'SBIN', side: 'SELL', trigger: 800, price: 799 }); g.onOrder({ order_id: 'O2', status: 'OPEN' }); g.onOrder({ order_id: 'O2', status: 'COMPLETE' }); t = 20000; assert.equal(g.onTick('SBIN', 780).length, 0, 'filled → nothing');
});
test('GTT triggered-but-rejected detection with retry order and de-dupe', () => {
  const gtts = [
    { id: 11, status: 'triggered', condition: { exchange: 'NSE', tradingsymbol: 'INFY' }, orders: [{ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'SELL', quantity: 5, product: 'CNC', result: { triggered_at: '2026-02-03 09:15:02', order_result: { status: 'failed', order_id: '', rejection_reason: 'RMS: margin exceeds' } } }] },
    { id: 12, status: 'triggered', condition: { exchange: 'NSE', tradingsymbol: 'TCS' }, orders: [{ exchange: 'NSE', tradingsymbol: 'TCS', transaction_type: 'SELL', quantity: 2, product: 'CNC', result: { order_result: { status: 'success', order_id: '77' } } }] },
    { id: 13, status: 'triggered', condition: { exchange: 'NSE', tradingsymbol: 'SBIN' }, orders: [{ exchange: 'NSE', tradingsymbol: 'SBIN', transaction_type: 'BUY', quantity: 1, product: 'CNC', result: { order_result: { status: 'success', order_id: '88' } } }] },
    { id: 14, status: 'active', orders: [] },
  ];
  const r = gttRejections(gtts, [{ order_id: '88', status: 'REJECTED', status_message: 'Insufficient funds' }]);
  assert.deepEqual(r.map((x) => x.gttId), [11, 13]); assert.equal(r[0].reason, 'RMS: margin exceeds'); assert.equal(r[1].reason, 'Insufficient funds');
  assert.equal(r[0].retry.order_type, 'MARKET'); assert.equal(r[0].retry.tag, 'jivgttretry'); assert.equal(r[0].retry.quantity, 5);
  assert.equal(gttRejections(gtts, [{ order_id: '88', status: 'REJECTED' }], new Set(r.map((x) => x.key))).length, 0);
});

// ---------------- Risk badge + tip check ----------------
test('risk badge scoring levels and flags', () => {
  assert.equal(RB.score({ surv: '', band: 20, series: 'EQ', deliveryPct: 55, avgTradedValue: 5e9, pledgePct: 0 }).level, 'low');
  const m = RB.score({ band: 5, avgTradedValue: 3e7 }); assert.equal(m.level, 'medium'); assert.equal(m.score, 23);
  const x = RB.score({ surv: 'GSM Stage 2', band: 2, series: 'BE', avgTradedValue: 5e6, pledgePct: 60, chg5dPct: 45, upperCircuitDays: 4 });
  assert.equal(x.level, 'extreme'); assert.equal(x.score, 100); assert.equal(x.flags[0].code, 'gsm'); assert.equal(x.label, 'Data flags, not advice');
  assert.equal(RB.score({ surv: 'ASM Stage 1', series: 'SM' }).level, 'high');
  assert.deepEqual(RB.score({}).missing, ['pledgePct', 'deliveryPct', 'avgTradedValue', 'surv']);
  const c = []; for (let i = 0; i < 25; i++) c.push({ close: 100 * 1.05 ** Math.max(0, i - 19), volume: i === 24 ? 50000 : 10000 });
  const f = RB.fromCandles(c, 5); assert.equal(f.upperCircuitDays, 5); assert.ok(f.chg5dPct > 25); assert.equal(f.volRatio, 5);
  assert.equal(RB.spreadPct({ buy: [{ price: 99 }], sell: [{ price: 101 }] }), 2);
});
test('tip parser extracts symbols, levels and red-flag claims; SEBI warning attached', () => {
  const t = RB.parseTip('🚀 URGENT BUY NSE:ZENTEC @ 120 TGT 250 SL 110. Operator buying, 100% sure shot multibagger! UC daily. Join VIP group. 200% return in 30 days', ['ZENTEC', 'INFY']);
  assert.deepEqual(t.symbols, ['ZENTEC']); assert.deepEqual(t.levels, { buy: 120, target: 250, sl: 110 });
  const codes = t.claims.map((c) => c.code); for (const k of ['guaranteed', 'multibagger', 'urgency', 'insider', 'circuit', 'paid', 'target', 'returnPct']) assert.ok(codes.includes(k), k);
  assert.equal(t.tipLevel, 'high'); assert.equal(t.tipScore, 100); assert.match(t.warning, /SEBI/);
  const calm = RB.parseTip('INFY results on Thursday, I am holding.', ['INFY']); assert.deepEqual(calm.symbols, ['INFY']); assert.equal(calm.tipLevel, 'low');
  assert.deepEqual(RB.parseTip('BUY THE DIP NOW AND HOLD', null).symbols, ['DIP']);
});

// ---------------- OI Pro ----------------
test('OI Pro: chain parse, per-strike change, PCR, profile, spikes, intraday series', () => {
  const j = { records: { underlyingValue: 25010, expiryDates: ['28-Oct-2026', '04-Nov-2026'], data: [
    { strikePrice: 24900, expiryDate: '28-Oct-2026', CE: { openInterest: 1000, changeinOpenInterest: 100, lastPrice: 150 }, PE: { openInterest: 5000, changeinOpenInterest: 900, lastPrice: 40 } },
    { strikePrice: 25000, expiryDate: '28-Oct-2026', CE: { openInterest: 4000, changeinOpenInterest: 1000, lastPrice: 90 }, PE: { openInterest: 3000, changeinOpenInterest: 400, lastPrice: 80 } },
    { strikePrice: 25100, expiryDate: '28-Oct-2026', CE: { openInterest: 6000, changeinOpenInterest: 2000, lastPrice: 50 }, PE: { openInterest: 1000, changeinOpenInterest: -100, lastPrice: 140 } },
    { strikePrice: 25000, expiryDate: '04-Nov-2026', CE: { openInterest: 1, changeinOpenInterest: 1 }, PE: { openInterest: 1 } }] } };
  const c = OI.fromNseChain(j); assert.equal(c.rows.length, 3); assert.equal(c.spot, 25010); assert.equal(c.expiry, '28-Oct-2026');
  const tot = OI.totals(c.rows); assert.equal(tot.ce, 11000); assert.equal(tot.pe, 9000); assert.equal(tot.pcr, 0.818); assert.equal(tot.pcrChg, +(1200 / 3100).toFixed(3));
  const p = OI.profile(c.rows, c.spot); assert.equal(p.atm, 25000); assert.equal(p.resistance, 25100); assert.equal(p.support, 24900); assert.equal(p.rows.find((r) => r.strike === 25100).ceW, 1);
  const next = c.rows.map((r) => ({ ...r, ce: { ...r.ce, oi: r.strike === 25100 ? 9000 : r.ce.oi }, pe: { ...r.pe, oi: r.strike === 24900 ? 4000 : r.pe.oi } }));
  const d = OI.diff(c.rows, next); assert.equal(d.find((r) => r.strike === 25100).ce.chg, 3000);
  const s = OI.spikes(c.rows, next, { pct: 15, minAbs: 500 }); assert.equal(s.length, 2); assert.equal(s[0].strike, 25100); assert.equal(s[0].pct, 50); assert.match(s[0].text, /call writing/); assert.match(s[1].text, /put unwinding/);
  const ser = OI.series([{ t: 1, rows: c.rows }, { t: 2, rows: next }]); assert.equal(ser.length, 2); assert.equal(ser[1].ce, 14000);
  const demo = OI.demoChain(25000, 3); assert.equal(demo.length, 31); assert.ok(OI.pcr(demo) > 0);
});
test('OI Pro: participant-wise OI file', () => {
  const p = OI.parseParticipant(FX('participant.csv')); assert.equal(p.date, 'Oct 13, 2026');
  assert.deepEqual(Object.keys(p.rows), ['Client', 'DII', 'FII', 'Pro', 'TOTAL']);
  assert.equal(p.rows.FII.futIdxShort, 210000); assert.equal(p.net.FII.indexFut, -140000); assert.equal(p.net.FII.longShortRatio, 0.33); assert.equal(p.net.FII.futLongPct, 25);
  assert.equal(p.net.Client.indexPut, 200000); assert.equal(p.net.TOTAL, undefined);
  assert.throws(() => OI.parseParticipant('nope'), /participant/);
});

// ---------------- Ledger + tax ----------------
test('CSV import detects tradebook / P&L / ledger and skips bad rows', () => {
  const tb = LG.importCsv(FX('tradebook_eq.csv')); assert.equal(tb.kind, 'tradebook'); assert.equal(tb.rows.length, 7); assert.equal(tb.warnings.length, 1);
  assert.deepEqual({ s: tb.rows[0].symbol, d: tb.rows[0].date, side: tb.rows[0].side, q: tb.rows[0].qty, seg: tb.rows[0].segment }, { s: 'INFY', d: '2025-03-10', side: 'BUY', q: 10, seg: 'EQ' });
  const fo = LG.importCsv(FX('tradebook_fo.csv')); assert.ok(fo.rows.every((r) => r.segment === 'FO'));
  const pl = LG.importCsv(FX('pnl.csv')); assert.equal(pl.kind, 'pnl'); assert.equal(pl.rows[0].realized, 1000); assert.equal(pl.rows[1].unrealized, -1000);
  const lg = LG.importCsv(FX('ledger.csv')); assert.equal(lg.kind, 'ledger'); assert.equal(lg.rows[1].credit, 50000); assert.equal(lg.rows[2].balance, 44987.5);
  assert.throws(() => LG.importCsv('a,b\n1,2'), /Unrecognised/);
});
test('tax P&L classification: intraday speculative, STCG, LTCG (exemption), F&O business, charges, set-off', () => {
  const trades = [...LG.importCsv(FX('tradebook_eq.csv')).rows, ...LG.importCsv(FX('tradebook_fo.csv')).rows];
  const led = LG.build(trades); const r = LG.taxReport(led, 'FY2026-27');
  assert.equal(r.speculative.gross, -500); assert.equal(r.speculative.trades, 1); assert.ok(r.speculative.charges > 0); assert.equal(r.speculative.net, +(-500 - r.speculative.charges).toFixed(2));
  assert.equal(r.stcg.gross, 1000); assert.equal(r.stcg.trades, 1); assert.ok(r.stcg.sttNotDeductible > 0, 'STT not deductible for CG');
  assert.equal(r.ltcg.gross, 2000); const infy = r.pieces.find((p) => p.symbol === 'INFY'); assert.equal(infy.cls, 'ltcg'); assert.ok(infy.days > 365);
  assert.equal(r.ltcgTaxable, 0); assert.equal(r.ltcgExemption, r.ltcg.net, 'within ₹1.25L exemption');
  assert.equal(r.fno.gross, 2250 - 3500); assert.equal(r.fno.trades, 2); assert.equal(r.fno.turnover, 5750);
  assert.equal(r.taxEstimate.stcg, Math.round(r.stcgTaxable * 0.2)); assert.match(r.label, /Not tax advice/);
  assert.equal(led.lots.find((l) => l.symbol === 'HDFCBANK').qty, 20);
  assert.ok(LG.isLong('2025-03-10', '2026-03-11')); assert.ok(!LG.isLong('2025-03-10', '2026-03-10'));
  assert.deepEqual(LG.rates('2024-07-22'), { stcg: 0.15, ltcg: 0.1 }); assert.equal(LG.fyOf('2027-03-31'), 'FY2026-27'); assert.equal(LG.fyOf('2026-04-01'), 'FY2026-27');
  // STCL sets off against LTCG; exemption after set-off
  const L2 = LG.build([{ symbol: 'A', date: '2024-01-01', side: 'BUY', qty: 100, price: 1000, segment: 'EQ', exchange: 'NSE' }, { symbol: 'A', date: '2026-06-01', side: 'SELL', qty: 100, price: 4000, segment: 'EQ', exchange: 'NSE' }, { symbol: 'B', date: '2026-05-01', side: 'BUY', qty: 100, price: 1000, segment: 'EQ', exchange: 'NSE' }, { symbol: 'B', date: '2026-07-01', side: 'SELL', qty: 100, price: 500, segment: 'EQ', exchange: 'NSE' }]);
  const r2 = LG.taxReport(L2, 'FY2026-27'); assert.equal(r2.stcgTaxable, 0); assert.ok(Math.abs(r2.ltcgTaxable - (r2.ltcg.net + r2.stcg.net - 125000)) < 0.01); assert.equal(r2.taxEstimate.ltcg, Math.round(r2.ltcgTaxable * 0.125));
  const csv = LG.reportCsv(r); assert.match(csv, /STCG 111A/); assert.match(csv, /^Jiv tax P&L/);
});
test('ledger: bonus (nil cost), split, dividend timeline; harvest; slippage; heatmap; oversell warning', () => {
  assert.deepEqual(LG.parseCorpAction('Bonus 1:1'), { type: 'bonus', a: 1, b: 1 });
  assert.deepEqual(LG.parseCorpAction('Face Value Split (Sub-Division) - From Rs 10/- Per Share To Rs 2/- Per Share'), { type: 'split', ratio: 5 });
  assert.deepEqual(LG.parseCorpAction('Interim Dividend - Rs 5.50 Per Share'), { type: 'dividend', perShare: 5.5 });
  const E = (date, side, qty, price) => ({ symbol: 'X', date, side, qty, price, segment: 'EQ', exchange: 'NSE' });
  const led = LG.build([E('2026-04-10', 'BUY', 10, 1000), E('2026-09-01', 'SELL', 60, 210)], [{ symbol: 'X', date: '2026-05-01', type: 'split', ratio: 5 }, { symbol: 'X', date: '2026-06-01', type: 'bonus', a: 1, b: 5 }, { symbol: 'X', date: '2026-07-01', type: 'dividend', perShare: 2 }]);
  const ps = led.pieces; assert.equal(ps.length, 2); assert.equal(ps[0].qty, 50); assert.equal(ps[0].buy, 200); assert.equal(ps[1].qty, 10); assert.equal(ps[1].buy, 0); assert.ok(ps[1].bonus);
  assert.equal(led.dividends[0].amount, 120); assert.deepEqual(led.timeline.X.map((e) => e.kind), ['buy', 'split', 'bonus', 'dividend', 'sell']);
  assert.equal(LG.build([E('2026-09-01', 'SELL', 5, 10)]).warnings.length, 1);
  const led2 = LG.build([E('2026-04-10', 'BUY', 10, 1000), { ...E('2026-04-10', 'BUY', 10, 500), symbol: 'Y' }, { ...E('2026-06-10', 'SELL', 10, 900), symbol: 'Y' }]);
  const h = LG.harvest(led2, LG.taxReport(led2, 'FY2026-27'), { X: 800 }, '2026-10-26'); assert.equal(h.length, 1); assert.equal(h[0].kind, 'STCL'); assert.equal(h[0].loss, -2000); assert.ok(h[0].estTaxSaved > 0);
  const s = LG.slippage([{ tradingsymbol: 'A', side: 'BUY', expected: 100, price: 100.5, quantity: 10 }, { tradingsymbol: 'B', side: 'SELL', expected: 200, price: 199, quantity: 5 }, { tradingsymbol: 'C', side: 'BUY', price: 5 }]);
  assert.equal(s.rows.length, 2); assert.equal(s.totalCost, 10); assert.equal(s.rows[1].bps, 50);
  const hm = LG.heatmap([{ time: '2026-10-12T09:20:00', pnl: -100 }, { time: '2026-10-12T09:40:00', pnl: -50 }, { ts: at('2026-10-16T15:10:00'), pnl: 30 }, { ts: at('2026-10-17T10:00:00'), pnl: 9 }]);
  assert.equal(hm.slots[0], '09:15'); assert.equal(hm.grid[0][0].pnl, -150); assert.equal(hm.grid[0][0].n, 2); assert.equal(hm.grid[4][11].pnl, 30);
});

// ---------------- Radar ----------------
test('event radar: PIT/SAST parsing, categories, filters, importance, AI payload is public only', () => {
  const pit = RD.fromPit({ data: [{ symbol: 'ABC', acqName: 'Mr Promoter', personCategory: 'Promoter Group', secType: 'Equity Shares', secAcq: '100000', secVal: '25000000', tdpTransactionType: 'Sell', date: '13-Oct-2026 18:01', acqfromDt: '10-Oct-2026', acqtoDt: '12-Oct-2026' }] });
  assert.equal(pit[0].side, 'SELL'); assert.ok(pit[0].promoter); assert.match(pit[0].title, /SOLD.*2\.50 Cr/);
  const sast = RD.fromSast({ data: [{ symbol: 'ABC', acquirerName: 'XYZ Fund', acqSaleType: 'Acquisition', totAftAcqShare: '5.10', timestamp: '12-Oct-2026 17:00' }] }); assert.match(sast[0].title, /acquired – holding now 5.10%/);
  const all = RD.build([pit, sast, RD.demo(at('2026-10-14T11:00:00'))]);
  assert.ok(all.length >= 9); const c = RD.counts(all); assert.equal(c.insider, 2); assert.equal(c.sast, 2); assert.equal(c.results, 1); assert.equal(c.deal, 1);
  assert.ok(all.find((i) => i.radarCat === 'insider' && i.symbol === 'ABC').important);
  assert.equal(RD.build([pit, sast], { cats: ['sast'] }).length, 1); assert.equal(RD.build([RD.demo()], { symbols: ['DEMO-INFY'] }).length, 1);
  const p = RD.aiPayload({ ...all[0], accountId: 'SECRET', qty: 5 }); assert.deepEqual(Object.keys(p).sort(), ['category', 'date', 'detail', 'source', 'symbol', 'title', 'url']);
  assert.equal(RD.pledgePct({ data: [{ percSharesPledged: '12.5' }] }), 12.5); assert.equal(RD.pledgePct({ data: [] }), null);
});

// ---------------- Telegram ----------------
test('telegram: outbound sendMessage only, never accepts inbound commands, never leaks the token', async () => {
  const token = '123456789:AAH-abcdefghijklmnopqrstuvwxyz012345'; assert.ok(TG.validToken(token)); assert.ok(!TG.validToken('nope'));
  assert.ok(TG.validChat('-1001234567')); assert.ok(TG.validChat('@my_channel')); assert.ok(!TG.validChat('x y'));
  assert.deepEqual(TG.ALLOWED_METHODS, ['sendMessage']);
  assert.throws(() => TG.assertMethod(`https://api.telegram.org/bot${token}/getUpdates`), /not allowed/);
  assert.throws(() => TG.assertMethod(`https://api.telegram.org/bot${token}/setWebhook`), /not allowed/);
  const calls = []; const ok = await TG.send({ token, chatId: '12345', text: 'INFY results tomorrow', fetchImpl: async (u, i) => { calls.push({ u, i }); return { ok: true, json: async () => ({ ok: true }) }; } });
  assert.ok(ok.ok); assert.equal(calls.length, 1); assert.match(calls[0].u, /\/sendMessage$/); assert.equal(JSON.parse(calls[0].i.body).chat_id, '12345');
  const bad = await TG.send({ token, chatId: '12345', text: 'x', fetchImpl: async (u) => { throw new Error('getaddrinfo failed ' + u); } });
  assert.equal(bad.ok, false); assert.ok(!bad.error.includes(token)); assert.equal(TG.mask(token), '123456789:••••345');
  for (const cmd of ['/buy INFY 10', 'sell all', '/exit']) { const r = TG.handleInbound({ message: { text: cmd } }); assert.equal(r.accepted, false); }
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'shared', 'trading', 'telegram.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/getUpdates|setWebhook/.test(src.replace(/assertMethod[\s\S]*?\n/, '')), 'no inbound API in code');
});

// ---------------- Layouts ----------------
test('layout restore: same display, same-size display, else clamp to primary', () => {
  const A = { id: 1, primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const B = { id: 2, bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, workArea: { x: 1920, y: 0, width: 2560, height: 1400 } };
  const cap = LY.capture('chart', { x: 2000, y: 100, width: 1200, height: 800 }, [A, B]); assert.equal(cap.displayId, 2); assert.deepEqual(cap.rel, { x: 80, y: 100 });
  assert.deepEqual(LY.place(cap, [A, B]), { bounds: { x: 2000, y: 100, width: 1200, height: 800 }, displayId: 2, how: 'same' });
  const B2 = { ...B, id: 7, bounds: { ...B.bounds, x: -2560 }, workArea: { ...B.workArea, x: -2560 } };
  assert.deepEqual(LY.place(cap, [A, B2]), { bounds: { x: -2480, y: 100, width: 1200, height: 800 }, displayId: 7, how: 'size' });
  const p = LY.place({ ...cap, width: 3000, height: 2000 }, [A]); assert.equal(p.how, 'primary'); assert.deepEqual(p.bounds, { x: 0, y: 0, width: 1920, height: 1040 });
  const layout = { windows: [cap, { view: 'evil', rel: { x: 0, y: 0 }, width: 1, height: 1 }] }; assert.equal(LY.restore(layout, [A, B]).length, 1);
  const store = { [LY.signature([A, B])]: { windows: [cap], savedAt: 1 }, other: { windows: [], savedAt: 2 } };
  assert.ok(LY.pick(store, [B, A]).exact); assert.equal(LY.pick(store, [A]).key, 'other');
});

// ---------------- Pulse ----------------
test('market pulse: sector rotation quadrants, FII/DII, why-moving, bar replay fills', () => {
  const j = { data: [{ index: 'NIFTY 50', last: 25000, percentChange: 0.5, oneWeekAgoVal: 24750, perChange30d: 2 }, { index: 'NIFTY IT', last: 40000, percentChange: 1.5, oneWeekAgoVal: 38800, perChange30d: 5 }, { index: 'NIFTY BANK', last: 55000, percentChange: -0.4, oneWeekAgoVal: 55500, perChange30d: 3 }, { index: 'NIFTY METAL', last: 9000, percentChange: 0.2, oneWeekAgoVal: 8800, perChange30d: -4 }] };
  const s = PU.sectors(j); assert.equal(s.sectors[0].name, 'IT'); assert.equal(s.sectors[0].quadrant, 'leading');
  assert.equal(s.sectors.find((x) => x.name === 'BANK').quadrant, 'weakening'); assert.equal(s.sectors.find((x) => x.name === 'METAL').quadrant, 'improving'); assert.equal(PU.quadrant(-1, -1), 'lagging');
  const f = PU.flows(PU.demoFlows()); assert.equal(f.fii.net, -2124.55); assert.equal(f.dii.net, 3178.45); assert.match(f.text, /FII\/FPI -₹2,125 Cr/);
  assert.match(PU.whyMoving({ symbol: 'A', chgPct: 6, items: [{ radarCat: 'results', title: 'Q2 results', source: 'NSE' }] }), /likely “Q2 results”/);
  assert.match(PU.whyMoving({ symbol: 'A', chgPct: 1.4, sector: { name: 'IT', d1: 1.5 } }), /with its sector/);
  assert.match(PU.whyMoving({ symbol: 'A', chgPct: 9, volRatio: 5, niftyD1: 0.2 }), /no exchange filing/);
  const c = []; for (let i = 0; i < 10; i++) c.push({ o: 100 + i, h: 101 + i, l: 99 + i, c: 100.5 + i });
  const r = new PU.Replay(c, { start: 2 }); r.place({ side: 'BUY', qty: 10 }); r.step(); assert.equal(r.pos, 10); assert.equal(r.avg, 103);
  r.place({ side: 'SELL', qty: 10, type: 'LIMIT', price: 106.5 }); r.step(2); assert.equal(r.pos, 10); r.step(); assert.equal(r.pos, 0); assert.equal(r.realised, 35);
  r.place({ side: 'SELL', qty: 5, type: 'SL-M', trigger: 50 }); r.step(); assert.equal(r.orders.at(-1).status, 'OPEN');
  assert.throws(() => r.place({ side: 'BUY', qty: 0 }), /quantity/);
});
