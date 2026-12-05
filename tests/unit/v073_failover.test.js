'use strict';
// v0.7.3 AI backup list: automatic switch to the next AI when one hits its limit (mocked fetch, no network).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const providers = require('../../src/shared/providers');
const F = require('../../src/shared/aiFailover');
const aiConnect = require('../../src/shared/aiConnect');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');

const P = {
  gemini: { id: 'g1', presetId: 'gemini', name: 'Google Gemini', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash' },
  groq: { id: 'q1', presetId: 'groq', name: 'Groq', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  mistral: { id: 'm1', presetId: 'mistral', name: 'Mistral', type: 'openai', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' },
  openrouter: { id: 'o1', presetId: 'openrouter', name: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free' },
  ollama: { id: 'l1', presetId: 'ollama', name: 'Ollama (this PC)', type: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'gemma4:12b' },
};
const KEYS = { g1: 'AQ.gemini-secret-0001', q1: 'gsk_groqsecret0002', m1: 'mistral-secret-0003', o1: 'sk-or-v1-secret0004' };
const host = (u) => (/googleapis/.test(u) ? 'g1' : /groq/.test(u) ? 'q1' : /mistral/.test(u) ? 'm1' : /openrouter/.test(u) ? 'o1' : /11434/.test(u) ? 'l1' : '?');

/** fetch mock: script maps provider id -> array of responses (or a function) */
function mockFetch(script, log) {
  return async (url, init) => {
    const id = host(url); const h = init.headers || {};
    log.push({ id, url, auth: h.authorization || h['x-goog-api-key'] || h['x-api-key'] || null, body: init.body });
    const q = script[id]; const r = typeof q === 'function' ? q() : (Array.isArray(q) ? (q.length > 1 ? q.shift() : q[0]) : q);
    if (!r) throw new Error('unexpected call ' + id);
    if (r.throw) throw r.throw;
    const headers = new Map(Object.entries(r.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { ok: r.status >= 200 && r.status < 300, status: r.status, headers: { get: (k) => headers.get(k.toLowerCase()) ?? null }, text: async () => JSON.stringify(r.json || {}) };
  };
}
const okFor = (id, text) => ({ status: 200, json: id === 'g1' ? { candidates: [{ content: { parts: [{ text }] } }] } : id === 'l1' ? { message: { content: text } } : { choices: [{ message: { content: text } }] } });

function setup({ provs = [P.gemini, P.groq, P.mistral, P.openrouter, P.ollama], script, t0 = Date.parse('2026-10-26T10:00:00+05:30'), settings = {} } = {}) {
  let s = { providers: provs.map((p) => ({ ...p })), activeProviderId: null, shareProfileWithCloud: false, ...settings };
  let clock = t0; let saved = null; const switches = []; const log = [];
  const fetch = mockFetch(script || {}, log);
  const r = F.createFailover({
    getSettings: () => JSON.parse(JSON.stringify(s)), saveSettings: (x) => { s = JSON.parse(JSON.stringify(x)); }, getKey: (id) => KEYS[id] || null,
    isLocal: providers.isLocalProvider, chatImpl: (p, key, m, o) => providers.chat(p, key, m, { ...o, fetch }),
    loadState: () => (saved ? JSON.parse(saved) : {}), saveState: (st) => { saved = JSON.stringify(st); },
    onSwitch: (n) => switches.push(n), now: () => clock,
  });
  return { r, log, switches, settings: () => s, saved: () => saved, tick: (ms) => { clock += ms; }, now: () => clock };
}
const MSG = [{ role: 'user', content: 'hi' }];

test('backup list: default order Gemini, Groq, Mistral, OpenRouter, then local AI last; old single config keeps working', () => {
  const { r, settings } = setup({ provs: [P.ollama, P.openrouter, P.groq, P.mistral, P.gemini] });
  assert.deepStrictEqual(r.config().order, ['m1', 'g1', 'q1', 'o1', 'l1'].sort((a, b) => ['g1', 'q1', 'm1', 'o1', 'l1'].indexOf(a) - ['g1', 'q1', 'm1', 'o1', 'l1'].indexOf(b)));
  assert.strictEqual(settings().activeProviderId, 'g1');
  // migration: an existing active AI stays first
  const m = setup({ provs: [P.ollama, P.groq], settings: { activeProviderId: 'l1' } });
  assert.deepStrictEqual(m.r.config().order, ['l1', 'q1']);
  // a newly added AI is slotted in by default rank
  const n = setup({ provs: [P.ollama] }); n.r.config();
  const s2 = n.settings(); s2.providers.push({ ...P.gemini }); n.r.saveConfig({}); // re-read
  assert.deepStrictEqual(n.r.config().order, ['g1', 'l1']);
});

test('failover: 429 on Gemini switches to Groq, honours Retry-After and announces the switch', async () => {
  const { r, log, switches, now } = setup({ script: {
    g1: [{ status: 429, headers: { 'Retry-After': '120' }, json: { error: { code: 429, message: 'Resource has been exhausted', status: 'RESOURCE_EXHAUSTED' } } }],
    q1: [okFor('q1', 'hello from groq')],
  } });
  const res = await r.chat(r.current(), MSG, {});
  assert.strictEqual(res.text, 'hello from groq'); assert.strictEqual(res.via.id, 'q1');
  assert.deepStrictEqual(log.map((x) => x.id), ['g1', 'q1']);
  assert.strictEqual(switches.length, 1); assert.strictEqual(switches[0].text, 'Switched from Gemini to Groq: limit reached.');
  const row = r.status().rows.find((x) => x.id === 'g1');
  assert.strictEqual(row.state, 'limit'); assert.strictEqual(row.until, now() + 120000); assert.match(row.text, /^Limit reached – retry at \d\d:\d\d$/);
  assert.strictEqual(r.current().id, 'q1');
  // next request goes straight to Groq while Gemini cools down
  log.length = 0; await r.chat(r.current(), MSG, {}); assert.deepStrictEqual(log.map((x) => x.id), ['q1']);
});

test('failover: each AI only ever receives its own key (keys never cross providers)', async () => {
  const { r, log } = setup({ script: { g1: [{ status: 503, json: { error: { message: 'overloaded' } } }], q1: [{ status: 429, json: { error: { message: 'Rate limit reached for model in organization on requests per minute (RPM): Limit 30. Please try again in 2s.' } } }], m1: [okFor('m1', 'ok')] } });
  await r.chat(r.current(), MSG, {});
  for (const c of log) { const k = KEYS[c.id]; assert.ok(String(c.auth).includes(k), c.id); for (const [id, other] of Object.entries(KEYS)) if (id !== c.id) assert.ok(!String(c.auth).includes(other) && !String(c.body).includes(other)); }
  assert.ok(!log.find((c) => c.id === 'g1').auth.startsWith('Bearer'), 'Gemini uses x-goog-api-key only');
});

test('cooldown hints: Gemini retryDelay, Groq x-ratelimit-reset-*, OpenRouter X-RateLimit-Reset, message text, exponential default', () => {
  const now = 1_800_000_000_000;
  const gem = { status: 429, message: 'HTTP 429', body: JSON.stringify({ error: { details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '37s' }] } }) };
  assert.strictEqual(F.resetTimeFrom(gem, now), now + 37000);
  assert.strictEqual(F.resetTimeFrom({ status: 429, message: 'tokens per minute', headers: { 'x-ratelimit-reset-requests': '2m59.56s', 'x-ratelimit-reset-tokens': '7.66s' } }, now), now + 7660);
  assert.strictEqual(F.resetTimeFrom({ status: 429, message: 'x', headers: { 'x-ratelimit-reset': String(now + 90000) } }, now), now + 90000);
  assert.strictEqual(F.resetTimeFrom({ status: 429, message: 'x', body: JSON.stringify({ error: { metadata: { headers: { 'X-RateLimit-Reset': String(now + 5000) } } } }) }, now), now + 5000);
  assert.strictEqual(F.resetTimeFrom({ status: 429, message: 'Please try again in 1m26.4s.' }, now), now + 86400);
  assert.strictEqual(F.resetTimeFrom({ status: 429, headers: { 'retry-after': new Date(now + 30000).toUTCString() } }, now), now + 30000);
  const c1 = F.classify({ status: 429, message: 'HTTP 429: slow down' }, P.mistral, { now, fails: 0 }); assert.strictEqual(c1.until, now + 60000);
  const c2 = F.classify({ status: 429, message: 'HTTP 429: slow down' }, P.mistral, { now, fails: 2 }); assert.strictEqual(c2.until, now + 240000);
  const c3 = F.classify({ status: 500, message: 'HTTP 500' }, P.mistral, { now }); assert.strictEqual(c3.kind, 'error');
  const c4 = F.classify({ status: 0, message: 'fetch failed' }, P.mistral, { now }); assert.strictEqual(c4.kind, 'error');
  assert.strictEqual(F.classify({ status: 0, timeout: true, message: 'timeout' }, P.mistral, { now }).kind, 'error');
  assert.strictEqual(F.classify({ status: 402, message: 'HTTP 402: Insufficient credits' }, P.openrouter, { now }).kind, 'limit');
});

test('daily quota: cools down until the next local midnight (Gemini: midnight Pacific) unless a reset time is given', () => {
  const now = new Date(2026, 9, 26, 15, 0, 0).getTime();
  const d = F.classify({ status: 429, message: 'HTTP 429: Rate limit reached on requests per day (RPD)' }, P.groq, { now });
  assert.ok(d.daily); assert.strictEqual(d.until, new Date(2026, 9, 27, 0, 0, 0).getTime());
  const d2 = F.classify({ status: 429, message: 'HTTP 429: requests per day (RPD). Please try again in 3m0s.' }, P.groq, { now }); assert.strictEqual(d2.until, now + 180000);
  const gd = F.classify({ status: 429, message: 'HTTP 429: Quota exceeded for metric: generate_content_free_tier_requests, limit: 250, model: gemini-2.5-flash', body: JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '20s' }] } }) }, P.gemini, { now });
  assert.ok(gd.daily); assert.strictEqual(gd.until, F.nextPacificMidnight(now)); assert.ok(gd.until > now + 3600e3);
});

test('401 / 403: "Key problem", skipped until the user tests it again', async () => {
  const { r, log } = setup({ script: { g1: [{ status: 401, json: { error: { message: 'API keys are not supported by this API', status: 'UNAUTHENTICATED' } } }], q1: [okFor('q1', 'ok')] } });
  await r.chat(r.current(), MSG, {});
  const row = () => r.status().rows.find((x) => x.id === 'g1');
  assert.strictEqual(row().state, 'key'); assert.match(row().text, /Key problem/);
  log.length = 0; await r.chat(r.current(), MSG, {}); assert.deepStrictEqual(log.map((x) => x.id), ['q1']);
  r.markOk('g1'); assert.strictEqual(row().state, 'ok'); // a passing Test clears it
  assert.strictEqual(F.classify({ status: 403, message: 'HTTP 403: Method doesn\'t allow unregistered callers' }, P.gemini).kind, 'key');
  assert.strictEqual(F.classify({ status: 400, message: 'HTTP 400: API key not valid. Please pass a valid API key.', body: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}' }, P.gemini).kind, 'key');
});

test('400 content errors: the next AI is tried at most once', async () => {
  const bad = { status: 400, json: { error: { message: 'Invalid request: messages too long' } } };
  const { r, log } = setup({ script: { g1: [bad], q1: [bad], m1: [okFor('m1', 'never')] } });
  await assert.rejects(r.chat(r.current(), MSG, {}), /HTTP 400/);
  assert.deepStrictEqual(log.map((x) => x.id), ['g1', 'q1']);
  assert.strictEqual(r.status().rows.find((x) => x.id === 'g1').state, 'untested', 'content errors do not cool an AI down');
});

test('streaming: a failure before the first token just switches; with resume:false a failure after a token is never replayed', async () => {
  const toks = [];
  let calls = [];
  const mk = (failAfterToken) => F.createFailover({
    getSettings: () => ({ providers: [P.gemini, P.groq], shareProfileWithCloud: false }), saveSettings: () => {}, getKey: (id) => KEYS[id], isLocal: providers.isLocalProvider,
    chatImpl: async (p, key, m, o) => { calls.push(p.id); if (p.id === 'g1') { if (failAfterToken) o.onToken('Hel'); throw Object.assign(new Error('HTTP 503: overloaded'), { status: 503 }); } o.onToken('ok'); return { text: 'ok' }; },
  });
  const a = await mk(false).chat(null, MSG, { onToken: (t) => toks.push(t) });
  assert.strictEqual(a.via.id, 'q1'); assert.deepStrictEqual(calls, ['g1', 'q1']);
  calls = []; toks.length = 0;
  await assert.rejects(mk(true).chat(null, MSG, { onToken: (t) => toks.push(t), resume: false }), (e) => e.noSwitch === true && /503/.test(e.message));
  assert.deepStrictEqual(calls, ['g1']); assert.deepStrictEqual(toks, ['Hel']);
});

test('tool calling: tools are translated per adapter (Gemini functionDeclarations → OpenAI tools on Groq)', async () => {
  const { r, log } = setup({ script: { g1: [{ status: 429, json: { error: { message: 'quota' } } }], q1: [{ status: 200, json: { choices: [{ message: { content: '', tool_calls: [{ function: { name: 'get_profile', arguments: '{}' } }] } }] } }] } });
  const res = await r.chat(r.current(), MSG, { tools: true });
  const gb = JSON.parse(log[0].body); const qb = JSON.parse(log[1].body);
  assert.ok(gb.tools && gb.tools[0].functionDeclarations); assert.ok(Array.isArray(qb.tools) && qb.tools[0].type === 'function');
  assert.deepStrictEqual(res.toolCalls.map((t) => t.name), ['get_profile']);
});

test('all AIs busy: one clear error that lists when each comes back; local AI is the last fallback', async () => {
  const lim = (s) => ({ status: 429, headers: { 'retry-after': String(s) }, json: { error: { message: 'rate limit' } } });
  const { r, log } = setup({ script: { g1: [lim(60)], q1: [lim(120)], m1: [lim(180)], o1: [{ status: 401, json: { error: { message: 'No auth credentials found' } } }], l1: [okFor('l1', 'local answer')] } });
  const res = await r.chat(r.current(), MSG, {});
  assert.deepStrictEqual(log.map((x) => x.id), ['g1', 'q1', 'm1', 'o1', 'l1']); assert.strictEqual(res.text, 'local answer'); assert.strictEqual(res.via.local, true);
  // now without a local AI
  const b = setup({ provs: [P.gemini, P.groq, P.openrouter], script: { g1: [lim(60)], q1: [lim(600)], o1: [{ status: 401, json: { error: { message: 'bad key' } } }] } });
  await assert.rejects(b.r.chat(b.r.current(), MSG, {}), (e) => {
    assert.strictEqual(e.code, 'AI_ALL_BUSY');
    assert.match(e.message, /None of your AIs can answer right now/);
    assert.match(e.message, /Gemini: limit reached – back at \d\d:\d\d/); assert.match(e.message, /Groq: limit reached – back at \d\d:\d\d/);
    assert.match(e.message, /OpenRouter: key problem/);
    assert.ok(!/AQ\.|gsk_|sk-or/.test(e.message)); return true;
  });
  // further calls do not hit the network until a cooldown ends
  b.log.length = 0; await assert.rejects(b.r.chat(b.r.current(), MSG, {}), /back at/); assert.strictEqual(b.log.length, 0);
  b.tick(61000); b.log.length = 0;
  // Gemini is back: it is tried again (and a "back" notice would be shown on success)
  await assert.rejects(b.r.chat(b.r.current(), MSG, {})); assert.deepStrictEqual(b.log.map((x) => x.id), ['g1']);
});

test('privacy: a request prepared for a local AI never fails over to a cloud AI', async () => {
  const { r, log } = setup({ provs: [P.ollama, P.groq], settings: { activeProviderId: 'l1' }, script: { l1: [{ status: 0, throw: new Error('connect ECONNREFUSED') }], q1: [okFor('q1', 'cloud')] } });
  await assert.rejects(r.chat(r.current(), MSG, {}));
  assert.deepStrictEqual(log.map((x) => x.id), ['l1']);
  log.length = 0; r.reset('l1');
  const res = await r.chat(r.current(), MSG, { public: true }); // market data only: any AI may answer
  assert.strictEqual(res.via.id, 'q1');
});

test('cooldowns persist across restarts (saved without keys) and off / order / spread are respected', async () => {
  const a = setup({ script: { g1: [{ status: 429, headers: { 'retry-after': '300' }, json: { error: { message: 'quota' } } }], q1: [okFor('q1', 'ok')], m1: [okFor('m1', 'ok')] } });
  await a.r.chat(a.r.current(), MSG, {});
  const persisted = a.saved(); assert.ok(persisted.includes('"g1"')); for (const k of Object.values(KEYS)) assert.ok(!persisted.includes(k));
  const b = F.createFailover({ getSettings: () => a.settings(), saveSettings: () => {}, getKey: (id) => KEYS[id], isLocal: providers.isLocalProvider, chatImpl: async () => ({ text: '' }), loadState: () => JSON.parse(persisted), now: () => a.now() + 1000 });
  assert.strictEqual(b.current().id, 'q1'); assert.strictEqual(b.status().rows[0].state, 'limit');
  // off + reorder
  a.r.setEnabled('q1', false); assert.strictEqual(a.r.current().id, 'm1'); a.r.move('m1', 1); assert.strictEqual(a.r.config().order[3], 'm1');
  // spread usage round-robins across cloud AIs
  const s = setup({ provs: [P.groq, P.mistral, P.ollama], script: { q1: [okFor('q1', 'a')], m1: [okFor('m1', 'b')] } });
  s.r.saveConfig({ spread: true });
  const used = []; for (let i = 0; i < 4; i++) used.push((await s.r.chat(s.r.current(), MSG, {})).via.id);
  assert.deepStrictEqual(used, ['q1', 'm1', 'q1', 'm1']);
});

test('user Stop aborts: no failover', async () => {
  const ctrl = new AbortController(); ctrl.abort(new Error('stopped'));
  const { r, log } = setup({ script: { g1: [{ throw: new Error('stopped') }], q1: [okFor('q1', 'x')] } });
  await assert.rejects(r.chat(r.current(), MSG, { signal: ctrl.signal }));
  assert.deepStrictEqual(log.map((x) => x.id), ['g1']);
});

test('Gemini: 2026 auth-key change explained in plain words; keys cleaned and redacted', () => {
  const gp = P.gemini;
  assert.match(aiConnect.explainError(new Error('HTTP 403: API_KEY_SERVICE_BLOCKED'), gp), /restricted to the Gemini API[\s\S]*Restrict to Gemini API only/);
  assert.match(aiConnect.explainError(new Error('HTTP 401: Request had invalid authentication credentials. ACCESS_TOKEN_TYPE_UNSUPPORTED'), gp), /AQ\./);
  assert.match(aiConnect.explainError(new Error('HTTP 400: API key not valid. Please pass a valid API key.'), gp), /not valid/);
  assert.ok(!aiConnect.explainError(new Error('HTTP 418: AQ.Ab8RN6Lsecretsecret'), gp).includes('secretsecret'));
  assert.strictEqual(providers.cleanKey(' "AQ.Ab8RN6L-abc_def"\n'), 'AQ.Ab8RN6L-abc_def');
  assert.strictEqual(providers.cleanKey('Bearer gsk_abc123'), 'gsk_abc123');
  assert.ok(!F.redact('HTTP 401 for key AQ.Ab8RN6Lsecretsecret and gsk_abcdefghijkl').includes('secret'));
});

test('wiring: every main-process AI call goes through the backup list; new channels are allow-listed; trading safety untouched', () => {
  const main = read('src/main/main.js'); const pre = read('src/preload/ui-preload.js');
  const direct = main.split('\n').filter((l) => /providers\.chat\(/.test(l));
  for (const l of direct) assert.match(l, /chatImpl: \(p, key, msgs, opts\) => (\{ aiMode\.assert\('AI request'\);.*)?providers\.chat|Reply with the single word: OK/, l.trim().slice(0, 100)); // only the router itself and the one-AI Test
  for (const ch of ['aiBackup:status', 'aiBackup:save', 'aiBackup:toggle', 'aiBackup:move', 'aiBackup:testAll']) { assert.ok(pre.includes(`'${ch}'`), ch); assert.ok(main.includes(`handle('${ch}'`), ch); }
  assert.ok(pre.slice(pre.indexOf('const EVENTS')).includes("'ai:switched'"));
  assert.match(read('src/preload/trading-preload.js'), /'trd:aiSwitch'/);
  for (const f of ['src/main/captureMain.js', 'src/main/agentHost.js', 'src/main/trading/host.js']) assert.ok(!/providers\.chat\(prov, (ctx\.)?store\.getKey/.test(read(f)), f);
  assert.match(main, /providers: aiProviders/);
  const host = read('src/main/trading/host.js');
  assert.match(host, /You cannot place orders\./); assert.match(host, /You cannot place or confirm orders\./);
});
