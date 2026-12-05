'use strict';
// v0.11.0 desktop-QA fixes: mock Kite wiring/guard, platform-accurate secret-storage text, Kite key fields that keep typing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { mockConfig, mockAllowed } = require('../../src/main/trading/kite');
const { describeSecretStore } = require('../../src/shared/secretStore');
const { createTrading } = require('../../src/main/trading/host');
const { Store } = require('../../src/main/store');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');

function fakeCa() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivqa-')); const ca = path.join(dir, 'ca.pem'); fs.writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nX\n-----END CERTIFICATE-----\n'); return { dir, ca }; }
function host(isPackaged, env) {
  const saved = {}; for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jivqa-h-'));
  const electron = { BrowserWindow: function () {}, ipcMain: { handle() {}, on() {}, removeHandler() {} }, dialog: {}, Notification: function () {}, session: {}, screen: {}, globalShortcut: {}, shell: {} };
  const warn = console.warn; console.warn = () => {};
  try { return createTrading({ store: new Store(dir, null), isPackaged, electron, userData: dir, providers: {}, activeProvider: () => null }); } finally {
    console.warn = warn; for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

test('mock Kite: allowed only when isPackaged is explicitly false; mockConfig fails closed by default', () => {
  assert.equal(mockAllowed({ isPackaged: false }), true);
  for (const v of [true, undefined, null, 0, 'false']) assert.equal(mockAllowed({ isPackaged: v }), false, String(v));
  assert.equal(mockAllowed(), false);
  const { ca } = fakeCa(); const env = { JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443', JIV_KITE_MOCK_CA: ca };
  assert.equal(mockConfig(env), null, 'no allow flag ⇒ no mock');
  assert.equal(mockConfig(env, { allow: 1 }), null, 'only a literal true allows it');
  assert.equal(mockConfig(env, { allow: true }).root, 'https://127.0.0.1:8443');
});

test('mock Kite: a packaged (or unknown) build ignores JIV_KITE_MOCK_* even when they are set; an unpackaged QA build uses them', async () => {
  const { ca } = fakeCa(); const env = { JIV_KITE_MOCK_ROOT: 'https://127.0.0.1:8443', JIV_KITE_MOCK_CA: ca, JIV_KITE_MOCK_WS: 'ws://127.0.0.1:8444', JIV_KITE_MOCK_LOGIN: 'http://127.0.0.1:8444/connect/login' };
  for (const isPackaged of [true, undefined]) {
    const t = host(isPackaged, env); const st = await t.H.connStatus({});
    assert.equal(st.mock, false, `isPackaged=${isPackaged}`);
  }
  const qa = host(false, env); assert.equal((await qa.H.connStatus({})).mock, true);
});

test('mock Kite: main passes app.isPackaged to the trading host; host no longer reads electron.app (never passed → mock was silently off)', () => {
  assert.match(read('src/main/main.js'), /createTrading\(\{ store, isPackaged: app\.isPackaged, electron:/);
  const h = read('src/main/trading/host.js');
  assert.match(h, /mockConfig\(process\.env, \{ allow: mockAllowed\(\{ isPackaged: deps\.isPackaged \}\) \}\)/);
  assert.ok(!/electron\.app/.test(h));
  assert.match(read('scripts/jiv-qa-mock-launch.sh'), /exec "\$ELECTRON" \. "\$@"/);
  assert.match(h, /title: MOCK_KITE \? 'MOCK Kite login \(local test server\)'/);
  assert.match(h, /if \(MOCK_KITE && loginWin\.on\) loginWin\.on\('page-title-updated', \(e\) => e\.preventDefault\(\)\)/);
});

test('secret storage text is platform-accurate (no unconditional "Windows DPAPI")', () => {
  assert.equal(describeSecretStore({ platform: 'win32', mode: 'os' }).label, 'Windows DPAPI');
  assert.equal(describeSecretStore({ platform: 'darwin', mode: 'os' }).label, 'the macOS Keychain');
  assert.match(describeSecretStore({ platform: 'linux', mode: 'os', backend: 'gnome_libsecret' }).label, /libsecret/);
  assert.match(describeSecretStore({ platform: 'linux', mode: 'os', backend: 'kwallet5' }).label, /KWallet/);
  const basic = describeSecretStore({ platform: 'linux', mode: 'os', backend: 'basic_text' }); assert.ok(basic.weak); assert.match(basic.label, /weaker fallback/);
  for (const p of ['win32', 'darwin', 'linux']) { const f = describeSecretStore({ platform: p, mode: 'fallback' }); assert.ok(f.weak); assert.match(f.label, /weaker fallback/); }
  for (const f of ['src/renderer/trading/connect.js', 'src/renderer/app.js', 'src/renderer/trading/pro.js', 'src/renderer/v03.js', 'src/renderer/internal/settings.js']) {
    assert.ok(!/encrypted with Windows DPAPI|encrypted on this PC \(Windows DPAPI\)|Windows DPAPI either way|'Windows DPAPI \/ OS keychain/.test(read(f)), f);
  }
});

test('connect card wording: no "demo data" promise (demo removed in v0.9.0) – says what happens while disconnected', () => {
  for (const f of ['src/renderer/trading/connect.js', 'src/renderer/app.js']) assert.ok(!/demo data/i.test(read(f)), f);
  assert.match(read('src/renderer/trading/connect.js'), /Until you connect, Jiv Trade shows no prices or account data and stays in PAPER mode/);
});

test('connect cards: inputs built once (never re-created by a redraw), failed Save keeps typed values, stale redraws dropped', () => {
  for (const [f, start] of [['src/renderer/trading/connect.js', 'function connectCard'], ['src/renderer/app.js', 'async function kiteCard']]) {
    const s = read(f); const body = s.slice(s.indexOf(start), s.indexOf('\n}', s.indexOf(start)) + 400);
    const drawBody = body.slice(body.indexOf('function draw('));
    assert.ok(!/el\('input'|h\('input'/.test(drawBody.slice(0, drawBody.indexOf('\n  }') + 1)), `${f}: draw() must not build inputs`);
    assert.ok(!/replaceChildren\(\s*\n?\s*(el|h)\('div', \{ class: 'row' \}/.test(drawBody), `${f}: draw() must not rebuild the card`);
    assert.match(body, /if \(my !== seq\) return;/, `${f}: stale async redraws are dropped`);
    assert.match(body, /catch \(e\) \{ say\([^)]*\), 'bad'\); await draw\(\); \}/, `${f}: failure → show error, keep values`);
    assert.match(body, /key\.value = ''; sec\.value = ''; mask\(true\)/, `${f}: values cleared only after a successful save`);
  }
});

test('a tab finishing navigation never steals focus while a dialog/overlay is open', () => {
  assert.match(read('src/main/main.js'), /activeTabId === id && !overlay\) view\.webContents\.focus\(\)/);
});
