'use strict';
// Durable aggregate usage; never records prompts, replies, credentials or page contents.
const { estimateTokens } = require('./aiRouting');
const valid = n => Number.isSafeInteger(n) && n >= 0;
const count = (...xs) => xs.find(valid) ?? null;
function normalizeUsage(usage = {}) {
  usage ||= {};
  let input = count(usage.prompt_tokens, usage.input_tokens, usage.promptTokenCount);
  let output = count(usage.completion_tokens, usage.output_tokens, usage.candidatesTokenCount);
  // Anthropic reports cached input separately; Gemini reports thought tokens separately.
  if (input !== null && valid(usage.input_tokens)) input += count(usage.cache_creation_input_tokens, 0) + count(usage.cache_read_input_tokens, 0);
  if (output !== null && valid(usage.thoughtsTokenCount)) output += usage.thoughtsTokenCount;
  const total = count(usage.total_tokens, usage.totalTokenCount) ?? (input !== null && output !== null ? input + output : null);
  return { input, output, total };
}
function estimateInput(messages, tools) {
  return messages.reduce((n, m) => n + estimateTokens(m), 0) + (tools ? Math.ceil(JSON.stringify(tools).length / 3.6) : 0);
}
function createTokenUsage({ load = () => [], save = () => {}, now = Date.now } = {}) {
  let rows = load(); if (!Array.isArray(rows)) rows = [];
  let saveError = false; let seq = 0; const active = new Map();
  function record(provider, messages, opts, result, error) {
    if (!provider || provider.type === 'mock') return;
    const day = new Date(now()).toISOString().slice(0, 10);
    const key = [day, String(provider.id || provider.type).slice(0, 160), String(provider.model || provider.deployment || 'unknown').slice(0, 160), String(opts.usageFeature || 'browser').slice(0, 40)];
    const keyOf = r => [r.day, r.providerId, r.model, r.feature];
    let row = rows.find(r => JSON.stringify(keyOf(r)) === JSON.stringify(key));
    if (!row) {
      row = { day, providerId: key[1], model: key[2], feature: key[3], provider: String(provider.name || provider.type).slice(0, 160),
        requests: 0, failed: 0, reportedRequests: 0, reportedInput: 0, reportedOutput: 0, reportedTotal: 0, estimatedInput: 0, estimatedOutput: 0, estimatedRequests: 0, unknownRequests: 0 };
      rows.push(row);
    }
    row.requests++;
    if (error) row.failed++;
    const u = normalizeUsage(result?.usage || error?.usage);
    const text = result ? String(result.text || '') : String(error?.partial || '');
    if (u.total !== null) {
      row.reportedRequests++; row.reportedTotal += u.total;
      if (u.input !== null) row.reportedInput += u.input;
      if (u.output !== null) row.reportedOutput += u.output;
    } else if (!error || text || u.input !== null || u.output !== null) {
      row.estimatedRequests++;
      row.estimatedInput += u.input ?? estimateInput(messages, opts.tools);
      row.estimatedOutput += u.output ?? Math.ceil((text.length + (result?.toolCalls?.length ? JSON.stringify(result.toolCalls).length : 0)) / 3.6);
    } else row.unknownRequests++; // failed with no evidence of consumption: do not invent actual counts
    const oldest = new Date(now() - 89 * 86400000).toISOString().slice(0, 10);
    rows = rows.filter(r => r.day >= oldest).sort((a, b) => b.day.localeCompare(a.day)).slice(0, 3000);
    try { save(rows); saveError = false; } catch { saveError = true; }
  }
  async function track(chat, p, key, messages, opts = {}) {
    if (!p || p.type === 'mock') return chat(p, key, messages, opts);
    const id = ++seq;
    const pending = { provider: String(p.name || p.type).slice(0, 160), model: String(p.model || p.deployment || 'unknown').slice(0, 160),
      feature: String(opts.usageFeature || 'browser').slice(0, 40), estimatedInput: estimateInput(messages, opts.tools), estimatedOutput: 0 };
    active.set(id, pending);
    let chars = 0;
    const wireOpts = typeof opts.onToken === 'function' ? { ...opts, onToken: text => {
      chars += String(text || '').length; pending.estimatedOutput = Math.ceil(chars / 3.6); opts.onToken(text);
    } } : opts;
    try {
      const result = await chat(p, key, messages, wireOpts);
      record(p, messages, opts, result, null);
      return result;
    } catch (error) {
      record(p, messages, opts, null, error); throw error;
    } finally { active.delete(id); }
  }
  function status() {
    const today = new Date(now()).toISOString().slice(0, 10);
    return { today, storageError: saveError, rows: rows.filter(r => r.day >= new Date(now() - 89 * 86400000).toISOString().slice(0, 10)).map(r => ({ ...r })), active: [...active.values()].map(r => ({ ...r })), retentionDays: 90 };
  }
  return { track, status };
}
module.exports = { createTokenUsage, normalizeUsage };
