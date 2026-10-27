'use strict';
/**
 * Session-level browser policy for a browsing session (normal or incognito):
 *  - site permissions (camera, mic, location, notifications, clipboard, MIDI) with an infobar prompt
 *  - ONE central webRequest dispatcher (Electron allows a single listener per event per session):
 *    ad/tracker blocker (prebuilt EasyList+EasyPrivacy engine, OFF by default), HTTPS-first upgrades,
 *    cookie controls (block third-party / block all) and Do-Not-Track/GPC headers
 *  - user agent without "Electron", reporting the real Chromium version, plus the Sec-CH-UA client-hint headers
 *    Chromium sends (Electron does not), matching navigator.userAgentData exactly (brand "Chromium", never "Google Chrome")
 *  - Google's sign-in host keeps its third-party cookies even when third-party cookies are blocked
 */
const fs = require('fs');
const path = require('path');
const net = require('../shared/netutil');
const uaHints = require('../shared/uaHints');
const gacct = require('../shared/googleAccount');

const ADBLOCK_FILE = path.join(__dirname, '..', '..', 'assets', 'adblock', 'engine.bin');
let engine = null; let engineErr = null;
function loadEngine() {
  if (engine || engineErr) return engine;
  try { const { FiltersEngine } = require('@ghostery/adblocker'); engine = FiltersEngine.deserialize(new Uint8Array(fs.readFileSync(ADBLOCK_FILE))); } catch (e) { engineErr = e; }
  return engine;
}
function adblockInfo() {
  let lists = null; try { lists = JSON.parse(fs.readFileSync(path.join(path.dirname(ADBLOCK_FILE), 'lists.json'), 'utf8')); } catch { lists = null; }
  return { available: fs.existsSync(ADBLOCK_FILE), error: engineErr ? String(engineErr.message) : null, lists };
}

const TYPE_MAP = { mainFrame: 'main_frame', subFrame: 'sub_frame', stylesheet: 'stylesheet', script: 'script', image: 'image', font: 'font', object: 'object', xhr: 'xmlhttprequest', ping: 'ping', cspReport: 'csp_report', media: 'media', webSocket: 'websocket', other: 'other' };

function chromeUA(ses) {
  const v = process.versions.chrome;
  const plat = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
  return ses.getUserAgent().replace(/\s?Electron\/[\d.]+/, '').replace(/\s?(jiv-browser|visa-ai-browser|Jiv Browser)\/[\d.]+/i, '').replace(/Chrome\/[\d.]+/, `Chrome/${v}`) || `Mozilla/5.0 (${plat}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Safari/537.36`;
}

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
  const stats = new Map(); // wcId -> {ads, cookies}
  const bump = (wc, k) => { if (!wc) return; const s = stats.get(wc.id) || { ads: 0, cookies: 0 }; s[k]++; stats.set(wc.id, s); };
  const pendingUpgrades = new Map(); // wcId -> {http, https}
  const allowedOnce = new Set();

  ses.setUserAgent(chromeUA(ses));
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
      if (d.resourceType === 'mainFrame') {
        if (/^http:/.test(d.url) && net.shouldUpgrade(d.url, { enabled: st.httpsFirst, allowed: (h) => o.data.httpAllowed(h) || allowedOnce.has(h), anyPort: !!o.smoke })) {
          const https = net.upgraded(d.url);
          if (d.webContentsId) pendingUpgrades.set(d.webContentsId, { http: d.url, https });
          return cb({ redirectURL: https });
        }
        return cb({});
      }
      if (st.adblock && /^https?:|^wss?:/.test(d.url)) {
        const eng = loadEngine();
        if (eng) {
          const { Request } = require('@ghostery/adblocker');
          const src = d.referrer || (d.frame && d.frame.url) || (d.webContents && d.webContents.getURL()) || '';
          const req = Request.fromRawDetails({ url: d.url, sourceUrl: src, type: TYPE_MAP[d.resourceType] || 'other' });
          const r = eng.match(req);
          if (r.match && !r.exception) { bump(d.webContents, 'ads'); return cb({ cancel: true }); }
          if (r.redirect && r.redirect.dataUrl) { bump(d.webContents, 'ads'); return cb({ redirectURL: r.redirect.dataUrl }); }
        }
      }
    } catch { /* never break browsing on a policy error */ }
    cb({});
  });

  const cookieMode = () => { const m = o.getSettings().cookies; return m === 'block3pIncognito' ? (o.incognito ? 'block3p' : 'allow') : m; };
  const topUrl = (d) => (d.resourceType === 'mainFrame' ? d.url : (d.webContents && d.webContents.getURL()) || d.referrer || '');
  // Google's sign-in host (accounts.google.com) keeps third-party cookies: sign-in to Google sites (YouTube, Gmail…) needs them.
  const blockCookie = (d) => { const m = cookieMode(); if (m === 'blockAll') return true; if (m === 'block3p') return !gacct.isAuthCookieHost(d.url) && net.isThirdParty(d.url, topUrl(d)); return false; };

  ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (d, cb) => {
    try {
      const h = uaHints.addHints({ ...d.requestHeaders }, d.url, hintOpts(d.url));
      if (blockCookie(d) && (h.Cookie || h.cookie)) { delete h.Cookie; delete h.cookie; bump(d.webContents, 'cookies'); }
      if (o.getSettings().doNotTrack) { h.DNT = '1'; h['Sec-GPC'] = '1'; }
      return cb({ requestHeaders: h });
    } catch { return cb({}); }
  });
  ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (d, cb) => {
    try {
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

  return {
    stats: (wcId) => stats.get(wcId) || { ads: 0, cookies: 0 },
    resetStats: (wcId) => stats.delete(wcId),
    /** An https upgrade failed for this tab: returns the original http URL to offer, else null. */
    failedUpgrade(wcId, failedUrl) {
      const p = pendingUpgrades.get(wcId);
      if (p && failedUrl && failedUrl.replace(/\/$/, '') === p.https.replace(/\/$/, '')) { pendingUpgrades.delete(wcId); return p.http; }
      return null;
    },
    clearUpgrade(wcId) { pendingUpgrades.delete(wcId); },
    allowHttpOnce(host) { allowedOnce.add(String(host).toLowerCase()); },
    /** Use the brands the engine reports to pages (navigator.userAgentData) so headers and JS always agree. */
    calibrate(v) { const major = String(process.versions.chrome).split('.')[0]; if (calibrated || !v || !Array.isArray(v.brands) || !Array.isArray(v.fullVersionList)) return !!calibrated; if (v.brands.length && v.brands.length < 6 && v.brands.some((b) => b && b.brand === 'Chromium' && String(b.version) === major) && !v.brands.some((b) => b && /google chrome/i.test(b.brand)) && v.fullVersionList.some((b) => b && b.brand === 'Chromium' && b.version === process.versions.chrome)) calibrated = { brands: v.brands.map((b) => ({ brand: String(b.brand).slice(0, 60), version: String(b.version).slice(0, 30) })), fullVersionList: v.fullVersionList.map((b) => ({ brand: String(b.brand).slice(0, 60), version: String(b.version).slice(0, 30) })) }; return !!calibrated; },
    calibrated: () => calibrated,
    /** Headers Jiv adds for a URL (for the smoke test and Settings → Google account checks). */
    hintsFor: (url, requested) => uaHints.hintHeaders({ ...hintOpts(url), requested: requested || hintOpts(url).requested }),
  };
}

module.exports = { applyPolicy, loadEngine, adblockInfo, chromeUA };
