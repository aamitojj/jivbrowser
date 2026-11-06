'use strict';
/**
 * Human-verification pause (Cloudflare Turnstile, hCaptcha, reCAPTCHA, provider interstitials).
 * Pure and bounded: looks only at frame URLs (public, documented widget hosts/paths) and the existing botBlock
 * verdict — never at field values, tokens or cookies, and logs nothing. While a check is active on a tab, Jiv's page
 * AI, auto capture and slot watcher stay off for that tab and the person completes the check themselves.
 * Jiv never solves, skips, retries or disguises anything here.
 */

const MAX_FRAMES = 200;
function parse(u) { try { return new URL(String(u || '')); } catch { return null; } }
const under = (h, d) => h === d || h.endsWith('.' + d);

/** Which visible widget a frame URL is, or null. Invisible variants (reCAPTCHA v3 / size=invisible) are ignored so
 * ordinary Google-hosted pages and silent badges do not pause anything. */
function widgetOf(url) {
  const u = parse(url); if (!u || !/^https:$/.test(u.protocol)) return null;
  const h = u.hostname.toLowerCase();
  const all = `${u.search}${u.hash}`;
  if (/(^|[?&#])size=invisible\b/i.test(all)) return null;
  if (h === 'challenges.cloudflare.com' && /^\/cdn-cgi\/challenge-platform\//.test(u.pathname)) return 'turnstile';
  if (under(h, 'hcaptcha.com') && /hcaptcha\.html$/.test(u.pathname) && /frame=checkbox|frame=challenge/i.test(u.hash)) return 'hcaptcha';
  if ((h === 'www.google.com' || h === 'www.recaptcha.net' || h === 'recaptcha.net') && /^\/recaptcha\/(api2|enterprise)\/anchor$/.test(u.pathname)) return 'recaptcha';
  return null;
}

/**
 * @param o.frameUrls   URLs of the tab's sub-frames
 * @param o.interstitial  botBlock.detect() result for the main frame (or null)
 * @returns {active, kinds}
 */
function evaluate(o = {}) {
  const kinds = new Set();
  const list = Array.isArray(o.frameUrls) ? o.frameUrls.slice(0, MAX_FRAMES) : [];
  for (const f of list) { const k = widgetOf(f); if (k) kinds.add(k); }
  if (o.interstitial && o.interstitial.kind === 'challenge') kinds.add('interstitial');
  return { active: kinds.size > 0, kinds: [...kinds].sort() };
}

/** Per-tab state machine. A pause clears only when a fresh evaluation shows no check (never on a timer). */
function createTracker() {
  const st = new Map();
  function update(tabId, ev) {
    const prev = st.get(tabId);
    if (ev.active) { st.set(tabId, { kinds: ev.kinds, since: prev ? prev.since : Date.now() }); return prev ? 'still' : 'started'; }
    if (prev) { st.delete(tabId); return 'cleared'; }
    return 'none';
  }
  return { update, paused: (tabId) => st.has(tabId), info: (tabId) => st.get(tabId) || null, forget: (tabId) => st.delete(tabId) };
}

const GUIDANCE = 'This page is showing a human-verification check. Complete it yourself in the page — Jiv has paused its AI, auto capture and slot watching on this tab and will not reload or touch the check. Jiv resumes only after the check is gone.';

module.exports = { widgetOf, evaluate, createTracker, GUIDANCE, MAX_FRAMES };
