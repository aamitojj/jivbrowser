'use strict';
/* v0.11.0 Jiv Trade speed: rate gate, order prep, guard exit pacing, executor net fate, fast desk, open queue, mock Kite. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { RateGate, HARD: GATE_HARD } = require('../../src/shared/trading/rateGate');
const prep = require('../../src/shared/trading/orderPrep');
const { RiskGuard } = require('../../src/shared/trading/riskGuard');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const { Executor, netFate, MAX_MODS } = require('../../src/main/trading/executor');
const { createDesk } = require('../../src/main/trading/desk');
const { OpenQueue, nextOpen } = require('../../src/shared/trading/openQueue');
const { Kite, KiteError, mockConfig } = require('../../src/main/trading/kite');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const IST_OPEN = Date.UTC(2026, 10, 18, 5, 30); // Wed 2026-11-18 11:00 IST
function fakeClock(t0 = IST_OPEN) { let t = t0; return { now: () => t, set: (x) => { t = x; }, add: (d) => { t += d; }, sleep: async (ms) => { t += ms; await null; } }; }

// ---------- rate gate ----------
test('rate gate: never more than perSec in any rolling second, FIFO, hard cap 8/s and 300/min', async () => {
  const c = fakeClock(); const g = new RateGate({ perSec: 8, now: c.now, sleep: c.sleep });
  const times = []; await Promise.all(Array.from({ length: 20 }, () => g.take().then(() => times.push(c.now()))));
  assert.equal(times.length, 20);
  for (const t of times) assert.ok(times.filter((x) => x >= t && x < t + 1000).length <= 8, 'rolling window ≤ 8');
  assert.equal(times.filter((x) => x < times[0] + 1000).length, 8, 'first 8 go at once (burst)');
  assert.deepEqual(new RateGate({ perSec: 50, perMin: 9999 }).set({}), { perSec: GATE_HARD.perSec, perMin: GATE_HARD.perMin });
  const m = new RateGate({ perSec: 8, perMin: 10, now: c.now, sleep: c.sleep }); const t0 = c.now();
  for (let i = 0; i < 11; i++) await m.take(); assert.ok(c.now() - t0 >= 60000, 'per-minute cap waits a minute');
});
test('rate gate: tryTake and status', () => {
  const c = fakeClock(); const g = new RateGate({ perSec: 2, now: c.now });
  assert.ok(g.tryTake()); assert.ok(g.tryTake()); assert.equal(g.tryTake(), false); assert.equal(g.status().lastSec, 2);
  c.add(1000); assert.ok(g.tryTake());
});

// ---------- order prep ----------
test('order prep: tick rounding, validation in plain language, protection never 0', () => {
  assert.equal(prep.roundTick(101.27, 0.05), 101.25); assert.equal(prep.roundTick(101.21, 0.05, 'up'), 101.25); assert.equal(prep.roundTick(101.29, 0.05, 'down'), 101.25);
  assert.equal(prep.normProtection(0), -1); assert.equal(prep.normProtection(-1), -1); assert.equal(prep.normProtection(3), 3); assert.equal(prep.normProtection(250), 100);
  const meta = { tick: 0.05, lot: 75 };
  let v = prep.validate({ transaction_type: 'BUY', quantity: 70, order_type: 'LIMIT', price: 101.23 }, meta);
  assert.equal(v.ok, false); assert.ok(v.errors.some((e) => /multiple of the lot size 75/.test(e))); assert.ok(v.errors.some((e) => /steps of ₹0.05 – try ₹101.25/.test(e)));
  v = prep.validate({ transaction_type: 'SELL', quantity: 75, order_type: 'SL', price: 101, trigger_price: 100 }, meta); assert.match(v.errors.join(' '), /SELL the limit price must be at or below the trigger/);
  v = prep.validate({ transaction_type: 'BUY', quantity: 1, order_type: 'MARKET', price: 5, market_protection: 0 }, null); assert.ok(v.ok); assert.equal(v.order.market_protection, -1); assert.equal(v.order.price, undefined);
  v = prep.validate({ transaction_type: 'BUY', quantity: 3, order_type: 'LIMIT', price: 12.37 }, null); assert.ok(v.ok, 'no meta → no tick guess');
});
test('order prep: exit order for a position (market with protection, or limit through LTP rounded safely)', () => {
  const m = prep.exitOrder({ exchange: 'NSE', tradingsymbol: 'INFY', product: 'MIS', quantity: 5, last_price: 1500 }, { marketProtection: 0 });
  assert.deepEqual([m.transaction_type, m.quantity, m.order_type, m.market_protection], ['SELL', 5, 'MARKET', -1]);
  const l = prep.exitOrder({ tradingsymbol: 'X', product: 'MIS', quantity: -10, last_price: 100.03 }, { how: 'limit', limitPct: 0.5, meta: { tick: 0.05 } });
  assert.deepEqual([l.transaction_type, l.order_type, l.price], ['BUY', 'LIMIT', 100.55]);
  const s = prep.exitOrder({ tradingsymbol: 'X', product: 'MIS', quantity: 10, last_price: 100.03 }, { how: 'limit', limitPct: 0.5, meta: { tick: 0.05 } }); assert.equal(s.price, 99.5);
  assert.equal(prep.exitOrder({ tradingsymbol: 'X', quantity: 0 }), null);
});
test('order prep: plain-language errors (static IP, rate limit, margin, session, timeouts)', () => {
  assert.match(prep.plainError('Order request from unregistered IP address'), /static IP/);
  assert.match(prep.plainError('Too many requests'), /10\/second/);
  assert.match(prep.plainError('RMS:Margin Exceeds, Required:1000'), /Not enough funds/);
  assert.match(prep.plainError('Incorrect `api_key` or `access_token`. TokenException'), /session has expired/);
  assert.match(prep.plainError('Kite request timed out'), /may or may not have reached/);
  assert.equal(prep.plainError('Something odd'), 'Something odd');
  const c = new prep.InstrumentCache(); c.load([{ instrument_token: 1, exchange: 'NFO', tradingsymbol: 'NIFTYFUT', tick_size: 0.1, lot_size: 75 }]);
  assert.deepEqual([c.get('nfo', 'niftyfut').lot, c.token(1).tick, c.size], [75, 0.1, 1]);
});

// ---------- guard ----------
test('risk guard: exits/cancels paced at exitMaxOps (default 8), entries keep maxOps, combined never above HARD 8/s', () => {
  const c = fakeClock(); const g = new RiskGuard({ marketHoursOnly: false, dupWindowMs: 0 }, { now: c.now });
  assert.equal(g.limits.exitMaxOps, 8); assert.equal(g.limits.maxOps, 3);
  const o = (q) => ({ exchange: 'NSE', tradingsymbol: 'A', transaction_type: 'SELL', quantity: q, order_type: 'LIMIT', price: 10 });
  for (let i = 0; i < 3; i++) { assert.ok(g.check(o(i + 1)).ok); g.record(o(i + 1)); }
  assert.equal(g.check(o(9)).code, 'rate', 'entry capped at 3/s');
  for (let i = 0; i < 5; i++) { assert.ok(g.check(o(20 + i), { exit: true }).ok); g.record(o(20 + i)); }
  assert.equal(g.check(o(99), { exit: true }).code, 'rate', 'total 8 in the second → even exits wait');
  assert.equal(g.rateOk({ exit: true }), false);
  assert.equal(new RiskGuard({ exitMaxOps: 50 }).limits.exitMaxOps, 8, 'hard cap');
});

// ---------- executor ----------
test('executor: failed request says whether it reached Kite (status / notSent / ambiguous) with a plain reason', async () => {
  assert.deepEqual(netFate(new KiteError('Too many requests', { status: 429 })), { status: 429 });
  assert.deepEqual(netFate(Object.assign(new Error('connect ECONNREFUSED 1.2.3.4:443'), { code: 'ECONNREFUSED' })), { notSent: true });
  assert.deepEqual(netFate(new Error('Kite request timed out')), { ambiguous: true });
  const guard = new RiskGuard({ marketHoursOnly: false });
  const kite = { placeOrder: async () => { throw new KiteError('Too many requests', { status: 429 }); } };
  const ex = new Executor({ guard, paper: new PaperBroker(), kite: () => kite, mode: () => 'live' });
  const r = await ex.place({ exchange: 'NSE', tradingsymbol: 'A', transaction_type: 'BUY', quantity: 1, order_type: 'LIMIT', price: 10 });
  assert.equal(r.ok, false); assert.equal(r.status, 429); assert.match(r.plain, /Too many order requests/);
});
test('executor: Kite allows 25 modifications per order – the 26th is refused locally', async () => {
  const guard = new RiskGuard({ marketHoursOnly: false }); let calls = 0; const kite = { modifyOrder: async () => { calls++; return {}; } };
  const ex = new Executor({ guard, paper: new PaperBroker(), kite: () => kite, mode: () => 'live' });
  ex.tracked.set('1', { order: { price: 10 }, variety: 'regular', status: 'OPEN', mods: MAX_MODS });
  const r = await ex.modify('1', { price: 11 }, { source: 'manual' }); assert.equal(r.ok, false); assert.equal(r.code, 'mods'); assert.equal(calls, 0);
});

// ---------- desk (paper + fake live) ----------
function paperRig() {
  const c = fakeClock(); const guard = new RiskGuard({ marketHoursOnly: false, dupWindowMs: 0 }, { now: c.now }); const paper = new PaperBroker({ now: c.now });
  const depth = (p) => ({ buy: [{ price: p - 0.05, quantity: 1000 }], sell: [{ price: p + 0.05, quantity: 1000 }] });
  const exec = new Executor({ guard, paper, mode: () => 'paper', now: c.now }); const audits = [];
  const desk = createDesk({ exec, guard, paper, live: () => false, now: c.now, sleep: c.sleep, audit: (a) => audits.push(a) });
  return { c, guard, paper, exec, desk, depth, audits };
}
test('desk (paper): Exit All cancels every open order then squares off all positions in parallel', async () => {
  const r = paperRig();
  for (const [s, p] of [['INFY', 1500], ['TCS', 3100], ['SBIN', 800]]) { r.paper.setTick('NSE:' + s, { last_price: p, depth: r.depth(p) }); assert.ok((await r.exec.place({ exchange: 'NSE', tradingsymbol: s, transaction_type: 'BUY', quantity: 2, product: 'MIS', order_type: 'MARKET' }, { ltp: p })).ok); r.c.add(400); }
  const sl = await r.exec.place({ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'SELL', quantity: 2, product: 'MIS', order_type: 'SL-M', trigger_price: 1450 }, { ltp: 1500, exit: true }); assert.ok(sl.ok);
  r.c.add(1000);
  const out = await r.desk.exitAll();
  assert.equal(out.cancelled.length, 1); assert.ok(out.cancelled[0].ok);
  assert.equal(out.exits.length, 3); assert.ok(out.exits.every((x) => x.ok), JSON.stringify(out.exits));
  assert.ok(r.paper.positions().every((p) => p.quantity === 0));
  assert.ok(r.audits.some((a) => a.action === 'exit_all' && a.exits === 3));
});
test('desk (paper): Exit one position cancels only that symbol\'s orders', async () => {
  const r = paperRig();
  for (const [s, p] of [['INFY', 1500], ['TCS', 3100]]) { r.paper.setTick('NSE:' + s, { last_price: p, depth: r.depth(p) }); await r.exec.place({ exchange: 'NSE', tradingsymbol: s, transaction_type: 'BUY', quantity: 3, product: 'MIS', order_type: 'MARKET' }, { ltp: p }); r.c.add(400); }
  const slI = await r.exec.place({ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'SELL', quantity: 3, product: 'MIS', order_type: 'SL-M', trigger_price: 1450 }, { ltp: 1500, exit: true });
  const slT = await r.exec.place({ exchange: 'NSE', tradingsymbol: 'TCS', transaction_type: 'SELL', quantity: 3, product: 'MIS', order_type: 'SL-M', trigger_price: 3000 }, { ltp: 3100, exit: true });
  r.c.add(1000);
  const out = await r.desk.exitOne({ exchange: 'NSE', tradingsymbol: 'INFY', product: 'MIS' });
  assert.deepEqual(out.cancelled.map((x) => x.id), [slI.order_id]); assert.equal(out.exits.length, 1); assert.ok(out.exits[0].ok);
  assert.equal(r.paper.positions().find((p) => p.tradingsymbol === 'INFY').quantity, 0); assert.equal(r.paper.positions().find((p) => p.tradingsymbol === 'TCS').quantity, 3);
  assert.ok(r.paper.openOrders().some((o) => o.order_id === slT.order_id), 'other symbol SL untouched');
});

function liveRig({ rtt = 30, orderStatus = 'TRIGGER PENDING', failOrders = false } = {}) {
  const guard = new RiskGuard({ marketHoursOnly: false, dupWindowMs: 0, maxOrderValue: 1e9, maxQty: 1e6 });
  let inflight = 0; let maxInflight = 0; const log = []; const delay = () => new Promise((r) => setTimeout(r, rtt));
  const net = [{ exchange: 'NSE', tradingsymbol: 'A', product: 'MIS', quantity: 5, last_price: 100 }, { exchange: 'NSE', tradingsymbol: 'B', product: 'MIS', quantity: -2, last_price: 50 }, { exchange: 'NSE', tradingsymbol: 'C', product: 'MIS', quantity: 7, last_price: 20 }];
  const op = async (name, v) => { inflight++; maxInflight = Math.max(maxInflight, inflight); log.push(name); await delay(); inflight--; return v; };
  const kite = {
    orders: async () => { if (failOrders) { await delay(); throw new Error('Kite request timed out'); } return op('orders', [{ order_id: 'S1', exchange: 'NSE', tradingsymbol: 'A', product: 'MIS', status: orderStatus, variety: 'regular', filled_quantity: 0 }]); },
    positions: async () => op('positions', { net }),
    cancelOrder: async () => op('cancel', { order_id: 'S1' }),
    placeOrder: async (v, o) => op('place:' + o.tradingsymbol, { order_id: 'X' + o.tradingsymbol }),
  };
  const exec = new Executor({ guard, paper: new PaperBroker(), kite: () => kite, mode: () => 'live' });
  const desk = createDesk({ exec, guard, paper: new PaperBroker(), kite: () => kite, live: () => true, marketNow: () => IST_OPEN });
  return { desk, log, stats: () => ({ maxInflight }) };
}
test('desk (live, fake 30 ms Kite): Exit All runs reads, cancels and exits in parallel – no fixed sleeps', async () => {
  const r = liveRig(); const t0 = Date.now(); const out = await r.desk.exitAll();
  const ms = Date.now() - t0;
  assert.equal(out.exits.length, 3); assert.ok(out.exits.every((x) => x.ok));
  assert.ok(r.stats().maxInflight >= 3, 'exits overlapped'); assert.ok(ms < 30 * 3 + 120, `took ${ms} ms (3 round trips expected)`);
  assert.equal(r.log.filter((x) => x === 'positions').length, 1, 'untriggered SL cancelled → no second positions read');
});
test('desk (live): an OPEN order cancelled first forces a fresh positions read (it may have part-filled)', async () => {
  const r = liveRig({ orderStatus: 'OPEN' }); await r.desk.exitAll(); assert.equal(r.log.filter((x) => x === 'positions').length, 2);
});
test('desk (live): a failed order-book read does not block a panic Exit All – exits go out, user is warned', async () => {
  const r = liveRig({ failOrders: true }); const out = await r.desk.exitAll();
  assert.equal(out.exits.length, 3); assert.ok(out.exits.every((x) => x.ok)); assert.match(out.warn[0], /Could not read open orders/);
});

// ---------- open queue ----------
test('open queue: next 09:15:00.000 IST on a weekday', () => {
  const fri = Date.UTC(2026, 10, 20, 4, 0); // Fri 09:30 IST → Mon 09:15
  assert.equal(new Date(nextOpen(fri)).toISOString(), '2026-11-23T03:45:00.000Z');
  const wedEarly = Date.UTC(2026, 10, 18, 2, 0); // Wed 07:30 IST → same day 09:15
  assert.equal(new Date(nextOpen(wedEarly)).toISOString(), '2026-11-18T03:45:00.000Z');
});
function qRig({ fire, reconcile, offset = 0, maxAttempts = 3 } = {}) {
  let t = Date.UTC(2026, 10, 18, 3, 44, 0); const timers = []; const changes = [];
  const q = new OpenQueue({ now: () => t, offset: () => offset, fire, reconcile, onChange: (l) => changes.push(l), maxAttempts, retryGapMs: 150, setTimer: (fn, ms) => { const x = { at: t + ms, fn }; timers.push(x); return x; }, clearTimer: (x) => { const i = timers.indexOf(x); if (i >= 0) timers.splice(i, 1); }, spin: (fn) => { t += 1; fn(); } });
  const run = async (until) => { for (let g = 0; g < 1000; g++) { timers.sort((a, b) => a.at - b.at); const x = timers[0]; if (!x || x.at > until) break; timers.shift(); t = Math.max(t, x.at); x.fn(); await new Promise((r) => setImmediate(r)); } t = Math.max(t, until); };
  return { q, run, now: () => t, changes };
}
const O = { exchange: 'NSE', tradingsymbol: 'SBIN', transaction_type: 'BUY', quantity: 1, order_type: 'LIMIT', price: 800, product: 'CNC' };
test('open queue: fires at 09:15:00.000 by the corrected clock (not on the first tick)', async () => {
  const fired = []; const OPEN = Date.UTC(2026, 10, 18, 3, 45, 0);
  const r = qRig({ offset: 250, fire: async (it) => { fired.push(r.now() + 250); return { ok: true, order_id: 'Q1' }; } });
  const it = r.q.add({ order: O, mode: 'paper' }); assert.equal(it.at, OPEN); assert.match(it.tag, /^jivq[a-z0-9]{1,16}$/);
  await r.run(OPEN); await r.run(OPEN + 50);
  assert.equal(fired.length, 1); assert.ok(fired[0] >= OPEN && fired[0] - OPEN <= 3, `fired at +${fired[0] - OPEN} ms`);
  assert.equal(r.q.list()[0].state, 'sent');
});
test('open queue: bounded visible retries only when Zerodha clearly did not take the order', async () => {
  let n = 0; const r = qRig({ fire: async () => { n++; return { ok: false, status: 429, reason: 'Too many requests' }; } });
  const it = r.q.add({ order: O, mode: 'paper', at: Date.UTC(2026, 10, 18, 3, 45) }); await r.run(Date.UTC(2026, 10, 18, 3, 46));
  assert.equal(n, 3); const x = r.q.list().find((y) => y.id === it.id); assert.equal(x.state, 'failed'); assert.ok(x.log.some((l) => /retrying/.test(l)));
  let m = 0; const r2 = qRig({ fire: async () => { m++; return { ok: false, status: 400, reason: 'RMS: margin exceeds' }; } });
  r2.q.add({ order: O, mode: 'paper', at: Date.UTC(2026, 10, 18, 3, 45) }); await r2.run(Date.UTC(2026, 10, 18, 3, 46)); assert.equal(m, 1, 'a real rejection is never retried');
});
test('open queue: after a timeout it looks the order up by tag and never sends it twice', async () => {
  let n = 0; const r = qRig({ fire: async () => { n++; return { ok: false, ambiguous: true, reason: 'Kite request timed out' }; }, reconcile: async (it) => ({ order_id: 'K1', tag: it.tag }) });
  r.q.add({ order: O, mode: 'paper', at: Date.UTC(2026, 10, 18, 3, 45) }); await r.run(Date.UTC(2026, 10, 18, 3, 46));
  assert.equal(n, 1); const x = r.q.list()[0]; assert.equal(x.state, 'sent'); assert.equal(x.result.reconciled, true);
});
test('open queue: a mode switch or a missed open never sends the order', async () => {
  const guard = new RiskGuard({ marketHoursOnly: false }); const exec = new Executor({ guard, paper: new PaperBroker(), mode: () => 'paper' });
  const desk = createDesk({ exec, guard, paper: new PaperBroker(), live: () => false });
  const r = await (async () => { const it = { order: O, mode: 'live', variety: 'regular' }; return desk.queue.fire(it); })();
  assert.equal(r.ok, false); assert.match(r.reason, /Queued in LIVE mode but Jiv is now in PAPER/);
  desk.queue.stop();
  let n = 0; const q = qRig({ fire: async () => { n++; return { ok: true }; } }); const it = q.q.add({ order: O, mode: 'paper', at: Date.UTC(2026, 10, 18, 3, 45) });
  q.q.items[0].at = q.now() - 120000; await q.q.fireOne(q.q.items[0]); assert.equal(n, 0); assert.equal(q.q.list().find((y) => y.id === it.id).state, 'expired');
});

// ---------- kite client ----------
test('kite: mock override only for loopback https with an explicit CA, never in packaged builds', () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'jivca-')); const ca = path.join(dir, 'ca.pem'); fs.writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nX\n-----END CERTIFICATE-----\n');
  assert.equal(mockConfig({ JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443', JIV_KITE_MOCK_CA: ca }, { allow: true }).root, 'https://127.0.0.1:8443');
  assert.equal(mockConfig({ JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443', JIV_KITE_MOCK_CA: ca }, { allow: false }), null);
  assert.equal(mockConfig({ JIV_KITE_MOCK_ROOT: 'https://api.kite.trade', JIV_KITE_MOCK_CA: ca }, { allow: true }), null);
  assert.equal(mockConfig({ JIV_KITE_MOCK_ROOT: 'http://127.0.0.1:8443', JIV_KITE_MOCK_CA: ca }, { allow: true }), null);
  assert.equal(mockConfig({ JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443' }, { allow: true }), null, 'needs a CA file (TLS stays verified)');
  assert.equal(mockConfig({ JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:1', JIV_KITE_MOCK_CA: ca, JIV_KITE_MOCK_WS: 'ws://evil.example:1' }, { allow: true }).ws, null);
  const src = read('src/main/trading/kite.js') + read('src/main/trading/host.js') + read('src/main/trading/desk.js');
  assert.doesNotMatch(src, /rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|setCertificateVerifyProc/);
});
test('kite: per-bucket limit is a rolling window – parallel reads within 10/s go together', async () => {
  const calls = []; const k = new Kite({ apiKey: 'k', accessToken: 't', transport: async (m, u) => { calls.push(Date.now()); return { status: 200, text: JSON.stringify({ status: 'success', data: u.endsWith('/orders') ? [] : { net: [] } }) }; } });
  const t0 = Date.now(); await Promise.all([k.orders(), k.positions(), k.orders()]); assert.ok(Date.now() - t0 < 60, 'no 100 ms spacing');
  const q = new Kite({ apiKey: 'k', transport: async () => ({ status: 200, text: '{"status":"success","data":{}}' }) }); const s = Date.now(); await q.quote(['NSE:A']); await q.quote(['NSE:B']); assert.ok(Date.now() - s >= 950, 'quote stays 1/s');
});

// ---------- wiring ----------
test('wiring: handlers, preload event, renderer script, one-click never saved, LIVE gates kept', () => {
  const host = read('src/main/trading/host.js');
  for (const k of ['modifyOrder:', 'cancelAll:', 'exitPositions:', 'queueAdd:', 'queueRemove:', 'queueList:', 'fastPrefs:', 'fastStatus:']) assert.ok(host.includes(k), k);
  assert.match(host, /let oneClick = false; \/\/ one-click trading: opt-in per session, never saved/);
  assert.match(host, /const fastOk = \(isTrusted\) => oneClick && !!isTrusted && recentInput\('trading'\);/);
  assert.match(host, /if \(!fastOk\(isTrusted\) && !\(await confirmLive\('Send LIVE order\?'/);
  assert.match(host, /queueAdd: async[\s\S]{0,700}if \(S\.mode === 'live' && !\(await confirmLive\('Queue LIVE order for the open\?'/, 'queueing LIVE always confirms');
  assert.match(host, /if \(S\.mode === 'live'\) S\.mode = 'paper'; \/\/ always start in paper/);
  assert.doesNotMatch(host, /S\.oneClick|fast\.oneClick =/);
  assert.match(read('src/preload/trading-preload.js'), /'trd:queue'/);
  assert.match(read('src/renderer/trading/index.html'), /<script src="pro.js"><\/script>\n<script src="fast.js"><\/script>/);
  const fast = read('src/renderer/trading/fast.js'); assert.doesNotMatch(fast, /innerHTML/); assert.match(fast, /T\.invoke\('exitPositions'[\s\S]{0,200}isTrusted: trusted/);
  const pro = read('src/main/trading/pro.js'); assert.doesNotMatch(pro, /await sleep\(SMOKE \? 50 : 340\)/, 'no fixed 340 ms sleeps between exits');
});

// ---------- mock Kite end-to-end (real HTTPS with a verified local CA, WebSocket postbacks) ----------
let haveOpenssl = true; try { require('child_process').execFileSync('openssl', ['version'], { stdio: 'pipe' }); } catch { haveOpenssl = false; }
test('mock kite: place / modify / cancel over verified TLS, WS postbacks, 429 above 10/s', { skip: !haveOpenssl || typeof globalThis.WebSocket !== 'function' ? 'needs openssl + WebSocket' : false, timeout: 30000 }, async (t) => {
  const { startMockKite } = require('../../scripts/mock-kite');
  const mock = await startMockKite({ rtt: [0, 2], seed: false, ticks: false, dir: fs.mkdtempSync(path.join(require('os').tmpdir(), 'jivmock-')) }); t.after(() => mock.close());
  const { TickerConn } = require('../../src/main/trading/tickerConn');
  const kite = new Kite({ apiKey: mock.MOCK.apiKey, accessToken: mock.MOCK.accessToken, root: mock.root, ca: mock.ca }); t.after(() => kite.destroy());
  await assert.rejects(new Kite({ apiKey: 'x', root: mock.root }).profile(), /self-signed|certificate|unable to verify/i, 'no CA → TLS refuses (verification on)');
  const updates = []; const tc = new TickerConn({ apiKey: mock.MOCK.apiKey, accessToken: mock.MOCK.accessToken, url: mock.ws, onText: (m) => { if (m.type === 'order') updates.push(m.data); } }); tc.connect(); t.after(() => tc.close());
  for (let i = 0; i < 100 && tc.state !== 'connected'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(tc.state, 'connected');
  const d = await kite.placeOrder('regular', { exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'BUY', quantity: 2, product: 'MIS', order_type: 'MARKET', market_protection: -1 });
  for (let i = 0; i < 100 && !updates.some((u) => u.order_id === d.order_id && u.status === 'COMPLETE'); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(updates.some((u) => u.order_id === d.order_id && u.status === 'COMPLETE'), 'fill postback');
  const lim = await kite.placeOrder('regular', { exchange: 'NSE', tradingsymbol: 'TCS', transaction_type: 'BUY', quantity: 1, product: 'MIS', order_type: 'LIMIT', price: 100 });
  await kite.modifyOrder('regular', lim.order_id, { price: 100.5 }); await kite.cancelOrder('regular', lim.order_id);
  assert.equal((await kite.orders()).find((o) => o.order_id === lim.order_id).status, 'CANCELLED');
  await assert.rejects(kite.placeOrder('regular', { exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'BUY', quantity: 1, product: 'MIS', order_type: 'MARKET', market_protection: 0 }), /market protection/);
  await new Promise((r) => setTimeout(r, 1000));
  const burst = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => kite.placeOrder('regular', { exchange: 'NSE', tradingsymbol: 'SBIN', transaction_type: 'BUY', quantity: i + 1, product: 'MIS', order_type: 'LIMIT', price: 1 })));
  assert.equal(burst.filter((x) => x.status === 'rejected' && x.reason.status === 429).length, 2, 'mock enforces Kite 10/s');
  assert.ok(kite.netStats.connects >= 1 && kite.warmSockets() >= 1);
});
