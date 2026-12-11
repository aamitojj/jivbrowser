'use strict';
/**
 * Session-level browser policy for a browsing session (normal or incognito):
 *  - site permissions (camera, mic, location, notifications, clipboard, MIDI) with an infobar prompt
 *  - ONE central webRequest dispatcher (Electron allows a single listener per event per session):
 *    ad/tracker blocker (prebuilt EasyList+EasyPrivacy engine, OFF by default), HTTPS-first upgrades,
 *    cookie controls (block third-party / block all) and Do-Not-Track/GPC headers
 *  - Chromium's reduced user agent (Chrome/<major>.0.0.0, no "Electron" token), plus the Sec-CH-UA client-hint headers
 *    Chromium sends (Electron does not) in Chromium's header order, matching navigator.userAgentData exactly (brand
 *    "Chromium", never "Google Chrome"), and an Accept-Language header built from navigator.languages like Chromium does
 *  - the main-frame status + a few response headers per tab, so a bot-protection block page can be explained (botBlock.js)
 *  - Google's sign-in host keeps its third-party cookies even when third-party cookies are blocked
 */
const fs = require('fs');
const path = require('path');
const net = require('../shared/netutil');
const uaHints = require('../shared/uaHints');
const gacct = require('../shared/googleAccount');
const botBlock = require('../shared/botBlock');
const { stripTrackingParams, trimReferrer } = require('../shared/linkPrivacy');
const shieldLib = require('../shared/privacyShield');

const frameUrl = (d) => { try { return (d.frame && d.frame.url) || ''; } catch { return ''; } }; // a WebFrameMain can be gone
const originOfSafe = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : ''; } catch { return ''; } };

const ADBLOCK_FILE = path.join(__dirname, '..', '..', 'assets', 'adblock', 'engine.bin');
// v0.14: filter lists come from the shield list manager (bundled + optional user-triggered updates) when main sets one.
let lists = null;
function setShieldLists(l) { lists = l; }
function loadEngine() { if (lists) return lists.load(); try { const { FiltersEngine } = require('@ghostery/adblocker'); return FiltersEngine.deserialize(new Uint8Array(fs.readFileSync(ADBLOCK_FILE))); } catch { return null; } }
function adblockInfo() {
  if (lists) return lists.info();
  let meta = null; try { meta = JSON.parse(fs.readFileSync(path.join(path.dirname(ADBLOCK_FILE), 'lists.json'), 'utf8')); } catch { meta = null; }
  return { available: fs.existsSync(ADBLOCK_FILE), error: null, lists: meta };
}

const TYPE_MAP = { mainFrame: 'main_frame', subFrame: 'sub_frame', stylesheet: 'stylesheet', script: 'script', image: 'image', font: 'font', object: 'object', xhr: 'xmlhttprequest', ping: 'ping', cspReport: 'csp_report', media: 'media', webSocket: 'websocket', other: 'other' };

/** Chromium's reduced User-Agent for the bundled engine (no Electron token, no product token, Chrome/<major>.0.0.0). */
function chromeUA() { return uaHints.chromiumUA(process.versions.chrome, process.platform); }

/**
 * @param ses       Electron session
 * @param o.getSettings () => browser settings (browserSettings.merge shape)
 * @param o.data      BrowserData (site permissions, http allow-list)
 * @param o.incognito boolean
 * @param o.onPermissionPrompt (wc, {origin, kind}) => Promise<'allow'|'block'|'dismiss'>
 * @param o.onBlocked (wc, {kind, url}) — counter for the shield/infobar
 * @param o.smoke   loosen HTTPS-first port rule for local tests
 */
function applyPolicy(ses, o) {
  const stats = new Map(); // wcId -> {ads, cookies, unwrapped, fp}
  const bump = (wc, k) => { if (!wc) return; const s = stats.get(wc.id) || { ads: 0, cookies: 0, unwrapped: 0, fp: 0 }; s[k] = (s[k] || 0) + 1; stats.set(wc.id, s); };
  const pendingUpgrades = new Map(); // wcId -> {http, https}
  const allowedOnce = new Set();

  ses.setUserAgent(chromeUA());
  const mainResp = new Map(); // wcId -> {url, status, headers} of the last main-frame response
  const acceptCH = new Map(); // origin -> Set of requested high-entropy hints (Accept-CH), like Chromium keeps per origin
  let calibrated = null; // {brands, fullVersionList} read from navigator.userAgentData once a page has loaded
  const hintOpts = (url) => { let origin = ''; try { origin = new URL(url).origin; } catch { origin = ''; } return { fullVersion: process.versions.chrome, platform: process.platform, arch: process.arch, requested: acceptCH.get(origin), brands: calibrated }; };

  // ---------- permissions ----------
  const ALWAYS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
  const kindsFor = (permission, details) => {
    if (permission === 'media') {
      const t = (details && details.mediaTypes) || [];
      const k = []; if (t.includes('video')) k.push('camera'); if (t.includes('audio')) k.push('microphone');
      return k.length ? k : ['camera', 'microphone'];
    }
    return { geolocation: ['geolocation'], notifications: ['notifications'], 'clipboard-read': ['clipboard'], midi: ['midi'], midiSysex: ['midi'] }[permission] || null;
  };
  const originOf = (u) => { try { const x = new URL(u); return x.protocol === 'file:' ? 'file://' : x.origin; } catch { return ''; } };
  ses.setPermissionRequestHandler(async (wc, permission, cb, details) => {
    if (ALWAYS.has(permission)) return cb(true);
    const kinds = kindsFor(permission, details);
    const origin = originOf((details && (details.requestingUrl || details.securityOrigin)) || (wc && wc.getURL()));
    if (!kinds || !origin || origin.startsWith('jiv:')) return cb(false);
    const st = o.getSettings();
    let all = true;
    for (const kind of kinds) {
      let v = o.data.getPerm(origin, kind);
      if (v === 'ask' || !v) v = st.permDefaults[kind] || 'ask';
      if (v === 'block') { all = false; break; }
      if (v === 'allow') continue;
      const ans = await o.onPermissionPrompt(wc, { origin, kind }).catch(() => 'dismiss');
      if (ans === 'allow' || ans === 'block') o.data.setPerm(origin, kind, ans);
      if (ans !== 'allow') { all = false; break; }
    }
    cb(all);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    if (ALWAYS.has(permission)) return true;
    const kinds = kindsFor(permission, details);
    if (!kinds) return false;
    const origin = originOf(requestingOrigin || (details && details.requestingUrl) || '');
    return kinds.every((k) => o.data.getPerm(origin, k) === 'allow');
  });

  // ---------- central webRequest dispatcher ----------
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => {
    try {
      const st = o.getSettings();
      const shield = shieldLib.effective(st, { privateWindow: !!o.incognito });
      if (d.resourceType === 'mainFrame') {
        if ((st.stripTrackingParams || shield.stripTracking) && d.method === 'GET' && !gacct.isAuthCookieHost(d.url) && !botBlock.isChallengeUrl(d.url)) {
          const clean = stripTrackingParams(d.url);
          if (clean) return cb({ redirectURL: clean });
        }
        if (/^http:/.test(d.url) && net.shouldUpgrade(d.url, { enabled: st.httpsFirst, allowed: (h) => o.data.httpAllowed(h) || allowedOnce.has(h), anyPort: !!o.smoke })) {
          const https = net.upgraded(d.url);
          if (d.webContentsId) pendingUpgrades.set(d.webContentsId, { http: d.url, https });
          return cb({ redirectURL: https });
        }
        if (shield.unwrapRedirects && d.method === 'GET' && !gacct.isAuthCookieHost(d.url) && !botBlock.isChallengeUrl(d.url)) {
          const target = shieldLib.unwrapRedirect(d.url);
          if (target && !shieldLib.siteExempt(o.data, originOfSafe(target))) { bump(d.webContents, 'unwrapped'); return cb({ redirectURL: target }); }
        }
        return cb({});
      }
      if (shield.blockRequests && /^https?:|^wss?:/.test(d.url)) {
        const eng = loadEngine();
        const src = d.referrer || frameUrl(d) || (d.webContents && d.webContents.getURL()) || '';
        const top = (d.webContents && d.webContents.getURL()) || src;
        // "Turn off the ad blocker for this site" (site setting ads=allow, set from the bot-check banner or site settings)
        // Cloudflare/hCaptcha/reCAPTCHA check frames and /cdn-cgi/ endpoints are never filtered (a blocked challenge
        // script makes the "Verify you are human" check loop forever).
        if (eng && !botBlock.adblockExempt(d.url) && !(o.data.getPerm && o.data.getPerm(originOf(top), 'ads') === 'allow') && !shieldLib.siteExempt(o.data, originOf(top))) {
          const { Request } = require('@ghostery/adblocker');
          const req = Request.fromRawDetails({ url: d.url, sourceUrl: src, type: TYPE_MAP[d.resourceType] || 'other' });
          const r = eng.match(req);
          if (r.match && !r.exception) { bump(d.webContents, 'ads'); return cb({ cancel: true }); }
          if (r.redirect && r.redirect.dataUrl) { bump(d.webContents, 'ads'); return cb({ redirectURL: r.redirect.dataUrl }); }
        }
      }
    } catch { /* never break browsing on a policy error */ }
    cb({});
  });

  const cookieMode = () => {
    const m = o.getSettings().cookies;
    const base = m === 'block3pIncognito' ? (o.incognito ? 'block3p' : 'allow') : m;
    if (base === 'allow' && shieldLib.effective(o.getSettings(), { privateWindow: !!o.incognito }).blockThirdPartyCookies) return 'block3p';
    return base;
  };
  const topUrl = (d) => (d.resourceType === 'mainFrame' ? d.url : (d.webContents && d.webContents.getURL()) || d.referrer || '');
  // Google's sign-in host (accounts.google.com) keeps third-party cookies: sign-in to Google sites (YouTube, Gmail…) needs them.
  // So do human-verification frames (challenges.cloudflare.com, hCaptcha, reCAPTCHA): with "Block third-party cookies"
  // on, stripping their cookies made Cloudflare's "Verify you are human" check repeat in a loop.
  const blockCookie = (d) => { const m = cookieMode(); if (m === 'blockAll') return true; if (m === 'block3p') return !gacct.isAuthCookieHost(d.url) && !botBlock.isChallengeUrl(d.url) && !botBlock.isChallengeUrl(frameUrl(d)) && net.isThirdParty(d.url, topUrl(d)); return false; };

  ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (d, cb) => {
    try {
      const h = uaHints.addHints({ ...d.requestHeaders }, d.url, hintOpts(d.url));
      if (blockCookie(d) && (h.Cookie || h.cookie)) { delete h.Cookie; delete h.cookie; bump(d.webContents, 'cookies'); }
      const settings = o.getSettings();
      if ((settings.trimCrossSiteReferrer || shieldLib.effective(settings, { privateWindow: !!o.incognito }).trimReferrer) && !gacct.isAuthCookieHost(d.url) && !botBlock.isChallengeUrl(d.url)) {
        const name = Object.keys(h).find((key) => key.toLowerCase() === 'referer');
        if (name) {
          const referrer = trimReferrer(h[name], d.url, net.isThirdParty);
          if (referrer === '') delete h[name];
          else if (referrer !== null) h[name] = referrer;
        }
      }
      if (settings.doNotTrack) { h.DNT = '1'; h['Sec-GPC'] = '1'; }
      return cb({ requestHeaders: h });
    } catch { return cb({}); }
  });
  ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (d, cb) => {
    try {
      if (d.resourceType === 'mainFrame' && d.webContentsId && d.responseHeaders) {
        const keep = {};
        for (const [k, v] of Object.entries(d.responseHeaders)) if (/^(server|cf-mitigated|cf-ray|x-iinfo|x-cdn|akamai-grn|x-akamai-transformed|x-datadome|x-px-blocked|x-amz-cf-id|via)$/i.test(k)) keep[k.toLowerCase()] = [].concat(v).join(', ').slice(0, 200);
        mainResp.set(d.webContentsId, { url: d.url, status: d.statusCode, headers: keep });
        if (mainResp.size > 300) mainResp.delete(mainResp.keys().next().value);
      }
      if (d.resourceType === 'mainFrame' && d.responseHeaders && /^https:/.test(d.url)) {
        let ch = null;
        for (const [k, v] of Object.entries(d.responseHeaders)) if (k.toLowerCase() === 'accept-ch') ch = uaHints.parseAcceptCH(v);
        if (ch) { try { const origin = new URL(d.url).origin; acceptCH.set(origin, ch); if (acceptCH.size > 500) acceptCH.delete(acceptCH.keys().next().value); } catch { /* ignore */ } }
      }
      if (blockCookie(d) && d.responseHeaders) {
        const h = {}; let n = 0;
        for (const [k, v] of Object.entries(d.responseHeaders)) { if (k.toLowerCase() === 'set-cookie') { n++; continue; } h[k] = v; }
        if (n) { bump(d.webContents, 'cookies'); return cb({ responseHeaders: h }); }
      }
    } catch { /* ignore */ }
    cb({});
  });

  let languagesSet = ''; let languagesDone = false; // Accept-Language derived from navigator.languages (set once)
  function calibrateBrands(v) { const major = String(process.versions.chrome).split('.')[0]; if (calibrated || !v || !Array.isArray(v.brands) || !Array.isArray(v.fullVersionList)) return !!calibrated; if (v.brands.length && v.brands.length < 6 && v.brands.some((b) => b && b.brand === 'Chromium' && String(b.version) === major) && !v.brands.some((b) => b && /google chrome/i.test(b.brand)) && v.fullVersionList.some((b) => b && b.brand === 'Chromium' && b.version === process.versions.chrome)) calibrated = { brands: v.brands.map((b) => ({ brand: String(b.brand).slice(0, 60), version: String(b.version).slice(0, 30) })), fullVersionList: v.fullVersionList.map((b) => ({ brand: String(b.brand).slice(0, 60), version: String(b.version).slice(0, 30) })) }; return !!calibrated; }

  return {
    stats: (wcId) => stats.get(wcId) || { ads: 0, cookies: 0, unwrapped: 0, fp: 0 },
    bumpStat: (wc, k) => bump(wc, k),
    /** v0.14 cosmetic hiding: CSS selectors for a page (site-specific; generic rules only on the strict level). */
    cosmeticCss(url, { generic = false } = {}) {
      const eng = loadEngine();
      if (!eng || !/^https?:/i.test(String(url || ''))) return '';
      let x; try { x = new URL(url); } catch { return ''; }
      const c = eng.getCosmeticsFilters({
        url, hostname: x.hostname, domain: net.siteOf(x.hostname),
        getBaseRules: !!generic, getInjectionRules: false, getExtendedRules: false, getRulesFromDOM: false, getRulesFromHostname: true,
      });
      return c && c.active && typeof c.styles === 'string' ? c.styles : '';
    },
    resetStats: (wcId) => stats.delete(wcId),
    /** An https upgrade failed for this tab: returns the original http URL to offer, else null. */
    failedUpgrade(wcId, failedUrl) {
      const p = pendingUpgrades.get(wcId);
      if (p && failedUrl && failedUrl.replace(/\/$/, '') === p.https.replace(/\/$/, '')) { pendingUpgrades.delete(wcId); return p.http; }
      return null;
    },
    clearUpgrade(wcId) { pendingUpgrades.delete(wcId); },
    allowHttpOnce(host) { allowedOnce.add(String(host).toLowerCase()); },
    /** Last main-frame response of a tab: {url, status, headers (bot-protection related only)} or null. */
    mainResponse: (wcId) => mainResp.get(wcId) || null,
    /** Use the brands the engine reports to pages (navigator.userAgentData) so headers and JS always agree. */
    // Accept-Language: pass Chromium the plain language list; it adds the q-values itself (passing a q-valued
    // header doubled them: "en;q=0.9;q=0.9").
    calibrate(v) {
      // Accept-Language = navigator.languages with Chromium's q-values, so the header and JavaScript agree.
      if (v && Array.isArray(v.languages) && !languagesDone) { languagesDone = true; const list = uaHints.languageList(v.languages); if (list) { languagesSet = uaHints.acceptLanguage(v.languages); ses.setUserAgent(chromeUA(), list); } }
      return calibrateBrands(v);
    },
    acceptLanguage: () => languagesSet,
    calibrated: () => !!calibrated && languagesDone,
    /** Headers Jiv adds for a URL (for the smoke test and Settings → Google account checks). */
    hintsFor: (url, requested) => uaHints.hintHeaders({ ...hintOpts(url), requested: requested || hintOpts(url).requested }),
  };
}

module.exports = { applyPolicy, loadEngine, adblockInfo, chromeUA, setShieldLists };
