'use strict';
// v0.13.1 order-safety fixes (review H1–H6, M1–M11, lows): WS-before-REST, REST rejects → backup, ambiguous timeout → reconcile by tag,
// Stop/Kill during entry, 09:15 retry for scalps, P&L poll, stop-loss reject → protected exit, round-scoped updates, risk caps, entry type,
// duplicate slots, Discipline Lock, pre-open gaps, mock scenarios over verified TLS + WebSocket.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Q = require('../../src/shared/trading/scalp');
const F = require('../../src/shared/trading/failover');
const { Executor } = require('../../src/main/trading/executor');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const { RiskGuard } = require('../../src/shared/trading/riskGuard');
const { createDesk } = require('../../src/main/trading/desk');
const market = require('../../src/shared/trading/market');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 3000) => { for (let i = 0; i < ms / 10 && !fn(); i++) await sleep(10); return fn(); };

const PX = { SAIL: 164, NMDC: 77, SBIN: 812.35, TCS: 3120.4 }; const TK = { SAIL: 0.01, NMDC: 0.05, SBIN: 0.05, TCS: 0.1 }; const TOK = { SAIL: 758529, NMDC: 3924993, SBIN: 779521, TCS: 2953217 };
/** engine with scripted broker: place(o, meta, n) may return a result or a promise; updates are fed by the test */
function fake({ place, cancel, reconcile, mode = 'paper', clock = () => null, quote, killed = () => false } = {}) {
  const sent = []; const cancels = []; const timers = []; const notes = []; let n = 0;
  const sc = new Q.Scalper({
    mode: () => mode, clock, killed, reconcile,
    place: async (o, meta) => { const k = ++n; sent.push({ o, meta }); const r = place ? await place(o, meta, k, sc) : null; return r || { ok: true, order_id: 'O' + k }; },
    cancel: async (id) => { cancels.push(String(id)); return cancel ? cancel(id) : true; },
    quote: quote || ((ex, sym) => ({ ltp: PX[sym], tickSize: TK[sym] || 0.05, lot: 1, token: TOK[sym], tick: { last_price: PX[sym], ohlc: {} } })),
    setTimer: (f, ms) => { timers.push({ f, ms }); return timers.length; }, log: (e) => notes.push(e),
  });
  const runTimers = async (pred = () => true) => { const due = timers.splice(0).filter((t) => pred(t)); for (const t of due) await t.f(); await sleep(1); };
  return { sc, sent, cancels, timers, notes, runTimers, roles: () => sent.map((x) => x.meta.role) };
}
const add = (sc, x = {}) => sc.add({ tradingsymbol: 'SAIL', instrument_token: TOK.SAIL, tick: 0.01, qty: 1000, profit: 0.5, sl: 0.5, side: 'BUY', ...x });

test('H1: a WebSocket fill that beats the REST reply (no tag) is parked and replayed → target + SL-M are placed', async () => {
  const f = fake({ place: (o, m, n, sc) => { if (m.role === 'entry') { sc.onOrderUpdate({ order_id: 'E1', status: 'OPEN', filled_quantity: 0 }); sc.onOrderUpdate({ order_id: 'E1', status: 'COMPLETE', filled_quantity: 1000, average_price: 164 }); return { ok: true, order_id: 'E1' }; } return null; } });
  const s = add(f.sc); await f.sc.start(s.id); await sleep(2);
  const v = f.sc.get(s.id); assert.equal(v.state, 'inTrade', v.status); assert.deepEqual(f.roles(), ['entry', 'target', 'stop']); assert.equal(v.cur.fill, 164);
});

test('H1: the executor passes the order tag through on Kite postbacks, so an untracked update still matches by tag', () => {
  const got = []; const ex = new Executor({ guard: new RiskGuard(), paper: new PaperBroker(), onUpdate: (u) => got.push(u) });
  ex.onKiteOrder({ order_id: '261115000000001', status: 'COMPLETE', filled_quantity: 10, average_price: 164, tag: 'jivs1abc' });
  assert.equal(got[0].tag, 'jivs1abc');
  ex.onKiteOrder({ order_id: '261115000000002', status: 'OPEN' }); assert.equal('tag' in got[1], false);
});

test('H2: a REST-level reject (HTTP 400 "Insufficient funds") is classified and fails over to the backup at once', async () => {
  const f = fake({ place: (o, m) => (m.role === 'entry' && o.tradingsymbol === 'SAIL' ? { ok: false, code: 'broker', status: 400, reason: 'Insufficient funds. Required margin is 32800.00 but available margin is 13120.00.' } : null) });
  const s = add(f.sc, { backups: ['NMDC'] }); await f.sc.start(s.id); await sleep(2);
  const v = f.sc.get(s.id); assert.equal(v.switches.length, 1); assert.equal(v.switches[0].kind, 'margin'); assert.equal(v.tradingsymbol, 'NMDC');
  assert.equal(f.sent.filter((x) => x.meta.role === 'entry').length, 2); assert.equal(f.sent[1].o.tradingsymbol, 'NMDC');
  // non-switchable REST error (session expired) → failed, no backup
  const g = fake({ place: (o, m) => (m.role === 'entry' ? { ok: false, code: 'broker', status: 403, reason: 'Incorrect `api_key` or `access_token`.' } : null) });
  const s2 = add(g.sc, { backups: ['NMDC'] }); await g.sc.start(s2.id); await sleep(2); assert.equal(g.sc.get(s2.id).state, 'failed'); assert.equal(g.sc.get(s2.id).switches.length, 0);
});

test('H3: an ambiguous timeout keeps the slot entering and reconciles by tag – found → adopted, never re-sent; not found → reject path', async () => {
  let tagSent = null;
  const f = fake({ mode: 'live', place: (o, m) => { if (m.role === 'entry') { tagSent = o.tag; return { ok: false, code: 'broker', ambiguous: true, reason: 'Kite request timed out' }; } return null; }, reconcile: async (tag) => (tag === tagSent ? { order_id: 'E9', status: 'COMPLETE', filled_quantity: 1000, average_price: 164.01, tag } : null) });
  const s = add(f.sc); await f.sc.start(s.id); await sleep(1);
  assert.equal(f.sc.get(s.id).state, 'entering'); assert.match(f.sc.get(s.id).status, /checking the order book by tag/);
  await f.runTimers((t) => t.ms === 400); await sleep(2);
  const v = f.sc.get(s.id); assert.equal(v.state, 'inTrade', v.status); assert.equal(f.sent.filter((x) => x.meta.role === 'entry').length, 1, 'never re-sent'); assert.deepEqual(f.roles().slice(1).sort(), ['stop', 'target']);
  // not in the order book after 0.4 + 1.5 + 4 s → treated as not placed (backup when switchable)
  const g = fake({ mode: 'live', place: (o, m) => (m.role === 'entry' && o.tradingsymbol === 'SAIL' ? { ok: false, code: 'broker', ambiguous: true, reason: 'socket hang up' } : null), reconcile: async () => null });
  const s2 = add(g.sc); await g.sc.start(s2.id);
  for (const ms of [400, 1500, 4000]) { await g.runTimers((t) => t.ms === ms); await sleep(1); }
  assert.equal(g.sc.get(s2.id).state, 'failed'); assert.match(g.sc.get(s2.id).status, /timeout, not in the order book/);
});

test('H3: the open queue does not re-send an ambiguous scalp entry (the engine reconciles); a retryable miss reverts the slot to queued (H5)', async () => {
  market.setQaMarketOpen(true);
  const guard = new RiskGuard({ maxQty: 5000, maxOrderValue: 1e7, maxOrdersPerDay: 500 }); const paper = new PaperBroker();
  const f = fake({ mode: 'live', reconcile: async () => null });
  let reply = { ok: false, code: 'broker', ambiguous: true, reason: 'Kite request timed out' };
  const exec = { place: async () => reply, paperAmo: [], tracked: new Map() };
  const desk = createDesk({ exec, guard, paper, prepare: (x) => f.sc.prepare(x.scalp, x.tag), setTimer: () => 0, clearTimer: () => {} });
  const s = add(f.sc); const qi = desk.queue.add({ order: { exchange: 'NSE', tradingsymbol: 'SAIL', transaction_type: 'BUY', quantity: 1000, order_type: 'LIMIT', price: 1 }, at: Date.now() + 60000, scalp: s.id });
  f.sc.markQueued(s.id, { at: qi.at, tag: qi.tag, queueId: qi.id }); const item = desk.queue.items.find((x) => x.id === qi.id);
  item.at = Date.now() - 1; await desk.queue.fireDue(); await sleep(2);
  assert.equal(item.state, 'failed', 'queue gives up – no second send'); assert.match(item.result.reason, /checking the order book by tag/); assert.equal(f.sc.get(s.id).state, 'entering');
  // H5: "markets closed" (retryable) at 09:15:00.000 → the slot goes back to queued and the queue's retry fires it
  const g = fake(); reply = { ok: false, code: 'hours', reason: 'Market is not open yet' };
  const exec2 = { place: async (o) => reply || { ok: true, order_id: 'X' + o.tag }, paperAmo: [], tracked: new Map() };
  const desk2 = createDesk({ exec: exec2, guard, paper, prepare: (x) => g.sc.prepare(x.scalp, x.tag), setTimer: () => 0, clearTimer: () => {} });
  const s2 = add(g.sc); const q2 = desk2.queue.add({ order: { exchange: 'NSE', tradingsymbol: 'SAIL', transaction_type: 'BUY', quantity: 1000, order_type: 'LIMIT', price: 1 }, at: Date.now() + 60000, scalp: s2.id });
  g.sc.markQueued(s2.id, { at: q2.at, tag: q2.tag, queueId: q2.id }); const it2 = desk2.queue.items.find((x) => x.id === q2.id);
  it2.at = Date.now() - 1; await desk2.queue.fireDue(); await sleep(2);
  assert.equal(g.sc.get(s2.id).state, 'queued', g.sc.get(s2.id).status); assert.notEqual(it2.state, 'failed');
  assert.equal(it2.state, 'retrying'); reply = null; it2.retryAt = Date.now() - 1; await desk2.queue.fireDue(); await sleep(2);
  assert.equal(g.sc.get(s2.id).state, 'entering', g.sc.get(s2.id).status); assert.equal(g.sc.get(s2.id).round, 1, 'one round, not two');
});

test('H4: Stop while the entry is in flight → "stopping": the late order id is cancelled; a fill still gets its exits; kill switch lets exits through', async () => {
  let release; const f = fake({ place: (o, m) => (m.role === 'entry' ? new Promise((r) => { release = r; }) : null) });
  const s = add(f.sc); const p = f.sc.start(s.id); await sleep(1);
  f.sc.stop(s.id, 'Stopped by you'); assert.equal(f.sc.get(s.id).state, 'stopping'); f.sc.stop(s.id, 'again'); assert.equal(f.sc.get(s.id).state, 'stopping');
  release({ ok: true, order_id: 'E1' }); await p; await sleep(1);
  assert.deepEqual(f.cancels, ['E1'], 'cancelled as soon as the id is known');
  f.sc.onOrderUpdate({ order_id: 'E1', status: 'CANCELLED', filled_quantity: 0 }); assert.equal(f.sc.get(s.id).state, 'stopped');
  // fill raced the cancel → exits placed (never a naked position)
  let rel2; const g = fake({ place: (o, m) => (m.role === 'entry' ? new Promise((r) => { rel2 = r; }) : null) });
  const s2 = add(g.sc); const p2 = g.sc.start(s2.id); await sleep(1); g.sc.stop(s2.id, 'x'); rel2({ ok: true, order_id: 'E2' }); await p2;
  g.sc.onOrderUpdate({ order_id: 'E2', status: 'COMPLETE', filled_quantity: 1000, average_price: 164 }); await sleep(2);
  assert.equal(g.sc.get(s2.id).state, 'inTrade'); assert.deepEqual(g.roles().slice(1).sort(), ['stop', 'target']); assert.equal(g.sc.get(s2.id).repeat, 0);
  // RiskGuard: kill switch blocks new entries, never the way out
  const guard = new RiskGuard({ maxQty: 5000, maxOrderValue: 1e7 }); market.setQaMarketOpen(true); guard.kill('test');
  const o = { exchange: 'NSE', tradingsymbol: 'SAIL', transaction_type: 'SELL', quantity: 10, order_type: 'SL-M', trigger_price: 163.5, product: 'MIS' };
  assert.equal(guard.check(o, { ltp: 164 }).code, 'killed'); assert.equal(guard.check(o, { ltp: 164, exit: true }).ok, true);
});

test('H5/H6/M10: host wiring – queue retry flag, P&L poll while scalps are open, Discipline Lock stops scalps', () => {
  const h = read('src/main/trading/host.js'); const d = read('src/main/trading/desk.js');
  assert.match(d, /after\(r, \{ willRetry: !\(r && r\.ok\) && !\(r && r\.ambiguous\) && RETRYABLE\(r\) && it\.attempts < queue\.maxAttempts \}\)/);
  assert.match(h, /\|\| scalper\.list\(\)\.some\(\(s\) => scalpMod\.OPEN_STATES\.has\(s\.state\) && s\.state !== 'queued'\)\) && now\(\) % 15000/);
  assert.match(h, /disarm: \(why\) => \{ engine\.stopAll\(\); scalper\.stopAll\(why \|\| 'Discipline Lock'\);/);
  assert.match(h, /reconcile: async \(tag\) => \(S\.mode === 'live' && kite \? \(\(await kite\.orders\(\)\) \|\| \[\]\)\.find\(\(o\) => o\.tag === tag\)/);
});

test('M1: a stop-loss rejected at REST or by RMS (postback) → target cancelled, protected MARKET exit; its fill books the round without a backup', async () => {
  const f = fake({ place: (o, m) => (m.role === 'stop' ? { ok: false, code: 'broker', reason: 'Trigger price for stoploss sell orders should be lower than the last traded price' } : null) });
  const s = add(f.sc, { backups: ['NMDC'], failover: { earlySlS: 60 } }); await f.sc.start(s.id);
  f.sc.onOrderUpdate({ order_id: 'O1', status: 'COMPLETE', filled_quantity: 1000, average_price: 164 }); await sleep(3);
  assert.deepEqual(f.roles(), ['entry', 'target', 'stop']); assert.deepEqual(f.cancels, ['O2'], 'target cancellation requested first');
  f.sc.onOrderUpdate({ order_id: 'O2', status: 'CANCEL PENDING' });
  assert.equal(f.sent.length, 3);
  await f.sc.onOrderUpdate({ order_id: 'O2', status: 'CANCELLED', filled_quantity: 0 });
  assert.equal(f.roles()[3], 'flatten');
  const fl = f.sent[3].o; assert.equal(fl.order_type, 'MARKET'); assert.equal(fl.transaction_type, 'SELL'); assert.equal(fl.market_protection, -1); assert.equal(fl.quantity, 1000);
  assert.ok(f.notes.some((e) => e.critical && /STOP-LOSS NOT placed/.test(e.text)));
  f.sc.onOrderUpdate({ order_id: 'O4', status: 'COMPLETE', filled_quantity: 1000, average_price: 163.9 }); await sleep(1);
  const v = f.sc.get(s.id); assert.equal(v.rounds[0].how, 'flatten'); assert.equal(v.switches.length, 0, 'a protective exit is not an "early stop" failover');
  // RMS rejects the SL-M after a 200 → same protection
  const g = fake(); const s2 = add(g.sc); await g.sc.start(s2.id);
  g.sc.onOrderUpdate({ order_id: 'O1', status: 'COMPLETE', filled_quantity: 1000, average_price: 164 }); await sleep(2);
  g.sc.onOrderUpdate({ order_id: 'O3', status: 'REJECTED', status_message: 'RMS:Rule: Check circuit limit' }); await sleep(2);
  assert.equal(g.sent.length, 3); assert.ok(g.cancels.includes('O2'));
  await g.sc.onOrderUpdate({ order_id: 'O2', status: 'CANCELLED', filled_quantity: 0 });
  assert.equal(g.roles()[3], 'flatten');
});

test('a partial entry cancels the remainder once and protects the confirmed filled quantity', async () => {
  const f = fake(); const s = add(f.sc, { repeat: 2, failover: { slGraceMs: 750 } });
  await f.sc.start(s.id);
  await f.sc.onOrderUpdate({ order_id: 'O1', status: 'OPEN', filled_quantity: 300, average_price: 164 });
  f.sc.onOrderUpdate({ order_id: 'O1', status: 'CANCEL PENDING', filled_quantity: 375, average_price: 164 });
  assert.deepEqual(f.cancels, ['O1']);
  assert.deepEqual(f.roles(), ['entry']);
  await f.sc.onOrderUpdate({ order_id: 'O1', status: 'CANCELLED', filled_quantity: 375, average_price: 164 });
  assert.deepEqual(f.sent.slice(1).map(({ o }) => o.quantity), [375, 375]);
  assert.equal(f.sc.get(s.id).state, 'inTrade');
});

test('failed cancellation cannot trigger a second exit, and confirmed cancellation exits only the balance', async () => {
  const f = fake({
    place: (o, m) => m.role === 'stop' ? { ok: false, reason: 'Rejected' } : null,
    cancel: async () => { throw new Error('No cancel ack'); },
  });
  const s = add(f.sc); await f.sc.start(s.id);
  await f.sc.onOrderUpdate({ order_id: 'O1', status: 'COMPLETE', filled_quantity: 1000, average_price: 164 });
  assert.deepEqual(f.roles(), ['entry', 'target', 'stop']);
  await sleep(1);
  assert.ok(f.notes.some((e) => e.critical && /cancellation is unconfirmed/.test(e.text)));
  await f.sc.onOrderUpdate({ order_id: 'O2', status: 'CANCELLED', filled_quantity: 250, average_price: 164.5 });
  assert.deepEqual(f.roles(), ['entry', 'target', 'stop', 'flatten']);
  assert.equal(f.sent[3].o.quantity, 750);
});

test('target completion while cancel is pending prevents the protective market exit', async () => {
  const f = fake({ place: (o, m) => m.role === 'stop' ? { ok: false, reason: 'Rejected' } : null });
  const s = add(f.sc); await f.sc.start(s.id);
  await f.sc.onOrderUpdate({ order_id: 'O1', status: 'COMPLETE', filled_quantity: 1000, average_price: 164 });
  f.sc.onOrderUpdate({ order_id: 'O2', status: 'COMPLETE', filled_quantity: 1000, average_price: 164.5 });
  assert.deepEqual(f.roles(), ['entry', 'target', 'stop']);
  assert.equal(f.sc.get(s.id).rounds[0].how, 'target');
});

test('the executor can poll a specific live order while cancellation is pending', async () => {
  const updates = [];
  const exec = new Executor({
    guard: new RiskGuard(), paper: new PaperBroker(), mode: () => 'live',
    kite: () => ({ orders: async () => [{ order_id: 'T1', status: 'CANCELLED', filled_quantity: 250 }] }),
    onUpdate: (u) => updates.push(u),
  });
  exec.tracked.set('T1', { live: true, status: 'CANCEL PENDING', filled: 250 });
  assert.equal(await exec.poll('T1'), 1);
  assert.equal(updates[0].status, 'CANCELLED');
});

test('M2: an update for an order of an earlier round is ignored (critical note), never applied to the current round', async () => {
  const f = fake(); const s = add(f.sc, { repeat: 1 }); await f.sc.start(s.id);
  f.sc.onOrderUpdate({ order_id: 'O1', status: 'COMPLETE', filled_quantity: 1000, average_price: 164 }); await sleep(2);
  f.sc.onOrderUpdate({ order_id: 'O2', status: 'COMPLETE', filled_quantity: 1000, average_price: 164.5 }); await sleep(2);
  await f.runTimers(); await sleep(2);
  const v = f.sc.get(s.id); assert.equal(v.round, 2); assert.equal(v.state, 'entering', v.status);
  f.sc.onOrderUpdate({ order_id: 'O3', status: 'COMPLETE', filled_quantity: 1000, average_price: 163.5 }); // round-1 SL-M filled late
  assert.equal(f.sc.get(s.id).state, 'entering'); assert.equal(f.sc.get(s.id).rounds.length, 1);
  assert.ok(f.notes.some((e) => e.critical && /round 1\) filled after its round ended/.test(e.text)));
});

test('M3/M4/M5: each backup risks ≤ the primary\'s stop (incl. cushion); no live price → never more shares than the primary; math shows the cushion', () => {
  const f = fake(); const s = add(f.sc, { maxLoss: 5000, backups: ['NMDC'], failover: { slCushionTicks: 2 } });
  assert.equal(s.riskPerTrade, 520, '1000 × (0.50 + 2 ticks)'); assert.equal(s.riskBudget, 5000);
  const nb = f.sc.nextBackup(f.sc.items.get(s.id)); assert.ok(nb.backup.qty * (nb.backup.sl + 2 * 0.05) <= 520 + 1e-6, `backup qty ${nb.backup.qty}`); assert.equal(nb.backup.qty, 866);
  assert.equal(F.budgetQty({ budgetLeft: 500, sl: 0.5, price: 77, notional: 0, capQty: 300 }), 300);
  const m0 = Q.math({ price: 164, qty: 1000, profit: 0.5, sl: 0.5, tick: 0.01 }); const m3 = Q.math({ price: 164, qty: 1000, profit: 0.5, sl: 0.5, tick: 0.01, cushionTicks: 3 });
  assert.ok(m3.lossAtSl > m0.lossAtSl + 29, `${m3.lossAtSl} vs ${m0.lossAtSl}`); assert.equal(m3.slEff, 0.53);
  const h = read('src/main/trading/host.js'); assert.doesNotMatch(h, /same ₹ risk\)/); assert.match(h, /each backup risks ≤ the primary's stop/);
});

test('M6/M11 host: one pre-open AI call per phase + armed set; board marked provisional before 09:08', () => {
  const h = read('src/main/trading/host.js');
  assert.match(h, /if \(reason !== 'manual' && preopenAiMemo && preopenAiMemo\.key === key\) board\.ai = \{ \.\.\.board\.ai, \.\.\.preopenAiMemo\.ai, cached: true \};/);
  assert.match(h, /const key = `\$\{market\.ist\(now\(\)\)\.date\}\|\$\{clock\.phase\}\|/); assert.match(h, /if \(clock\.phase === 'order-entry'\) board\.provisional/);
});

test('M7: the rate-limit pattern is anchored – prices like ₹1429.50 are not "429"', () => {
  assert.equal(F.classify('Too many requests').kind, 'rate'); assert.equal(F.classify('HTTP 429').kind, 'rate'); assert.equal(F.classify('status: 429').kind, 'rate');
  for (const t of ['Order price 1429.50 is outside the circuit band', 'Your order price is 429.5', 'Quantity 4290 exceeds']) assert.notEqual(F.classify(t).kind, 'rate', t);
});

test('M8: market-protected entry by default; a LIMIT entry waits for the first live tick after the open (else market after 1.5 s)', async () => {
  const f = fake(); const s = add(f.sc); assert.equal(s.entryHow, 'market'); await f.sc.start(s.id); assert.equal(f.sent[0].o.order_type, 'MARKET'); assert.equal(f.sent[0].o.market_protection, -1);
  const g = fake(); const a = add(g.sc, { entryHow: 'limit' }); g.sc.markQueued(a.id, { at: Date.now(), tag: 'jivqa1', queueId: 'q' });
  const p = g.sc.prepare(a.id, 'jivqa1'); assert.equal(p.result.deferred, true); assert.equal(g.sc.get(a.id).state, 'waitingTick'); assert.equal(g.sent.length, 0);
  g.sc.onTick({ instrument_token: TOK.SAIL, last_price: 164.05, recv_ts: Date.now() + 1 }); await sleep(2);
  assert.equal(g.sent[0].o.order_type, 'LIMIT'); assert.ok(g.sent[0].o.price >= 164, 'priced off the live tick');
  const k = fake(); const b = add(k.sc, { entryHow: 'limit' }); k.sc.markQueued(b.id, { at: Date.now(), tag: 'jivqa2', queueId: 'q' }); k.sc.prepare(b.id, 'jivqa2');
  await k.runTimers((t) => t.ms === Q.LIMITS.firstTickWaitMs); await sleep(2); assert.equal(k.sent[0].o.order_type, 'MARKET'); assert.equal(k.sc.get(b.id).state, 'entering');
});

test('M9: one active slot per symbol', () => {
  const f = fake(); add(f.sc); assert.throws(() => add(f.sc), /SAIL already has an active quick scalp/);
});

test('M11: pre-open gaps – ignored before 09:08, stale (> 2 min) or zero quotes are not gaps; a real gap at the open still swaps', () => {
  let ph = 'order-entry'; let tick = { last_price: 164, ohlc: { open: 170, close: 164 }, recv_ts: Date.now() };
  const quote = (ex, sym) => (sym === 'SAIL' ? { ltp: 164, tickSize: 0.01, lot: 1, tick } : { ltp: PX[sym], tickSize: TK[sym], lot: 1, tick: { last_price: PX[sym], ohlc: {} } });
  const f = fake({ clock: () => ph, quote }); const s = add(f.sc, { backups: ['NMDC'] }); const S = f.sc.items.get(s.id);
  assert.equal(f.sc.gapOf(S, 'BUY').ok, true); assert.match(f.sc.gapOf(S, 'BUY').why, /not final before 09:08/);
  ph = 'open'; tick = { ...tick, recv_ts: Date.now() - 5 * 60e3 }; assert.match(f.sc.gapOf(S, 'BUY').why, /stale quote/);
  tick = { last_price: 0, ohlc: { open: 0, close: 0 }, recv_ts: Date.now() }; assert.equal(f.sc.gapOf(S, 'BUY').ok, true);
  tick = { last_price: 170, ohlc: { open: 170, close: 164 }, recv_ts: Date.now() }; assert.equal(f.sc.gapOf(S, 'BUY').ok, false);
});

test('below break-even backups are skipped with a reason, the next one that passes is used', async () => {
  const f = fake({ place: (o, m) => (m.role === 'entry' && o.tradingsymbol === 'SAIL' ? { ok: false, code: 'broker', status: 400, reason: 'Insufficient funds. Required margin is 1 but available margin is 0.' } : null) });
  const s = add(f.sc, { backups: ['SBIN', 'NMDC'] }); await f.sc.start(s.id); await sleep(2);
  const v = f.sc.get(s.id); assert.equal(v.tradingsymbol, 'NMDC'); assert.match(v.log.map((x) => x.text).join(' '), /SBIN.*below the break-even/);
});

test('host: LIVE Quick scalp is beta – refused unless the setting is ticked (real click); saved prefs are validated and bounded', async () => {
  const { createTrading } = require('../../src/main/trading/host'); const { Store } = require('../../src/main/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivqs131-')); const store = new Store(dir, null);
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: Object.assign(function () { return { show() {} }; }, { isSupported: () => false }), session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {}; let t;
  try { t = createTrading({ store, isPackaged: false, electron, userData: dir, providers: {}, activeProvider: () => null }); t._internals.useInstruments([{ instrument_token: 758529, exchange: 'NSE', tradingsymbol: 'SAIL', tick_size: 0.01, lot_size: 1, last_price: 164.2 }]); } finally { console.warn = warn; }
  try {
    const S = t._internals.S; t._internals.lastInput.trading = Date.now();
    S.scalpPrefs = { profit: 999, sl: -4, side: 'X', entryHow: 'weird', repeat: 99, qty: 1e12, symbols: 'SAIL<script>', failover: { maxAttempts: 99 } };
    const p = t.H.scalpState().prefs; assert.equal(p.profit, Q.LIMITS.profitMax); assert.equal(p.sl, Q.LIMITS.slMin); assert.equal(p.side, 'BUY'); assert.equal(p.entryHow, 'market'); assert.equal(p.repeat, Q.LIMITS.maxRepeat); assert.equal(p.qty, 1e6); assert.equal(p.symbols, 'SAILscript'); assert.equal(p.failover.maxAttempts, 5);
    assert.equal(t.H.scalpState().liveBeta, false);
    S.mode = 'live';
    await assert.rejects(t.H.scalpGo({ symbols: 'SAIL', qty: 10, profit: 0.5, sl: 0.5, side: 'BUY', when: 'open', isTrusted: true }), /LIVE Quick scalp is in beta/);
    assert.throws(() => t.H.setScalpLiveBeta({ on: true, isTrusted: false }), /real click/);
    assert.equal(t.H.setScalpLiveBeta({ on: true, isTrusted: true }).liveBeta, true); assert.equal(S.scalpLiveBeta, true);
    S.mode = 'paper';
  } finally { t.stop(); }
});

test('lows: JIV_CAPTURE_* stripped in packaged builds; Kite client timeout configurable; Jiv HUD Mono rename (OFL RFN); charges cited', async () => {
  const { lockdownPackaged } = require('../../src/main/hardening');
  const env = { JIV_CAPTURE_DIR: '/tmp/x', JIV_CAPTURE_QUIT: '1', JIV_QA_OPEN: '1', PATH: '/bin' }; const r = lockdownPackaged({ isPackaged: true, env, argv: ['Jiv.exe'], exit: () => {}, log: () => {} });
  assert.deepEqual(Object.keys(env), ['PATH']); assert.ok(r.stripped.includes('JIV_CAPTURE_DIR'));
  const { Kite } = require('../../src/main/trading/kite'); let seen = null;
  const k = new Kite({ apiKey: 'k', accessToken: 't', timeoutMs: 1234, transport: async (m, u, o) => { seen = o.timeoutMs; return { status: 200, text: '{"status":"success","data":[]}' }; } });
  await k.orders(); assert.equal(seen, 1234); k.destroy && k.destroy();
  const css = read('src/renderer/theme/hud.css') + read('src/renderer/theme/hud-internal.css') + read('src/renderer/splash.css');
  assert.doesNotMatch(css, /Share Tech Mono/); assert.match(css, /font-family: 'Jiv HUD Mono'; font-weight: 400;[^}]*jiv-hud-mono-latin-400-normal\.woff2/);
  assert.ok(fs.existsSync(path.join(__dirname, '../../src/renderer/theme/fonts/jiv-hud-mono-latin-400-normal.woff2'))); assert.match(read('src/renderer/theme/fonts/OFL-ShareTechMono.txt'), /renamed\s+"Jiv HUD Mono"/);
  assert.match(read('src/shared/trading/charges.js'), /Re-checked 2 Dec 2026 against https:\/\/zerodha\.com\/charges\/[\s\S]{0,200}NSE 0\.00307%/);
  assert.match(read('src/main/trading/host.js'), /deliveryPct: bh && bh\.delivPct != null \? bh\.delivPct : null/);
  const rs = read('src/renderer/trading/scalp.js'); assert.match(rs, /'beta'\)/); assert.match(rs, /Enable LIVE Quick scalp \(beta\)/); assert.match(rs, /\['market', 'Market \(with market protection\) – default'\]/);
});

// ---------- live paths over the mock Kite (verified TLS + WebSocket postbacks), each scenario switched on in the mock ----------
const hasWs = typeof globalThis.WebSocket === 'function';
async function liveRig(tt, scenarios, { timeoutMs = 10000, forwardOrders = true, backups = [], qty = 1000 } = {}) {
  const { startMockKite } = require('../../scripts/mock-kite'); const { Kite } = require('../../src/main/trading/kite'); const { TickerConn } = require('../../src/main/trading/tickerConn');
  const mock = await startMockKite({ rtt: [0, 2], seed: false, ticks: false, fillMs: [1, 3], scenarios, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'jivmock131-')) }); tt.after(() => mock.close());
  const kite = new Kite({ apiKey: mock.MOCK.apiKey, accessToken: mock.MOCK.accessToken, root: mock.root, ca: mock.ca, timeoutMs }); tt.after(() => kite.destroy());
  market.setQaMarketOpen(true);
  const guard = new RiskGuard({ maxQty: 5000, maxOrderValue: 1e7, marketHoursOnly: false, maxOrdersPerDay: 100 }); let sc;
  const exec = new Executor({ guard, paper: new PaperBroker(), kite: () => kite, mode: () => 'live', onUpdate: (u, t) => sc.onOrderUpdate(u, u.tag || (t && t.order && t.order.tag)) });
  const desk = createDesk({ exec, guard, paper: exec.paper, kite: () => kite, live: () => true });
  const tc = new TickerConn({ apiKey: mock.MOCK.apiKey, accessToken: mock.MOCK.accessToken, url: mock.ws, onTicks: () => {}, onText: (m) => { if (forwardOrders && m.type === 'order') exec.onKiteOrder(m.data); } }); tt.after(() => tc.close());
  tc.connect(); for (let i = 0; i < 150 && tc.state !== 'connected'; i++) await sleep(20);
  const px = { SAIL: 164.2, SBIN: 812.35, TCS: 3120.4, INFY: 1525.3 };
  sc = new Q.Scalper({ mode: () => 'live', place: (o, { exit, role, scalpId, ltp }) => desk.placePaced(o, { source: 'scalp', exit, ltp, meta: { scalpId, role } }), cancel: (id) => exec.cancel(id),
    quote: (ex, sym) => ({ ltp: px[sym], tickSize: sym === 'SAIL' ? 0.01 : sym === 'SBIN' ? 0.05 : 0.1, lot: 1, tick: { last_price: px[sym], ohlc: {} } }),
    reconcile: async (tag) => ((await kite.orders()) || []).find((o) => o.tag === tag) || null });
  const s = sc.add({ tradingsymbol: 'SAIL', tick: 0.01, qty, profit: 0.5, sl: 0.5, entryTimeoutMs: 0, backups });
  return { mock, kite, sc, s };
}

test('mock H1: WS postbacks before the REST reply → the fill is matched (tag / replay) and target + SL-M reach Zerodha', { skip: hasWs ? false : 'needs WebSocket', timeout: 30000 }, async (tt) => {
  const { kite, sc, s, mock } = await liveRig(tt, { wsBeforeRest: ['SAIL'] });
  await sc.start(s.id); assert.ok(await waitFor(() => sc.get(s.id).cur && sc.get(s.id).cur.target && sc.get(s.id).state === 'inTrade'), sc.get(s.id).status);
  await waitFor(async () => false, 300); const book = await kite.orders(); const legs = book.filter((o) => /^jivs/.test(o.tag || ''));
  assert.ok(mock.stats.wsFirst >= 1); assert.equal(legs.filter((o) => o.order_type === 'MARKET').length, 1); assert.ok(legs.some((o) => o.order_type === 'SL-M'), 'SL-M placed'); assert.ok(legs.some((o) => o.order_type === 'LIMIT'), 'target placed');
});

test('mock H2: REST 400 "Insufficient funds" on the primary → backup fires at once', { skip: hasWs ? false : 'needs WebSocket', timeout: 30000 }, async (tt) => {
  const { kite, sc, s } = await liveRig(tt, { rest400Margin: ['SAIL'] }, { qty: 5000, backups: [{ tradingsymbol: 'SBIN', tick: 0.05 }] }); // SBIN 1010 (capital cap) ≥ break-even 222
  await sc.start(s.id); assert.ok(await waitFor(() => sc.get(s.id).switches.length === 1 && sc.get(s.id).state === 'inTrade'), sc.get(s.id).status);
  const v = sc.get(s.id); assert.equal(v.switches[0].kind, 'margin'); assert.equal(v.tradingsymbol, 'SBIN'); assert.equal(v.qty, 1010);
  const book = await kite.orders(); assert.equal(book.filter((o) => o.tradingsymbol === 'SAIL').length, 0, 'no SAIL order exists at Zerodha');
});

test('mock H3: the order lands but the REST reply times out → found by tag, adopted, never sent twice', { skip: hasWs ? false : 'needs WebSocket', timeout: 30000 }, async (tt) => {
  const { kite, sc, s, mock } = await liveRig(tt, { hangAfterLand: ['SAIL'], hangCount: 1, hangMs: 8000 }, { timeoutMs: 700, forwardOrders: false });
  await sc.start(s.id); assert.ok(await waitFor(() => sc.get(s.id).state === 'inTrade', 6000), sc.get(s.id).status);
  assert.ok(mock.stats.hung >= 1); assert.match(sc.get(s.id).log.map((x) => x.text).join(' '), /found at Zerodha by its tag/);
  await sleep(200); const book = await kite.orders(); const sail = book.filter((o) => o.tradingsymbol === 'SAIL');
  assert.equal(sail.filter((o) => o.order_type === 'MARKET' && !/x$/.test(o.tag)).length, 1, 'exactly one entry'); assert.ok(sail.some((o) => o.order_type === 'SL-M'));
});

test('mock M1: RMS rejects the SL-M after accepting it → protected market exit at Zerodha', { skip: hasWs ? false : 'needs WebSocket', timeout: 30000 }, async (tt) => {
  const { kite, sc, s, mock } = await liveRig(tt, { slReject: ['SAIL'] });
  await sc.start(s.id); assert.ok(await waitFor(() => sc.get(s.id).state === 'done' || (sc.get(s.id).rounds || []).length > 0, 6000), sc.get(s.id).status);
  const v = sc.get(s.id); assert.equal(v.rounds[0].how, 'flatten'); assert.ok(mock.stats.slRejected >= 1);
  const book = await kite.orders(); const sail = book.filter((o) => o.tradingsymbol === 'SAIL');
  assert.equal(sail.filter((o) => o.order_type === 'MARKET').length, 2, 'entry + protective exit'); assert.ok(sail.some((o) => o.order_type === 'LIMIT' && o.status === 'CANCELLED'), 'target cancelled');
});
