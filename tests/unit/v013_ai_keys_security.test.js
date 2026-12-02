'use strict';
// v0.13.0 key security: encrypted in main only, never in private/Tor windows, never to pages, never logged.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store, IncognitoStore } = require('../../src/main/store');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const fake = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('OS1' + Buffer.from(s).toString('base64')), decryptString: (b) => Buffer.from(b.toString().slice(3), 'base64').toString() };

test('many keys, several per provider, live in one encrypted file (never plain text)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-keys-'));
  try {
    const st = new Store(dir, fake);
    st.setKey('groq-a', 'gsk_AAAA_SECRET_1'); st.setKey('groq-b', 'gsk_BBBB_SECRET_2'); st.setKey('gem', 'AQ.CCCC_SECRET_3');
    const raw = fs.readFileSync(path.join(dir, 'secrets.bin')).toString('latin1');
    assert.ok(!/SECRET/.test(raw) && !/gsk_/.test(raw));
    assert.deepStrictEqual(['groq-a', 'groq-b', 'gem'].map((i) => st.getKey(i)), ['gsk_AAAA_SECRET_1', 'gsk_BBBB_SECRET_2', 'AQ.CCCC_SECRET_3']);
    st.setKey('groq-a', null); assert.strictEqual(st.hasKey('groq-a'), false); assert.strictEqual(st.getKey('groq-b'), 'gsk_BBBB_SECRET_2');
    assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), { flag: 'a+' }).toString().includes('SECRET'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Incognito / Tor windows cannot read or write AI keys (cloud AIs show "no key"; only local AIs answer)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-keys-'));
  try {
    new Store(dir, fake).setKey('p1', 'sk-live-SECRET');
    const inc = new IncognitoStore(dir, fake);
    assert.strictEqual(inc.getKey('p1'), null); assert.strictEqual(inc.hasKey('p1'), false);
    assert.throws(() => inc.setKey('p2', 'sk-x'), /Private or Tor window/);
    assert.strictEqual(new Store(dir, fake).getKey('p1'), 'sk-live-SECRET', 'the normal profile is untouched');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const main = read('src/main/main.js');
  assert.match(main, /const INCOGNITO = TOR \|\|/, 'a Tor window is an incognito window');
  const reveal = main.split('\n').find((l) => l.includes("handle('providers:revealKey'"));
  assert.match(reveal, /noKeysHere\(\)/); assert.match(main, /handle\('providers:bulkAdd', \(\{ text, choices \} = \{\}\) => \{\n {4}noKeysHere\(\);/);
  assert.match(main, /if \(INCOGNITO && apiKey !== undefined/, 'providers:save refuses keys in private windows');
});

test('keys only travel main-process ↔ the Jiv window UI: new channels are sender-checked, listed once in the UI preload, absent from page / popup / trading preloads', () => {
  const ui = read('src/preload/ui-preload.js'); const main = read('src/main/main.js');
  for (const ch of ['providers:bulkAdd', 'providers:revealKey', 'providers:setTier', 'aiFeatures:get', 'aiFeatures:save']) {
    assert.ok(ui.includes(`'${ch}'`), ch + ' in ui-preload'); assert.ok(main.includes(`handle('${ch}'`), ch + ' registered through the sender-checked handle()');
    for (const f of ['page-preload.js', 'popup-preload.js', 'trading-preload.js', 'mascot-preload.js']) assert.ok(!read('src/preload/' + f).includes(ch), ch + ' not in ' + f);
  }
  assert.ok(!main.includes("ipcMain.handle('providers:"), 'no unchecked ipcMain.handle for provider channels');
});

test('keys are never logged: no console/log call mentions a key, and error text is redacted', () => {
  for (const f of ['src/shared/providers.js', 'src/shared/aiFailover.js', 'src/shared/aiKeys.js', 'src/shared/aiRouting.js']) assert.ok(!/console\.(log|info|warn|error)\(/.test(read(f)), f);
  const main = read('src/main/main.js');
  for (const l of main.split('\n').filter((x) => /console\.(log|info|warn|error)\(/.test(x))) assert.ok(!/getKey|apiKey|revealKey|bulkAdd/.test(l), l);
  const F = require('../../src/shared/aiFailover');
  const msg = F.redact('HTTP 401 Bearer gsk_abcdefghijklmnop key=AIzaSyAbcdefghijk sk-ant-abcdefghijklm xai-abcdefghijklmn');
  assert.ok(!/abcdefghijk/.test(msg), msg);
});

test('Trade AI uses its own default AI and the same failover; trade rules (PAPER default, LIVE gates, no invented prices) are not touched by the AI provider code', () => {
  const main = read('src/main/main.js');
  assert.match(main, /providers: tradeProviders, activeProvider: \(\) => activeProvider\('trade'\)/);
  assert.match(main, /feature: 'trade'/); assert.match(main, /feature: 'browser'/);
  const ai = read('src/shared/aiFailover.js') + read('src/shared/aiRouting.js') + read('src/shared/aiKeys.js');
  assert.ok(!/\bpaper\b|\bLIVE\b|stopLoss|riskGuard|placeOrder/.test(ai), 'routing code never touches orders or risk');
  assert.match(read('src/shared/aiMode.js'), /providers:testPlain/, 'AI calls stay behind the Normal / AI mode gate');
});
