'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const aiModeLib = require('../../src/shared/aiMode');
const { createHandle, assertChannelAllowed } = require('../../src/main/ipcGate');
const { createItr } = require('../../src/main/itr');
const { Store } = require('../../src/main/store');
const BS = require('../../src/shared/browserSettings');
const safety = require('../../src/shared/safety');
const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// Fake ipcMain + main window: handlers are invoked exactly like Electron does for the side panel (ui-preload → ipcMain).
function mainHarness({ mode = 'assisted', consent = true } = {}) {
  const handlers = new Map(); const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const win = { webContents: { id: 1 } };
  const aiMode = aiModeLib.createAiMode({ load: () => ({ mode, consentAt: consent ? '2026-11-10T00:00:00.000Z' : null }) });
  const handle = createHandle({ ipcMain, getWin: () => win, getLock: () => null, getAiMode: () => aiMode });
  // the real ITR service, with main's real scan()/fill() gate semantics (aiMode.assert) and NO AI provider configured
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-gate-')); const store = new Store(dir, null); let B = BS.defaults();
  const filled = [];
  const page = { title: 'ITR-1', buttons: [{ text: 'Submit', type: 'button' }], fields: [{ fid: 'f1', kind: 'text', label: 'Salary as per section 17(1)', value: '' }, { fid: 'f2', kind: 'text', label: 'Professional tax u/s 16(iii)', value: '' }] };
  const itr = createItr({
    store, bset: () => B, saveBset: (p) => { B = BS.merge(B, p); return B; },
    activeTab: () => ({ view: { webContents: { getURL: () => 'http://127.0.0.1:18751/jiv-itr-fixture/itr1-salary.html' } } }),
    scan: async () => { aiMode.assert('page reading'); return page; },
    fill: async (items) => { aiMode.assert('form filling'); const { ok } = safety.validatePlan(items, page.fields); filled.push(...ok); return { results: ok.map((i) => ({ fid: i.fid, ok: true })), rejected: [] }; },
    fetchText: async () => { throw new Error('offline'); },
  });
  for (const [ch, fn] of Object.entries(itr.handlers)) handle(ch, (a) => fn(a, null));
  const invoke = (ch, ...args) => handlers.get(ch)({ sender: win.webContents }, ...args);
  itr.handlers['itr:save']({ salary171: 1450000, professionalTax: 2500, regimeChoice: 'old', pan: 'ABCDE1234F' });
  return { invoke, handlers, aiMode, filled, win, store };
}

test('ipc gate (root cause): AI-assisted mode lets AI channels through; Normal refuses with the AI-off message', () => {
  const on = aiModeLib.createAiMode({ load: () => ({ mode: 'assisted', consentAt: '2026-11-10T00:00:00.000Z' }) });
  const off = aiModeLib.createAiMode({ load: () => ({ mode: 'normal' }) });
  for (const ch of ['chat:send', 'agent:fill', 'agent:scan', 'providers:test', 'itr:fill']) {
    assert.doesNotThrow(() => assertChannelAllowed(on, ch, []), ch);
    assert.throws(() => assertChannelAllowed(off, ch, []), (e) => e.code === 'AI_MODE_OFF' && /^AI is off \(Normal mode\)/.test(e.message), ch);
  }
  assert.doesNotThrow(() => assertChannelAllowed(off, 'tabs:new', [])); // browser channels never gated
  assert.throws(() => assertChannelAllowed(null, 'chat:send', []), /AI is off/); // before startup: refuse, never allow
});
test('ipc path: panel → main itr:fill fills the fixture in AI-assisted mode with no provider key; never "AI is off"', async () => {
  const h = mainHarness();
  const r = await h.invoke('itr:fill');
  assert.deepEqual(h.filled.map((i) => i.value).sort(), ['1450000', '2500']);
  assert.ok(r.notClicked.includes('Submit'));
});
test('ipc path: Normal mode refuses itr:fill with the correct message and fills nothing', async () => {
  const h = mainHarness({ mode: 'normal' });
  await assert.rejects(h.invoke('itr:fill'), (e) => e.code === 'AI_MODE_OFF' && /Turn on AI-assisted mode/.test(e.message));
  assert.equal(h.filled.length, 0);
  // switching on through the same mode object (what the toolbar does) takes effect immediately
  h.aiMode.set('assisted', { consent: true });
  await h.invoke('itr:fill'); assert.equal(h.filled.length, 2);
  h.aiMode.set('normal'); await assert.rejects(h.invoke('itr:fill'), /AI is off/);
});
test('ipc path: other senders are refused; non-AI ITR channels work in Normal mode', async () => {
  const h = mainHarness({ mode: 'normal' });
  await assert.rejects(h.handlers.get('itr:fill')({ sender: { id: 99 } }), /forbidden/);
  const st = await h.invoke('itr:status'); assert.equal(st.ay, '2026-27');
  const v = await h.invoke('itr:get'); assert.equal(v.pan, '••••••234F');
});
test('panel wiring: 🧾 ITR / "fill my ITR" go straight to itr:fill (not chat:send); preload allows it', () => {
  const app = read('src/renderer/app.js');
  const re = (name) => { const m = new RegExp(`const ${name} = (/.*/[a-z]*);`).exec(app); return Function(`return ${m[1]}`)(); };
  const FILL = re('ITR_FILL_RE'); const OPEN = re('ITR_OPEN_RE');
  for (const t of ['fill my ITR', 'Fill my itr please', 'autofill the income tax return', 'ITR fill']) assert.ok(FILL.test(t), t);
  for (const t of ['ITR', 'open itr', 'file my ITR']) assert.ok(OPEN.test(t), t);
  const body = app.slice(app.indexOf('async function sendChat('));
  assert.ok(body.indexOf('ITR_FILL_RE.test(text)') < body.indexOf("aib.invoke('chat:send'"), 'intercept runs before the AI chat path');
  assert.match(app, /async function startItrFill\(\)[\s\S]{0,120}aib\.invoke\('itr:fill'\)/);
  assert.match(app, /q\('🧾 ITR', \(\) => itrQuick\(\)\)/);
  assert.match(read('src/preload/ui-preload.js'), /'itr:fill'/);
});
