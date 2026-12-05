'use strict';
/**
 * v0.13.0 API-key helpers (pure, no Electron, no I/O):
 *   tierOf        – Free / Paid / Local label of a saved AI
 *   maskKey       – "sk-••••a1b2": the only form of a key that is ever shown without the user pressing Show
 *   detectProvider / parseBulk – paste several keys (one per line); the provider is recognised from the key's prefix,
 *                   from "groq: gsk_…", from an env-style "GROQ_API_KEY=gsk_…" line or from a trailing "free"/"paid"
 *   pickDefaultModel – a sensible model from a provider's model list (so a freshly pasted key works after one Test)
 * Keys are never logged here. parseBulk returns masked keys plus the raw key only inside `rows[].key` for main-process use.
 */

const TIERS = Object.freeze(['free', 'paid', 'local']);
const TIER_LABEL = Object.freeze({ free: 'Free', paid: 'Paid', local: 'Local' });

function tierOf(p, presets = [], isLocal = () => false) {
  if (p && TIERS.includes(p.tier)) return p.tier;
  if (p && (isLocal(p) || p.type === 'mock')) return 'local';
  const pr = (presets || []).find((x) => x.id === (p && p.presetId));
  if (pr && pr.local) return 'local';
  return (pr && TIERS.includes(pr.tier) ? pr.tier : 'paid');
}
function cleanTier(t) { return TIERS.includes(t) ? t : undefined; }

function maskKey(k) {
  const s = String(k || '');
  if (!s) return '';
  if (s.length <= 10) return '••••••';
  return `${s.slice(0, 3)}••••${s.slice(-4)}`;
}

/** Environment-variable names people paste from .env files → preset id. */
const ENV_NAMES = Object.freeze({
  OPENAI_API_KEY: 'openai', ANTHROPIC_API_KEY: 'anthropic', GEMINI_API_KEY: 'gemini', GOOGLE_API_KEY: 'gemini', GOOGLE_AI_API_KEY: 'gemini',
  XAI_API_KEY: 'xai', GROK_API_KEY: 'xai', MISTRAL_API_KEY: 'mistral', DEEPSEEK_API_KEY: 'deepseek', GROQ_API_KEY: 'groq',
  OPENROUTER_API_KEY: 'openrouter', CEREBRAS_API_KEY: 'cerebras', HF_TOKEN: 'huggingface', HUGGINGFACE_API_KEY: 'huggingface', HUGGINGFACEHUB_API_TOKEN: 'huggingface',
  TOGETHER_API_KEY: 'together',
});
const ALIASES = Object.freeze({ chatgpt: 'openai', gpt: 'openai', claude: 'anthropic', google: 'gemini', grok: 'xai', hf: 'huggingface', 'hugging-face': 'huggingface', openrouter: 'openrouter' });

/**
 * @returns {{presetId: string|null, candidates: string[], sure: boolean}}
 *   presetId set when the prefix is unambiguous; otherwise candidates lists the likely providers for the user to pick.
 */
function detectProvider(key) {
  const k = String(key || '').trim();
  if (/^sk-ant-/.test(k)) return { presetId: 'anthropic', candidates: ['anthropic'], sure: true };
  if (/^sk-or-/.test(k)) return { presetId: 'openrouter', candidates: ['openrouter'], sure: true };
  if (/^gsk_/.test(k)) return { presetId: 'groq', candidates: ['groq'], sure: true };
  if (/^xai-/.test(k)) return { presetId: 'xai', candidates: ['xai'], sure: true };
  if (/^csk-/.test(k)) return { presetId: 'cerebras', candidates: ['cerebras'], sure: true };
  if (/^hf_[A-Za-z0-9]{20,}$/.test(k)) return { presetId: 'huggingface', candidates: ['huggingface'], sure: true };
  if (/^AIza[0-9A-Za-z_-]{30,}$/.test(k) || /^AQ\.[0-9A-Za-z_.-]{20,}$/.test(k)) return { presetId: 'gemini', candidates: ['gemini'], sure: true };
  if (/^sk-(proj|svcacct|admin)-/.test(k)) return { presetId: 'openai', candidates: ['openai'], sure: true };
  if (/^sk-[a-f0-9]{32}$/.test(k)) return { presetId: 'deepseek', candidates: ['deepseek', 'openai'], sure: true };
  if (/^sk-[A-Za-z0-9_-]{40,}$/.test(k)) return { presetId: 'openai', candidates: ['openai'], sure: true };
  if (/^sk-/.test(k)) return { presetId: null, candidates: ['openai', 'deepseek'], sure: false };
  if (/^[A-Za-z0-9]{32}$/.test(k)) return { presetId: null, candidates: ['mistral'], sure: false }; // Mistral keys carry no prefix
  return { presetId: null, candidates: [], sure: false };
}

const looksLikeKey = (t) => t.length >= 16 && /^[A-Za-z0-9_.\-:/+=]+$/.test(t) && /[0-9]/.test(t) || /^(sk|gsk|xai|csk|hf|AIza|AQ\.)/.test(t);

/**
 * Parse pasted text: one key per line. Accepts  key | provider: key | provider=key | ENV_NAME=key | key free | "key",
 * ignores blank lines and #comments, de-duplicates identical keys.
 * @param {string} text
 * @param {{presetIds?: string[]}} [o]  known preset ids (for "provider: key" lines)
 * @returns {{rows: Array<{line:number, key:string, masked:string, presetId:string|null, candidates:string[], sure:boolean, tier?:string, dup?:boolean}>, ignored: number}}
 */
function parseBulk(text, o = {}) {
  const known = new Set(o.presetIds || []);
  const rows = []; const seen = new Set(); let ignored = 0;
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    let line = raw.replace(/^\uFEFF/, '').trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return;
    let presetId = null; let tier;
    const env = /^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.+)$/.exec(line);
    if (env && ENV_NAMES[env[1]]) { presetId = ENV_NAMES[env[1]]; line = env[2]; }
    else {
      const lead = /^([A-Za-z][A-Za-z0-9-]*)\s*[:=]\s*(\S.*)$/.exec(line);
      if (lead) { const id = lead[1].toLowerCase(); const real = ALIASES[id] || id; if (known.has(real) || ENV_NAMES[lead[1]]) { presetId = known.has(real) ? real : ENV_NAMES[lead[1]]; line = lead[2]; } }
    }
    const tokens = line.split(/[\s,;]+/).map((t) => t.replace(/^["'`]+|["'`]+$/g, '')).filter(Boolean);
    const rest = [];
    for (const t of tokens) {
      const w = t.toLowerCase();
      if (w === 'free' || w === 'paid') tier = w;
      else if (!presetId && (known.has(ALIASES[w] || w)) && !looksLikeKey(t)) presetId = ALIASES[w] || w;
      else rest.push(t);
    }
    const key = rest.sort((a, b) => b.length - a.length)[0];
    if (!key || key.length < 8) { ignored += 1; return; }
    const det = detectProvider(key);
    if (key.length < 16 && !det.sure && !presetId) { ignored += 1; return; }
    const dup = seen.has(key); seen.add(key);
    if (dup) { ignored += 1; return; }
    const row = { line: i + 1, key, masked: maskKey(key), presetId: presetId || det.presetId, candidates: presetId ? [presetId] : det.candidates, sure: !!presetId || det.sure };
    if (tier) row.tier = tier;
    rows.push(row);
  });
  return { rows, ignored };
}

/** Same row without the raw key, safe to send to the renderer. */
function publicRow(r) { const { key, ...rest } = r; void key; return rest; }

const SKIP_MODEL = /(embed|whisper|tts|speech|audio|image|imagen|veo|vision-preview|moderation|guard|safeguard|rerank|ocr|transcribe|live|robotics|lyria|dall|sora|realtime|orpheus|aqa|learnlm|computer-use|search-preview)/i;
const PREFER = {
  gemini: [/^gemini-[\d.]+-flash$/, /flash(?!.*(lite|image|tts))/, /^gemini-/],
  groq: [/llama-3\.3-70b-versatile/, /gpt-oss-120b/, /llama/],
  openrouter: [/^openrouter\/free$/, /:free$/],
  cerebras: [/gpt-oss-120b/, /llama/, /qwen/],
  huggingface: [/Instruct/i, /./],
  openai: [/^gpt-[\d.]+-mini$/, /^gpt-[\d.]+$/, /^gpt-/],
  anthropic: [/sonnet/, /haiku/, /^claude/],
  xai: [/^grok-[\d.]+$/, /^grok-/],
  mistral: [/mistral-small-latest/, /mistral-medium-latest/, /-latest$/],
  deepseek: [/^deepseek-(flash|chat)$/, /^deepseek-/],
};
/** @param {string} presetId @param {string[]} models */
function pickDefaultModel(presetId, models, { freeOnly = false } = {}) {
  let list = (models || []).map(String).filter((m) => m && !SKIP_MODEL.test(m));
  if (freeOnly && presetId === 'openrouter') { const f = list.filter((m) => /:free$|^openrouter\/free$/.test(m)); if (f.length) list = f; }
  for (const re of PREFER[presetId] || []) { const hit = list.filter((m) => re.test(m)).sort().reverse()[0]; if (hit) return hit; }
  return list[0] || (models || [])[0] || '';
}

module.exports = { TIERS, TIER_LABEL, tierOf, cleanTier, maskKey, ENV_NAMES, detectProvider, parseBulk, publicRow, pickDefaultModel };
