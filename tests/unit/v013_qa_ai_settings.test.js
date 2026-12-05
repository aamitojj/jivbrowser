'use strict';
// v0.13.0 hands-on QA fixes for Settings → Connect AI (Incognito theme, local-only chat panel in private windows, bulk-paste drop-down, Test in Normal mode).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const app = read('src/renderer/app.js'); const main = read('src/main/main.js');
const slice = (a, b) => app.slice(app.indexOf(a), app.indexOf(b));

// ---- a tiny DOM, enough for el() and the panels under test ----
class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.style = {}; this._text = ''; this.className = ''; this.classList = { toggle() {} }; this.value = ''; this.disabled = false; this.hidden = false; this.checked = false; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = String(v); }
  getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }
  addEventListener(k, f) { (this.listeners[k] = this.listeners[k] || []).push(f); }
  focus() {}
  fire(type) { for (const f of this.listeners[type] || []) f({ target: this, type }); return this; }
  append(...k) { this.children.push(...k); }
  get nodeType() { return 1; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => (c.nodeType === 3 ? c.t : c.textContent)).join(''); }
  all(pred, acc = []) { if (pred(this)) acc.push(this); for (const c of this.children) if (c.all) c.all(pred, acc); return acc; }
  querySelectorAll(sel) { const m = /^(\w+)\.([\w-]+)$/.exec(sel); return this.all((n) => n.tag === m[1] && (` ${n.className} `).includes(` ${m[2]} `)); }
}
function sandbox(extra = {}) {
  const calls = [];
  const ctx = { document: { createElement: (t) => new Node(t), createTextNode: (t) => ({ nodeType: 3, t }) }, setTimeout, clearTimeout, confirm: () => true, console, calls, ...extra };
  ctx.aib = { invoke: async (ch, a) => { calls.push([ch, a]); return ctx.handlers[ch] ? ctx.handlers[ch](a) : {}; } };
  ctx.handlers = {};
  return vm.createContext(ctx);
}
const load = (ctx, code) => vm.runInContext(code, ctx);
const base = `${slice('function el(tag', 'const state =')}
const state = { settings: { providers: [], privateWindow: false }, presets: [{ id: 'mistral', name: 'Mistral' }, { id: 'openai', name: 'OpenAI' }] };
const cleanErr = (e) => String((e && e.message) || e);
async function refreshProviders() {}
const MODE = { mode: 'normal' };
const sys = () => {};
async function setMode(mode) { const r = await aib.invoke('aimode:set', { mode }); MODE.mode = r && r.mode === 'assisted' ? 'assisted' : 'normal'; }
`;

// ---------- 1. Incognito uses the HUD theme, Tor stays violet ----------
test('Incognito windows use the red HUD theme; Tor keeps its violet accent', () => {
  assert.match(main, /function themeName\(\) \{ return TOR \|\| INCOGNITO \? 'hud' :/, 'Incognito is no longer forced to "dark"');
  assert.match(main, /internal\.setThemeGetter\(\(\) => \(TOR \? 'hud-tor' : themeName\(\)\)\)/, 'jiv://settings gets hud-internal.css for Incognito, violet overrides only for Tor');
  assert.match(main, /backgroundColor: TOR \? '#0b0712' : INCOGNITO \? '#07080a'/, 'no dark-grey flash before the HUD paints');
  const internal = read('src/main/internal.js');
  assert.match(internal, /t === 'hud' \|\| t === 'hud-tor'/); assert.match(internal, /t === 'hud-tor' \? '\\n:root \{ --hud-acc: #b07cf0/);
  const browser = read('src/renderer/browser.js');
  assert.match(browser, /classList\.toggle\('hud', name === 'hud'\)/); assert.match(browser, /classList\.toggle\('tor', !!s\.tor\)/);
  assert.match(read('src/renderer/theme/hud.css'), /body\.hud\.tor/, 'violet accent lives under body.hud.tor');
});

// ---------- 2. Private / Tor: only local AIs in the chat panel ----------
test('Private and Tor windows: settings:get lists only AIs on this PC, the chat panel says "Local AI only", no cloud selector', async () => {
  assert.match(main, /providers: s\.providers\.filter\(\(p\) => !INCOGNITO \|\| providers\.isLocalProvider\(p\)\)/);
  assert.match(main, /hasProvider: \(\(\) => \{ const a = activeProvider\(\); return !!a && \(!INCOGNITO \|\| providers\.isLocalProvider\(a\)\); \}\)\(\)/);
  assert.match(main, /privateWindow: INCOGNITO/);
  // run refreshProviders against a stub page
  const els = {}; const mk = (id) => (els[id] = new Node('x'));
  const ctx = sandbox({ $: (sel) => els[sel.slice(1)] || mk(sel.slice(1)) });
  load(ctx, `${base}
${slice('async function refreshProviders()', '$(\'#provider-select\').onchange')}
this.run = refreshProviders; this.state = state;`);
  const groq = { id: 'g', name: 'Groq', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1', model: 'm', tier: 'free' };
  const oll = { id: 'o', name: 'Ollama (this PC)', type: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'gemma' };
  ctx.handlers['aiBackup:status'] = async () => ({ activeId: 'g' }); // the router would still name the cloud AI
  ctx.handlers['settings:get'] = async () => ({ providers: [groq, oll], activeProviderId: 'g', privateWindow: true });
  await ctx.run();
  const sel = els['provider-select']; const labels = sel.children.map((o) => o.textContent);
  assert.deepStrictEqual(labels, ['Local AI only', 'Ollama (this PC) · gemma'], 'no cloud provider in the selector');
  assert.strictEqual(els['ai-status'].textContent, 'AI: Ollama (local)');
  // nothing local at all → plain text, no "Connect AI" nag
  els['btn-connect-ai'] = Object.assign(new Node('b'), { hidden: false });
  ctx.handlers['settings:get'] = async () => ({ providers: [groq], activeProviderId: 'g', privateWindow: true });
  await ctx.run();
  assert.strictEqual(els['ai-status'].textContent, 'Local AI only'); assert.strictEqual(els['provider-select'].children.length, 1); assert.strictEqual(els['btn-connect-ai'].hidden, true);
  // a normal window is unchanged
  ctx.handlers['settings:get'] = async () => ({ providers: [groq, oll], activeProviderId: 'g', privateWindow: false });
  await ctx.run();
  assert.strictEqual(els['ai-status'].textContent, 'AI: Groq'); assert.strictEqual(els['provider-select'].children.length, 3);
});

// ---------- 3. bulk paste: unknown-key drop-down ----------
test('bulk paste: a provider picked with the mouse (change), the keyboard (input) or only left selected is used by Add keys', async () => {
  const ctx = sandbox();
  load(ctx, `${base}\n${slice('const TIER_WORDS', '/** Default AI, model and fallback order')}\nthis.bulkKeysPanel = bulkKeysPanel;`);
  let round = 0;
  ctx.handlers['providers:bulkAdd'] = async (a) => {
    round += 1;
    if (round === 1) return { added: [], skipped: [], ignored: 0, needsChoice: [{ line: 1, masked: 'abc••••1234', candidates: ['mistral', 'openai'] }, { line: 2, masked: 'def••••5678', candidates: ['openai'] }, { line: 3, masked: 'ghi••••9012', candidates: ['mistral'] }] };
    return { added: [{ id: 'x', name: 'Mistral', presetId: 'mistral', tier: 'paid', masked: 'abc••••1234' }], skipped: [], ignored: 0, needsChoice: [], seen: a };
  };
  const panel = ctx.bulkKeysPanel(() => {});
  const ta = panel.all((n) => n.attrs.id === 'ai-bulk-text')[0]; ta.value = 'k1\nk2\nk3';
  const add = panel.all((n) => n.attrs.id === 'ai-bulk-add')[0];
  await add.listeners.click[0]();
  const picks = panel.querySelectorAll('select.ai-bulk-pick'); assert.strictEqual(picks.length, 3);
  assert.ok(picks[0].listeners.change && picks[0].listeners.input, 'drop-downs listen to both change and input');
  picks[0].value = 'mistral'; picks[0].fire('change'); // mouse
  picks[1].value = 'openai'; picks[1].fire('input'); // keyboard
  picks[2].value = 'mistral'; // neither event reached the page: the button still reads the drop-down
  await add.listeners.click[0]();
  const second = ctx.calls.filter((c) => c[0] === 'providers:bulkAdd')[1][1];
  assert.deepStrictEqual(JSON.parse(JSON.stringify(second.choices)), { 1: 'mistral', 2: 'openai', 3: 'mistral' });
  assert.strictEqual(second.text, 'k1\nk2\nk3', 'the pasted text is sent again with the picks');
  assert.strictEqual(ta.value, '', 'cleared once everything was placed');
});

// ---------- 4. Test in Normal mode: same gate, one-click switch through the normal consent ----------
test('Test in Normal mode keeps the gate, explains it and offers "Switch to AI mode and test", which uses aimode:set (its consent dialog) and then retests', async () => {
  const gate = read('src/shared/aiMode.js');
  assert.match(gate, /'providers:test', 'providers:testPlain'/, 'providers:testPlain is still an AI channel refused in Normal mode');
  assert.ok(!/providers:testPlain/.test(main.slice(main.indexOf("handle('aimode:set'"), main.indexOf("handle('aimode:set'") + 900)), 'the switch does not special-case Test');
  const ctx = sandbox();
  load(ctx, `${base}\n${slice('/** Normal mode refuses AI calls', 'const TIER_WORDS')}\nthis.testAi = testAi; this.showTestResult = showTestResult; this.MODE = MODE;`);
  let assisted = false; let consent = true; const order = [];
  ctx.handlers['providers:testPlain'] = async () => { order.push('test'); if (!assisted) throw new Error("Error invoking remote method 'providers:testPlain': Error: AI is off (Normal mode) — AI request was not run. Turn on AI-assisted mode with the Normal / AI switch in the toolbar."); return { ok: true, message: 'Connected ✓ Groq answered in 0.4 s.' }; };
  ctx.handlers['aimode:set'] = async (a) => { order.push('mode:' + a.mode); if (consent) assisted = true; return { mode: assisted ? 'assisted' : 'normal' }; };
  const t = await ctx.testAi('g');
  assert.strictEqual(t.ok, false); assert.strictEqual(t.modeOff, true); assert.match(t.message, /AI is off \(Normal mode\)/);
  const out = new Node('span'); let retried = 0;
  ctx.showTestResult(out, t, async () => { retried += 1; const r = await ctx.testAi('g'); ctx.showTestResult(out, r, () => {}); });
  const btn = out.all((n) => n.tag === 'button')[0];
  assert.ok(btn && /Switch to AI mode and test/.test(btn.textContent) && /ai-modeoff-btn/.test(btn.className));
  // declined consent: stay in Normal, nothing sent
  consent = false; await btn.listeners.click[0]();
  assert.deepStrictEqual(order, ['test', 'mode:assisted']); assert.strictEqual(retried, 0); assert.match(out.textContent, /Staying in Normal mode/);
  // accepted: mode switch (through the gate's own channel) and then the test runs again and passes
  consent = true; order.length = 0; ctx.showTestResult(out, t, async () => { retried += 1; const r = await ctx.testAi('g'); ctx.showTestResult(out, r, () => {}); });
  await out.all((n) => n.tag === 'button')[0].listeners.click[0]();
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(order, ['mode:assisted', 'test']); assert.strictEqual(retried, 1); assert.match(out.textContent, /Connected ✓ Groq/);
  // other failures are shown as before, with no switch button
  const bad = await (async () => { ctx.handlers['providers:testPlain'] = async () => { throw new Error('HTTP 401: bad key'); }; return ctx.testAi('g'); })();
  assert.strictEqual(bad.modeOff, undefined); const o2 = new Node('span'); ctx.showTestResult(o2, bad, () => {}); assert.strictEqual(o2.all((n) => n.tag === 'button').length, 0);
  // wired into the row Test button, Test all and the add-key wizard
  assert.match(app, /onclick: \(\) => testById\(p\.id\)/);
  assert.match(app, /isModeOff\(e\)\) showTestResult\(allNote/);
});

test('provider form saves a pasted key once, refreshes the discovered model and reuses the saved provider', async () => {
  const ctx = sandbox();
  load(ctx, `${base}
  ${slice('function providerForm(', 'function aiChips(')}
  ${slice('/** Normal mode refuses AI calls', 'const TIER_WORDS')}
  state.presets = [{ id: 'groq', name: 'Groq', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true }];
  this.providerForm = providerForm;
  this.state = state;`);
  let releaseSave;
  const pending = new Promise((resolve) => { releaseSave = resolve; });
  ctx.handlers['providers:save'] = async ({ provider }) => { await pending; return { ...provider, id: 'g' }; };
  ctx.handlers['providers:testPlain'] = async () => {
    ctx.state.settings.providers = [{ id: 'g', model: 'mock-selected-model' }];
    return { ok: true, message: 'Connected' };
  };
  let redraws = 0;
  const form = ctx.providerForm(null, { presetId: 'groq' }, { wizard: true, onSaved: () => { redraws++; } });
  const control = form.all((n) => n.tag === 'select')[0];
  control.value = 'groq';
  const key = form.all((n) => n.attrs.type === 'password')[0];
  const model = form.all((n) => n.attrs.list === 'models-dl')[0];
  const click = form.all((n) => n.tag === 'button' && n.textContent === 'Save & test')[0].listeners.click[0];
  await click();
  assert.equal(ctx.calls.length, 0, 'a required empty key should not be saved');
  key.value = 'gsk_synthetic_key';
  key.fire('input');
  assert.equal(ctx.calls.length, 0, 'typing does not start a model lookup');
  const saving = click();
  await click();
  assert.equal(ctx.calls.length, 1);
  releaseSave();
  await saving;
  assert.equal(model.value, 'mock-selected-model');
  assert.equal(key.value, '');
  assert.equal(redraws, 1);
  await click();
  const saves = ctx.calls.filter(([channel]) => channel === 'providers:save');
  assert.equal(saves.length, 2);
  assert.equal(saves[1][1].provider.id, 'g');
  assert.equal(saves[1][1].apiKey, '__keep__');
});

test('connection test only marks a provider healthy after a text reply', async () => {
  const marks = [];
  let reply = ' ';
  const ctx = sandbox({
    ensureModel: async (p) => p,
    providers: { chat: async (_p, _key, _messages, opts) => { assert.ok(opts.maxTokens >= 128); return { text: reply }; } },
    store: { getKey: () => '' },
    router: () => ({ markOk: () => marks.push('ok'), markFailure: () => marks.push('failure') }),
    aiConnect: { explainError: (e) => e.message },
    smokeFetch: (opts) => opts,
  });
  load(ctx, main.slice(main.indexOf('async function testProvider('), main.indexOf('function activeProvider(')) + '\nthis.testProvider = testProvider;');
  const provider = { id: 'g', name: 'Groq', model: 'mock-model' };
  const failed = await ctx.testProvider(provider);
  assert.equal(failed.ok, false);
  assert.match(failed.message, /no text/);
  reply = ' OK ';
  const good = await ctx.testProvider(provider);
  assert.equal(good.ok, true);
  assert.equal(good.reply, 'OK');
  assert.deepStrictEqual(marks, ['failure', 'ok']);
});
