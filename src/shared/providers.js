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
  // paid / cloud
  { id: 'openai', name: 'OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', needsKey: true, jsonMode: true },
  { id: 'anthropic', name: 'Anthropic (Claude)', type: 'anthropic', baseUrl: 'https://api.anthropic.com', needsKey: true },
  { id: 'gemini', name: 'Google Gemini', type: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', needsKey: true, jsonMode: true },
  { id: 'mistral', name: 'Mistral', type: 'openai', baseUrl: 'https://api.mistral.ai/v1', needsKey: true, jsonMode: true },
  { id: 'groq', name: 'Groq', type: 'openai', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true, jsonMode: true },
  { id: 'openrouter', name: 'OpenRouter', type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true },
  { id: 'xai', name: 'xAI', type: 'openai', baseUrl: 'https://api.x.ai/v1', needsKey: true, jsonMode: true },
  { id: 'deepseek', name: 'DeepSeek', type: 'openai', baseUrl: 'https://api.deepseek.com/v1', needsKey: true, jsonMode: true },
  { id: 'together', name: 'Together AI', type: 'openai', baseUrl: 'https://api.together.xyz/v1', needsKey: true },
  { id: 'azure', name: 'Azure OpenAI', type: 'azure', baseUrl: 'https://YOUR-RESOURCE.openai.azure.com', apiVersion: '2024-10-21', needsKey: true, jsonMode: true },
  { id: 'custom', name: 'Custom OpenAI-compatible', type: 'openai', baseUrl: 'http://127.0.0.1:8080/v1', needsKey: false },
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
async function chat(provider, apiKey, messages, opts = {}) {
  const a = adapters[provider.type];
  if (!a) throw new ProviderError(`Unknown provider type ${provider.type}`);
  if (provider.type !== 'mock' && !provider.model && provider.type !== 'azure') throw new ProviderError('No model selected for this provider. Open Settings and pick a model.');
  return a(provider, cleanKey(apiKey), messages, opts, opts.fetch || globalThis.fetch);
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

module.exports = { cleanKey, PRESETS, chat, listModels, parseJsonLoose, isLocalProvider, isLocalUrl, ProviderError, httpJson, trimSlash };
