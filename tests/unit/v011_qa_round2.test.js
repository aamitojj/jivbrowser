'use strict';
// v0.11.0 desktop-QA round 2: session banner, AMO/open modify (paper + live + mock), margin estimate, render
// de-duplication, open-queue card, watchlist focus after add, click-safe repaints, index cues, QA market-open + seed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const market = require('../../src/shared/trading/market');
const { RiskGuard } = require('../../src/shared/trading/riskGuard');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const { Executor } = require('../../src/main/trading/executor');
const { NseClient } = require('../../src/main/trading/nse');
const { createTrading } = require('../../src/main/trading/host');
const { Store } = require('../../src/main/store');
const { Kite } = require('../../src/main/trading/kite');
const { startMockKite } = require('../../scripts/mock-kite');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const AMO_TIME = Date.UTC(2026, 10, 18, 14, 30); // Wed 2026-11-18 20:00 IST – AMO window open, market closed
const OPEN_TIME = Date.UTC(2026, 10, 18, 5, 30); // 11:00 IST
const ORD = { exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'BUY', quantity: 2, order_type: 'LIMIT', product: 'CNC', price: 1400 };

// ---------- #2 modify AMO / OPEN / TRIGGER PENDING ----------
test('paper: an AMO (AMO REQ RECEIVED) can be modified in place – price, qty, trigger – and the change is used at the open', async () => {
  let t = AMO_TIME; const updates = [];
  const ex = new Executor({ guard: new RiskGuard({ marketHoursOnly: false, dupWindowMs: 0 }, { now: () => t }), paper: new PaperBroker({ now: () => t }), kite: () => null, mode: () => 'paper', now: () => t, onUpdate: (u) => updates.push(u) });
  const r = await ex.place(ORD, { variety: 'amo', source: 'manual' }); assert.ok(r.ok, r.reason); assert.match(r.order_id, /^PAPERAMO/);
  const m = await ex.modify(r.order_id, { price: 1410.5, quantity: 3 }, { variety: 'amo', source: 'manual' });
  assert.deepEqual(m, { ok: true });
  const a = ex.paperAmo.find((x) => x.order_id === r.order_id); assert.equal(a.status, 'AMO REQ RECEIVED'); assert.equal(a.order.price, 1410.5); assert.equal(a.order.quantity, 3);
  assert.ok(updates.some((u) => u.order_id === r.order_id && u.modified && u.price === 1410.5), 'UI is told about the change');
  // at the open the modified AMO is what reaches the paper book
  t = OPEN_TIME + 86400e3; ex.onPaperTick('NSE:INFY', { last_price: 1450 });
  assert.equal(a.status, 'SENT'); const po = ex.paper.orders().find((o) => o.order_id === a.paperId); assert.equal(po.price, 1410.5); assert.equal(po.quantity, 3);
  // once released, modifying the AMO id changes the paper order it became
  const m2 = await ex.modify(r.order_id, { price: 1420 }, { source: 'manual' }); assert.equal(m2.ok, true); assert.equal(ex.paper.orders().find((o) => o.order_id === a.paperId).price, 1420);
  // cancelled AMOs stay unmodifiable
  t = AMO_TIME + 5000; const r3 = await ex.place({ ...ORD, tradingsymbol: 'TCS' }, { variety: 'amo' }); assert.ok(r3.ok, r3.reason); await ex.cancel(r3.order_id);
  assert.equal((await ex.modify(r3.order_id, { price: 1 }, { source: 'manual' })).ok, false);
});

test('paper: OPEN limit and TRIGGER PENDING stop orders are modifiable', async () => {
  const p = new PaperBroker(); p.setTick('NSE:INFY', { last_price: 1500 });
  const ex = new Executor({ guard: new RiskGuard({ marketHoursOnly: false, dupWindowMs: 0 }), paper: p, kite: () => null, mode: () => 'paper', now: () => OPEN_TIME });
  const lim = await ex.place(ORD, { ltp: 1500 }); assert.equal(p.orders().find((o) => o.order_id === lim.order_id).status, 'OPEN');
  assert.equal((await ex.modify(lim.order_id, { price: 1401 }, { source: 'manual' })).ok, true);
  const sl = await ex.place({ ...ORD, transaction_type: 'SELL', order_type: 'SL-M', price: undefined, trigger_price: 1450 }, { ltp: 1500, exit: true });
  assert.equal(p.orders().find((o) => o.order_id === sl.order_id).status, 'TRIGGER PENDING');
  assert.equal((await ex.modify(sl.order_id, { trigger_price: 1460 }, { source: 'manual' })).ok, true);
  assert.equal(p.orders().find((o) => o.order_id === sl.order_id).trigger_price, 1460);
});

test('live: modify goes to Kite with the order\'s own variety (amo stays amo)', async () => {
  const calls = []; const kite = { modifyOrder: async (v, id, b) => { calls.push([v, id, b]); return {}; } };
  const ex = new Executor({ guard: new RiskGuard({ marketHoursOnly: false }), paper: new PaperBroker(), kite: () => kite, mode: () => 'live' });
  assert.equal((await ex.modify('2511190001', { price: 1405 }, { variety: 'amo', source: 'manual' })).ok, true);
  ex.tracked.set('77', { order: {}, variety: 'amo', status: 'AMO REQ RECEIVED' });
  assert.equal((await ex.modify('77', { trigger_price: 99 }, { source: 'manual' })).ok, true);
  assert.deepEqual(calls.map((c) => c[0]), ['amo', 'amo']);
  // the UI sends the variety it got from the order book
  assert.match(read('src/renderer/trading/fast.js'), /T\.invoke\('modifyOrder', \{ id: o\.order_id, variety: o\.variety, patch/);
});

test('mock Kite: modifying an AMO keeps it AMO REQ RECEIVED (no fill before the open)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivmk-'));
  const mk = await startMockKite({ port: 0, wsPort: 0, rtt: [0, 0], dir, seed: false, ticks: false, fillMs: [1, 2] });
  try {
    const k = new Kite({ apiKey: mk.MOCK.apiKey, accessToken: mk.MOCK.accessToken, root: mk.root, ca: mk.ca });
    const { order_id: id } = await k.placeOrder('amo', { ...ORD, price: 1300 });
    await k.modifyOrder('amo', id, { price: 1301, order_type: 'LIMIT' });
    await new Promise((r) => setTimeout(r, 30));
    const o = (await k.orders()).find((x) => x.order_id === id); assert.equal(o.status, 'AMO REQ RECEIVED'); assert.equal(o.price, 1301);
    k.destroy();
  } finally { await mk.close(); }
});

// ---------- QA switches + seed (#9) ----------
function fakeCa() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivqa2-')); const ca = path.join(dir, 'ca.pem'); fs.writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nX\n-----END CERTIFICATE-----\n'); return ca; }
function host(isPackaged, env) {
  const saved = {}; for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivqa2-h-'));
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: function () {}, session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {};
  try { return createTrading({ store: new Store(dir, null), isPackaged, electron, userData: dir, providers: {}, activeProvider: () => null }); } finally {
    console.warn = warn; for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}
const INST = [
  { instrument_token: 408065, exchange: 'NSE', tradingsymbol: 'INFY', tick_size: 0.1, lot_size: 1, last_price: 1525.3 },
  { instrument_token: 779521, exchange: 'NSE', tradingsymbol: 'SBIN', tick_size: 0.05, lot_size: 1, last_price: 812.35 },
  { instrument_token: 2953217, exchange: 'NSE', tradingsymbol: 'TCS', tick_size: 0.1, lot_size: 1, last_price: 3120.4 },
];

test('QA switches work only in an unpackaged build with the local mock; never in a packaged build', () => {
  const env = { JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443', JIV_KITE_MOCK_CA: fakeCa(), JIV_QA_MARKET_OPEN: '1', JIV_QA_SEED: '1' };
  try {
    for (const p of [true, undefined]) { const t = host(p, env); assert.equal(t.state().qa, null, `isPackaged=${p}`); assert.notEqual(market.status(AMO_TIME).session, 'open'); t._internals.useInstruments(INST); assert.equal(t._internals.paper.positions().length, 0, 'no seed'); }
    const { JIV_KITE_MOCK_ROOT: _r, ...noMock } = env; const t2 = host(false, noMock); assert.equal(t2.state().qa, null, 'no mock ⇒ no QA switches'); // eslint-disable-line no-unused-vars
    const t = host(false, env); assert.deepEqual(t.state().qa, { marketOpen: true, marketClosed: false, seed: true });
    const st = market.status(AMO_TIME); assert.equal(st.session, 'open'); assert.equal(st.canTrade, true); assert.match(st.label, /QA override/);
    assert.equal(market.varietyNow(AMO_TIME).variety, 'regular');
  } finally { market.setQaMarketOpen(false); }
  assert.notEqual(market.status(AMO_TIME).session, 'open');
});

test('QA seed: PAPER gets INFY/SBIN/TCS positions (SBIN with a SL-M), the watchlist, live tokens; tops up after exits', async () => {
  const env = { JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443', JIV_KITE_MOCK_CA: fakeCa(), JIV_QA_SEED: '1' };
  try {
    const t = host(false, env); t._internals.useInstruments(INST);
    const pos = await t.H.positions({}); const open = pos.net.filter((p) => p.quantity);
    assert.deepEqual(open.map((p) => [p.tradingsymbol, p.quantity, p.product]).sort(), [['INFY', 10, 'CNC'], ['SBIN', 25, 'MIS'], ['TCS', -5, 'MIS']]);
    assert.ok(open.every((p) => p.instrument_token > 0), 'positions carry instrument tokens (live P&L in the UI)');
    const sl = t._internals.paper.openOrders(); assert.equal(sl.length, 1); assert.equal(sl[0].tradingsymbol, 'SBIN'); assert.equal(sl[0].order_type, 'SL-M'); assert.equal(sl[0].status, 'TRIGGER PENDING');
    assert.ok(sl[0].trigger_price < 812.35 && Math.abs(Math.round(sl[0].trigger_price / 0.05) * 0.05 - sl[0].trigger_price) < 1e-9);
    assert.deepEqual(t.state().watchlists[0].items.map((i) => i.tradingsymbol), ['INFY', 'SBIN', 'TCS']);
    t._internals.S.mode = 'live';
    await assert.rejects(t.H.positions({}), /Connect Kite to refresh live positions/);
    await assert.rejects(t.H.orders({}), /Connect Kite to refresh live orders/);
    t._internals.S.mode = 'paper';
    // second launch on the same profile: exited TCS comes back, nothing is doubled
    const p2 = t._internals.paper; p2.place({ exchange: 'NSE', tradingsymbol: 'TCS', transaction_type: 'BUY', quantity: 5, product: 'MIS', order_type: 'MARKET' });
    assert.ok(!p2.positions().find((p) => p.tradingsymbol === 'TCS').quantity);
    const again = host(false, env); again._internals.paper.load(p2.toJSON()); again._internals.useInstruments(INST);
    const o2 = again._internals.paper.positions().filter((p) => p.quantity); assert.deepEqual(o2.map((p) => [p.tradingsymbol, p.quantity]).sort(), [['INFY', 10], ['SBIN', 25], ['TCS', -5]]);
    assert.equal(again._internals.paper.openOrders().length, 1, 'SBIN stop not duplicated');
  } finally { market.setQaMarketOpen(false); }
});

// ---------- #8 index cues ----------
test('NSE client follows the 2026 nseindia.com → nseindia.in API redirect (NSE hosts only)', async () => {
  const seen = []; const transport = async (u) => { seen.push(u); if (u === 'https://www.nseindia.com/') return { status: 200, headers: {}, text: '' }; if (/nseindia\.com\/api/.test(u)) return { status: 301, headers: { location: 'https://www.nseindia.in/api/marketStatus' }, text: '' }; if (/nseindia\.in\/api/.test(u)) return { status: 200, headers: {}, text: '{"marketState":[{"index":"NIFTY 50","last":25514.3}]}' }; return { status: 404, headers: {}, text: '' }; };
  const c = new NseClient({ transport, minGapMs: 0, sleep: async () => {} });
  const j = await c.get('https://www.nseindia.com/api/marketStatus', { json: true }); assert.equal(j.marketState[0].last, 25514.3);
  const evil = new NseClient({ transport: async (u) => (u === 'https://www.nseindia.com/' ? { status: 200, headers: {}, text: '' } : { status: 302, headers: { location: 'https://evil.example/api' }, text: '' }), minGapMs: 0, sleep: async () => {} });
  await assert.rejects(() => evil.get('https://www.nseindia.com/api/marketStatus', { json: true }), /HTTP 302/);
});
test('index cues strip hides itself when the source is unavailable (no "Index cues unavailable" line)', () => {
  const t = read('src/renderer/trading/trading.js');
  assert.ok(!/'Index cues unavailable'/.test(t)); assert.match(t, /el\.hidden = !kids\.length;/);
});

// ---------- renderer (#1 #3 #4 #5 #6 #7) ----------
const TR = read('src/renderer/trading/trading.js'); const FAST = read('src/renderer/trading/fast.js');
test('#1 Dashboard banner follows the real session on every header refresh (removed when connected)', () => {
  assert.match(TR, /function syncBanner\(session\)[\s\S]{0,200}if \(state === 'connected'\) \{ if \(cur\) cur\.remove\(\); return; \}/);
  assert.match(TR, /function renderHeader\(\) \{[\s\S]{0,600}syncBanner\(ST\.session\);/);
  assert.match(read('src/renderer/trading/connect.js'), /id: 'kiteBanner', 'data-state': session\.state/);
});
test('#3 margin: instant local estimate on every change, stale replies dropped; estimate maths', () => {
  assert.match(TR, /const o0 = order\(\); const seq = \+\+mSeq;/); assert.match(TR, /if \(seq !== mSeq \|\| !ow\.isConnected\) return;/);
  assert.match(TR, /el\.addEventListener\('input', sync\); el\.addEventListener\('change', sync\);/);
  const src = read('src/renderer/trading/ui.js'); const fn = src.slice(src.indexOf('function marginEstimate'), src.indexOf('  window.J = {'));
  const marginEstimate = new Function(fn + '; return marginEstimate;')();
  assert.deepEqual(marginEstimate({ quantity: 10, price: 100, product: 'CNC' }), { value: 1000, required: 1000, leverage: 1 });
  assert.deepEqual(marginEstimate({ quantity: 10, product: 'MIS', order_type: 'MARKET' }, 250), { value: 2500, required: 500, leverage: 5 });
  assert.equal(marginEstimate({ quantity: 0, price: 10 }), null);
});
test('#4 renders are serialised (no duplicate Orders panel after Cancel all)', () => {
  // v0.12 QA round 2: still serialised per tab; a different tab no longer waits for a slow view
  assert.match(TR, /function render\(\) \{\n {4}if \(rendering && renderingTab === S\.tab\) \{ renderAgain = true; return rendering; \}/);
  assert.match(TR, /do \{ renderAgain = false; await render1\(\); \} while \(renderAgain && S\.tab === myTab\);/);
});
test('#5 open queue card redraws from every trd:queue push (one listener) and shows the empty note, not an empty header', () => {
  assert.equal((FAST.match(/T\.on\('trd:queue'/g) || []).length, 1);
  assert.ok(FAST.indexOf("T.on('trd:queue'") < FAST.indexOf('J.queueCard = async'), 'listener registered once, outside the card factory');
  assert.match(FAST, /holder\.replaceChildren\(n \? h\('table'[\s\S]{0,300}: h\('div', \{ class: 'empty' \}/); // v0.12: n = queued orders + queued plans
  assert.match(FAST, /set\(await T\.invoke\('queueRemove', \{ id: x\.id \}\)\)/);
});
test('#6 after adding a symbol the search gives focus back to the list (B/S/X work); typing in inputs is never hijacked', () => {
  assert.match(TR, /if \(document\.activeElement === sInp\) \{ sInp\.blur\(\); list\.focus\(\{ preventScroll: true \}\); \}/);
  assert.match(TR, /if \(e\.ctrlKey \|\| e\.metaKey \|\| e\.altKey \|\| hasModal\(\) \|\| !J\.hotkeyOK\(e\)\) return;/); // v0.13 QA round 2: one hotkey gate (guard.js)
});
test('#7 click-safe repaints: positions rows reused, background re-renders wait for an idle pointer, tabs/header only rewrite on change', () => {
  assert.match(TR, /if \(c && c\.sig === sigOf\(p0\)\) \{/); assert.match(TR, /if \(!same\) put\(body, \.\.\.trs\);/);
  assert.match(TR, /function whenIdle\(fn, gap = 350\)/); assert.match(TR, /setTimeout\(\(\) => whenIdle\(\(\) => \{ if \(S\.tab === 'orders'\) render\(\); \}\)/);
  assert.match(TR, /if \(!force && key === tabsKey\) return;/); assert.match(TR, /const setT = \(el, v\) => \{ if \(el && el\.textContent !== v\) el\.textContent = v; \};/);
  assert.match(TR, /T\.on\('trd:ticks', \(arr\) => \{[^\n]*onFrame\('ticks'/, 'ticks stay rAF-batched');
});
