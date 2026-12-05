'use strict';
/**
 * v0.7.3 AI backup list: use several AI providers as one and switch automatically when one hits its limit.
 *
 * Pure module (no Electron): main.js wires settings, the encrypted key store and a JSON file for cooldowns.
 * - Order + on/off live in settings.aiBackup = { order: [ids], off: [ids], spread: false }.
 * - Cooldowns live in a plain JSON file (no secrets): { providers: { id: { status, until, fails, reason, msg, at, lastOk } } }.
 * - Each attempt calls the provider's own adapter (gemini / anthropic / openai-compatible / ollama), so tools and JSON
 *   options are translated per provider. A provider only ever receives its own key.
 * - v0.13.0: a failure AFTER some text was streamed hands the partial answer to the next AI, which continues it (see chat()).
 */

const { tierOf } = require('./aiKeys');
const { normalizeFeatures, featureIsCustom, orderForFeature, ctxTokensFor, estimateTokens, fitMessages, resumeMessages } = require('./aiRouting');

const RANK_BY_PRESET = { gemini: 0, groq: 1, mistral: 2, openrouter: 3 };
const HOST_PRESET = [[/generativelanguage\.googleapis\.com/i, 'gemini'], [/api\.groq\.com/i, 'groq'], [/api\.mistral\.ai/i, 'mistral'], [/openrouter\.ai/i, 'openrouter']];
const BASE_COOLDOWN = 60e3;
const MAX_LIMIT_COOLDOWN = 3600e3;
const MAX_ERROR_COOLDOWN = 30 * 60e3;
const MAX_HINT = 48 * 3600e3;

function presetOf(p) {
  if (!p) return '';
  if (p.type === 'mock') return 'mock';
  if (p.presetId && RANK_BY_PRESET[p.presetId] !== undefined) return p.presetId;
  for (const [re, id] of HOST_PRESET) if (re.test(String(p.baseUrl || ''))) return id;
  return p.presetId || p.type || '';
}
function rankOf(p, isLocal) {
  if (!p) return 99;
  if (p.type === 'mock') return 10;
  if (isLocal(p)) return 9;
  const r = RANK_BY_PRESET[presetOf(p)];
  return r === undefined ? 4 : r;
}

/** '2m59.56s' | '37s' | '1h2m3s' | '450ms' | '7.66' (seconds) -> ms */
function parseDuration(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 1000);
  let ms = 0; let hit = false;
  const re = /(\d+(?:\.\d+)?)\s*(ms|h|m|s)/gi; let m;
  while ((m = re.exec(s))) { hit = true; const n = parseFloat(m[1]); const u = m[2].toLowerCase(); ms += u === 'h' ? n * 3600e3 : u === 'm' ? n * 60e3 : u === 's' ? n * 1000 : n; }
  return hit ? Math.round(ms) : null;
}
/** epoch / delta number -> absolute ms */
function epochOrDelta(v, now) {
  const s = String(v == null ? '' : v).trim(); if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) { const n = parseFloat(s); if (n > 1e12) return Math.round(n); if (n > 1e9) return Math.round(n * 1000); return now + Math.round(n * 1000); }
  const d = parseDuration(s); if (d != null && /[hms]$/i.test(s)) return now + d;
  const t = Date.parse(s); return Number.isFinite(t) ? t : null;
}
function bodyJson(e) { try { return e && e.body ? JSON.parse(e.body) : null; } catch { return null; } }
function lowerHeaders(h) { const o = {}; for (const k of Object.keys(h || {})) o[k.toLowerCase()] = h[k]; return o; }

/** Absolute time (ms) when the provider says we may retry, or null. */
function resetTimeFrom(e, now) {
  const h = lowerHeaders(e && e.headers);
  const text = `${(e && e.message) || ''} ${(e && e.body) || ''}`;
  const clamp = (t) => (t == null || !Number.isFinite(t) ? null : Math.min(Math.max(t, now + 1000), now + MAX_HINT));
  // 1) Retry-After: seconds or an HTTP date
  if (h['retry-after'] != null) { const s = String(h['retry-after']).trim(); const t = /^\d+(\.\d+)?$/.test(s) ? now + parseFloat(s) * 1000 : Date.parse(s); if (Number.isFinite(t)) return clamp(t); }
  // 2) Gemini google.rpc.RetryInfo.retryDelay ("37s")
  const j = bodyJson(e);
  const details = j && j.error && Array.isArray(j.error.details) ? j.error.details : [];
  for (const d of details) if (d && /RetryInfo$/.test(String(d['@type'] || '')) && d.retryDelay) { const ms = parseDuration(d.retryDelay); if (ms != null) return clamp(now + ms); }
  // 3) Groq x-ratelimit-reset-requests / -tokens ("2m59.56s")
  const rq = parseDuration(h['x-ratelimit-reset-requests']); const tk = parseDuration(h['x-ratelimit-reset-tokens']);
  if (rq != null || tk != null) {
    const pick = /tokens per/i.test(text) ? tk : /requests per/i.test(text) ? rq : Math.max(rq || 0, tk || 0);
    if (pick != null) return clamp(now + pick);
  }
  // 4) OpenRouter / generic X-RateLimit-Reset (epoch ms or s, or delta seconds); OpenRouter also nests it in error.metadata.headers
  const meta = j && j.error && j.error.metadata && j.error.metadata.headers ? lowerHeaders(j.error.metadata.headers) : {};
  for (const k of ['x-ratelimit-reset', 'ratelimit-reset']) { const v = h[k] != null ? h[k] : meta[k]; if (v != null) { const t = epochOrDelta(v, now); if (t != null) return clamp(t); } }
  for (const k of ['anthropic-ratelimit-requests-reset', 'anthropic-ratelimit-tokens-reset']) if (h[k]) { const t = Date.parse(h[k]); if (Number.isFinite(t)) return clamp(t); }
  // 5) Message text: "Please try again in 1m26.4s" / "retry after 20 seconds" / "retry in 12.5s"
  let m = /try again in\s*([\d.]+\s*(?:ms|h|m|s)(?:[\d.]+\s*(?:ms|h|m|s))*)/i.exec(text);
  if (m) { const ms = parseDuration(m[1]); if (ms != null) return clamp(now + ms); }
  m = /retry (?:after|in)\s*([\d.]+)\s*(s|sec|secs|seconds|ms)\b/i.exec(text);
  if (m) { const n = parseFloat(m[1]); return clamp(now + (m[2] === 'ms' ? n : n * 1000)); }
  return null;
}

function nextLocalMidnight(now) { const d = new Date(now); d.setHours(24, 0, 0, 0); return d.getTime(); }
/** Gemini daily quotas reset at midnight Pacific time (ai.google.dev/gemini-api/docs/rate-limits). */
function nextPacificMidnight(now) {
  let fmt; try { fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch { return nextLocalMidnight(now); }
  const parts = Object.fromEntries(fmt.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const h = Number(parts.hour) % 24; const sinceMidnight = ((h * 60 + Number(parts.minute)) * 60 + Number(parts.second)) * 1000 + (now % 1000);
  return now - sinceMidnight + 24 * 3600e3;
}

const DAILY_RE = /per[ _-]?day|PerDay|\bdaily\b|requests per day|tokens per day|\bRPD\b|\bTPD\b|free-models-per-day/i;
const KEY_BODY_RE = /API_KEY_INVALID|API key not valid|API_KEY_SERVICE_BLOCKED|ACCESS_TOKEN_TYPE_UNSUPPORTED|invalid[_ ]api[_ ]key|Incorrect API key|unauthenticated|PERMISSION_DENIED/i;
const LIMIT_RE = /RESOURCE_EXHAUSTED|quota|rate[ _-]?limit|too many requests|insufficient_quota|credits?\b/i;
const CREDIT_RE = /insufficient_quota|credit|billing|payment|balance/i;

/**
 * Classify a provider error.
 * kind: 'abort' (user stopped – never fail over) | 'key' (skip until re-tested) | 'limit' | 'error' (transient) | 'content' (try next provider once)
 */
function classify(e, provider, { now = Date.now(), fails = 0, signal } = {}) {
  const status = Number(e && e.status) || 0;
  const text = `${(e && e.message) || ''} ${(e && e.body) || ''}`;
  if ((signal && signal.aborted) || (e && e.aborted)) return { kind: 'abort' };
  const preset = presetOf(provider);
  const expo = (cap) => now + Math.min(BASE_COOLDOWN * Math.pow(2, Math.max(0, fails)), cap);
  if (status === 401 || (status === 403 && !/moderation|flagged/i.test(text)) || (status === 400 && KEY_BODY_RE.test(text))) return { kind: 'key', status };
  if (status === 429 || status === 402 || (LIMIT_RE.test(text) && status !== 0 && status < 500 && status !== 404)) {
    const credits = status === 402 || CREDIT_RE.test(text);
    const daily = credits || DAILY_RE.test(text);
    const hint = resetTimeFrom(e, now);
    let until;
    if (daily) {
      if (preset === 'gemini') until = hint && hint - now > 3600e3 ? hint : nextPacificMidnight(now); // Gemini's retryDelay is per-minute even for daily quotas
      else until = hint || nextLocalMidnight(now);
    } else until = hint || expo(MAX_LIMIT_COOLDOWN);
    return { kind: 'limit', status, daily, credits, until, hinted: !!hint };
  }
  if (status === 0 || status === 408 || status >= 500 || status === 404 || (e && e.timeout)) {
    return { kind: 'error', status, timeout: !!(e && e.timeout) || /timeout/i.test(text), until: resetTimeFrom(e, now) || expo(MAX_ERROR_COOLDOWN) };
  }
  return { kind: 'content', status };
}

function redact(s) {
  return String(s || '').replace(/\b(sk|xai|gsk|AIza|AQ\.|sk-or|sk-ant)[A-Za-z0-9_\-.]{6,}/g, '$1***').replace(/key=[^&\s]+/g, 'key=***').replace(/Bearer\s+\S+/gi, 'Bearer ***').slice(0, 220);
}
function hhmm(t, now) {
  const d = new Date(t); const p = (n) => String(n).padStart(2, '0'); const s = `${p(d.getHours())}:${p(d.getMinutes())}`;
  const day = (x) => { const y = new Date(x); y.setHours(0, 0, 0, 0); return y.getTime(); };
  const diff = Math.round((day(t) - day(now)) / 86400e3);
  return diff === 0 ? s : diff === 1 ? `tomorrow ${s}` : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${s}`;
}
function shortName(p) { return String((p && p.name) || 'AI').replace(/\s*\((local|Claude)\)\s*$/i, '').replace(/^Google\s+/i, '').slice(0, 40) || 'AI'; }

/**
 * @param {object} d
 * @param {() => object} d.getSettings
 * @param {(s: object) => void} d.saveSettings
 * @param {(id: string) => string|null} d.getKey
 * @param {(p: object) => boolean} d.isLocal
 * @param {(p, key, messages, opts) => Promise<object>} d.chatImpl  per-provider adapter call (providers.chat)
 * @param {() => object} [d.loadState]
 * @param {(st: object) => void} [d.saveState]
 * @param {(info: object) => void} [d.onSwitch]
 * @param {() => number} [d.now]
 */
function createFailover(d) {
  const now = d.now || (() => Date.now());
  const isLocal = d.isLocal || ((p) => p.type === 'mock');
  let st = null;
  function state() {
    if (!st) { let s = null; try { s = d.loadState ? d.loadState() : null; } catch { s = null; } st = s && typeof s === 'object' ? s : {}; st.providers = st.providers && typeof st.providers === 'object' ? st.providers : {}; st.rr = Number(st.rr) || 0; }
    return st;
  }
  function persist() { try { if (d.saveState) d.saveState(state()); } catch { /* best effort */ } }
  function entry(id) { const s = state(); return s.providers[id] || (s.providers[id] = { status: 'untested', until: 0, fails: 0 }); }

  /** Normalise settings.aiBackup against settings.providers (migrates old single-AI settings). Saves when changed. */
  function config() {
    const s = d.getSettings();
    const provs = Array.isArray(s.providers) ? s.providers : [];
    const ids = new Set(provs.map((p) => p.id));
    const byId = new Map(provs.map((p) => [p.id, p]));
    const before = JSON.stringify({ b: s.aiBackup || null, a: s.activeProviderId || null });
    let b = s.aiBackup && Array.isArray(s.aiBackup.order) ? { order: s.aiBackup.order.filter((id) => ids.has(id)), off: (s.aiBackup.off || []).filter((id) => ids.has(id)), spread: !!s.aiBackup.spread, adaptive: !!s.aiBackup.adaptive, tokenCaps: Object.fromEntries(Object.entries(s.aiBackup.tokenCaps || {}).filter(([id, cap]) => ids.has(id) && Number.isSafeInteger(cap) && cap > 0)) } : null;
    if (!b) {
      // migration from <= 0.7.2: the AI the user picked stays first, the rest follow the default order
      const rest = provs.filter((p) => p.id !== s.activeProviderId).sort((x, y) => rankOf(x, isLocal) - rankOf(y, isLocal));
      const first = byId.get(s.activeProviderId);
      b = { order: [...(first ? [first.id] : []), ...rest.map((p) => p.id)], off: provs.filter((p) => p.type === 'mock' && p.id !== s.activeProviderId && provs.length > 1).map((p) => p.id), spread: false };
    }
    b.adaptive = !!b.adaptive; b.tokenCaps = b.tokenCaps || {};
    b.order = [...new Set(b.order)];
    for (const p of provs) {
      if (b.order.includes(p.id)) continue;
      // new provider: slot it in by default rank (Gemini, Groq, Mistral, OpenRouter, other cloud, local, mock)
      const r = rankOf(p, isLocal); const at = b.order.findIndex((id) => rankOf(byId.get(id), isLocal) > r);
      if (at < 0) b.order.push(p.id); else b.order.splice(at, 0, p.id);
      if (p.type === 'mock' && provs.length > 1) b.off.push(p.id);
    }
    b.off = [...new Set(b.off)];
    // something outside the list (older code paths, "Install & use" local AI) picked an AI directly: honour it as the new top choice
    const prevActive = s.aiBackup && 'active' in s.aiBackup ? s.aiBackup.active : undefined;
    if (prevActive !== undefined && s.activeProviderId && s.activeProviderId !== prevActive && ids.has(s.activeProviderId)) {
      b.order = [s.activeProviderId, ...b.order.filter((id) => id !== s.activeProviderId)]; b.off = b.off.filter((id) => id !== s.activeProviderId);
    }
    const firstOn = b.order.find((id) => !b.off.includes(id)) || null;
    b.active = firstOn;
    s.aiBackup = b; s.activeProviderId = firstOn; // legacy readers keep seeing "the" active AI
    if (JSON.stringify({ b, a: firstOn }) !== before) d.saveSettings(s);
    return { order: b.order, off: b.off, spread: b.spread, adaptive: b.adaptive, tokenCaps: b.tokenCaps, providers: b.order.map((id) => byId.get(id)) };
  }
  function saveConfig(patch = {}) {
    const s = d.getSettings(); const cur = config();
    const next = { order: Array.isArray(patch.order) ? patch.order.map(String) : cur.order, off: Array.isArray(patch.off) ? patch.off.map(String) : cur.off, spread: patch.spread === undefined ? cur.spread : !!patch.spread,
      adaptive: patch.adaptive === undefined ? cur.adaptive : !!patch.adaptive,
      tokenCaps: { ...cur.tokenCaps } };
    if (patch.tokenCaps && typeof patch.tokenCaps === 'object') {
      for (const id of cur.order) {
        if (!Object.hasOwn(patch.tokenCaps, id)) continue;
        const cap = Math.floor(Number(patch.tokenCaps[id]));
        if (cap > 0 && Number.isFinite(cap)) next.tokenCaps[id] = Math.min(1000000000, cap);
        else delete next.tokenCaps[id];
      }
    }
    // keep ids we did not get (never drop a provider by accident)
    for (const id of cur.order) if (!next.order.includes(id)) next.order.push(id);
    next.active = s.activeProviderId || null; s.aiBackup = next; d.saveSettings(s);
    config(); // re-sync activeProviderId with the first enabled AI
    return status();
  }
  function moveToTop(id) { const c = config(); return saveConfig({ order: [id, ...c.order.filter((x) => x !== id)], off: c.off.filter((x) => x !== id) }); }
  function setEnabled(id, on) { const c = config(); const off = c.off.filter((x) => x !== id); if (!on) off.push(id); return saveConfig({ off }); }
  function move(id, delta) { const c = config(); const o = [...c.order]; const i = o.indexOf(id); const j = i + delta; if (i < 0 || j < 0 || j >= o.length) return status(); [o[i], o[j]] = [o[j], o[i]]; return saveConfig({ order: o }); }

  function needsKey(p) { return !isLocal(p) && p.type !== 'mock'; }
  function blocked(p, t = now()) {
    const e = state().providers[p.id];
    if (needsKey(p) && !d.getKey(p.id)) return { why: 'nokey' };
    if (!e) return null;
    if (e.status === 'key') return { why: 'key', e };
    if ((e.status === 'limit' || e.status === 'error') && e.until > t) return { why: e.status, e };
    return null;
  }
  function enabledProviders() { const c = config(); return c.providers.filter((p) => p && !c.off.includes(p.id)); }
  /** The AI that answers next (first enabled one that is not cooling down). */
  function current(feature) { const list = feature ? orderFor(feature).list : enabledProviders(); return list.find((p) => !blocked(p)) || list[0] || null; }

  function rowText(p, b, e, t) {
    if (!b) return e && e.status === 'ok' ? 'OK' : e && (e.status === 'limit' || e.status === 'error') ? 'OK – ready again' : 'Not tested yet';
    if (b.why === 'nokey') return 'No key saved – add one';
    if (b.why === 'key') return 'Key problem – fix the key, then press Test';
    if (b.why === 'limit') return `${b.e.credits ? 'Out of credits' : 'Limit reached'} – retry at ${hhmm(b.e.until, t)}`;
    return `Error – retry at ${hhmm(b.e.until, t)}`;
  }
  const dailyUsage = (id, at = now()) => {
    const st = state(); st.usage ||= {};
    const day = new Date(at).toISOString().slice(0, 10);
    const old = st.usage[id];
    if (old?.day === day) return old;
    return (st.usage[id] = { day, reported: 0, estimated: 0 });
  };
  const reservations = new Map();
  function addUsage(id, at, usage, fallback) {
    const total = usage?.total_tokens ?? usage?.totalTokenCount;
    const input = usage?.prompt_tokens ?? usage?.input_tokens ?? usage?.promptTokenCount;
    const output = usage?.completion_tokens ?? usage?.output_tokens ?? usage?.candidatesTokenCount;
    const valid = (n) => Number.isFinite(n) && n >= 0;
    const daily = dailyUsage(id);
    if (daily.day !== new Date(at).toISOString().slice(0, 10)) return;
    if (valid(total)) daily.reported += total;
    else if (valid(input) && valid(output)) daily.reported += input + output;
    else daily.estimated += Math.max(fallback, (valid(input) ? input : 0) + (valid(output) ? output : 0));
  }
  function recordPerformance(provider, feature, ok, ms) {
    const e = entry(provider.id);
    e.performance ||= {};
    const previous = e.performance[feature];
    const p = previous && previous.model === provider.model ? previous : { samples: 0, success: 1, ms: 0 };
    e.performance[feature] = { model: provider.model, samples: p.samples + 1, success: p.success * 0.8 + (ok ? 0.2 : 0),
      ms: ok ? (p.ms ? p.ms * 0.8 + ms * 0.2 : ms) : p.ms };
  }
  const activeTasks = new Map();
  let taskSeq = 0;
  function activity() { return [...activeTasks.values()].map((x) => ({ ...x })); }
  function announce() { try { d.onActivity?.(activity()); } catch { /* UI only */ } }
  function status() {
    const c = config(); const t = now(); const cur = current();
    return {
      spread: c.spread, adaptive: c.adaptive, activity: activity(), activeId: cur ? cur.id : null,
      rows: c.providers.map((p, i) => {
        const b = blocked(p, t); const e = state().providers[p.id];
        const on = !c.off.includes(p.id);
        return { id: p.id, name: p.name, short: shortName(p), model: p.model || p.deployment || '', type: p.type, local: isLocal(p), position: i + 1, enabled: on,
          state: b ? (b.why === 'nokey' ? 'key' : b.why) : (e && e.status === 'ok') || (e && e.lastOk) ? 'ok' : 'untested', until: b && b.e ? b.e.until : 0,
          tokens: { ...dailyUsage(p.id, t), cap: c.tokenCaps[p.id] || 0 }, performance: e?.performance || {},
          text: rowText(p, b, e, t), detail: e && e.msg && b ? e.msg : '', active: !!(cur && cur.id === p.id && on) };
      }),
    };
  }

  function markOk(id) { const e = entry(id); Object.assign(e, { status: 'ok', until: 0, fails: 0, reason: '', msg: '', credits: false, lastOk: now(), at: now() }); persist(); }
  function reset(id) { delete state().providers[id]; persist(); }
  /** Record a failure; returns the classification. */
  function markFailure(p, err, signal) {
    const e = entry(p.id); const c = classify(err, p, { now: now(), fails: e.fails || 0, signal });
    if (c.kind === 'abort' || c.kind === 'content') return c;
    Object.assign(e, { status: c.kind, until: c.kind === 'key' ? 0 : c.until, fails: (e.fails || 0) + 1, reason: c.kind, credits: !!c.credits, daily: !!c.daily, msg: redact(err && err.message), at: now() });
    persist(); return c;
  }

  function allBusyError(lines, last) {
    const err = new Error(`None of your AIs can answer right now.\n${lines.map((l) => '• ' + l).join('\n')}\nAdd another AI or turn one on in Settings → Connect AI → AI backup list.`);
    err.code = 'AI_ALL_BUSY'; err.status = last && last.status; err.plain = true; return err;
  }
  function busyLine(p, b, t) {
    const n = shortName(p);
    if (b.why === 'budget') return `${n}: the request would exceed the configured daily token budget`;
    if (b.why === 'nokey') return `${n}: no key saved`;
    if (b.why === 'key') return `${n}: key problem – fix the key, then press Test`;
    return `${n}: ${b.why === 'limit' ? (b.e.credits ? 'out of credits' : 'limit reached') : 'error'} – back at ${hhmm(b.e.until, t)}`;
  }

  /**
   * Send one request through the backup list.
   * @param {object|null} prov  the AI the caller prepared the request for (decides privacy: a request for a local AI
   *                            stays on local AIs unless the user allowed sharing with cloud AIs or opts.public is set).
   * @param {Array} messages
   * @param {object} opts       providers.chat options, plus onToken (streaming), public, localOnly.
   */
  // v0.13.0 per-key request pacing (in memory): a free key may not be hammered faster than its provider allows, so a burst
  // moves on to the next key instead of earning a 429 (which would put the key on a long cooldown).
  const sent = new Map();
  function paceCap(p) { const s = d.getSettings(); const o = s.aiLimits && Number(s.aiLimits.perMinute); if (o > 0) return o; const t = tierOf(p, d.presets || [], isLocal); return t === 'local' ? 0 : t === 'free' ? 20 : 120; }
  function paced(p, t) {
    const cap = paceCap(p); if (!cap) return null;
    const q = (sent.get(p.id) || []).filter((x) => x > t - 60e3); sent.set(p.id, q);
    return q.length >= cap ? { why: 'limit', e: { until: q[0] + 60e3, credits: false }, local: true } : null;
  }
  const notePaced = (p, t) => { const q = sent.get(p.id) || []; q.push(t); sent.set(p.id, q); };

  const REASON = { limit: 'limit reached', credits: 'out of credits', key: 'key problem', error: 'not answering', timeoutErr: 'did not answer in time' };
  function reasonShort(c) { if (!c) return 'unavailable'; if (c.kind === 'limit') return c.credits ? REASON.credits : REASON.limit; if (c.kind === 'key') return REASON.key; if (c.kind === 'error') return c.timeout ? REASON.timeoutErr : c.status === 404 ? 'model not found' : REASON.error; return 'could not handle the request'; }

  /** The enabled AIs in the order a request for `feature` would try them (per-feature default / Free-first / Paid-first applied). */
  function orderFor(feature, base) {
    const list = base || enabledProviders();
    const cfg = feature ? normalizeFeatures(d.getSettings().aiFeatures, d.getSettings().providers || [])[feature] : null;
    return { list: orderForFeature(list, cfg, { presets: d.presets || [], isLocal }), custom: featureIsCustom(cfg), cfg };
  }
  let lastTask = null;

  /**
   * Send one request through the backup list.
   * @param {object|null} prov  the AI the caller prepared the request for (decides privacy: a request for a local AI
   *                            stays on local AIs unless the user allowed sharing with cloud AIs or opts.public is set).
   * @param {Array} messages
   * @param {object} opts       providers.chat options, plus onToken (streaming), public, localOnly, feature ('browser'|'trade').
   *
   * v0.13.0 resume: the router keeps a provider-neutral task state (system + messages + the partial answer already streamed).
   * If an AI fails part-way (limit, 429, credits, key, network), the next AI gets the same messages + the partial answer as its
   * own turn + a "continue from here" instruction, with the context trimmed to ITS window; its tokens continue the stream and
   * the final text is partial + continuation. A switch notice says who took over and why.
   */
  async function chat(prov, messages, opts = {}) {
    const c = config();
    let list = c.providers.filter((p) => p && !c.off.includes(p.id));
    if (prov && !list.some((p) => p.id === prov.id)) list = [prov, ...list]; // explicit pick (e.g. Test) even if switched off
    if (!list.length) throw Object.assign(new Error('No AI is turned on. Open Settings → Connect AI and turn one on in the AI backup list.'), { code: 'AI_NONE', plain: true });
    const s = d.getSettings();
    const localOnly = opts.localOnly !== undefined ? !!opts.localOnly : !!(prov && isLocal(prov) && !s.shareProfileWithCloud && !opts.public);
    if (localOnly) list = list.filter((p) => isLocal(p));
    const feat = opts.feature && !opts.direct ? orderFor(opts.feature, list) : { list, custom: false };
    if (feat.custom) list = feat.list;
    else if (c.adaptive && !opts.direct) {
      const feature = opts.feature || 'browser';
      const score = (p) => {
        const previous = state().providers[p.id]?.performance?.[feature];
        const stat = previous && previous.model === p.model ? previous : null;
        const running = activity().filter((task) => task.providerId === p.id).length;
        return (stat?.ms || 1800) + (1 - (stat?.success ?? 0.9)) * 8000 + running * 2000;
      };
      const tier = (p) => isLocal(p) ? 2 : tierOf(p, d.presets || [], isLocal) === 'free' ? 0 : 1;
      list.sort((a, b) => tier(a) - tier(b) || score(a) - score(b));
    }
    else if (c.spread) {
      // round-robin across cloud AIs; local AIs stay last as the final fallback
      const cloud = list.filter((p) => !isLocal(p)); const local = list.filter((p) => isLocal(p));
      const st0 = state(); const k = cloud.length ? st0.rr % cloud.length : 0; st0.rr = (st0.rr + 1) % 1e6;
      list = [...cloud.slice(k), ...cloud.slice(0, k), ...local];
    } else if (prov) list = [list.find((p) => p.id === prov.id), ...list.filter((p) => p.id !== prov.id)].filter(Boolean);
    const base = { ...opts }; delete base.onToken; delete base.public; delete base.localOnly; delete base.feature; delete base.direct; delete base.resume; const { onToken } = opts;
    if (!base.timeoutMs) base.timeoutMs = 60000;
    const skipped = []; const failed = []; let contentRetries = 0; let last = null;
    const task = { feature: opts.feature || 'browser', system: messages.filter((m) => m.role === 'system').length, turns: messages.filter((m) => m.role !== 'system').length, partial: '', hops: [] };
    lastTask = task; // provider-neutral progress (never contains keys); read by status()
    const canResume = opts.resume !== false && typeof onToken === 'function';
    const requestId = ++taskSeq;
    const activityRow = { id: requestId, feature: opts.feature || 'browser', phase: 'routing', startedAt: now() };
    activeTasks.set(requestId, activityRow); announce();
    try {
      for (const p of list) {
        const b = blocked(p) || paced(p, now());
        if (b) { skipped.push({ p, b }); continue; }
        const before = task.partial; let emitted = false;
        const o = { ...base };
        let sendMsgs = before ? resumeMessages(messages, before) : messages;
        const win = ctxTokensFor(p, isLocal); const fit = fitMessages(sendMsgs, win - (o.maxTokens || 1024));
        sendMsgs = fit.messages;
        if (typeof onToken === 'function') o.onToken = (tok) => { emitted = true; task.partial += tok; onToken(tok); };
        const at = now();
        const inputEstimate = sendMsgs.reduce((n, m) => n + estimateTokens(m), 0);
        const reserve = inputEstimate + (o.maxTokens || 1024);
        const daily = dailyUsage(p.id, at);
        const reserveKey = p.id + ':' + daily.day;
        const held = reservations.get(reserveKey) || 0;
        if (c.tokenCaps[p.id] && daily.reported + daily.estimated + held + reserve > c.tokenCaps[p.id]) {
          skipped.push({ p, b: { why: 'budget' } }); continue;
        }
        reservations.set(reserveKey, held + reserve);
        Object.assign(activityRow, { phase: failed.length ? 'retrying' : 'working', providerId: p.id, provider: shortName(p), model: p.model || '' });
        announce();
        try {
          notePaced(p, at);
          const res = await d.chatImpl(p, d.getKey(p.id), sendMsgs, o);
          addUsage(p.id, at, res?.usage, inputEstimate + estimateTokens({ content: res?.text || '' }));
          recordPerformance(p, activityRow.feature, true, now() - at);
          markOk(p.id);
          const from = failed.length ? failed[failed.length - 1] : null;
          const st1 = state();
          let notice = null;
          const resumed = !!before;
          if (from) notice = { from: { id: from.p.id, name: shortName(from.p) }, to: { id: p.id, name: shortName(p), model: p.model || '' }, reason: from.c.kind, resumed, trimmed: fit.trimmed, text: `Switched from ${shortName(from.p)} to ${shortName(p)}: ${reasonShort(from.c)}${resumed ? ' – continuing where it stopped' : ''}${fit.trimmed ? ' (older messages shortened to fit)' : ''}.` };
          else if (!c.spread && !feat.custom && st1.lastUsed && st1.lastUsed !== p.id && list[0] && list[0].id === p.id) notice = { from: { id: st1.lastUsed }, to: { id: p.id, name: shortName(p) }, reason: 'back', text: `${shortName(p)} is available again, so Jiv switched back to it.` };
          if (st1.lastUsed !== p.id) { st1.lastUsed = p.id; persist(); }
          if (notice && d.onSwitch) { try { d.onSwitch(notice); } catch { /* UI only */ } }
          task.hops.push({ id: p.id, ok: true });
          const text = before ? before + String((res && res.text) || '') : res && res.text;
          return { ...res, text, via: { id: p.id, name: p.name, short: shortName(p), model: p.model || '', local: isLocal(p) }, switched: notice, resumed };
        } catch (e) {
          last = e;
          const cls = markFailure(p, e, opts.signal);
          task.hops.push({ id: p.id, ok: false, kind: cls.kind });
          if (emitted || e?.partial) addUsage(p.id, at, null, inputEstimate + estimateTokens({ content: e?.partial || task.partial.slice(before.length) }));
          if (cls.kind === 'error' || cls.kind === 'limit' || cls.kind === 'key') recordPerformance(p, activityRow.feature, false, 0);
          persist();
          if (cls.kind === 'abort') throw e;
          // part of the answer already reached the caller: carry it to the next AI (unless the caller opted out)
          if (emitted && !canResume) { e.noSwitch = true; throw e; }
          if (cls.kind === 'content') { if (emitted) { e.noSwitch = true; throw e; } contentRetries += 1; if (contentRetries > 1) throw e; }
          failed.push({ p, c: cls, e });
        } finally {
          const left = (reservations.get(reserveKey) || 0) - reserve;
          if (left > 0) reservations.set(reserveKey, left);
          else reservations.delete(reserveKey);
        }
      }
      if (failed.length === 1 && !skipped.length && list.length === 1) throw last; // a single AI: keep its own error (old behaviour)
      const tt = now();
      const lines = [...failed.map(({ p }) => { const b = blocked(p, tt); return b ? busyLine(p, b, tt) : `${shortName(p)}: could not answer (${redact(last && last.message).slice(0, 80)})`; }), ...skipped.map(({ p, b }) => busyLine(p, b, tt))];
      if (localOnly && c.providers.some((p) => !isLocal(p) && !c.off.includes(p.id))) lines.push('Cloud AIs were not tried because this request includes your personal details (Settings → privacy).');
      const err = allBusyError(lines, last);
      if (task.partial) { err.partial = task.partial; err.message += '\nThe part of the answer written so far was kept.'; }
      throw err;
    } finally { activeTasks.delete(requestId); announce(); }
  }

  return { chat, activity, orderFor, lastTask: () => (lastTask ? { ...lastTask, hops: lastTask.hops.slice() } : null), config, saveConfig, moveToTop, setEnabled, move, status, current, markOk, markFailure, reset, classify: (e, p) => classify(e, p, { now: now() }), _state: state };
}

module.exports = { createFailover, classify, resetTimeFrom, parseDuration, rankOf, presetOf, nextLocalMidnight, nextPacificMidnight, redact, hhmm, shortName };
