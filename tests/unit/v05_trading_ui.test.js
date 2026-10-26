'use strict';
// v0.5.0 Trading UI back-end: stock detail view-model (NSE public data + Kite quote), pivots / technical summary,
// "Tomorrow" next-day list (GIFT Nifty cues, levels, plans), Kite /margins/orders JSON body, renderer file safety.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const stock = require('../../src/shared/trading/stock');
const tomorrow = require('../../src/shared/trading/tomorrow');
const kite = require('../../src/main/trading/kite');
const INFY = require('../fixtures/nse_symbol_infy.json');
const MS = require('../fixtures/nse_market_status.json');

function candles(n = 260, start = 100, drift = 0.002) {
  const out = []; let p = start; const t0 = Date.parse('2025-09-01T03:45:00Z');
  for (let i = 0; i < n; i++) { const o = p; p = p * (1 + drift + Math.sin(i / 5) * 0.01); const hi = Math.max(o, p) * 1.01; const lo = Math.min(o, p) * 0.99; out.push({ time: Math.floor((t0 + i * 86400e3) / 1000), open: o, high: hi, low: lo, close: p, volume: 100000 + (i % 7) * 10000 }); }
  return out;
}

test('stock.fromNseSymbolData parses NSE public quote: circuits, delivery, fundamentals', () => {
  const d = stock.fromNseSymbolData(INFY);
  assert.strictEqual(d.symbol, 'INFY'); assert.strictEqual(d.ltp, 1153.8); assert.strictEqual(d.prevClose, 1153.35);
  assert.strictEqual(d.lowerCircuit, 1038.05); assert.strictEqual(d.upperCircuit, 1268.65); assert.strictEqual(d.priceBand, '1038.05-1268.65');
  assert.strictEqual(d.deliveryPct, 52.81); assert.strictEqual(d.pe, 15.21); assert.strictEqual(d.sectorPe, 14.78);
  assert.strictEqual(d.sectorIndex, 'NIFTY IT'); assert.strictEqual(d.sector, 'Information Technology'); assert.strictEqual(d.marketCap, 4682439515696.4);
  assert.strictEqual(d.yearHigh, 1728); assert.strictEqual(d.yearLow, 980.4); assert.strictEqual(d.yearLowDate, '29-Sep-2026');
  assert.strictEqual(stock.fromNseSymbolData(null), null);
  assert.strictEqual(stock.fromNseSymbolData({ equityResponse: [] }), null);
});

test('stock.pivots: classic floor pivots and CPR', () => {
  const p = stock.pivots({ high: 110, low: 90, close: 100 });
  assert.deepStrictEqual([p.P, p.R1, p.R2, p.R3, p.S1, p.S2, p.S3], [100, 110, 120, 130, 90, 80, 70]);
  const q = stock.pivots({ high: 105, low: 95, close: 104 }); assert.ok(q.cprTop >= q.cprBottom); assert.ok(q.cprWidthPct > 0);
});

test('stock.technicalSummary: uptrend is bullish, downtrend bearish, short history is safe', () => {
  const up = stock.technicalSummary(candles(260, 100, 0.004)); const dn = stock.technicalSummary(candles(260, 300, -0.004));
  assert.ok(up.ok && up.score > 0, `up score ${up.score}`); assert.ok(dn.ok && dn.score < 0, `down score ${dn.score}`);
  assert.ok(up.atr > 0 && up.ema200 > 0 && up.points.length > 2);
  assert.deepStrictEqual(stock.technicalSummary(candles(10)).ok, false);
});

test('stock.detail merges Kite quote over NSE data and computes 52W / volume ratio / pivots', () => {
  const nse = stock.fromNseSymbolData(INFY); const c = candles();
  const quote = { last_price: 1160, ohlc: { open: 1150, high: 1165, low: 1149, close: 1153.35 }, volume: 500000, lower_circuit_limit: 1038.05, upper_circuit_limit: 1268.65 };
  const d = stock.detail({ inst: { exchange: 'NSE', tradingsymbol: 'INFY', instrument_token: 408065 }, quote, nse, candles: c });
  assert.strictEqual(d.ltp, 1160); assert.strictEqual(d.upperCircuit, 1268.65); assert.strictEqual(d.yearHigh, 1728);
  assert.strictEqual(d.fundamentals.pe, 15.21); assert.strictEqual(d.fundamentals.sector, 'Information Technology'); assert.strictEqual(d.demo, false);
  assert.ok(d.volRatio > 0); assert.ok(d.pivots && d.pivots.P > 0); assert.ok(d.from52wHighPct < 0);
  const noNse = stock.detail({ inst: { exchange: 'NSE', tradingsymbol: 'X', instrument_token: 9000001 }, candles: c });
  assert.strictEqual(noNse.fundamentals, null, 'fundamentals skipped gracefully'); assert.strictEqual(noNse.demo, true); assert.ok(noNse.ltp > 0);
});

test('tomorrow.globalCues: GIFT Nifty implied gap from the public NSE market status', () => {
  const c = tomorrow.globalCues(MS);
  assert.strictEqual(c.gift.last, 22614); assert.strictEqual(c.gift.pct, 0.22); assert.strictEqual(c.nifty.close, 22600);
  assert.strictEqual(c.impliedGapPct, 0.22); assert.strictEqual(c.premiumPct, 0.06); assert.match(c.notes[0], /gap-up/);
  const none = tomorrow.globalCues({ marketState: [] }); assert.strictEqual(none.impliedGapPct, null); assert.match(none.notes[0], /not available/);
  assert.strictEqual(tomorrow.globalCues(null), null);
});

test('tomorrow.row/build: bias, ATR range, levels, gap, events and a ready plan', () => {
  const cues = tomorrow.globalCues(MS); const c = candles(260, 100, 0.004);
  const setup = { net: 0.6, confidence: 70, direction: 'BUY', entry: 101, entryType: 'SL', stop: 97, targets: [109], qty: 10, rr: 2, actionable: true, reasons: ['trend'], warnings: [], planInput: { exchange: 'NSE', tradingsymbol: 'AAA', side: 'BUY', qty: 10, entry: { type: 'SL', trigger: 101, price: 101.5 }, stop: { trigger: 97 } } };
  const risk = { level: 'high', events: [{ title: 'Board meeting – results', eventDate: '2026-10-27', daysAway: 1, category: 'results' }] };
  const a = tomorrow.row({ inst: { exchange: 'NSE', tradingsymbol: 'AAA', instrument_token: 1 }, candles: c, setup, risk, cues });
  assert.strictEqual(a.bias, 'Bullish'); assert.ok(a.range.low < a.close && a.range.high > a.close); assert.strictEqual(a.expectedGapPct, 0.22);
  assert.ok(a.expectedOpen > a.close); assert.strictEqual(a.support.length, 2); assert.ok(a.plan && /Tomorrow plan/.test(a.plan.note));
  assert.ok(a.notes.some((n) => /Event within a day/.test(n)));
  const b = tomorrow.row({ inst: { exchange: 'NSE', tradingsymbol: 'BBB', instrument_token: 2 }, candles: candles(260, 300, -0.004), cues: null });
  assert.strictEqual(b.bias, 'Bearish'); assert.strictEqual(b.plan, null); assert.strictEqual(b.expectedGapPct, null);
  const s = tomorrow.row({ inst: { exchange: 'NSE', tradingsymbol: 'CCC' }, candles: [] }); assert.strictEqual(s.skip, true);
  const t = tomorrow.build({ rows: [b, s, a], cues, at: 1, session: '2026-10-26' });
  assert.deepStrictEqual(t.rows.map((r) => r.symbol), ['AAA', 'BBB']); assert.strictEqual(t.counts.plans, 1); assert.strictEqual(t.skipped[0].symbol, 'CCC');
  assert.strictEqual(t.calendar[0].symbol, 'AAA'); assert.match(t.label, /not investment advice/);
});

test('kite.orderMargins posts a JSON body to /margins/orders', async () => {
  let seen; const k = new kite.Kite({ apiKey: 'k', accessToken: 't', transport: async (m, u, o) => { seen = { m, u, o }; return { status: 200, text: JSON.stringify({ status: 'success', data: [{ total: 1234.5, charges: { total: 3.2 } }] }) }; } });
  const r = await k.orderMargins([{ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'BUY', product: 'MIS', order_type: 'LIMIT', quantity: '5', price: 1500 }]);
  assert.strictEqual(seen.m, 'POST'); assert.match(seen.u, /\/margins\/orders$/); assert.strictEqual(seen.o.headers['Content-Type'], 'application/json');
  const body = JSON.parse(seen.o.body); assert.strictEqual(body[0].quantity, 5); assert.strictEqual(body[0].variety, 'regular'); assert.strictEqual(body[0].tradingsymbol, 'INFY');
  assert.strictEqual(r[0].total, 1234.5);
});

test('trading renderer: CSP self-only, textContent only, scripts in order, not affiliated note', () => {
  const dir = path.join(__dirname, '../../src/renderer/trading'); const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.match(html, /script-src 'self'/); assert.match(html, /connect-src 'none'/);
  const order = ['lightweight-charts', 'ui.js', 'views.js', 'trading.js'].map((s) => html.indexOf(s)); assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), 'script order');
  for (const f of ['ui.js', 'views.js', 'trading.js']) { const js = fs.readFileSync(path.join(dir, f), 'utf8'); assert.ok(!/\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML\(|\beval\(|new Function\(/.test(js), `${f} uses no HTML injection`); assert.ok(!/\brequire\(['"]|\bprocess\.(env|versions|platform)\b/.test(js), `${f} has no node access`); }
  assert.match(html, /not affiliated with Zerodha/);
  for (const id of ['modePill', 'killBtn', 'themeBtn', 'wlList', 'wlSpacer', 'drawer']) assert.match(html, new RegExp(`id="${id}"`));
  const tjs = fs.readFileSync(path.join(dir, 'trading.js'), 'utf8');
  for (const t of ['dash', 'chart', 'depth', 'orders', 'positions', 'holdings', 'rules', 'planner', 'scanner', 'tomorrow', 'journal', 'tools']) assert.ok(tjs.includes(`['${t}',`), `tab ${t}`);
  assert.match(fs.readFileSync(path.join(dir, 'ui.js'), 'utf8'), /requestAnimationFrame/);
});
