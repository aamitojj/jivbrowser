'use strict';
// v0.11.0 release round: packaged builds refuse debug ports + QA hooks; QA polish (positions header, mode badge slot,
// live dashboard positions, released paper AMO shown once).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { lockdownPackaged, DEBUG_SWITCHES } = require('../../src/main/hardening');
const { createTrading } = require('../../src/main/trading/host');
const { Store } = require('../../src/main/store');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');

function fakeCl(present) { const sw = new Set(present); return { removed: [], hasSwitch: (s) => sw.has(s), removeSwitch(s) { sw.delete(s); this.removed.push(s); } }; }

test('packaged lockdown: --remote-debugging-port=9339 (and every inspect/debug switch) makes a release build exit before start', () => {
  for (const s of DEBUG_SWITCHES) {
    let code = null; const cl = fakeCl([s]);
    const r = lockdownPackaged({ isPackaged: true, env: {}, argv: ['Jiv.exe'], commandLine: cl, exit: (c) => { code = c; }, log: () => {} });
    assert.equal(code, 1, s); assert.deepEqual(r.debug, [s]); assert.deepEqual(cl.removed, [s], 'switch removed so no port can open');
  }
  // argv form too (as the QA launcher passed it)
  let code = null;
  lockdownPackaged({ isPackaged: true, env: {}, argv: ['Jiv.exe', '--remote-debugging-port=9339', '--remote-debugging-address=127.0.0.1'], commandLine: fakeCl([]), exit: (c) => { code = c; }, log: () => {} });
  assert.equal(code, 1);
  // a normal packaged start is not affected
  code = null; const r = lockdownPackaged({ isPackaged: true, env: {}, argv: ['Jiv.exe', 'https://example.com'], commandLine: fakeCl([]), exit: (c) => { code = c; }, log: () => {} });
  assert.equal(code, null); assert.deepEqual(r.debug, []);
});

test('packaged lockdown: JIV_KITE_MOCK_* and JIV_QA_* are removed from the environment; unknown packaging fails closed; dev untouched', () => {
  const mk = () => ({ JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443', JIV_KITE_MOCK_CA: '/x/ca.pem', JIV_QA_MARKET_OPEN: '1', JIV_QA_SEED: '1', PATH: '/bin', AIB_SMOKE: '1' });
  for (const p of [true, undefined]) {
    const env = mk(); const r = lockdownPackaged({ isPackaged: p, env, argv: [], exit: () => { throw new Error('no exit'); } });
    assert.equal(r.packaged, true); assert.deepEqual(Object.keys(env).sort(), ['AIB_SMOKE', 'PATH']);
  }
  const env = mk(); let code = null; const r = lockdownPackaged({ isPackaged: false, env, argv: ['electron', '--remote-debugging-port=9339'], commandLine: fakeCl(['remote-debugging-port']), exit: (c) => { code = c; } });
  assert.equal(r.packaged, false); assert.equal(code, null); assert.equal(Object.keys(env).length, 6, 'unpackaged QA runs keep their hooks');
});

test('main.js runs the lockdown first – before any window, session, trading host or ready handler', () => {
  const src = read('src/main/main.js'); const lines = src.split('\n');
  assert.match(lines[2], /^require\('\.\/hardening'\)\.lockdownPackaged\(\{ isPackaged: app\.isPackaged, commandLine: app\.commandLine/);
  const at = src.indexOf("require('./hardening')");
  for (const later of ['whenReady', 'new BrowserWindow', 'createTrading(', 'requestSingleInstanceLock']) assert.ok(src.indexOf(later) > at, later);
  assert.match(src, /createTrading\(\{[^}]*isPackaged: app\.isPackaged/);
});

test('packaged builds: mock Kite + QA switches refused by the trading host even if the env survived; QA scripts are not packaged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivrel-')); const ca = path.join(dir, 'ca.pem'); fs.writeFileSync(ca, 'x');
  const env = { JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443', JIV_KITE_MOCK_CA: ca, JIV_QA_MARKET_OPEN: '1', JIV_QA_SEED: '1' };
  const saved = { ...process.env }; Object.assign(process.env, env); const warn = console.warn; console.warn = () => {};
  try {
    const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: function () {}, session: {}, screen: {}, globalShortcut: {}, shell: {} };
    const t = createTrading({ store: new Store(dir, null), isPackaged: true, electron, userData: dir, providers: {}, activeProvider: () => null });
    assert.equal(t.state().qa, null); assert.equal(t.state().fast.mock, false);
  } finally { console.warn = warn; for (const k of Object.keys(env)) if (saved[k] === undefined) delete process.env[k]; }
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.build.files.includes('!scripts/**'), 'mock-kite.js / QA launcher stay out of app.asar');
  for (const f of ['src/main/trading/host.js', 'src/main/main.js', 'src/main/trading/kite.js']) assert.doesNotMatch(read(f), /require\([^)]*(mock-kite|jiv-qa-mock-launch)/, f);
  assert.match(read('src/main/trading/kite.js'), /const mockAllowed = \(\{ isPackaged \} = \{\}\) => isPackaged === false;/);
});

test('paper orders: a released AMO is listed once (the paper order, tagged AMO), held AMOs still listed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivrel2-'));
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: function () {}, session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const t = createTrading({ store: new Store(dir, null), isPackaged: false, electron, userData: dir, providers: {}, activeProvider: () => null });
  const { paper, exec } = t._internals;
  paper.setTick('NSE:INFY', { last_price: 1500 });
  const placed = paper.place({ exchange: 'NSE', tradingsymbol: 'INFY', transaction_type: 'BUY', quantity: 2, order_type: 'LIMIT', product: 'CNC', price: 1400 });
  exec.paperAmo.push({ order_id: 'PAPERAMO0001_1', order: { tradingsymbol: 'INFY', quantity: 2, price: 1400 }, status: 'SENT', paperId: placed.order_id, at: 1 });
  exec.paperAmo.push({ order_id: 'PAPERAMO0002_2', order: { tradingsymbol: 'TCS', quantity: 1, price: 3000 }, status: 'AMO REQ RECEIVED', at: 2 });
  const rows = await t.H.orders({});
  assert.equal(rows.length, 2); assert.ok(!rows.some((o) => o.status === 'SENT'), 'no separate SENT row');
  const rel = rows.find((o) => o.order_id === placed.order_id); assert.equal(rel.variety, 'amo'); assert.equal(rel.amo_id, 'PAPERAMO0001_1');
  assert.equal(rows.find((o) => o.order_id === 'PAPERAMO0002_2').status, 'AMO REQ RECEIVED');
});

test('renderer polish: positions header counts open vs closed, mode badge has a fixed slot + MOCK pill from startup, live dashboard positions', () => {
  const js = read('src/renderer/trading/trading.js'); const css = read('src/renderer/trading/trading.css'); const html = read('src/renderer/trading/index.html');
  assert.match(js, /`Positions \(\$\{openL\.length\} open\$\{closedL\.length \? ` · \$\{closedL\.length\} closed` : ''\}\)`/);
  assert.match(js, /const list = S\.hideClosedPos \? openL : openL\.concat\(closedL\)/, 'closed rows below open ones, collapsible');
  assert.doesNotMatch(js, /`Positions \(\$\{net\.length\}\)`/);
  assert.match(html, /<span id="mockPill" class="badge mock" hidden/);
  assert.match(js, /const mk = \$\('#mockPill'\); const on = !!\(ST\.fast && ST\.fast\.mock\)/, 'MOCK shown from the first state read');
  assert.doesNotMatch(css, /#modePill::after/); assert.match(css, /#modePill \{ display:inline-block; width:124px;[^}]*text-overflow:ellipsis/);
  assert.match(js, /V\.dash\.onTicks = dashTicks;/); assert.match(js, /'Positions →'/); assert.match(js, /if \(S\.tab === 'dash'\) \{ clearTimeout\(rt\)/);
});

test('electron fuses: release builds disable --inspect, NODE_OPTIONS and ELECTRON_RUN_AS_NODE', () => {
  const f = JSON.parse(read('package.json')).build.electronFuses;
  assert.deepEqual(f, { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false });
});
