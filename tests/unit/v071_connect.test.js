'use strict';
// v0.7.1: "📈 Trade" toolbar button, right-click "📈 Open Jiv Trade" item in every context, and the "Connect Zerodha"
// card (key validation, masked status states, secrets never returned, narrow IPC allowlist).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const kc = require('../../src/shared/trading/kiteConnect');
const { KITE_MAIN_CHANNELS } = require('../../src/shared/trading/kiteChannels');
const root = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const NOW = Date.parse('2026-10-26T05:00:00Z');

test('validateKeys: accepts good keys, keeps saved secret on blank/__keep__, rejects bad input', () => {
  let v = kc.validateKeys({ apiKey: 'abcd1234ef', apiSecret: 'secretsecret1234' }, {});
  assert.ok(v.ok); assert.strictEqual(v.patch.apiKey, 'abcd1234ef'); assert.strictEqual(v.patch.apiSecret, 'secretsecret1234');
  v = kc.validateKeys({ apiKey: '', apiSecret: '__keep__' }, { apiKey: 'abcd1234ef', apiSecret: 'secretsecret1234', accessToken: 't' });
  assert.ok(v.ok); assert.strictEqual(v.patch.apiKey, 'abcd1234ef'); assert.ok(!('apiSecret' in v.patch), 'kept secret is not re-sent');
  assert.ok(!('accessToken' in v.patch) || v.patch.accessToken === 't', 'unchanged keys keep the session');
  assert.ok(!kc.validateKeys({ apiKey: 'bad key!', apiSecret: 'secretsecret1234' }, {}).ok);
  assert.ok(!kc.validateKeys({ apiKey: 'abcd1234ef', apiSecret: '__keep__' }, {}).ok, 'no stored secret');
  assert.ok(!kc.validateKeys({ apiKey: 'abcd1234ef', apiSecret: 'short' }, {}).ok);
  assert.ok(!kc.validateKeys({ apiKey: 'samesame1234', apiSecret: 'samesame1234' }, {}).ok, 'secret equal to key');
  assert.ok(!kc.validateKeys({ apiKey: '', apiSecret: 'secretsecret1234' }, {}).ok, 'no key at all');
  v = kc.validateKeys({ apiKey: 'newkey1234', apiSecret: '' }, { apiKey: 'abcd1234ef', apiSecret: 'secretsecret1234', accessToken: 'tok', expiresAt: NOW + 1e6 });
  assert.ok(v.ok); assert.strictEqual(v.patch.accessToken, null, 'changing the key drops the session');
});

test('status: none / keys / connected / expired, masked, never contains the secret or token', () => {
  const sec = { apiKey: 'abcd1234ef', apiSecret: 'secretsecret1234', accessToken: 'TOKEN-XYZ-123', expiresAt: NOW + 3600e3, userName: 'Asha', userId: 'AB1234', loginAt: NOW - 1000 };
  const s0 = kc.status({}, NOW); assert.strictEqual(s0.state, 'none'); assert.match(s0.text, /^Not set/);
  const s1 = kc.status({ apiKey: sec.apiKey, apiSecret: sec.apiSecret }, NOW); assert.strictEqual(s1.state, 'keys'); assert.match(s1.text, /Keys saved/); assert.strictEqual(s1.apiKeyHint, kc.mask(sec.apiKey));
  const s2 = kc.status(sec, NOW); assert.strictEqual(s2.state, 'connected'); assert.match(s2.text, /Connected as Asha until ~06:00 IST/); assert.ok(s2.loggedIn);
  const s3 = kc.status({ ...sec, expiresAt: NOW - 1 }, NOW); assert.strictEqual(s3.state, 'expired'); assert.match(s3.text, /Session expired/); assert.ok(!s3.loggedIn); assert.ok(!('expiresAt' in s3) || s3.expiresAt == null);
  const s4 = kc.status({ apiKey: sec.apiKey, apiSecret: sec.apiSecret, expiredAt: NOW - 5 }, NOW); assert.strictEqual(s4.state, 'expired');
  for (const s of [s0, s1, s2, s3, s4]) { const j = JSON.stringify(s); assert.ok(!j.includes('secretsecret1234') && !j.includes('TOKEN-XYZ-123') && !j.includes('abcd1234ef')); assert.ok(!('apiSecret' in s) && !('accessToken' in s)); assert.strictEqual(s.redirectUrl, 'http://127.0.0.1:5010/kite/callback'); }
  assert.strictEqual(kc.mask('abcd1234ef'), 'abc…ef');
  assert.strictEqual(kc.GUIDE.length, 4); assert.match(kc.DEV_URL, /^https:\/\/developers\.kite\.trade/);
});

test('explain / parseIp / summary give plain language and safe values', () => {
  assert.match(kc.explain(new Error('Not logged in to Kite')), /Connect \/ Login with Kite/);
  assert.match(kc.explain(Object.assign(new Error('x'), { type: 'TokenException' })), /expired/);
  assert.match(kc.explain(new Error('IP not whitelisted')), /static IP/);
  assert.match(kc.explain(Object.assign(new Error('Invalid api_key'), { type: 'InputException' })), /API key\/secret/);
  assert.match(kc.explain(new Error('getaddrinfo ENOTFOUND api.kite.trade')), /internet/);
  assert.strictEqual(kc.parseIp('{"ip":"203.0.113.7"}'), '203.0.113.7');
  assert.strictEqual(kc.parseIp('198.51.100.20\n'), '198.51.100.20');
  assert.ok(!kc.parseIp('<html>nope</html>'));
  assert.ok(!kc.parseIp('999.1.1.1'));
  const sm = kc.summary({ user_name: 'Asha', user_id: 'AB1234' }, { available: { live_balance: 12345.5 }, net: 1 });
  assert.strictEqual(sm.userName, 'Asha'); assert.strictEqual(sm.available, 12345.5);
});

test('IPC: ui-preload allowlist has exactly the Kite channels, main.js registers them sender-checked onto the host', () => {
  const pre = read('src/preload/ui-preload.js'); const listed = pre.match(/'trading:kite[A-Za-z]+'/g).map((x) => x.slice(1, -1));
  assert.deepStrictEqual([...new Set(listed)].sort(), Object.keys(KITE_MAIN_CHANNELS).sort());
  assert.ok(Object.isFrozen(KITE_MAIN_CHANNELS));
  const host = read('src/main/trading/host.js');
  for (const fn of Object.values(KITE_MAIN_CHANNELS)) assert.match(host, new RegExp(`\\b${fn}: `), fn);
  const main = read('src/main/main.js'); assert.match(main, /for \(const \[ch, fn\] of Object\.entries\(KITE_MAIN_CHANNELS\)\) handle\(ch,/);
  assert.match(main, /const handle = require\('\.\/ipcGate'\)\.createHandle\(/); assert.match(read('src/main/ipcGate.js'), /e\.sender !== win\.webContents\) throw new Error\('forbidden'\)/); // sender-checked wrapper (v0.9.0: ipcGate.js)
  // the renderer never asks for a secret back: no channel name like get/read secret
  assert.ok(!Object.keys(KITE_MAIN_CHANNELS).some((c) => /secret|token/i.test(c)));
});

test('host: saveKeys/connStatus/kiteTest never return the secret; bad keys throw', async () => {
  const host = read('src/main/trading/host.js');
  assert.match(host, /saveKeys: \(\{ apiKey, apiSecret, redirectUrl \} = \{\}\) => \{ const v = kc\.validateKeys/);
  assert.match(host, /return session_\(\); \},/);
  assert.match(host, /connStatus: \(\) => \(\{ \.\.\.session_\(\), guide: kc\.GUIDE, secretStore: secretStoreInfo\(\), mock: !!MOCK_KITE \}\)/);
  assert.match(host, /function session_\(\) \{ return kc\.status\(secrets\(\), now\(\)\); \}/);
  assert.match(host, /openKiteDev: [^\n]*openExternal\(kc\.DEV_URL\)/, 'only the fixed developer URL can be opened');
});

function withElectronMock(fn) {
  const orig = Module._load;
  Module._load = function (req, ...rest) { if (req === 'electron') return { Menu: { buildFromTemplate: (t) => ({ items: t }) }, clipboard: { writeText() {} } }; return orig.call(this, req, ...rest); };
  try { delete require.cache[require.resolve('../../src/main/menus')]; return fn(require('../../src/main/menus')); } finally { Module._load = orig; delete require.cache[require.resolve('../../src/main/menus')]; }
}

test('right-click menu: "📈 Open Jiv Trade" is in every context and routes to the trading window', () => withElectronMock((menus) => {
  const calls = []; const A = new Proxy({}, { get: (_, k) => (...a) => calls.push([k, ...a]) });
  const wc = { navigationHistory: { canGoBack: () => false, canGoForward: () => false }, getURL: () => 'https://example.com/', session: {} };
  const base = { x: 1, y: 1, linkURL: '', srcURL: '', mediaType: 'none', selectionText: '', isEditable: false, misspelledWord: '', dictionarySuggestions: [], editFlags: {} };
  const ctxs = [{}, { linkURL: 'https://e.com' }, { selectionText: 'nifty' }, { isEditable: true }, { mediaType: 'image', srcURL: 'https://e.com/a.png' }, { mediaType: 'video', srcURL: 'https://e.com/a.mp4' }, { isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the'] }];
  for (const p of ctxs) {
    const m = menus.pageMenu(A, wc, { ...base, ...p }, { incognito: false, engineName: 'Google' });
    const i = m.items.findIndex((x) => x.label === '📈 Open Jiv Trade'); assert.ok(i >= 0, JSON.stringify(p));
    assert.strictEqual(m.items[m.items.length - 1].label, 'Inspect'); m.items[i].click();
  }
  assert.strictEqual(calls.filter((c) => c[0] === 'jiv' && c[1] === 'trading').length, ctxs.length);
}));

test('toolbar: "📈 Trade" button sits right after Agent and opens the trading window', () => {
  const html = read('src/renderer/index.html');
  const a = html.indexOf('id="btn-agent"'); const t = html.indexOf('id="btn-trade"'); assert.ok(a > 0 && t > a && html.slice(a, t).split('<button').length === 2);
  assert.match(read('src/renderer/app.js'), /\$\('#btn-trade'\)\.onclick = \(\) => ROUTES\.trading\(\)/);
  assert.match(read('src/renderer/app.js'), /ROUTES\.trading = \(\) => aib\.invoke\('trading:open'\)/);
});

test('Jiv Trade: header pill, Dashboard banner and Settings share one connect card', () => {
  const html = read('src/renderer/trading/index.html');
  assert.match(html, /id="kiteBtn"[^>]*>🔑 Connect Zerodha</);
  assert.ok(html.indexOf('connect.js') > html.indexOf('ui.js') && html.indexOf('connect.js') < html.indexOf('views.js'));
  const cj = read('src/renderer/trading/connect.js');
  for (const ch of ['connStatus', 'saveKeys', 'login', 'kiteTest', 'logout', 'clearKeys', 'publicIp']) assert.ok(cj.includes(`'${ch}'`), ch);
  assert.match(cj, /type: 'password', class: 'kc-key'/); assert.match(cj, /type: 'password', class: 'kc-secret'/);
  assert.match(cj, /connected: \['Connected ✓', 'ok'\]/); assert.match(cj, /none: \['🔑 Connect Zerodha', 'bad'\]/);
  assert.match(read('src/renderer/trading/trading.js'), /root\.append\(J\.kiteBanner\(st\.session\) \|\| '', greet,/);
  assert.match(read('src/renderer/trading/views.js'), /window\.J\.connectCard\(\{ id: 'kiteSettingsCard'/);
  assert.ok(!/apiSecret: secret\.value/.test(read('src/renderer/trading/views.js')), 'old duplicate key form removed');
});
