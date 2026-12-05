'use strict';
// v0.5.0 Trading – Kite client (mocked transport), WebSocket reconnect, executor, pre-market planner, AI guard,
// universes, pre-open and post-close scanners.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const kite = require('../../src/main/trading/kite');
const { TickerConn } = require('../../src/main/trading/tickerConn');
const { Executor, redact } = require('../../src/main/trading/executor');
const { RiskGuard } = require('../../src/shared/trading/riskGuard');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const P = require('../../src/shared/trading/planner');
const T = require('../../src/shared/trading/ticker');
const guard = require('../../src/shared/guard');
const tools = require('../../src/shared/agentTools');
const universe = require('../../src/shared/trading/universe');
const preopen = require('../../src/shared/trading/preopen');
const eod = require('../../src/shared/trading/eod');
const IST = (hh, mm, d = '2026-10-27') => Date.parse(`${d}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`);

test('kite: checksum = sha256(api_key + request_token + api_secret)', () => {
  const want = crypto.createHash('sha256').update('keyREQtokenSECRET').digest('hex');
  assert.strictEqual(kite.checksum('key', 'REQtoken', 'SECRET'), want);
  assert.ok(kite.loginUrl('abc').startsWith('https://kite.zerodha.com/connect/login?v=3&api_key=abc'));
});
test('kite: parseRedirect accepts only a well-formed request_token', () => {
  assert.deepStrictEqual(kite.parseRedirect('http://127.0.0.1:5010/kite/callback?request_token=abcDEF123456&action=login&status=success'), { requestToken: 'abcDEF123456' });
  assert.deepStrictEqual(kite.parseRedirect('http://127.0.0.1:5010/kite/callback?request_token=abcDEF123456&status=cancelled'), { error: 'cancelled' });
  assert.strictEqual(kite.parseRedirect('http://x/?request_token=../../etc'), null);
  assert.strictEqual(kite.parseRedirect('not a url'), null);
});
test('kite: exchangeToken posts the checksum (secret never sent) and sets the token', async () => {
  const calls = [];
  const k = new kite.Kite({ apiKey: 'key', transport: async (m, u, o) => { calls.push({ m, u, o }); return { status: 200, text: JSON.stringify({ status: 'success', data: { access_token: 'AT1', user_id: 'AB1234' } }) }; } });
  await k.exchangeToken('REQtoken1', 'SECRET');
  assert.strictEqual(k.accessToken, 'AT1');
  assert.strictEqual(calls[0].m, 'POST'); assert.ok(calls[0].u.endsWith('/session/token'));
  assert.ok(!calls[0].o.body.includes('SECRET'), 'the api_secret is never transmitted');
  assert.ok(calls[0].o.body.includes('checksum=' + kite.checksum('key', 'REQtoken1', 'SECRET')));
  assert.strictEqual(k.headers().Authorization, 'token key:AT1'); assert.strictEqual(k.headers()['X-Kite-Version'], '3');
});
test('kite: placeOrderRaw sends a prebuilt body; TokenException flags expiry', async () => {
  let seen = null; let n = 0;
  const k = new kite.Kite({ apiKey: 'k', accessToken: 't', transport: async (m, u, o) => { n++; seen = { m, u, o }; if (n === 2) return { status: 403, text: JSON.stringify({ status: 'error', error_type: 'TokenException', message: 'expired' }) }; return { status: 200, text: '{"status":"success","data":{"order_id":"151220000000000"}}' }; } });
  const body = kite.form({ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'BUY', quantity: 1, order_type: 'LIMIT', price: 1500, product: 'CNC' });
  const d = await k.placeOrderRaw('regular', body);
  assert.strictEqual(d.order_id, '151220000000000'); assert.strictEqual(seen.o.body, body); assert.ok(seen.u.endsWith('/orders/regular'));
  let expired = false; k.onTokenError = () => { expired = true; };
  await assert.rejects(k.orders(), (e) => e.tokenExpired === true); assert.ok(expired);
});
test('kite: gttOco builds a two-leg SELL exit with limit buffer', () => {
  const g = kite.gttOco({ exchange: 'NSE', tradingsymbol: 'INFY', ltp: 1500, qty: 2, product: 'CNC', side: 'BUY', target: 1600, stop: 1450 });
  assert.strictEqual(g.type, 'two-leg'); assert.deepStrictEqual(g.condition.trigger_values, [1450, 1600]);
  assert.ok(g.orders.every((o) => o.transaction_type === 'SELL' && o.quantity === 2));
  assert.ok(g.orders[0].price < 1450);
});
test('kite: parseInstruments reads the CSV dump', () => {
  const csv = 'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange\n408065,1594,INFY,INFOSYS,0,,0,0.05,1,EQ,NSE,NSE\n';
  const [i] = kite.parseInstruments(csv);
  assert.strictEqual(i.instrument_token, 408065); assert.strictEqual(i.tradingsymbol, 'INFY'); assert.strictEqual(Number(i.exchange_token), 1594);
});

function fakeWsFactory(list) { return (u) => { const ws = { url: u, readyState: 0, sent: [], send(x) { this.sent.push(JSON.parse(x)); }, close() { this.readyState = 3; if (this.onclose) this.onclose({ code: 1006 }); } }; list.push(ws); return ws; }; }
test('tickerConn: subscribes on open, parses binary ticks, reconnects with backoff, resubscribes', () => {
  const socks = []; const timers = []; const ticks = []; const states = [];
  const c = new TickerConn({ apiKey: 'k', accessToken: 't', wsFactory: fakeWsFactory(socks), onTicks: (t) => ticks.push(...t), onStatus: (s) => states.push(s.state), setTimer: (f, d) => { timers.push({ f, d }); return timers.length; }, clearTimer: () => {} });
  c.subscribe([408065]); c.connect();
  assert.ok(socks[0].url.includes('api_key=k') && socks[0].url.includes('access_token=t'));
  socks[0].readyState = 1; socks[0].onopen();
  assert.ok(socks[0].sent.some((m) => m.a === 'subscribe' && m.v.includes(408065)));
  assert.ok(socks[0].sent.some((m) => m.a === 'mode' && m.v[0] === 'full'));
  const pkt = T.buildFullPacket({ token: 408065, ltp: 1500, bids: [], asks: [] });
  socks[0].onmessage({ data: new Uint8Array(T.buildFrame([pkt])).buffer });
  assert.strictEqual(ticks.length, 1); assert.strictEqual(ticks[0].last_price, 1500);
  socks[0].onclose({ code: 1006 });
  assert.ok(states.includes('reconnecting')); assert.strictEqual(timers.length, 1); assert.ok(timers[0].d >= 800 && timers[0].d <= 30000);
  timers[0].f(); socks[1].readyState = 1; socks[1].onopen();
  assert.ok(socks[1].sent.some((m) => m.a === 'subscribe' && m.v.includes(408065)), 'resubscribed after reconnect');
  c.subscribe([9000001]); assert.ok(!socks[1].sent.some((m) => m.v && m.v.includes && m.v.includes(9000001)), 'demo tokens never go to Kite');
  c.close(); assert.strictEqual(states[states.length - 1], 'closed');
});
test('tickerConn: auth failure (1008) does not loop', () => {
  const socks = []; const timers = [];
  const c = new TickerConn({ apiKey: 'k', accessToken: 'bad', wsFactory: fakeWsFactory(socks), setTimer: (f, d) => { timers.push(d); }, clearTimer: () => {} });
  c.connect(); socks[0].onclose({ code: 1008 }); assert.strictEqual(timers.length, 0); assert.strictEqual(c.state, 'auth-failed');
});

function mkExec(over = {}) {
  const now = over.now || (() => IST(10, 0)); const audits = [];
  const g = new RiskGuard({}, { now }); const paper = new PaperBroker({ now });
  paper.setTick('NSE:INFY', { last_price: 1500, depth: { buy: [{ price: 1499.9, quantity: 100, orders: 1 }], sell: [{ price: 1500, quantity: 100, orders: 1 }] } });
  const ex = new Executor({ guard: g, paper, now, audit: (e) => audits.push(e), ...over });
  return { ex, g, paper, audits };
}
const ord = { exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'BUY', quantity: 1, order_type: 'LIMIT', price: 1500, product: 'CNC' };
test('executor: paper mode by default, latency recorded, audit redacts secrets', async () => {
  const { ex, audits } = mkExec();
  const r = await ex.place(ord, { recvTs: IST(10, 0) - 3 });
  assert.ok(r.ok); assert.strictEqual(r.live, false); assert.ok(r.latency.tickToSend >= 3);
  assert.ok(audits.some((a) => a.action === 'place'));
  assert.deepStrictEqual(redact({ api_secret: 'x', access_token: 'y', price: 1 }), { api_secret: '[redacted]', access_token: '[redacted]', price: 1 });
});
test('executor: guard blocks before any broker call; live without login fails safely', async () => {
  let called = 0; const { ex, g } = mkExec({ mode: () => 'live', kite: () => ({ placeOrder: async () => { called++; return { order_id: '1' }; } }) });
  g.kill('t'); const b = await ex.place(ord); assert.strictEqual(b.ok, false); assert.strictEqual(b.code, 'killed'); assert.strictEqual(called, 0);
  g.resume(); const ok = await ex.place(ord); assert.ok(ok.ok); assert.strictEqual(ok.live, true); assert.strictEqual(called, 1);
  const { ex: ex2 } = mkExec({ mode: () => 'live', kite: () => null });
  const r2 = await ex2.place({ ...ord, price: 1501 }); assert.strictEqual(r2.ok, false); assert.match(r2.reason, /Not logged in/);
});
test('executor: AMO outside its window is blocked', async () => {
  const { ex } = mkExec({ now: () => IST(9, 5) });
  const r = await ex.place(ord, { variety: 'amo' }); assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'amo');
  const { ex: ex2 } = mkExec({ now: () => IST(7, 30) });
  const r2 = await ex2.place(ord, { variety: 'amo' }); assert.ok(r2.ok, JSON.stringify(r2)); assert.match(r2.order_id, /^PAPERAMO/);
});

const plan = (over = {}) => ({ mode: 'server', exchange: 'NSE', tradingsymbol: 'INFY', instrument_token: 408065, side: 'BUY', qty: 10, product: 'CNC', entry: { type: 'LIMIT', price: 1500 }, stop: { trigger: 1470, type: 'SL-M' }, target: { price: 1560 }, ...over });
test('planner: validation (stop side, server-mode limits, 0.25% GTT gap)', () => {
  assert.match(P.validatePlan(plan({ stop: { trigger: 1510 } })).errs.join(' '), /stop-loss must be below/);
  assert.match(P.validatePlan(plan({ product: 'MIS' })).errs.join(' '), /not available for MIS/);
  assert.match(P.validatePlan(plan({ stop: { trigger: 1499 } })).errs.join(' '), /0.25%/);
  assert.match(P.validatePlan(plan({ side: 'SELL', stop: { trigger: 1530 }, target: { price: 1450 } })).errs.join(' '), /only allowed in F&O/);
  assert.strictEqual(P.validatePlan(plan()).errs.length, 0);
});
test('planner: server mode – AMO before open, GTT OCO after the fill', () => {
  const pl = new P.Planner({ now: () => IST(7, 30) });
  const p = pl.create(plan()); assert.strictEqual(p.state, 'draft');
  const acts = pl.arm(p.id); assert.strictEqual(acts[0].op, 'place'); assert.strictEqual(acts[0].variety, 'amo');
  pl.onPlaced(p.id, 'entry', 'O1'); assert.strictEqual(p.state, 'entry_open');
  const a2 = pl.onOrderUpdate({ order_id: 'O1', status: 'COMPLETE', filled_quantity: 10, average_price: 1499 });
  assert.strictEqual(a2[0].op, 'gtt'); assert.strictEqual(a2[0].params.qty, 10);
  pl.onPlaced(p.id, 'oco', 'G1'); assert.strictEqual(p.state, 'protected');
  pl.onGttStatus(p.id, 'triggered'); assert.strictEqual(p.state, 'done');
});
test('planner: local mode fires on the first tick after open; partial fill sizes exits; OCO cancels other leg', () => {
  let now = IST(9, 10); const pl = new P.Planner({ now: () => now });
  const p = pl.create(plan({ mode: 'local', product: 'MIS', entry: { type: 'MARKET' } }), { ltp: 1500 });
  pl.arm(p.id); assert.strictEqual(p.state, 'armed');
  assert.strictEqual(pl.onTick({ instrument_token: 408065, last_price: 1500 }).length, 0, 'pre-open: nothing fires');
  now = IST(9, 15) + 50; const acts = pl.onTick({ instrument_token: 408065, last_price: 1500, recv_ts: now });
  assert.strictEqual(acts.length, 1); assert.strictEqual(acts[0].variety, 'regular');
  pl.onPlaced(p.id, 'entry', 'E1');
  const ex = pl.onOrderUpdate({ order_id: 'E1', status: 'CANCELLED', filled_quantity: 4, average_price: 1501 });
  assert.deepStrictEqual(ex.map((a) => a.role), ['sl', 'target']); assert.ok(ex.every((a) => a.order.quantity === 4));
  pl.onPlaced(p.id, 'sl', 'S1'); pl.onPlaced(p.id, 'target', 'T1'); assert.strictEqual(p.state, 'protected');
  const c = pl.onOrderUpdate({ order_id: 'T1', status: 'COMPLETE', average_price: 1560 });
  assert.deepStrictEqual(c, [{ op: 'cancel', role: 'sl', orderId: 'S1', plan: p.id }]); assert.strictEqual(p.outcome, 'target');
});
test('planner: a failed protective order raises a critical alert', () => {
  const pl = new P.Planner({ now: () => IST(10, 0) });
  const p = pl.create(plan({ mode: 'local', product: 'MIS' })); pl.arm(p.id);
  const a = pl.onPlaceFailed(p.id, 'sl', 'RMS reject'); assert.strictEqual(a[0].level, 'critical'); assert.strictEqual(p.state, 'unprotected');
});
test('planner: NTP offset formula', () => {
  assert.deepStrictEqual(P.ntpOffset(1000, 1060, 1061, 1021), { offset: 50, delay: 20 });
});

test('AI guard: the agent may only PROPOSE trades', () => {
  assert.ok(tools.NAMES.has('propose_trade')); assert.ok(!tools.NAMES.has('place_order'));
  const ok = guard.check({ tool: 'propose_trade', args: { tradingsymbol: 'INFY', side: 'BUY', qty: 1 } }, {});
  assert.strictEqual(ok.decision, 'allow');
  assert.strictEqual(guard.check({ tool: 'propose_trade', args: { tradingsymbol: 'INFY', side: 'BUY', qty: 1.5 } }, {}).decision, 'block');
  for (const t of ['place_order', 'modify_order', 'cancel_order', 'trade']) assert.strictEqual(guard.check({ tool: t, args: {} }, {}).decision, 'block');
});

test('universe: constituents parsing, filters and thin-stock cap', () => {
  const csv = 'Company Name,Industry,Symbol,Series,ISIN Code\nAlpha Ltd,IT,ALPHA,EQ,INE1\nBeta Ltd,Chem,BETA,BE,INE2\n';
  const s = universe.parseConstituents(csv, 'NIFTY SMALLCAP 250'); assert.strictEqual(s.length, 2); assert.strictEqual(s[0].symbol, 'ALPHA');
  const r = universe.applyFilters(s, {}); assert.deepStrictEqual(r.pass.map((x) => x.symbol), ['ALPHA']); assert.strictEqual(r.rejected[0].symbol, 'BETA');
  assert.strictEqual(universe.thinCap({ qty: 1000, price: 100, avgDailyVolume: 20000, maxPctAdv: 1 }).qty, 200);
});
test('pre-open: parse NSE JSON and rank gaps with imbalance agreement', () => {
  const j = { data: [
    { metadata: { symbol: 'UPCO', iep: 110, previousClose: 100, finalQuantity: 100000 }, detail: { preOpenMarket: { IEP: 110, prevClose: 100, totalBuyQuantity: 50000, totalSellQuantity: 10000, finalQuantity: 100000 } } },
    { metadata: { symbol: 'DNCO', iep: 95, previousClose: 100, finalQuantity: 100000 }, detail: { preOpenMarket: { IEP: 95, prevClose: 100, totalBuyQuantity: 40000, totalSellQuantity: 20000, finalQuantity: 100000 } } },
    { metadata: { symbol: 'FLAT', iep: 100.2, previousClose: 100, finalQuantity: 100000 }, detail: { preOpenMarket: { IEP: 100.2, prevClose: 100, totalBuyQuantity: 1, totalSellQuantity: 1, finalQuantity: 100000 } } }] };
  const rows = preopen.fromNse(j); assert.strictEqual(rows.length, 3); assert.strictEqual(rows[0].gapPct, 10);
  const r = preopen.rank(rows); assert.deepStrictEqual(r.gapUps.map((x) => x.symbol), ['UPCO']); assert.deepStrictEqual(r.gapDowns.map((x) => x.symbol), ['DNCO']);
  assert.ok(r.gapDowns[0].reasons.some((x) => /disagrees/.test(x)));
  const u = preopen.rank(rows, { universe: new Set(['DNCO']) }); assert.strictEqual(u.gapUps.length, 0);
});
test('post-close: breakout on volume scores as a BUY idea with stop/target', () => {
  const c = []; for (let i = 0; i < 60; i++) c.push({ time: i, open: 100, high: 101, low: 99, close: 100 + (i % 2 ? 0.3 : -0.3), volume: 10000 });
  c.push({ time: 61, open: 100, high: 106.5, low: 99.8, close: 106, volume: 80000 });
  const s = eod.score('ALPHA', c); assert.strictEqual(s.side, 'BUY'); assert.ok(s.score > 3); assert.ok(s.reasons.length >= 2);
  assert.strictEqual(eod.score('X', c.slice(0, 10)).skip, true);
  const r = eod.rankAll([s, { ...s, symbol: 'B', score: 1 }]); assert.ok(r.buys[0].symbol === 'ALPHA');
});
