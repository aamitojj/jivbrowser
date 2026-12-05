'use strict';
// v0.13 analysis windows (closing ranking, pre-open board/gap logic), simulated QA open clock, AI-in-trades levels and validation.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../../src/shared/trading/sessions');
const A = require('../../src/shared/trading/tradeAi');
const market = require('../../src/shared/trading/market');
const { OpenQueue } = require('../../src/shared/trading/openQueue');
const { aiTextIsSafe } = require('../../src/shared/trading/advisor');

const T0 = Date.UTC(2026, 11, 1, 3, 45) / 1000; // 09:15 IST, 1 Dec 2026
function day(trend) { // 75 five-minute candles 09:15→15:30, steady trend, heavier last 30 min
  const out = []; let p = 100;
  for (let i = 0; i < 75; i++) { const o = p; p = +(p + trend).toFixed(2); out.push({ time: T0 + i * 300, open: o, high: Math.max(o, p) + 0.05, low: Math.min(o, p) - 0.05, close: p, volume: i >= 69 ? 3000 : 1000 }); }
  return out;
}
const daily = (n, c) => Array.from({ length: n }, (_, i) => ({ time: T0 - (n - i) * 86400, open: c, high: c + 1, low: c - 1, close: c }));

test('closing row: close location, VWAP, last-30-min trend/volume, side and gap risk', () => {
  const up = S.closingRow({ symbol: 'UP', intraday: day(0.05), daily: daily(25, 100) });
  assert.equal(up.side, 'BUY'); assert.ok(up.closeLoc > 0.9); assert.ok(up.close > up.vwap); assert.ok(up.trend30 > 0); assert.ok(up.volShare30 > 0.12);
  assert.ok(up.why.some((w) => /last 30 min/.test(w)));
  const dn = S.closingRow({ symbol: 'DN', intraday: day(-0.05), daily: daily(25, 100), eventRisk: 'today' });
  assert.equal(dn.side, 'SELL'); assert.equal(dn.gapRisk, 'high', 'event + closed at the low');
  assert.equal(S.closingRow({ symbol: 'X' }).skip, true);
  const flat = S.closingRow({ symbol: 'FLAT', intraday: day(0), daily: daily(25, 100) }); assert.equal(flat.side, null);
});

test('closing ranking: primaries are clear sides without high gap risk; the rest are ranked backups', () => {
  const rows = [S.closingRow({ symbol: 'UP', intraday: day(0.05), daily: daily(25, 100) }), S.closingRow({ symbol: 'DN', intraday: day(-0.05), daily: daily(25, 100), eventRisk: 'today' }), S.closingRow({ symbol: 'FLAT', intraday: day(0), daily: daily(25, 100) }), S.closingRow({ symbol: 'NONE' })];
  const r = S.rankClosing(rows, { primaries: 2 });
  assert.deepEqual(r.primaries, ['UP']); assert.ok(r.backups.includes('DN') && r.backups.includes('FLAT')); assert.ok(!r.backups.includes('NONE'));
  assert.equal(r.rows[0].rank, 1);
});

test('pre-open: gap beyond the limit swaps, Auto gets its side, other-way pre-open swaps, backups re-ranked (gap-broken backups dropped)', () => {
  const rows = [
    { symbol: 'SAIL', iep: 164.95, prevClose: 164.2, gapPct: 0.46, buyQty: 150000, sellQty: 100000, imbalance: 1.5 },
    { symbol: 'RELIANCE', iep: 1300, prevClose: 1264.6, gapPct: 2.8, buyQty: 2.2, sellQty: 1, imbalance: 2.2 },
    { symbol: 'INFY', iep: 1488, prevClose: 1501.5, gapPct: -0.9, buyQty: 40, sellQty: 100, imbalance: 0.4 },
    { symbol: 'SBIN', iep: 815.2, prevClose: 812.35, gapPct: 0.35, buyQty: 130, sellQty: 100, imbalance: 1.3 },
  ];
  const b = S.preopenBoard({ rows, gapMaxPct: 1.5, armed: [
    { id: 'a', symbol: 'RELIANCE', side: 'BUY', backups: ['INFY', 'SBIN'] },
    { id: 'b', symbol: 'SAIL', side: 'AUTO', backups: ['RELIANCE', 'SBIN'] },
    { id: 'c', symbol: 'INFY', side: 'BUY', backups: ['SBIN'] },
  ] });
  const by = Object.fromEntries(b.actions.map((x) => [x.id, x]));
  assert.equal(by.a.action, 'swap'); assert.match(by.a.why[0], /beyond your 1.5% limit/); assert.deepEqual(by.a.backups, ['SBIN', 'INFY'], 'BUY plan: SBIN agrees, INFY points down');
  assert.equal(by.b.action, 'side'); assert.equal(by.b.side, 'BUY'); assert.deepEqual(by.b.backups, ['SBIN'], 'RELIANCE gap breaks the limit → dropped');
  assert.equal(by.c.action, 'swap'); assert.match(by.c.why[0], /other way/);
  assert.equal(b.rows[0].symbol, 'RELIANCE', 'strongest pre-open first'); assert.equal(b.rows[0].gapOk, false);
  assert.equal(S.preopenBias({ symbol: 'Z', gapPct: null }).side, null);
});

test('QA simulated open: virtual 09:00→09:15 clock over launch→openAt; phases; status pre-open → open', () => {
  const start = Date.now(); const openAt = start + 180e3;
  market.setQaOpenAt(openAt, start);
  try {
    assert.equal(market.preopenClock(start).phase, 'order-entry'); assert.equal(market.preopenClock(start).vclock, '09:00:00');
    assert.equal(market.preopenClock(start + 100e3).phase, 'discovery'); // 09:08:20
    assert.equal(market.preopenClock(start + 150e3).phase, 'buffer'); // 09:12:30
    assert.equal(market.preopenClock(openAt).phase, 'open');
    assert.equal(market.status(start, 'NSE').session, 'pre-open'); assert.equal(market.status(openAt + 1, 'NSE').session, 'open');
    const q = new OpenQueue({ qaOpenAt: () => openAt, fire: async () => ({ ok: true }) }); assert.equal(q.defaultAt(), openAt, 'queue arms for the simulated open');
    assert.ok(new OpenQueue({ qaOpenAt: () => start - 1, fire: async () => ({ ok: true }) }).defaultAt() > start, 'past QA open → the real next open');
  } finally { market.setQaOpenAt(0); }
  assert.equal(market.preopenClock(Date.now()).sim, false);
});

test('open queue pre-warms ~1.5 s before the fire time', async () => {
  const timers = []; const warmed = [];
  const q = new OpenQueue({ now: () => 1000, setTimer: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimer: () => {}, prewarm: (at) => warmed.push(at), fire: async () => ({ ok: true }) });
  q.add({ order: { tradingsymbol: 'SAIL', quantity: 1, transaction_type: 'BUY', order_type: 'LIMIT', price: 164, product: 'MIS', exchange: 'NSE' }, at: 11000 });
  q.arm && q.arm();
  const pw = timers.find((t) => t.ms === 8500); assert.ok(pw, `pre-warm timer at fire-1.5 s (timers: ${timers.map((t) => t.ms)})`); pw.f(); assert.deepEqual(warmed, [11000]);
});

test('AI levels: Off / Suggest / Assist; Normal mode or no AI → rules only', () => {
  assert.deepEqual(A.LEVELS, ['off', 'suggest', 'assist']); assert.equal(A.normLevel('bogus'), 'off');
  assert.equal(A.effective('assist', { aiMode: true, provider: true }).level, 'assist');
  assert.equal(A.effective('assist', { aiMode: false, provider: true }).level, 'off');
  assert.match(A.effective('suggest', { aiMode: true, provider: false }).why, /No AI connected/);
  assert.equal(A.effective('off', { aiMode: true, provider: true }).level, 'off');
});

test('AI pre-open validation: allowed actions only, gap rule wins, backups from the list, no numbers from the AI, reasons number-checked', () => {
  const board = { phase: 'discovery', rows: [{ symbol: 'SAIL', iep: 164.95, prevClose: 164.2, gapPct: 0.46, buyQty: 150000, sellQty: 100000, imbalance: 1.5 }, { symbol: 'RELIANCE', iep: 1300, prevClose: 1264.6, gapPct: 2.8 }],
    actions: [{ id: 'a', action: 'swap', why: ['gap +2.8% beyond your 1.5% limit'], backups: ['SBIN'] }, { id: 'b', action: 'side', backups: ['SBIN'] }, { id: 'c', action: 'keep', backups: [] }] };
  const armed = [{ id: 'a', symbol: 'RELIANCE', side: 'BUY', sl: 0.5, qty: 10, backups: ['SBIN', 'INFY'] }, { id: 'b', symbol: 'SAIL', side: 'AUTO', sl: 0.5, qty: 1000, backups: ['SBIN'] }, { id: 'c', symbol: 'INFY', side: 'BUY', sl: 0.5, qty: 10, backups: [] }];
  const reply = JSON.stringify({ decisions: [
    { id: 'a', action: 'KEEP', backups: ['INFY', 'TSLA'], reason: 'RELIANCE gap 2.8% is too big' },
    { id: 'b', action: 'SELL', price: 170, reason: 'SAIL will hit ₹180 today' },
    { id: 'c', action: 'BUY', reason: 'looks fine' },
    { id: 'zzz', action: 'SKIP' },
  ], summary: 'Gap-up market' });
  const v = A.validatePreopen(reply, { board, armed, isSafe: aiTextIsSafe });
  assert.equal(v.ok, true); const by = Object.fromEntries(v.decisions.map((d) => [d.id, d]));
  assert.equal(by.a.action, 'swap'); assert.equal(by.a.overridden, 'gap rule wins'); assert.deepEqual(by.a.backups, ['INFY', 'SBIN']);
  assert.equal(by.b.action, 'side'); assert.equal(by.b.side, 'SELL'); assert.match(by.b.reason, /hidden/, 'invented ₹180 hidden');
  assert.equal(by.c.action, 'keep', 'fixed-side trade cannot be flipped by the AI');
  assert.ok(v.dropped.some((d) => /TSLA/.test(d)) && v.dropped.some((d) => /"price"/.test(d)) && v.dropped.some((d) => /unknown trade id/.test(d)));
  assert.equal(A.validatePreopen('not json', { board, armed }).ok, false);
});

test('AI closing re-rank keeps known symbols only and the rule sides; notes number-checked; rule review counts switches', () => {
  const rank = S.rankClosing([S.closingRow({ symbol: 'UP', intraday: day(0.05), daily: daily(25, 100) }), S.closingRow({ symbol: 'DN', intraday: day(-0.05), daily: daily(25, 100) })]);
  const out = A.applyClosing(rank, JSON.stringify({ order: ['DN', 'FAKE', 'UP'], notes: { DN: 'weak close', UP: 'target ₹999' } }), { isSafe: aiTextIsSafe });
  assert.deepEqual(out.rows.map((r) => r.symbol), ['DN', 'UP']); assert.equal(out.rows[0].side, 'SELL'); assert.equal(out.rows[0].aiNote, 'weak close'); assert.equal(out.rows[1].aiNote, null);
  assert.equal(A.applyClosing(rank, 'nope').ai.ok, false);
  const rv = A.ruleReview([{ tradingsymbol: 'SBIN', rounds: [{ how: 'target', net: 33.14, latency: { fillToSentMs: 0.4 } }, { how: 'stop', net: -60 }], switches: [{ kind: 'margin' }, { kind: 'nofill' }, { kind: 'ran' }] }]);
  assert.equal(rv.switches, 3); assert.equal(rv.net, -26.86); assert.ok(rv.lines.some((l) => /margin rejects/.test(l)) && rv.lines.some((l) => /entries missed/.test(l)));
});

test('mock Kite QA open: pre-open /quote gives IEP as ohlc.open with prev close, then the open; faults reject with Kite wording', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { Kite } = require('../../src/main/trading/kite');
  const { startMockKite } = require('../../scripts/mock-kite');
  const qa = require('../../src/shared/trading/qaFaults');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivpo-'));
  const openAt = Date.now() + 600;
  const mk = await startMockKite({ port: 0, wsPort: 0, rtt: [0, 0], fillMs: [0, 0], dir, seed: false, ticks: false, preopen: true, openAt, faults: true });
  const k = new Kite({ apiKey: mk.MOCK.apiKey, accessToken: mk.MOCK.accessToken, root: mk.root, ca: mk.ca });
  try {
    const q = (await k.quote(['NSE:SAIL', 'NSE:RELIANCE']));
    const d = q.data || q; const sail = d['NSE:SAIL'];
    assert.equal(sail.ohlc.open, qa.iepOf(sail.ohlc.close, 'SAIL', 0.01), 'IEP in ohlc.open'); assert.ok(sail.ohlc.open > sail.ohlc.close, 'SAIL gaps up +0.45%');
    assert.ok(sail.buy_quantity > sail.sell_quantity);
    const rel = d['NSE:RELIANCE']; assert.ok((rel.ohlc.open - rel.ohlc.close) / rel.ohlc.close > 0.02, 'RELIANCE +2.8% gap');
    await new Promise((res) => setTimeout(res, Math.max(0, openAt - Date.now() + 50))); // after the simulated 09:15
    await assert.rejects(k.placeOrder('regular', { exchange: 'NSE', tradingsymbol: 'TCS', transaction_type: 'BUY', quantity: 100, order_type: 'LIMIT', price: 3120, product: 'MIS' }).then(async (r) => { const id = (r.data || r).order_id; await new Promise((res) => setTimeout(res, 50)); const h = await k.call('GET', '/orders/' + id); const last = (h.data || h).slice(-1)[0]; if (last.status === 'REJECTED') throw new Error(last.status_message); return last; }), /Required margin is/);
  } finally { k.destroy(); await mk.close(); }
});

test('host: AI level IPC (real click, Normal mode → rules only), pre-open board from ticks, armed scalp gap-swapped, review', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { createTrading } = require('../../src/main/trading/host'); const { Store } = require('../../src/main/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv13h-')); const store = new Store(dir, null);
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: Object.assign(function () { return { show() {} }; }, { isSupported: () => false }), session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {}; let t;
  try {
    t = createTrading({ store, isPackaged: false, electron, userData: dir, providers: {}, activeProvider: () => null });
    t._internals.useInstruments([{ instrument_token: 1, exchange: 'NSE', tradingsymbol: 'RELIANCE', tick_size: 0.1, lot_size: 1, last_price: 1264.6 }, { instrument_token: 2, exchange: 'NSE', tradingsymbol: 'SBIN', tick_size: 0.05, lot_size: 1, last_price: 812.35 }, { instrument_token: 3, exchange: 'NSE', tradingsymbol: 'SAIL', tick_size: 0.01, lot_size: 1, last_price: 164 }]);
  } finally { console.warn = warn; }
  try {
    const ta = t.H.tradeAi(); assert.equal(ta.level, 'off'); assert.equal(ta.want, 'suggest'); assert.match(ta.why, /Normal mode/);
    assert.throws(() => t.H.setTradeAi({ level: 'assist', isTrusted: true }), /real click/);
    t._internals.lastInput.trading = Date.now(); assert.equal(t.H.setTradeAi({ level: 'assist', isTrusted: true }).want, 'suggest');
    // simulated pre-open: discovery phase now, open in 60 s
    const start = Date.now() - 120e3; const openAt = Date.now() + 60e3; market.setQaOpenAt(openAt, start);
    t._internals.onTicks([{ instrument_token: 1, last_price: 1264.6, ohlc: { open: 1300, close: 1264.6 }, total_buy_quantity: 220, total_sell_quantity: 100, recv_ts: Date.now() }, { instrument_token: 2, last_price: 812.35, ohlc: { open: 815.2, close: 812.35 }, total_buy_quantity: 130, total_sell_quantity: 100, recv_ts: Date.now() }]);
    const a = await t.H.scalpGo({ symbols: 'RELIANCE', backups: 'SAIL', qty: 10, profit: 0.5, sl: 0.5, side: 'BUY', when: 'open', isTrusted: true });
    const id = a.made[0]; assert.equal(t._internals.scalper.get(id).state, 'queued');
    const b = await t.H.preopen(); assert.equal(b.sim, true); assert.ok(['discovery', 'buffer'].includes(b.phase));
    const row = b.rows.find((r) => r.symbol === 'RELIANCE'); assert.ok(row && row.gapPct > 2.5 && row.gapOk === false);
    assert.equal(b.actions.find((x) => x.id === id).action, 'swap');
    t._internals.lastInput.trading = Date.now(); t.H.preopenApply({ id, isTrusted: true });
    assert.equal(t._internals.scalper.get(id).tradingsymbol, 'SAIL', 'gap swap applied before the open');
    const rv = await t.H.scalpReview(); assert.ok(Array.isArray(rv.rules.lines)); assert.equal(rv.ai, undefined, 'review is calculated locally');
    const st = t.H.scalpState(); assert.ok(st.tradeAi && st.clock && st.foDefaults); assert.equal(st.nextOpen, openAt);
  } finally { market.setQaOpenAt(0); await t.kill('test').catch(() => {}); t.stop(); }
});

test('renderer: Quick scalp has backups, failover settings, AI level, pre-open board, closing ranking, review; preload passes the new events', () => {
  const fs = require('fs'); const path = require('path');
  const ui = fs.readFileSync(path.join(__dirname, '../../src/renderer/trading/scalp.js'), 'utf8');
  for (const re of [/' Backup trades'/, /auto-rank when empty/, /max attempts/, /'AI in trades'/, /setTradeAi/, /'Pre-open board'/, /'Closing ranking'/, /'Review today'/, /preopenApply/, /QA SIMULATED OPEN/, /switched in/]) assert.match(ui, re);
  const pre = fs.readFileSync(path.join(__dirname, '../../src/preload/trading-preload.js'), 'utf8');
  for (const ev of ['trd:scalp', 'trd:preopen', 'trd:closing']) assert.ok(pre.includes(`'${ev}'`), ev);
});
