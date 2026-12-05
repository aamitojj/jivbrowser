'use strict';
// v0.5.0 Trading (Zerodha Kite) – pure modules: ticker parser, depth, indicators, rules, risk guard, paper broker,
// charges, backtest, options, journal, market hours / AMO.
const test = require('node:test');
const assert = require('node:assert');
const T = require('../../src/shared/trading/ticker');
const depth = require('../../src/shared/trading/depth');
const ind = require('../../src/shared/trading/indicators');
const rules = require('../../src/shared/trading/rules');
const { RiskGuard, HARD } = require('../../src/shared/trading/riskGuard');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const charges = require('../../src/shared/trading/charges');
const backtest = require('../../src/shared/trading/backtest');
const options = require('../../src/shared/trading/options');
const journal = require('../../src/shared/trading/journal');
const market = require('../../src/shared/trading/market');

// 2026-10-27 (Tue) at a given IST time
const IST = (hh, mm, d = '2026-10-27') => Date.parse(`${d}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`);
const bids = [{ q: 500, p: 99.9, o: 5 }, { q: 400, p: 99.85, o: 4 }, { q: 300, p: 99.8, o: 3 }, { q: 200, p: 99.75, o: 2 }, { q: 100, p: 99.7, o: 1 }];
const asks = [{ q: 100, p: 100.0, o: 1 }, { q: 100, p: 100.05, o: 1 }, { q: 100, p: 100.1, o: 1 }, { q: 100, p: 100.15, o: 1 }, { q: 100, p: 100.2, o: 1 }];
const full = (over = {}) => T.buildFullPacket({ token: 738561, ltp: 99.95, ltq: 10, atp: 99.5, volume: 123456, tbq: 9000, tsq: 3000, open: 98, high: 101, low: 97.5, close: 98.5, exTs: 1790000000, bids, asks, ...over });

test('ticker: parses a 184-byte full packet with 5-level depth', () => {
  const p = full(); assert.strictEqual(p.length, 184);
  const [t] = T.parseBinary(T.buildFrame([p]), 1);
  assert.strictEqual(t.instrument_token, 738561); assert.strictEqual(t.mode, 'full');
  assert.strictEqual(t.last_price, 99.95); assert.strictEqual(t.volume_traded, 123456);
  assert.strictEqual(t.total_buy_quantity, 9000); assert.deepStrictEqual(t.ohlc, { open: 98, high: 101, low: 97.5, close: 98.5 });
  assert.strictEqual(t.depth.buy.length, 5); assert.strictEqual(t.depth.sell.length, 5);
  assert.deepStrictEqual(t.depth.buy[0], { quantity: 500, price: 99.9, orders: 5 });
  assert.strictEqual(t.exchange_timestamp, 1790000000 * 1000);
  assert.ok(Math.abs(t.change_pct - ((99.95 - 98.5) / 98.5) * 100) < 1e-9);
});
test('ticker: multiple packets, LTP-only packets, heartbeats and text', () => {
  const ltp = Buffer.alloc(8); ltp.writeUInt32BE(408065, 0); ltp.writeInt32BE(150025, 4);
  const ticks = T.parseBinary(T.buildFrame([full(), ltp]));
  assert.strictEqual(ticks.length, 2); assert.strictEqual(ticks[1].mode, 'ltp'); assert.strictEqual(ticks[1].last_price, 1500.25);
  assert.deepStrictEqual(T.parseBinary(Buffer.alloc(1)), []); // 1-byte heartbeat
  assert.deepStrictEqual(T.parseText('{"type":"order","data":{"order_id":"1"}}'), { type: 'order', data: { order_id: '1' } });
  assert.strictEqual(T.parseText('nope'), null);
});
test('ticker: currency segment uses a 10,000,000 divisor', () => {
  const tok = (1 << 8) | T.SEGMENT.CDS; assert.strictEqual(T.divisorOf(tok), 10000000);
});

test('depth: imbalance, spread, walls and microprice', () => {
  const [t] = T.parseBinary(T.buildFrame([full()]));
  const a = depth.analyse(t);
  assert.ok(a.imbalance5 > 2.9 && a.imbalance5 < 3.1, 'top-5 bid/ask ratio = 1500/500');
  assert.ok(Math.abs(a.spread - 0.1) < 1e-9);
  assert.ok(a.buySellRatio === 3);
  assert.ok(depth.hasWall(t, 'buy', 450, null)); assert.ok(!depth.hasWall(t, 'sell', 450, null));
});

test('indicators: SMA/EMA/RSI/MACD/Bollinger/ATR/Supertrend basics', () => {
  const v = Array.from({ length: 60 }, (_, i) => 100 + i);
  assert.strictEqual(ind.last(ind.sma(v, 5)), 157); assert.ok(ind.last(ind.ema(v, 10)) > 150);
  assert.strictEqual(Math.round(ind.last(ind.rsi(v, 14))), 100);
  const m = ind.macd(v); assert.ok(ind.last(m.macd) > 0);
  const bb = ind.bollinger(v, 20, 2); assert.ok(ind.last(bb.upper) > ind.last(bb.lower));
  const c = v.map((x, i) => ({ time: i * 86400, open: x - 0.5, high: x + 1, low: x - 1, close: x, volume: 1000 }));
  assert.ok(ind.last(ind.atr(c, 14)) > 0);
  assert.strictEqual(ind.last(ind.supertrend(c, 10, 3).dir), 1);
  assert.ok(ind.crossed([1, 2, 3], [2, 2, 2], 'above'));
});

function ruleBase(over = {}) { return { id: 'r1', name: 't', exchange: 'NSE', tradingsymbol: 'X', instrument_token: 738561, side: 'BUY', qty: 1, product: 'MIS', orderType: 'LIMIT', limitPrice: 100, conditions: [], logic: 'AND', enabled: true, ...over }; }
test('rules: price trigger fires once on the edge, LIMIT entry order built', () => {
  const e = new rules.RulesEngine({ now: () => IST(10, 0) });
  e.upsert(ruleBase({ conditions: [{ type: 'price', op: '<=', value: 100 }] })); e.setEnabled('r1', true);
  const [t] = T.parseBinary(T.buildFrame([full()]));
  const out = e.onTick(t);
  assert.strictEqual(out.length, 1); assert.strictEqual(out[0].kind, 'entry');
  assert.strictEqual(out[0].order.transaction_type, 'BUY'); assert.strictEqual(out[0].order.order_type, 'LIMIT');
  assert.strictEqual(e.onTick(t).length, 0, 'rule is pending – no double fire');
});
test('rules: depth conditions with AND / OR logic', () => {
  const [t] = T.parseBinary(T.buildFrame([full()]));
  const ctx = { tick: t, a: depth.analyse(t) };
  const imb = { type: 'depth_imbalance', op: '>=', value: 2 }; const spr = { type: 'spread', op: '<=', value: 0.01 };
  assert.strictEqual(rules.evalRule({ logic: 'AND', conditions: [imb, spr] }, ctx), false);
  assert.strictEqual(rules.evalRule({ logic: 'OR', conditions: [imb, spr] }, ctx), true);
  assert.strictEqual(rules.evalCond({ type: 'wall', side: 'buy', minQty: 450 }, ctx), true);
  assert.strictEqual(rules.evalCond({ type: 'buy_sell_ratio', op: '>=', value: 2.5 }, ctx), true);
});
test('rules: validateRule rejects missing symbol/conditions', () => {
  const errs = rules.validateRule({ conditions: [] }); assert.ok(errs.length >= 1);
});

test('riskGuard: limits, duplicate, rate, hours and kill switch', () => {
  let now = IST(10, 0); const g = new RiskGuard({ maxQty: 10, maxOrderValue: 5000, maxOrdersPerDay: 3, dupWindowMs: 3000 }, { now: () => now });
  const o = { exchange: 'NSE', tradingsymbol: 'X', transaction_type: 'BUY', quantity: 5, order_type: 'LIMIT', price: 100 };
  assert.ok(g.check(o).ok); g.record(o);
  assert.strictEqual(g.check(o).code, 'duplicate');
  assert.strictEqual(g.check({ ...o, quantity: 11 }).code, 'maxQty');
  assert.strictEqual(g.check({ ...o, quantity: 6, price: 1000 }).code, 'maxValue');
  assert.strictEqual(g.check({ ...o, quantity: 1.5 }).code, 'qty');
  now = IST(17, 0); assert.strictEqual(g.check({ ...o, quantity: 2 }).code, 'hours');
  assert.ok(g.check({ ...o, quantity: 2 }, { allowAfterHours: true }).ok);
  now = IST(10, 5); g.kill('test'); assert.strictEqual(g.check({ ...o, quantity: 3 }).code, 'killed');
  g.resume(); assert.ok(g.check({ ...o, quantity: 3 }).ok);
  g.setLimits({ maxOps: 1000 }); assert.ok(g.limits.maxOps <= HARD.maxOps, 'hard cap < 10 orders/sec (SEBI)');
});
test('riskGuard: daily loss halts new entries but allows exits', () => {
  const g = new RiskGuard({ maxDailyLoss: 1000 }, { now: () => IST(11, 0) });
  g.updatePnl(-1500);
  const o = { exchange: 'NSE', tradingsymbol: 'X', transaction_type: 'SELL', quantity: 1, order_type: 'LIMIT', price: 10 };
  assert.strictEqual(g.check(o).code, 'halted'); assert.ok(g.check(o, { exit: true }).ok);
});

test('paper broker: market fills at the touch, limit waits, positions & P&L', () => {
  const b = new PaperBroker({ now: () => IST(10, 0) }); const sym = 'NSE:X';
  const [t] = T.parseBinary(T.buildFrame([full()])); b.setTick(sym, t);
  const m = b.place({ exchange: 'NSE', tradingsymbol: 'X', transaction_type: 'BUY', quantity: 10, order_type: 'MARKET', product: 'MIS' });
  const om = b.orders().find((x) => x.order_id === (m.order_id || m));
  assert.strictEqual(om.status, 'COMPLETE'); assert.strictEqual(om.average_price, 100);
  const l = b.place({ exchange: 'NSE', tradingsymbol: 'X', transaction_type: 'SELL', quantity: 10, order_type: 'LIMIT', price: 101, product: 'MIS' });
  assert.ok(b.openOrders().some((x) => x.order_id === (l.order_id || l)));
  b.onTick(sym, { ...t, last_price: 101.5, depth: { buy: [{ price: 101.5, quantity: 100, orders: 1 }], sell: [{ price: 101.6, quantity: 100, orders: 1 }] } });
  assert.strictEqual(b.openOrders().length, 0);
  assert.ok(b.dayPnl() >= 10 - 1e-9);
});

test('charges: intraday & delivery are sane and break-even > 0', () => {
  const d = charges.calc({ segment: 'equity_delivery', exchange: 'NSE', buy: 1000, sell: 1010, qty: 100 });
  assert.strictEqual(d.brokerage, 0); assert.ok(d.stt >= 200 && d.stt <= 202); assert.ok(d.net < d.gross);
  const i = charges.calc({ segment: 'equity_intraday', exchange: 'NSE', buy: 1000, sell: 1010, qty: 100 });
  assert.ok(i.brokerage <= 40); assert.ok(i.pointsToBreakeven > 0);
  assert.throws(() => charges.calc({ segment: 'nope', buy: 1, sell: 1, qty: 1 }));
  assert.strictEqual(charges.segmentFor('NSE', 'CNC', 'EQ'), 'equity_delivery');
  const ps = charges.positionSize({ capital: 100000, riskPct: 1, entry: 100, stop: 98 });
  assert.strictEqual(ps.qty || ps, 500);
});

test('backtest: runs a rule on candles and returns curve + stats', () => {
  const c = []; for (let i = 0; i < 200; i++) { const x = 100 + 10 * Math.sin(i / 10) + i * 0.05; c.push({ time: 1700000000 + i * 86400, open: x, high: x + 1, low: x - 1, close: x, volume: 1000 }); }
  const r = backtest.run(c, { side: 'BUY', exchange: 'NSE', tradingsymbol: 'X', product: 'CNC', qty: 10, conditions: [{ type: 'cross', fast: { kind: 'ema', n: 5 }, slow: { kind: 'ema', n: 20 }, dir: 'above' }], exit: { stopPct: 3, targetPct: 5 } });
  assert.ok(Array.isArray(r.trades)); assert.ok(Array.isArray(r.curve)); assert.strictEqual(r.curve.length > 0, true);
  assert.ok(r.trades.length >= 1, 'sine wave produces crossovers');
});

test('options: Black-Scholes, IV round-trip, PCR and max pain', () => {
  const p = options.bs('CE', 100, 100, 30 / 365, 0.065, 0.2).price; assert.ok(p > 2 && p < 4);
  const v = options.iv('CE', p, 100, 100, 30 / 365); assert.ok(Math.abs(v - 0.2) < 0.01);
  const list = []; const quotes = {}; const oi = { 90: [100, 900], 100: [500, 500], 110: [900, 100] };
  for (const k of [90, 100, 110]) for (const [j, ty] of ['CE', 'PE'].entries()) { const ts = `NIFTY26OCT${k}${ty}`; list.push({ exchange: 'NFO', tradingsymbol: ts, strike: k, instrument_type: ty, lot_size: 75 }); quotes['NFO:' + ts] = { last_price: 1, oi: oi[k][j] }; }
  const ch = options.build(list, quotes, 101);
  assert.strictEqual(ch.maxPain, 100); assert.strictEqual(ch.pcr, 1); assert.strictEqual(ch.atm, 100); assert.strictEqual(ch.rows.length, 3);
});

test('journal: CSV export escapes and stats', () => {
  const csv = journal.toCsv([{ ts: 0, symbol: 'X', side: 'BUY', qty: 1, entry: 10, exit: 12, pnl: 2, notes: 'a "quoted", note\nline' }]);
  assert.ok(csv.startsWith(journal.COLS.join(','))); assert.ok(csv.includes('"a ""quoted"", note'));
  assert.ok(!/^[=+\-@]/m.test(csv.split('\r\n')[1]), 'no formula injection at cell start');
  const s = journal.stats([{ pnl: 10 }, { pnl: -5 }, { pnl: 5 }]); assert.ok(s.trades === 3 || s.n === 3);
});

test('market: sessions, holidays, AMO windows and variety', () => {
  assert.strictEqual(market.status(IST(9, 3), 'NSE').session, 'pre-open');
  assert.strictEqual(market.status(IST(10, 0), 'NSE').session, 'open');
  assert.ok(market.isHoliday('2026-01-26'), 'Republic Day');
  assert.strictEqual(market.varietyNow(IST(7, 0), 'NSE', { orderType: 'LIMIT' }).variety, 'amo');
  assert.strictEqual(market.varietyNow(IST(10, 0), 'NSE', { orderType: 'LIMIT' }).variety, 'regular');
  assert.ok(market.msToOpen(IST(9, 0), 'NSE') === 15 * 60e3);
  assert.strictEqual(market.status(IST(10, 0, '2026-10-25'), 'NSE').canTrade, false, 'Sunday');
});
