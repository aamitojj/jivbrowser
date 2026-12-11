'use strict';
/**
 * Sleeping tabs (v0.14.0): decide which background tabs may be put to sleep (their page is unloaded to free memory)
 * and when the idle limit shrinks because the computer is short of memory.
 *
 * Never slept: the active tab, pinned tabs, tabs playing audio/video, tabs with unsaved form input, tabs that asked to
 * confirm leaving (beforeunload), tabs that are loading, crashed tabs, Jiv pages (jiv://) and trading sites
 * (Zerodha / Kite), DevTools windows, and tabs the user marked "never sleep".
 * Pure module: no Electron.
 */

const DEFAULTS = Object.freeze({ enabled: true, minutes: 30, memorySaver: true });
const MINUTE_CHOICES = Object.freeze([5, 15, 30, 60, 120, 240]);

const bool = (v, d) => (typeof v === 'boolean' ? v : d);

function normalize(cur, patch) {
  const c = cur && typeof cur === 'object' ? cur : {};
  const p = patch && typeof patch === 'object' ? patch : {};
  const pick = (k) => (k in p ? p[k] : c[k]);
  const m = Math.round(Number(pick('minutes')));
  return {
    enabled: bool(pick('enabled'), DEFAULTS.enabled),
    minutes: MINUTE_CHOICES.includes(m) ? m : DEFAULTS.minutes,
    memorySaver: bool(pick('memorySaver'), DEFAULTS.memorySaver),
  };
}

/** Trading sites whose tabs are never slept (a sleeping Kite tab would drop its live feed / order ticket). */
function isTradingUrl(url) {
  try { const h = new URL(String(url || '')).hostname.toLowerCase(); return /(^|\.)zerodha\.com$/.test(h) || /(^|\.)kite\.trade$/.test(h); } catch { return false; }
}

/**
 * Memory pressure from process.getSystemMemoryInfo() ({ total, free } in KB) and, optionally, app.getAppMetrics().
 * Returns { level: 'normal'|'moderate'|'critical', freeRatio, browserMB }.
 */
function memoryPressure(sys, metrics) {
  const total = Number(sys && sys.total) || 0; const free = Number(sys && sys.free) || 0;
  const freeRatio = total > 0 ? free / total : 1;
  let browserMB = 0;
  for (const m of Array.isArray(metrics) ? metrics : []) browserMB += (Number(m && m.memory && m.memory.workingSetSize) || 0) / 1024;
  let level = 'normal';
  if (freeRatio < 0.08 || free < 600 * 1024) level = 'critical';
  else if (freeRatio < 0.18 || free < 1500 * 1024) level = 'moderate';
  return { level, freeRatio, browserMB: Math.round(browserMB) };
}

/** Idle limit (ms) after applying memory pressure. Critical: a quarter of the limit (min 2 min); moderate: half (min 5). */
function idleLimitMs(cfg, pressure) {
  const base = normalize(cfg).minutes * 60000;
  if (!normalize(cfg).memorySaver || !pressure || pressure.level === 'normal') return base;
  if (pressure.level === 'critical') return Math.max(2 * 60000, Math.round(base / 4));
  return Math.max(5 * 60000, Math.round(base / 2));
}

/**
 * Why a tab cannot sleep (string) or null when it may.
 * t: { active, pinned, audible, mediaPlaying, dirtyForm, beforeUnload, loading, crashed, url, devTools, neverSleep, sleeping }
 */
function blockReason(t, cfg) {
  if (!normalize(cfg).enabled) return 'disabled';
  if (!t) return 'missing';
  if (t.sleeping) return 'sleeping';
  if (t.active) return 'active';
  if (t.pinned) return 'pinned';
  if (t.neverSleep) return 'never-sleep';
  if (t.audible || t.mediaPlaying) return 'media';
  if (t.dirtyForm) return 'unsaved-form';
  if (t.beforeUnload) return 'beforeunload';
  if (t.loading) return 'loading';
  if (t.crashed) return 'crashed';
  if (t.devTools) return 'devtools';
  const u = String(t.url || '');
  if (!u || u === 'about:blank') return 'blank';
  if (/^(jiv|chrome|devtools|chrome-extension):/i.test(u)) return 'internal';
  if (isTradingUrl(u)) return 'trading';
  return null;
}

/** Tabs to sleep now, oldest-idle first. Under critical pressure the active-time check still applies to the limit. */
function pickToSleep(list, cfg, pressure, now = Date.now()) {
  const limit = idleLimitMs(cfg, pressure);
  return (list || [])
    .filter((t) => !blockReason(t, cfg) && now - (t.lastActive || t.created || now) >= limit)
    .sort((a, b) => (a.lastActive || 0) - (b.lastActive || 0));
}

module.exports = { DEFAULTS, MINUTE_CHOICES, normalize, isTradingUrl, memoryPressure, idleLimitMs, blockReason, pickToSleep };
