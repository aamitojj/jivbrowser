'use strict';
/**
 * Privacy Shield service (v0.14.0), main process. Connects the pieces:
 *  - pages ask for their shield settings (shield:frameConfig, sync at document start so the fingerprint patches land
 *    before page scripts) and for cosmetic CSS (shield:cosmetic); attempts the fingerprint shield caught come back as
 *    shield:fpAttempt and are counted per tab
 *  - filter lists: bundled engine first (works offline), optional updates on a schedule (opt-in, never in Private or
 *    Tor windows) and a manual "Update now", both non-blocking
 *  - Settings / omnibox helpers: status, per-site on/off, exception list
 *
 * Only tab webContents may ask (isTab), and only for themselves; the answer is computed from the sender frame's own
 * URL and its tab's top URL, so a page can never read another site's settings. No filter list ever reaches a page,
 * only the CSS selectors for its own host.
 */
const crypto = require('crypto');
const shieldLib = require('../shared/privacyShield');

const NO_SHIELD_HOSTS = /(^|\.)(accounts\.google\.com|challenges\.cloudflare\.com|hcaptcha\.com|recaptcha\.net)$/i;

function createShieldService({
  getSettings, privateWindow = false, tor = false, data, lists, policy, isTab, tabUrlOf,
  isChallengeUrl = () => false, isNoActHost = () => false, broadcast = () => {},
  now = () => Date.now(), setTimer = setTimeout, setRepeat = setInterval, smoke = false, log = () => {},
}) {
  // fresh per app session: farbling values differ every start; the marker / event names can't be guessed by pages
  const seed = crypto.randomBytes(16).toString('hex');
  const mark = '__jiv_' + crypto.randomBytes(6).toString('hex');
  const evt = 'jiv-' + crypto.randomBytes(6).toString('hex');
  let lastUpdate = { at: null, ok: null, error: null };
  let timers = [];

  const eff = () => shieldLib.effective(getSettings(), { privateWindow: !!privateWindow });
  const originOf = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : ''; } catch { return ''; } };
  const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };

  /** Why the shield must not touch this page (string) or null. */
  function skipReason(url, topUrl) {
    if (!/^https?:/i.test(String(url || ''))) return 'not-web';
    const top = topUrl || url;
    if (shieldLib.siteExempt(data, originOf(top))) return 'site-off';
    if (shieldLib.isTradingSite(top) || shieldLib.isTradingSite(url)) return 'trading';
    if (NO_SHIELD_HOSTS.test(hostOf(url)) || NO_SHIELD_HOSTS.test(hostOf(top))) return 'sign-in-or-check';
    try { if (isChallengeUrl(url) || isNoActHost(url)) return 'sign-in-or-check'; } catch { /* */ }
    return null;
  }

  /** What one frame gets: fingerprint protection and/or cosmetic hiding. */
  function frameConfig(url, topUrl) {
    const e = eff();
    const skip = skipReason(url, topUrl);
    if (skip || e.level === 'off') return { level: e.level, fingerprint: false, cosmetic: false, skip: skip || 'off' };
    return {
      level: e.level,
      fingerprint: !!e.fingerprint,
      fingerprintLevel: e.level,
      cosmetic: !!e.cosmetic,
      seed, mark, evt,
    };
  }

  /** Cosmetic CSS for a frame: site rules on Standard, plus generic rules on Strict. Empty when not applicable. */
  function cosmetic(url, topUrl) {
    const c = frameConfig(url, topUrl);
    if (!c.cosmetic || !policy || typeof policy.cosmeticCss !== 'function') return '';
    try { return String(policy.cosmeticCss(url, { generic: !!eff().genericCosmetic }) || '').slice(0, 2 * 1024 * 1024); } catch { return ''; }
  }

  // ---------- IPC from pages ----------
  function senderInfo(e) {
    if (!e || !e.sender || !isTab(e.sender)) return null;
    let url = ''; let top = '';
    try { url = (e.senderFrame && e.senderFrame.url) || ''; } catch { url = ''; }
    // the frame tree's own top URL: during a navigation the webContents URL can still be the previous page
    try { top = (e.senderFrame && e.senderFrame.top && e.senderFrame.top.url) || (tabUrlOf ? tabUrlOf(e.sender) : e.sender.getURL()); } catch { top = ''; }
    return { url: url || top, top: top || url };
  }
  function register(ipcMain) {
    ipcMain.on('shield:frameConfig', (e) => { const s = senderInfo(e); e.returnValue = s ? frameConfig(s.url, s.top) : null; });
    ipcMain.handle('shield:frameConfig', (e) => { const s = senderInfo(e); return s ? frameConfig(s.url, s.top) : null; });
    // the URL argument from the page is ignored: CSS is always for the frame that asks
    ipcMain.on('shield:cosmetic', (e) => { const s = senderInfo(e); e.returnValue = s ? cosmetic(s.url, s.top) : ''; });
    ipcMain.handle('shield:cosmetic', (e) => { const s = senderInfo(e); return s ? cosmetic(s.url, s.top) : ''; });
    ipcMain.on('shield:fpAttempt', (e) => { if (senderInfo(e) && policy && policy.bumpStat) policy.bumpStat(e.sender, 'fp'); });
  }

  // ---------- filter lists ----------
  const canUpdate = () => !tor && !privateWindow && !!lists && typeof lists.update === 'function';
  async function updateLists({ manual = false } = {}) {
    if (tor) throw new Error('Filter lists are not downloaded in Tor windows. They use the lists from your normal profile or the bundled ones.');
    if (privateWindow) throw new Error('Filter lists are not downloaded in Incognito windows. Update them from a normal window.');
    if (!lists) throw new Error('Filter lists are unavailable.');
    try {
      const info = await lists.update();
      lastUpdate = { at: now(), ok: true, error: null, manual };
      broadcast();
      return info;
    } catch (err) {
      lastUpdate = { at: now(), ok: false, error: String((err && err.message) || err).slice(0, 300), manual };
      throw err;
    }
  }
  function resetLists() {
    if (tor || privateWindow) throw new Error('Reset the filter lists from a normal window.');
    const info = lists ? lists.resetToBundled() : null;
    broadcast();
    return info;
  }
  /** Scheduled refresh (opt-in): first check a minute after start, then every 6 hours; each check only fetches when due. */
  function start() {
    if (smoke || timers.length) return;
    // warm the engine in the background so the first page doesn't pay for deserialising it
    timers.push(setTimer(() => { try { if (eff().blockRequests && lists) lists.load(); } catch { /* */ } }, 1500));
    const check = () => {
      try {
        const s = shieldLib.normalize(getSettings().privacyShield);
        if (!s.autoUpdateLists || !canUpdate() || !lists.updateDue()) return;
        updateLists({ manual: false }).catch((err) => log('shield list update failed: ' + (err && err.message)));
      } catch { /* never break startup */ }
    };
    timers.push(setTimer(check, 60 * 1000));
    timers.push(setRepeat(check, 6 * 3600 * 1000));
    for (const t of timers) { try { t.unref && t.unref(); } catch { /* */ } }
  }
  function stop() { for (const t of timers) { clearTimeout(t); clearInterval(t); } timers = []; }

  // ---------- Settings / omnibox ----------
  function info({ wc } = {}) {
    let li = null;
    try { li = lists ? lists.info() : null; } catch (err) { li = { available: false, error: String(err.message || err) }; }
    const s = shieldLib.normalize(getSettings().privacyShield);
    return {
      settings: s, effective: eff(), privateWindow: !!privateWindow, tor: !!tor,
      lists: li, canUpdate: canUpdate(), updateDue: !!(lists && canUpdate() && lists.updateDue()), lastUpdate,
      exceptions: shieldLib.exemptSites(data),
      stats: wc && policy ? policy.stats(wc.id) : null,
    };
  }
  function siteState(url) {
    const origin = shieldLib.originFor(url);
    return { origin, on: !!origin && !shieldLib.siteExempt(data, origin), level: eff().level };
  }
  function setSite(input, on) {
    const origin = shieldLib.originFor(input);
    if (!origin) throw new Error('Enter a website, for example example.com');
    data.setPerm(origin, shieldLib.SITE_PERM, on ? null : 'allow');
    broadcast();
    return { origin, on: !!on, exceptions: shieldLib.exemptSites(data) };
  }
  function clearSites() {
    for (const o of shieldLib.exemptSites(data)) data.setPerm(o, shieldLib.SITE_PERM, null);
    broadcast();
    return { exceptions: [] };
  }

  return { frameConfig, cosmetic, skipReason, register, updateLists, resetLists, start, stop, info, siteState, setSite, clearSites, canUpdate, _ids: { seed, mark, evt } };
}

module.exports = { createShieldService };
