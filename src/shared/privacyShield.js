'use strict';
/**
 * Privacy Shield (v0.14.0): one place that decides how strongly Jiv protects a window.
 *
 * Levels
 *  - off       nothing extra (Normal-window default, same as v0.13)
 *  - standard  ads + trackers blocked (bundled EasyList + EasyPrivacy), site-specific cosmetic hiding,
 *              cross-site tracking links unwrapped
 *  - strict    everything in standard, plus generic cosmetic hiding, fingerprinting protection,
 *              third-party cookies blocked, tracking parameters removed, cross-site referrers trimmed
 *
 * Private (Incognito) and Tor windows use their own level, "strict" by default. An explicit choice made in the
 * old "Block ads and trackers" switch (`adblock`) still wins in Normal windows, so upgrading never changes it.
 * Pure module: no Electron, no I/O.
 */

const LEVELS = Object.freeze(['off', 'standard', 'strict']);
const DEFAULTS = Object.freeze({ level: 'off', privateLevel: 'strict', levelExplicit: false, cosmetic: true, fingerprint: true });

const bool = (v, d) => (typeof v === 'boolean' ? v : d);
const lvl = (v, d) => (LEVELS.includes(v) ? v : d);

/** Sanitise the stored privacyShield object (+ partial update). */
function normalize(cur, patch) {
  const c = cur && typeof cur === 'object' ? cur : {};
  const p = patch && typeof patch === 'object' ? patch : {};
  const pick = (k) => (k in p ? p[k] : c[k]);
  const levelExplicit = 'level' in p ? true : bool(c.levelExplicit, false);
  return {
    level: lvl(pick('level'), DEFAULTS.level),
    privateLevel: lvl(pick('privateLevel'), DEFAULTS.privateLevel),
    levelExplicit,
    cosmetic: bool(pick('cosmetic'), DEFAULTS.cosmetic),
    fingerprint: bool(pick('fingerprint'), DEFAULTS.fingerprint),
  };
}

/**
 * Effective protection for a window.
 * @param b  browser settings (browserSettings.merge shape)
 * @param o  { privateWindow: boolean }  (Incognito or Tor)
 */
function effective(b, { privateWindow = false } = {}) {
  const s = normalize(b && b.privacyShield);
  let level;
  if (privateWindow) level = s.privateLevel;
  else if (s.levelExplicit) level = s.level;
  else level = b && b.adblock ? 'standard' : s.level; // legacy switch turned on → at least standard
  const on = level !== 'off';
  const strict = level === 'strict';
  return {
    level,
    blockRequests: on,
    cosmetic: on && s.cosmetic,
    genericCosmetic: strict && s.cosmetic,
    // Fingerprinting protection is a strict-level feature (it can disturb canvas apps); the sub-toggle turns it off.
    fingerprint: strict && s.fingerprint,
    blockThirdPartyCookies: strict,
    unwrapRedirects: on,
    stripTracking: strict,
    trimReferrer: strict,
    forcedPrivate: !!privateWindow,
  };
}

/**
 * Redirect wrappers that log the click before sending you on. Returns the cleaned target URL or null.
 * Only unwraps when the target is an absolute http(s) URL.
 */
function unwrapRedirect(input) {
  let u;
  try { u = new URL(String(input || '')); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.toLowerCase().replace(/^www\./, ''); const p = u.pathname; const q = (k) => u.searchParams.get(k);
  let target = null;
  if (/^google\.[a-z.]+$/.test(h) && p === '/url') target = q('q') || q('url');
  else if ((h === 'l.facebook.com' || h === 'lm.facebook.com') && p === '/l.php') target = q('u');
  else if (h === 'l.instagram.com') target = q('u');
  else if ((h === 'youtube.com' || h === 'm.youtube.com') && p === '/redirect') target = q('q');
  else if (h === 'out.reddit.com') target = q('url');
  else if (h === 'steamcommunity.com' && p === '/linkfilter/') target = q('url') || q('u');
  else if (/(^|\.)safelinks\.protection\.outlook\.com$/.test(h)) target = q('url');
  else if (h === 'slack-redir.net' && p === '/link') target = q('url');
  else if (h === 't.umblr.com' && p === '/redirect') target = q('z');
  if (!target) return null;
  let t;
  try { t = new URL(target); } catch { return null; }
  if (!/^https?:$/.test(t.protocol) || t.username || t.password) return null;
  if (t.hostname.toLowerCase() === u.hostname.toLowerCase()) return null; // no loops
  return t.href;
}

/** Per-site shield exception: stored as site permission `shield` = 'allow' (shield off for this site). */
const SITE_PERM = 'shield';
function siteExempt(data, origin) {
  try { return !!(data && origin && data.getPerm && data.getPerm(origin, SITE_PERM) === 'allow'); } catch { return false; }
}

module.exports = { LEVELS, DEFAULTS, normalize, effective, unwrapRedirect, SITE_PERM, siteExempt };
