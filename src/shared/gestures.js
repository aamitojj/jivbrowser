'use strict';
/**
 * Optional mouse gestures (right-button drag). Pure recognition + allowlists.
 * Main process validates every action against ALLOWED_ACTIONS before running it.
 * Gestures never submit forms, confirm trades, or click buttons.
 */

const ALLOWED_ACTIONS = Object.freeze(['back', 'forward', 'reload', 'scrollTop', 'scrollBottom', 'closeTab',
  'newTab', 'reopenTab', 'nextTab', 'prevTab', 'duplicateTab', 'stop', 'fullscreen', 'zoomIn', 'zoomOut', 'downloads', 'none']);

/** Default mapping: primary direction (and a couple of simple two-stroke shapes). */
const DEFAULT_MAP = Object.freeze({
  left: 'back',
  right: 'forward',
  up: 'scrollTop',
  down: 'scrollBottom',
  'down-right': 'closeTab',
  'up-down': 'reload',
});

const ACTION_LABELS = Object.freeze({
  back: 'Back',
  forward: 'Forward',
  reload: 'Reload',
  scrollTop: 'Scroll to top',
  scrollBottom: 'Scroll to bottom',
  closeTab: 'Close tab',
  newTab: 'New tab',
  reopenTab: 'Reopen closed tab',
  nextTab: 'Next tab',
  prevTab: 'Previous tab',
  duplicateTab: 'Duplicate tab',
  stop: 'Stop loading',
  fullscreen: 'Full screen',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  downloads: 'Downloads',
  none: 'Do nothing',
});

/** v0.14: rocker gestures (hold one mouse button, click the other). */
const ROCKER_DEFAULTS = Object.freeze({ leftThenRight: 'forward', rightThenLeft: 'back' });

function clampThreshold(n, fallback = 40) {
  const x = Number(n);
  if (!Number.isFinite(x)) return fallback;
  return Math.max(16, Math.min(120, Math.round(x)));
}

const boolOr = (v, d) => (typeof v === 'boolean' ? v : d);

/** Shape keys: 1–3 strokes of up/down/left/right, e.g. "down-right". */
function validShape(k) { return /^(up|down|left|right)(-(up|down|left|right)){0,2}$/.test(String(k || '')); }

/** Custom mapping: only valid shapes and allowlisted actions; unknown entries are dropped. */
function sanitizeMap(raw, fallback = DEFAULT_MAP) {
  // Custom entries override the defaults shape by shape; "none" switches a default shape off.
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...fallback };
  const out = { ...fallback };
  for (const [k, v] of Object.entries(raw).slice(0, 40)) {
    if (!validShape(k)) continue;
    const a = validateAction(v);
    if (a) out[k] = a;
  }
  return out;
}
function sanitizeRocker(raw, cur) {
  const c = cur && typeof cur === 'object' ? cur : {};
  const r = raw && typeof raw === 'object' ? raw : {};
  const pick = (k) => validateAction(k in r ? r[k] : c[k]) || ROCKER_DEFAULTS[k];
  return {
    enabled: boolOr(r.enabled, boolOr(c.enabled, false)),
    leftThenRight: pick('leftThenRight'),
    rightThenLeft: pick('rightThenLeft'),
  };
}

function sanitizeConfig(raw, cur = {}) {
  const c = cur && typeof cur === 'object' ? cur : {};
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : !!c.enabled,
    thresholdPx: 'thresholdPx' in r ? clampThreshold(r.thresholdPx) : clampThreshold(c.thresholdPx, 40),
    trail: boolOr(r.trail, boolOr(c.trail, true)),
    map: sanitizeMap('map' in r ? r.map : c.map),
    rocker: sanitizeRocker(r.rocker, c.rocker),
  };
}

function defaults() {
  return { enabled: false, thresholdPx: 40, trail: true, map: { ...DEFAULT_MAP }, rocker: { enabled: false, ...ROCKER_DEFAULTS } };
}

/** Cardinalise a displacement; null if below threshold. */
function cardinal(dx, dy, threshold) {
  const ax = Math.abs(dx); const ay = Math.abs(dy);
  if (ax < threshold && ay < threshold) return null;
  if (ax >= ay) return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'up' : 'down';
}

/**
 * Recognise a gesture from a list of {x,y} points (pointer path while RMB held).
 * Returns { action, path, label } or null when motion is too small / unknown.
 */
function recognize(points, { thresholdPx = 40, map = DEFAULT_MAP } = {}) {
  const thr = clampThreshold(thresholdPx);
  if (!Array.isArray(points) || points.length < 2) return null;
  const a = points[0]; const b = points[points.length - 1];
  const totalDx = b.x - a.x; const totalDy = b.y - a.y;

  // Build a short sequence of direction changes along the path.
  // Each stroke must itself clear the threshold, so a two-stroke gesture
  // (e.g. up then down = reload) is valid even when start≈end.
  const dirs = [];
  let last = null;
  let anchor = a;
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    travelled += Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y);
    const d = cardinal(p.x - anchor.x, p.y - anchor.y, thr);
    if (!d) continue;
    if (d !== last) { dirs.push(d); last = d; anchor = p; }
    else anchor = p; // extend same stroke
    if (dirs.length >= 3) break;
  }
  if (!dirs.length) {
    // Single net displacement only when no stroke cleared the threshold stepwise
    if (Math.hypot(totalDx, totalDy) < thr && travelled < thr) return null;
    const d = cardinal(totalDx, totalDy, thr);
    if (d) dirs.push(d);
  }
  if (!dirs.length) return null;

  // Longest matching shape wins (a custom three-stroke shape beats its two-stroke prefix, which beats the first stroke).
  let action = null; let key = null;
  for (let n = Math.min(3, dirs.length); n >= 1; n--) {
    const k = dirs.slice(0, n).join('-');
    if (map && map[k] && ALLOWED_ACTIONS.includes(map[k])) { action = map[k]; key = k; break; }
  }
  if (!action || action === 'none') return action === 'none' ? { action: 'none', path: dirs.slice(0, 3), label: '', key } : null;
  return { action, path: dirs.slice(0, 3), label: ACTION_LABELS[action] || action, key };
}

function isEditableTarget(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = (el.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (el.isContentEditable) return true;
  if (el.closest && el.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"],[role="textbox"]')) return true;
  return false;
}

function hasTextSelection() {
  try {
    const g = typeof globalThis !== 'undefined' ? globalThis : null;
    const sel = g && typeof g.getSelection === 'function' ? g.getSelection() : null;
    return !!(sel && String(sel.toString() || '').trim());
  } catch { return false; }
}

/**
 * Hosts / pages where gestures must never run (login, payment, captcha, internal, visa).
 * `isProtectedVisaHost` / `isNoActHost` / `isChallengeHost` are injected so this stays pure.
 */
function pageAllowsGestures(url, opts = {}) {
  if (!opts.enabled) return false;
  const u = String(url || '');
  if (!u || u === 'about:blank') return false;
  if (/^jiv:/i.test(u) || /^chrome:/i.test(u) || /^devtools:/i.test(u)) return false;
  if (typeof opts.isProtectedVisaHost === 'function' && opts.isProtectedVisaHost(u)) return false;
  if (typeof opts.isNoActHost === 'function' && opts.isNoActHost(u)) return false;
  if (typeof opts.isChallengeUrl === 'function' && opts.isChallengeUrl(u)) return false;
  if (isTradingUrl(u)) return false; // Jiv Trade / Kite pages: never take over the mouse
  // rough payment / checkout path check (never act on these)
  try {
    const path = new URL(u).pathname.toLowerCase();
    if (/\/(checkout|payment|pay|billing|cart\/checkout|3dsecure|acs)\b/.test(path)) return false;
  } catch { /* ignore */ }
  return /^https?:/i.test(u) || /^file:/i.test(u);
}

function isTradingUrl(url) {
  try { const h = new URL(String(url || '')).hostname.toLowerCase(); return /(^|\.)zerodha\.com$/.test(h) || /(^|\.)kite\.trade$/.test(h); } catch { return false; }
}

function validateAction(action) {
  return ALLOWED_ACTIONS.includes(String(action || '')) ? String(action) : null;
}

module.exports = {
  ALLOWED_ACTIONS, DEFAULT_MAP, ACTION_LABELS, ROCKER_DEFAULTS, sanitizeMap, sanitizeRocker, validShape, isTradingUrl,
  defaults, sanitizeConfig, clampThreshold,
  cardinal, recognize, isEditableTarget, hasTextSelection,
  pageAllowsGestures, validateAction,
};
