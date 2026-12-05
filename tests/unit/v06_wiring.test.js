'use strict';
// v0.6.0 wiring: executor.modify / paper.modify / guard.pre, and the main-process Pro module with mocks
// (discipline lock → cancel + square-off, Exit All needs a trusted input, Telegram never inbound, layouts).
const test = require('node:test');
const assert = require('node:assert');
const { Executor } = require('../../src/main/trading/executor');
const { RiskGuard } = require('../../src/shared/trading/riskGuard');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const { createPro } = require('../../src/main/trading/pro');
const at = (s) => Date.parse(s + '+05:30');
const depth = (p) => ({ buy: [{ price: p - 0.1, quantity: 1000, orders: 1 }], sell: [{ price: p, quantity: 1000, orders: 1 }] });

function rig(over = {}) {
  let t = over.t || at('2026-10-14T11:00:00'); const clock = { get: () => t, set: (v) => { t = v; } }; const now = () => t;
  const guard = new RiskGuard({}, { now }); const paper = new PaperBroker({ now }); const audits = []; const notes = []; const pushes = []; const secrets = {};
  const S = { mode: 'paper', watchlists: [{ items: [] }], journal: [], marketProtection: 3, ...(over.S || {}) };
  const exec = new Executor({ guard, paper, now, audit: (e) => audits.push(e), mode: () => S.mode, kite: over.kite || (() => null) });
  let input = true; const files = {};
  const ctx = { S, save: () => {}, now, SMOKE: true, guard, paper, exec, audit: (e) => audits.push(e), notify: (a, b) => notes.push([a, b]), push: (c, p) => pushes.push([c, p]),
    findSym: () => null, symOf: (i) => `${i.exchange}:${i.tradingsymbol}`, lastTick: new Map(), tokenMap: new Map(), history: async () => [], nse: { get: async () => { throw new Error('offline'); } },
    store: { readJson: (f, d) => files[f] || d, writeJson: (f, v) => { files[f] = JSON.parse(JSON.stringify(v)); } }, userData: '/tmp',
    electron: over.electron || {}, getKite: over.kite || (() => null), getTwin: over.getTwin || (() => null), trackInput: () => {}, recentInput: () => input,
    confirmLive: async () => true, kill: () => {}, pushState: () => {}, secrets: () => secrets, setSecrets: (p) => { for (const [k, v] of Object.entries(p)) { if (v == null) delete secrets[k]; else secrets[k] = v; } },
    newsFor: async () => ({ items: [] }), nseSymbol: async () => null, aiAsk: async () => ({ text: '' }), instruments: () => [], appMetrics: () => [], tickerInfo: () => ({ connected: false, instruments: 0 }),
    setLowRam: () => {}, disarm: () => audits.push({ kind: 'disarm' }), ...(over.ctx || {}) };
  const pro = createPro(ctx);
  return { pro, ctx, S, exec, paper, guard, audits, notes, pushes, secrets, clock, setInput: (v) => { input = v; } };
}
const buy = (sym, qty, price) => ({ exchange: 'NSE', tradingsymbol: sym, transaction_type: 'BUY', quantity: qty, order_type: 'LIMIT', price, product: 'MIS', validity: 'DAY' });

test('guard.pre hook blocks entries but never exits', () => {
  const g = new RiskGuard({}, { now: () => at('2026-10-14T11:00:00') }); g.pre = (o, { exit }) => (exit ? { ok: true } : { ok: false, code: 'discipline', reason: 'locked' });
  assert.equal(g.check(buy('INFY', 1, 1500), { ltp: 1500 }).ok, false);
  assert.equal(g.check({ ...buy('INFY', 1, 1500), transaction_type: 'SELL' }, { ltp: 1500, exit: true }).ok, true);
});

test('paper.modify + executor.modify: trail the trigger, convert an unfilled SL to MARKET; live modify uses Kite (mocked)', async () => {
  const r = rig(); r.paper.setTick('NSE:INFY', { last_price: 1500, depth: depth(1500) });
  const sl = await r.exec.place({ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'SELL', quantity: 5, order_type: 'SL', trigger_price: 1480, price: 1478, product: 'MIS', validity: 'DAY' }, { ltp: 1500, exit: true });
  assert.ok(sl.ok, sl.reason);
  const m = await r.exec.modify(sl.order_id, { trigger_price: 1490, price: 1488 }); assert.ok(m.ok, m.reason);
  assert.equal(r.paper.orders().find((o) => o.order_id === sl.order_id).trigger_price, 1490);
  assert.equal(r.exec.tracked.get(String(sl.order_id)).mods, 1);
  assert.equal((await r.exec.modify(sl.order_id, {})).ok, false, 'empty patch refused');
  r.paper.setTick('NSE:INFY', { last_price: 1470, depth: depth(1470) });
  const mk = await r.exec.modify(sl.order_id, { order_type: 'MARKET', market_protection: 3 }); assert.ok(mk.ok);
  assert.equal(r.paper.orders().find((o) => o.order_id === sl.order_id).status, 'COMPLETE');
  // live: body goes to kite.modifyOrder, MARKET strips price and keeps protection
  const calls = []; const k = { modifyOrder: async (v, id, body) => { calls.push({ v, id, body }); return { order_id: id }; } };
  const r2 = rig({ kite: () => k, S: { mode: 'live' } });
  r2.exec.tracked.set('250001', { order: { exchange: 'NSE', tradingsymbol: 'INFY', order_type: 'SL', trigger_price: 1480, price: 1478, quantity: 5 }, variety: 'regular', status: 'TRIGGER PENDING', live: true });
  assert.ok((await r2.exec.modify('250001', { order_type: 'MARKET', price: 1478 })).ok);
  assert.deepEqual(calls[0], { v: 'regular', id: '250001', body: { order_type: 'MARKET', market_protection: -1 } });
});

test('pro: discipline lock after 5 s breach → disarm, cancel open orders, square off, entries blocked, exits allowed', async () => {
  const r = rig({ t: at('2026-10-14T09:00:00') });
  assert.ok(r.pro.H.disciplineSet({ maxLoss: 1000 }).ok);
  r.clock.set(at('2026-10-14T11:00:00'));
  r.paper.setTick('NSE:SBIN', { last_price: 800, depth: depth(800) });
  const e = await r.exec.place({ ...buy('SBIN', 20, 800), order_type: 'MARKET' }, { ltp: 800 }); assert.ok(e.ok, e.reason);
  const pend = await r.exec.place(buy('SBIN', 10, 700), { ltp: 800 }); assert.ok(pend.ok);
  r.paper.setTick('NSE:SBIN', { last_price: 740, depth: depth(740) }); // −1200
  await r.pro.pnlLoop(); assert.equal(r.pro.disc.lock, null, 'needs a sustained breach');
  r.clock.set(r.clock.get() + 5200); await r.pro.pnlLoop();
  assert.ok(r.pro.disc.lock, 'locked'); assert.ok(r.audits.some((a) => a.kind === 'disarm'));
  assert.equal(r.paper.orders().find((o) => o.order_id === pend.order_id).status, 'CANCELLED');
  assert.equal(r.paper.positions().find((p) => p.tradingsymbol === 'SBIN').quantity, 0, 'squared off');
  const blocked = await r.exec.place(buy('SBIN', 1, 740), { ltp: 740 }); assert.equal(blocked.ok, false); assert.match(blocked.reason, /Discipline Lock/);
  assert.match(r.pro.H.disciplineSet({ maxLoss: 5000 }).refused[0].reason, /only be tightened/);
});

test('pro: max trades/day counts entries only; reducing orders pass', async () => {
  const r = rig({ t: at('2026-10-14T09:00:00') }); r.pro.H.disciplineSet({ maxTrades: 1 }); r.clock.set(at('2026-10-14T11:00:00'));
  r.paper.setTick('NSE:TCS', { last_price: 3600, depth: depth(3600) });
  assert.ok((await r.exec.place({ ...buy('TCS', 2, 3600), order_type: 'MARKET' }, { ltp: 3600 })).ok);
  await r.pro.pnlLoop();
  const second = await r.exec.place({ ...buy('TCS', 1, 3600), order_type: 'MARKET' }, { ltp: 3600 }); assert.equal(second.ok, false); assert.match(second.reason, /Max 1 trades/);
  const sell = await r.exec.place({ ...buy('TCS', 2, 3600), transaction_type: 'SELL', order_type: 'MARKET' }, { ltp: 3600 }); assert.ok(sell.ok, 'closing sell is an exit');
});

test('pro: Exit All needs a trusted input, then exits paced via the guard rate limit', async () => {
  const r = rig(); r.paper.setTick('NSE:INFY', { last_price: 1500, depth: depth(1500) });
  await r.exec.place({ ...buy('INFY', 3, 1500), order_type: 'MARKET' }, { ltp: 1500 });
  await assert.rejects(r.pro.H.exitAll({ isTrusted: false }), /real click/);
  r.setInput(false); await assert.rejects(r.pro.H.exitAll({ isTrusted: true }), /real click/); r.setInput(true);
  const out = await r.pro.H.exitAll({ isTrusted: true }); assert.equal(out.exits.length, 1); assert.ok(out.exits[0].ok);
  assert.equal(r.paper.positions()[0].quantity, 0);
});

test('pro: trailing SL modifies the broker stop on ticks; GTT demo rejection is surfaced and retryable', async (t) => {
  const SIM = require('../../src/shared/trading/sim'); SIM.setEnabled(true); t.after(() => SIM.setEnabled(false));
  const r = rig(); r.paper.setTick('NSE:INFY', { last_price: 1500, depth: depth(1500) });
  const sl = await r.exec.place({ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'SELL', quantity: 5, order_type: 'SL-M', trigger_price: 1470, product: 'MIS', validity: 'DAY' }, { ltp: 1500, exit: true });
  await r.pro.H.trailAdd({ orderId: sl.order_id, mode: 'points', value: 20 });
  r.paper.setTick('NSE:INFY', { last_price: 1520, depth: depth(1520) }); await r.pro.onTick('NSE:INFY', { last_price: 1520 });
  assert.equal(r.paper.orders().find((o) => o.order_id === sl.order_id).trigger_price, 1500);
  const ex = r.pro.H.gttDemoReject(); assert.equal(ex.gttRejects[0].state, 'new'); assert.ok(r.notes.some((n) => /REJECTED/.test(n[0])));
});

test('pro: Telegram token stored via setSecrets, only a mask is returned, inbound always refused', async () => {
  const r = rig(); const tok = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ';
  const info = r.pro.H.telegramSave({ token: tok, chatId: '987654321', on: true });
  assert.equal(r.secrets.tgToken, tok); assert.ok(!JSON.stringify(info).includes(tok)); assert.ok(!JSON.stringify(r.audits).includes(tok));
  assert.equal(r.pro.H.telegramInbound().accepted, false);
  assert.ok(!Object.keys(r.pro.H).some((k) => /telegram(Order|Command|Webhook|Poll)/i.test(k)));
  assert.throws(() => r.pro.H.telegramSave({ token: 'nope' }));
  r.pro.H.telegramClear(); assert.equal(r.secrets.tgToken, undefined);
});

test('pro: layouts save per display set and restore pop-outs (mocked screen/BrowserWindow)', () => {
  const made = [];
  class BW { constructor(o) { this.o = o; this.b = { x: o.x || 0, y: o.y || 0, width: o.width, height: o.height }; this.webContents = { setWindowOpenHandler() {}, on() {} }; made.push(this); } isDestroyed() { return false; } loadFile(f, q) { this.q = q; } on() {} getBounds() { return this.b; } setBounds(b) { this.b = b; } focus() {} close() {} }
  const ds = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }, { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 }];
  const screen = { getAllDisplays: () => ds, getPrimaryDisplay: () => ds[0] };
  const r = rig({ electron: { BrowserWindow: BW, screen } });
  r.pro.H.popOut({ view: 'chart', bounds: { x: 2000, y: 50, width: 900, height: 700 } }); assert.equal(made[0].q.query.pop, 'chart');
  assert.ok(r.pro.isPopSender(made[0].webContents)); assert.equal(r.pro.isPopSender({}), false);
  const saved = r.pro.H.layoutSave({ name: 'desk' }); assert.equal(saved.windows.length, 1);
  r.pro.stop(); const r2 = rig({ electron: { BrowserWindow: BW, screen }, S: { layouts: r.S.layouts } });
  const res = r2.pro.layoutRestore(); assert.equal(res.restored, 1); assert.ok(res.exact); assert.ok(made[made.length - 1].b.x >= 1920, 'back on the 2nd screen');
  assert.throws(() => r.pro.H.popOut({ view: 'evil' }));
});

test('v0.8.2 no demo: demo tradebook and simulated GTT rejection are refused; no orders are created', async () => {
  const r = rig();
  assert.throws(() => r.pro.H.ledgerDemo(), /Not available/);
  assert.throws(() => r.pro.H.gttDemoReject(), /Not available/);
  assert.equal(r.paper.orders ? r.paper.orders.length || r.paper.orders.size || 0 : 0, 0);
});
