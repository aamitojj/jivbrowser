'use strict';
// v0.7.2 "Connect AI": provider tiles + official key pages, local-AI recommendation by RAM/GPU,
// Ollama pull progress, plain-language errors, IPC allowlist and "keys encrypted, never returned".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ac = require('../../src/shared/aiConnect');
const { PRESETS } = require('../../src/shared/providers');
const localAi = require('../../src/main/localAi');
const { Store } = require('../../src/main/store');
const root = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const GB = 1024 ** 3;

test('recommendation tiers: 8 GB → qwen3.5:4b, 16 GB no dGPU → gemma4:e4b, 16 GB + ≥8 GB VRAM → gemma4:12b/qwen3.5:9b, ≥32 GB → qwen3.8:27b', () => {
  const r8 = ac.recommendLocal({ ramGB: 8, gpus: [{ name: 'Intel(R) UHD Graphics 620', vramGB: 1, dedicated: false }] });
  assert.strictEqual(r8.model, 'qwen3.5:4b'); assert.strictEqual(r8.tier, '8gb');
  const r16 = ac.recommendLocal({ ramGB: 16, gpus: [{ name: 'Intel(R) Iris(R) Xe Graphics', vramGB: 2, dedicated: false }] });
  assert.strictEqual(r16.model, 'gemma4:e4b'); assert.match(r16.reason, /no dedicated graphics card|Iris/);
  const r16small = ac.recommendLocal({ ramGB: 16, gpus: [{ name: 'NVIDIA GeForce GTX 1650', vramGB: 4, dedicated: true }] });
  assert.strictEqual(r16small.model, 'gemma4:e4b', '4 GB VRAM is not enough for 12B');
  const r16g = ac.recommendLocal({ ramGB: 16, gpus: [{ name: 'NVIDIA GeForce RTX 3060', vramGB: 12, dedicated: true }] });
  assert.strictEqual(r16g.model, 'gemma4:12b'); assert.strictEqual(r16g.alt, 'qwen3.5:9b'); assert.strictEqual(r16g.gpu.vramGB, 12);
  const r16g8 = ac.recommendLocal({ ramGB: 16, gpus: [{ name: 'AMD Radeon RX 6600', vramGB: 8, dedicated: true }] });
  assert.strictEqual(r16g8.model, 'gemma4:12b');
  for (const ram of [32, 64]) assert.strictEqual(ac.recommendLocal({ ramGB: ram, gpus: [] }).model, 'qwen3.8:27b');
  assert.strictEqual(ac.recommendLocal({ ramGB: 4, gpus: [] }).model, 'qwen3.5:2b');
  assert.strictEqual(ac.recommendLocal({ ramGB: 0, gpus: [] }).model, 'qwen3.5:4b', 'unknown RAM → safe small model');
  // os.totalmem() reports a bit less than installed RAM
  assert.strictEqual(ac.ramGBFromBytes(15.8 * GB), 16); assert.strictEqual(ac.ramGBFromBytes(7.7 * GB), 8); assert.strictEqual(ac.ramGBFromBytes(31.6 * GB), 32);
  for (const r of [r8, r16, r16g]) { assert.ok(ac.MODELS[r.model]); assert.ok(r.sizeGB > 0); assert.ok(ac.validModelName(r.model)); }
});

test('GPU parsing: Win32_VideoController JSON (array or single object), nvidia-smi CSV, merge prefers nvidia-smi VRAM', () => {
  const wmi = ac.parseVideoControllers(JSON.stringify([{ Name: 'Intel(R) UHD Graphics 770', AdapterRAM: 1073741824 }, { Name: 'NVIDIA GeForce RTX 3060', AdapterRAM: 4293918720 }]));
  assert.strictEqual(wmi.length, 2); assert.ok(!wmi[0].dedicated); assert.ok(wmi[1].dedicated); assert.ok(wmi[1].vramCapped, 'AdapterRAM caps at 4 GB');
  assert.strictEqual(ac.parseVideoControllers('{"Name":"AMD Radeon RX 7600","AdapterRAM":4293918720}').length, 1);
  assert.deepStrictEqual(ac.parseVideoControllers('not json'), []);
  const smi = ac.parseNvidiaSmi('NVIDIA GeForce RTX 3060, 12288\r\n');
  assert.deepStrictEqual(smi.map((g) => [g.name, g.vramGB]), [['NVIDIA GeForce RTX 3060', 12]]);
  const m = ac.mergeGpus(wmi, smi); assert.strictEqual(m.length, 2); assert.strictEqual(ac.bestGpu(m).vramGB, 12);
  assert.ok(!ac.isDedicatedName('Microsoft Basic Display Adapter')); assert.ok(!ac.isDedicatedName('AMD Radeon(TM) Graphics')); assert.ok(ac.isDedicatedName('AMD Radeon RX 6700 XT'));
});

test('detectHardware (Windows): PowerShell Get-CimInstance + nvidia-smi via execFile argv (no shell), RAM from os.totalmem', async () => {
  const calls = [];
  const exec = (file, args, opts, cb) => { calls.push([file, args]); if (/powershell/i.test(file)) cb(null, JSON.stringify([{ Name: 'NVIDIA GeForce RTX 4060', AdapterRAM: 4293918720 }])); else cb(null, 'NVIDIA GeForce RTX 4060, 8188\n'); };
  const hw = await localAi.detectHardware({ exec, platform: 'win32', totalmem: () => 15.9 * GB, cpus: () => [{ model: 'Intel Core i5' }, { model: 'x' }] });
  assert.strictEqual(hw.ramGB, 16); assert.strictEqual(hw.gpus.length, 1); assert.strictEqual(hw.gpus[0].vramGB, 8);
  assert.match(calls[0][1].join(' '), /Get-CimInstance Win32_VideoController/); assert.strictEqual(calls[1][0], 'nvidia-smi.exe');
  assert.strictEqual(ac.recommendLocal(hw).model, 'gemma4:12b');
  const none = await localAi.detectHardware({ exec: (f, a, o, cb) => cb(new Error('not found')), platform: 'win32', totalmem: () => 8 * GB });
  assert.deepStrictEqual(none.gpus, []); assert.strictEqual(ac.recommendLocal(none).model, 'qwen3.5:4b');
});

test('Ollama pull: streams /api/pull NDJSON progress, finishes on "success", surfaces errors, rejects bad model names', async () => {
  const lines = [{ status: 'pulling manifest' }, { status: 'pulling abc', total: 200, completed: 50 }, { status: 'pulling abc', total: 200, completed: 200 }, { status: 'success' }].map((o) => JSON.stringify(o) + '\n').join('');
  const chunks = [lines.slice(0, 30), lines.slice(30, 90), lines.slice(90)].map((t) => new TextEncoder().encode(t));
  let sent = null;
  const fetchImpl = async (url, opts) => { sent = { url, body: JSON.parse(opts.body) }; let i = 0; return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (i < chunks.length ? { value: chunks[i++], done: false } : { done: true }) }) } }; };
  const prog = [];
  const r = await localAi.pullModel(fetchImpl, 'gemma4:e4b', { onProgress: (p) => prog.push(p) });
  assert.ok(r.ok); assert.strictEqual(sent.url, 'http://127.0.0.1:11434/api/pull'); assert.deepStrictEqual(sent.body, { model: 'gemma4:e4b', stream: true });
  assert.deepStrictEqual(prog.map((p) => p.pct), [null, 25, 100, 100]); assert.strictEqual(prog[prog.length - 1].status, 'success');
  const bad = async () => ({ ok: true, status: 200, text: async () => '{"status":"pulling manifest"}\n{"error":"pull model manifest: file does not exist"}\n' });
  await assert.rejects(localAi.pullModel(bad, 'nope:1b'), /file does not exist/);
  await assert.rejects(localAi.pullModel(fetchImpl, 'evil; rm -rf'), /Invalid model name/);
  for (const n of ['../x', 'a b', 'https://evil/x', '']) assert.ok(!ac.validModelName(n), n);
  const st = await localAi.ollamaStatus(async (u) => ({ ok: true, json: async () => (u.endsWith('/api/version') ? { version: '0.12.0' } : { models: [{ name: 'qwen3.5:4b' }] }) }));
  assert.deepStrictEqual(st, { running: true, version: '0.12.0', modelsKnown: true, models: ['qwen3.5:4b'] });
  assert.strictEqual((await localAi.ollamaStatus(async () => { throw new Error('ECONNREFUSED'); })).running, false);
});

test('Connect AI tiles: the 10 requested providers + local, each cloud tile links to its official API-key page', () => {
  const want = { openai: 'https://platform.openai.com/api-keys', anthropic: 'https://console.anthropic.com/settings/keys', gemini: 'https://aistudio.google.com/apikey', xai: 'https://console.x.ai', deepseek: 'https://platform.deepseek.com/api_keys', groq: 'https://console.groq.com/keys', openrouter: 'https://openrouter.ai/keys', mistral: 'https://console.mistral.ai/api-keys', cerebras: 'https://cloud.cerebras.ai', huggingface: 'https://huggingface.co/settings/tokens' };
  assert.deepStrictEqual({ ...ac.KEY_PAGES }, want);
  const ids = ac.TILES.map((t) => t.id);
  for (const id of [...Object.keys(want), 'custom', 'ollama', 'lmstudio']) assert.ok(ids.includes(id), id);
  for (const t of ac.TILES) {
    const p = PRESETS.find((x) => x.id === t.presetId); assert.ok(p, t.presetId);
    if (want[t.keyId || t.id]) { assert.strictEqual(t.keyUrl, want[t.keyId || t.id]); assert.strictEqual(p.keyUrl, want[t.keyId || t.id]); assert.ok(p.needsKey !== false); } else assert.strictEqual(t.keyUrl, null);
  }
  assert.ok(Object.isFrozen(ac.KEY_PAGES) && Object.isFrozen(ac.TILES));
  assert.ok(Object.values(want).every((u) => /^https:\/\//.test(u)));
  assert.strictEqual(ac.OLLAMA_DOWNLOAD, 'https://ollama.com/download');
  assert.ok(!read('src/shared/detect.js').includes('llama3.1'), 'outdated ollama hint replaced');
});

test('plain-language test results; keys are masked out of error text', () => {
  assert.match(ac.explainError(new Error('HTTP 401: Incorrect API key provided: sk-abcdefghijklmnop'), { presetId: 'openai' }), /key was rejected/);
  assert.match(ac.explainError(new Error('HTTP 429: You exceeded your current quota'), {}), /out of credits|rate limit/);
  assert.match(ac.explainError(new Error('HTTP 404: model "gpt-9" does not exist'), {}), /model name was not found/);
  assert.match(ac.explainError(new Error('http://127.0.0.1:11434/api/chat: ECONNREFUSED'), { presetId: 'ollama' }), /Start Ollama/);
  assert.match(ac.explainError(new Error('https://api.groq.com: ENOTFOUND'), { presetId: 'groq' }), /internet connection/);
  const odd = ac.explainError(new Error('weird failure sk-SECRETSECRET123 key=AIzaXYZ123456'), {});
  assert.ok(!odd.includes('SECRETSECRET123') && !odd.includes('AIzaXYZ123456'));
});

test('IPC allowlist: new Connect AI channels are listed in the main-window preload and registered sender-checked in main', () => {
  const pre = read('src/preload/ui-preload.js'); const main = read('src/main/main.js');
  const inv = pre.slice(pre.indexOf('const INVOKE'), pre.indexOf('const EVENTS')); const ev = pre.slice(pre.indexOf('const EVENTS'), pre.indexOf('contextBridge.exposeInMainWorld'));
  for (const ch of ['ai:tiles', 'ai:localInfo', 'ai:pull', 'ai:pullCancel', 'providers:testPlain']) { assert.ok(inv.includes(`'${ch}'`), ch); assert.ok(main.includes(`handle('${ch}'`), ch); }
  assert.ok(ev.includes("'ai:pullProgress'")); assert.ok(!inv.includes("'ai:pullProgress'"));
  assert.match(main, /if \(!aiConnect\.validModelName\(model\)\) throw/);
  // Jiv Trade: '🤖 AI' pill next to the Zerodha pill, wired to host handlers (trd:aiStatus / trd:openConnectAI)
  const th = read('src/renderer/trading/index.html'); const k = th.indexOf('id="kiteBtn"'); const a = th.indexOf('id="aiBtn"');
  assert.ok(k > 0 && a > k && th.slice(k, a).split('<button').length === 2, 'AI pill right after the Zerodha pill');
  const host = read('src/main/trading/host.js'); assert.match(host, /aiStatus: \(\) =>/); assert.match(host, /openConnectAI: \(\) =>/);
  const tp = read('src/preload/trading-preload.js'); assert.match(tp, /\[a-zA-Z\]\{2,30\}/);
  assert.match(read('src/renderer/trading/trading.js'), /T\.invoke\('openConnectAI'\)/);
  // main window: Connect AI card is the FIRST Settings section (above Zerodha); chat dock + menu entry open it
  const app = read('src/renderer/app.js'); const set = app.slice(app.indexOf('async function openSettings()'));
  assert.ok(set.indexOf("id: 'connect-ai-h'") > 0 && set.indexOf("id: 'connect-ai-h'") < set.indexOf("id: 'kite-h'"));
  assert.match(app, /\$\('#btn-connect-ai'\)\.onclick/);
  assert.match(read('src/renderer/index.html'), /id="btn-connect-ai"/);
  assert.match(read('src/renderer/index.html'), /data-m="connectAI"/);
  assert.match(app, /ROUTES\.connectAI = /);
});

test('AI keys: stored encrypted with store.setKey, settings:get / aiStatus / ai:pull only expose hasKey, never the key', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-ai-'));
  const fake = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('OS1' + Buffer.from(s).toString('base64')), decryptString: (b) => Buffer.from(b.toString().slice(3), 'base64').toString() };
  const st = new Store(dir, fake); st.setKey('p1', 'sk-live-SUPERSECRET-123');
  const raw = fs.readFileSync(path.join(dir, 'secrets.bin')).toString('latin1'); assert.ok(!raw.includes('SUPERSECRET'));
  assert.strictEqual(st.getKey('p1'), 'sk-live-SUPERSECRET-123'); assert.ok(st.hasKey('p1'));
  fs.rmSync(dir, { recursive: true });
  const main = read('src/main/main.js');
  assert.match(main, /store\.setKey\(clean\.id, apiKey\)/);
  assert.match(main, /providers: s\.providers\.filter\(\(p\) => !INCOGNITO \|\| providers\.isLocalProvider\(p\)\)\.map\(\(p\) => \(\{ \.\.\.p, hasKey: store\.hasKey\(p\.id\), keyMask: aiKeysLib\.maskKey\(store\.getKey\(p\.id\)\)/);
  // getKey is only ever passed into provider calls, never returned from a handler
  for (const line of main.split('\n').filter((l) => l.includes('store.getKey('))) assert.match(line, /providers\.(chat|listModels)\(|const key = |apiKey: prov \? store\.getKey|keyMask: aiKeysLib\.maskKey\(store\.getKey|const have = new Set\(s\.providers\.map\(\(p\) => store\.getKey\(p\.id\)\)|providers:revealKey|getKey: \(id\) => store\.getKey\(id\)|getApiKey: \(id\) => \{ try \{ return store\.getKey\(`jivsearch:\$\{id\}`\)/, line.trim().slice(0, 120)); // v0.10: Jiv Search API key goes only into the search request
  assert.match(main, /return \{ ok: true, provider: \{ \.\.\.prov, hasKey: false \} \}/);
  const host = read('src/main/trading/host.js'); const ai = host.slice(host.indexOf('aiStatus: () =>'), host.indexOf('openConnectAI: () =>'));
  assert.ok(!/getKey|apiKey|hasKey/.test(ai)); assert.match(ai, /connected: true, name: .*model: .*local: /);
  const app = read('src/renderer/app.js'); assert.ok(!/getKey|secrets\.bin/.test(app));
});

test('Agent model setup checks the official model library, disk and installed models', async () => {
  const requested = [];
  const fetchImpl = async (url) => { requested.push(url); return { ok: !url.endsWith(':8b'), status: url.endsWith(':8b') ? 404 : 200 }; };
  const gpu = { ramGB: 32, gpus: [{ dedicated: true, vramGB: 8 }] };
  const all = await localAi.agentModels(fetchImpl, gpu, { models: ['qwen3:1.7b'] }, 20);
  assert.deepStrictEqual(all.map((m) => [m.model, m.availability]), [
    ['qwen3:8b', 'missing'], ['qwen3:4b-instruct', 'online'], ['qwen3:1.7b', 'local'],
  ]);
  assert.ok(requested.every((url) => url.startsWith('https://ollama.com/library/qwen3:')));
  const small = await localAi.agentModels(async () => { throw new Error('offline'); }, { ramGB: 8, gpus: [] }, { models: [] }, 3);
  assert.deepStrictEqual(small.map((m) => m.availability), ['disk', 'unknown']);
  assert.deepStrictEqual(await localAi.agentModels(fetchImpl, { ramGB: 4, gpus: [] }, { models: [] }, 50), []);
  assert.ok(localAi.hasModel(['qwen3:latest'], 'qwen3'));
  assert.ok(!localAi.hasModel(['qwen3:8b'], 'qwen3:4b-instruct'));
});

test('Ollama model status tolerates malformed entries and uses the selected loopback endpoint', async () => {
  const seen = [];
  const result = await localAi.ollamaStatus(async (url) => {
    seen.push(url);
    return { ok: true, json: async () => url.endsWith('/api/version') ? { version: 'test' } :
      { models: [null, {}, { name: 123 }, { model: 'qwen3:4b-instruct' }] } };
  }, 'http://localhost:11434');
  assert.deepStrictEqual(seen, ['http://localhost:11434/api/version', 'http://localhost:11434/api/tags']);
  assert.strictEqual(result.modelsKnown, true);
  assert.deepStrictEqual(result.models, ['qwen3:4b-instruct']);
  assert.strictEqual(localAi.hasModel([null, 123], 'qwen3'), false);
});
