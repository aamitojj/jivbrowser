'use strict';
// v0.7.2 "Connect AI": one-click provider tiles, official API-key pages, local-AI
// recommendation by RAM/GPU and plain-language test results. Pure functions only (no I/O)
// so the same logic is unit-tested and shared by the main process and the renderer.

// Official key pages. Only these fixed https URLs are ever opened by the Connect AI card.
const KEY_PAGES = Object.freeze({
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  gemini: 'https://aistudio.google.com/apikey',
  xai: 'https://console.x.ai',
  deepseek: 'https://platform.deepseek.com/api_keys',
  groq: 'https://console.groq.com/keys',
  openrouter: 'https://openrouter.ai/keys',
  mistral: 'https://console.mistral.ai/api-keys',
  cerebras: 'https://cloud.cerebras.ai',
  huggingface: 'https://huggingface.co/settings/tokens',
});

const OLLAMA_DOWNLOAD = 'https://ollama.com/download';
const LMSTUDIO_DOWNLOAD = 'https://lmstudio.ai';

// Tiles shown at the top of Settings. presetId must exist in providers.PRESETS.
const TILES = Object.freeze([
  { id: 'openai', presetId: 'openai', label: 'OpenAI (ChatGPT)', icon: '🟢', blurb: 'GPT models · paid API key' },
  { id: 'anthropic', presetId: 'anthropic', label: 'Anthropic (Claude)', icon: '🟠', blurb: 'Claude models · paid API key' },
  { id: 'gemini', presetId: 'gemini', label: 'Google Gemini', icon: '🔷', blurb: 'Free tier available (AI Studio key)', tier: 'free' },
  { id: 'gemini-paid', presetId: 'gemini', keyId: 'gemini', label: 'Gemini (paid key)', icon: '🔷', blurb: 'Billing on · higher limits', tier: 'paid' },
  { id: 'xai', presetId: 'xai', label: 'xAI (Grok)', icon: '✖️', blurb: 'Grok models · API key' },
  { id: 'deepseek', presetId: 'deepseek', label: 'DeepSeek', icon: '🐋', blurb: 'Low-cost API key' },
  { id: 'groq', presetId: 'groq', label: 'Groq', icon: '⚡', blurb: 'Very fast · free tier' },
  { id: 'openrouter', presetId: 'openrouter', label: 'OpenRouter (free models)', icon: '🔀', blurb: 'Free ":free" models · many more paid', tier: 'free', model: 'openrouter/free' },
  { id: 'openrouter-paid', presetId: 'openrouter', keyId: 'openrouter', label: 'OpenRouter (paid)', icon: '🔀', blurb: 'Many models, one key', tier: 'paid' },
  { id: 'cerebras', presetId: 'cerebras', label: 'Cerebras', icon: '🧠', blurb: 'Very fast · trial credit', tier: 'free' },
  { id: 'huggingface', presetId: 'huggingface', label: 'Hugging Face', icon: '🤗', blurb: 'Open models · token', tier: 'paid' },
  { id: 'mistral', presetId: 'mistral', label: 'Mistral', icon: '🌬️', blurb: 'Mistral models · paid API key', tier: 'paid' },
  { id: 'custom', presetId: 'custom', label: 'Custom (OpenAI-compatible)', icon: '🧩', blurb: 'Any /v1 API + key' },
  { id: 'ollama', presetId: 'ollama', label: 'Ollama (local)', icon: '🦙', blurb: 'Free · runs on this PC', local: true },
  { id: 'lmstudio', presetId: 'lmstudio', label: 'LM Studio (local)', icon: '🖥️', blurb: 'Free · runs on this PC', local: true },
].map((t) => Object.freeze({ ...t, keyUrl: KEY_PAGES[t.keyId || t.id] || null })));

function keyPageFor(id) { return Object.prototype.hasOwnProperty.call(KEY_PAGES, id) ? KEY_PAGES[id] : null; }

const GB = 1024 ** 3;
// RAM as Windows shows it ("16 GB"): totalmem() reports a bit less than the installed size.
function ramGBFromBytes(bytes) { const g = Number(bytes) / GB; if (!(g > 0)) return 0; return g >= 3 ? Math.round(g) : Math.round(g * 10) / 10; }

const INTEGRATED = /(intel\(r\)\s*(uhd|hd|iris)|intel.*graphics|microsoft basic|radeon\(tm\)\s*graphics|radeon graphics$|vega \d+ graphics|parsec|virtual|vmware|hyper-v|remote display|citrix|displaylink)/i;
function isDedicatedName(name) {
  const n = String(name || '');
  if (!n || INTEGRATED.test(n)) return false;
  return /(nvidia|geforce|rtx|gtx|quadro|tesla|radeon\s*(rx|pro)|\brx\s?\d{3,4}|arc\s*a\d{3})/i.test(n);
}

// PowerShell: Get-CimInstance Win32_VideoController | Select Name,AdapterRAM | ConvertTo-Json
// AdapterRAM is a uint32 and caps at 4 GB, so nvidia-smi (exact) wins when present.
function parseVideoControllers(json) {
  let arr; try { arr = JSON.parse(String(json || '').trim() || '[]'); } catch { return []; }
  if (!Array.isArray(arr)) arr = [arr];
  return arr.filter((g) => g && g.Name).map((g) => {
    const bytes = Number(g.AdapterRAM) || 0;
    const vramGB = bytes > 0 ? Math.round((bytes / GB) * 10) / 10 : 0;
    return { name: String(g.Name).trim(), vramGB, dedicated: isDedicatedName(g.Name), vramCapped: bytes >= 4294967295 - 1048576 || (vramGB >= 3.9 && vramGB <= 4.01), source: 'wmi' };
  });
}
// nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits  →  "NVIDIA GeForce RTX 3060, 12288"
function parseNvidiaSmi(out) {
  return String(out || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.match(/^(.*?),\s*(\d+(?:\.\d+)?)\s*(?:MiB)?$/); if (!m) return null;
    return { name: m[1].trim(), vramGB: Math.round((Number(m[2]) / 1024) * 10) / 10, dedicated: true, source: 'nvidia-smi' };
  }).filter(Boolean);
}
function mergeGpus(wmi, smi) {
  const out = (wmi || []).map((g) => ({ ...g }));
  for (const n of smi || []) {
    const hit = out.find((g) => g.name.toLowerCase().includes(n.name.toLowerCase().replace(/^nvidia\s+/, '')) || n.name.toLowerCase().includes(g.name.toLowerCase().replace(/^nvidia\s+/, '')));
    if (hit) { hit.vramGB = n.vramGB; hit.dedicated = true; hit.vramCapped = false; hit.source = 'nvidia-smi'; } else out.push(n);
  }
  return out;
}
function bestGpu(gpus) { return (gpus || []).filter((g) => g.dedicated).sort((a, b) => (b.vramGB || 0) - (a.vramGB || 0))[0] || null; }

const MODELS = Object.freeze({
  'qwen3.5:2b': { label: 'Qwen 3.5 2B', sizeGB: 2.7 },
  'qwen3.5:4b': { label: 'Qwen 3.5 4B', sizeGB: 3.3 },
  'qwen3.5:9b': { label: 'Qwen 3.5 9B', sizeGB: 6.6 },
  'gemma4:e4b': { label: 'Gemma 4 E4B', sizeGB: 6.6 },
  'gemma4:12b': { label: 'Gemma 4 12B', sizeGB: 7.7 },
  'qwen3.8:27b': { label: 'Qwen 3.8 27B', sizeGB: 18 },
});

// Tiers (physical RAM, rounded): ~8 GB → qwen3.5:4b · 16 GB without a dGPU → gemma4:e4b ·
// 16 GB with ≥8 GB VRAM → gemma4:12b (alt qwen3.5:9b) · ≥32 GB → qwen3.8:27b.
function recommendLocal(hw) {
  const ramGB = Number((hw && hw.ramGB) || 0);
  const gpu = bestGpu(hw && hw.gpus);
  const vram = gpu ? Number(gpu.vramGB || 0) : 0;
  const strongGpu = !!gpu && (vram >= 8 || (gpu.vramCapped && /rtx\s*(30[6-9]0|40[6-9]0|50\d0)|rx\s*(6[7-9]|7[7-9])\d\d/i.test(gpu.name)));
  const pick = (model, alt, tier, why) => ({ model, alt: alt || null, tier, label: MODELS[model].label, sizeGB: MODELS[model].sizeGB, altLabel: alt ? MODELS[alt].label : null, reason: why, ramGB, gpu: gpu ? { name: gpu.name, vramGB: vram } : null });
  if (ramGB > 0 && ramGB < 6) return pick('qwen3.5:2b', null, 'tiny', `Only ${ramGB} GB RAM: a small 2B model is the most this PC can run comfortably. A cloud AI key will give better answers.`);
  if (ramGB < 12) return pick('qwen3.5:4b', null, '8gb', `${ramGB || '?'} GB RAM: Qwen 3.5 4B (about 3.3 GB) fits and stays responsive.`);
  if (ramGB >= 30) return pick('qwen3.8:27b', strongGpu ? 'gemma4:12b' : 'gemma4:e4b', '32gb', `${ramGB} GB RAM${gpu ? ` + ${gpu.name}` : ''}: enough memory for Qwen 3.8 27B (about 18 GB download)${strongGpu ? '' : '. Without a strong graphics card it answers slowly; choose the lighter option if speed matters'}.`);
  if (strongGpu) return pick('gemma4:12b', 'qwen3.5:9b', '16gb-gpu', `${ramGB} GB RAM + ${gpu.name}${vram ? ` (${vram} GB VRAM)` : ''}: the graphics card can run Gemma 4 12B fast (Qwen 3.5 9B is a good alternative).`);
  return pick('gemma4:e4b', 'qwen3.5:4b', '16gb', `${ramGB} GB RAM${gpu ? ` (${gpu.name}${vram ? `, ${vram} GB VRAM` : ''})` : ', no dedicated graphics card'}: Gemma 4 E4B is the best balance of quality and speed.`);
}

// Ollama model names we allow to be pulled from the app (blocks arbitrary strings / registries).
function validModelName(name) { return typeof name === 'string' && name.length <= 80 && /^[a-z0-9][a-z0-9._-]*(:[a-z0-9][a-z0-9._-]*)?$/i.test(name) && !name.includes('..'); }

// Ollama /api/pull NDJSON line → progress
function pullProgress(line) {
  let o; try { o = typeof line === 'string' ? JSON.parse(line) : line; } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  if (o.error) return { status: 'error', error: String(o.error) };
  const total = Number(o.total) || 0; const done = Number(o.completed) || 0;
  return { status: String(o.status || ''), total, completed: done, pct: total ? Math.min(100, Math.floor((done / total) * 100)) : (o.status === 'success' ? 100 : null) };
}

// Plain-language explanation of a provider test / model-list failure (never echoes keys).
/**
 * v0.7.3 Gemini key errors in plain words. Google's 2026 key change (ai.google.dev/gemini-api/docs/api-key):
 * new AI Studio keys are "auth keys" (start with AQ.); the Gemini API rejects UNRESTRICTED standard (AIza…) keys,
 * restricted ones still work. Fix: AI Studio → API keys → hover "Unrestricted" → Add restrictions → Gemini API only.
 */
const GEMINI_RESTRICT = 'In Google AI Studio (aistudio.google.com/apikey) open API keys, hover "Unrestricted" next to the key, choose Add restrictions → "Restrict to Gemini API only" – or simply create a new key – then press Test again.';
function geminiHint(msg, provider) {
  const isGem = !!(provider && (provider.type === 'gemini' || provider.presetId === 'gemini' || /generativelanguage\.googleapis\.com/.test(provider.baseUrl || '')));
  if (!isGem) return null;
  if (/unrestricted|restrict(ed|ion)|API_KEY_SERVICE_BLOCKED|are blocked|SERVICE_DISABLED|not been used in project|PERMISSION_DENIED|\b403\b/i.test(msg)) return `Google blocked this Gemini key: since 2026 the Gemini API only accepts keys that are restricted to the Gemini API (or the new "AQ." keys). ${GEMINI_RESTRICT}`;
  if (/ACCESS_TOKEN_TYPE_UNSUPPORTED|\b401\b|UNAUTHENTICATED/i.test(msg)) return 'Google did not accept this Gemini key. It may be cut short – new keys start with "AQ." and are long. Copy the whole key again from aistudio.google.com/apikey (no quotes or spaces) and save.';
  if (/API_KEY_INVALID|API key not valid|API key expired/i.test(msg)) return 'Google says this Gemini key is not valid (or has expired). Copy it again from aistudio.google.com/apikey without quotes or spaces, or create a new key.';
  if (/\b429\b|RESOURCE_EXHAUSTED|quota/i.test(msg)) return 'Gemini\'s free limit is used up for now (per-minute or per-day). Jiv will use the next AI in your backup list; Gemini\'s daily limit resets at midnight Pacific time.';
  if (/location is not supported|FAILED_PRECONDITION/i.test(msg)) return 'Google says the Gemini API is not available for this account or country. Use another AI in your backup list.';
  return null;
}
function explainError(err, provider) {
  const raw = String((err && err.message) || err || '');
  const msg = raw.replace(/(sk|xai|gsk|AIza)[-_A-Za-z0-9]{6,}/g, '••••').replace(/\bAQ\.[-_.A-Za-z0-9]{6,}/g, '••••').replace(/key=[^&\s]+/gi, 'key=••••');
  if (err && err.code === 'AI_ALL_BUSY') return msg; // already plain (AI backup list)
  const gem = geminiHint(msg, provider); if (gem) return gem;
  const local = !!(provider && /^(ollama|lmstudio|jan|gpt4all|localai|llamacpp|vllm|koboldcpp|textgen)$/.test(provider.presetId || ''));
  if (/\b401\b|unauthori[sz]ed|invalid.*(api[ _-]?key|x-api-key)|incorrect api key|API_KEY_INVALID|authentication/i.test(msg)) return 'The API key was rejected. Copy it again from the provider\'s key page (no spaces) and save.';
  if (/\b403\b|permission|forbidden/i.test(msg)) return 'The key works but has no access to this model or API. Check the account/project permissions or pick another model.';
  if (/\b402\b|\b429\b|quota|insufficient|credit|billing|rate.?limit|exceeded/i.test(msg)) return 'The provider says you are out of credits or hit a rate limit. Add credit / wait a minute, or try another provider.';
  if (/\b404\b|model.*(not found|does not exist)|no such model|unknown model/i.test(msg)) return 'That model name was not found. Click "Load models" and pick one from the list.';
  if (/ECONNREFUSED|connect ECONN|fetch failed|ENOTFOUND|EAI_AGAIN|getaddrinfo|network/i.test(msg)) return local ? 'Could not reach the local AI. Start Ollama / LM Studio on this PC and try again.' : 'Could not reach the provider. Check your internet connection and the Base URL.';
  if (/timed? ?out|ETIMEDOUT|aborted/i.test(msg)) return 'The AI took too long to answer. Try again, or pick a smaller/faster model.';
  if (/no model|model.*required|missing model/i.test(msg)) return 'Pick a model first (click "Load models").';
  return `The AI did not answer: ${msg.slice(0, 160)}`;
}

module.exports = { geminiHint, KEY_PAGES, TILES, OLLAMA_DOWNLOAD, LMSTUDIO_DOWNLOAD, MODELS, keyPageFor, ramGBFromBytes, isDedicatedName, parseVideoControllers, parseNvidiaSmi, mergeGpus, bestGpu, recommendLocal, validModelName, pullProgress, explainError };
