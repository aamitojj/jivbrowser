'use strict';
// v0.7.7 (stacked): Normal / AI-assisted mode gates, verification pause, side panel layout, PR1 download fixes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../../src/shared/aiMode');
const C = require('../../src/shared/challengeGuard');
const D = require('../../src/renderer/dockLayout');
const { createFailover } = require('../../src/shared/aiFailover');
const { createDownloads } = require('../../src/main/downloads');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');

test('mode: fresh install and old settings start in Normal; assisted needs a recorded consent', () => {
  assert.deepStrictEqual(M.migrate(undefined), { mode: 'normal', consentAt: null });
  assert.strictEqual(M.migrate({ mode: 'assisted' }).mode, 'normal', 'no hidden enable without consent');
  assert.strictEqual(M.migrate({ mode: 'assisted', consentAt: 'nope' }).mode, 'normal');
  assert.strictEqual(M.migrate({ mode: 'assisted', consentAt: '2026-11-06T10:00:00.000Z' }).mode, 'assisted');
  let saved = null;
  const m = M.createAiMode({ load: () => null, save: (x) => { saved = x; } });
  assert.strictEqual(m.isAssisted(), false);
  assert.throws(() => m.set('assisted'), /consent/);
  assert.throws(() => m.set('assisted', { consent: 'yes' }), /consent/, 'only literal true counts');
  m.set('assisted', { consent: true });
  assert.ok(saved.consentAt && saved.mode === 'assisted');
  m.set('normal'); assert.strictEqual(saved.mode, 'normal'); assert.ok(saved.consentAt, 'keys/consent kept, only mode changes');
  const again = M.createAiMode({ load: () => saved }); assert.strictEqual(again.isAssisted(), false, 'persisted Normal');
  assert.throws(() => m.set('turbo'), /bad mode/);
});

test('mode: IPC channel gate covers every AI route and leaves browser/trading/stop controls alone', () => {
  for (const ch of ['chat:send', 'agent:start', 'agent:resume', 'agent:respond', 'agent:scan', 'agent:plan', 'agent:fill', 'agent:click', 'agent:focus', 'capture:analyze', 'capture:refillPlan', 'research:run', 'import:propose', 'providers:test', 'providers:testPlain', 'providers:listModels', 'aiBackup:testAll']) assert.ok(M.requiresAssisted(ch, []), ch);
  for (const ch of ['agent:stop', 'agent:pause', 'agent:status', 'slots:start', 'slots:stop', 'slots:read', 'slots:tabs', 'slots:open', 'slots:focus', 'capture:page', 'downloads:pause', 'downloads:keep', 'tabs:new', 'settings:save', 'providers:save', 'providers:delete', 'trading:open', 'trading:chatCancel', 'trading:kiteSaveKeys', 'aimode:set', 'aimode:get', 'ai:pull']) assert.ok(!M.requiresAssisted(ch, []), ch);
  assert.ok(M.requiresAssisted('capture:arm', [true])); assert.ok(!M.requiresAssisted('capture:arm', [false]), 'disarming always works');
  const main = read('src/main/main.js');
  // v0.9.0: the wrapper moved to src/main/ipcGate.js (behaviour tested in v090_ipc_gate.test.js – it refuses only in Normal mode)
  assert.match(main, /const handle = require\('\.\/ipcGate'\)\.createHandle\(\{ ipcMain, getWin: \(\) => win, getLock: \(\) => lock, getAiMode: \(\) => aiMode \}\)/, 'one IPC wrapper');
  assert.match(read('src/main/ipcGate.js'), /e\.sender !== win\.webContents[\s\S]*assertChannelAllowed\(getAiMode\(\), ch, args\)/, 'gate after sender validation');
  for (const ch of ['aimode:get', 'aimode:set', 'challenge:recheck']) assert.ok(read('src/preload/ui-preload.js').includes(`'${ch}'`), ch);
});

test('mode: switching to Normal aborts in-flight AI, drops late replies and runs every stop hook', async () => {
  const m = M.createAiMode({ load: () => ({ mode: 'assisted', consentAt: '2026-11-06T10:00:00.000Z' }) });
  const hooks = []; m.onNormal(() => hooks.push('a')); m.onNormal(() => { throw new Error('x'); }); m.onNormal(() => hooks.push('c'));
  let sawAbort = false; let release;
  const p = m.run('chat', (signal) => new Promise((res) => { signal.addEventListener('abort', () => { sawAbort = true; }); release = res; }));
  assert.strictEqual(m._pending(), 1);
  m.set('normal');
  release({ text: 'late answer with page data' });
  await assert.rejects(p, (e) => e.code === 'AI_MODE_OFF');
  assert.ok(sawAbort); assert.deepStrictEqual(hooks, ['a', 'c']); assert.strictEqual(m._pending(), 0);
  await assert.rejects(m.run('chat', async () => 'x'), (e) => e.code === 'AI_MODE_OFF', 'new dispatch refused');
  // quick Normal→AI flip: a callback from before the flip is still stale
  const tok = m.token(); m.set('assisted', { consent: true }); assert.strictEqual(m.current(tok), false);
});

test('mode: an aborted request never fails over to the next AI (no second outbound request)', async () => {
  const m = M.createAiMode({ load: () => ({ mode: 'assisted', consentAt: '2026-11-06T10:00:00.000Z' }) });
  const calls = [];
  const provs = [{ id: 'a', name: 'A', type: 'openai', baseUrl: 'https://a' }, { id: 'b', name: 'B', type: 'openai', baseUrl: 'https://b' }];
  let st = {};
  const f = createFailover({ getSettings: () => ({ providers: provs, aiBackup: { order: ['a', 'b'] } }), saveSettings: () => {}, getKey: () => 'k', isLocal: () => false,
    loadState: () => st, saveState: (x) => { st = x; },
    chatImpl: (p, _k, _m, o) => { m.assert('AI'); if (o.signal && o.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError', aborted: true }); calls.push(p.id); return new Promise((_res, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError', aborted: true })))); } });
  const p = m.run('chat', (signal) => f.chat(null, [{ role: 'user', content: 'hi' }], { signal }));
  await new Promise((r) => setImmediate(r));
  m.set('normal');
  await assert.rejects(p);
  assert.deepStrictEqual(calls, ['a'], 'B was never called');
});

test('mode: main wiring — Normal stops automations; trading orders/risk untouched; no auto scan by default', () => {
  const main = read('src/main/main.js');
  const off = main.slice(main.indexOf('function onAiOff()'), main.indexOf('// ---------------- human-verification pause'));
  for (const s of ['agentHost.stop()', 'cap.arm(false)', 'clearInterval(ds160.timer)']) assert.ok(off.includes(s), s);
  assert.ok(!off.includes('slotMon.stop('), 'independent local calendar reader stays running');
  const code = off.replace(/\/\/[^\n]*/g, '');
  for (const bad of ['trading', 'cancelOrder', 'executor', 'risk', 'clearStorageData', 'clearCache', 'setKey(', 'cookies']) assert.ok(!code.includes(bad), bad);
  assert.match(main, /if \(aiMode\.isAssisted\(\)\) onDs160Load/); assert.match(main, /if \(aiMode\.isAssisted\(\)\) runStartupResearch\(false\)/);
  assert.match(main, /'aib:changed'[^\n]*aiMode\.isAssisted\(\)[^\n]*challenges\.paused/);
  for (const fn of ['async function scan()', 'async function fill(items)', 'async function click(bid, userConfirmed)']) assert.match(main.slice(main.indexOf(fn), main.indexOf(fn) + 200), /assertPageAi\(t, /, fn);
  assert.match(main, /function aiChat\([^)]*\) \{ return aiMode\.run\(/);
  assert.match(read('src/main/store.js'), /autoScanOnNavigate: false/);
  const ah = read('src/main/agentHost.js');
  assert.match(ah, /async function llm[\s\S]{0,200}if \(!allowed\(\)\) throw/, 'agent never sends page text in Normal');
  assert.match(ah, /async run\(tool, args, c\) \{\n\s+if \(!allowed\(\)\) return/);
  assert.match(read('src/main/slotMonitor.js'), /ctx\.isPaused && ctx\.isPaused\(st\.tabId\)\) return stop\(/);
  assert.match(read('src/main/captureMain.js'), /if \(!armed\) \{ clearTimeout\(autoTimer\)/);
  // AI-assisted consent is a main-process dialog, not a renderer flag
  assert.match(main, /handle\('aimode:set'[\s\S]{0,400}dialog\.showMessageBox/);
  // passwords / keys never go into the mode file or AI
  assert.ok(!/aiMode[^\n]*(getKey|password)/i.test(main.split('\n').filter((l) => /aiMode\.(set|get)|s\.aiMode =/.test(l)).join('\n')));
});

test('challenge: documented visible widgets pause; invisible badges and ordinary Google pages do not', () => {
  assert.strictEqual(C.widgetOf('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv0/0/abc/light/normal'), 'turnstile');
  assert.strictEqual(C.widgetOf('https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox&id=x&host=example.com'), 'hcaptcha');
  assert.strictEqual(C.widgetOf('https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox&size=invisible'), null);
  assert.strictEqual(C.widgetOf('https://www.google.com/recaptcha/api2/anchor?ar=1&k=key&size=normal'), 'recaptcha');
  assert.strictEqual(C.widgetOf('https://www.google.com/recaptcha/enterprise/anchor?k=key&size=invisible'), null, 'reCAPTCHA v3 / invisible');
  assert.strictEqual(C.widgetOf('https://www.recaptcha.net/recaptcha/api2/anchor?k=key'), 'recaptcha');
  for (const u of ['https://www.google.com/search?q=recaptcha', 'https://accounts.google.com/v3/signin/identifier', 'https://mail.google.com/mail/u/0/', 'https://www.google.com/recaptcha/api2/bframe?k=x', 'https://evil.example/recaptcha/api2/anchor', 'http://challenges.cloudflare.com/cdn-cgi/challenge-platform/x', 'https://challenges.cloudflare.com.evil.example/cdn-cgi/challenge-platform/x', 'not a url']) assert.strictEqual(C.widgetOf(u), null, u);
  assert.deepStrictEqual(C.evaluate({ frameUrls: [], interstitial: { kind: 'challenge' } }), { active: true, kinds: ['interstitial'] });
  assert.strictEqual(C.evaluate({ frameUrls: [], interstitial: { kind: 'block' } }).active, false, 'hard blocks are explained, not paused');
  const many = Array(5000).fill('https://example.com/'); many.push('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x');
  assert.strictEqual(C.evaluate({ frameUrls: many }).active, false, 'bounded scan');
});

test('challenge: pause clears only on a fresh evaluation without a check (never by timer or by asking)', () => {
  const tr = C.createTracker();
  const on = { active: true, kinds: ['turnstile'] }; const offEv = { active: false, kinds: [] };
  assert.strictEqual(tr.update(1, offEv), 'none');
  assert.strictEqual(tr.update(1, on), 'started'); assert.ok(tr.paused(1));
  assert.strictEqual(tr.update(1, on), 'still'); assert.ok(tr.paused(1), 'explicit re-check while present stays paused');
  assert.ok(!tr.paused(2), 'other tabs unaffected');
  assert.strictEqual(tr.update(1, offEv), 'cleared'); assert.ok(!tr.paused(1));
  tr.update(3, on); tr.forget(3); assert.ok(!tr.paused(3));
  const main = read('src/main/main.js'); const fn = main.slice(main.indexOf('function refreshChallenge('), main.indexOf('// ---------------- DS-160 helper'));
  for (const bad of ['reload(', 'executeJavaScript', 'cookies', 'sendInputEvent', 'console.log', 'setUserAgent']) assert.ok(!fn.includes(bad), bad);
  assert.match(main, /if \(aiMode\.isAssisted\(\)\) onDs160Load\(id, wc\)[^\n]*\n\s+checkBotBlock\(t\);\n\s+refreshChallenge\(t\);/);
  const pre = read('src/preload/page-preload.js'); assert.match(pre, /if \(IS_CHALLENGE_FRAME\) return;/, 'still nothing injected into check frames');
});

test('side panel: right side by default, bottom fallback when narrow, hidden in fullscreen, clamps', () => {
  assert.deepStrictEqual(D.compute({ winW: 1280, winH: 800 }), { layout: 'side', open: true, sideW: 380, reason: null });
  assert.strictEqual(D.compute({ winW: 1280, sideW: 9999 }).sideW, 560);
  assert.strictEqual(D.compute({ winW: 1280, sideW: 10 }).sideW, 300);
  assert.strictEqual(D.compute({ winW: 820, sideW: 400 }).sideW, 340, 'page keeps at least 480 px');
  const narrow = D.compute({ winW: 700, winH: 600 }); assert.strictEqual(narrow.layout, 'bottom'); assert.strictEqual(narrow.reason, 'narrow');
  assert.strictEqual(D.compute({ winW: 700, open: false }).layout, 'side', 'closed panel takes no width');
  assert.strictEqual(D.compute({ winW: 700, open: false }).sideW, 0);
  assert.strictEqual(D.compute({ pref: 'bottom', winW: 1600 }).layout, 'bottom', 'old bottom dock kept as an option');
  assert.ok(D.compute({ pref: 'bottom', winH: 400, bottomH: 600, chromeH: 90 }).bottomH <= 400 - 90 - 200 || D.compute({ pref: 'bottom', winH: 400, bottomH: 600 }).bottomH === 140);
  assert.strictEqual(D.compute({ fullscreen: true }).layout, 'hidden');
  assert.deepStrictEqual(D.toBounds({ x: 10.4, y: 90, width: 900.6, height: 500 }, 1.25), { x: 13, y: 113, width: 1126, height: 625 });
  assert.deepStrictEqual(D.toBounds({ x: NaN, y: -5, width: 'x', height: Infinity }, 0), { x: 0, y: 0, width: 0, height: 0 });
  const html = read('src/renderer/index.html');
  assert.ok(html.indexOf('id="work"') < html.indexOf('id="viewport"') && html.indexOf('id="dock"') > html.indexOf('id="viewport"'), 'one chat panel, same DOM');
  assert.strictEqual((html.match(/id="messages"/g) || []).length, 1, 'no second chat');
  for (const id of ['btn-mode', 'btn-bot', 'btn-dockpos', 'ai-off']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(read('src/main/main.js'), /'mascot:click'[^\n]*send\('dock:toggle'/);
  assert.match(read('src/renderer/styles.css'), /prefers-reduced-motion/);
});

test('PR1 review fixes: Keep never overwrites, removing a held file discards it, Retry only re-downloads http(s)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-dl-'));
  const rows = [];
  const data = { listDownloads: () => rows, upsertDownload: (r) => { const i = rows.findIndex((x) => x.id === r.id); if (i >= 0) rows[i] = r; else rows.push(r); }, removeDownload: (id) => { const i = rows.findIndex((x) => x.id === id); if (i >= 0) rows.splice(i, 1); } };
  const dl = createDownloads({ data, getSettings: () => ({ downloads: { maxConcurrent: 3 } }), getDir: () => dir, verdict: () => ({}), onChange: () => {}, clipboard: { writeText: () => {} } });
  const p = path.join(dir, 'Setup.exe');
  fs.writeFileSync(p + '.unconfirmed', 'NEW'); fs.writeFileSync(p, 'OLD');
  rows.push({ id: 'x', path: p, filename: 'Setup.exe', state: 'dangerous', url: 'https://cdn.example/Setup.exe' });
  assert.strictEqual(dl.keep('x'), true);
  assert.strictEqual(fs.readFileSync(p, 'utf8'), 'OLD', 'existing file untouched');
  assert.strictEqual(fs.readFileSync(rows[0].path, 'utf8'), 'NEW'); assert.notStrictEqual(rows[0].path, p);
  fs.writeFileSync(path.join(dir, 'b.msi.unconfirmed'), 'x');
  rows.push({ id: 'y', path: path.join(dir, 'b.msi'), filename: 'b.msi', state: 'dangerous', url: 'https://e/b.msi' });
  dl.remove('y'); assert.ok(!fs.existsSync(path.join(dir, 'b.msi.unconfirmed')));
  let asked = null; const wc = { isDestroyed: () => false, downloadURL: (u) => { asked = u; } };
  rows.push({ id: 'f', url: 'file:///etc/passwd', state: 'interrupted' }, { id: 'h', url: 'https://e/a.zip', state: 'interrupted' });
  assert.strictEqual(dl.retry('f', wc), false); assert.strictEqual(asked, null);
  assert.strictEqual(dl.retry('h', wc), true); assert.strictEqual(asked, 'https://e/a.zip');
  assert.doesNotMatch(read('src/renderer/internal/settings.js'), /Windows “prevent app suspension”/, 'platform-neutral keep-awake text');
  rows.push({ id: 'c1', url: 'https://e/c', state: 'completed' }, { id: 'c2', url: 'https://e/d', state: 'cancelled' });
  dl.clearCompleted();
  const left = rows.map((r) => r.id);
  assert.ok(!left.includes('c1'), 'completed cleared');
  for (const id of ['c2', 'f', 'h']) assert.ok(left.includes(id), `${id} (failed/cancelled/interrupted) kept for Retry`);
});
