'use strict';
// v0.13.0 AI providers: presets/tiers, bulk key paste, streaming adapters, mid-stream failover + resume, per-feature routing (mock HTTP, no real keys).
const test = require('node:test');
const assert = require('node:assert');
const providers = require('../../src/shared/providers');
const K = require('../../src/shared/aiKeys');
const R = require('../../src/shared/aiRouting');
const F = require('../../src/shared/aiFailover');

const preset = (id) => providers.PRESETS.find((p) => p.id === id);
const mk = (id, over = {}) => { const p = preset(id); return { id: over.id || id, presetId: id, name: p.name, type: p.type, baseUrl: p.baseUrl, model: 'm-' + id, jsonMode: !!p.jsonMode, ...over }; };

// ---------- fake HTTP ----------
const enc = new TextEncoder();
/** A streaming Response: `parts` are strings (split anywhere, even mid-line); a part that is an Error is thrown (connection drop). */
function streamRes(parts, { status = 200, headers = {} } = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status < 300, status, headers: { get: (k) => h.get(k.toLowerCase()) ?? null },
    text: async () => parts.filter((x) => typeof x === 'string').join(''),
    body: (async function* () { for (const x of parts) { if (x instanceof Error) throw x; yield enc.encode(x); await new Promise((r) => setImmediate(r)); } })(),
  };
}
const oai = (t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`;
const gem = (t) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}\n\n`;
const ant = (t) => `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } })}\n\n`;

// ---------- presets: official endpoints ----------
test('presets: base URLs, auth and model-list endpoints match the official docs (checked Dec 2026)', () => {
  const want = {
    openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com', gemini: 'https://generativelanguage.googleapis.com',
    xai: 'https://api.x.ai/v1', mistral: 'https://api.mistral.ai/v1', deepseek: 'https://api.deepseek.com', groq: 'https://api.groq.com/openai/v1',
    openrouter: 'https://openrouter.ai/api/v1', cerebras: 'https://api.cerebras.ai/v1', huggingface: 'https://router.huggingface.co/v1',
    ollama: 'http://127.0.0.1:11434', lmstudio: 'http://127.0.0.1:1234/v1',
  };
  for (const [id, url] of Object.entries(want)) assert.strictEqual(preset(id).baseUrl, url, id);
  const tier = { openai: 'paid', anthropic: 'paid', xai: 'paid', deepseek: 'paid', mistral: 'paid', gemini: 'paid', groq: 'free', openrouter: 'free', cerebras: 'free', huggingface: 'paid' };
  for (const [id, t] of Object.entries(tier)) assert.strictEqual(preset(id).tier, t, id);
  assert.ok(/ended its free API plan/.test(preset('mistral').tierNote), 'Mistral free API tier is gone: say so');
});

test('adapters send the documented auth header and list models at the documented path', async () => {
  const seen = [];
  const f = async (url, init) => { seen.push({ url, h: init.headers || {} }); return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ data: [{ id: 'a' }], models: [{ name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] }] }) }; };
  const cases = [['openai', (h) => h.authorization === 'Bearer KEY', 'https://api.openai.com/v1/models'], ['xai', (h) => h.authorization === 'Bearer KEY', 'https://api.x.ai/v1/models'],
    ['mistral', (h) => h.authorization === 'Bearer KEY', 'https://api.mistral.ai/v1/models'], ['deepseek', (h) => h.authorization === 'Bearer KEY', 'https://api.deepseek.com/models'],
    ['groq', (h) => h.authorization === 'Bearer KEY', 'https://api.groq.com/openai/v1/models'], ['cerebras', (h) => h.authorization === 'Bearer KEY', 'https://api.cerebras.ai/v1/models'],
    ['openrouter', (h) => h.authorization === 'Bearer KEY', 'https://openrouter.ai/api/v1/models'], ['huggingface', (h) => h.authorization === 'Bearer KEY', 'https://router.huggingface.co/v1/models'],
    ['anthropic', (h) => h['x-api-key'] === 'KEY' && h['anthropic-version'] === '2023-06-01', 'https://api.anthropic.com/v1/models?limit=100'],
    ['gemini', (h) => h['x-goog-api-key'] === 'KEY', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200']];
  for (const [id, okH, url] of cases) { seen.length = 0; await providers.listModels(mk(id), 'KEY', f); assert.strictEqual(seen[0].url, url, id); assert.ok(okH(seen[0].h), id + ' auth header'); }
  seen.length = 0; await providers.listModels(mk('ollama'), null, f); assert.strictEqual(seen[0].url, 'http://127.0.0.1:11434/api/tags'); assert.ok(!seen[0].h.authorization);
  seen.length = 0; await providers.listModels(mk('lmstudio'), null, f); assert.strictEqual(seen[0].url, 'http://127.0.0.1:1234/v1/models');
});

// ---------- keys ----------
test('keys: provider auto-detect, bulk paste parsing, masking, tiers', () => {
  const d = (k) => K.detectProvider(k).presetId;
  assert.strictEqual(d('sk-ant-api03-abcdefghijklmnop'), 'anthropic'); assert.strictEqual(d('sk-or-v1-0123456789abcdef'), 'openrouter');
  assert.strictEqual(d('gsk_abcdefghijklmnopqrstuvwxyz0123'), 'groq'); assert.strictEqual(d('xai-abcdefghijklmnopqrstuvwxyz'), 'xai');
  assert.strictEqual(d('csk-abcdefghijklmnopqrstuvwxyz'), 'cerebras'); assert.strictEqual(d('hf_abcdefghijklmnopqrstuvwxyzABCD'), 'huggingface');
  assert.strictEqual(d('AIzaSyA-abcdefghijklmnopqrstuvwxyz012345'), 'gemini'); assert.strictEqual(d('AQ.Ab8RN6IabcdefghijklmnOPQR'), 'gemini');
  assert.strictEqual(d('sk-proj-abcdefghijklmnopqrstuvwxyz'), 'openai'); assert.strictEqual(d('sk-0123456789abcdef0123456789abcdef'), 'deepseek');
  assert.strictEqual(d('sk-short'), null); assert.deepStrictEqual(K.detectProvider('sk-short').candidates, ['openai', 'deepseek']);
  assert.strictEqual(d('abcdefghij0123456789ABCDEFGHIJ01'), null); assert.deepStrictEqual(K.detectProvider('abcdefghij0123456789ABCDEFGHIJ01').candidates, ['mistral']);

  const ids = providers.PRESETS.map((p) => p.id);
  const text = ['# my keys', '', 'gsk_aaaaaaaaaaaaaaaaaaaaaaaaaaaa1111', 'gsk_bbbbbbbbbbbbbbbbbbbbbbbbbbbb2222 free', 'groq: gsk_cccccccccccccccccccccccccccc3333',
    'OPENAI_API_KEY="sk-proj-abcdefghijklmnopqrstuvwxyz"', 'gsk_aaaaaaaaaaaaaaaaaaaaaaaaaaaa1111', 'mistral abcdefghij0123456789ABCDEFGHIJ01', 'nonsense', 'sk-ant-api03-zzzzzzzzzzzzzzzzzzzz paid'].join('\r\n');
  const { rows, ignored } = K.parseBulk(text, { presetIds: ids });
  assert.deepStrictEqual(rows.map((r) => r.presetId), ['groq', 'groq', 'groq', 'openai', 'mistral', 'anthropic']);
  assert.strictEqual(rows[1].tier, 'free'); assert.strictEqual(rows[5].tier, 'paid');
  assert.strictEqual(ignored, 2, 'one duplicate and one junk line');
  assert.ok(rows.every((r) => r.masked.includes('••••') && !r.masked.includes(r.key.slice(5, -5))));
  assert.ok(!JSON.stringify(rows.map(K.publicRow)).includes('aaaaaaaaaaaaaaaaaaaa'), 'publicRow strips the raw key');
  assert.strictEqual(K.maskKey('sk-1234567890abcdef'), 'sk-••••cdef'); assert.strictEqual(K.maskKey('short'), '••••••');

  assert.strictEqual(K.tierOf({ presetId: 'groq' }, providers.PRESETS), 'free'); assert.strictEqual(K.tierOf({ presetId: 'groq', tier: 'paid' }, providers.PRESETS), 'paid');
  assert.strictEqual(K.tierOf({ presetId: 'ollama' }, providers.PRESETS), 'local'); assert.strictEqual(K.tierOf({ presetId: 'custom', baseUrl: 'http://127.0.0.1:1/v1' }, providers.PRESETS, providers.isLocalProvider), 'local');
  assert.strictEqual(K.pickDefaultModel('gemini', ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'text-embedding-004', 'gemini-2.5-pro']), 'gemini-2.5-flash');
  assert.strictEqual(K.pickDefaultModel('openrouter', ['a/b', 'x/y:free', 'openrouter/free'], { freeOnly: true }), 'openrouter/free');
  assert.strictEqual(K.pickDefaultModel('groq', ['whisper-large-v3', 'llama-3.3-70b-versatile']), 'llama-3.3-70b-versatile');
});

// ---------- streaming adapters ----------
test('streaming: OpenAI-style, Anthropic, Gemini and Ollama streams are parsed (chunks split mid-line)', async () => {
  const got = async (id, parts, key = 'K') => { const toks = []; const f = async () => streamRes(parts); const r = await providers.chat(mk(id), key, [{ role: 'user', content: 'hi' }], { fetch: f, onToken: (t) => toks.push(t) }); return { r, toks }; };
  let x = await got('groq', ['data: {"choices":[{"delta":{"con', 'tent":"Hel"}}]}\n\n', oai('lo'), 'data: [DONE]\n\n']);
  assert.strictEqual(x.r.text, 'Hello'); assert.deepStrictEqual(x.toks, ['Hel', 'lo']);
  x = await got('anthropic', [ant('Cl'), ant('aude'), 'event: message_stop\ndata: {"type":"message_stop"}\n\n']); assert.strictEqual(x.r.text, 'Claude');
  x = await got('gemini', [gem('Gem'), gem('ini')]); assert.strictEqual(x.r.text, 'Gemini');
  x = await got('ollama', ['{"message":{"content":"Lla"}}\n{"message":{"content":"ma"},"done":false}\n', '{"done":true,"message":{"content":""}}\n']); assert.strictEqual(x.r.text, 'Llama');
  // without onToken the plain request is used (no stream flag)
  let body; const f = async (u, i) => { body = JSON.parse(i.body); return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ choices: [{ message: { content: 'x' } }] }) }; };
  await providers.chat(mk('groq'), 'K', [{ role: 'user', content: 'hi' }], { fetch: f }); assert.ok(!body.stream);
});

test('streaming: an error event or a dropped connection after some text throws a ProviderError that carries the partial text', async () => {
  const run = (parts) => providers.chat(mk('groq'), 'K', [{ role: 'user', content: 'hi' }], { fetch: async () => streamRes(parts), onToken: () => {} });
  await assert.rejects(run([oai('Par'), oai('tial'), `data: ${JSON.stringify({ error: { message: 'Rate limit reached for tokens per minute', type: 'rate_limit_exceeded' } })}\n\n`]), (e) => e.status === 429 && e.partial === 'Partial');
  await assert.rejects(run([oai('Cut'), new Error('terminated')]), (e) => e.status === 0 && e.partial === 'Cut');
  await assert.rejects(providers.chat(mk('anthropic'), 'K', [{ role: 'user', content: 'x' }], { onToken: () => {}, fetch: async () => streamRes([`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })}\n\n`]) }), (e) => e.status === 429 && e.partial === '');
  // HTTP-level 429 before any text keeps its headers for the cooldown logic
  await assert.rejects(providers.chat(mk('groq'), 'K', [{ role: 'user', content: 'x' }], { onToken: () => {}, fetch: async () => streamRes(['{"error":{"message":"slow down"}}'], { status: 429, headers: { 'retry-after': '30' } }) }), (e) => e.status === 429 && e.headers['retry-after'] === '30');
});

// ---------- router: mid-stream failover + resume ----------
function router(provs, impl, { settings = {}, keys, now = () => Date.parse('2026-12-02T10:00:00+05:30') } = {}) {
  let s = { providers: provs, activeProviderId: null, shareProfileWithCloud: false, ...settings }; let saved = null; const notices = [];
  const r = F.createFailover({ getSettings: () => JSON.parse(JSON.stringify(s)), saveSettings: (x) => { s = JSON.parse(JSON.stringify(x)); }, getKey: (id) => (keys ? keys[id] : 'key-' + id), isLocal: providers.isLocalProvider, presets: providers.PRESETS,
    chatImpl: impl, loadState: () => (saved ? JSON.parse(saved) : {}), saveState: (st) => { saved = JSON.stringify(st); }, onSwitch: (n) => notices.push(n), now });
  return { r, notices, set: (x) => { s = { ...s, ...x }; } };
}
const sendLog = [];

test('mid-stream failover: Gemini streams "The answer is " then hits its limit → Groq continues, the user sees one unbroken stream', async () => {
  sendLog.length = 0;
  const g = mk('gemini'); const q = mk('groq');
  const { r, notices } = router([g, q], async (p, key, msgs, o) => {
    sendLog.push({ id: p.id, msgs: JSON.parse(JSON.stringify(msgs)), key });
    if (p.id === 'gemini') { o.onToken('The answer '); o.onToken('is '); throw Object.assign(new Error('HTTP 429: quota exceeded'), { status: 429, body: '{"error":{"status":"RESOURCE_EXHAUSTED"}}' }); }
    o.onToken('42, as computed.'); return { text: '42, as computed.' };
  });
  const toks = [];
  const res = await r.chat(r.current(), [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'What is 6x7?' }], { onToken: (t) => toks.push(t) });
  assert.strictEqual(toks.join(''), 'The answer is 42, as computed.', 'stream is continuous');
  assert.strictEqual(res.text, 'The answer is 42, as computed.'); assert.strictEqual(res.resumed, true); assert.strictEqual(res.via.id, 'groq');
  const second = sendLog[1].msgs;
  assert.strictEqual(second[0].role, 'system'); assert.strictEqual(second[1].content, 'What is 6x7?');
  assert.deepStrictEqual(second[2], { role: 'assistant', content: 'The answer is ' }, 'partial replayed as the AI\'s own turn');
  assert.strictEqual(second[3].role, 'user'); assert.match(second[3].content, /Continue EXACTLY from where it stopped/);
  assert.strictEqual(notices.length, 1); assert.match(notices[0].text, /^Switched from Gemini to Groq: limit reached – continuing where it stopped\.$/); assert.strictEqual(notices[0].resumed, true);
  assert.strictEqual(r.status().rows.find((x) => x.id === 'gemini').state, 'limit');
  assert.deepStrictEqual(r.lastTask().hops.map((h) => [h.id, h.ok]), [['gemini', false], ['groq', true]]);
  // the next request skips the exhausted key until it resets
  sendLog.length = 0;
  await r.chat(null, [{ role: 'user', content: 'again' }], { onToken: () => {} });
  assert.deepStrictEqual(sendLog.map((x) => x.id), ['groq']);
});

test('mid-stream failover: a dropped connection, a key problem and credits all resume on the next key; several hops carry the growing partial', async () => {
  const provs = [mk('groq', { id: 'k1' }), mk('groq', { id: 'k2' }), mk('cerebras', { id: 'k3' })];
  const plan = { k1: () => { throw Object.assign(new Error('socket hang up'), { status: 0 }); }, k2: (o) => { o.onToken('B'); throw Object.assign(new Error('HTTP 402: insufficient_quota'), { status: 402 }); }, k3: (o) => { o.onToken('C'); return { text: 'C' }; } };
  const seen = [];
  const { r, notices } = router(provs, async (p, k, msgs, o) => { seen.push(msgs.length); if (p.id === 'k1') { o.onToken('A'); } return plan[p.id](o); });
  const toks = []; const res = await r.chat(null, [{ role: 'user', content: 'go' }], { onToken: (t) => toks.push(t) });
  assert.strictEqual(res.text, 'ABC'); assert.strictEqual(toks.join(''), 'ABC');
  assert.deepStrictEqual(seen, [1, 3, 3]);
  assert.deepStrictEqual(notices.map((n) => n.text), ['Switched from Groq to Cerebras: out of credits – continuing where it stopped.']);
  assert.strictEqual(r.status().rows.find((x) => x.id === 'k2').state, 'limit'); assert.ok(r.status().rows.find((x) => x.id === 'k2').text.startsWith('Out of credits'));
  // content/moderation failures after text are NOT replayed elsewhere
  const m = router([mk('groq', { id: 'a' }), mk('groq', { id: 'b' })], async (p, k, msgs, o) => { o.onToken('x'); throw Object.assign(new Error('HTTP 400: bad request'), { status: 400 }); });
  await assert.rejects(m.r.chat(null, [{ role: 'user', content: 'go' }], { onToken: () => {} }), (e) => e.noSwitch === true);
});

test('mid-stream failover: when every key is exhausted the error is plain and keeps the partial answer', async () => {
  const { r } = router([mk('groq', { id: 'a' }), mk('openrouter', { id: 'b' })], async (p, k, m, o) => { o.onToken(p.id === 'a' ? 'Half' : ''); throw Object.assign(new Error('HTTP 429: rate limit'), { status: 429 }); });
  await assert.rejects(r.chat(null, [{ role: 'user', content: 'go' }], { onToken: () => {} }), (e) => e.code === 'AI_ALL_BUSY' && e.partial === 'Half' && /kept/.test(e.message));
});

test('resume trims the replay to the next model\'s window and summarises what it dropped', async () => {
  const long = 'x'.repeat(4000);
  const hist = [{ role: 'system', content: 'sys' }]; for (let i = 0; i < 40; i += 1) hist.push({ role: i % 2 ? 'assistant' : 'user', content: `turn ${i} ${long}` });
  hist.push({ role: 'user', content: 'FINAL QUESTION' });
  const small = mk('ollama', { id: 'loc', ctxTokens: 3000 });
  const f = R.fitMessages(hist, 3000 - 1024);
  assert.ok(f.trimmed && f.dropped > 30); assert.ok(f.messages.reduce((n, m) => n + R.estimateTokens(m), 0) <= 3000);
  assert.strictEqual(f.messages[0].role, 'system'); assert.match(f.messages.find((m) => /^Summary of the earlier conversation/.test(m.content)).content, /User: turn \d+/);
  assert.strictEqual(f.messages[f.messages.length - 1].content.startsWith('FINAL QUESTION'), true);
  assert.strictEqual(R.fitMessages([{ role: 'user', content: 'tiny' }], 1000).trimmed, false);
  // through the router: Gemini fails mid-stream, the 3k-token local AI receives a trimmed replay that still ends with partial + continue
  let sent;
  const { r, notices } = router([mk('gemini'), small], async (p, k, msgs, o) => { if (p.id === 'gemini') { o.onToken('Partial…'); throw Object.assign(new Error('HTTP 429: quota'), { status: 429 }); } sent = msgs; o.onToken(' done'); return { text: ' done' }; }, { settings: { shareProfileWithCloud: true } });
  const res = await r.chat(null, hist, { onToken: () => {}, public: true });
  assert.strictEqual(res.text, 'Partial… done'); assert.ok(sent.reduce((n, m) => n + R.estimateTokens(m), 0) <= 3000);
  assert.strictEqual(sent[sent.length - 2].content, 'Partial…'); assert.match(sent[sent.length - 1].content, /Continue EXACTLY/);
  assert.match(notices[0].text, /older messages shortened to fit/);
});

test('several keys for the same provider: each key has its own cooldown; the next key takes over and the exhausted one is skipped until its reset time', async () => {
  let clock = Date.parse('2026-12-02T10:00:00+05:30'); const used = [];
  const provs = [mk('groq', { id: 'groq-a', name: 'Groq (key A)' }), mk('groq', { id: 'groq-b', name: 'Groq (key B)' })];
  const { r } = router(provs, async (p, k) => { used.push(p.id + ':' + k); if (p.id === 'groq-a') throw Object.assign(new Error('HTTP 429: Rate limit reached'), { status: 429, headers: { 'retry-after': '90' } }); return { text: 'ok' }; },
    { keys: { 'groq-a': 'gsk_AAAA', 'groq-b': 'gsk_BBBB' }, now: () => clock });
  await r.chat(null, [{ role: 'user', content: '1' }], {}); assert.deepStrictEqual(used, ['groq-a:gsk_AAAA', 'groq-b:gsk_BBBB'], 'a provider only gets its own key');
  used.length = 0; await r.chat(null, [{ role: 'user', content: '2' }], {}); assert.deepStrictEqual(used, ['groq-b:gsk_BBBB'], 'key A is skipped while cooling down');
  const row = r.status().rows.find((x) => x.id === 'groq-a'); assert.strictEqual(row.state, 'limit'); assert.strictEqual(row.until, clock + 90e3);
  clock += 91e3; used.length = 0; await r.chat(null, [{ role: 'user', content: '3' }], {}); assert.deepStrictEqual(used, ['groq-a:gsk_AAAA', 'groq-b:gsk_BBBB'], 'tried again after the reset time');
});

test('a key never appears in notices, errors or the task state', async () => {
  const secret = 'gsk_SUPERSECRET123456789';
  const { r, notices } = router([mk('groq', { id: 'a' }), mk('openrouter', { id: 'b' })], async (p, k, m, o) => { if (p.id === 'a') { o.onToken('x'); throw Object.assign(new Error(`HTTP 401: Invalid API key ${k}`), { status: 401 }); } return { text: 'y' }; }, { keys: { a: secret, b: 'sk-or-v1-other' } });
  await r.chat(null, [{ role: 'user', content: 'hi' }], { onToken: () => {} });
  assert.ok(!JSON.stringify(notices).includes(secret)); assert.ok(!JSON.stringify(r.lastTask()).includes(secret));
  const st = JSON.stringify(r.status()); assert.ok(!st.includes(secret), 'status rows carry only redacted messages');
});

// ---------- per-feature routing ----------
test('per-feature defaults: Trade AI and Browser AI can use different AIs, models, Free-first / Paid-first order and no-fallback', async () => {
  const provs = [mk('openai', { id: 'oa' }), mk('groq', { id: 'gq' }), mk('ollama', { id: 'ol' }), mk('anthropic', { id: 'an' })];
  const calls = [];
  const { r, set } = router(provs, async (p) => { calls.push(`${p.id}/${p.model}`); throw Object.assign(new Error('HTTP 429: quota'), { status: 429 }); }, { settings: { shareProfileWithCloud: true } });
  const order = (feature) => r.orderFor(feature).list.map((p) => p.id);
  assert.deepStrictEqual(order('trade'), r.config().order, 'default: the backup list');
  set({ aiFeatures: { trade: { providerId: 'an', model: 'claude-x', policy: 'freeFirst' }, browser: { policy: 'freeFirst', fallback: true } } });
  assert.deepStrictEqual(order('trade'), ['an', 'gq', 'ol', 'oa'], 'chosen AI first, then Free/Local, then Paid');
  assert.strictEqual(r.orderFor('trade').list[0].model, 'claude-x', 'model override applies to the chosen AI only');
  assert.deepStrictEqual(order('browser'), ['gq', 'ol', 'oa', 'an']);
  set({ aiFeatures: { browser: { policy: 'paidFirst' } } }); assert.deepStrictEqual(order('browser'), ['oa', 'an', 'gq', 'ol']);
  set({ aiFeatures: { trade: { providerId: 'gq', fallback: false } } }); assert.deepStrictEqual(order('trade'), ['gq']);
  assert.strictEqual(r.current('trade').id, 'gq');
  await assert.rejects(r.chat(null, [{ role: 'user', content: 'x' }], { feature: 'trade', public: true }), /429/);
  assert.deepStrictEqual(calls, ['gq/m-groq'], 'no fallback means exactly one attempt');
  // settings are validated: unknown ids / policies are dropped
  const n = R.normalizeFeatures({ trade: { providerId: 'ghost', model: 'x', policy: 'bogus', fallback: false } }, provs);
  assert.deepStrictEqual(n.trade, { providerId: '', model: '', policy: 'list', fallback: false }); assert.strictEqual(n.browser.policy, 'list');
});

test('pacing: a free key is not used faster than its per-minute cap; the burst moves on to the next key', async () => {
  let clock = Date.parse('2026-12-02T10:00:00+05:30'); const used = [];
  const { r } = router([mk('groq', { id: 'a' }), mk('openrouter', { id: 'b' })], async (p) => { used.push(p.id); return { text: 'ok' }; }, { settings: { aiLimits: { perMinute: 3 } }, now: () => clock });
  for (let i = 0; i < 5; i += 1) await r.chat(null, [{ role: 'user', content: 'x' }], {});
  assert.deepStrictEqual(used, ['a', 'a', 'a', 'b', 'b']);
  clock += 61e3; used.length = 0; await r.chat(null, [{ role: 'user', content: 'x' }], {}); assert.deepStrictEqual(used, ['a']);
});

// ---------- Settings → AI UI wiring (source shape; the GUI itself is not driven here) ----------
test('Settings UI: bulk add, Free/Paid label, masked key + Show + Delete, per-feature defaults all call registered channels and are styled for the HUD theme', () => {
  const fs = require('fs'); const path = require('path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
  const app = read('src/renderer/app.js'); const ui = read('src/preload/ui-preload.js'); const hud = read('src/renderer/theme/hud.css');
  for (const ch of ['providers:bulkAdd', 'providers:revealKey', 'providers:setTier', 'aiFeatures:get', 'aiFeatures:save']) { assert.ok(app.includes(`'${ch}'`), ch + ' used by the UI'); assert.ok(ui.includes(`'${ch}'`), ch + ' allowed in preload'); }
  for (const id of ['ai-bulk-text', 'ai-bulk-add', 'ai-features', 'ai-limit-pm']) assert.ok(app.includes(id), id);
  for (const cls of ['ai-keymask', 'ai-show', 'ai-del', 'ai-tier-sel', 'ai-feat-prov', 'ai-feat-policy', 'ai-feat-fb']) { assert.ok(app.includes(cls), cls); }
  assert.match(app, /keyMask/); assert.match(app, /privateWindow/);
  assert.match(app, /setTimeout\(\(\) => \{ timer = null; out\.textContent = ''/, 'Show hides the key again by itself');
  for (const cls of ['.aichip-free', '.aichip-paid', '.ai-bulk', '.ai-features']) assert.ok(hud.includes(cls), cls + ' styled in hud.css');
  assert.ok(!/localStorage|sessionStorage/.test(app.slice(app.indexOf('function keyShowButton'), app.indexOf('async function connectAiCard'))), 'revealed keys are never stored in the page');
});

test('parallel requests reserve token budgets, report activity, and fall back to the next provider', async () => {
  const first = mk('gemini'); const second = mk('groq');
  let settings = { providers: [first, second], activeProviderId: first.id,
    aiBackup: { order: [first.id, second.id], tokenCaps: { [first.id]: 90 } } };
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const updates = [];
  const router = F.createFailover({
    getSettings: () => structuredClone(settings), saveSettings: (next) => { settings = next; },
    getKey: () => 'test', onActivity: (tasks) => updates.push(tasks),
    chatImpl: async (provider) => {
      if (provider.id === first.id) {
        await wait;
        return { text: 'One', usage: { totalTokenCount: 70 } };
      }
      return { text: 'Two' };
    },
  });
  const message = [{ role: 'user', content: 'Short request' }];
  const pending = router.chat(first, message, { maxTokens: 70 });
  assert.equal((await router.chat(first, message, { maxTokens: 70 })).via.id, second.id);
  release();
  assert.equal((await pending).via.id, first.id);
  assert.deepEqual(router.activity(), []);
  assert.ok(updates.some((tasks) => tasks.length === 2));
  const [a, b] = router.status().rows;
  assert.equal(a.tokens.reported, 70);
  assert.ok(b.tokens.estimated > 0);
  assert.equal((await router.chat(first, message, { maxTokens: 70 })).via.id, second.id);
});

test('adaptive routing prefers faster healthy providers within a tier and respects feature pins', async () => {
  const first = mk('gemini', { tier: 'free' }); const second = mk('groq', { tier: 'free' });
  let at = Date.parse('2026-12-05T10:00:00Z');
  let settings = { providers: [first, second], activeProviderId: first.id,
    aiBackup: { order: [first.id, second.id] }, aiLimits: { perMinute: 500 } };
  const router = F.createFailover({
    getSettings: () => structuredClone(settings), saveSettings: (next) => { settings = next; },
    getKey: () => 'test', presets: providers.PRESETS, now: () => at,
    chatImpl: async (provider) => { at += provider.id === first.id ? 4000 : 250; return { text: 'OK', usage: { total_tokens: 3 } }; },
  });
  const messages = [{ role: 'user', content: 'Test' }];
  await router.chat(first, messages, { feature: 'trade' });
  await router.chat(second, messages, { feature: 'trade' });
  router.saveConfig({ adaptive: true });
  assert.equal((await router.chat(first, messages, { feature: 'trade' })).via.id, second.id);
  settings.aiFeatures = { trade: { providerId: first.id } };
  assert.equal((await router.chat(first, messages, { feature: 'trade' })).via.id, first.id);
});
