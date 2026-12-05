'use strict';
/**
 * v0.13.0 AI routing helpers (pure):
 *  - per-feature defaults: Browser AI and Jiv Trade AI each pick a default AI (and model) plus a fallback policy
 *  - provider-neutral task state: system prompt + messages + the partial answer that was already streamed
 *  - resumeMessages: replay that state to the NEXT AI with a "continue from here" instruction
 *  - fitMessages: trim / summarise the replay so it fits the next model's context window
 * Nothing here touches keys, the network or Electron.
 */
const { tierOf } = require('./aiKeys');

const FEATURES = Object.freeze(['browser', 'trade']);
const FEATURE_LABEL = Object.freeze({ browser: 'Browser AI (chat, forms, page help)', trade: 'Jiv Trade AI (market notes, reviews)' });
/** list = follow the backup list order · freeFirst = Free and Local AIs first, then Paid · paidFirst = Paid first · none = no fallback */
const POLICIES = Object.freeze(['list', 'freeFirst', 'paidFirst']);

function normalizeFeatures(raw, providers = []) {
  const ids = new Set((providers || []).map((p) => p.id));
  const out = {};
  for (const f of FEATURES) {
    const r = (raw && raw[f]) || {};
    out[f] = {
      providerId: r.providerId && ids.has(r.providerId) ? String(r.providerId) : '',
      model: r.providerId && ids.has(r.providerId) && r.model ? String(r.model).slice(0, 120) : '',
      policy: POLICIES.includes(r.policy) ? r.policy : 'list',
      fallback: r.fallback === false ? false : true,
    };
  }
  return out;
}
const featureIsCustom = (c) => !!(c && (c.providerId || c.policy !== 'list' || c.fallback === false));

/**
 * @param {object[]} list enabled providers in backup-list order
 * @param {{providerId?:string, model?:string, policy?:string, fallback?:boolean}} cfg
 */
function orderForFeature(list, cfg, { presets = [], isLocal = () => false } = {}) {
  if (!cfg || !featureIsCustom(cfg)) return list;
  const tier = (p) => tierOf(p, presets, isLocal);
  let out = list.slice();
  if (cfg.policy === 'freeFirst') out = [...out.filter((p) => tier(p) !== 'paid'), ...out.filter((p) => tier(p) === 'paid')];
  else if (cfg.policy === 'paidFirst') out = [...out.filter((p) => tier(p) === 'paid'), ...out.filter((p) => tier(p) !== 'paid')];
  if (cfg.providerId) {
    const i = out.findIndex((p) => p.id === cfg.providerId);
    if (i >= 0) { const [first] = out.splice(i, 1); out.unshift(cfg.model ? { ...first, model: cfg.model } : first); }
  }
  return cfg.fallback === false ? out.slice(0, 1) : out;
}

// ---- context window -------------------------------------------------------------------------------------------
const CTX_BY_PRESET = { gemini: 200000, anthropic: 200000, openai: 128000, xai: 128000, deepseek: 64000, mistral: 32000, groq: 32000, cerebras: 32000, openrouter: 32000, huggingface: 32000, together: 32000 };
function ctxTokensFor(p, isLocal = () => false) {
  if (p && Number(p.ctxTokens) > 0) return Number(p.ctxTokens);
  if (p && (isLocal(p) || p.type === 'mock')) return 8000; // Ollama / LM Studio defaults are small
  return CTX_BY_PRESET[(p && p.presetId) || ''] || 32000;
}
function estimateTokens(m) {
  const t = Math.ceil(String((m && m.content) || '').length / 3.6) + 6;
  return t + ((m && m.images && m.images.length) || 0) * 900;
}
const total = (ms) => ms.reduce((n, m) => n + estimateTokens(m), 0);
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
function truncateMiddle(text, maxChars) {
  const s = String(text || ''); if (s.length <= maxChars) return s;
  const keep = Math.max(80, Math.floor((maxChars - 40) / 2));
  return `${s.slice(0, keep)}\n…[shortened to fit this AI's memory]…\n${s.slice(-keep)}`;
}

/**
 * Make `messages` fit `maxTokens` (input budget). System messages and the last two messages (the newest question, or the
 * partial answer + "continue" pair) are always kept (truncated in the middle only if they alone are too big). Older turns
 * are dropped oldest-first and replaced by a short extractive summary so the next AI knows what was discussed.
 * @returns {{messages: object[], trimmed: boolean, dropped: number}}
 */
function fitMessages(messages, maxTokens) {
  const budget = Math.max(500, Number(maxTokens) || 8000);
  if (total(messages) <= budget) return { messages, trimmed: false, dropped: 0 };
  const sys = messages.filter((m) => m.role === 'system').map((m) => ({ ...m, images: undefined }));
  const rest = messages.filter((m) => m.role !== 'system');
  const tail = rest.slice(-2); let mid = rest.slice(0, -2);
  const sysBudgetChars = Math.floor(budget * 0.4 * 3.6);
  const sys2 = sys.map((m) => ({ ...m, content: truncateMiddle(m.content, sysBudgetChars) }));
  let used = total(sys2);
  const tailBudgetChars = Math.floor((budget - used) * 0.6 * 3.6);
  const tail2 = tail.map((m) => ({ ...m, content: truncateMiddle(m.content, Math.max(400, tailBudgetChars / Math.max(1, tail.length))), images: m.images && m.images.length && total([m]) < budget * 0.5 ? m.images : undefined }));
  used += total(tail2);
  const summaryReserve = Math.min(Math.floor(budget * 0.15), 600);
  const keep = [];
  for (let i = mid.length - 1; i >= 0; i -= 1) {
    const m = { ...mid[i], images: undefined };
    if (used + estimateTokens(m) + summaryReserve > budget) break;
    keep.unshift(m); used += estimateTokens(m);
  }
  const dropped = mid.slice(0, mid.length - keep.length);
  const out = [...sys2];
  if (dropped.length) {
    const lines = dropped.map((m) => `- ${m.role === 'assistant' ? 'AI' : 'User'}: ${clip(m.content, 140)}`);
    let summary = `Summary of the earlier conversation (shortened to fit this AI's memory, ${dropped.length} message${dropped.length > 1 ? 's' : ''}):\n`;
    for (const l of lines.slice(-12)) { if ((summary.length + l.length) / 3.6 > summaryReserve) break; summary += l + '\n'; }
    out.push({ role: 'user', content: summary.trim() }, { role: 'assistant', content: 'Understood. I will use that summary as background.' });
  }
  return { messages: [...out, ...keep, ...tail2], trimmed: true, dropped: dropped.length };
}

const CONTINUE_TEXT = 'Your previous reply was cut off because the AI service you were running on reached its limit. Continue EXACTLY from where it stopped: do not repeat anything already written, do not add a preamble or apology, and finish the answer.';
/** Provider-neutral replay: the original messages, the partial answer so far (as the AI's own turn) and a continue instruction. */
function resumeMessages(messages, partial) {
  if (!partial) return messages;
  return [...messages, { role: 'assistant', content: partial }, { role: 'user', content: CONTINUE_TEXT }];
}

module.exports = { FEATURES, FEATURE_LABEL, POLICIES, normalizeFeatures, featureIsCustom, orderForFeature, ctxTokensFor, estimateTokens, fitMessages, resumeMessages, CONTINUE_TEXT };
