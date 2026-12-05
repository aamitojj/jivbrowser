'use strict';
/**
 * Optional mouse gestures (right-button drag). Pure recognition + allowlists.
 * Main process validates every action against ALLOWED_ACTIONS before running it.
 * Gestures never submit forms, confirm trades, or click buttons.
 */

const ALLOWED_ACTIONS = Object.freeze(['back', 'forward', 'reload', 'scrollTop', 'scrollBottom', 'closeTab']);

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
});

function clampThreshold(n, fallback = 40) {
  const x = Number(n);
  if (!Number.isFinite(x)) return fallback;
  return Math.max(16, Math.min(120, Math.round(x)));
}

function sanitizeConfig(raw, cur = {}) {
  const c = cur && typeof cur === 'object' ? cur : {};
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : !!c.enabled,
    thresholdPx: 'thresholdPx' in r ? clampThreshold(r.thresholdPx) : clampThreshold(c.thresholdPx, 40),
  };
}

function defaults() {
  return { enabled: false, thresholdPx: 40 };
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

  const key2 = dirs.length >= 2 ? `${dirs[0]}-${dirs[1]}` : null;
  const action = (key2 && map[key2]) || map[dirs[0]] || null;
  if (!action || !ALLOWED_ACTIONS.includes(action)) return null;
  return { action, path: dirs.slice(0, 2), label: ACTION_LABELS[action] || action, key: key2 || dirs[0] };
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
  // rough payment / checkout path check (never act on these)
  try {
    const path = new URL(u).pathname.toLowerCase();
    if (/\/(checkout|payment|pay|billing|cart\/checkout|3dsecure|acs)\b/.test(path)) return false;
  } catch { /* ignore */ }
  return /^https?:/i.test(u) || /^file:/i.test(u);
}

function validateAction(action) {
  return ALLOWED_ACTIONS.includes(String(action || '')) ? String(action) : null;
}

module.exports = {
  ALLOWED_ACTIONS, DEFAULT_MAP, ACTION_LABELS,
  defaults, sanitizeConfig, clampThreshold,
  cardinal, recognize, isEditableTarget, hasTextSelection,
  pageAllowsGestures, validateAction,
};
