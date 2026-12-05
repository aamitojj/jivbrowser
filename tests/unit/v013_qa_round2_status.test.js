'use strict';
// v0.13.0 desktop QA round 2 – #5 card + Open-queue state follow the final outcome (no stale 'Sending…' / 'sent').
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const { decorate, scalpOutcome, orderOutcome, OpenQueue } = require('../../src/shared/trading/openQueue');
const market = require('../../src/shared/trading/market');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- #5 final outcome ----------------
const slot = (o) => ({ id: 's1', tradingsymbol: 'SAIL', status: '', rounds: [], net: 0, cur: null, ...o });
test('queue outcome (scalp): entering → in trade → booked / stopped out / cancelled / failed / cleared – never plain "sent"', () => {
  assert.match(scalpOutcome(slot({ state: 'entering' }), 'SAIL').text, /waiting for the fill/);
  assert.match(scalpOutcome(slot({ state: 'inTrade', cur: { latency: null } }), 'SAIL').text, /Filled – placing/);
  assert.match(scalpOutcome(slot({ state: 'inTrade', cur: { latency: { fillToSentMs: 3 } } }), 'SAIL').text, /In trade – target \+ stop-loss placed/);
  const booked = scalpOutcome(slot({ state: 'done', rounds: [{ how: 'target', net: 394.51 }], net: 394.51 }), 'SAIL'); assert.equal(booked.text, 'Booked +₹394.51 net'); assert.equal(booked.kind, 'pos');
  const stopped = scalpOutcome(slot({ state: 'done', rounds: [{ how: 'stop', net: -105.49 }], net: -105.49 }), 'SAIL'); assert.equal(stopped.text, 'Stopped out −₹105.49 net'); assert.equal(stopped.kind, 'neg');
  assert.match(scalpOutcome(slot({ state: 'stopped' }), 'SAIL').text, /nothing filled/);
  assert.match(scalpOutcome(slot({ state: 'failed', status: 'TCS: margin' }), 'SAIL').text, /^Failed – TCS: margin/);
  assert.match(scalpOutcome(slot({ state: 'done', tradingsymbol: 'SBIN', rounds: [{ how: 'target', net: 10 }], net: 10 }), 'SAIL').text, /\(now SBIN\)/, 'a backup took over');
  assert.match(scalpOutcome(slot({ state: 'between', rounds: [{ how: 'target', net: 10 }, { how: 'target', net: 20 }], net: 30 }), 'SAIL').text, /2 rounds, \+₹30\.00 total · next round pending/);
  assert.equal(scalpOutcome(slot({ state: 'queued' }), 'SAIL'), null);
});
test('queue outcome (orders): filled / rejected / cancelled / open from the last broker update', () => {
  assert.equal(orderOutcome({ status: 'COMPLETE' }).text, 'Filled'); assert.match(orderOutcome({ status: 'REJECTED', message: 'RMS: no margin' }).text, /^Rejected: RMS/);
  assert.match(orderOutcome({ status: 'CANCELLED' }).text, /Cancelled/); assert.match(orderOutcome({ status: 'OPEN', filled: 5, quantity: 10 }).text, /Partly filled \(5\/10\)/); assert.equal(orderOutcome(null), null);
});
test('decorate(): only fired rows change; a scalp row follows its slot, a plain row follows the order book, a vanished slot says so', () => {
  const rows = [{ id: 'q1', state: 'sent', scalp: 's1', order: { tradingsymbol: 'SAIL' } }, { id: 'q2', state: 'sent', order: { tradingsymbol: 'SBIN' }, result: { ok: true, order_id: '77' } }, { id: 'q3', state: 'queued', scalp: 's2', order: {} }, { id: 'q4', state: 'sent', scalp: 'gone', order: {} }, { id: 'q5', state: 'sent', order: {}, result: { ok: true, order_id: '99' } }];
  const out = decorate(rows, { scalpOf: (id) => (id === 's1' ? slot({ state: 'done', rounds: [{ how: 'stop', net: -50 }], net: -50 }) : null), orderStatusOf: (id) => (id === '77' ? { status: 'COMPLETE' } : null) });
  assert.equal(out[0].outcome.text, 'Stopped out −₹50.00 net'); assert.equal(out[1].outcome.text, 'Filled'); assert.equal(out[2].outcome, undefined); assert.match(out[3].outcome.text, /Cleared/); assert.equal(out[4].outcome, undefined, 'unknown order status: unchanged');
  assert.equal(rows[0].outcome, undefined, 'input not mutated');
});
test('OpenQueue.list() carries the scalp id so the host can follow the slot', () => {
  const q = new OpenQueue({ now: () => 1e12, fire: async () => ({ ok: true, order_id: '1' }) }); const it = q.add({ order: { tradingsymbol: 'SAIL' }, at: 1e12 + 5000, scalp: 's1' });
  assert.equal(q.list().find((x) => x.id === it.id).scalp, 's1');
});

test('host: after a scalp is booked, the Open-queue list says Booked/Stopped out, not "sent"; queue pushes follow scalp changes', async () => {
  const { createTrading } = require('../../src/main/trading/host'); const { Store } = require('../../src/main/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivbq-')); const store = new Store(dir, null);
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: Object.assign(function () { return { show() {} }; }, { isSupported: () => false }), session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {}; let t;
  try { t = createTrading({ store, isPackaged: false, electron, userData: dir, providers: {}, activeProvider: () => null }); t._internals.useInstruments([{ instrument_token: 758529, exchange: 'NSE', tradingsymbol: 'SAIL', tick_size: 0.01, lot_size: 1, last_price: 164, instrument_type: 'EQ' }]); } finally { console.warn = warn; }
  try {
    market.setQaMarketClosed(false); market.setQaMarketOpen(true);
    t._internals.onTicks([{ instrument_token: 758529, last_price: 164.2, recv_ts: Date.now() }]); t._internals.lastInput.trading = Date.now();
    const { desk, scalper } = t._internals;
    // simulate what the open queue does: an item that fired ('sent') for a scalp slot
    market.setQaMarketOpen(false); market.setQaMarketClosed(true);
    const a = await t.H.scalpGo({ symbols: 'SAIL', qty: 100, profit: 0.5, sl: 0.5, side: 'BUY', when: 'open', isTrusted: true }); const id = a.made[0];
    const item = desk.queue.items.find((x) => x.scalp === id); assert.ok(item); item.state = 'sent'; item.ackMs = 3; item.result = { ok: true, order_id: 'x1' };
    assert.equal((await t.H.queueList()).list.find((x) => x.id === item.id).outcome, undefined, 'still queued slot: no outcome yet');
    const s = scalper.get(id); s.state = 'done'; s.rounds.push({ how: 'target', net: 394.51 }); s.net = 394.51;
    const row = (await t.H.queueList()).list.find((x) => x.id === item.id); assert.equal(row.state, 'sent'); assert.equal(row.outcome.text, 'Booked +₹394.51 net');
    s.rounds[0] = { how: 'stop', net: -105.49 }; s.net = -105.49; assert.equal((await t.H.queueList()).list.find((x) => x.id === item.id).outcome.text, 'Stopped out −₹105.49 net');
  } finally { market.setQaMarketClosed(false); market.setQaMarketOpen(false); await t.kill('test').catch(() => {}); t.stop(); }
  await sleep(1);
});

test('renderer chips follow the real state: finished cards never show "Sending…" or reset to "Queued … Booked"', () => {
  const src = read('src/renderer/trading/scalp.js');
  const stepOf = new Function(`${src.slice(src.indexOf('const stepOf = (s) => {'), src.indexOf('  function statusLine(s)')).replace('const stepOf =', 'return')}`)();
  const R = [{ how: 'stop', net: -1 }];
  assert.equal(stepOf({ state: 'queued', rounds: [] }), 0); assert.equal(stepOf({ state: 'entering', rounds: [] }), 0); assert.equal(stepOf({ state: 'waitingTick', rounds: [] }), 0);
  assert.equal(stepOf({ state: 'inTrade', rounds: [], cur: {} }), 1); assert.equal(stepOf({ state: 'inTrade', rounds: [], cur: { latency: {} } }), 2);
  for (const st of ['done', 'between', 'stopped', 'failed', 'idle']) assert.equal(stepOf({ state: st, rounds: R }), 3, st + ' with a booked round ends on the last chip');
  assert.equal(stepOf({ state: 'stopped', rounds: [] }), -1);
  assert.match(src, /k > 0 \? 'Sent'/); assert.match(src, /Stopped out \$\{signed\(r\.net\)\} net/);
});
