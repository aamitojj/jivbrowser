'use strict';
/**
 * Pluggable LLM provider layer. One small adapter per wire protocol:
 *   openai    - OpenAI Chat Completions and every OpenAI-compatible server
 *               (OpenAI, Groq, Mistral, OpenRouter, xAI, DeepSeek, Together, LM Studio, Jan,
 *                GPT4All, LocalAI, llama.cpp server, vLLM, KoboldCpp, text-generation-webui ...)
 *   azure     - Azure OpenAI (deployment URL + api-key header)
 *   anthropic - Anthropic Messages API
 *   gemini    - Google Gemini generateContent
 *   ollama    - Ollama native API (/api/chat, /api/tags)
 *   mock      - deterministic offline provider used for tests / demo (no network)
 * API keys are passed in by the caller (main process reads them from the OS-encrypted store);
 * nothing here persists or logs keys.
 */

const PRESETS = [
  // local / open-source
  { id: 'ollama', name: 'Ollama (local)', type: 'ollama', baseUrl: 'http://127.0.0.1:11434', local: true, needsKey: false },
  { id: 'lmstudio', name: 'LM Studio (local)', type: 'openai', baseUrl: 'http://127.0.0.1:1234/v1', local: true, needsKey: false },
  { id: 'jan', name: 'Jan (local)', type: 'openai', baseUrl: 'http://127.0.0.1:1337/v1', local: true, needsKey: false },
  { id: 'gpt4all', name: 'GPT4All (local)', type: 'openai', baseUrl: 'http://127.0.0.1:4891/v1', local: true, needsKey: false },
  { id: 'localai', name: 'LocalAI (local)', type: 'openai', baseUrl: 'http://127.0.0.1:8080/v1', local: true, needsKey: false },
  { id: 'llamacpp', name: 'llama.cpp server (local)', type: 'openai', baseUrl: 'http://127.0.0.1:8080/v1', local: true, needsKey: false },
  { id: 'vllm', name: 'vLLM (local)', type: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', local: true, needsKey: false },
  { id: 'koboldcpp', name: 'KoboldCpp (local)', type: 'openai', baseUrl: 'http://127.0.0.1:5001/v1', local: true, needsKey: false },
  { id: 'textgen', name: 'text-generation-webui (local)', type: 'openai', baseUrl: 'http://127.0.0.1:5000/v1', local: true, needsKey: false },
  // paid / cloud. `tier` is the suggested Free / Paid label (the user can change it per saved key).
  // Endpoints, auth headers and model-list URLs below were checked against each provider's official docs in Dec 2026 (see CHANGELOG 0.13.0).
  { id: 'openai', name: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', needsKey: true, jsonMode: true, tier: 'paid' },
  { id: 'anthropic', name: 'Anthropic (Claude)', type: 'anthropic', baseUrl: 'https://api.anthropic.com', needsKey: true, tier: 'paid' },
  { id: 'gemini', name: 'Google Gemini', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', needsKey: true, jsonMode: true, tier: 'paid', tierNote: 'A key from Google AI Studio works on the free tier (limited models and rates) until billing is switched on for its project.' },
  { id: 'mistral', name: 'Mistral', type: 'openai', baseUrl: 'https://api.mistral.ai/v1', needsKey: true, jsonMode: true, tier: 'paid', tierNote: 'Mistral ended its free API plan: keys on the Free plan answer HTTP 402 until pay-as-you-go is enabled.' },
  { id: 'groq', name: 'Groq', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true, jsonMode: true, tier: 'free' },
  { id: 'openrouter', name: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true, tier: 'free', tierNote: 'Models whose id ends in ":free" (or the model "openrouter/free") cost nothing; about 50 requests/day, 1000/day after buying $10 of credit.' },
  { id: 'xai', name: 'xAI (Grok)', type: 'openai', baseUrl: 'https://api.x.ai/v1', needsKey: true, jsonMode: true, tier: 'paid' },
  { id: 'deepseek', name: 'DeepSeek', type: 'openai', baseUrl: 'https://api.deepseek.com', needsKey: true, jsonMode: true, tier: 'paid' },
  { id: 'cerebras', name: 'Cerebras', type: 'openai', baseUrl: 'https://api.cerebras.ai/v1', needsKey: true, jsonMode: true, tier: 'free', tierNote: 'Cerebras gives $5 of trial credit that expires after 30 days, then pay-as-you-go (no permanent free tier).' },
  { id: 'huggingface', name: 'Hugging Face Inference', type: 'openai', baseUrl: 'https://router.huggingface.co/v1', needsKey: true, tier: 'paid', tierNote: 'Free Hugging Face accounts must buy credits to use Inference Providers; PRO accounts include monthly credits.' },
  { id: 'together', name: 'Together AI', type: 'openai', baseUrl: 'https://api.together.xyz/v1', needsKey: true, tier: 'paid' },
  { id: 'azure', name: 'Azure OpenAI', type: 'azure', baseUrl: 'https://YOUR-RESOURCE.openai.azure.com', apiVersion: '2024-10-21', needsKey: true, jsonMode: true, tier: 'paid' },
  { id: 'custom', name: 'Custom OpenAI-compatible', type: 'openai', baseUrl: 'http://127.0.0.1:8080/v1', needsKey: false, tier: 'paid' },
  { id: 'mock', name: 'Mock (offline demo, no AI)', type: 'mock', baseUrl: '', local: true, needsKey: false },
];
// v0.7.2: every cloud preset carries its official 'Get API key' page.
for (const p of PRESETS) p.keyUrl = require('./aiConnect').keyPageFor(p.id);

function trimSlash(u) { return String(u || '').replace(/\/+$/, ''); }

function isLocalUrl(u) {
  try {
    const h = new URL(u).hostname;
    return h === 'localhost' || h === '::1' || h === '[::1]' || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  } catch { return false; }
}
function isLocalProvider(p) { return p.type === 'mock' || isLocalUrl(p.baseUrl); }

class ProviderError extends Error {
  constructor(msg, status, body, headers) { super(msg); this.status = status; this.body = body; this.headers = headers || {}; }
}
// v0.7.3: only rate-limit timing headers are kept on errors (for the AI backup list's cooldowns). Never auth headers.
const RATE_HEADERS = ['retry-after', 'ratelimit-reset', 'x-ratelimit-reset', 'x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens', 'x-ratelimit-remaining-requests', 'x-ratelimit-remaining-tokens', 'anthropic-ratelimit-requests-reset', 'anthropic-ratelimit-tokens-reset'];
function rateHeaders(h) {
  const out = {}; if (!h) return out;
  for (const k of RATE_HEADERS) { let v = null; try { v = typeof h.get === 'function' ? h.get(k) : (h[k] ?? h[k.toLowerCase()]); } catch { v = null; } if (v != null && v !== '') out[k] = String(v).slice(0, 80); }
  return out;
}

async function httpJson(fetchImpl, url, { method = 'GET', headers = {}, body, timeoutMs = 120000, signal } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(signal.reason), { once: true });
  try {
    const res = await fetchImpl(url, {
      method, signal: ctrl.signal,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json; try { json = text ? JSON.parse(text) : {}; } catch { json = null; }
    if (!res.ok) {
      const msg = (json && (json.error?.message || json.error || json.message)) || text.slice(0, 300);
      throw new ProviderError(`HTTP ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`, res.status, text.slice(0, 2000), rateHeaders(res.headers));
    }
    if (json === null) throw new ProviderError('Response was not JSON', res.status, text.slice(0, 2000));
    return json;
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    const pe = new ProviderError(`${url.replace(/key=[^&]+/, 'key=***')}: ${e.cause?.code || e.message}`, 0);
    if (signal && signal.aborted) pe.aborted = true; else if (/timeout/i.test(String(e.message || '')) || (e.name === 'AbortError' && !signal?.aborted)) pe.timeout = true;
    throw pe;
  } finally { clearTimeout(t); }
}

function splitSystem(messages) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const rest = messages.filter((m) => m.role !== 'system');
  return { system, rest };
}

// Vision: a user message may carry `images: [base64 PNG/JPEG]`. Each adapter converts it to its own format.
const mime = (b64) => (String(b64).startsWith('/9j/') ? 'image/jpeg' : 'image/png');
function oaMessages(messages) {
  return messages.map((m) => (m.images && m.images.length
    ? { role: m.role, content: [{ type: 'text', text: m.content }, ...m.images.map((b) => ({ type: 'image_url', image_url: { url: `data:${mime(b)};base64,${b}` } }))] }
    : { role: m.role, content: m.content }));
}

function oaToolCalls(msg) {
  const calls = (msg && msg.tool_calls) || [];
  return calls.map((c) => { const fn = c.function || {}; let args = fn.arguments; if (typeof args === 'string') { try { args = JSON.parse(args || '{}'); } catch { args = {}; } } return { name: fn.name, args: args || {} }; }).filter((c) => c.name);
}

const adapters = {
  async openai(p, key, messages, opts, f) {
    messages = oaMessages(messages);
    const body = { model: p.model, messages, temperature: opts.temperature ?? 0.1 };
    if (opts.json && p.jsonMode) body.response_format = { type: 'json_object' };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    if (opts.tools) { body.tools = require('./agentTools').toOpenAI(); body.tool_choice = 'auto'; delete body.response_format; }
    const headers = key ? { authorization: `Bearer ${key}` } : {};
    if (p.id === 'openrouter') { headers['HTTP-Referer'] = 'https://localhost/jiv-browser'; headers['X-Title'] = 'Jiv Browser'; }
    const j = await httpJson(f, `${trimSlash(p.baseUrl)}/chat/completions`, { method: 'POST', headers, body, timeoutMs: opts.timeoutMs, signal: opts.signal });
    return { text: j.choices?.[0]?.message?.content ?? '', usage: j.usage, toolCalls: oaToolCalls(j.choices?.[0]?.message) };
  },
  async azure(p, key, messages, opts, f) {
    const url = `${trimSlash(p.baseUrl)}/openai/deployments/${encodeURIComponent(p.deployment || p.model)}/chat/completions?api-version=${encodeURIComponent(p.apiVersion || '2024-10-21')}`;
    const body = { messages: oaMessages(messages), temperature: opts.temperature ?? 0.1 };
    if (opts.json && p.jsonMode) body.response_format = { type: 'json_object' };
    if (opts.tools) { body.tools = require('./agentTools').toOpenAI(); body.tool_choice = 'auto'; delete body.response_format; }
    const j = await httpJson(f, url, { method: 'POST', headers: { 'api-key': key || '' }, body, timeoutMs: opts.timeoutMs, signal: opts.signal });
    return { text: j.choices?.[0]?.message?.content ?? '', usage: j.usage, toolCalls: oaToolCalls(j.choices?.[0]?.message) };
  },
  async anthropic(p, key, messages, opts, f) {
    const { system, rest } = splitSystem(messages);
    const body = { model: p.model, max_tokens: opts.maxTokens || 4096, temperature: opts.temperature ?? 0.1, system: system || undefined,
      messages: rest.map((m) => (m.images && m.images.length ? { role: m.role, content: [...m.images.map((b) => ({ type: 'image', source: { type: 'base64', media_type: mime(b), data: b } })), { type: 'text', text: m.content }] } : { role: m.role, content: m.content })) };
    if (opts.tools) body.tools = require('./agentTools').toAnthropic();
    const j = await httpJson(f, `${trimSlash(p.baseUrl)}/v1/messages`, {
      method: 'POST', headers: { 'x-api-key': key || '', 'anthropic-version': '2023-06-01' }, body, timeoutMs: opts.timeoutMs, signal: opts.signal,
    });
    return { text: (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join(''), usage: j.usage, toolCalls: (j.content || []).filter((c) => c.type === 'tool_use').map((c) => ({ name: c.name, args: c.input || {} })) };
  },
  async gemini(p, key, messages, opts, f) {
    const { system, rest } = splitSystem(messages);
    const body = {
      contents: rest.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }, ...(m.images || []).map((b) => ({ inline_data: { mime_type: mime(b), data: b } }))] })),
      generationConfig: { temperature: opts.temperature ?? 0.1, ...(opts.json ? { responseMimeType: 'application/json' } : {}) },
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (opts.tools) { body.tools = require('./agentTools').toGemini(); delete body.generationConfig.responseMimeType; }
    const model = String(p.model || '').replace(/^models\//, '');
    const j = await httpJson(f, `${trimSlash(p.baseUrl)}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', headers: { 'x-goog-api-key': key || '' }, body, timeoutMs: opts.timeoutMs, signal: opts.signal,
    });
    const parts = j.candidates?.[0]?.content?.parts || [];
    return { text: parts.map((x) => x.text || '').join(''), usage: j.usageMetadata, toolCalls: parts.filter((x) => x.functionCall).map((x) => ({ name: x.functionCall.name, args: x.functionCall.args || {} })) };
  },
  async ollama(p, key, messages, opts, f) {
    const body = { model: p.model, messages: messages.map((m) => (m.images && m.images.length ? { role: m.role, content: m.content, images: m.images } : { role: m.role, content: m.content })), stream: false, options: { temperature: opts.temperature ?? 0.1 } };
    if (opts.json) body.format = 'json';
    if (opts.tools) { body.tools = require('./agentTools').toOpenAI(); delete body.format; }
    const j = await httpJson(f, `${trimSlash(p.baseUrl)}/api/chat`, { method: 'POST', headers: key ? { authorization: `Bearer ${key}` } : {}, body, timeoutMs: opts.timeoutMs, signal: opts.signal });
    return { text: j.message?.content ?? '', usage: { prompt_tokens: j.prompt_eval_count, completion_tokens: j.eval_count }, toolCalls: oaToolCalls(j.message) };
  },
  async mock(p, key, messages, opts) {
    // Offline deterministic behaviour: fill tasks are answered by the heuristic matcher,
    // chat questions get a canned answer that quotes the knowledge-base context.
    const { heuristicPlan } = require('./matcher');
    if (opts.task && opts.task.kind === 'fill') {
      const plan = heuristicPlan(opts.task.fields, opts.task.profileForMock || {}).map((x) => ({
        fid: x.fid, profileKey: x.key, value: opts.task.valuesShared ? x.value : undefined, confidence: 0.9, reason: 'mock: label match',
      }));
      return { text: JSON.stringify({ fills: plan, questions: [], notes: 'Mock provider: heuristic matching only.' }) };
    }
    if (opts.task && opts.task.kind === 'normalize') {
      const { proposeFromFile } = require('./importer');
      const r = proposeFromFile(opts.task.file || {});
      return { text: JSON.stringify({ fields: r.proposals.map((x) => ({ key: x.key, value: x.value, evidence: 'mock: heuristic' })) }) };
    }
    if (opts.task && opts.task.kind === 'agent') return require('./mockAgent').next(messages);
    if (opts.task && opts.task.kind === 'analyze') {
      const a = opts.task.analysis || {};
      return { text: `(Mock AI) Summary: ${a.summary || 'no capture'} ${a.errors && a.errors.length ? 'Fix first: ' + a.errors.map((e) => e.text).join(' ') : 'No blocking problems found.'}` };
    }
    const last = [...messages].reverse().find((m) => m.role === 'user');
    const content = String(last?.content || '');
    const userMsg = (/USER MESSAGE: ([\s\S]*)$/.exec(content) || ['', content.split('\n').pop()])[1].slice(0, 200);
    if (/<untrusted source="file:/.test(content)) {
      const files = [...content.matchAll(/<untrusted source="file:([^"]+)">\n?([\s\S]*?)<\/untrusted>/g)];
      return { text: `(Mock AI) I read ${files.length} attached file(s): ${files.map((f) => `**${f[1]}** (${f[2].length} chars, starts: "${f[2].trim().split('\n')[0].slice(0, 60)}")`).join('; ')}. You asked: "${userMsg}". Connect a real AI in Settings for a real summary.` };
    }
    if (/UPDATE STATUS:/.test(content) && /update|upgrade|new version/i.test(userMsg)) {
      return { text: '(Mock AI) I can check for a new version of Jiv Browser. Nothing is installed without your confirmation.\n```actions\n[{"type":"check_update"}]\n```' };
    }
    if (last && last.images && last.images.length) return { text: `(Mock AI) I received a screenshot (${last.images.length} image). A vision model would describe the page here.` };
    return { text: `(Mock AI) I received your message: "${String(last?.content || '').split('\n').pop().slice(0, 200)}". Connect a real AI in Settings for real answers.` };
  },
};

// ---------------------------------------------------------------------------------------------------------------
// v0.13.0 streaming. Each streamer sends opts.onToken(chunk) for every piece of text and returns the same shape as the
// plain adapter. If the connection dies or the provider reports an error after some text was produced, the thrown
// ProviderError carries `.partial` (what was already delivered) so the failover router can resume on another AI.
// ---------------------------------------------------------------------------------------------------------------
const STREAM_IDLE_MS = 30000;
async function openStream(f, url, { headers = {}, body, timeoutMs = 60000, signal } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs); // time to the first byte
  if (signal) signal.addEventListener('abort', () => ctrl.abort(signal.reason), { once: true });
  let res;
  try {
    res = await f(url, { method: 'POST', signal: ctrl.signal, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  } catch (e) {
    clearTimeout(t);
    const pe = new ProviderError(`${url.replace(/key=[^&]+/, 'key=***')}: ${e.cause?.code || e.message}`, 0);
    if (signal && signal.aborted) pe.aborted = true; else if (/timeout/i.test(String(e.message || '')) || (e.name === 'AbortError' && !signal?.aborted)) pe.timeout = true;
    throw pe;
  }
  clearTimeout(t);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let json; try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    const msg = (json && (json.error?.message || json.error || json.message)) || text.slice(0, 300);
    throw new ProviderError(`HTTP ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`, res.status, text.slice(0, 2000), rateHeaders(res.headers));
  }
  return { res, ctrl };
}
async function* chunksOf(body, idleMs, ctrl, signal) {
  const dec = new TextDecoder();
  const it = (body && typeof body.getReader === 'function')
    ? (async function* () { const r = body.getReader(); try { for (;;) { const { done, value } = await r.read(); if (done) return; yield value; } } finally { try { r.releaseLock(); } catch { /* done */ } } })()
    : body[Symbol.asyncIterator]();
  const iter = it[Symbol.asyncIterator] ? it[Symbol.asyncIterator]() : it;
  for (;;) {
    let timer; const idle = new Promise((_, rej) => { timer = setTimeout(() => { const e = new Error('timeout'); try { ctrl.abort(e); } catch { /* ignore */ } rej(e); }, idleMs); });
    let r; try { r = await Promise.race([iter.next(), idle]); } finally { clearTimeout(timer); }
    if (r.done) break;
    yield typeof r.value === 'string' ? r.value : dec.decode(r.value, { stream: true });
  }
  void signal;
}
/** Split a text stream into complete lines. */
async function* linesOf(body, idleMs, ctrl, signal) {
  let buf = '';
  for await (const c of chunksOf(body, idleMs, ctrl, signal)) {
    buf += c; let i;
    while ((i = buf.search(/\r?\n/)) >= 0) { const m = /^\r?\n/.exec(buf.slice(i)); yield buf.slice(0, i); buf = buf.slice(i + m[0].length); }
  }
  if (buf.trim()) yield buf;
}
/** In-stream error object -> ProviderError with an HTTP-like status so the router classifies it (limit / key / error). */
function streamError(err, partial) {
  const raw = typeof err === 'string' ? err : (err && (err.message || err.type || err.code)) || 'stream error';
  const blob = `${raw} ${(err && (err.type || err.code || err.status)) || ''}`;
  const status = /rate|quota|limit|exhaust|credit|overload|capacity|too many/i.test(blob) ? 429 : /auth|api[_ -]?key|permission|invalid.*key/i.test(blob) ? 401 : 500;
  const pe = new ProviderError(`HTTP ${status}: ${String(raw).slice(0, 300)}`, status, JSON.stringify(err || {}).slice(0, 2000));
  pe.partial = partial; return pe;
}
/** Shared reader: `onLine(line)` returns {text?, done?, error?, usage?}. */
async function runStream(f, url, req, opts, onLine) {
  const { res, ctrl } = await openStream(f, url, { ...req, timeoutMs: opts.timeoutMs || 60000, signal: opts.signal });
  let text = ''; let usage;
  const emit = (t) => { if (!t) return; text += t; try { opts.onToken(t); } catch { /* UI callback must never break the stream */ } };
  try {
    for await (const line of linesOf(res.body, opts.idleMs || STREAM_IDLE_MS, ctrl, opts.signal)) {
      const r = onLine(line);
      if (!r) continue;
      if (r.error) throw streamError(r.error, text);
      if (r.usage) usage = { ...(usage || {}), ...r.usage };
      if (r.text) emit(r.text);
      if (r.done) break;
    }
  } catch (e) {
    if (e instanceof ProviderError) { e.partial = text; e.usage = usage; throw e; }
    const pe = new ProviderError(`${url.replace(/key=[^&]+/, 'key=***')}: ${e.cause?.code || e.message}`, 0);
    if (opts.signal && opts.signal.aborted) pe.aborted = true; else pe.timeout = /timeout/i.test(String(e.message || ''));
    pe.partial = text; pe.usage = usage; throw pe;
  }
  return { text, usage, toolCalls: [] };
}
const sseData = (line) => (line.startsWith('data:') ? line.slice(5).trim() : null);

const streamers = {
  async openai(p, key, messages, opts, f) {
    const body = { model: p.model, messages: oaMessages(messages), temperature: opts.temperature ?? 0.1, stream: true };
    if (/^https:\/\/api\.openai\.com\/v1\/?$/.test(p.baseUrl)) body.stream_options = { include_usage: true };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    const headers = key ? { authorization: `Bearer ${key}` } : {};
    if (p.id === 'openrouter' || p.presetId === 'openrouter') { headers['HTTP-Referer'] = 'https://localhost/jiv-browser'; headers['X-Title'] = 'Jiv Browser'; }
    return runStream(f, `${trimSlash(p.baseUrl)}/chat/completions`, { headers, body }, opts, (line) => {
      const d = sseData(line); if (d == null || d === '') return null; if (d === '[DONE]') return { done: true };
      let j; try { j = JSON.parse(d); } catch { return null; }
      if (j.error) return { error: j.error };
      const ch = j.choices && j.choices[0];
      if (ch && ch.finish_reason === 'error') return { error: { message: 'provider stopped the reply with an error' } };
      return { text: (ch && ch.delta && typeof ch.delta.content === 'string' ? ch.delta.content : '') || '', usage: j.usage };
    });
  },
  async azure(p, key, messages, opts, f) {
    const url = `${trimSlash(p.baseUrl)}/openai/deployments/${encodeURIComponent(p.deployment || p.model)}/chat/completions?api-version=${encodeURIComponent(p.apiVersion || '2024-10-21')}`;
    const body = { messages: oaMessages(messages), temperature: opts.temperature ?? 0.1, stream: true };
    return runStream(f, url, { headers: { 'api-key': key || '' }, body }, opts, (line) => {
      const d = sseData(line); if (!d) return null; if (d === '[DONE]') return { done: true };
      let j; try { j = JSON.parse(d); } catch { return null; }
      if (j.error) return { error: j.error };
      const ch = j.choices && j.choices[0]; return { text: (ch && ch.delta && ch.delta.content) || '', usage: j.usage };
    });
  },
  async anthropic(p, key, messages, opts, f) {
    const { system, rest } = splitSystem(messages);
    const body = { model: p.model, max_tokens: opts.maxTokens || 4096, temperature: opts.temperature ?? 0.1, system: system || undefined, stream: true,
      messages: rest.map((m) => (m.images && m.images.length ? { role: m.role, content: [...m.images.map((b) => ({ type: 'image', source: { type: 'base64', media_type: mime(b), data: b } })), { type: 'text', text: m.content }] } : { role: m.role, content: m.content })) };
    return runStream(f, `${trimSlash(p.baseUrl)}/v1/messages`, { headers: { 'x-api-key': key || '', 'anthropic-version': '2023-06-01' }, body }, opts, (line) => {
      const d = sseData(line); if (!d) return null;
      let j; try { j = JSON.parse(d); } catch { return null; }
      if (j.type === 'error') return { error: j.error || { message: 'error' } };
      if (j.type === 'message_stop') return { done: true };
      if (j.type === 'message_start' && j.message?.usage) return { usage: j.message.usage };
      if (j.type === 'content_block_delta' && j.delta && j.delta.type === 'text_delta') return { text: j.delta.text || '' };
      if (j.type === 'message_delta' && j.usage) return { usage: j.usage };
      return null;
    });
  },
  async gemini(p, key, messages, opts, f) {
    const { system, rest } = splitSystem(messages);
    const body = {
      contents: rest.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }, ...(m.images || []).map((b) => ({ inline_data: { mime_type: mime(b), data: b } }))] })),
      generationConfig: { temperature: opts.temperature ?? 0.1 },
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    const model = String(p.model || '').replace(/^models\//, '');
    return runStream(f, `${trimSlash(p.baseUrl)}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, { headers: { 'x-goog-api-key': key || '' }, body }, opts, (line) => {
      const d = sseData(line); if (!d) return null;
      let j; try { j = JSON.parse(d); } catch { return null; }
      if (j.error) return { error: j.error };
      const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
      return { text: parts.map((x) => x.text || '').join(''), usage: j.usageMetadata };
    });
  },
  async ollama(p, key, messages, opts, f) {
    const body = { model: p.model, messages: messages.map((m) => (m.images && m.images.length ? { role: m.role, content: m.content, images: m.images } : { role: m.role, content: m.content })), stream: true, options: { temperature: opts.temperature ?? 0.1 } };
    return runStream(f, `${trimSlash(p.baseUrl)}/api/chat`, { headers: key ? { authorization: `Bearer ${key}` } : {}, body }, opts, (line) => {
      if (!line.trim()) return null;
      let j; try { j = JSON.parse(line); } catch { return null; }
      if (j.error) return { error: j.error };
      return { text: (j.message && j.message.content) || '', done: !!j.done, usage: j.done ? { prompt_tokens: j.prompt_eval_count, completion_tokens: j.eval_count } : undefined };
    });
  },
};

const modelListers = {
  async openai(p, key, f) {
    const j = await httpJson(f, `${trimSlash(p.baseUrl)}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, timeoutMs: 8000 });
    return (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean);
  },
  async azure(p) { return p.deployment ? [p.deployment] : []; },
  async anthropic(p, key, f) {
    const j = await httpJson(f, `${trimSlash(p.baseUrl)}/v1/models?limit=100`, { headers: { 'x-api-key': key || '', 'anthropic-version': '2023-06-01' }, timeoutMs: 8000 });
    return (j.data || []).map((m) => m.id);
  },
  async gemini(p, key, f) {
    const j = await httpJson(f, `${trimSlash(p.baseUrl)}/v1beta/models?pageSize=200`, { headers: { 'x-goog-api-key': key || '' }, timeoutMs: 8000 });
    return (j.models || []).filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent')).map((m) => m.name.replace(/^models\//, ''));
  },
  async ollama(p, key, f) {
    const j = await httpJson(f, `${trimSlash(p.baseUrl)}/api/tags`, { timeoutMs: 5000 });
    return (j.models || []).map((m) => m.name);
  },
  async mock() { return ['mock-heuristic']; },
};

/**
 * @param {object} provider  {type, baseUrl, model, ...}
 * @param {string|null} apiKey
 * @param {Array<{role:string,content:string}>} messages
 * @param {object} opts {json, temperature, maxTokens, timeoutMs, signal, task, fetch}
 */
async function rawChat(provider, apiKey, messages, opts = {}) {
  const a = adapters[provider.type];
  if (!a) throw new ProviderError(`Unknown provider type ${provider.type}`);
  if (provider.type !== 'mock' && !provider.model && provider.type !== 'azure') throw new ProviderError('No model selected for this provider. Open Settings and pick a model.');
  const f = opts.fetch || globalThis.fetch;
  const key = cleanKey(apiKey);
  // v0.13.0: with opts.onToken the answer is streamed (text goes to onToken as it arrives; a failure carries `.partial`).
  // Tool calls and the offline mock use the plain request; onToken then gets the whole text once.
  if (typeof opts.onToken === 'function' && !opts.tools && streamers[provider.type]) return streamers[provider.type](provider, key, messages, opts, f);
  const r = await a(provider, key, messages, opts, f);
  if (typeof opts.onToken === 'function' && r && r.text) { try { opts.onToken(r.text); } catch { /* UI only */ } }
  return r;
}
// The main process installs its local aggregate ledger once. Pure tests and standalone
// adapters remain uninstrumented by default; every real adapter attempt passes this boundary.
let usageTracker = null;
function setUsageTracker(tracker) { usageTracker = tracker; }
function chat(provider, apiKey, messages, opts = {}) {
  return usageTracker ? usageTracker.track(rawChat, provider, apiKey, messages, opts) : rawChat(provider, apiKey, messages, opts);
}
/** v0.7.3: pasted keys often carry spaces, line breaks, quotes or a 'Bearer ' prefix – Gemini answers those with 400 API_KEY_INVALID. */
function cleanKey(k) { if (k == null) return k; return String(k).replace(/[\s\u200b\ufeff]+/g, '').replace(/^["'`]+|["'`]+$/g, '').replace(/^Bearer(?=[A-Za-z0-9])/i, '').replace(/^["'`]+|["'`]+$/g, ''); }

async function listModels(provider, apiKey, fetchImpl) {
  const l = modelListers[provider.type];
  if (!l) return [];
  return l(provider, cleanKey(apiKey), fetchImpl || globalThis.fetch);
}

/** Extract the first JSON object/array from model text (handles ```json fences and chatter). */
function parseJsonLoose(text) {
  const s = String(text || '').trim();
  try { return JSON.parse(s); } catch { /* continue */ }
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fence) { try { return JSON.parse(fence[1]); } catch { /* continue */ } }
  for (const [open, close] of [['{', '}'], ['[', ']']]) {
    const i = s.indexOf(open); const j = s.lastIndexOf(close);
    if (i >= 0 && j > i) { try { return JSON.parse(s.slice(i, j + 1)); } catch { /* continue */ } }
  }
  return null;
}

module.exports = { streamers, cleanKey, PRESETS, chat, setUsageTracker, listModels, parseJsonLoose, isLocalProvider, isLocalUrl, ProviderError, httpJson, trimSlash };
