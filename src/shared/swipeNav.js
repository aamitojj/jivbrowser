'use strict';
/**
 * Two-finger touchpad swipe → Back / Forward (Chrome-style), recognised from ordinary `wheel` events.
 *
 * Why wheel events: Electron 45 has no Windows/Linux touchpad-swipe API (BrowserWindow 'swipe' is macOS-only and
 * needs the old 3-finger setting; 'app-command' is for mouse/keyboard back buttons). A Windows precision touchpad
 * delivers two-finger movement to the page as wheel events with deltaX, already in the user's OS scroll direction.
 * A tilting mouse wheel produces the same events; we cannot tell them apart and do not pretend to.
 *
 * Rules (pure, unit-tested):
 *  - one "burst" = wheel events with gaps < burstGapMs. Only the start of a burst decides who owns it: if the page or any
 *    scrollable ancestor can still scroll horizontally in that direction, or the page called preventDefault, the whole
 *    burst belongs to the page and we never navigate (no stealing carousels/tables/page scroll).
 *  - mostly-horizontal only; vertical movement, ctrl (pinch-zoom), shift/alt/meta, editable targets, selected text,
 *    canvas/maps/apps and overscroll-behavior-x: none|contain opt out.
 *  - preview arrow while the distance grows; reversing below half the threshold or going vertical cancels.
 *  - fires at most once, when the burst ends (fingers lifted ⇒ wheel stream stops), then a cooldown also swallows the
 *    trailing momentum events.
 */
const DEFAULTS = Object.freeze({ thresholdPx: 160, burstGapMs: 160, cooldownMs: 900, ratio: 2.2, maxBurstMs: 1500 });
// WheelEvent.deltaMode: 0 = pixels, 1 = lines, 2 = pages. Chromium scrolls 40 px per line step (kPixelsPerLineStep);
// a page is one viewport width/height. Everything below works in pixels.
const PX_PER_LINE = 40;
function toPx(delta, mode, pagePx) {
  const d = Number(delta) || 0;
  if (mode === 1) return d * PX_PER_LINE;
  if (mode === 2) return d * (Number(pagePx) > 0 ? Number(pagePx) : 800);
  return d;
}

function createRecognizer(opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  let b = null; // current burst
  let coolUntil = 0; let lastT = -Infinity;
  const out = (state, extra = {}) => ({ state, ...extra });

  function begin(ev) {
    const dir = ev.dx < 0 ? 'back' : 'forward';
    // No ownership snapshot for this burst (e.g. a lift timer ran late) ⇒ unknown ⇒ never ours.
    const owner = ev.pageOwned === undefined ? 'blocked' : ev.pageOwned ? 'page' : ev.blocked ? 'blocked' : 'us';
    b = { t0: ev.t, ax: 0, ay: 0, dir, owner, cancelled: false };
  }

  /** ev: { t, dx, dy, ctrl, shift, alt, meta, deltaMode, defaultPrevented, blocked, pageOwned } (pageOwned/blocked only needed on the first event of a burst) */
  function feed(ev) {
    const t = Number(ev.t) || 0;
    const gap = t - lastT; lastT = t;
    if (t < coolUntil) { coolUntil = Math.max(coolUntil, t + o.burstGapMs); b = null; return out('cooldown'); } // momentum guard: keeps extending while events keep coming
    if (!b || gap > o.burstGapMs) {
      b = null;
      if (ev.ctrl || ev.shift || ev.alt || ev.meta) { b = { owner: 'blocked', ax: 0, ay: 0, t0: t }; return out('idle'); }
      if (!ev.dx || Math.abs(ev.dx) < Math.abs(ev.dy) * o.ratio) { b = { owner: 'vertical', ax: 0, ay: 0, t0: t }; return out('idle'); }
      begin({ ...ev, blocked: ev.blocked || ev.defaultPrevented });
    }
    if (b.owner !== 'us' || b.cancelled) return out('idle');
    if (ev.ctrl || ev.shift || ev.alt || ev.meta || ev.defaultPrevented) { b.cancelled = true; return out('cancel', { reason: 'modifier-or-page' }); }
    b.ax += Number(ev.dx) || 0; b.ay += Math.abs(Number(ev.dy) || 0);
    const along = b.dir === 'back' ? -b.ax : b.ax;
    if (b.ay > 40 && b.ay * o.ratio > Math.abs(b.ax)) { b.cancelled = true; return out('cancel', { reason: 'vertical' }); }
    if (along < 0 || (b.peak >= o.thresholdPx && along < o.thresholdPx / 2)) { b.cancelled = true; return out('cancel', { reason: 'reversed' }); }
    if (t - b.t0 > o.maxBurstMs) { b.cancelled = true; return out('cancel', { reason: 'too-long' }); }
    b.peak = Math.max(b.peak || 0, along);
    return out('preview', { dir: b.dir, progress: Math.min(1, along / o.thresholdPx) });
  }

  /** Call when no wheel event arrived for burstGapMs (fingers lifted). */
  function end(t) {
    const cur = b; b = null;
    if (!cur || cur.owner !== 'us' || cur.cancelled) return out('idle');
    const along = cur.dir === 'back' ? -cur.ax : cur.ax;
    if (along >= o.thresholdPx) { coolUntil = (Number(t) || 0) + o.cooldownMs; return out('fire', { dir: cur.dir }); }
    return out('cancel', { reason: 'short' });
  }
  /** Explicit cancel (blur, setting turned off): drop the burst without firing; an active cooldown is kept. */
  function reset() { b = null; }
  return { feed, end, reset, options: o };
}

/**
 * Event plumbing used by the page preload (kept here so it is unit-testable without a browser).
 * During dispatch we only SNAPSHOT: time, deltas, modifiers and — for the first event of a burst — who owns the
 * scroll (classified before the browser's default scroll moves anything, so a carousel at its edge is judged correctly).
 * The decision runs in the NEXT TASK (setTimeout 0), after every listener, including page listeners added later
 * on window, has run, so `defaultPrevented` is final. A microtask would not do: it can run between listeners.
 * Tasks run in FIFO order, so events are processed in dispatch order, and the lift timer is armed only from
 * processed events, so it always follows them.
 */
function createWheelPipeline({ rec, classify, isAllowed, pageSize = () => ({ w: 800, h: 600 }), debug = () => {}, schedule = (fn, ms) => setTimeout(fn, ms), unschedule = (h) => clearTimeout(h), onPreview = () => {}, onHide = () => {}, onFire = () => {}, onBurstStart = () => {} }) {
  let endTimer = null; let lastDispatchT = -Infinity;
  const finish = (t) => { endTimer = null; onHide(); if (!isAllowed()) { rec.reset(); debug('end', { state: 'disallowed' }); return; } const r = rec.end(t); debug('end', r); if (r.state === 'fire') onFire(r.dir); };
  function handle(e, t) {
    if (!e || !e.isTrusted || !isAllowed()) return;
    const ps = pageSize() || {};
    const snap = { t, dx: toPx(e.deltaX, e.deltaMode, ps.w), dy: toPx(e.deltaY, e.deltaMode, ps.h), ctrl: !!e.ctrlKey, shift: !!e.shiftKey, alt: !!e.altKey, meta: !!e.metaKey, deltaMode: e.deltaMode };
    if (t - lastDispatchT > rec.options.burstGapMs && e.deltaX) { // first event of a burst: ownership snapshot before default scroll
      const c = classify(e.target, e.deltaX < 0 ? -1 : 1) || {};
      snap.pageOwned = !!c.pageOwned; snap.blocked = !!c.blocked; onBurstStart();
      debug('burst-start', { dx: snap.dx, dy: snap.dy, deltaMode: e.deltaMode, pageOwned: snap.pageOwned, blocked: c.blocked || false });
    }
    lastDispatchT = t;
    schedule(() => {
      if (!isAllowed()) { cancel(); return; }
      const r = rec.feed({ ...snap, defaultPrevented: !!e.defaultPrevented }); // final value: every listener has run
      debug('feed', { dx: snap.dx, state: r.state, progress: r.progress, reason: r.reason });
      if (r.state === 'preview') onPreview(r.dir, r.progress); else if (r.state === 'cancel' || r.state === 'cooldown') onHide();
      if (endTimer) unschedule(endTimer);
      endTimer = schedule(() => finish(t + rec.options.burstGapMs), rec.options.burstGapMs);
    }, 0);
  }
  function cancel() { if (endTimer) { unschedule(endTimer); endTimer = null; } rec.reset(); onHide(); }
  return { handle, cancel };
}

// ---------------- DOM helpers (take plain objects so they can be tested without a browser) ----------------

const SCROLLABLE = /^(auto|scroll|overlay)$/;
/** Can this element still scroll horizontally in direction sign (-1 = left, +1 = right)? Handles RTL negative scrollLeft. */
function canScrollX(el, sign, getStyle) {
  if (!el) return false;
  const max = (el.scrollWidth || 0) - (el.clientWidth || 0);
  if (max <= 1) return false;
  const st = getStyle(el) || {};
  if (!el.isRoot && !SCROLLABLE.test(st.overflowX || '')) return false;
  if (el.isRoot && /^(hidden|clip)$/.test(st.overflowX || '')) return false;
  const p = Number(el.scrollLeft) || 0;
  const rtl = st.direction === 'rtl';
  const lo = rtl ? -max : 0; const hi = rtl ? 0 : max;
  return sign < 0 ? p > lo + 1 : p < hi - 1;
}

/** Walk target → root. Returns { pageOwned, blocked } for the first event of a burst. */
function classifyTarget(target, sign, { getStyle, root, isEditable, hasSelection } = {}) {
  if (isEditable && isEditable(target)) return { pageOwned: false, blocked: 'editable' };
  if (hasSelection && hasSelection()) return { pageOwned: false, blocked: 'selection' };
  let el = target; let guard = 0;
  while (el && guard++ < 64) {
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'canvas' || tag === 'iframe' || tag === 'embed' || tag === 'object' || (el.getAttribute && /^(application|slider)$/.test(el.getAttribute('role') || ''))) return { pageOwned: false, blocked: 'interactive' };
    const st = getStyle(el) || {};
    if (canScrollX(el === root ? { ...pick(el), isRoot: true } : el, sign, () => st)) return { pageOwned: true, blocked: false };
    if (/^(none|contain)$/.test(st.overscrollBehaviorX || '')) return { pageOwned: false, blocked: 'overscroll-behavior' };
    if (el === root) break;
    el = el.parentElement || (el !== root ? root : null);
  }
  return { pageOwned: false, blocked: false };
}
const pick = (el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollLeft: el.scrollLeft, tagName: el.tagName });

function sanitizeConfig(raw) { const r = raw && typeof raw === 'object' ? raw : {}; return { enabled: typeof r.enabled === 'boolean' ? r.enabled : true }; }

module.exports = { DEFAULTS, PX_PER_LINE, toPx, createRecognizer, createWheelPipeline, canScrollX, classifyTarget, sanitizeConfig };
