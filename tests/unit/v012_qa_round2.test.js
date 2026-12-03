'use strict';
// v0.12.0 desktop QA round 2 – regressions.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../../src/shared/trading/profitPlan');
const market = require('../../src/shared/trading/market');
const { Planner, autoEntry } = require('../../src/shared/trading/planner');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const XL = require('../../src/shared/trading/exitLegs');
const fmt = require('../../src/shared/trading/fmt');
const { Kite } = require('../../src/main/trading/kite');
const { createTrading } = require('../../src/main/trading/host');
const { Store } = require('../../src/main/store');
const { startMockKite, INSTRUMENTS } = require('../../scripts/mock-kite');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const TR = read('src/renderer/trading/trading.js'); const PLAN = read('src/renderer/trading/plan.js'); const UI = read('src/renderer/trading/ui.js'); const CSS = read('src/renderer/trading/trading.css'); const HOST = read('src/main/trading/host.js');

function host(env = {}, seed = null, extra = {}) {
  const saved = {}; for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivr2-')); const store = new Store(dir, null); if (seed) store.writeJson('trading.json', seed);
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: function () {}, session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {};
  try { return createTrading({ store, isPackaged: false, electron, userData: dir, providers: {}, activeProvider: () => null, aiAssisted: () => false, ...extra }); } finally {
    console.warn = warn; for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}
const INST = [{ instrument_token: 408065, exchange: 'NSE', tradingsymbol: 'INFY', tick_size: 0.05, lot_size: 1, last_price: 1500 }, { instrument_token: 779521, exchange: 'NSE', tradingsymbol: 'SBIN', tick_size: 0.05, lot_size: 1, last_price: 812.35 }];

// ---------- #1 the analysis never blocks the UI ----------
test('#1 renderer: a slow view never blocks another tab; Plan tomorrow never waits for the build; progress only in the plan card', () => {
  assert.match(TR, /if \(rendering && renderingTab === S\.tab\) \{ renderAgain = true; return rendering; \}/);
  assert.match(TR, /const root = keepRoot \|\| h\('div', \{ class: 'vhost' \}\)/); assert.match(TR, /if \(seq !== renderSeq\) \{ if \(S\.tab === tab\) render\(\); return; \}/);
  const vt = TR.slice(TR.indexOf('V.tomorrow = async'), TR.indexOf('V.tomorrow = async') + 1500);
  assert.match(vt, /T\.invoke\('tomorrow', \{ peek: true \}\)/); assert.doesNotMatch(vt, /await safe\(T\.invoke\('tomorrow', \{\}\)\)/); assert.match(vt, /T\.invoke\('tomorrowBuild'/);
  assert.equal((PLAN.match(/T\.on\('trd:tomorrowProgress'/g) || []).length, 1); assert.ok(PLAN.indexOf("T.on('trd:tomorrowProgress'") < PLAN.indexOf('J.profitPlanCard = async'), 'one listener, outside the card');
  assert.equal((TR.match(/trd:tomorrowProgress/g) || []).length, 0, 'progress is shown in the Plan tomorrow card only');
  assert.match(TR, /T\.invoke\('qaMark', \{ name: 'time-to-interactive after login', ms \}\)/);
});

test('#1 host: the next-day build runs in the background (≤3 symbols at a time, yields), reports progress, main thread stays free', async () => {
  const sim = require('../../src/shared/trading/sim');
  const t = host({}, { disclaimerAccepted: true }, { SMOKE: true }); // offline demo watchlist: candles from the local feed, no network
  t.after = () => sim.setEnabled(false);
  const t0 = Date.now(); const k = t.H.tomorrowBuild({ includeEod: false }); assert.ok(Date.now() - t0 < 250, 'kick returns at once'); assert.equal(k.started, true);
  assert.equal(t.H.tomorrowBuild({}).started, false, 'one build at a time');
  let pk = t.H.tomorrow({ peek: true }); assert.equal(pk.building, true); assert.ok(pk.progress && pk.progress.phase);
  let worst = 0;
  for (let i = 0; i < 400; i++) { const a = Date.now(); await t.H.positions(); t.state(); worst = Math.max(worst, Date.now() - a); pk = t.H.tomorrow({ peek: true }); if (!pk.building) break; await new Promise((r) => setTimeout(r, 50)); }
  assert.equal(pk.building, false); const c = pk.cache; assert.ok(c.rows.length > 0); assert.ok(c.maxStallMs < 250, `main-thread stall ${c.maxStallMs} ms`); assert.ok(worst < 100, `IPC answers while building: ${worst} ms`);
  assert.match(HOST, /const TOMORROW_CONCURRENCY = 3;/); assert.match(HOST, /await new Promise\(\(r\) => setImmediate\(r\)\)/); assert.match(HOST, /makeSetup\(\{ exchange: inst\.exchange, tradingsymbol: inst\.tradingsymbol, candles, newsTimeoutMs: 4000 \}\)/);
  assert.match(HOST, /setTimeout\(\(\) => kickTomorrow\('login'\), 1500\)/);
  t.after();
});

// ---------- #2 one SL source ----------
test('#2 exit legs: the row, −/+ and SL → cost use the same (newest) order; several SLs are listed', () => {
  const o = (id, trig, ts) => ({ order_id: id, exchange: 'NSE', tradingsymbol: 'SBIN', product: 'MIS', transaction_type: 'SELL', order_type: 'SL-M', status: 'TRIGGER PENDING', trigger_price: trig, quantity: 25, order_timestamp: ts });
  const orders = [o('A', 796.1, '2026-11-20 09:20:00'), o('B', 802.4, '2026-11-20 09:25:00'), { ...o('C', 790, '2026-11-20 09:10:00'), status: 'CANCELLED' }];
  const m = XL.legsMap(orders)['NSE:SBIN:MIS:SELL']; const f = XL.exitOrdersFor(orders, { tradingsymbol: 'SBIN', product: 'MIS', exitSide: 'SELL' });
  assert.equal(m.sl, 802.4); assert.equal(m.slId, 'B'); assert.equal(f.sl[0].order_id, 'B', 'the order −/+ moves is the one the row shows'); assert.equal(m.slCount, 2); assert.deepEqual(m.slAll.map((x) => x.id), ['B', 'A']);
  const ov = new Map([['B', { field: 'trigger_price', value: 816.65, until: Date.now() + 1000 }]]); assert.equal(XL.legsMap(orders, ov)['NSE:SBIN:MIS:SELL'].sl, 816.65, 'a just-modified price wins over a lagging book');
  assert.match(TR, /\$\{n\} \$\{what\}s!/); assert.match(TR, /toast\(r\.text \|\|/);
});

test('#2 host (PAPER): with two SL orders, SL → cost moves the one the row shows and the row shows the new price', async () => {
  const t = host(); t._internals.useInstruments(INST); const { paper } = t._internals; t._internals.guard.limits.marketHoursOnly = false; t._internals.lastInput.trading = Date.now();
  paper.setTick('NSE:SBIN', { last_price: 800 });
  paper.place({ exchange: 'NSE', tradingsymbol: 'SBIN', transaction_type: 'BUY', quantity: 25, order_type: 'MARKET', product: 'MIS' });
  const a = paper.place({ exchange: 'NSE', tradingsymbol: 'SBIN', transaction_type: 'SELL', quantity: 25, order_type: 'SL-M', trigger_price: 790, product: 'MIS' });
  const b = paper.place({ exchange: 'NSE', tradingsymbol: 'SBIN', transaction_type: 'SELL', quantity: 25, order_type: 'SL-M', trigger_price: 796.1, product: 'MIS' });
  paper.setTick('NSE:SBIN', { last_price: 830 });
  let l = (await t.H.exitLegs())['NSE:SBIN:MIS:SELL']; assert.equal(l.slCount, 2); const shown = l.sl;
  const r = await t.H.adjustExit({ tradingsymbol: 'SBIN', product: 'MIS', toCost: true, isTrusted: true });
  assert.equal(r.from, shown, 'toast "from" = the row value'); assert.equal(r.to, 800); assert.match(r.text, /^SBIN: stop-loss ₹[\d,.]+ → ₹800\.00 \(1 more stop-loss order\(s\) not moved\)$/);
  l = (await t.H.exitLegs())['NSE:SBIN:MIS:SELL']; assert.equal(l.sl, 800, 'row shows the live SL after modify');
  assert.equal([a, b].map((x) => paper.orders().find((o) => o.order_id === x.order_id).trigger_price).filter((x) => x === 800).length, 1);
});

// ---------- #3 sent state persists, no double placement ----------
test('#3 placed / queued plan rows are remembered and a re-place is blocked until "Place again"', async () => {
  const t = host(); t._internals.useInstruments(INST); const { planner } = t._internals; t._internals.lastInput.trading = Date.now();
  const lv = { atr: 20, support: 1470, resistance: 1560, close: 1500, gapPct: 0, volRatio: 1 };
  const c = P.candidate({ symbol: 'INFY', exchange: 'NSE', instrument_token: 408065, lv, bias: 'Bullish', confidence: 60, tick_size: 0.05 }, P.normalise({ profit: 150, capital: 300000, maxRiskTrade: 900, maxRiskDay: 2000, limits: t._internals.guard.limits }).o);
  t._internals.setProfitPlan({ at: Date.now(), forDate: '2026-11-23', candidates: [{ ...c, inDayPlan: true }], inputs: {} });
  const r1 = await t.H.profitPlace({ symbols: ['INFY'], queue: true, isTrusted: true }); assert.equal(r1[0].ok, true); assert.equal(r1[0].sent.queued, true);
  const r2 = await t.H.profitPlace({ symbols: ['INFY'], isTrusted: true }); assert.equal(r2[0].ok, false); assert.equal(r2[0].dup, true); assert.match(r2[0].error, /Already queued/);
  assert.equal(planner.list().length, 1, 'not sent twice');
  const sent = t.H.profitSent(); assert.equal(Object.keys(sent).length, 1); assert.equal(Object.values(sent)[0].planState, 'armed');
  assert.equal(t._internals.S.ppPlaced[r1[0].key].planId, r1[0].id, 'persisted in trading.json');
  planner.cancel(r1[0].id); assert.deepEqual(t.H.profitSent(), {}, 'a cancelled plan may be placed again');
  const r3 = await t.H.profitPlace({ symbols: ['INFY'], queue: true, isTrusted: true }); assert.equal(r3[0].ok, true);
  assert.match(PLAN, /'Place again'/); assert.match(PLAN, /sentMap\[x\.key\] = x\.sent/); assert.match(PLAN, /T\.invoke\('profitSent'\)/);
});

// ---------- #4 form kept ----------
test('#4 plan form edits survive tab switches (module-level form state wins over saved prefs)', () => {
  assert.match(PLAN, /let form = null;/); assert.match(PLAN, /const pr = \{ \.\.\.\(pr0 \|\| \{\}\), \.\.\.\(form \|\| \{\}\) \};/);
  assert.match(PLAN, /for \(const el of \[profit, capital, rTrade, rDay, rr, prod, syms, scan, uni\]\) \{ el\.addEventListener\('input', keep\)/);
});

// ---------- #5 one price format ----------
test('#5 one price formatter: ₹1,599.10 everywhere (main, shared, renderer and chat cards agree)', () => {
  assert.equal(fmt.rupee(1599.1), '₹1,599.10'); assert.equal(fmt.rupee(123456.789), '₹1,23,456.79'); assert.equal(fmt.rupee(-12.5), '−₹12.50'); assert.equal(fmt.rupee(null), '–'); assert.equal(fmt.rupee('x'), '–');
  const ui = new Function(`const ok = (x) => x != null && x !== '' && Number.isFinite(Number(x)); ${UI.match(/ {2}const inr = [^\n]+/)[0]}\n${UI.match(/ {2}const rupee = [^\n]+/)[0]}\nreturn rupee;`)();
  const cc = new Function(`const ok = (x) => x != null && x !== '' && Number.isFinite(Number(x)); ${read('src/renderer/trading/chatcards.js').match(/ {2}const inr = \(x, d = 2\) => \{[^\n]+/)[0]}\nreturn inr;`)();
  for (const v of [1599.1, 0, -12.5, 1e7 + 0.005, 812.35, null, '', 'abc']) { assert.equal(ui(v), fmt.rupee(v), String(v)); assert.equal(cc(v), fmt.rupee(v), String(v)); }
  // no raw "₹${x}" price interpolation left in the Trade UI, the planner or the profit plan
  for (const f of ['src/renderer/trading/trading.js', 'src/renderer/trading/plan.js', 'src/renderer/trading/fast.js', 'src/shared/trading/planner.js', 'src/shared/trading/profitPlan.js']) assert.doesNotMatch(read(f), /₹\$\{(?!J\.rupee|rupee)/, f);
  assert.match(TR, /const slT = J\.priceInput\(preset\.stop \?\? '', pxTick\)/); assert.match(TR, /const tgP = J\.priceInput\(preset\.target \?\? '', pxTick\)/);
  assert.match(P.explainSize(P.size({ side: 'BUY', entry: 1500, stop: 1485, target: 1530, product: 'MIS', profit: 400, capital: 1e6, maxRisk: 1e6 }), { profit: 400, maxRisk: 1e6, capital: 1e6 }), /target ≈ ₹[\d,]+\.\d\d after charges/);
});

// ---------- #6 Orders price columns ----------
test('#6 Orders: Price column = limit / trigger; Avg. price "–" until something is filled', () => {
  assert.match(TR, /const heads = \['Time', 'Type', 'Instrument', 'Product', 'Qty', 'Order', 'Price', 'Avg\. price', 'Status', 'Tag', ''\];/);
  const J = { rupee: fmt.rupee }; const orderPx = new Function('J', `${TR.match(/ {4}const orderPx = [^\n]+/)[0]}; return orderPx;`)(J);
  assert.equal(orderPx({ order_type: 'LIMIT', price: 1599.1 }), '₹1,599.10'); assert.equal(orderPx({ order_type: 'SL-M', trigger_price: 800 }), 'trg ₹800.00');
  assert.equal(orderPx({ order_type: 'SL', price: 799, trigger_price: 800 }), '₹799.00 · trg ₹800.00'); assert.equal(orderPx({ order_type: 'MARKET' }), 'MKT');
  assert.match(TR, /Number\(o\.filled_quantity\) > 0 && Number\(o\.average_price\) > 0 \? J\.rupee\(o\.average_price\) : '–'/);
});

// ---------- #7 R:R after charges ----------
test('#7 R:R shows the actual after-charges value to one decimal', () => {
  const s = P.size({ side: 'BUY', entry: 1500, stop: 1470, target: 1560, product: 'MIS', profit: 1000, capital: 200000, maxRisk: 1000 });
  assert.equal(s.rr, 2); assert.equal(s.rrNet, Math.round((s.profitAtTarget / s.lossAtStop) * 10) / 10); assert.ok(s.rrNet < 2);
  assert.match(PLAN, /`1:\$\{Number\(c\.rrNet\)\.toFixed\(1\)\} net`/);
});

// ---------- #8 queue for 09:15 + market-closed QA + entries that wait ----------
test('#8 JIV_QA_MARKET_CLOSED=1 (or JIV_QA_MARKET_OPEN=0): market closed, AMO window open, next session = next trading day', () => {
  const env = { JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443', JIV_KITE_MOCK_CA: __filename, JIV_QA_MARKET_CLOSED: '1', JIV_QA_SEED: '1' };
  try {
    const t = host(env); assert.deepEqual(t.state().qa, { marketOpen: false, marketClosed: true, seed: true });
    const st = market.status(Date.UTC(2026, 10, 18, 5, 30)); assert.equal(st.session, 'closed'); assert.match(st.label, /QA override/);
    assert.equal(market.amoWindow(Date.UTC(2026, 10, 18, 5, 30)).canPlace, true); assert.ok(market.msToOpen(Date.UTC(2026, 10, 18, 2, 0)) > 6 * 3600e3, 'not today 09:15');
    const t2 = host({ ...env, JIV_QA_MARKET_CLOSED: '', JIV_QA_MARKET_OPEN: '0' }); assert.equal(t2.state().qa.marketClosed, true);
    const t3 = host({ ...env, JIV_QA_MARKET_CLOSED: '1', JIV_QA_MARKET_OPEN: '1' }); assert.equal(t3.state().qa.marketOpen, false, 'CLOSED wins');
    const t4 = host({ JIV_QA_MARKET_CLOSED: '1' }); assert.equal(t4.state().qa, null, 'no mock → no QA switches'); assert.equal(market.qaState().closed, false);
  } finally { market.setQaMarketClosed(false); market.setQaMarketOpen(false); }
});

test('#8 plan rows always offer "⏰ Queue for 09:15" (also for the whole day plan), even with the market-open override', () => {
  assert.match(PLAN, /'⏰ Queue for 09:15'/); assert.match(PLAN, /'⏰ Queue day plan for 09:15'/);
  const acts = PLAN.slice(PLAN.indexOf('function rowActs'), PLAN.indexOf('function draw()'));
  assert.doesNotMatch(acts, /closed \? '⏰ Queue' : 'Place'/); assert.match(acts, /closed \? null : h\('button'/);
});

test('#8 entries wait: BUY entry above the LTP → stop-limit; BUY below the LTP → LIMIT that stays OPEN (paper and mock)', async () => {
  const p = { side: 'BUY', tick: 0.05, entry: { type: 'LIMIT', price: 826.3, auto: true } };
  assert.deepEqual(autoEntry(p, 814.9), { type: 'SL', price: 828, trigger: 826.3, auto: true });
  assert.deepEqual(autoEntry(p, 830), { type: 'LIMIT', price: 826.3, auto: true });
  assert.equal(autoEntry({ ...p, side: 'SELL', entry: { type: 'LIMIT', price: 800, auto: true } }, 810).type, 'SL');
  const pb = new PaperBroker(); pb.setTick('NSE:SBIN', { last_price: 814.9 });
  const lim = pb.place({ exchange: 'NSE', tradingsymbol: 'SBIN', transaction_type: 'BUY', quantity: 5, order_type: 'LIMIT', price: 810, product: 'MIS' }); assert.equal(lim.order.status, 'OPEN');
  const slb = pb.place({ exchange: 'NSE', tradingsymbol: 'SBIN', transaction_type: 'BUY', quantity: 5, order_type: 'SL', trigger_price: 826.3, price: 828, product: 'MIS' }); assert.equal(slb.order.status, 'TRIGGER PENDING');
  pb.onTick('NSE:SBIN', { last_price: 815 }); assert.equal(pb.orders().filter((o) => o.status === 'COMPLETE').length, 0);
  // the planner sends the waiting form when the queued plan fires
  let now = Date.UTC(2026, 10, 18, 3, 50); market.setQaMarketOpen(true);
  try {
    const pl = new Planner({ now: () => now }); const x = pl.create(P.toPlannerInput({ symbol: 'SBIN', exchange: 'NSE', instrument_token: 779521, side: 'BUY', qty: 5, product: 'MIS', tick: 0.05, entry: 826.3, stop: 810, target: 858.9 })); pl.arm(x.id);
    const a = pl.onTick({ instrument_token: 779521, last_price: 814.9 }); assert.equal(a[0].order.order_type, 'SL'); assert.equal(a[0].order.trigger_price, 826.3);
  } finally { market.setQaMarketOpen(false); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivr2m-'));
  const mk = await startMockKite({ port: 0, wsPort: 0, rtt: [0, 0], dir, seed: false, ticks: false, fillMs: [1, 2] });
  try {
    const k = new Kite({ apiKey: mk.MOCK.apiKey, accessToken: mk.MOCK.accessToken, root: mk.root, ca: mk.ca }); const i = INSTRUMENTS.find((z) => z.tradingsymbol === 'SBIN');
    const lp = Math.round((i.last_price * 0.98) / i.tick_size) * i.tick_size; const { order_id: id } = await k.placeOrder('regular', { exchange: 'NSE', tradingsymbol: 'SBIN', transaction_type: 'BUY', quantity: 1, product: 'MIS', order_type: 'LIMIT', price: Math.round(lp * 100) / 100 });
    await new Promise((r) => setTimeout(r, 40)); assert.equal((await k.orders()).find((o) => o.order_id === id).status, 'OPEN', 'limit buy below the LTP stays OPEN in the mock'); k.destroy();
  } finally { await mk.close(); }
});

test('#8 host (QA closed): queued MIS plan waits for 09:15 with its legs listed; CNC goes out as an AMO entry with child legs', async () => {
  const env = { JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443', JIV_KITE_MOCK_CA: __filename, JIV_QA_MARKET_CLOSED: '1' };
  try {
    const t = host(env); t._internals.useInstruments(INST); t._internals.lastInput.trading = Date.now();
    const lv = { atr: 20, support: 1470, resistance: 1560, close: 1500, gapPct: 0, volRatio: 1 }; const o = P.normalise({ profit: 150, capital: 300000, maxRiskTrade: 900, maxRiskDay: 2000, limits: t._internals.guard.limits }).o;
    const mis = P.candidate({ symbol: 'INFY', exchange: 'NSE', instrument_token: 408065, lv, bias: 'Bullish', confidence: 60, tick_size: 0.05 }, o);
    const cnc = P.candidate({ symbol: 'SBIN', exchange: 'NSE', instrument_token: 779521, lv: { ...lv, atr: 10, support: 800, resistance: 860, close: 812.35 }, bias: 'Bullish', confidence: 60, tick_size: 0.05 }, { ...o, product: 'CNC' });
    t._internals.setProfitPlan({ at: Date.now(), forDate: '2026-11-23', candidates: [{ ...mis, inDayPlan: true }, { ...cnc, inDayPlan: true }], inputs: {} });
    const r = await t.H.profitPlace({ all: true, queue: true, isTrusted: true }); assert.ok(r.every((x) => x.ok), JSON.stringify(r));
    const legs = t.H.pendingLegs(); assert.equal(legs.length, 2);
    const m = legs.find((b) => b.tradingsymbol === 'INFY'); assert.equal(m.state, 'armed'); assert.ok(m.notBefore > Date.now()); assert.equal(m.legs.length, 2);
    const c = legs.find((b) => b.tradingsymbol === 'SBIN'); assert.ok(c.entryOrderId, 'AMO entry placed'); assert.equal(c.status, 'waits for entry fill');
    const ord = (await t.H.orders()).find((x) => String(x.order_id) === c.entryOrderId); assert.equal(ord.status, 'AMO REQ RECEIVED');
  } finally { market.setQaMarketClosed(false); }
});

// ---------- #9 polish ----------
test('#9 tab labels reserve their bold width; badge slot fixed; dark primary/buy/sell buttons ≥ 4.5:1', () => {
  assert.match(TR, /h\('span', \{ class: 'tl', 'data-t': lab \}, lab\)/); assert.match(CSS, /#tabs button \.tl::after \{ content:attr\(data-t\); font-weight:600; height:0;/);
  assert.match(CSS, /\.badgeN \{ width:22px; min-width:22px; padding:0; \}/);
  const L = (hx) => { const c = [1, 3, 5].map((i) => parseInt(hx.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const x = L(a); const y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  for (const cls of ['pri', 'buy', 'sell']) { const m = CSS.match(new RegExp(`body\\.dark button\\.${cls} \\{ background:(#[0-9a-f]{6})`)); assert.ok(m, cls); assert.ok(ratio('#ffffff', m[1]) >= 4.5, `${cls} ${ratio('#ffffff', m[1]).toFixed(2)}`); }
});
