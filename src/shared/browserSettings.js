'use strict';
/**
 * Everyday-browser settings (v0.4). Pure: defaults + sanitising of partial updates coming
 * from the UI or jiv://settings, so nothing unexpected is ever written to settings.json.
 * Safety defaults: ad blocker OFF, extensions OFF, address autofill OFF (opt-in consent),
 * incognito never gets the Jiv profile unless the user turns it on for that window.
 */
const search = require('./search');

const PERM_KINDS = ['camera', 'microphone', 'geolocation', 'notifications', 'popups', 'clipboard', 'midi'];
// v0.13: 'hud' = the red Terminator/Transformers-inspired HUD look (default; every older profile moves to it once via themeV)
const THEMES = ['hud', 'light', 'dark', 'system'];
const THEME_V = 2;
const COOKIE_MODES = ['allow', 'block3p', 'block3pIncognito', 'blockAll'];
const STARTUP = ['newtab', 'continue', 'pages'];
const { normalizeSchedule } = require('./downloadSchedule');
const privacyShield = require('./privacyShield');
const sleepingTabs = require('./sleepingTabs');
const gesturesLib = require('./gestures');

function defaults() {
  return {
    search: search.defaults(),
    startup: { mode: 'newtab', pages: [] },
    showHome: true, homeUrl: '',             // '' = new-tab page
    showBookmarksBar: true,
    newTabShortcuts: { mode: 'custom', items: [], dismissed: [] },
    theme: 'hud',
    themeV: THEME_V,
    httpsFirst: true,
    safeBrowsing: true,
    cookies: 'block3pIncognito',              // Chrome default: block third-party cookies in Incognito
    permDefaults: { camera: 'ask', microphone: 'ask', geolocation: 'ask', notifications: 'ask', popups: 'block', clipboard: 'ask', midi: 'ask' },
    adblock: false,
    extensions: { enabled: false, paths: [] },
    passwords: { offer: true, autofill: true },
    addressAutofill: false,
    spellcheck: true, spellLangs: ['en-US'],
    downloads: { dir: '', ask: false, maxConcurrent: 3, parallelAccelerated: false, categoryFolders: false, schedule: normalizeSchedule(), segmentedEngine: true },
    mouseGestures: { enabled: false, thresholdPx: 40 },
    touchpadSwipe: { enabled: true },
    itr: { autoCheckRules: true },
    downloadPower: { keepAwakeWhileDownloading: false, keepAwakeOnBattery: false, continueInTray: false },
    doNotTrack: false,
    stripTrackingParams: false,
    trimCrossSiteReferrer: false,
    privacyShield: privacyShield.normalize(),        // v0.14 Privacy Shield (Normal: off unless chosen; Private/Tor: strict)
    sleepingTabs: sleepingTabs.normalize(),          // v0.14 sleeping tabs
  };
}

const bool = (v, d) => (typeof v === 'boolean' ? v : d);
function cleanUrl(u) {
  const s = String(u || '').trim().slice(0, 2000);
  if (!s) return '';
  try { const x = new URL(s); return ['http:', 'https:', 'jiv:', 'file:'].includes(x.protocol) ? x.href : ''; } catch { return ''; }
}

function shortcutUrl(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function normalizeShortcuts(options) {
  const mode = ['custom', 'visited', 'hidden'].includes(options?.mode) ? options.mode : 'custom';
  const items = new Map();
  for (const entry of Array.isArray(options?.items) ? options.items.slice(0, 50) : []) {
    const url = shortcutUrl(entry?.url);
    if (!url || items.has(url.href)) continue;
    const title = typeof entry.title === 'string' ? entry.title.trim().slice(0, 50) : '';
    items.set(url.href, { url: url.href, title: title || url.hostname });
    if (items.size === 12) break;
  }
  const dismissed = Array.isArray(options?.dismissed) ? options.dismissed.slice(-500) : [];
  return { mode, items: [...items.values()], dismissed: [...new Set(dismissed.flatMap((value) => {
    const url = shortcutUrl(value);
    return url ? [url.origin] : [];
  }))] };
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
    newTabShortcuts: normalizeShortcuts({ ...c.newTabShortcuts, ...p.newTabShortcuts }),
    theme: THEMES.includes(p.theme) ? p.theme : (Number(cur && cur.themeV) >= THEME_V && THEMES.includes(c.theme) ? c.theme : 'hud'),
    themeV: THEME_V,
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
    downloads: {
      dir: String((p.downloads && 'dir' in p.downloads ? p.downloads.dir : c.downloads && c.downloads.dir) || '').slice(0, 1000),
      ask: bool(p.downloads && p.downloads.ask, bool(c.downloads && c.downloads.ask, false)),
      maxConcurrent: (() => {
        const raw = (p.downloads && 'maxConcurrent' in p.downloads) ? p.downloads.maxConcurrent : (c.downloads && c.downloads.maxConcurrent);
        const n = Number(raw); return Number.isFinite(n) ? Math.max(1, Math.min(10, Math.round(n))) : 3;
      })(),
      categoryFolders: bool(p.downloads?.categoryFolders, bool(c.downloads?.categoryFolders, false)),
      // v0.14 Jiv download engine: multi-connection segments, resume across restarts, per-download limits, mirrors, auto-retry
      segmentedEngine: bool(p.downloads?.segmentedEngine, bool(c.downloads?.segmentedEngine, true)),
      engineConnections: (() => { const raw = p.downloads && 'engineConnections' in p.downloads ? p.downloads.engineConnections : c.downloads?.engineConnections; const n = Math.round(Number(raw)); return [2, 4, 6, 8].includes(n) ? n : 4; })(),
      speedLimitKBps: (() => { const raw = p.downloads && 'speedLimitKBps' in p.downloads ? p.downloads.speedLimitKBps : c.downloads?.speedLimitKBps; const n = Math.round(Number(raw)); return Number.isFinite(n) && n > 0 ? Math.min(n, 10_000_000) : 0; })(),
      autoRetry: bool(p.downloads?.autoRetry, bool(c.downloads?.autoRetry, true)),
      // v0.14 Jiv download engine: multi-connection segments, resume across restarts, per-download limits, mirrors, auto-retry
      segmentedEngine: bool(p.downloads?.segmentedEngine, bool(c.downloads?.segmentedEngine, true)),
      engineConnections: (() => { const raw = p.downloads && 'engineConnections' in p.downloads ? p.downloads.engineConnections : c.downloads?.engineConnections; const n = Math.round(Number(raw)); return [2, 4, 6, 8].includes(n) ? n : 4; })(),
      speedLimitKBps: (() => { const raw = p.downloads && 'speedLimitKBps' in p.downloads ? p.downloads.speedLimitKBps : c.downloads?.speedLimitKBps; const n = Math.round(Number(raw)); return Number.isFinite(n) && n > 0 ? Math.min(n, 10_000_000) : 0; })(),
      autoRetry: bool(p.downloads?.autoRetry, bool(c.downloads?.autoRetry, true)),
      schedule: normalizeSchedule(c.downloads?.schedule, p.downloads?.schedule),
      parallelAccelerated: bool(
        p.downloads && 'parallelAccelerated' in p.downloads ? p.downloads.parallelAccelerated : undefined,
        bool(c.downloads && c.downloads.parallelAccelerated, false)
      ),
      parallelConnections: (() => {
        const raw = (p.downloads && 'parallelConnections' in p.downloads) ? p.downloads.parallelConnections : (c.downloads && c.downloads.parallelConnections);
        const n = Math.round(Number(raw)); return [3, 4, 6, 8].includes(n) ? n : 3;
      })(),
    },
    mouseGestures: gesturesLib.sanitizeConfig(p.mouseGestures, gesturesLib.sanitizeConfig(c.mouseGestures, gesturesLib.defaults())),
    touchpadSwipe: (() => {
      const cur = (c.touchpadSwipe && typeof c.touchpadSwipe === 'object') ? c.touchpadSwipe : {};
      const partial = (p.touchpadSwipe && typeof p.touchpadSwipe === 'object') ? p.touchpadSwipe : {};
      return { enabled: bool(partial.enabled, bool(cur.enabled, true)) };
    })(),
    itr: (() => {
      const cur = (c.itr && typeof c.itr === 'object') ? c.itr : {};
      const partial = (p.itr && typeof p.itr === 'object') ? p.itr : {};
      return { autoCheckRules: bool(partial.autoCheckRules, bool(cur.autoCheckRules, true)) };
    })(),
    downloadPower: (() => {
      const base = { keepAwakeWhileDownloading: false, keepAwakeOnBattery: false, continueInTray: false };
      const cur = (c.downloadPower && typeof c.downloadPower === 'object') ? c.downloadPower : {};
      const partial = (p.downloadPower && typeof p.downloadPower === 'object') ? p.downloadPower : {};
      const bool = (v, d) => (typeof v === 'boolean' ? v : d);
      return {
        keepAwakeWhileDownloading: bool(partial.keepAwakeWhileDownloading, bool(cur.keepAwakeWhileDownloading, base.keepAwakeWhileDownloading)),
        keepAwakeOnBattery: bool(partial.keepAwakeOnBattery, bool(cur.keepAwakeOnBattery, base.keepAwakeOnBattery)),
        continueInTray: bool(partial.continueInTray, bool(cur.continueInTray, base.continueInTray)),
      };
    })(),
    privacyShield: privacyShield.normalize(c.privacyShield, p.privacyShield),
    sleepingTabs: sleepingTabs.normalize(c.sleepingTabs, p.sleepingTabs),
    doNotTrack: bool(p.doNotTrack, bool(c.doNotTrack, false)),
    stripTrackingParams: bool(p.stripTrackingParams, bool(c.stripTrackingParams, false)),
    trimCrossSiteReferrer: bool(p.trimCrossSiteReferrer, bool(c.trimCrossSiteReferrer, false)),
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
