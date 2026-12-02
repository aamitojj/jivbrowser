'use strict';
// v0.13.0 desktop QA round 2 – #2 backup ranking respects the user's list and never auto-adds symbols where ₹0.50 cannot beat the charges.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const B = require('../../src/shared/trading/backups');
const Q = require('../../src/shared/trading/scalp');
const market = require('../../src/shared/trading/market');

const PX = { SAIL: 164, SBIN: 812.35, BHARTIARTL: 1890.6, HDFCBANK: 1688.2, INFY: 1525.3, TCS: 3120.4, RELIANCE: 1264.6, NMDC: 77 };
const lookup = (sym) => (PX[sym] ? { exchange: 'NSE', instrument_token: 100 + Object.keys(PX).indexOf(sym), tick: sym === 'SAIL' ? 0.01 : 0.05, lot: 1, price: PX[sym] } : null);
const sizing = (price, qty, sl = 0.5) => ({ side: 'BUY', profit: 0.5, sl, cushionTicks: 0, riskPerTrade: Math.round(qty * sl * 100) / 100, notional: qty * price, minQty: 0, capQty: Infinity });

test('viability: ₹0.50 on INFY (~₹1525) can never beat charges at the sized quantity; SAIL (~₹164) can', () => {
  const infy = B.viability({ price: 1525.3, tick: 0.05, ...sizing(164, 1000) }); assert.equal(infy.ok, false); assert.match(infy.why, /never beat the charges|below the .*break-even/);
  const sail = B.viability({ price: 164, tick: 0.01, ...sizing(164, 1000) }); assert.equal(sail.ok, true); assert.ok(sail.qty >= sail.be);
  assert.equal(B.viability({ price: 0, ...sizing(164, 1000) }).unknown, true, 'no price yet: not judged (re-checked at the open)');
});

test('USER LIST WINS: "SAIL, SBIN, BHARTIARTL, HDFCBANK" with primary NMDC → exactly SAIL › SBIN › BHARTIARTL › HDFCBANK, never INFY / TCS / RELIANCE', () => {
  const r = B.planBackups({ own: ['SAIL', 'SBIN', 'BHARTIARTL', 'HDFCBANK'], auto: true, autoCandidates: ['INFY', 'TCS', 'RELIANCE', 'SAIL'], primaries: ['NMDC'], lookup, sizing: sizing(77, 1000) });
  assert.equal(r.source, 'yours'); assert.deepEqual(r.list.map((b) => b.tradingsymbol), ['SAIL', 'SBIN', 'BHARTIARTL', 'HDFCBANK']);
  assert.deepEqual(r.dropped, []);
});
test('user list: the user\'s order is kept; unknown / primary symbols are dropped with a reason; a non-viable one stays but is flagged (skipped at the open)', () => {
  const r = B.planBackups({ own: ['HDFCBANK', 'NOPE', 'SAIL', 'NMDC', 'INFY'], auto: true, autoCandidates: ['TCS'], primaries: ['NMDC'], lookup, sizing: sizing(77, 1000) });
  assert.deepEqual(r.list.map((b) => b.tradingsymbol), ['HDFCBANK', 'SAIL', 'INFY']);
  assert.deepEqual(r.dropped.map((d) => [d.symbol, d.why]), [['NOPE', 'not in the NSE instrument list'], ['NMDC', 'already one of your primary symbols']]);
  const infy = r.list.find((b) => b.tradingsymbol === 'INFY'); assert.match(infy.warn, /will be skipped at the open/);
  assert.equal(r.list.find((b) => b.tradingsymbol === 'SAIL').warn, null);
  assert.ok(!r.list.some((b) => b.tradingsymbol === 'TCS'), 'nothing auto-added to a typed list');
});
test('user list with no valid symbol never falls back to auto-ranking', () => {
  const r = B.planBackups({ own: ['NOPE'], auto: true, autoCandidates: ['SAIL', 'SBIN'], primaries: [], lookup, sizing: sizing(77, 1000) });
  assert.equal(r.source, 'yours'); assert.deepEqual(r.list, []); assert.equal(r.dropped.length, 1);
});
test('AUTO-RANK (empty list): non-viable symbols are filtered out and listed with why; viable ones keep the ranked order', () => {
  const r = B.planBackups({ own: [], auto: true, autoCandidates: ['INFY', 'TCS', 'SAIL', 'RELIANCE', 'NMDC', 'SBIN'], primaries: ['NMDC'], lookup, sizing: sizing(77, 1000) });
  assert.equal(r.source, 'auto');
  assert.ok(!r.list.some((b) => ['INFY', 'TCS'].includes(b.tradingsymbol)), 'INFY/TCS cannot beat ₹0.50 charges at this size');
  assert.deepEqual(r.list.map((b) => b.tradingsymbol).slice(0, 1), ['SAIL']);
  const di = r.dropped.find((d) => d.symbol === 'INFY'); assert.ok(di && di.why && di.source === 'auto');
  assert.ok(r.list.every((b) => !b.warn), 'every auto-added backup is viable');
  assert.deepEqual(B.planBackups({ own: [], auto: false, autoCandidates: ['SAIL'], primaries: [], lookup, sizing: sizing(77, 1000) }).list, [], 'auto off + empty list = no backups');
});

test('Scalper keeps a typed list in order when the pre-open / AI Assist proposes a re-rank (they only filter); auto lists are still re-ranked', () => {
  market.setQaMarketOpen(true);
  const mk = () => new Q.Scalper({ place: async () => ({ ok: true, order_id: '1' }), cancel: () => {}, quote: (ex, sym) => ({ ltp: PX[sym] || 100, tickSize: 0.05, lot: 1, tick: {} }), setTimer: () => 1, now: () => Date.now(), mode: () => 'paper', killed: () => false });
  const bk = ['SBIN', 'SAIL'].map((x) => ({ tradingsymbol: x }));
  const a = mk(); const s = a.add({ tradingsymbol: 'NMDC', qty: 100, profit: 0.5, sl: 0.5, backups: bk, backupSource: 'yours' }); a.markQueued(s.id, { at: Date.now() + 1000, tag: 't1', queueId: 'q1' });
  a.preopenApply(s.id, { action: 'keep', backups: ['SAIL', 'SBIN'], phase: 'discovery' }); assert.deepEqual(a.get(s.id).backups.map((b) => b.tradingsymbol), ['SBIN', 'SAIL']);
  assert.equal(a.get(s.id).bkSource, 'yours');
  const b2 = mk(); const s2 = b2.add({ tradingsymbol: 'NMDC', qty: 100, profit: 0.5, sl: 0.5, backups: bk, backupSource: 'auto' }); b2.markQueued(s2.id, { at: Date.now() + 1000, tag: 't2', queueId: 'q2' });
  b2.preopenApply(s2.id, { action: 'keep', backups: ['SAIL', 'SBIN'], phase: 'discovery' }); assert.deepEqual(b2.get(s2.id).backups.map((b) => b.tradingsymbol), ['SAIL', 'SBIN']);
  market.setQaMarketOpen(false);
});

test('host: scalpGo with a typed backup list arms exactly that list; with an empty list the auto ranking drops INFY and says why', async () => {
  const { createTrading } = require('../../src/main/trading/host'); const { Store } = require('../../src/main/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivbk-')); const store = new Store(dir, null);
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: Object.assign(function () { return { show() {} }; }, { isSupported: () => false }), session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {}; let t;
  try {
    t = createTrading({ store, isPackaged: false, electron, userData: dir, providers: {}, activeProvider: () => null });
    t._internals.useInstruments(Object.entries(PX).map(([sym, p], i) => ({ instrument_token: 100 + i, exchange: 'NSE', tradingsymbol: sym, tick_size: sym === 'SAIL' ? 0.01 : 0.05, lot_size: 1, last_price: p, instrument_type: 'EQ' })));
  } finally { console.warn = warn; }
  try {
    // watchlist order (the auto-ranking source when no pre-open board / closing ranking exists): the QA order INFY, TCS, RELIANCE first
    t.H.saveWatchlists([{ name: 'QA', items: ['INFY', 'TCS', 'RELIANCE', 'SAIL', 'NMDC', 'SBIN', 'HDFCBANK'].map((x) => ({ exchange: 'NSE', tradingsymbol: x, instrument_token: 100 + Object.keys(PX).indexOf(x) })) }]);
    Object.assign(t._internals.guard.limits, { maxQty: 5000, maxOrderValue: 1e7 });
    market.setQaMarketOpen(false); market.setQaMarketClosed(true);
    t._internals.onTicks(Object.entries(PX).map(([sym, p], i) => ({ instrument_token: 100 + i, last_price: p, recv_ts: Date.now() })));
    t._internals.lastInput.trading = Date.now();
    const a = await t.H.scalpGo({ symbols: 'NMDC', backups: 'SAIL, SBIN, BHARTIARTL, HDFCBANK', autoBackups: true, qty: 1000, profit: 0.5, sl: 0.5, side: 'BUY', when: 'open', isTrusted: true });
    const s = t._internals.scalper.get(a.made[0]);
    assert.deepEqual(s.backups.map((b) => b.tradingsymbol), ['SAIL', 'SBIN', 'BHARTIARTL', 'HDFCBANK']); assert.equal(s.bkSource, 'yours');
    assert.ok(!s.backups.some((b) => ['INFY', 'TCS', 'RELIANCE'].includes(b.tradingsymbol)));
    const view = t.H.scalpState().list.find((x) => x.id === s.id); assert.equal(view.bkSource, 'yours'); assert.ok(Array.isArray(view.bkDropped));
    t._internals.lastInput.trading = Date.now();
    const c = await t.H.scalpGo({ symbols: 'SBIN', backups: '', autoBackups: true, qty: 500, profit: 0.5, sl: 0.5, side: 'BUY', when: 'open', isTrusted: true });
    const s2 = t._internals.scalper.get(c.made[0]); assert.equal(s2.bkSource, 'auto');
    assert.ok(!s2.backups.some((x) => ['INFY', 'TCS', 'RELIANCE'].includes(x.tradingsymbol)), 'names that cannot beat ₹0.50 charges are never auto-added: ' + s2.backups.map((x) => x.tradingsymbol));
    assert.ok(s2.backups.length > 0 && s2.backups.every((x) => !x.warn));
    assert.ok(s2.bkDropped.some((d) => d.symbol === 'INFY' && d.why), 'INFY listed as "not added" with a reason: ' + JSON.stringify(s2.bkDropped));
  } finally { market.setQaMarketClosed(false); await t.kill('test').catch(() => {}); t.stop(); }
});

test('renderer: armed card shows where the list came from, flagged backups and "Not added: … (why)"; the field no longer looks pre-filled with auto picks', () => {
  const ui = read('src/renderer/trading/scalp.js');
  for (const re of [/function backupsBox\(s\)/, /your list/, /auto-ranked/, /'Not added: '/, /qs-bk-warn/]) assert.match(ui, re);
  assert.doesNotMatch(ui, /placeholder: \(st\.autoBackups/);
});

