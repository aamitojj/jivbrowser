'use strict';
/**
 * Everyday-browser settings (v0.4). Pure: defaults + sanitising of partial updates coming
 * from the UI or jiv://settings, so nothing unexpected is ever written to settings.json.
 * Safety defaults: ad blocker OFF, extensions OFF, address autofill OFF (opt-in consent),
 * incognito never gets the Jiv profile unless the user turns it on for that window.
 */
const search = require('./search');

const PERM_KINDS = ['camera', 'microphone', 'geolocation', 'notifications', 'popups', 'clipboard', 'midi'];
const THEMES = ['light', 'dark', 'system'];
const COOKIE_MODES = ['allow', 'block3p', 'block3pIncognito', 'blockAll'];
const STARTUP = ['newtab', 'continue', 'pages'];

function defaults() {
  return {
    search: search.defaults(),
    startup: { mode: 'newtab', pages: [] },
    showHome: true, homeUrl: '',             // '' = new-tab page
    showBookmarksBar: true,
    theme: 'light',
    httpsFirst: true,
    safeBrowsing: true,
    cookies: 'block3pIncognito',              // Chrome default: block third-party cookies in Incognito
    permDefaults: { camera: 'ask', microphone: 'ask', geolocation: 'ask', notifications: 'ask', popups: 'block', clipboard: 'ask', midi: 'ask' },
    adblock: false,
    extensions: { enabled: false, paths: [] },
    passwords: { offer: true, autofill: true },
    addressAutofill: false,
    spellcheck: true, spellLangs: ['en-US'],
    downloads: { dir: '', ask: false },
    doNotTrack: false,
  };
}

const bool = (v, d) => (typeof v === 'boolean' ? v : d);
function cleanUrl(u) {
  const s = String(u || '').trim().slice(0, 2000);
  if (!s) return '';
  try { const x = new URL(s); return ['http:', 'https:', 'jiv:', 'file:'].includes(x.protocol) ? x.href : ''; } catch { return ''; }
}

/** Merge a partial update into current settings (both may be partial/old). */
function merge(cur, partial = {}) {
  const base = defaults();
  const c = { ...base, ...(cur || {}) };
  const p = partial && typeof partial === 'object' ? partial : {};
  const out = {
    search: search.normalizeConfig(p.search ? { ...c.search, ...p.search } : c.search),
    startup: { ...base.startup, ...c.startup },
    showHome: bool(p.showHome, bool(c.showHome, base.showHome)),
    homeUrl: 'homeUrl' in p ? cleanUrl(p.homeUrl) : cleanUrl(c.homeUrl),
    showBookmarksBar: bool(p.showBookmarksBar, bool(c.showBookmarksBar, true)),
    theme: THEMES.includes(p.theme) ? p.theme : (THEMES.includes(c.theme) ? c.theme : 'light'),
    httpsFirst: bool(p.httpsFirst, bool(c.httpsFirst, true)),
    safeBrowsing: bool(p.safeBrowsing, bool(c.safeBrowsing, true)),
    cookies: COOKIE_MODES.includes(p.cookies) ? p.cookies : (COOKIE_MODES.includes(c.cookies) ? c.cookies : base.cookies),
    permDefaults: { ...base.permDefaults },
    adblock: bool(p.adblock, bool(c.adblock, false)),
    extensions: { enabled: bool(c.extensions && c.extensions.enabled, false), paths: Array.isArray(c.extensions && c.extensions.paths) ? c.extensions.paths.filter((x) => typeof x === 'string').slice(0, 20) : [] },
    passwords: { offer: bool(c.passwords && c.passwords.offer, true), autofill: bool(c.passwords && c.passwords.autofill, true) },
    addressAutofill: bool(p.addressAutofill, bool(c.addressAutofill, false)),
    spellcheck: bool(p.spellcheck, bool(c.spellcheck, true)),
    spellLangs: Array.isArray(p.spellLangs || c.spellLangs) ? (p.spellLangs || c.spellLangs).map(String).filter((x) => /^[a-z]{2,3}(-[A-Z]{2})?$/.test(x)).slice(0, 8) : ['en-US'],
    downloads: { dir: String((p.downloads && 'dir' in p.downloads ? p.downloads.dir : c.downloads && c.downloads.dir) || '').slice(0, 1000), ask: bool(p.downloads && p.downloads.ask, bool(c.downloads && c.downloads.ask, false)) },
    doNotTrack: bool(p.doNotTrack, bool(c.doNotTrack, false)),
  };
  if (!out.spellLangs.length) out.spellLangs = ['en-US'];
  const st = p.startup || {};
  if (STARTUP.includes(st.mode)) out.startup.mode = st.mode;
  if (!STARTUP.includes(out.startup.mode)) out.startup.mode = 'newtab';
  const pages = Array.isArray(st.pages) ? st.pages : out.startup.pages;
  out.startup.pages = (Array.isArray(pages) ? pages : []).map(cleanUrl).filter(Boolean).slice(0, 20);
  for (const k of PERM_KINDS) {
    const v = (p.permDefaults && p.permDefaults[k]) || (c.permDefaults && c.permDefaults[k]);
    if (['ask', 'block', 'allow'].includes(v) && !(v === 'allow' && k !== 'popups')) out.permDefaults[k] = v; // only pop-ups can default to allow
  }
  if (p.extensions && typeof p.extensions === 'object') {
    if ('enabled' in p.extensions) out.extensions.enabled = !!p.extensions.enabled;
    if (Array.isArray(p.extensions.paths)) out.extensions.paths = p.extensions.paths.filter((x) => typeof x === 'string' && x.length < 1000).slice(0, 20);
  }
  if (p.passwords && typeof p.passwords === 'object') out.passwords = { offer: bool(p.passwords.offer, out.passwords.offer), autofill: bool(p.passwords.autofill, out.passwords.autofill) };
  return out;
}

module.exports = { defaults, merge, PERM_KINDS, THEMES, COOKIE_MODES };
