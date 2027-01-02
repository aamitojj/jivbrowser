'use strict';
const { app, BrowserWindow, WebContentsView, ipcMain, session, safeStorage, shell, Menu, dialog, Notification, nativeTheme, protocol, clipboard, screen, globalShortcut, powerSaveBlocker, powerMonitor, Tray, nativeImage } = require('electron');
require('./hardening').lockdownPackaged({ isPackaged: app.isPackaged, commandLine: app.commandLine, exit: (c) => { app.exit(c); process.exit(c); } }); // release builds: no QA hooks, no debug ports
const os = require('os');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const { Store, IncognitoStore, migrateLegacy } = require('./store');
const files = require('./files');
const jivHelp = require('../shared/jivHelp');
const { rasterize } = require('./pdfRaster');
const { normLangs } = require('../shared/fileExtract');
const { Updater } = require('./updater');
const importer = require('../shared/importer');
const checklist = require('../shared/checklist');
const templates = require('../shared/templates');
const reminders = require('../shared/reminders');
const { valueFor, dateFormatFor } = require('../shared/matcher');
const bridge = require('./bridge');
const { runRefresh } = require('./refresh');
const { KnowledgeBase } = require('../shared/kb');
const providers = require('../shared/providers');
const { detectLocalAI } = require('../shared/detect');
const aiConnect = require('../shared/aiConnect');
const aiKeysLib = require('../shared/aiKeys');
const aiRoutingLib = require('../shared/aiRouting');
const { createFailover } = require('../shared/aiFailover');
const localAi = require('./localAi');
const agent = require('../shared/agent');
const safety = require('../shared/safety');
const profileSchema = require('../shared/profileSchema');
const usca = require('../shared/usca');
const slotsLib = require('../shared/slots');
const { createSlotMonitor } = require('./slotMonitor');
const { createCapture } = require('./captureMain');
const { createAgentHost } = require('./agentHost');
const { createControlBridge, parseOrigins } = require('./controlBridge');
const { createControlBrowser } = require('./controlBrowser');
const externalGuard = require('../shared/guard');
const { createTokenUsage } = require('../shared/tokenUsage');
let controlBridge = null; let tokenUsage = null;
const { createTrading } = require('./trading/host');
const { KITE_MAIN_CHANNELS } = require('../shared/trading/kiteChannels');
const { describeSecretStore } = require('../shared/secretStore');
function secretStoreInfo() { let backend = ''; try { if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend) backend = safeStorage.getSelectedStorageBackend(); } catch { /* ignore */ } return describeSecretStore({ platform: process.platform, mode: store ? store.encryptionMode : 'fallback', backend }); }
const { createLock } = require('./lock');
const { createUploader } = require('./upload');
const widgets = require('../shared/widgets');
const branding = require('./branding');
const BS = require('../shared/browserSettings');
const searchLib = require('../shared/search');
const netutil = require('../shared/netutil');
const { BrowserData } = require('./browserData');
const browserImport = require('./browserImport');
const netPolicy = require('./netPolicy');
// Cross-site iframes (e.g. Cloudflare's challenges.cloudflare.com Turnstile frame), service workers and shared
// workers do NOT use the session's setUserAgent(); they fall back to app.userAgentFallback, which by default is the
// Electron UA ("Chrome/x.y.z.w Electron/45.0.0"). A UA that differs between the page and the challenge frame makes a
// human-completed check fail and loop, so make the fallback the same reduced Chromium UA every frame sends.
app.userAgentFallback = netPolicy.chromeUA();
const { createDownloads } = require('./downloads');
const { createDownloadPower } = require('./downloadPower');
const { createDownloadTray } = require('./downloadTray');
const gesturesLib = require('../shared/gestures');
const swipeLib = require('../shared/swipeNav');
const downloadPowerPolicy = require('../shared/downloadPowerPolicy');
const chromiumFeatures = require('../shared/chromiumFeatures');
const internal = require('./internal');
const { createPasswords } = require('./passwords');
const { createPwImport } = require('./pwImport');
const { createGoogleAccount } = require('./googleAccount');
const gacctLib = require('../shared/googleAccount');
const botBlock = require('../shared/botBlock');
const aiModeLib = require('../shared/aiMode');
const netErrors = require('../shared/netErrors');
const challengeGuard = require('../shared/challengeGuard');
const dockLayout = require('../renderer/dockLayout');
let aiMode = null; const challenges = challengeGuard.createTracker();
const visaSites = require('../shared/visaSites');
const openBrowser = require('./openBrowser');
const { createPopup } = require('./popup');
const menus = require('./menus');
const { createReader } = require('./reader');
const { createItr } = require('./itr');
const jivSearchLib = require('../shared/jivSearch');
const { createJivSearchService } = require('./jivSearchService');
const { createJivSearchHandlers } = require('./jivSearchHandlers');
const torLib = require('../shared/torConfig');
const sleepingLib = require('../shared/sleepingTabs');
const shieldLib = require('../shared/privacyShield');
const torMgrLib = require('./torManager');

const SMOKE = process.env.AIB_SMOKE === '1';
// Incognito runs as its own process (own window, in-memory session, nothing written to history)
// v0.10 Tor windows run as their own process too: Incognito rules + everything through the local Tor SOCKS5 port.
const TOR = process.argv.includes('--jiv-tor') || process.env.AIB_TOR === '1';
const INCOGNITO = TOR || process.argv.includes('--jiv-incognito') || process.env.AIB_INCOGNITO === '1';
const PARTITION = TOR ? torLib.TOR_PARTITION : INCOGNITO ? 'jiv-incognito' : 'persist:browse';
const TOR_PORTS = TOR ? (() => {
  const n = (v) => { const x = Number(v); return Number.isInteger(x) && x > 1024 && x < 65536 ? x : null; };
  const r = () => 20000 + require('crypto').randomInt(0, 40000);
  const socks = n(process.env.AIB_TOR_SOCKS) || r(); let control = n(process.env.AIB_TOR_CONTROL) || r(); if (control === socks) control += 1;
  return { socks, control };
})() : null;
if (TOR) {
  // Before 'ready': every request of this process (all sessions, main-process fetches) goes to Tor's SOCKS5 port with
  // remote DNS (local name resolution is mapped to NOTFOUND), WebRTC may not use non-proxied UDP, and the clock is UTC.
  for (const [k, v] of torLib.chromiumSwitches(TOR_PORTS.socks)) app.commandLine.appendSwitch(k, v);
  process.env.TZ = 'UTC';
  // Node's own fetch does not use Chromium's proxy: refuse it here so nothing in this process can bypass Tor.
  const nodeFetch = globalThis.fetch;
  globalThis.fetch = (u, init) => { const h = (() => { try { return new URL(String(u && u.url ? u.url : u)).hostname; } catch { return ''; } })(); if (/^(127\.0\.0\.1|localhost|\[::1\])$/.test(h)) return nodeFetch(u, init); return Promise.reject(new Error('Direct network access is off in Tor windows.')); };
}
protocol.registerSchemesAsPrivileged([{ scheme: 'jiv', privileges: { standard: true, secure: true, supportFetchAPI: false } }]);
app.setName('Jiv Browser');
if (process.platform === 'win32') app.setAppUserModelId('com.jivbrowser.app');
if (process.env.AIB_USERDATA) app.setPath('userData', process.env.AIB_USERDATA);
else app.setPath('userData', path.join(app.getPath('appData'), 'Jiv Browser'));
let incognitoTmp = null;
if (INCOGNITO) {
  // Chromium's own caches for this window go to a throw-away folder (deleted on exit)
  try { incognitoTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-incognito-')); app.setPath('sessionData', incognitoTmp); } catch { incognitoTmp = null; }
}
const gotLock = INCOGNITO || SMOKE || app.requestSingleInstanceLock();
if (SMOKE) {
  app.commandLine.appendSwitch('disable-gpu');
  // Smoke only: fake look-alike / attacker hostnames resolve to the local fixture server.
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP ircc-canada-visa.test 127.0.0.1, MAP evil-collector.test 127.0.0.1, MAP upgrade-test.example 127.0.0.1, MAP tracker-test.example 127.0.0.1, MAP thirdparty-test.example 127.0.0.1');
}

// Chromium feature flags must be set before ready. ParallelDownloading is opt-in (desktop Chromium default is off).
(function applyEarlyChromiumFeatures() {
  let parallel = false; let connections = chromiumFeatures.DEFAULT_CONNECTIONS;
  if (TOR) { global.__jivChromiumFeatures = chromiumFeatures.planEarlyFlags({ existingEnable: app.commandLine.getSwitchValue('enable-features'), parallelAccelerated: false, connections }); return; } // Tor: one connection per download
  try {
    const settingsPath = path.join(app.getPath('userData'), 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const json = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      parallel = chromiumFeatures.parallelFromSettingsJson(json);
      connections = chromiumFeatures.connectionsFromSettingsJson(json);
      // Also accept already-merged browserSettings shape written by saveBset
      if (!parallel && json.browser && json.browser.downloads) parallel = !!json.browser.downloads.parallelAccelerated;
    }
  } catch { parallel = false; }
  const existing = app.commandLine.getSwitchValue('enable-features');
  const plan = chromiumFeatures.planEarlyFlags({ existingEnable: existing, parallelAccelerated: parallel, connections });
  if (plan.enableFeatures) {
    // Re-append merged list so we never drop unrelated features already on the command line
    app.commandLine.appendSwitch('enable-features', plan.enableFeatures);
  }
  global.__jivChromiumFeatures = plan;
})();


let win; let store; let kb; let updater; let splash = null; let taskbarAnim = null;
let lastPlanKeys = new Map(); // fid -> profile key from the last reviewed plan (for per-portal templates)
let migrated = [];
const tabs = new Map(); let activeTabId = null; let nextTabId = 1;
let viewport = { x: 0, y: 90, width: 1200, height: 500 };
let overlay = false;
let lastPage = null; // last extracted page for the active tab
let slotMon; let cap; let agentHost; let trading = null; let lock; let uploader; let mascot = null; let mascotPos = null; let mascotState = { state: 'idle' };
const ds160 = { timer: null, lastNav: 0, warned: false };
let data = null; let bsCache = null; let policy = null; let downloads = null; let downloadPower = null; let downloadTray = null; let isQuiting = false; let passwords = null; let pwImport = null; let google = null; let popup = null; let reader = null; let A = null;
const groups = new Map(); let nextGroupId = 1;

const ROOT = path.join(__dirname, '..', '..');
const KB_FILE = path.join(ROOT, 'kb', 'knowledge.json');

// ---------------- helpers ----------------
function send(ch, payload) { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); }
function activeTab() { return tabs.get(activeTabId) || null; }
function ordered() { return [...tabs.values()]; }
function tabOfWc(wc) { for (const t of tabs.values()) if (t.view && t.view.webContents === wc) return t; return null; }
/** webContents of a tab, or null while the tab sleeps (v0.14 sleeping tabs unload the page). */
function wcOf(t) { try { return t && t.view && !t.view.webContents.isDestroyed() ? t.view.webContents : null; } catch { return null; } }
let sleeper = null; // v0.14 sleeping tabs (created once the window exists)
let shield = null; let shieldLists = null; // v0.14 Privacy Shield service + filter list manager
function isTabWc(wc) { return !!tabOfWc(wc); }
let torBrowserOverlay = null; // Tor windows: settings changes stay in this window's memory
function bset() {
  if (!bsCache) { bsCache = BS.merge(BS.defaults(), torBrowserOverlay || (store && store.getSettings().browser) || {}); if (TOR) bsCache = torLib.forcedSettings(bsCache); }
  return bsCache;
}
internal.setThemeGetter(() => (TOR ? 'hud-tor' : themeName()));
// v0.13: Tor windows use the HUD look with their own violet accent (body.tor); Incognito stays plain dark
function themeName() { return TOR || INCOGNITO ? 'hud' : /* Incognito uses the red HUD like normal windows; Tor adds its violet accent via body.tor */ (bset().theme === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : bset().theme); }
function tabInfo(t) {
  const wc = wcOf(t);
  if (!wc) { // sleeping tab: show what was saved when it went to sleep
    const sn = t.sleepSnap || {}; const url = sn.url || '';
    let bookmarked = false; try { bookmarked = !!(data && url && data.bookmarkOp('find', { url })); } catch { bookmarked = false; }
    const ents = sn.entries || [];
    return {
      id: t.id, title: sn.title || url || 'New tab', url, loading: false, canBack: (sn.index || 0) > 0, canForward: (sn.index || 0) < ents.length - 1, active: t.id === activeTabId, domain: safety.domainVerdict(url, kb.data),
      pinned: !!t.pinned, muted: !!sn.muted, audible: false, groupId: t.groupId || null, favicon: t.favicon || null, zoom: 1,
      bookmarked, crashed: false, blocked: { ads: 0, cookies: 0 }, internal: internal.pageOf(url), secure: /^(https|jiv|file):/.test(url),
      sleeping: true, sleptAt: t.sleptAt || null, neverSleep: !!t.neverSleep,
    };
  }
  const url = wc.getURL();
  let bookmarked = false; try { bookmarked = !!(data && url && url !== 'about:blank' && data.bookmarkOp('find', { url })); } catch { bookmarked = false; }
  return {
    id: t.id, title: wc.getTitle() || (url && url !== 'about:blank' ? url : 'New tab'), url, loading: wc.isLoading(), canBack: wc.navigationHistory.canGoBack(), canForward: wc.navigationHistory.canGoForward(), active: t.id === activeTabId, domain: safety.domainVerdict(url, kb.data),
    pinned: !!t.pinned, muted: wc.isAudioMuted(), audible: !!t.audible, groupId: t.groupId || null, favicon: t.favicon || null, zoom: Math.round(wc.getZoomFactor() * 100) / 100,
    sleeping: false, neverSleep: !!t.neverSleep, shield: shield && /^https?:/.test(url) ? shield.siteState(url) : null,
    bookmarked, crashed: !!t.crashed, blocked: policy ? policy.stats(wc.id) : { ads: 0, cookies: 0 }, internal: internal.pageOf(url), secure: /^(https|jiv|file):/.test(url),
  };
}
function pushTabs() { send('tabs:update', ordered().map(tabInfo)); send('groups:update', [...groups.values()]); scheduleSession(); }

/** Omnibox text → URL, with the chosen search engine (or a keyword engine). */
function normalizeUrl(input) {
  const s = String(input || '').trim();
  if (!s) return 'about:blank';
  const cfg = searchLib.normalizeConfig(bset().search);
  const r = searchLib.resolveInput(s, cfg, { httpsFirst: bset().httpsFirst });
  // v0.10 Jiv Search: "?query", or plain search text when Jiv Search is the default (keyword searches keep their engine)
  const route = jivSearchLib.routeQuery(s, { defaultJiv: cfg.jivDefault, keyword: r.kind === 'search' && r.query !== s });
  if (route.jiv && !TOR) return jivSearchLib.jivUrl(route.query); // Jiv Search is off in Tor windows
  return r.url;
}

function layout() {
  for (const t of tabs.values()) {
    if (!t.view) continue; // sleeping
    // an empty tab shows the UI's new-tab page (#blank) underneath instead of a white about:blank view
    const u = t.view.webContents.getURL();
    const show = t.id === activeTabId && !overlay && !!u && u !== 'about:blank';
    t.view.setVisible(show);
    if (show && TOR && !htmlFullscreen) { const lb = torLib.letterbox(viewport.width, viewport.height); t.view.setBounds({ x: Math.round(viewport.x + lb.x), y: Math.round(viewport.y + lb.y), width: lb.width, height: lb.height }); } // letterboxing: common page sizes
    else if (show) t.view.setBounds({ x: Math.round(viewport.x), y: Math.round(viewport.y), width: Math.max(0, Math.round(viewport.width)), height: Math.max(0, Math.round(viewport.height)) });
  }
  placeMascot();
}

// ---------------- Jiv mascot (separate transparent view, always above the tab) ----------------
const MASCOT_W = 92; const MASCOT_H = 104;
function mascotEnabled() { if (TOR) return false; /* no sidebot in Tor windows */ const m = store.getSettings().mascot; return !m || m.enabled !== false; }
function createMascot() {
  if (mascot || !mascotEnabled()) return;
  mascot = new WebContentsView({ webPreferences: { preload: path.join(__dirname, '..', 'preload', 'mascot-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, focusOnNavigation: false } }); // overlay: never take keyboard focus on load
  mascot.setBackgroundColor('#00000000');
  mascot.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'mascot.html'));
  mascot.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mascot.webContents.on('will-navigate', (e) => e.preventDefault());
  mascot.webContents.on('did-finish-load', () => pushMascot());
  mascotPos = store.getSettings().mascotPos || { right: 22, bottom: 22 };
  win.contentView.addChildView(mascot);
  placeMascot();
}
function raiseMascot() { if (mascot) { win.contentView.removeChildView(mascot); win.contentView.addChildView(mascot); placeMascot(); } }
function placeMascot() {
  if (!mascot) return;
  const vis = !overlay && viewport.width > 200 && viewport.height > 150;
  mascot.setVisible(vis);
  if (!vis) return;
  const right = Math.min(Math.max(0, mascotPos.right), Math.max(0, viewport.width - MASCOT_W));
  const bottom = Math.min(Math.max(0, mascotPos.bottom), Math.max(0, viewport.height - MASCOT_H));
  mascot.setBounds({ x: Math.round(viewport.x + viewport.width - MASCOT_W - right), y: Math.round(viewport.y + viewport.height - MASCOT_H - bottom), width: MASCOT_W, height: MASCOT_H });
}
function pushMascot() {
  if (!mascot || mascot.webContents.isDestroyed()) return;
  const l = lock ? lock.status() : {};
  mascot.webContents.send('mascot:state', { ...mascotState, shield: true, locked: !!l.locked, slots: slotMon && slotMon.status().running });
}
function setMascot(st) { mascotState = { ...mascotState, ...st }; pushMascot(); }

// ---------------- tabs (Chrome model: pinned first, groups, opener placement, closed-tab stack) ----------------
function snapshotTab(t) {
  if (!t.view) return t.sleepSnap ? { ...t.sleepSnap } : null; // sleeping: the snapshot taken before unloading
  const wc = t.view.webContents; if (wc.isDestroyed()) return null;
  const nh = wc.navigationHistory; let entries = []; let index = 0;
  try { entries = nh.getAllEntries().map((e) => ({ url: e.url, title: e.title })); index = nh.getActiveIndex(); } catch { entries = []; }
  entries = entries.filter((e) => e.url && !/^(about:blank|jiv:\/\/warning|jiv:\/\/reader)/.test(e.url));
  if (entries.length > 50) { const cut = entries.length - 50; entries = entries.slice(cut); index = Math.max(0, index - cut); }
  index = Math.min(Math.max(0, index), Math.max(0, entries.length - 1));
  const g = t.groupId ? groups.get(t.groupId) : null;
  return { url: wc.getURL(), title: wc.getTitle(), pinned: !!t.pinned, muted: wc.isAudioMuted(), groupId: t.groupId || null, group: g ? { title: g.title, color: g.color } : null, entries, index };
}
let sessionTimer = null;
function sessionData() { return { tabs: ordered().map(snapshotTab).filter((s) => s && s.entries.length), activeIndex: ordered().indexOf(activeTab()), groups: [...groups.values()] }; }
function scheduleSession() {
  if (INCOGNITO || !data) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => { try { const s = sessionData(); data.saveSession(s.tabs, { activeIndex: s.activeIndex, groups: s.groups }); } catch { /* ignore */ } }, 800);
}
function saveSessionNow() { if (INCOGNITO || !data) return; clearTimeout(sessionTimer); try { const s = sessionData(); data.saveSessionNow(s.tabs, { activeIndex: s.activeIndex, groups: s.groups }); } catch { /* ignore */ } }

function enforceOrder() {
  const all = ordered(); const pinned = all.filter((t) => t.pinned); const rest = all.filter((t) => !t.pinned);
  // keep each group's tabs contiguous (Chrome does)
  const out = []; const seen = new Set();
  for (const t of rest) {
    if (seen.has(t.id)) continue;
    if (t.groupId) for (const u of rest) { if (u.groupId === t.groupId && !seen.has(u.id)) { out.push(u); seen.add(u.id); } }
    else { out.push(t); seen.add(t.id); }
  }
  tabs.clear(); for (const t of [...pinned, ...out]) tabs.set(t.id, t);
  for (const id of [...groups.keys()]) if (!ordered().some((t) => t.groupId === id)) groups.delete(id);
}
function moveTab(id, toIndex) {
  const all = ordered(); const i = all.findIndex((t) => t.id === id); if (i < 0) return;
  const [t] = all.splice(i, 1); all.splice(Math.max(0, Math.min(all.length, Number(toIndex) || 0)), 0, t);
  // dropping between tabs of a group joins it; dropping outside leaves it
  const left = all[all.indexOf(t) - 1]; const right = all[all.indexOf(t) + 1];
  if (!t.pinned) t.groupId = left && right && left.groupId && left.groupId === right.groupId ? left.groupId : (t.groupId && ((left && left.groupId === t.groupId) || (right && right.groupId === t.groupId)) ? t.groupId : null);
  tabs.clear(); for (const x of all) tabs.set(x.id, x);
  enforceOrder(); pushTabs();
}
function insertAfter(t, afterId) {
  if (!afterId || !tabs.has(afterId)) return;
  const all = ordered().filter((x) => x.id !== t.id);
  let i = all.findIndex((x) => x.id === afterId);
  // Chrome: successive links from one opener go to the right of the previous ones
  while (i + 1 < all.length && all[i + 1].openerId === afterId) i++;
  all.splice(i + 1, 0, t); tabs.clear(); for (const x of all) tabs.set(x.id, x);
}

function popupAllowed(t, url) {
  const origin = BrowserData.originOf(t.view.webContents.getURL());
  const site = origin ? data.getPerm(origin, 'popups') : null;
  if (site === 'allow') return true;
  if (site === 'block') return false;
  if (bset().permDefaults.popups === 'allow') return true;
  if (Date.now() - (t.lastGesture || 0) < 5000) return true; // opened by a click/key press (transient user activation)
  return /^jiv:/.test(url) && internal.isJiv(t.view.webContents.getURL());
}

function createTab(url, opts = {}) {
  const st = bset();
  // A blank new tab must not grab keyboard focus when its about:blank commits (electron#42339): the user is already
  // typing in the address bar / new-tab search box and the first character was lost. Its first real page gets focus below.
  const blankStart = !opts.restore && (!url || url === 'about:blank');
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'page-preload.bundle.js'), // bundled: sandboxed preloads cannot require local files (scripts/build-preload.js)
      contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInSubFrames: true,
      partition: PARTITION, spellcheck: st.spellcheck && !SMOKE, plugins: true, // plugins: Chromium's built-in PDF viewer
      focusOnNavigation: !blankStart,
    },
  });
  if (blankStart) {
    const onNav = (_e, u) => { if (/^about:blank/i.test(String(u || ''))) return; view.webContents.removeListener('did-navigate', onNav); if (!view.webContents.isDestroyed() && activeTabId === id && !overlay) view.webContents.focus(); }; // never steal focus from an open dialog (v0.11 QA: keys typed into the Kite card landed in the page)
    view.webContents.on('did-navigate', onNav);
  }
  // v0.14 sleeping tabs: waking a sleeping tab re-creates its view with the same tab object (same id, pin, group)
  const reuse = opts.reuseTab && tabs.get(opts.reuseTab.id) === opts.reuseTab ? opts.reuseTab : null;
  const id = reuse ? reuse.id : nextTabId++;
  const t = reuse || { id, view, pinned: !!opts.pinned, groupId: opts.groupId && groups.has(opts.groupId) ? opts.groupId : null, openerId: opts.openerId || null, favicon: null, audible: false, lastGesture: 0, created: Date.now() };
  if (reuse) { t.view = view; t.sleeping = false; }
  else {
    tabs.set(id, t);
    if (opts.afterId) insertAfter(t, opts.afterId);
    if (opts.index != null) { const all = ordered().filter((x) => x.id !== id); all.splice(Math.max(0, Math.min(all.length, opts.index)), 0, t); tabs.clear(); for (const x of all) tabs.set(x.id, x); }
    enforceOrder();
  }
  win.contentView.addChildView(view);
  raiseMascot();
  const wc = view.webContents;
  if (opts.muted) wc.setAudioMuted(true);
  wc.setWindowOpenHandler(({ url: u, disposition }) => {
    if (internal.isJiv(u) && !internal.isJiv(wc.getURL())) return { action: 'deny' };
    if (!/^(https?|file|about|blob|data|jiv):/i.test(u)) return { action: 'deny' };
    if (!popupAllowed(t, u)) {
      const origin = BrowserData.originOf(wc.getURL());
      t.blockedPopups = [...(t.blockedPopups || []), u].slice(-5);
      send('infobar', { tabId: id, kind: 'popup', origin, url: u, count: t.blockedPopups.length });
      return { action: 'deny' };
    }
    if (disposition === 'new-window' && /^https?:|^about:blank/.test(u)) {
      // a real pop-up window (sign-in windows need window.opener): small child window in the same session
      return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 640, autoHideMenuBar: true, parent: win, backgroundColor: '#ffffff', webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false } } };
    }
    createTab(u, { background: disposition === 'background-tab', afterId: id, openerId: id, groupId: t.groupId });
    return { action: 'deny' };
  });
  if (TOR) torHardenWc(wc);
  wc.on('did-create-window', (child) => {
    if (TOR) torHardenWc(child.webContents);
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (e, u) => { if (internal.isJiv(u)) e.preventDefault(); });
  });
  if (!TOR) wc.on('will-navigate', (e, u) => { if (torLib.isOnionUrl(u)) { e.preventDefault(); offerTor(u); } });
  wc.on('will-navigate', (e, u) => { if (internal.isJiv(u) && !internal.isJiv(wc.getURL())) { e.preventDefault(); send('notice', { level: 'warn', text: 'A web page tried to open a Jiv settings page. Blocked.' }); } });
  wc.on('will-frame-navigate', (e) => { if (!e.isMainFrame && internal.isJiv(e.url)) e.preventDefault(); });
  const upd = () => { pushTabs(); if (id === activeTabId) layout(); };
  wc.on('page-title-updated', (_e, title) => { if (data && !INCOGNITO) data.setTitle(wc.getURL(), title); upd(); });
  wc.on('did-start-loading', upd); wc.on('did-stop-loading', upd);
  wc.on('did-start-navigation', (d) => {
    if (!d.isMainFrame || d.isSameDocument) return;
    t.favicon = null; t.crashed = false; if (policy) policy.resetStats(wc.id);
    const v = /^https?:/.test(d.url) ? safety.domainVerdict(d.url, kb.data) : null;
    if (v && v.level === 'danger' && bset().safeBrowsing && !sbAllowed.has(netutil.hostOf(d.url))) {
      setImmediate(() => { if (!wc.isDestroyed()) wc.loadURL(`jiv://warning/?type=danger&url=${encodeURIComponent(d.url)}`).catch(() => {}); });
    }
  });
  wc.on('did-frame-finish-load', (_e, isMain) => { if (!isMain) refreshChallengeSoon(t); });
  wc.on('did-navigate', (_e, u, code) => {
    const typed = t.typedNav === u || t.typedNav === u.replace(/\/$/, '');
    t.typedNav = null;
    if (data && code !== 204) data.addVisit(u, wc.getTitle(), { typed });
    if (/^https?:|^file:/.test(u)) wc.setZoomFactor(data ? data.getZoom(u) : 1); else wc.setZoomFactor(1);
    if (findState.tabId === id) stopFind();
    if (google && gacctLib.hostOf(u) === 'accounts.google.com') { t.googleBlockShown = false; google.inspectTab(t).catch(() => {}); }
    upd();
  });
  wc.on('did-navigate-in-page', (_e, u, isMain) => { if (isMain && data) data.addVisit(u, wc.getTitle()); upd(); });
  wc.on('page-favicon-updated', (_e, favs) => { const f = (favs || []).find((x) => /^(https?|data):/.test(x)); t.favicon = f ? String(f).slice(0, 4096) : null; pushTabs(); });
  wc.on('audio-state-changed', (e) => { t.audible = !!e.audible; pushTabs(); });
  wc.on('found-in-page', (_e, r) => { if (findState.tabId === id) send('find:result', { active: r.activeMatchOrdinal, matches: r.matches, final: r.finalUpdate }); });
  wc.on('context-menu', (_e, p) => menus.pageMenu(A, wc, p, { incognito: INCOGNITO, tor: TOR, engineName: searchLib.engineById(bset().search).name }).popup({ window: win }));
  wc.on('enter-html-full-screen', () => { htmlFullscreen = true; send('fullscreen', { html: true }); });
  wc.on('leave-html-full-screen', () => { htmlFullscreen = false; send('fullscreen', { html: false }); });
  wc.on('render-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') { t.crashed = true; pushTabs(); send('notice', { level: 'warn', text: `A tab crashed (${d.reason}). Reload it to try again.` }); } });
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'Escape' && controlBridge?.status().enabled) controlBridge.stop();
    if (input.key === 'Escape' && agentHost && agentHost.running()) { agentHost.stop(); send('notice', { level: 'info', text: 'Jiv Agent stopped (Esc).' }); }
    if (input.key === 'Escape' && findState.tabId) { stopFind(); send('find:close', null); }
    // Ctrl+Tab never reaches the app menu while a page has focus on some platforms
    if (input.control && input.key === 'Tab') { e.preventDefault(); if (input.shift) A.prevTab(); else A.nextTab(); }
  });
  wc.on('did-finish-load', () => {
    upd();
    try { wc.send('jiv:gestures', gestureConfigFor(wc)); } catch { /* ignore */ }
    if (google && gacctLib.hostOf(wc.getURL()) === 'accounts.google.com') google.inspectTab(t).catch(() => {});
    if (policy && !policy.calibrated() && /^https?:/.test(wc.getURL())) wc.executeJavaScriptInIsolatedWorld(1010, [{ code: 'navigator.userAgentData ? navigator.userAgentData.getHighEntropyValues(["fullVersionList"]).then((v) => ({ brands: v.brands, fullVersionList: v.fullVersionList, languages: [...navigator.languages] })) : null' }]).then((v) => policy.calibrate(v)).catch(() => {});
    if (aiMode.isAssisted()) onDs160Load(id, wc).catch(() => {});
    checkBotBlock(t);
    refreshChallenge(t);
    // US visa portals (state.gov, usvisascheduling.com, ais.usvisa-info.com, ustraveldocs.com): nothing runs automatically
    if (id === activeTabId) { lastPage = null; send('page:loaded', { tabId: id, url: wc.getURL(), title: wc.getTitle(), domain: safety.domainVerdict(wc.getURL(), kb.data), guide: kb.guessGuide({ url: wc.getURL(), title: wc.getTitle() }), noAutoScan: visaSites.isProtectedVisaHost(wc.getURL()) }); }
  });
  wc.on('did-fail-load', (_e, code, desc, u, isMain) => {
    if (!isMain || code === -3) return;
    const http = policy && policy.failedUpgrade(wc.id, u);
    if (http) { wc.loadURL(`jiv://warning/?type=https&url=${encodeURIComponent(http)}`).catch(() => {}); return; }
    if (TOR && torLib.shouldRetryOnion(t.onionRetry || (t.onionRetry = new Map()), u, code)) {
      send('notice', { level: 'info', text: `${netutil.hostOf(u)} is slow to answer (onion sites can take up to a minute the first time). Waiting for Tor to reach it, then trying once more.` });
      const pu = new URL(u); const port = Number(pu.port) || (pu.protocol === 'https:' ? 443 : 80);
      send('infobar', { tabId: t.id, kind: 'loaderror', title: 'Connecting to the onion site', text: 'Tor is building a path to this onion service (up to 2 minutes). The page opens by itself when it answers.', errKind: 'timeout', url: u });
      torMgrLib.warmSocks({ socksPort: TOR_PORTS.socks, host: pu.hostname, port }).then((ok) => {
        if (wc.isDestroyed()) return;
        if (ok) { wc.loadURL(u).catch(() => {}); return; }
        send('infobar', { tabId: t.id, kind: 'loaderror', title: 'The onion site did not answer', text: `It may be offline, or the address may be wrong. Reload to try again. (${netutil.hostOf(u)})`, errKind: 'timeout', url: u });
      });
      return;
    }
    if (!netErrors.shouldShow({ isMain, code, downloadAt: t.downloadAt })) return;
    const e = netErrors.describe(code, desc);
    t.loadError = { url: u, code };
    const help = TOR && torLib.isOnionUrl(u) ? 'Onion sites can take up to a minute to answer the first time. Reload to try again.' : TOR ? `${e.help} Tor connections are slower; Reload once or try New identity.` : e.help;
    send('infobar', { tabId: t.id, kind: 'loaderror', title: e.title, text: `${help} (${e.name}, ${netutil.hostOf(u) || 'this page'})`, errKind: e.kind, url: u });
  });
  wc.on('did-navigate', () => { if (t.loadError) { t.loadError = null; send('infobar:close', { tabId: t.id, kind: 'loaderror' }); } });
  if (!opts.background) activate(id); else pushTabs();
  if (opts.restore && opts.restore.entries && opts.restore.entries.length) {
    const r = opts.restore; const fallback = () => wc.loadURL(normalizeUrl((r.entries[r.index || 0] || r.entries[0]).url)).catch(() => {});
    if (typeof wc.navigationHistory.restore === 'function') wc.navigationHistory.restore({ entries: r.entries, index: r.index || 0 }).catch(fallback); else fallback();
  } else {
    const target = normalizeUrl(url || 'about:blank');
    if (opts.typed) t.typedNav = target;
    wc.loadURL(target).catch(() => {});
  }
  return t;
}

function activate(id) {
  if (!tabs.has(id)) return;
  if (!tabs.get(id).view && sleeper) sleeper.wake(tabs.get(id)); // v0.14: waking a sleeping tab
  if (findState.tabId && findState.tabId !== id) { stopFind(); send('find:close', null); }
  activeTabId = id; lastPage = null; tabs.get(id).lastActive = Date.now();
  const g = tabs.get(id).groupId && groups.get(tabs.get(id).groupId); if (g && g.collapsed) g.collapsed = false;
  layout(); pushTabs();
}
function closeTab(id, { noRestore = false } = {}) {
  const t = tabs.get(id); if (!t) return;
  const snap = snapshotTab(t);
  const all = ordered(); const idx = all.indexOf(t);
  if (snap && data && !noRestore) data.pushClosed({ ...snap, index0: idx });
  if (findState.tabId === id) stopFind();
  if (t.view) { try { win.contentView.removeChildView(t.view); t.view.webContents.close(); } catch { /* */ } }
  tabs.delete(id); challenges.forget(id);
  if (activeTabId === id) {
    // Chrome: go to the opener if it's adjacent, else the tab to the right, else the left one
    const rest = ordered(); const opener = t.openerId && tabs.get(t.openerId);
    activeTabId = rest.length ? (opener ? opener.id : (rest[Math.min(idx, rest.length - 1)] || rest[rest.length - 1]).id) : null;
  }
  for (const g of [...groups.keys()]) if (!ordered().some((x) => x.groupId === g)) groups.delete(g);
  if (!tabs.size) createTab(newTabUrl()); else { layout(); pushTabs(); }
}
function reopenClosed(i) {
  if (!data) return null;
  let c = null;
  if (typeof i === 'number' && data.closed[i]) c = data.closed.splice(i, 1)[0]; else c = data.popClosed();
  if (!c) return null;
  let groupId = c.groupId && groups.has(c.groupId) ? c.groupId : null;
  if (!groupId && c.group) groupId = restoreGroup(c.group);
  return createTab(null, { restore: c, pinned: c.pinned, muted: c.muted, groupId, index: c.index0 });
}
function newTabUrl() { return 'about:blank'; } // the UI's new-tab page
function restoreGroup(g) { const id = 'g' + (nextGroupId++); groups.set(id, { id, title: String((g && g.title) || '').slice(0, 60), color: menus.GROUP_COLORS.includes(g && g.color) ? g.color : 'blue', collapsed: false }); return id; }

// ---------------- tab groups ----------------
function newGroupFor(tabIds, { title = '', color } = {}) {
  const id = 'g' + (nextGroupId++);
  const used = new Set([...groups.values()].map((g) => g.color));
  const c = menus.GROUP_COLORS.includes(color) ? color : (menus.GROUP_COLORS.find((x) => !used.has(x)) || 'blue');
  const g = { id, title: String(title).slice(0, 60), color: c, collapsed: false };
  groups.set(id, g);
  for (const tid of tabIds) { const t = tabs.get(tid); if (t) { t.pinned = false; t.groupId = id; } }
  enforceOrder(); pushTabs();
  return g;
}
function groupUpdate(id, patch = {}) {
  const g = groups.get(id); if (!g) return null;
  if ('title' in patch) g.title = String(patch.title || '').slice(0, 60);
  if ('color' in patch && menus.GROUP_COLORS.includes(patch.color)) g.color = patch.color;
  if ('collapsed' in patch) {
    g.collapsed = !!patch.collapsed;
    const a = activeTab();
    if (g.collapsed && a && a.groupId === id) { const other = ordered().find((t) => t.groupId !== id); if (other) activate(other.id); else g.collapsed = false; }
  }
  pushTabs(); return g;
}

// ---------------- find / zoom / page actions ----------------
const findState = { tabId: null, text: '' };
function startFind({ text, forward = true, findNext = false, matchCase = false } = {}) {
  const t = activeTab(); if (!t) return null;
  const s = String(text || '');
  if (!s) { stopFind(); send('find:result', { active: 0, matches: 0, final: true }); return null; }
  const again = findState.tabId === t.id && findState.text === s;
  findState.tabId = t.id; findState.text = s;
  return t.view.webContents.findInPage(s, { forward, findNext: again ? !!findNext : true, matchCase });
}
function stopFind(action = 'keepSelection') { const t = tabs.get(findState.tabId); findState.tabId = null; findState.text = ''; if (t && !t.view.webContents.isDestroyed()) t.view.webContents.stopFindInPage(action); }
const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
function zoom(dir) {
  const t = activeTab(); if (!t) return 1;
  const wc = t.view.webContents; const cur = wc.getZoomFactor();
  let f = 1;
  if (dir > 0) f = ZOOMS.find((z) => z > cur + 0.001) || 5;
  else if (dir < 0) f = [...ZOOMS].reverse().find((z) => z < cur - 0.001) || 0.25;
  const u = wc.getURL();
  if (data && /^https?:|^file:/.test(u)) f = data.setZoom(u, f);
  // Chrome applies per-site zoom to every tab on the same host
  const host = BrowserData.hostOf(u);
  for (const x of tabs.values()) if (x.view && (x === t || (host && BrowserData.hostOf(x.view.webContents.getURL()) === host))) x.view.webContents.setZoomFactor(f);
  pushTabs(); send('zoom:changed', { factor: f, tabId: t.id });
  return f;
}

// ---------------- everyday-browser features (v0.4) ----------------
const sbAllowed = new Set(); // hosts the user chose to visit despite a Safe Browsing warning (this run only)
const pendingPerm = new Map(); let permSeq = 1;
let htmlFullscreen = false;
function saveBset(partial) {
  if (TOR) { torBrowserOverlay = BS.merge(bset(), partial || {}); bsCache = null; } else { const s = store.getSettings(); s.browser = BS.merge(bset(), partial || {}); store.saveSettings(s); bsCache = null; }
  applyLiveSettings(); pushTabs(); send('browser:settings', publicBset());
  return bset();
}
function publicBset() { const b = bset(); return { ...b, engine: searchLib.engineById(b.search), theme: b.theme, themeName: themeName(), incognito: INCOGNITO, tor: TOR }; }
function applyLiveSettings() {
  const b = bset();
  try { nativeTheme.themeSource = INCOGNITO ? 'dark' : (b.theme === 'system' ? 'system' : b.theme === 'hud' ? 'dark' : b.theme); } catch { /* ignore */ }
  const ses = session.fromPartition(PARTITION);
  try {
    ses.setSpellCheckerEnabled(!!b.spellcheck && !SMOKE);
    if (process.platform !== 'darwin') { const avail = ses.availableSpellCheckerLanguages || []; const langs = b.spellLangs.filter((l) => !avail.length || avail.includes(l)); if (langs.length) ses.setSpellCheckerLanguages(langs); }
  } catch { /* spell check is best-effort */ }
  send('theme', themeName());
  try { if (downloads) downloads.pump(); } catch { /* ignore */ }
  try { if (downloadPower) downloadPower.sync(); } catch { /* ignore */ }
  try { syncDownloadTray(); } catch { /* ignore */ }
  // Push gesture config to open tabs (preload listens on jiv:gestures)
  try {
    for (const tab of tabs.values()) {
      if (!tab.view) continue;
      const wc = tab.view.webContents; if (wc.isDestroyed()) continue;
      wc.send('jiv:gestures', gestureConfigFor(wc));
    }
  } catch { /* ignore */ }
  try { if (downloads && downloads.refreshGlobalLimit) downloads.refreshGlobalLimit(); } catch { /* ignore */ }
  broadcastShield();
}
/** v0.14: tell every open page (all frames) to re-read its Privacy Shield settings (cosmetic CSS updates live). */
let lastShieldKey = '';
function broadcastShield(force = false) {
  const b = bset(); const key = JSON.stringify([b.privacyShield, b.adblock]);
  if (!force && key === lastShieldKey) return;
  lastShieldKey = key;
  for (const tab of tabs.values()) {
    const wc = wcOf(tab); if (!wc) continue;
    try { for (const f of wc.mainFrame.framesInSubtree) { try { f.send('jiv:shield'); } catch { /* frame gone */ } } } catch { /* ignore */ }
  }
}
function bmChanged() { pushTabs(); send('bookmarks:changed', null); sendInternal('bookmarks', 'bookmarks:changed', null); }
function sendInternal(page, ch, payload) { for (const t of tabs.values()) { if (!t.view) continue; const wc = t.view.webContents; if (!wc.isDestroyed() && internal.pageOf(wc.getURL()) === page) wc.send('jiv:event', { ch, data: payload }); } }
function openInternal(name, hash = '') {
  if (!internal.PAGES.includes(name) || name === 'warning' || name === 'reader') return null;
  const url = `jiv://${name}/${hash || ''}`;
  for (const t of tabs.values()) if (t.view && internal.pageOf(t.view.webContents.getURL()) === name) { activate(t.id); if (hash) t.view.webContents.loadURL(url).catch(() => {}); return t; }
  const a = activeTab();
  if (a && (!a.view.webContents.getURL() || a.view.webContents.getURL() === 'about:blank')) { a.view.webContents.loadURL(url).catch(() => {}); return a; }
  return createTab(url, { afterId: activeTabId });
}
function argvUrls(argv) {
  const out = [];
  for (const a of argv.slice(1)) {
    if (/^--/.test(a)) continue;
    if (/^(https?|file):\/\//i.test(a)) out.push(a);
    else if (/\.(html?|pdf|svg|xml|txt|xhtml|webp|png|jpe?g|gif)$/i.test(a)) { try { if (fs.existsSync(a) && fs.statSync(a).isFile()) out.push(pathToFileURL(path.resolve(a)).href); } catch { /* ignore */ } }
  }
  return out.slice(0, 20);
}
function openIncognito(url) {
  if (INCOGNITO) return createTab(typeof url === 'string' ? url : 'about:blank');
  const args = app.isPackaged ? [] : [app.getAppPath()];
  args.push('--jiv-incognito');
  if (typeof url === 'string' && /^(https?|file):/i.test(url)) args.push(url);
  if (SMOKE) { global.__incognitoSpawn = args; return null; } // the smoke runner starts incognito as its own pass
  const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', env: { ...process.env, AIB_INCOGNITO: '1', AIB_TOR: '', AIB_TOR_SOCKS: '', AIB_TOR_CONTROL: '' } }); // an Incognito window opened from a Tor window is a normal Incognito window
  child.unref();
  return null;
}
/** Hand a page to Chrome/Edge – never from a Tor window (the other browser would not use Tor). */
function openExternalBrowser(url, o) {
  if (TOR) return Promise.resolve({ ok: false, error: 'Tor windows never hand pages to another browser – it would not use Tor.' });
  return openBrowser.openInChromeOrEdge(url, o);
}
/**
 * "New Tor window" (Ctrl+Alt+N): a separate Jiv process whose sessions all use Tor. Normal windows never use Tor.
 * Ports are chosen here (free localhost ports) and handed to the Tor process, which starts tor itself.
 */
let torChild = null;
async function openTor(url) {
  if (TOR) return tabInfo(createTab(typeof url === 'string' && url ? url : 'jiv://tor', { afterId: activeTabId }));
  if (torChild && torChild.exitCode === null && !torChild.killed) { send('notice', { level: 'info', text: 'A Tor window is already open. Open new tabs in it (Ctrl+T there).' }); return null; }
  const [socks, control] = await torMgrLib.freePorts(2);
  const args = app.isPackaged ? [] : [app.getAppPath()];
  args.push('--jiv-tor');
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) args.push(url);
  if (SMOKE) { global.__torSpawn = { args, socks, control }; return null; }
  const env = { ...process.env, AIB_TOR: '1', AIB_INCOGNITO: '', AIB_TOR_SOCKS: String(socks), AIB_TOR_CONTROL: String(control), TZ: 'UTC' };
  torChild = spawn(process.execPath, args, { detached: true, stdio: 'ignore', env });
  torChild.on('exit', () => { torChild = null; });
  torChild.unref();
  return null;
}
function offerTor(url) {
  send('notice', { level: 'info', text: `${netutil.hostOf(url)} is an onion site. It only opens in a Tor window – opening one now.` });
  openTor(url).catch((e) => send('notice', { level: 'warn', text: `Could not open a Tor window: ${e.message}` }));
}
// ---- inside the Tor process ----
let torMgr = null; let torLast = { state: 'stopped', progress: 0 };
function torStart() {
  if (!TOR || torMgr) return;
  const tor = torMgrLib.findTor({ resourcesPath: app.isPackaged ? process.resourcesPath : '', appPath: app.getAppPath() });
  const cfg = torLib.sanitizeTorSettings(store.getSettings().tor);
  torMgr = torMgrLib.createTorManager({
    tor, dataDir: path.join(app.getPath('userData'), 'tor-data'), socksPort: TOR_PORTS.socks, controlPort: TOR_PORTS.control, settings: cfg,
    onStatus: (st) => { torLast = st; send('tor:status', st); sendInternal('tor', 'tor:status', st); },
  });
  torMgr.start();
}
function torStatus() { return { ...(torMgr ? torMgr.status() : torLast), tor: TOR, firstRunSeen: torLib.sanitizeTorSettings(store.getSettings().tor).firstRunSeen }; }
function torHardenSession(ses) {
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(torLib.permissionAllowed(perm)));
  ses.setPermissionCheckHandler((_wc, perm) => torLib.permissionAllowed(perm));
  try { ses.setDevicePermissionHandler(() => false); } catch { /* older Electron */ }
  try { ses.setSpellCheckerEnabled(false); } catch { /* ignore */ }
}
function torHardenWc(wc) {
  try { wc.setWebRTCIPHandlingPolicy(torLib.WEBRTC_POLICY); } catch { /* ignore */ }
  // Report UTC to pages on every OS (TZ=UTC alone is not honoured by Chromium on Windows).
  try { if (!wc.debugger.isAttached()) wc.debugger.attach('1.3'); wc.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: 'UTC' }).catch(() => {}); } catch { /* DevTools open: TZ env still applies */ }
}
async function torNewIdentity() {
  if (!TOR || !torMgr) throw new Error('New identity works in a Tor window.');
  await torMgr.newIdentity();
  const ses = session.fromPartition(PARTITION);
  for (const id of [...tabs.keys()]) closeTab(id, { noRestore: true });
  if (data) data.closed = [];
  await Promise.all([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache(), ses.clearHostResolverCache()].map((p) => Promise.resolve(p).catch(() => {})));
  createTab('jiv://tor?newid=1');
  send('notice', { level: 'info', text: 'New identity: tabs closed, cookies and site data cleared, new Tor circuits for new connections.' });
  return { ok: true };
}
function torHandlers() {
  return {
    'tor:status': () => torStatus(),
    'tor:circuit': async () => (torMgr ? torMgr.circuit() : null),
    'tor:newIdentity': () => torNewIdentity(),
    'tor:log': () => (torMgr ? torMgr.log() : []),
    'tor:open': (url) => openTor(typeof url === 'string' ? url : (url && url.url) || null),
    'tor:config': () => ({ ...torLib.sanitizeTorSettings(store.getSettings().tor), modes: torLib.BRIDGE_MODES, tor: TOR, bundled: !!torMgrLib.findTor({ resourcesPath: app.isPackaged ? process.resourcesPath : '', appPath: app.getAppPath() }), version: torLib.TOR_VERSION }),
    'tor:setConfig': (p = {}) => {
      const s = store.getSettings(); const cur = torLib.sanitizeTorSettings(s.tor);
      const next = torLib.sanitizeTorSettings({ ...cur, ...(p.bridges !== undefined ? { bridges: p.bridges } : {}), ...(p.custom !== undefined ? { custom: p.custom } : {}), ...(p.firstRunSeen ? { firstRunSeen: true } : {}) });
      if (next.bridges === 'custom' && !next.custom.length) throw new Error('Paste at least one bridge line (from bridges.torproject.org or a friend).');
      s.tor = next; store.saveSettings(s); return { ...next, note: TOR && p.bridges !== undefined ? 'Bridge settings apply the next time you open a Tor window.' : '' };
    },
  };
}
async function openReader() {
  const t = activeTab(); if (!t) return { error: 'No tab' };
  const wc = t.view.webContents;
  if (!/^https?:|^file:/.test(wc.getURL())) return { error: 'Reader mode works on web pages.' };
  const r = await reader.extract(wc).catch((e) => ({ error: e.message }));
  if (r.error) { send('notice', { level: 'info', text: r.error }); return r; }
  await wc.loadURL(`jiv://reader/?id=${r.id}`).catch(() => {});
  return { ok: true, id: r.id };
}
const pageExport = require('./pageExport');
let pageCapture = null;
let pageCaptureId = 0;

async function captureForExport() {
  const wc = wcOf(activeTab()); // null while a tab sleeps (v0.14)
  const url = wc?.getURL();
  if (!url || !/^https?:\/\//i.test(url) || gacctLib.isNoActHost(url)) throw new Error('Open a regular web page to scan it.');
  const id = ++pageCaptureId;
  const title = (wc.getTitle() || 'Web page').slice(0, 250);
  const source = new URL(url);
  source.username = ''; source.password = ''; source.search = ''; source.hash = '';
  const data = await wc.executeJavaScriptInIsolatedWorld(1010, [{ code: '(' + pageExport.readPage.toString() + ')()' }]);
  if (wc.isDestroyed() || wc.getURL() !== url || id !== pageCaptureId) throw new Error('The page changed during the scan. Scan it again.');
  if (!data.blocks.length && !data.tables.length) throw new Error('No readable text or tables were found.');
  pageCapture = { ...data, title, url: source.href.slice(0, 2000), id };
  return { id, title, blocks: data.blocks.length, tables: data.tables.length, truncated: data.truncated };
}

async function exportPageCapture(page, format) {
  const name = { docx: 'Word', pdf: 'PDF', xlsx: 'Excel' }[format];
  if (!['docx', 'pdf', 'xlsx'].includes(format)) throw new Error('Choose Word, PDF or Excel.');
  const base = netutil.safeFileName(page.title.slice(0, 80)) || 'page';
  const result = await dialog.showSaveDialog(win, {
    defaultPath: path.join(bset().downloads.dir || app.getPath('downloads'), base + '.' + format),
    filters: [{ name, extensions: [format] }],
  });
  if (result.canceled || !result.filePath) return null;
  let bytes;
  if (format === 'pdf') {
    const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'jiv-page-'));
    let printer;
    try {
      const file = path.join(dir, 'page.html');
      await fs.promises.writeFile(file, pageExport.pdfHtml(page), 'utf8');
      printer = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false, nodeIntegration: false } });
      await printer.loadFile(file);
      bytes = await printer.webContents.printToPDF({ printBackground: true });
    } finally {
      if (printer && !printer.isDestroyed()) printer.destroy();
      await fs.promises.rm(dir, { recursive: true, force: true });
    }
  } else bytes = await pageExport.pageOffice(page, format);
  const target = result.filePath.toLowerCase().endsWith('.' + format) ? result.filePath : result.filePath + '.' + format;
  await fs.promises.writeFile(target, bytes, { flag: target === result.filePath ? 'w' : 'wx' });
  return path.basename(target);
}

async function savePage(kind = 'html') {
  const t = activeTab(); if (!t) return null;
  const wc = t.view.webContents;
  const base = netutil.safeFileName((wc.getTitle() || 'page').slice(0, 80)) || 'page';
  const dir = bset().downloads.dir || app.getPath('downloads');
  if (kind === 'pdf') {
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(dir, base + '.pdf'), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, await wc.printToPDF({ printBackground: true }));
    return r.filePath;
  }
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(dir, base + '.html'), filters: [{ name: 'Webpage, Complete', extensions: ['html', 'htm'] }, { name: 'Webpage, HTML only', extensions: ['html', 'htm'] }] });
  if (r.canceled || !r.filePath) return null;
  await wc.savePage(r.filePath, 'HTMLComplete');
  return r.filePath;
}
function permissionPrompt(wc, { origin, kind }) {
  const t = tabOfWc(wc);
  if (!t) return Promise.resolve('block');
  return new Promise((resolve) => {
    const id = 'perm' + (permSeq++);
    const timer = setTimeout(() => { pendingPerm.delete(id); resolve('dismiss'); send('infobar:close', { id }); }, SMOKE ? 15000 : 120000);
    pendingPerm.set(id, (a) => { clearTimeout(timer); resolve(a); });
    send('infobar', { tabId: t.id, kind: 'permission', id, origin, perm: kind });
    if (t.id !== activeTabId) activate(t.id);
  });
}

/** Jiv ITR: lazily built service; handlers go to the UI and to jiv://itr (internal.js allowlist excludes itr:fill there). */
let itrSvc = null;
function itrService() {
  if (!itrSvc) {
    const { net } = require('electron');
    itrSvc = createItr({
      store, bset, saveBset, activeTab, scan, fill,
      // GET only, fixed official URLs (updates.SOURCES), 20 s timeout, 3 MB cap, no retries.
      fetchText: async (url) => {
        const r = await net.fetch(url, { method: 'GET', signal: AbortSignal.timeout(20000), headers: { accept: 'text/html' } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const t = await r.text(); return t.slice(0, 3 * 1024 * 1024);
      },
      log: (m) => { if (SMOKE) try { console.log(m); } catch { /* ignore */ } },
    });
  }
  return itrSvc;
}
/**
 * Jiv Search (v0.10): web search + local extractive summary. No AI, no keys, not an AI channel (works in Normal mode).
 * Requests go through a separate in-memory session (no cookies from your browsing) with the browser's own user agent.
 * JIV_SEARCH_ENDPOINT (URL with %s) replaces every search source: for local fixtures / QA only.
 */
let jivSearchSvc = null;
function jivSearchService() {
  if (!jivSearchSvc) {
    const ses = session.fromPartition('jiv-search');
    try { ses.setUserAgent(session.fromPartition(PARTITION).getUserAgent()); } catch { /* keep default */ }
    jivSearchSvc = createJivSearchService({
      fetch: (url, init) => ses.fetch(url, init),
      getConfig: () => (store.getSettings().jivSearch || {}),
      getApiKey: (id) => { try { return store.getKey(`jivsearch:${id}`); } catch { return null; } },
      endpoint: process.env.JIV_SEARCH_ENDPOINT || '',
      engineUrl: (q) => searchLib.searchUrl(searchLib.engineById(bset().search), q),
    });
  }
  return jivSearchSvc;
}
function jivSearchHandlers() {
  if (TOR) { const off = () => { throw new Error('Jiv Search is off in Tor windows (it would read pages for you). Use the search engine in the address bar.'); }; return Object.fromEntries(['jivsearch:start', 'jivsearch:poll', 'jivsearch:cancel', 'jivsearch:open', 'jivsearch:config', 'jivsearch:setConfig', 'jivsearch:setKey', 'jivsearch:history', 'jivsearch:clearHistory', 'jivsearch:clearCache'].map((c) => [c, off])); }
  return createJivSearchHandlers({
    service: { start: (...a) => jivSearchService().start(...a), poll: (...a) => jivSearchService().poll(...a), cancel: (...a) => jivSearchService().cancel(...a), clearCache: () => jivSearchSvc && jivSearchSvc.clearCache() },
    store, bset, saveBset, incognito: INCOGNITO,
    openUrl: (url, { newTab, wc }) => {
      const t = (wc && tabOfWc(wc)) || activeTab();
      if (newTab || !t) return tabInfo(createTab(url, { afterId: t ? t.id : activeTabId, background: false }));
      t.view.webContents.loadURL(url).catch(() => {}); return tabInfo(t);
    },
  });
}
function itrHandlers() {
  const out = {};
  for (const ch of ['itr:status', 'itr:schema', 'itr:get', 'itr:save', 'itr:clear', 'itr:compute', 'itr:checkUpdates', 'itr:setAutoCheck', 'itr:fill']) out[ch] = (a) => itrService().handlers[ch](a);
  return out;
}

/** One handler map for the browser UI (ui-preload whitelist) and jiv:// pages (per-page allowlist in internal.js). */
function browserHandlers() {
  const b = () => bset();
  const ses = () => session.fromPartition(PARTITION);
  const H = {
    'control:status': () => controlBridge ? controlBridge.status() : { enabled: false, unavailable: true },
    'control:documents': () => controlBridge?.runLocal('jiv_documents_list'),
    'control:pickDocuments': () => controlBridge?.runLocal('jiv_documents_pick'),
    'control:clearDocuments': () => controlBridge?.runLocal('jiv_documents_clear'),
    'control:stop': () => controlBridge?.stop() || { enabled: false },
    'control:start': async (o = {}) => {
      if (!controlBridge || store.locked || aiMode.isAssisted() || !win?.isVisible()) throw new Error('External control requires an unlocked, visible normal browser window with built-in AI off.');
      const origins = parseOrigins(o.origins);
      const result = await dialog.showMessageBox(win, { type: 'warning', title: 'Enable JIV external control?', message: 'Authorize access for 30 minutes?',
        detail: 'A paired external client can open and read tabs at:\n' + origins.join('\n') + '\nVisible page content may be shared with that client. ' + (o.interactive === true ? 'Sharing an existing tab, filling fields, clicking, screenshots and selecting documents for a website require your local approval. A portal may upload documents immediately when selected. ' : 'Form actions, document sharing and screenshots are disabled. ') + 'Press Escape or Stop to revoke access.',
        buttons: ['Cancel', 'Enable'], defaultId: 0, cancelId: 0 });
      if (result.response !== 1) return { enabled: false, cancelled: true };
      return controlBridge.start({ origins: origins.join(' '), interactive: o.interactive === true });
    },
    'usage:status': () => INCOGNITO ? { rows: [], unavailable: true } : tokenUsage.status(),
    'browser:get': () => publicBset(),
    'browser:save': (p) => publicBset(saveBset(p)),
    'browser:info': () => ({ version: app.getVersion(), chrome: process.versions.chrome, electron: process.versions.electron, v8: process.versions.v8, node: process.versions.node, userAgent: ses().getUserAgent(), platform: process.platform, arch: process.arch, incognito: INCOGNITO, profileShared: !!store.profileShared, userData: app.getPath('userData'), downloadsDir: b().downloads.dir || app.getPath('downloads'), adblock: netPolicy.adblockInfo(), passwordsEncrypted: store.encryptionMode }),
    'browser:reset': () => { const s = store.getSettings(); delete s.browser; store.saveSettings(s); bsCache = null; applyLiveSettings(); pushTabs(); return publicBset(); },
    'theme:set': (t) => publicBset(saveBset({ theme: t })),
    'startup:useCurrent': () => { const pages = ordered().map((t) => (snapshotTab(t) || {}).url || '').filter((u) => /^https?:|^file:/.test(u)).slice(0, 20); return publicBset(saveBset({ startup: { mode: 'pages', pages } })); },
    // search engines
    'search:get': () => ({ ...searchLib.normalizeConfig(b().search), builtinIds: searchLib.BUILTIN.map((e) => e.id) }),
    'search:setDefault': (id) => { const c = searchLib.normalizeConfig(b().search); if (!c.engines.some((e) => e.id === id)) throw new Error('unknown engine'); saveBset({ search: { ...c, defaultId: id } }); return H['search:get'](); },
    'search:save': (e) => { const c = searchLib.normalizeConfig(b().search); const bi = e && c.engines.find((x) => x.builtin && x.id === e.id); if (bi) { bi.keyword = searchLib.cleanKeyword(e.keyword) || bi.keyword; saveBset({ search: c }); return H['search:get'](); } const clean = searchLib.sanitizeEngine(e); if (!clean) throw new Error('A search engine needs a name and a URL with %s in place of the query.'); const i = c.engines.findIndex((x) => x.id === clean.id); if (i >= 0) c.engines[i] = { ...c.engines[i], ...clean, builtin: c.engines[i].builtin }; else c.engines.push(clean); saveBset({ search: c }); return H['search:get'](); },
    'search:remove': (id) => { const c = searchLib.normalizeConfig(b().search); if (c.defaultId === id) throw new Error('Choose another default search engine first.'); c.engines = c.engines.filter((x) => x.id !== id); saveBset({ search: c }); return H['search:get'](); },
    'search:remoteSuggest': (on) => { const c = searchLib.normalizeConfig(b().search); saveBset({ search: { ...c, remoteSuggest: !!on } }); return H['search:get'](); },
    // bookmarks
    'bookmarks:op': (a) => { const op = String(a && a.op); const r = data.bookmarkOp(op, a || {}); if (!['tree', 'list', 'folders', 'find', 'exportHtml'].includes(op)) bmChanged(); return r; },
    'bookmarks:tree': () => data.bookmarkOp('tree'),
    'bookmarks:toggle': ({ url, title } = {}) => { const r = data.bookmarkOp('toggle', { url, title }); bmChanged(); return r; },
    'bookmarks:export': async () => { const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), 'bookmarks.html'), filters: [{ name: 'HTML', extensions: ['html'] }] }); if (r.canceled || !r.filePath) return null; fs.writeFileSync(r.filePath, data.bookmarkOp('exportHtml')); return r.filePath; },
    'bookmarks:import': async () => { const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Bookmarks HTML', extensions: ['html', 'htm'] }] }); if (r.canceled || !r.filePaths[0]) return null; const res = data.bookmarkOp('importHtml', { html: fs.readFileSync(r.filePaths[0], 'utf8').slice(0, 20e6), title: 'Imported' }); bmChanged(); return res; },
    // history
    'history:search': (o = {}) => data.searchHistory(String(o.q || ''), { limit: Math.min(500, Number(o.limit) || 150), before: Number(o.before) || Infinity }),
    'history:delete': (ids) => { const n = data.deleteVisits(ids); return n; },
    'history:deleteUrl': (url) => data.deleteUrl(String(url)),
    'history:clear': () => data.clearHistory(0),
    'history:closed': () => data.closed.slice().reverse().map((c, i) => ({ index: data.closed.length - 1 - i, title: c.title, url: c.url, closedAt: c.closedAt })),
    // downloads
    'downloads:list': () => downloads.list(),
    'downloads:pause': (id) => downloads.pause(id), 'downloads:resume': (id) => downloads.resume(id), 'downloads:cancel': (id) => downloads.cancel(id),
    'downloads:keep': (id) => downloads.keep(id), 'downloads:discard': (id) => downloads.discard(id),
    'downloads:open': (id) => downloads.open(id), 'downloads:show': (id) => downloads.show(id),
    'downloads:remove': (id) => downloads.remove(id), 'downloads:clear': () => downloads.clear(),
    'downloads:pauseAll': () => downloads.pauseAll(), 'downloads:resumeAll': () => downloads.resumeAll(),
    'downloads:copyLink': (id) => downloads.copyLink(id),
    'downloads:addBatch': (pattern, ctx) => {
      if (!ctx || ctx.page !== 'downloads') throw new Error('Open Downloads to start a batch.');
      if (TOR) throw new Error('Batch downloads are disabled in Tor windows.');
      return downloads.addBatch(pattern, ctx.wc);
    },
    'downloads:checksum': ({ id, expected } = {}, ctx) => {
      if (!ctx || ctx.page !== 'downloads') throw new Error('Open Downloads to verify a file.');
      return downloads.checksum(id, expected);
    },
    'downloads:retry': (id) => { const t = activeTab(); return downloads.retry(id, t && t.view.webContents); },
    'downloads:pickDir': async () => { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] }); if (r.canceled || !r.filePaths[0]) return null; saveBset({ downloads: { ...b().downloads, dir: r.filePaths[0] } }); return r.filePaths[0]; },
    'downloads:powerStatus': () => (downloadPower ? downloadPower.status() : null),
    'downloads:trayExplain': async () => {
      if (SMOKE) return true;
      await dialog.showMessageBox(win, { type: 'info', buttons: ['OK'], title: 'Keep downloading after closing', message: 'Closing the window will hide Jiv in the notification area so downloads can finish.', detail: 'Use Quit in the tray icon menu, or ⋮ → Exit, to leave fully. Jiv does not start with Windows. Downloads still stop if the PC sleeps, hibernates, or shuts down.' });
      return true;
    },
    'downloads:parallelRestartHint': async () => {
      if (SMOKE) return { needsRestart: true };
      const plan = global.__jivChromiumFeatures || {};
      const r = await dialog.showMessageBox(win, {
        type: 'info', buttons: ['Later', 'Restart now'], defaultId: 1, cancelId: 0,
        title: 'Restart to apply parallel downloads',
        message: 'Parallel downloads use Chromium’s built-in ParallelDownloading feature.',
        detail: 'It only speeds up downloads when the server supports HTTP Range requests (many CDNs do; some sites, DRM streams and tiny files do not). This is not a separate downloader and does not bypass server connection limits. Restart Jiv Browser for the change to take effect.\n\nSources: Chromium download_features.cc / parallel_download_utils.cc (Chrome 156).',
      });
      if (r.response === 1) { isQuiting = true; app.relaunch(); app.exit(0); }
      return { needsRestart: true, activeThisSession: !!(plan.parallelApplied) };
    },
    'downloads:parallelStatus': () => {
      const d = b().downloads || {};
      return { ...chromiumFeatures.parallelStatus({ setting: !!d.parallelAccelerated, connections: d.parallelConnections, plan: global.__jivChromiumFeatures || null }), feature: chromiumFeatures.PARALLEL_FEATURE, sources: chromiumFeatures.PARALLEL_SOURCES };
    },
    // passwords (UI + settings page; never the agent)
    'passwords:list': () => ({ items: data.listPasswords(), never: data.neverSaveList(), incognito: INCOGNITO }),
    'passwords:delete': (id) => { data.deletePassword(String(id)); return true; },
    'passwords:reveal': (id, meta) => { if (!meta || meta.page !== 'settings') throw new Error('Passwords can only be shown on the Passwords settings page.'); return data.revealPassword(String(id)); },
    'passwords:removeNever': (o) => { data.removeNeverSave(String(o)); return true; },
    'passwords:respond': (o) => passwords.respond(o || {}),
    // password import (CSV from Chrome / Edge / Firefox): the file is chosen in a system dialog (never a path from a page);
    // only masked reviews come back, plaintext stays in the main process
    'pwimport:pick': async () => {
      if (INCOGNITO) throw new Error('Passwords cannot be imported in an incognito window.');
      let file = SMOKE && process.env.AIB_SMOKE_PWCSV ? process.env.AIB_SMOKE_PWCSV : null;
      if (!file) { const r = await dialog.showOpenDialog(win, { title: 'Import passwords', properties: ['openFile'], filters: [{ name: 'Password export (CSV)', extensions: ['csv'] }] }); if (r.canceled || !r.filePaths[0]) return null; file = r.filePaths[0]; }
      return pwImport.load(file);
    },
    'pwimport:commit': (o = {}) => pwImport.commit({ id: o.id, choices: o.choices && typeof o.choices === 'object' ? o.choices : {}, conflictDefault: o.conflictDefault === 'replace' ? 'replace' : 'keep' }),
    'pwimport:cancel': (o = {}) => pwImport.cancel(o),
    'pwimport:deleteFile': (o = {}) => pwImport.deleteFile(o),
    // Google account (Sign in with Google): cookie presence only, never values
    'google:status': () => google.status(),
    'google:signin': () => google.openSignIn(),
    'google:retry': () => google.retry(),
    'google:signout': () => google.signOut(),
    'google:checks': () => google.checks(policy),
    // site settings
    'sites:list': () => ({ ...data.listSites(), defaults: b().permDefaults }),
    'sites:set': ({ origin, perm, value } = {}) => { data.setPerm(String(origin), String(perm), value); return true; },
    'sites:reset': (origin) => { data.resetSite(String(origin)); return true; },
    'sites:clear': () => { data.clearSites(); return true; },
    // clear browsing data
    'clear:run': async (o = {}) => {
      const RANGES = { hour: 3600e3, day: 86400e3, week: 7 * 86400e3, month: 28 * 86400e3 };
      const since = RANGES[o.range] ? Date.now() - RANGES[o.range] : 0;
      const done = [];
      if (o.history) { data.clearHistory(since); done.push('history'); }
      if (o.downloads) { data.clearDownloads(since); done.push('downloads'); }
      if (o.cookies) { await ses().clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'websql', 'filesystem', 'shadercache'] }); done.push('cookies and site data'); }
      if (o.cache) { await ses().clearCache(); done.push('cached images and files'); }
      if (o.passwords) { data.clearPasswords(); done.push('passwords'); }
      if (o.sites) { data.clearSites(); done.push('site settings'); }
      if (o.closed) { data.closed.length = 0; }
      return { done, since, note: since && (o.cookies || o.cache) ? 'Cookies and cache are cleared for all time (Electron has no per-time-range clearing for them).' : '' };
    },
    // import from other browsers
    'importer:detect': () => browserImport.detect(),
    'importer:run': async (o = {}) => { const r = await browserImport.importInto(data, String(o.source || ''), { bookmarks: o.bookmarks !== false, history: o.history !== false }); bmChanged(); return r; },
    // extensions (off by default; unpacked folders only)
    'extensions:list': () => ({ enabled: b().extensions.enabled, paths: b().extensions.paths, loaded: extList(), incognito: INCOGNITO }),
    'extensions:add': async () => {
      if (INCOGNITO) throw new Error('Extensions can be managed in a normal window.');
      const r = await dialog.showOpenDialog(win, { title: 'Load unpacked extension (folder with manifest.json)', properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      const dir = r.filePaths[0];
      if (!fs.existsSync(path.join(dir, 'manifest.json'))) throw new Error('That folder has no manifest.json.');
      const paths = [...new Set([...b().extensions.paths, dir])];
      saveBset({ extensions: { ...b().extensions, paths } });
      if (b().extensions.enabled) await loadExtensions();
      return H['extensions:list']();
    },
    'extensions:remove': async (p) => { const ext = extList().find((e) => e.path === p); if (ext) { try { extApi().removeExtension(ext.id); } catch { /* ignore */ } } saveBset({ extensions: { ...b().extensions, paths: b().extensions.paths.filter((x) => x !== p) } }); return H['extensions:list'](); },
    'extensions:setEnabled': async (on) => { saveBset({ extensions: { ...b().extensions, enabled: !!on } }); if (on) await loadExtensions(); else for (const e of extList()) { try { extApi().removeExtension(e.id); } catch { /* ignore */ } } return H['extensions:list'](); },
    // ad & tracker blocker
    'adblock:info': () => ({ enabled: b().adblock, ...netPolicy.adblockInfo(), stats: wcOf(activeTab()) ? policy.stats(wcOf(activeTab()).id) : { ads: 0, cookies: 0 } }),
    'adblock:set': (on) => { saveBset({ adblock: !!on }); if (on) netPolicy.loadEngine(); return H['adblock:info'](); },
    // v0.14 Privacy Shield (Settings → Privacy Shield and the omnibox shield button)
    'shield:info': () => shield.info({ wc: wcOf(activeTab()) }),
    'shield:set': (patch) => {
      const p = patch && typeof patch === 'object' ? patch : {};
      const next = { privacyShield: p };
      if ('level' in p && shieldLib.LEVELS.includes(p.level)) next.adblock = p.level !== 'off'; // the old ad-block switch follows the level
      saveBset(next);
      return shield.info({ wc: wcOf(activeTab()) });
    },
    'shield:updateLists': async () => { await shield.updateLists({ manual: true }); return shield.info({ wc: wcOf(activeTab()) }); },
    'shield:resetLists': () => { shield.resetLists(); return shield.info({ wc: wcOf(activeTab()) }); },
    'shield:siteAdd': (site) => shield.setSite(site, false),
    'shield:siteRemove': (site) => shield.setSite(site, true),
    'shield:siteClear': () => shield.clearSites(),
    'shield:siteToggle': () => {
      const wc = wcOf(activeTab()); const url = wc ? wc.getURL() : '';
      const st = shield.siteState(url); if (!st.origin) throw new Error('Privacy Shield works on web pages only.');
      const r = shield.setSite(st.origin, !st.on); if (wc) wc.reload(); pushTabs(); return r;
    },
    // v0.14 sleeping tabs
    'sleep:status': () => (sleeper ? sleeper.status() : { config: sleepingLib.normalize(b().sleepingTabs), sleeping: 0, total: tabs.size }),
    'sleep:wakeAll': () => { let n = 0; for (const t of ordered()) if (!t.view && sleeper && sleeper.wake(t)) n++; layout(); return { woke: n }; },
    // default browser (Windows: the user confirms it in Windows Settings)
    'default:status': () => ({ isDefault: SMOKE ? false : app.isDefaultProtocolClient('https'), platform: process.platform }),
    'default:set': () => {
      if (SMOKE) return { ok: false, note: 'not changed in tests' };
      app.setAsDefaultProtocolClient('http'); app.setAsDefaultProtocolClient('https');
      if (process.platform === 'win32') shell.openExternal('ms-settings:defaultapps');
      return { ok: true, note: process.platform === 'win32' ? 'Windows Settings opened: pick Jiv Browser as your web browser there (Windows requires you to confirm it).' : 'Registered.' };
    },
    // incognito: share the Jiv profile with this window (off by default)
    'incognito:shareProfile': (on) => { if (!INCOGNITO) return false; store.profileShared = !!on; return store.profileShared; },
    // internal pages
    'tabs:open': (o = {}) => { const u = String(o.url || ''); if (internal.isJiv(u) && !internal.pageOf(u)) throw new Error('bad url'); if (!/^(https?|file|jiv):/i.test(u)) throw new Error('bad url'); return tabInfo(createTab(u, { afterId: activeTabId, background: !!o.background })).id; },
    'jiv:openAiSettings': () => { send('menu:route', { route: 'settings' }); win.webContents.focus(); return true; },
    'warning:proceed': ({ type, url, always } = {}, meta) => {
      const u = String(url || ''); if (!/^https?:/.test(u)) throw new Error('bad url');
      const host = netutil.hostOf(u);
      if (type === 'danger') sbAllowed.add(host);
      else if (type === 'https') { policy.allowHttpOnce(host); if (always && !INCOGNITO) data.allowHttp(host); }
      if (meta && meta.wc) meta.wc.loadURL(u).catch(() => {});
      return true;
    },
    'warning:back': (_a, meta) => { const wc = meta && meta.wc; if (!wc) return false; if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); else wc.loadURL('about:blank').catch(() => {}); return true; },
    'reader:get': (o = {}) => reader.get(o.id),
  };
  return H;
}
function extApi() { const s = session.fromPartition(PARTITION); return s.extensions || s; }
function extList() { try { return extApi().getAllExtensions().map((e) => ({ id: e.id, name: e.name, version: e.version, path: e.path })); } catch { return []; } }
async function loadExtensions() {
  if (INCOGNITO || !bset().extensions.enabled) return [];
  const have = new Set(extList().map((e) => e.path)); const out = [];
  for (const p of bset().extensions.paths) {
    if (have.has(p)) continue;
    try { const e = await extApi().loadExtension(p, { allowFileAccess: false }); out.push(e.name); } catch (e) { send('notice', { level: 'warn', text: `Extension at ${p} did not load: ${e.message}` }); }
  }
  return out;
}

/** Actions behind the native menus and keyboard shortcuts. */
function focusUi() { try { if (win && !win.isDestroyed() && !win.webContents.isFocused()) win.webContents.focus(); } catch { /* ignore */ } }
function makeActions() {
  const wcA = () => { const t = activeTab(); return t && t.view.webContents; };
  const go = (fn) => () => { const wc = wcA(); if (wc) fn(wc); };
  const step = (d) => { const all = ordered().filter((t) => { const g = t.groupId && groups.get(t.groupId); return !(g && g.collapsed) || t.id === activeTabId; }); if (!all.length) return; const i = all.findIndex((t) => t.id === activeTabId); activate(all[(i + d + all.length) % all.length].id); };
  const X = {
    newTab: () => { createTab('about:blank'); focusUi(); send('omnibox:focus', {}); },
    toggleDock: () => { if (!TOR) send('dock:toggle', { from: 'shortcut' }); },
    newWindow: () => X.newTab(),
    newIncognito: (url) => openIncognito(typeof url === 'string' ? url : null),
    newTor: (url) => { openTor(typeof url === 'string' ? url : null).catch((e) => send('notice', { level: 'warn', text: `Could not open a Tor window: ${e.message}` })); },
    torNewIdentity: () => { torNewIdentity().catch((e) => send('notice', { level: 'warn', text: e.message })); },
    reopenClosed: (i) => reopenClosed(typeof i === 'number' ? i : undefined),
    closeTab: () => { if (activeTabId) closeTab(activeTabId); },
    closeWindow: () => win.close(),
    openFile: async () => { const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Web pages and PDF', extensions: ['html', 'htm', 'pdf', 'svg', 'txt', 'xml', 'png', 'jpg', 'jpeg', 'gif', 'webp'] }] }); if (!r.canceled && r.filePaths[0]) createTab(pathToFileURL(r.filePaths[0]).href); },
    savePage: () => savePage('html').catch((e) => send('notice', { level: 'warn', text: e.message })),
    savePdf: () => savePage('pdf').catch((e) => send('notice', { level: 'warn', text: e.message })),
    print: go((wc) => wc.print({ printBackground: true }, (ok, why) => { if (!ok && why && why !== 'cancelled') send('notice', { level: 'warn', text: `Print failed: ${why}` }); })),
    find: () => send('find:open', {}), findNext: () => (findState.text ? startFind({ text: findState.text, findNext: true, forward: true }) : send('find:open', {})), findPrev: () => (findState.text ? startFind({ text: findState.text, findNext: true, forward: false }) : send('find:open', {})),
    reload: go((wc) => wc.reload()), hardReload: go((wc) => wc.reloadIgnoringCache()), stop: go((wc) => wc.stop()),
    zoomIn: () => zoom(1), zoomOut: () => zoom(-1), zoomReset: () => zoom(0),
    fullscreen: () => { win.setFullScreen(!win.isFullScreen()); },
    toggleBookmarksBar: () => saveBset({ showBookmarksBar: !bset().showBookmarksBar }),
    reader: () => openReader(),
    viewSource: () => { const wc = wcA(); if (wc && /^(https?|file):/.test(wc.getURL())) createTab('view-source:' + wc.getURL(), { afterId: activeTabId }); },
    devtools: go((wc) => { if (wc.isDevToolsOpened()) wc.closeDevTools(); else wc.openDevTools({ mode: 'detach' }); }),
    back: go((wc) => { if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); }),
    forward: go((wc) => { if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); }),
    home: () => { const u = bset().homeUrl; const t = activeTab() || createTab(); t.view.webContents.loadURL(u ? normalizeUrl(u) : 'about:blank').catch(() => {}); },
    // DOM focus inside the UI is not keyboard focus: the window's own webContents must be focused natively first,
    // otherwise Ctrl+L highlights the address bar while keys keep going to the focused page view.
    focusOmnibox: () => { focusUi(); send('omnibox:focus', {}); }, focusSearch: () => { focusUi(); send('omnibox:focus', { search: true }); },
    nextTab: () => step(1), prevTab: () => step(-1),
    selectTab: (n) => { const t = ordered()[n]; if (t) activate(t.id); }, lastTab: () => { const all = ordered(); if (all.length) activate(all[all.length - 1].id); },
    tabSearch: () => send('tabsearch:open', {}),
    bookmarkPage: () => send('bookmark:star', {}),
    bookmarkAll: () => { const f = data.bookmarkOp('addFolder', { parentId: 'other', title: `Tabs ${new Date().toLocaleDateString()}` }); for (const t of ordered()) { const sn = snapshotTab(t); const u = sn ? sn.url : ''; if (/^https?:|^file:/.test(u)) data.bookmarkOp('add', { parentId: f.id, title: sn.title, url: u }); } bmChanged(); send('notice', { level: 'info', text: `Bookmarked all tabs in "${f.title}" (Other bookmarks).` }); },
    openPage: (name, hash) => openInternal(name, hash),
    signInGoogle: () => { if (google) google.openSignIn(); },
    editRole: (role) => { const wc = wcA(); if (wc && ['cut', 'copy', 'paste'].includes(role) && typeof wc[role] === 'function') wc[role](); },
    about: () => send('menu:about'),
    jiv: (route, arg) => { send('menu:route', { route, arg }); win.webContents.focus(); },
    quit: () => app.quit(),
    copyLink: go((wc) => clipboard.writeText(wc.getURL())),
    openTab: (u, o = {}) => createTab(u, { background: !!o.background, afterId: activeTabId, openerId: activeTabId, groupId: activeTab() && activeTab().groupId }),
    searchNewTab: (q) => createTab(searchLib.searchUrl(searchLib.engineById(bset().search), q), { afterId: activeTabId, openerId: activeTabId }),
    // tab context menu
    newTabRight: (id) => createTab('about:blank', { afterId: id, groupId: tabs.get(id) && tabs.get(id).groupId }),
    newGroup: (id) => { newGroupFor([id]); send('group:rename', { id: [...groups.keys()].pop() }); },
    ungroup: (id) => { const t = tabs.get(id); if (t) { t.groupId = null; enforceOrder(); pushTabs(); } },
    addToGroup: (id, gid) => { const t = tabs.get(id); if (t && groups.has(gid)) { t.pinned = false; t.groupId = gid; enforceOrder(); pushTabs(); } },
    reloadTab: (id) => { const t = tabs.get(id); if (!t) return; if (!t.view && sleeper) sleeper.wake(t); if (t.view) t.view.webContents.reload(); },
    duplicate: (id) => { const t = tabs.get(id); if (!t) return; const s = snapshotTab(t); createTab(null, { restore: s, afterId: id, groupId: t.groupId }); },
    pin: (id, v) => { const t = tabs.get(id); if (t) { t.pinned = !!v; if (v) t.groupId = null; enforceOrder(); pushTabs(); } },
    sleepTab: (id) => { const t = tabs.get(id); if (t && sleeper && t.id !== activeTabId) sleeper.sleep(t).then((ok) => { if (!ok) send('notice', { level: 'info', text: 'This tab can’t sleep right now (it is playing media, has unsaved input, is loading, or is protected).' }); }).catch(() => {}); },
    neverSleep: (id, v) => { const t = tabs.get(id); if (t) { t.neverSleep = !!v; pushTabs(); } },
    mute: (id, v) => { const t = tabs.get(id); if (!t) return; if (t.view) t.view.webContents.setAudioMuted(!!v); else if (t.sleepSnap) t.sleepSnap.muted = !!v; pushTabs(); },
    closeTabId: (id) => closeTab(id),
    closeOthers: (id) => { for (const t of ordered()) if (t.id !== id && !t.pinned) closeTab(t.id); activate(id); },
    closeRight: (id) => { const all = ordered(); const i = all.findIndex((t) => t.id === id); for (const t of all.slice(i + 1)) closeTab(t.id); },
    renameGroup: (gid) => send('group:rename', { id: gid }),
    groupUpdate: (gid, p) => groupUpdate(gid, p),
    newTabInGroup: (gid) => { const last = ordered().filter((t) => t.groupId === gid).pop(); createTab('about:blank', { afterId: last && last.id, groupId: gid }); },
    ungroupAll: (gid) => { for (const t of tabs.values()) if (t.groupId === gid) t.groupId = null; groups.delete(gid); pushTabs(); },
    closeGroup: (gid) => { for (const t of ordered()) if (t.groupId === gid) closeTab(t.id); },
  };
  return X;
}

let appMenuRun = null; // click handlers of the ⋮ popover currently shown (ids only cross the IPC boundary)
function popupAction(a) {
  if (a.type === 'close') { popup.hide(true); return; }
  if (a.kind === 'appmenu') {
    if (a.type !== 'pick') return;
    const run = appMenuRun; popup.hide(true); appMenuRun = null;
    if (run) setImmediate(() => { try { run(String(a.id)); } catch (e) { send('notice', { level: 'warn', text: e.message }); } });
    return;
  }
  if (a.kind === 'downloads') {
    if (a.type === 'openPage') { popup.hide(true); openInternal('downloads'); return; }
    const fn = { pause: 'pause', resume: 'resume', cancel: 'cancel', keep: 'keep', discard: 'discard', open: 'open', show: 'show' }[a.type];
    if (fn) downloads[fn](String(a.id));
    if (a.type === 'retry') { const t = activeTab(); downloads.retry(String(a.id), t && t.view.webContents); }
    popup.update({ items: downloads.list() });
    return;
  }
  if (a.kind === 'tabsearch') {
    popup.hide(true);
    if (a.type === 'activate' && tabs.has(a.id)) activate(a.id);
    if (a.type === 'reopen') reopenClosed(Number(a.index));
    return;
  }
  if (a.kind === 'bookmark') {
    popup.hide(true);
    try {
      if (a.type === 'bmSave') { data.bookmarkOp('update', { id: a.id, title: a.title }); if (a.folderId) data.bookmarkOp('move', { id: a.id, parentId: a.folderId }); }
      if (a.type === 'bmRemove') data.bookmarkOp('remove', { id: a.id });
    } catch (e) { send('notice', { level: 'warn', text: e.message }); }
    bmChanged();
    return;
  }
  send('popup:action', a); // omnibox suggestions are handled by the UI
}

async function omniboxSuggest(text) {
  const q = String(text || '').trim(); if (!q) return { items: [] };
  const cfg = searchLib.normalizeConfig(bset().search); const eng = searchLib.engineById(cfg);
  const r = searchLib.resolveInput(q, cfg, { httpsFirst: bset().httpsFirst });
  const first = r.kind === 'search' ? { type: 'search', text: r.query, url: r.url, engine: searchLib.engineById(cfg, r.engine).name } : { type: 'url', title: q, url: r.url };
  const local = searchLib.suggest(q, { history: data.historyAggregate(), bookmarks: data.bookmarkOp('list'), max: 6 });
  let remote = [];
  if (cfg.remoteSuggest && eng.suggest && r.kind === 'search' && !SMOKE) {
    try {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 1500);
      const res = await session.fromPartition(PARTITION).fetch(eng.suggest.replace(/%s/g, encodeURIComponent(q)), { signal: ctl.signal, credentials: 'omit' });
      clearTimeout(tm);
      remote = searchLib.parseRemoteSuggestions(await res.text()).filter((s) => s.toLowerCase() !== q.toLowerCase()).slice(0, 4).map((s) => ({ type: 'remote', text: s, url: searchLib.searchUrl(eng, s), engine: eng.name }));
    } catch { remote = []; }
  }
  // v0.10 Jiv Search row (no AI): first when the text starts with "?" or Jiv Search is the default, else second
  const route = jivSearchLib.routeQuery(q, { defaultJiv: cfg.jivDefault, force: true, keyword: r.kind === 'search' && r.query !== q });
  let head = [first];
  if (route.jiv && !TOR) {
    const jiv = { type: 'jiv', text: route.query, url: jivSearchLib.jivUrl(route.query), engine: 'Jiv Search – summary of the top results' };
    const explicit = /^\?/.test(q) || cfg.jivDefault;
    if (/^\?/.test(q)) head = [jiv]; else head = explicit ? [jiv, first] : [first, jiv];
  }
  return { items: [...head, ...local.filter((x) => !head.some((h) => h.url === x.url)), ...remote].slice(0, 10), engine: eng.name };
}

// v0.7.3 AI backup list: every AI call goes through the failover router; it picks the next AI when one hits its limit.
let aiRouter = null;
function router() {
  if (!aiRouter) {
    aiRouter = createFailover({
      getSettings: () => store.getSettings(), saveSettings: (s) => store.saveSettings(s), getKey: (id) => store.getKey(id), presets: providers.PRESETS,
      isLocal: (p) => providers.isLocalProvider(p), chatImpl: (p, key, msgs, opts) => { aiMode.assert('AI request'); if (opts && opts.signal && opts.signal.aborted) throw Object.assign(new aiModeLib.AiModeOffError('AI request'), { name: 'AbortError', aborted: true }); return providers.chat(p, key, msgs, smokeFetch(opts)); },
      loadState: () => store.readJson('ai-cooldowns.json', {}), saveState: (st) => store.writeJson('ai-cooldowns.json', st),
      onActivity: (tasks) => { send('ai:activity', tasks); trading?.aiActivity?.(tasks); },
      onSwitch: (n) => { send('ai:switched', n); if (trading && trading.aiSwitched) trading.aiSwitched(n); },
    });
  }
  return aiRouter;
}
/** smoke run only: a scripted fake HTTP layer for the AI backup-list screenshots (never set in a real app) */
function smokeFetch(opts) { return SMOKE && global.__aiFetchFake ? { ...(opts || {}), fetch: global.__aiFetchFake } : opts; }
if (SMOKE) global.__aibSmokeAi = { chat: (...a) => aiChat(...a), router: () => router() };
/** Same signature as providers.chat (the key argument is ignored: each AI gets only its own key). */
function aiChat(prov, _key, messages, opts) { return aiMode.run('AI request', (signal) => router().chat(prov, messages, { feature: 'browser', ...(opts || {}), signal }), opts && opts.signal); }
const aiProviders = Object.freeze({ ...providers, chat: aiChat, current: () => router().current('browser'), backupStatus: () => router().status() });
/** Jiv Trade AI: same keys and failover, but its own default AI / model / Free-first order (Settings → AI → "AI for each feature"). */
const tradeProviders = Object.freeze({ ...providers, chat: (prov, key, messages, opts) => aiChat(prov, key, messages, { ...(opts || {}), feature: 'trade' }), current: () => router().current('trade'), backupStatus: () => router().status() });
/** A brand-new key has no model yet: list the provider's models once and take a sensible one (free-only for a key labelled Free on OpenRouter). */
async function ensureModel(p) {
  if (p.model || p.type === 'azure' || p.type === 'mock') return p;
  const list = await providers.listModels(p, store.getKey(p.id), smokeFetch({}).fetch);
  const model = aiKeysLib.pickDefaultModel(p.presetId, list, { freeOnly: aiKeysLib.tierOf(p, providers.PRESETS, providers.isLocalProvider) === 'free' });
  if (!model) throw new Error('This provider returned no models. Check the key, then press Test again.');
  const s = store.getSettings(); const i = s.providers.findIndex((x) => x.id === p.id); if (i >= 0) { s.providers[i].model = model; store.saveSettings(s); }
  return { ...p, model };
}
/** Direct test of ONE AI (no failover). A pass clears its cooldown / "Key problem" mark; a failure records it. */
async function testProvider(p) {
  const t0 = Date.now();
  try {
    p = await ensureModel(p);
    const r = await providers.chat(p, store.getKey(p.id), [{ role: 'user', content: 'Reply with the single word: OK' }], smokeFetch({ maxTokens: 256, timeoutMs: 60000, usageFeature: 'provider-test' }));
    const reply = String(r.text || '').trim();
    if (!reply) throw new Error('The model returned no text. Try a different chat model.');
    router().markOk(p.id);
    return { ok: true, ms: Date.now() - t0, reply: reply.slice(0, 100), message: `Connected ✓ ${p.name}${p.model ? ' (' + p.model + ')' : ''} answered in ${((Date.now() - t0) / 1000).toFixed(1)} s.` };
  } catch (e) { router().markFailure(p, e); return { ok: false, message: aiConnect.explainError(e, p) }; }
}
function activeProvider(feature) {
  if (!store) return null;
  return router().current(feature || 'browser');
}

// ---------------- agent operations ----------------
function assertPageAi(t, what) {
  aiMode.assert(what);
  if (t && challenges.paused(t.id)) throw Object.assign(new Error('This page is showing a human-verification check. Complete it yourself; Jiv will not read or act on this tab until it is gone.'), { code: 'CHALLENGE_PAUSE' });
}
async function scan() {
  const t = activeTab(); if (!t) throw new Error('No tab');
  assertPageAi(t, 'page reading');
  if (internal.isJiv(t.view.webContents.getURL())) throw new Error('This is a Jiv Browser page (settings, history, …). The Jiv Agent does not read or act on browser pages.');
  if (gacctLib.isNoActHost(t.view.webContents.getURL())) throw new Error('This is Google\'s sign-in page. The Jiv Agent never reads or acts on it; sign in yourself.');
  const page = await bridge.extractPage(t.view.webContents);
  const portalDate = widgets.portalDateFormat(page.url);
  if (portalDate) page.fields = page.fields.map((f) => ({ ...f, portalDate }));
  page.domain = safety.domainVerdict(page.url, kb.data);
  page.guide = kb.guessGuide({ url: page.url, title: page.title, text: page.headings });
  page.buttons = page.buttons.map((b) => ({ ...b, cls: safety.classifyButton(b) }));
  page.fields = page.fields.map((f) => ({ ...f, blocked: safety.fieldBlockedReason(f) || undefined }));
  lastPage = page;
  if (usca.isDs160(page.url)) onDs160Load(t.id, t.view.webContents, { explicit: true }).catch(() => {}); // user-started: remember the App ID
  return page;
}

async function plan({ instruction, mode } = {}) {
  assertPageAi(activeTab(), 'form planning');
  const page = lastPage || await scan();
  const prov = mode === 'quick' ? null : activeProvider();
  const s = store.getSettings();
  const res = await agent.planFill({
    fields: page.fields, page, profile: store.getProfile(), kb, provider: prov, apiKey: null, chatImpl: aiChat,
    shareValues: prov ? (providers.isLocalProvider(prov) || s.shareProfileWithCloud) : false, userInstruction: instruction,
  });
  if (page.domain.level === 'danger' || page.domain.level === 'warn') res.warnings.unshift(page.domain.message);
  const fieldsById = new Map(page.fields.map((f) => [f.fid, f]));
  // Built-in DS-160 field map (official CEAC field ids): applied before saved templates.
  if (usca.isDs160(page.url)) {
    let pr = {}; try { pr = store.getProfile(); } catch { pr = {}; }
    const hits = usca.builtinPlan(page, pr).filter((h) => { const f = fieldsById.get(h.fid); return f && !f.blocked && !f.value; });
    for (const h of hits) { const i = res.plan.findIndex((x) => x.fid === h.fid); const item = { ...h, label: fieldsById.get(h.fid).label }; if (i >= 0) res.plan[i] = item; else res.plan.push(item); }
    if (hits.length) res.notes = `${res.notes ? res.notes + ' ' : ''}DS-160 field map used for ${hits.length} field(s). Remember: press Save often (about 20 min timeout) and keep your Application ID. Jiv never clicks Sign and Submit.`;
    const v = safety.validatePlan(res.plan, page.fields); res.plan = v.ok; res.rejected = [...(res.rejected || []), ...v.rejected];
  }
  // Saved per-portal template: mappings the user already reviewed on this page win over fresh guesses.
  if (s.useTemplates !== false) {
    const profile = store.getProfile();
    const hits = templates.lookup(store.getTemplates(), page.url, page.fields);
    let used = 0;
    for (const h of hits) {
      const f = fieldsById.get(h.fid);
      if (!f || f.blocked || f.value || profile[h.key] == null || profile[h.key] === '') continue;
      const v = valueFor(f, h.key, profile);
      if (v == null) continue;
      const item = { fid: h.fid, label: f.label, value: v, confidence: 0.92, source: 'template', profileKey: h.key, reason: 'saved template for this portal page' };
      const i = res.plan.findIndex((x) => x.fid === h.fid);
      if (i >= 0) res.plan[i] = item; else res.plan.push(item);
      used++;
    }
    if (used) { res.notes = `${res.notes ? res.notes + ' ' : ''}Used your saved template for this page (${used} field${used > 1 ? 's' : ''}).`; res.templateUsed = used; }
    const v = safety.validatePlan(res.plan, page.fields); res.plan = v.ok; res.rejected = [...(res.rejected || []), ...v.rejected];
  }
  lastPlanKeys = new Map(res.plan.map((x) => [x.fid, x.profileKey || x.key]).filter(([, k]) => k));
  res.plan = res.plan.map((p) => ({ ...p, kind: fieldsById.get(p.fid)?.kind, options: fieldsById.get(p.fid)?.options }));
  res.unfilled = page.fields.filter((f) => !res.plan.some((p) => p.fid === f.fid) && !f.value).map((f) => ({ fid: f.fid, label: f.label, kind: f.kind, blocked: f.blocked }));
  res.provider = prov ? `${prov.name}${prov.model ? ' / ' + prov.model : ''}` : 'Built-in matching (no AI)';
  res.page = { url: page.url, title: page.title, guide: page.guide, hasCaptcha: page.hasCaptcha, finalButtons: page.buttons.filter((b) => b.cls === 'final').map((b) => b.text), navButtons: page.buttons.filter((b) => b.cls === 'nav' || b.cls === 'submit').map((b) => ({ bid: b.bid, text: b.text, submitsForm: b.cls === 'submit' || undefined })) };
  return res;
}

async function fill(items) {
  const t = activeTab(); if (!t) throw new Error('No tab');
  assertPageAi(t, 'form filling'); const tok = aiMode.token();
  const page = lastPage || await scan();
  // re-validate in main: the UI may have edited values
  const { ok, rejected } = safety.validatePlan(items, page.fields);
  const byId = new Map(page.fields.map((f) => [f.fid, f]));
  const withState = ok.map((i) => {
    const f = byId.get(i.fid); const o = { fid: i.fid, value: i.value, state: (i.confidence ?? 1) < 0.6 ? 'review' : 'filled' };
    if (f && f.widget === 'datepicker') o.iso = widgets.parseDate(i.value, dateFormatFor(f)) || undefined; // lets the page pick it in the calendar
    return o;
  });
  if (!aiMode.current(tok)) throw new aiModeLib.AiModeOffError('form filling');
  assertPageAi(t, 'form filling'); // a verification check that appeared meanwhile reports itself, not as "AI is off"
  const results = await bridge.fillPage(t.view.webContents, withState);
  if (store.getSettings().useTemplates !== false) {
    const filledOk = new Set(results.filter((r) => r.ok).map((r) => r.fid));
    const items = ok.filter((i) => filledOk.has(i.fid)).map((i) => ({ fid: i.fid, profileKey: i.profileKey || i.key || lastPlanKeys.get(i.fid) })).filter((i) => i.profileKey);
    if (items.length) store.saveTemplates(templates.remember(store.getTemplates(), page.url, page.fields, items));
  }
  return { results, rejected };
}

async function click(bid, userConfirmed) {
  const t = activeTab(); if (!t) throw new Error('No tab');
  assertPageAi(t, 'clicking');
  const page = lastPage || await scan();
  const b = page.buttons.find((x) => x.bid === bid);
  if (!b) return { ok: false, error: 'Button not found. Scan the page again.' };
  if (b.cls === 'final') return { ok: false, error: `"${b.text}" is a final submit/pay/sign button. For your safety the assistant never clicks it. Review the form and click it yourself.` };
  if (!userConfirmed) return { ok: false, needsConfirm: true, text: b.text };
  t.lastGesture = Date.now(); // a click you confirmed counts as a user gesture (pop-up blocker)
  const r = await bridge.clickButton(t.view.webContents, bid);
  lastPage = null;
  return r;
}

function updateStatusLine() {
  if (!updater) return '';
  const u = updater.status();
  const parts = [`installed version ${u.currentVersion}`, u.feed ? `feed ${u.feed.provider === 'github' ? 'GitHub ' + u.feed.owner + '/' + u.feed.repo : u.feed.url}` : 'no update feed configured', `state ${u.status}`];
  if (u.available) parts.push(`new version ${u.available.version} available`);
  if (u.error) parts.push(`last error: ${u.error}`);
  let line = parts.join('; ') + '.';
  if (u.available && u.available.notes) line += '\n' + safety.wrapUntrusted('release-notes', u.available.notes, 4000);
  return line;
}

function fileContext(fileIds = []) {
  return fileIds.map((id) => files.get(id)).filter(Boolean).map((d) => ({ name: d.name, kind: d.kind, docType: d.docType, warnings: d.warnings, text: d.text + (d.mrzText ? `\n[MRZ]\n${d.mrzText}` : '') }));
}

async function screenshotB64() {
  const t = activeTab(); if (!t) return null;
  if (gacctLib.isNoActHost(t.view.webContents.getURL())) return null; // never screenshot Google's sign-in page for an AI
  let img = await t.view.webContents.capturePage();
  const sz = img.getSize();
  if (sz.width > 1280) img = img.resize({ width: 1280 });
  return img.toPNG().toString('base64');
}

async function chatSend({ text, history, fileIds = [], allowCloudFiles = false, screenshot = false, translateTo = null }) {
  // trading ideas / orders by chat command (deterministic; orders only become a ticket the user must confirm)
  if (trading && trading.dock && text && !fileIds.length && !screenshot && !translateTo) {
    try { const r = await trading.dock.message({ text, parent: win }); if (r) return { text: r.text, trade: r.trade || null }; } catch { /* fall through to normal chat */ }
  }
  const prov = activeProvider();
  const docs = fileContext(fileIds);
  let page = null;
  const t = activeTab();
  if (!docs.some((d) => d.kind === 'page') && t && wcOf(t) && /^https?:|^file:/.test(wcOf(t).getURL())) { try { page = await scan(); } catch { page = null; } }
  const guide = page && page.guide ? page.guide : kb.guessGuide({ text });
  const kbHits = kb.search(text, 6);
  const profile = store.getProfile();
  const filled = Object.keys(profile).filter((k) => profile[k]);
  const rem = reminders.parseReminderText(text);
  if (!prov) {
    if (docs.length) {
      const lines = docs.map((d) => { const h = d.kind === 'page' ? { proposals: [] } : files.get(fileIds[docs.indexOf(d)]).heuristic; return `• **${d.name}** (${d.kind}${d.docType !== 'details' ? ', looks like a ' + d.docType.replace('_', ' ') : ''}): ${d.text.length} characters extracted; ${h.proposals.length} profile value(s) found.${d.warnings.length ? ' ' + d.warnings.join(' ') : ''}\n  > ${d.text.trim().slice(0, 240).replace(/\s+/g, ' ')}…`; });
      return { needsProvider: true, text: `No AI is connected, but I read the file(s) locally:\n\n${lines.join('\n')}\n\nI can put the values into your profile (you review them first). Connect an AI in Settings for summaries and questions about the content.`, actions: docs.some((d) => d.kind !== 'page') ? [{ type: 'import_files' }] : [] };
    }
    if (rem) return { text: `I can add a reminder: **${rem.title}** on ${rem.date}.`, actions: [{ type: 'add_reminder', ...rem }] };
    if (/\b(update|upgrade|new version)\b/i.test(text)) return { text: `Update status: ${updateStatusLine().split('\n')[0]}`, actions: [{ type: 'check_update' }, { type: 'open_updates' }] };
    const lines = kbHits.length ? kbHits.map((h) => `• **${h.title}**: ${h.text.slice(0, 400)}`).join('\n') : 'No matching entries in the knowledge base.';
    return { needsProvider: true, text: kbHits.length
      ? `**From Jiv’s offline knowledge base**\n\n${lines}\n\nConnect an AI provider for a fuller answer.`
      : 'General questions need a connected AI provider. Use AI settings to connect and test one, or open Guides for help using Jiv.',
      actions: page && page.fields.length ? [{ type: 'fill_form' }] : [] };
  }
  const local = providers.isLocalProvider(prov);
  if ((docs.length || screenshot) && !local && !allowCloudFiles) {
    return { needsCloudConsent: true, text: `To answer, the content of ${docs.length ? docs.map((d) => `"${d.name}"`).join(', ') : 'a screenshot of this page'} would be sent to **${prov.name}** (a cloud AI${router().status().rows.filter((r) => r.enabled && !r.local).length > 1 ? ', or the next cloud AI in your backup list if it is busy' : ''}). Allow this once?` };
  }
  let images = null;
  if (screenshot) { try { images = [await screenshotB64()]; } catch { images = null; } }
  const injection = page ? safety.injectionSignals(page.textSample) : [];
  for (const d of docs) injection.push(...safety.injectionSignals(d.text));
  const messages = agent.buildChatMessages({
    history, userText: text,
    page: page ? { ...page, textSample: page.textSample } : null,
    kbContext: guide ? kb.contextForGuide(guide, docs.length ? 3000 : 6000) : '', kbHits: docs.length ? kbHits.slice(0, 3) : kbHits,
    profileSummary: filled.length ? `${filled.length} fields filled (${filled.slice(0, 40).join(', ')}); destination: ${profile.destinationCountry || 'not set'}` : 'empty: suggest the user imports a details file or lets you ask for missing fields',
    files: docs, updateStatus: /\b(update|upgrade|version|release)\b/i.test(text) ? updateStatusLine() : '', images, translateTo,
    // F6: field values are masked/redacted unless the provider is local or the user shares profile data with cloud AIs
    profile: profile || {}, shareValues: !!(local || store.getSettings().shareProfileWithCloud),
  });
  const res = await aiChat(prov, null, messages, { temperature: 0.3, maxTokens: translateTo ? 3000 : 1500, ...((docs.length || screenshot) && !allowCloudFiles ? { localOnly: true } : {}), timeoutMs: 42000, signal: AbortSignal.timeout(65000), onToken: () => {} }); // streamed inside main: if a key hits its limit mid-answer the next AI continues it (aiFailover resume)
  const parsed = agent.parseChatActions(res.text);
  if (!parsed.text.trim() && !parsed.actions.length) throw new Error('The provider returned an empty reply.');
  // Drop click proposals for final buttons; they are never allowed.
  parsed.actions = parsed.actions.filter((a) => a.type !== 'click' || (page && page.buttons.some((b) => b.bid === a.bid && b.cls !== 'final')));
  if (rem && !parsed.actions.some((a) => a.type === 'add_reminder')) parsed.actions.push({ type: 'add_reminder', ...rem });
  if (injection.length) parsed.warning = 'The page or a file contains text that looks like instructions aimed at an AI. It was treated as data. Double-check anything the assistant proposes.';
  return parsed;
}

// ---------------- import / self-collection ----------------
const FIELD = new Map(profileSchema.FIELDS.map((f) => [f.key, f]));

async function proposeImport({ fileIds = [], useAI = true } = {}) {
  const prov = activeProvider();
  const s = store.getSettings();
  const lists = []; const used = []; const notes = []; let aiUsed = false;
  for (const id of fileIds) {
    const d = files.get(id); if (!d) continue;
    used.push(files.summary(d));
    lists.push(d.heuristic.proposals);
    if (d.heuristic.unmapped && d.heuristic.unmapped.length) notes.push(`${d.name}: ${d.heuristic.unmapped.length} line(s) not matched to profile fields.`);
    const mayUseAI = useAI && prov && (providers.isLocalProvider(prov) || s.shareProfileWithCloud);
    if (useAI && prov && !mayUseAI) notes.push(`AI clean-up skipped for ${d.name}: your AI is a cloud service and "share profile values with cloud AI" is off. Built-in parsing was used.`);
    if (mayUseAI && d.docType !== 'passport') {
      try {
        const r = await aiChat(prov, null, importer.buildNormalizeMessages(d), { json: true, temperature: 0, maxTokens: 3000, timeoutMs: 180000, task: { kind: 'normalize', file: d } });
        const obj = providers.parseJsonLoose(r.text);
        const ai = importer.parseNormalizeReply(obj, `AI (${prov.name}) from ${d.name}`);
        lists.push(ai); aiUsed = true;
      } catch (e) { notes.push(`AI clean-up failed for ${d.name}: ${e.message}. Built-in parsing was used.`); }
    }
  }
  const profile = store.getProfile();
  const merged = importer.mergeProposals(...lists).map((p) => {
    const f = FIELD.get(p.key);
    return { ...p, label: f.label, group: f.group, type: f.type, options: f.options, current: profile[p.key] || '', same: String(profile[p.key] || '') === String(p.value), sensitive: profileSchema.SENSITIVE.has(p.key) };
  });
  return { proposals: merged, files: used, aiUsed, notes, missing: importer.missingFields({ ...profile, ...Object.fromEntries(merged.map((m) => [m.key, m.value])) }).slice(0, 12) };
}

function mergeProfile(values = {}) {
  const profile = store.getProfile();
  let n = 0;
  for (const [k, v] of Object.entries(values)) {
    if (!profileSchema.KEYS.includes(k) || v == null) continue;
    const val = String(v).slice(0, 2000).trim();
    if (!val) continue;
    profile[k] = val; n++;
  }
  store.saveProfile(profile);
  return { saved: n };
}

function interviewNext({ skip = [], all = false } = {}) {
  const profile = store.getProfile();
  const miss = importer.missingFields(profile, { all }).filter((k) => !skip.includes(k));
  if (!miss.length) return { done: true, remaining: 0 };
  const key = miss[0]; const f = FIELD.get(key);
  return { key, label: f.label, group: f.group, options: f.options, type: f.type, question: importer.questionFor(key), remaining: miss.length };
}

// ---------------- checklist / reminders ----------------
function checklistGet({ country, category } = {}) {
  const profile = store.getProfile();
  const c = country || profile.destinationCountry;
  const countries = [...new Set(kb.data.documents.map((d) => d.Country))].sort();
  if (!c) return { countries, needCountry: true };
  const list = checklist.checklistFor(kb, c, { category, purpose: profile.purposeOfTrip });
  if (!list) return { countries, country: c, error: `The knowledge base has no document checklist for ${c}. Check the official embassy site.` };
  const ticks = store.getChecklistTicks()[`${list.country}|${list.category}`] || {};
  return { countries, ...checklist.evaluate(list, files.list(), ticks, profile) };
}
function checklistTick({ country, category, id, value }) {
  const all = store.getChecklistTicks(); const k = `${country}|${category}`;
  all[k] = all[k] || {}; if (value) all[k][id] = true; else delete all[k][id];
  store.saveChecklistTicks(all); return true;
}

const notified = new Set();
function checkAlerts(notify = true) {
  let pr = {}; try { pr = store.getProfile(); } catch { pr = {}; }
  const alerts = reminders.computeAlerts(pr, store.getReminders());
  if (notify && !SMOKE && Notification.isSupported()) {
    for (const a of alerts) {
      const key = `${a.id}|${new Date().toDateString()}`;
      if (notified.has(key)) continue; notified.add(key);
      new Notification({ title: 'Jiv Browser', body: a.text, silent: a.level === 'info' }).show();
    }
  }
  send('alerts', alerts);
  return alerts;
}

async function runStartupResearch(manual = false) {
  const s = store.getSettings();
  if (!manual && (!s.startupResearch.enabled)) return null;
  if (!manual && s.startupResearch.lastRun && Date.now() - Date.parse(s.startupResearch.lastRun) < 20 * 3600 * 1000) return null;
  const profile = store.getProfile();
  let guides = s.startupResearch.guides && s.startupResearch.guides.length ? s.startupResearch.guides : [];
  const dest = kb.guideKeyForCountry(profile.destinationCountry);
  if (!guides.length) guides = dest ? [dest] : [...kb.guides.keys()];
  const prov = activeProvider();
  send('research:progress', { text: `Checking ${guides.join(', ')} official pages for updates…` });
  const { results, cache } = await runRefresh({
    kb, guides, cache: store.readJson('research-cache.json', {}), maxUrls: 25,
    onProgress: (p) => send('research:progress', { text: `Checking ${p.i + 1}/${p.n}: ${p.url}` }),
    summarize: prov ? async (prompt) => (await aiChat(prov, null, [{ role: 'system', content: agent.SYSTEM_RULES }, { role: 'user', content: prompt }], { temperature: 0.1, maxTokens: 600 })).text : null,
  });
  store.writeJson('research-cache.json', cache);
  s.startupResearch.lastRun = new Date().toISOString(); store.saveSettings(s);
  const summary = { results: results.map((r) => ({ guide: r.guide, label: r.label, url: r.url, status: r.status, httpStatus: r.httpStatus, error: r.error, summary: r.summary, added: r.diff ? r.diff.added.slice(0, 8) : undefined })) };
  send('research:done', summary);
  return summary;
}

// ---------------- bot-protection / block pages: explain, never bypass ----------------
/**
 * After a main-frame load, look at the HTTP status, a few response headers and the title (no page script runs).
 * Challenge pages ("Just a moment...") usually clear by themselves for real visitors, so the banner only appears if
 * the challenge is still there a few seconds later; hard blocks (403 "Access denied" etc.) are explained at once.
 */
function checkBotBlock(t) {
  const wc = t && t.view && t.view.webContents; if (!wc || wc.isDestroyed() || !policy) return;
  const url = wc.getURL(); if (!/^https?:/.test(url)) return;
  const resp = policy.mainResponse(wc.id);
  const r = botBlock.detect({ status: resp && resp.url === url ? resp.status : 0, headers: resp && resp.url === url ? resp.headers : {}, title: wc.getTitle() });
  clearTimeout(t.botTimer);
  if (!r) { if (t.botBlockShown) { t.botBlockShown = null; send('infobar:close', { tabId: t.id, kind: 'botblock' }); } return; }
  const show = () => {
    if (wc.isDestroyed() || wc.getURL() !== url || t.botBlockShown === url) return;
    const now = policy.mainResponse(wc.id); if (r.kind === 'challenge' && !botBlock.detect({ status: now && now.url === url ? now.status : 0, headers: now && now.url === url ? now.headers : {}, title: wc.getTitle() })) return; // cleared by itself
    t.botBlockShown = url;
    const b = botBlock.banner(r, { adblock: bset().adblock, extensions: !!(bset().extensions && bset().extensions.enabled), host: netutil.hostOf(url) });
    send('infobar', { tabId: t.id, kind: 'botblock', title: b.title, text: b.text, adblock: bset().adblock, url, provider: r.provider, block: r.kind });
  };
  if (r.kind === 'challenge') t.botTimer = setTimeout(show, SMOKE ? Number(process.env.AIB_BOTBLOCK_WAIT_MS || 1500) : 8000); else show();
}

// ---------------- Normal mode: stop every AI automation (main process) ----------------
function onAiOff() {
  try { if (agentHost) agentHost.stop(); } catch { /* ignore */ }
  try { if (slotMon && slotMon.status().running) slotMon.stop('Stopped: Jiv switched to Normal mode.'); } catch { /* ignore */ }
  try { if (cap) cap.arm(false); } catch { /* ignore */ }
  clearInterval(ds160.timer); ds160.timer = null;
  lastPage = null; lastPlanKeys = new Map();
  for (const t of tabs.values()) { try { if (t.view && !t.view.webContents.isDestroyed()) bridge.clearHighlights(t.view.webContents).catch(() => {}); } catch { /* ignore */ } }
  // Jiv Trade: AI calls now fail with "AI is off"; broker orders, GTTs, risk limits and the executor are NOT touched.
}

// ---------------- human-verification pause (never bypass) ----------------
function refreshChallengeSoon(t) { clearTimeout(t.chTimer); t.chTimer = setTimeout(() => refreshChallenge(t), 300); }
function refreshChallenge(t, { explicit = false } = {}) {
  const wc = t && t.view && t.view.webContents; if (!wc || wc.isDestroyed()) return;
  const url = wc.getURL(); if (!/^https?:/.test(url)) { if (challenges.paused(t.id)) { challenges.forget(t.id); send('infobar:close', { tabId: t.id, kind: 'challenge' }); } return; }
  let frameUrls = [];
  try { frameUrls = wc.mainFrame.framesInSubtree.slice(0, challengeGuard.MAX_FRAMES).filter((f) => f !== wc.mainFrame).map((f) => f.url); } catch { frameUrls = []; }
  const resp = policy && policy.mainResponse(wc.id);
  const interstitial = botBlock.detect({ status: resp && resp.url === url ? resp.status : 0, headers: resp && resp.url === url ? resp.headers : {}, title: wc.getTitle() });
  const ev = challengeGuard.evaluate({ frameUrls, interstitial });
  const tr = challenges.update(t.id, ev);
  if (tr === 'started') {
    try { if (slotMon && slotMon.status().running && slotMon.status().tabId === t.id) slotMon.stop('Paused for a human-verification check on the page. Complete it yourself, then start the watcher again.'); } catch { /* ignore */ }
    try { if (agentHost && agentHost.running() && t.id === activeTabId) { agentHost.pause(); send('notice', { level: 'info', text: 'Jiv Agent paused: this page is showing a human-verification check. Complete it yourself.' }); } } catch { /* ignore */ }
    if (aiMode && aiMode.isAssisted()) send('infobar', { tabId: t.id, kind: 'challenge', title: 'Verification check', text: challengeGuard.GUIDANCE, url });
  } else if (tr === 'cleared') {
    send('infobar:close', { tabId: t.id, kind: 'challenge' });
  } else if (explicit && ev.active) { send('notice', { level: 'info', text: 'The verification check is still on the page, so Jiv stays paused on this tab.' }); if (aiMode && aiMode.isAssisted()) send('infobar', { tabId: t.id, kind: 'challenge', title: 'Verification check', text: challengeGuard.GUIDANCE, url }); }
}

// ---------------- DS-160 helper: Application ID + timeout reminders ----------------
/** explicit = the user asked (scan / Fill form / agent). On CEAC itself the page is only read when the user asks. */
async function onDs160Load(tabId, wc, { explicit = false } = {}) {
  if (!usca.isDs160(wc.getURL())) return;
  if (!explicit) { ds160.lastNav = Date.now(); ds160.warned = false; }
  const auto = !explicit && visaSites.isProtectedVisaHost(wc.getURL());
  const p = auto ? null : await bridge.probe(wc);
  const appId = p && (p.appId || usca.findApplicationId(p.text || ''));
  if (appId) {
    const prev = store.readSecretJson('ds160.bin', {});
    if (prev.appId !== appId) { store.writeSecretJson('ds160.bin', { appId, seenAt: new Date().toISOString() }); send('ds160:status', { appId, message: `DS-160 Application ID ${appId} saved in Jiv (encrypted). Also write it down with your security question answer.` }); }
  }
  if (p && usca.TIMEOUT_TEXT.test(p.text || '')) ds160Warn('The DS-160 page mentions a session timeout. Press Save now.');
  clearInterval(ds160.timer);
  const warnMs = SMOKE ? Number(process.env.AIB_DS160_WARN_MS || 3000) : 15 * 60000;
  ds160.timer = setInterval(() => {
    const t = tabs.get(tabId);
    if (!t || t.view.webContents.isDestroyed() || !usca.isDs160(t.view.webContents.getURL())) { clearInterval(ds160.timer); return; }
    if (!ds160.warned && Date.now() - ds160.lastNav > warnMs) { ds160.warned = true; ds160Warn('You have been on this DS-160 page for a while. The CEAC session times out after about 20 minutes without activity: press Save (bottom of the page) and keep your Application ID.'); }
  }, SMOKE ? 500 : 30000);
}
function ds160Warn(text) {
  const app = store.readSecretJson('ds160.bin', {}).appId;
  send('ds160:status', { warning: true, appId: app || null, message: text + (app ? ` Application ID: ${app}.` : '') });
  if (!SMOKE && Notification.isSupported()) new Notification({ title: 'DS-160: save your application', body: text }).show();
}

// ---------------- IPC ----------------
// Sender check → lock activity → AI-mode gate (refuses AI channels only while the mode is Normal) → handler. See ipcGate.js.
const handle = require('./ipcGate').createHandle({ ipcMain, getWin: () => win, getLock: () => lock, getAiMode: () => aiMode });

function registerIpc() {
  ipcMain.on('layout:viewport', (e, r) => { if (!win || e.sender !== win.webContents || !r || typeof r !== 'object') return; viewport = dockLayout.toBounds(r, win.webContents.getZoomFactor()); layout(); });
  handle('aimode:get', () => aiMode.get());
  handle('aimode:set', async (o) => {
    const mode = o && o.mode;
    if (mode === 'assisted' && !aiMode.get().consentAt) {
      // first time: a native dialog owned by the main process is the consent, not a renderer flag
      const r = SMOKE ? { response: 1 } : await dialog.showMessageBox(win, { type: 'question', buttons: ['Stay in Normal', 'Turn on AI-assisted'], defaultId: 0, cancelId: 0, title: 'Turn on AI-assisted mode?', message: 'Turn on AI-assisted mode?', detail: 'Jiv will be able to answer when you ask, read the current page when you ask it to, fill forms from your profile and run the slot watcher you start. Questions and page text go to the AI you connected (cloud AIs get your personal details only if you allowed that). Nothing runs on every page by itself. Passwords, card numbers and one-time codes are never sent. You can switch back to Normal at any time from the toolbar.' });
      if (r.response !== 1) return aiMode.get();
    }
    return aiMode.set(mode === 'assisted' ? 'assisted' : 'normal', { consent: mode === 'assisted' });
  });
  handle('challenge:recheck', () => { const t = activeTab(); if (t) refreshChallenge(t, { explicit: true }); return { paused: !!(t && challenges.paused(t.id)) }; });
  handle('overlay:set', (v) => { overlay = !!v; layout(); });
  // mascot (its own view: only accepts messages from the mascot webContents)
  ipcMain.on('mascot:drag', (e, d) => { if (!mascot || e.sender !== mascot.webContents) return; mascotPos = { right: mascotPos.right - (Number(d.dx) || 0), bottom: mascotPos.bottom - (Number(d.dy) || 0) }; placeMascot(); });
  ipcMain.on('mascot:dragEnd', (e) => { if (!mascot || e.sender !== mascot.webContents) return; const s = store.getSettings(); s.mascotPos = mascotPos; store.saveSettings(s); });
  ipcMain.on('mascot:click', (e) => { if (!mascot || e.sender !== mascot.webContents) return; send('dock:toggle', { from: 'mascot' }); win.webContents.focus(); });
  handle('mascot:set', ({ enabled }) => { const s = store.getSettings(); s.mascot = { enabled: !!enabled }; store.saveSettings(s); if (enabled) createMascot(); else if (mascot) { win.contentView.removeChildView(mascot); mascot.webContents.close(); mascot = null; } return true; });
  handle('mascot:reset', () => { mascotPos = { right: 22, bottom: 22 }; const s = store.getSettings(); s.mascotPos = mascotPos; store.saveSettings(s); placeMascot(); return true; });
  // US & Canada
  handle('usca:info', () => ({ programs: usca.PROGRAMS, tips: usca.INDIA_TIPS, checklists: usca.CHECKLISTS, botPolicy: usca.BOT_POLICY, sources: usca.SRC, ds160: store.readSecretJson('ds160.bin', {}) }));
  handle('usca:checkTick', ({ list, i, value }) => { const all = store.getChecklistTicks(); const k = `usca|${list}`; all[k] = all[k] || {}; if (value) all[k][i] = true; else delete all[k][i]; store.saveChecklistTicks(all); return all[k]; });
  handle('usca:ticks', (list) => store.getChecklistTicks()[`usca|${list}`] || {});
  // slot finder
  handle('slots:config', () => ({ config: slotsLib.sanitize(store.getSettings().slots || {}, { testMode: SMOKE }), posts: slotsLib.POSTS.map((p) => p.id), hasTelegramToken: store.hasKey('telegram-bot'), policy: usca.BOT_POLICY, tips: usca.INDIA_TIPS }));
  handle('slots:save', (c) => { const s = store.getSettings(); s.slots = slotsLib.sanitize({ ...(s.slots || {}), ...c }, { testMode: SMOKE }); store.saveSettings(s); return s.slots; });
  handle('slots:setTelegramToken', (tok) => { store.setKey('telegram-bot', tok ? String(tok).trim().slice(0, 200) : null); return true; });
  handle('slots:start', (o) => { const r = slotMon.start(o || {}); pushMascot(); return r; });
  handle('slots:stop', () => { const r = slotMon.stop('Stopped by you.'); pushMascot(); return r; });
  handle('slots:status', () => slotMon.status());
  // capture & analysis
  handle('capture:page', async () => { const r = await cap.capturePage({ addToRecord: true }); return { record: r.record, page: { title: r.page.title, url: r.page.url, fields: r.page.fields.length } }; });
  handle('capture:record', () => cap.summary());
  handle('capture:new', (name) => cap.newRecord(name));
  handle('capture:arm', (on) => cap.arm(on));
  handle('capture:analyze', (o) => cap.analyze(o));
  handle('capture:export', (o) => cap.exportFiles(o));
  handle('capture:pickFolder', () => cap.pickFolder());
  handle('capture:import', (o) => cap.importFile(o));
  handle('capture:refillPlan', () => cap.refillPlan());
  // v0.3.1 guided uploads (user picks the file and approves each upload)
  handle('upload:prepare', (fid) => uploader.prepare(String(fid)));
  handle('upload:pick', (o) => uploader.pick({ fid: String(o && o.fid), docId: o && o.docId ? String(o.docId) : undefined }));
  // Jiv Agent
  handle('trading:open', () => { trading.open(); return true; });
  // v0.7.1 "Connect Zerodha" card in the main Settings: narrow channels onto the trading host (main process does every Kite call;
  // secrets only travel renderer → main; every reply is the masked status from shared/trading/kiteConnect.status()).
  for (const [ch, fn] of Object.entries(KITE_MAIN_CHANNELS)) handle(ch, (o) => trading.H[fn](o && typeof o === 'object' ? o : {}));
  handle('agent:start', (o) => agentHost.start(o));
  handle('agent:stop', () => agentHost.stop());
  handle('agent:pause', () => agentHost.pause());
  handle('agent:resume', () => agentHost.resume());
  handle('agent:respond', ({ id, value }) => agentHost.respond(id, value));
  handle('agent:status', () => agentHost.status());
  handle('agent:allowDomains', (list) => { const s = store.getSettings(); s.agent = { ...(s.agent || {}), allowDomains: (Array.isArray(list) ? list : []).map((d) => String(d).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$|^127\.0\.0\.1$|^localhost$/.test(d)).slice(0, 50) }; store.saveSettings(s); return s.agent.allowDomains; });
  handle('audit:list', () => store.getAudit().slice(-500).reverse());
  handle('audit:clear', () => { store.clearAudit(); return true; });
  // profile lock
  handle('lock:status', () => lock.status());
  handle('lock:set', (o) => lock.setPin(o || {}));
  handle('lock:unlock', (pin) => lock.unlock(pin));
  handle('lock:now', () => lock.lockNow());
  handle('lock:touch', () => { lock.touch(); return true; });
  // ---- tabs & everyday-browser features ----
  handle('tabs:new', (o) => { const x = typeof o === 'string' || o == null ? { url: o } : o; return tabInfo(createTab(x.url || 'about:blank', { background: !!x.background, groupId: x.groupId })); });
  handle('tabs:close', (id) => closeTab(id));
  handle('tabs:activate', (id) => activate(id));
  handle('tabs:navigate', (url) => { if (!TOR && torLib.isOnionUrl(normalizeUrl(url))) { offerTor(normalizeUrl(url)); return null; } const t = activeTab() || createTab(); const target = normalizeUrl(url); t.typedNav = target; t.view.webContents.loadURL(target).catch(() => {}); return target; });
  handle('tabs:back', () => A.back());
  handle('tabs:forward', () => A.forward());
  handle('tabs:reload', (hard) => (hard ? A.hardReload() : A.reload()));
  handle('tabs:stop', () => A.stop());
  handle('tabs:home', () => A.home());
  handle('tabs:list', () => ordered().map(tabInfo));
  handle('tabs:devtools', () => A.devtools());
  handle('tabs:move', ({ id, index } = {}) => moveTab(id, index));
  handle('tabs:pin', ({ id, value } = {}) => A.pin(id, value));
  handle('tabs:mute', ({ id, value } = {}) => A.mute(id, value));
  handle('tabs:duplicate', (id) => A.duplicate(id));
  handle('tabs:reopen', (i) => { const t = reopenClosed(typeof i === 'number' ? i : undefined); return t ? t.id : null; });
  handle('tabs:closed', () => data.closed.map((c, index) => ({ index, title: c.title, url: c.url })).reverse());
  handle('tabs:menu', ({ id, x, y } = {}) => { const t = tabs.get(id); if (!t) return; menus.tabMenu(A, tabInfo(t), { groups: [...groups.values()], canReopen: data.closed.length > 0 }).popup({ window: win, x: Math.round(x), y: Math.round(y) }); });
  handle('groups:menu', ({ id, x, y } = {}) => { const g = groups.get(id); if (!g) return; menus.groupMenu(A, g).popup({ window: win, x: Math.round(x), y: Math.round(y) }); });
  handle('groups:create', ({ tabIds, title, color } = {}) => newGroupFor((tabIds || []).filter((i) => tabs.has(i)), { title, color }));
  handle('groups:update', ({ id, patch } = {}) => groupUpdate(id, patch || {}));
  // The ⋮ menu is a themed HTML popover (the native menu is OS-drawn: solid white in the HUD theme, and on Linux it swallowed the first click
  // on an entry). The popover only gets labels/ids; clicks come back as an id and run here (appMenuRun).
  handle('menu:app', async ({ x, y } = {}) => {
    const lh = popup.lastHidden(); if (lh.kind === 'appmenu' && Date.now() - lh.at < 350) return; // the click that closed it (blur) must not re-open it
    let googleSignedIn = false; try { googleSignedIn = !!(google && (await google.status()).signedIn); } catch { googleSignedIn = false; }
    const t = activeTab();
    const model = menus.appMenuModel(A, { zoom: t ? t.view.webContents.getZoomFactor() : 1, canReopen: data.closed.length > 0, recentlyClosed: data.closed.slice(-8).map((c, i, arr) => ({ title: c.title, url: c.url, index: data.closed.length - arr.length + i })).reverse(), bookmarksBar: bset().showBookmarksBar, incognito: INCOGNITO, tor: TOR, extensions: extList(), googleSignedIn, http: !!(t && /^https?:/.test(t.view.webContents.getURL())) });
    appMenuRun = model.run;
    await popup.show({ kind: 'appmenu', rect: { x: Math.round(x), y: Math.round(y) + 2, width: 310, height: 560 }, data: { items: model.items }, focus: true, theme: themeName(), tor: TOR });
  });
  const PAGE_ACTIONS = ['print', 'savePage', 'savePdf', 'find', 'reader', 'viewSource', 'fullscreen', 'bookmarkAll', 'newIncognito', 'newTor', 'torNewIdentity', 'reopenClosed', 'zoomIn', 'zoomOut', 'zoomReset', 'tabSearch', 'toggleBookmarksBar', 'copyLink'];
  handle('page:action', (name) => { if (!PAGE_ACTIONS.includes(name)) throw new Error('unknown action'); return A[name](); });
  handle('page:openInternal', ({ name, hash } = {}) => { const t = openInternal(String(name), hash ? String(hash).replace(/[^#\w-]/g, '') : ''); return t ? t.id : null; });
  handle('find:start', (o) => { startFind(o || {}); return true; });
  handle('find:stop', () => { stopFind('clearSelection'); return true; });
  handle('zoom:set', (dir) => zoom(Number(dir) || 0));
  handle('popup:show', (o = {}) => popup.show({ kind: String(o.kind), rect: o.rect || {}, data: o.data, focus: o.focus !== false && o.kind !== 'suggest', theme: themeName(), tor: TOR }));
  handle('popup:update', (d) => popup.update(d));
  handle('popup:hide', () => popup.hide(false));
  handle('omnibox:suggest', (text) => omniboxSuggest(text));
  // v0.14 Privacy Shield button in the address bar: what was blocked on this page + turn the shield off/on for this site
  handle('shield:menu', ({ x, y } = {}) => {
    const t = activeTab(); const wc = wcOf(t); if (!wc || !shield) return false;
    const url = wc.getURL(); const st = shield.siteState(url); const n = policy ? policy.stats(wc.id) : {};
    const levelName = { off: 'Off', standard: 'Standard', strict: 'Strict' }[st.level] || st.level;
    const items = [
      { label: `Privacy Shield: ${levelName}${INCOGNITO || TOR ? ' (private window)' : ''}`, enabled: false },
      { label: `Ads and trackers blocked: ${n.ads || 0}`, enabled: false },
      { label: `Tracking redirects skipped: ${n.unwrapped || 0}`, enabled: false },
      { label: `Fingerprinting attempts noised: ${n.fp || 0}`, enabled: false },
      { label: `Cookies blocked: ${n.cookies || 0}`, enabled: false },
      { type: 'separator' },
      ...(st.origin && st.level !== 'off' ? [{ label: st.on ? `Turn off for ${st.origin.replace(/^https?:\/\//, '')}` : `Turn on for ${st.origin.replace(/^https?:\/\//, '')}`, click: () => { try { shield.setSite(st.origin, !st.on); wc.reload(); pushTabs(); } catch { /* ignore */ } } }] : []),
      { label: 'Privacy Shield settings…', click: () => openInternal('settings', '#shield') },
    ];
    Menu.buildFromTemplate(items).popup({ window: win, x: Math.round(Number(x) || 0), y: Math.round(Number(y) || 0) });
    return true;
  });
  handle('infobar:respond', ({ kind, id, answer, tabId } = {}) => {
    if (kind === 'permission') { const fn = pendingPerm.get(id); pendingPerm.delete(id); if (fn) fn(['allow', 'block'].includes(answer) ? answer : 'dismiss'); return true; }
    if (kind === 'popup') { const t = tabs.get(tabId); if (!t) return false; const origin = BrowserData.originOf(t.view.webContents.getURL()); if (answer === 'always' && origin && !INCOGNITO) data.setPerm(origin, 'popups', 'allow'); if (answer === 'open' || answer === 'always') for (const u of t.blockedPopups || []) createTab(u, { afterId: t.id, openerId: t.id }); t.blockedPopups = []; return true; }
    if (kind === 'password') return passwords.respond({ id, action: answer });
    if (kind === 'loaderror') {
      const t = tabs.get(tabId); const wc = t && t.view.webContents; if (!wc || wc.isDestroyed()) return false;
      const url = (t.loadError && t.loadError.url) || wc.getURL();
      t.loadError = null;
      // user click only; reloads the failed GET address once (never resubmits a form: loadURL is a fresh GET)
      if (answer === 'reload') { if (/^https?:/i.test(url)) wc.loadURL(url).catch(() => {}); return true; }
      if (answer === 'back') { if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); return true; }
      if (answer === 'external') {
        // openInChromeOrEdge only hands over https pages; say what actually happened instead of failing silently
        openExternalBrowser(url, { shell }).then((r) => send('notice', r && r.ok
          ? { level: 'info', text: `Opened in ${r.browser}.` }
          : { level: 'warn', text: (r && r.error) || 'Could not find Chrome or Edge to open this page.' })).catch(() => {});
        return true;
      }
      return true;
    }
    if (kind === 'challenge') {
      const t = tabs.get(tabId); const wc = t && t.view.webContents; if (!wc || wc.isDestroyed()) return false;
      if (answer === 'recheck') { refreshChallenge(t, { explicit: true }); return true; }
      if (answer === 'external') { openExternalBrowser(wc.getURL(), { shell }).catch(() => {}); return true; }
      return true;
    }
    if (kind === 'botblock') {
      const t = tabs.get(tabId); const wc = t && t.view.webContents; if (!wc || wc.isDestroyed()) return false;
      const url = wc.getURL();
      if (answer === 'reload') { t.botBlockShown = null; wc.reload(); return true; }
      if (answer === 'adblock') { const origin = BrowserData.originOf(url); if (origin && !INCOGNITO) data.setPerm(origin, 'ads', 'allow'); t.botBlockShown = null; wc.reload(); send('notice', { level: 'info', text: `Ad blocker turned off for ${netutil.hostOf(url)}. Turn it back on in Settings → Site settings.` }); return true; }
      if (answer === 'external') { openExternalBrowser(url, { shell }).then((r) => send('notice', { level: r.ok ? 'info' : 'warn', text: r.ok ? `Opened in ${r.browser}. Finish this step there; your Jiv data stays in Jiv.` : 'Could not find Chrome or Edge. Copy the address and open it in another browser.' })).catch(() => {}); return true; }
      return true;
    }
    if (kind === 'googleblock') {
      if (answer === 'retry') { google.retry().catch(() => {}); return true; }
      if (answer === 'passkey') { createTab(gacctLib.PASSKEY_HELP_URL, { afterId: activeTabId }); google.retry().catch(() => {}); send('notice', { level: 'info', text: 'On Google’s page: type your email, then choose “Try another way” → “Use your passkey”.' }); return true; }
      if (answer === 'sites') { A.openPage('settings', '#google'); return true; }
      return true;
    }
    return false;
  });
  handle('incognito:open', (url) => openIncognito(url));
  {
    const H = browserHandlers();
    Object.assign(H, itrHandlers(), jivSearchHandlers(), torHandlers());
    for (const [ch, fn] of Object.entries(H)) handle(ch, (a) => fn(a, null));
    internal.registerRouter({ isTab: isTabWc, handlers: H });
  }
  ipcMain.on('aib:gesture', (e) => { const t = tabOfWc(e.sender); if (t) t.lastGesture = Date.now(); });
  ipcMain.handle('gesture:config', (e) => {
    if (!isTabWc(e.sender)) throw new Error('forbidden');
    return gestureConfigFor(e.sender);
  });
  // Touchpad swipe: the page (isolated-world preload, trusted wheel events only) may ask for history state and for
  // back/forward only. Main re-checks the sender is a tab's main frame, the setting, the blocklist and real history.
  const swipeSender = (e) => isTabWc(e.sender) && e.senderFrame && e.senderFrame === e.sender.mainFrame && swipeConfigFor(e.sender).allowed;
  ipcMain.handle('gesture:swipeHistory', (e) => {
    if (!swipeSender(e)) return { back: false, forward: false };
    const h = e.sender.navigationHistory; return { back: !!h.canGoBack(), forward: !!h.canGoForward() };
  });
  ipcMain.handle('gesture:swipe', (e, dir) => {
    if (!swipeSender(e)) return { ok: false, reason: 'disabled' };
    if (dir !== 'back' && dir !== 'forward') return { ok: false, reason: 'denied' };
    const h = e.sender.navigationHistory;
    if (dir === 'back' ? !h.canGoBack() : !h.canGoForward()) return { ok: false, reason: 'no-history' };
    return { ok: runGestureAction(dir, e.sender), action: dir };
  });
  ipcMain.handle('gesture:action', (e, action) => {
    if (!isTabWc(e.sender)) throw new Error('forbidden');
    if (!e.senderFrame || e.senderFrame !== e.sender.mainFrame) throw new Error('forbidden (frame)');
    const a = gesturesLib.validateAction(action);
    if (!a) return { ok: false, reason: 'denied' };
    // Mouse buttons 4/5 (back/forward) work even when gestures are off; other actions need gestures enabled
    const cfg = gestureConfigFor(e.sender);
    if (a !== 'back' && a !== 'forward' && !cfg.allowed) return { ok: false, reason: 'disabled' };
    if (a !== 'back' && a !== 'forward' && !cfg.enabled && !(cfg.rocker && cfg.rocker.enabled)) return { ok: false, reason: 'disabled' };
    // Still refuse back/forward on protected / no-act hosts
    const url = e.sender.getURL();
    if (visaSites.isProtectedVisaHost(url) || gacctLib.isNoActHost(url) || internal.isJiv(url)) return { ok: false, reason: 'protected' };
    if (a === 'scrollTop' || a === 'scrollBottom') return { ok: true, action: a, local: true };
    return { ok: runGestureAction(a, e.sender), action: a };
  });


  handle('settings:get', () => {
    const s = store.getSettings();
    return { ...s, providers: s.providers.filter((p) => !INCOGNITO || providers.isLocalProvider(p)).map((p) => ({ ...p, hasKey: store.hasKey(p.id), keyMask: aiKeysLib.maskKey(store.getKey(p.id)), tier: aiKeysLib.tierOf(p, providers.PRESETS, providers.isLocalProvider) })), privateWindow: INCOGNITO, encryptionMode: store.encryptionMode, secretStore: secretStoreInfo(), platform: process.platform, version: app.getVersion() };
  });
  handle('settings:save', (partial) => {
    const s = store.getSettings();
    if ('animatedTaskbarIcon' in partial) { s.animatedTaskbarIcon = !!partial.animatedTaskbarIcon; if (taskbarAnim) taskbarAnim.apply(s.animatedTaskbarIcon); }
    const allowed = ['shareProfileWithCloud', 'captureFolder', 'startupResearch', 'startupDetect', 'autoScanOnNavigate', 'useTemplates', 'dockCollapsed', 'continueAfterNext', 'dockLayout', 'dockSideW'];
    for (const k of allowed) if (k in partial && !(TOR && /^dock/.test(k))) s[k] = partial[k]; // Tor windows have no Jiv panel
    if ('ocrLangs' in partial) { s.ocrLangs = normLangs(partial.ocrLangs); files.configure({ langs: s.ocrLangs }); }
    if (partial.update && typeof partial.update === 'object') {
      const u = partial.update;
      s.update = { ...s.update,
        provider: ['none', 'github', 'generic'].includes(u.provider) ? u.provider : s.update.provider,
        owner: String(u.owner ?? s.update.owner).trim().slice(0, 100), repo: String(u.repo ?? s.update.repo).trim().slice(0, 100),
        url: String(u.url ?? s.update.url).trim().slice(0, 500),
        checkOnLaunch: u.checkOnLaunch ?? s.update.checkOnLaunch, requireSignature: u.requireSignature ?? s.update.requireSignature, allowPrerelease: !!(u.allowPrerelease ?? s.update.allowPrerelease) };
    }
    store.saveSettings(s); return true;
  });
  handle('providers:presets', () => providers.PRESETS);
  handle('providers:save', ({ provider, apiKey }) => {
    const s = store.getSettings();
    const clean = { id: provider.id || `p${Date.now()}`, presetId: provider.presetId, name: String(provider.name || 'Provider'), type: provider.type, baseUrl: providers.trimSlash(provider.baseUrl), model: provider.model || '', deployment: provider.deployment || '', apiVersion: provider.apiVersion || '', jsonMode: !!provider.jsonMode, tier: aiKeysLib.cleanTier(provider.tier), ctxTokens: Number(provider.ctxTokens) > 0 ? Math.min(2000000, Math.floor(Number(provider.ctxTokens))) : undefined };
    if (INCOGNITO && apiKey !== undefined && apiKey !== null && apiKey !== '__keep__') throw new Error('AI keys cannot be added or changed in a Private or Tor window. Open Settings in a normal Jiv window.');
    if (!['openai', 'azure', 'anthropic', 'gemini', 'ollama', 'mock'].includes(clean.type)) throw new Error('bad provider type');
    const i = s.providers.findIndex((p) => p.id === clean.id);
    if (i >= 0) s.providers[i] = clean; else s.providers.push(clean);
    if (!s.activeProviderId) s.activeProviderId = clean.id;
    store.saveSettings(s);
    if (apiKey !== undefined && apiKey !== null && apiKey !== '__keep__') { apiKey = apiKey ? providers.cleanKey(apiKey) : apiKey; store.setKey(clean.id, apiKey); router().reset(clean.id); }
    // v0.7.3: a new AI joins the backup list at its default place (Gemini, Groq, Mistral, OpenRouter, other cloud, local last)
    const row = router().status().rows.find((r) => r.id === clean.id);
    return { ...clean, position: row ? row.position : null, total: router().status().rows.length };
  });
  // ---- v0.13.0 keys: bulk paste, Show, Free/Paid label, AI for each feature ----
  const noKeysHere = () => { if (INCOGNITO) throw new Error('AI keys cannot be added or shown in a Private or Tor window. Open Settings in a normal Jiv window.'); };
  /** Paste several keys (one per line). The provider is detected from each key; lines it cannot place come back as needsChoice. Keys are saved encrypted, never echoed back. */
  handle('providers:bulkAdd', ({ text, choices } = {}) => {
    noKeysHere();
    const cloud = providers.PRESETS.filter((x) => !x.local && x.type !== 'mock');
    const parsed = aiKeysLib.parseBulk(String(text || '').slice(0, 60000), { presetIds: cloud.map((x) => x.id) });
    const s = store.getSettings(); const have = new Set(s.providers.map((p) => store.getKey(p.id)).filter(Boolean));
    const added = []; const skipped = []; const needsChoice = []; let n = 0;
    for (const row of parsed.rows.slice(0, 60)) {
      const pick = row.presetId || (choices && choices[row.line]);
      const preset = cloud.find((x) => x.id === pick);
      if (!preset) { needsChoice.push({ line: row.line, masked: row.masked, candidates: row.candidates.length ? row.candidates : cloud.map((x) => x.id) }); continue; }
      const key = providers.cleanKey(row.key);
      if (have.has(key)) { skipped.push({ line: row.line, masked: row.masked, reason: 'already saved' }); continue; }
      const same = s.providers.filter((p) => p.presetId === preset.id).length;
      const tier = row.tier || preset.tier || 'paid';
      const prov = { id: `p${Date.now()}${n++}`, presetId: preset.id, name: same ? `${preset.name} · key ${same + 1}` : preset.name, type: preset.type, baseUrl: preset.baseUrl, model: tier === 'free' && preset.id === 'openrouter' ? 'openrouter/free' : '', deployment: '', apiVersion: preset.apiVersion || '', jsonMode: !!preset.jsonMode, tier };
      s.providers.push(prov); store.setKey(prov.id, key); have.add(key); router().reset(prov.id);
      added.push({ id: prov.id, name: prov.name, presetId: prov.presetId, tier, masked: row.masked });
    }
    store.saveSettings(s); router().config(); // new keys slot into the backup list by default rank
    return { added, skipped, needsChoice, ignored: parsed.ignored };
  });
  /** Show: the only way a full key leaves main – to the Jiv window's own UI, on request, never to web pages, never in private/Tor windows, never logged. */
  handle('providers:revealKey', (id) => { noKeysHere(); const k = store.getKey(String(id)); if (!k) throw new Error('No key saved for this AI.'); return k; });
  handle('providers:setTier', ({ id, tier }) => { const s = store.getSettings(); const p = s.providers.find((x) => x.id === id); if (!p) throw new Error('not found'); const t = aiKeysLib.cleanTier(tier); if (!t) throw new Error('bad tier'); p.tier = t; store.saveSettings(s); return t; });
  handle('aiFeatures:get', () => { const s = store.getSettings(); return { features: aiRoutingLib.normalizeFeatures(s.aiFeatures, s.providers), labels: aiRoutingLib.FEATURE_LABEL, policies: aiRoutingLib.POLICIES, limits: { perMinute: Number(s.aiLimits && s.aiLimits.perMinute) || 0 } }; });
  handle('aiFeatures:save', (patch) => {
    const s = store.getSettings(); const cur = aiRoutingLib.normalizeFeatures(s.aiFeatures, s.providers);
    for (const f of aiRoutingLib.FEATURES) if (patch && patch[f] && typeof patch[f] === 'object') cur[f] = { ...cur[f], ...patch[f] };
    s.aiFeatures = aiRoutingLib.normalizeFeatures(cur, s.providers);
    if (patch && patch.limits && typeof patch.limits === 'object') { const n = Math.floor(Number(patch.limits.perMinute)); s.aiLimits = { perMinute: n > 0 ? Math.min(600, n) : 0 }; }
    store.saveSettings(s); return { features: s.aiFeatures };
  });
  handle('providers:delete', (id) => { const s = store.getSettings(); s.providers = s.providers.filter((p) => p.id !== id); if (s.activeProviderId === id) s.activeProviderId = null; store.saveSettings(s); store.setKey(id, null); router().reset(id); router().config(); }); // the next AI in the backup list takes over
  // "Use this AI" = move it to the top of the backup list (and turn it on)
  handle('providers:setActive', (id) => { const s = store.getSettings(); if (!id) { const c = router().config(); router().saveConfig({ off: c.order }); return; } if (!s.providers.some((p) => p.id === id)) throw new Error('not found'); router().moveToTop(id); }); // "No AI" switches every AI off (keys stay saved)
  // ---- v0.7.3 AI backup list ----
  handle('aiBackup:status', () => router().status());
  handle('aiBackup:save', (patch) => router().saveConfig({ order: Array.isArray(patch && patch.order) ? patch.order : undefined, off: Array.isArray(patch && patch.off) ? patch.off : undefined, spread: patch && 'spread' in patch ? !!patch.spread : undefined, adaptive: patch?.adaptive, tokenCaps: patch?.tokenCaps }));
  handle('aiBackup:toggle', ({ id, on }) => router().setEnabled(String(id), !!on));
  handle('aiBackup:move', ({ id, delta }) => router().move(String(id), Math.sign(Number(delta) || 0)));
  handle('aiBackup:testAll', async () => {
    const st = router().status(); const results = [];
    await Promise.all(st.rows.filter((row) => row.enabled).map(async (row) => {
      const p = store.getSettings().providers.find((x) => x.id === row.id); if (!p) return;
      const r = await testProvider(p); results.push({ id: p.id, ok: r.ok, message: r.message });
    }));
    return { ...router().status(), results };
  });
  handle('providers:listModels', async ({ provider, apiKey }) => {
    const key = apiKey && apiKey !== '__keep__' ? apiKey : (provider.id ? store.getKey(provider.id) : null);
    return providers.listModels(provider, key);
  });
  handle('providers:test', async (id) => {
    const p = store.getSettings().providers.find((x) => x.id === id); if (!p) throw new Error('not found');
    const t0 = Date.now();
    let r; try { r = await providers.chat(p, store.getKey(p.id), [{ role: 'user', content: 'Reply with the single word: OK' }], { maxTokens: 10, timeoutMs: 60000, usageFeature: 'provider-test' }); } catch (e) { router().markFailure(p, e); throw e; }
    router().markOk(p.id);
    return { ok: true, ms: Date.now() - t0, reply: r.text.slice(0, 100) };
  });
  handle('detect:run', () => detectLocalAI());

  // ---- v0.7.2 Connect AI: plain-language test, hardware-based local model recommendation, Ollama pull ----
  handle('ai:tiles', () => aiConnect.TILES);
  handle('providers:testPlain', async (id) => {
    const p = store.getSettings().providers.find((x) => x.id === id); if (!p) throw new Error('not found');
    return testProvider(p);
  });
  handle('ai:localInfo', async (options) => {
    const fake = SMOKE ? (global.__localAiFake || (global.__localAiFake = localAi.smokeFakes())) : null;
    const [hardware, ollama] = await Promise.all([fake ? fake.hardware() : localAi.detectHardware(), localAi.ollamaStatus(fake ? fake.fetchImpl : fetch)]);
    let installed = ollama.running;
    if (!installed && process.platform === 'win32') { try { installed = (await detectLocalAI()).found.some((f) => f.presetId === 'ollama'); } catch { /* ignore */ } }
    const freeGB = options?.agent === true ? (fake ? 32 : await localAi.modelDriveFreeGB()) : null;
    const agentModels = options?.agent === true ? await localAi.agentModels(fake ? async () => ({ ok: true }) : fetch, hardware, ollama, freeGB) : null;
    return { hardware, recommendation: aiConnect.recommendLocal(hardware), ollama: { ...ollama, installed }, downloadUrl: aiConnect.OLLAMA_DOWNLOAD, freeGB, agentModels };
  });
  let pullCtrl = null;
  handle('ai:pull', async (model, options) => {
    if (!aiConnect.validModelName(model)) throw new Error('Invalid model name');
    if (pullCtrl) throw new Error('A download is already running');
    const fake = SMOKE ? (global.__localAiFake || (global.__localAiFake = localAi.smokeFakes())) : null;
    pullCtrl = new AbortController();
    try {
      const fetchOllama = fake ? fake.fetchImpl : fetch;
      const status = options?.useInstalled === true ? await localAi.ollamaStatus(fetchOllama) : null;
      if (status && !localAi.hasModel(status.models, model)) throw new Error('This model is no longer installed. Recheck Ollama.');
      if (!status) await localAi.pullModel(fetchOllama, model, { signal: pullCtrl.signal, onProgress: (pr) => send('ai:pullProgress', { model, ...pr }) });
      const s = store.getSettings();
      let prov = s.providers.find((x) => x.presetId === 'ollama' && x.baseUrl === localAi.OLLAMA);
      if (prov) prov.model = model; else { prov = { id: `p${Date.now()}`, presetId: 'ollama', name: 'Ollama (this PC)', type: 'ollama', baseUrl: localAi.OLLAMA, model, deployment: '', apiVersion: '', jsonMode: false }; s.providers.push(prov); }
      s.activeProviderId = prov.id; store.saveSettings(s); router().markOk(prov.id); router().moveToTop(prov.id); // "Install & use" = put it first in the backup list
      send('ai:pullProgress', { model, status: 'success', pct: 100, done: true });
      return { ok: true, provider: { ...prov, hasKey: false } };
    } catch (e) {
      const msg = pullCtrl && pullCtrl.signal.aborted ? 'Download cancelled' : aiConnect.explainError(e, { presetId: 'ollama' });
      send('ai:pullProgress', { model, status: 'error', error: msg, done: true });
      return { ok: false, message: msg };
    } finally { pullCtrl = null; }
  });
  handle('ai:pullCancel', () => { if (pullCtrl) pullCtrl.abort(); return true; });

  handle('profile:schema', () => profileSchema.GROUPS);
  handle('profile:get', () => store.getProfile());
  handle('profile:save', (p) => { const clean = {}; for (const k of profileSchema.KEYS) if (p[k] != null) clean[k] = String(p[k]).slice(0, 2000); store.saveProfile(clean); return true; });
  handle('profile:delete', () => store.deleteProfile());

  handle('kb:stats', () => kb.stats());
  handle('kb:search', (q) => kb.search(q, 10));
  handle('kb:guides', () => [...kb.guides.values()].map((g) => ({ key: g.key, title: g.title, overview: g.overview, sources: kb.officialSources(g.key) })));

  handle('agent:scan', async (o) => {
    // the automatic "page with a form loaded" scan never runs on the US visa portals; the user can still press Scan / Fill form
    if (o && o.auto) { const t = activeTab(); if (!t || visaSites.isProtectedVisaHost(t.view.webContents.getURL())) return { skipped: true, fields: 0, buttons: [] }; }
    const p = await scan(); return { url: p.url, title: p.title, guide: p.guide, domain: p.domain, hasCaptcha: p.hasCaptcha, fields: p.fields.length, buttons: p.buttons }; });
  handle('agent:plan', (o) => plan(o));
  handle('agent:fill', async (items) => { const r = await fill(items); cap.afterFill(); return r; });
  handle('agent:clear', async () => { const t = activeTab(); if (t) await bridge.clearHighlights(t.view.webContents); });
  handle('agent:click', ({ bid, confirmed }) => click(bid, confirmed));
  handle('agent:focus', async (fid) => { const t = activeTab(); if (t) await bridge.focusField(t.view.webContents, fid); });
  handle('help:guide', ({ query, previousId, previousStep } = {}) => query == null ? jivHelp.guideDirectory() : jivHelp.findGuide(query, previousId, previousStep));
  handle('chat:send', (o) => chatSend(o));
  // chat order tickets: only the dock renderer (sender-checked) with a real click (isTrusted + recent input event on win)
  handle('trading:chatConfirm', (o) => trading.dock.confirm({ id: o && o.id, nonce: o && o.nonce, isTrusted: !!(o && o.isTrusted), parent: win }));
  handle('trading:chatCancel', (o) => trading.dock.cancel({ id: o && o.id }));
  handle('research:run', () => runStartupResearch(true));
  handle('open:external', (url) => { if (TOR) return; if (/^https:\/\//.test(url)) shell.openExternal(url); });

  // files (chat attachments)
  const fileProgress = (token, name) => (p) => send('files:progress', { token: String(token || name || '').slice(0, 80), name, ...p });
  handle('files:ingest', ({ name, bytes, token }) => files.ingest({ name, bytes }, fileProgress(token, name)));
  handle('files:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Attach files', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Documents', extensions: ['pdf', 'docx', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'txt', 'md', 'csv', 'json', 'yaml', 'yml'] }, { name: 'All files', extensions: ['*'] }] });
    if (r.canceled) return [];
    const out = [];
    for (const fp of r.filePaths.slice(0, 10)) { try { out.push(await files.ingest({ name: path.basename(fp), bytes: fs.readFileSync(fp), filePath: fp }, fileProgress('pick:' + path.basename(fp), path.basename(fp)))); } catch (e) { out.push({ name: path.basename(fp), error: e.message }); } }
    return out;
  });
  handle('pageExport:scan', captureForExport);
  handle('pageExport:use', ({ id, format }) => {
    if (!pageCapture || pageCapture.id !== id) throw new Error('Scan the page again.');
    const page = pageCapture;
    return format === 'chat' ? files.attachPage(page.title, pageExport.plainText(page)) : exportPageCapture(page, format);
  });
  handle('files:list', () => files.list());
  handle('files:remove', (id) => files.remove(id));
  // import / self-collection
  handle('import:propose', (o) => proposeImport(o));
  handle('profile:merge', (values) => mergeProfile(values));
  handle('interview:next', (o) => interviewNext(o));
  handle('interview:answer', ({ key, text }) => { if (!profileSchema.KEYS.includes(key)) throw new Error('bad key'); return importer.answerFor(key, text); });
  // updates
  handle('update:status', () => updater.status());
  handle('update:check', () => updater.check());
  handle('update:download', () => updater.download());
  handle('update:install', () => updater.installDownloaded());
  handle('update:verifyFile', (o) => updater.verifyFile({ userChecksum: o && o.checksum, filePath: SMOKE && o && o.filePath ? o.filePath : undefined }));
  handle('update:installFile', (token) => updater.installFile(token));
  // checklist / reminders / alerts
  handle('checklist:get', (o) => checklistGet(o));
  handle('checklist:tick', (o) => checklistTick(o));
  handle('reminders:list', () => store.getReminders());
  handle('reminders:add', (o) => { const r = reminders.newReminder(o); const all = store.getReminders(); all.push(r); store.saveReminders(all); checkAlerts(false); return r; });
  handle('reminders:remove', (id) => { store.saveReminders(store.getReminders().filter((r) => r.id !== id)); checkAlerts(false); return true; });
  handle('reminders:toggle', (id) => { const all = store.getReminders(); const r = all.find((x) => x.id === id); if (r) r.done = !r.done; store.saveReminders(all); checkAlerts(false); return true; });
  handle('alerts:get', () => checkAlerts(false));
  handle('templates:count', () => Object.keys(store.getTemplates()).length);
  handle('templates:clear', () => { store.saveTemplates({}); return true; });
  handle('app:info', () => ({ name: 'Jiv Browser', version: app.getVersion(), migrated, userData: app.getPath('userData'), platform: process.platform }));
}

// ---------------- download tray / keep-awake helpers ----------------
function syncDownloadTray() {
  const cfg = downloadPowerPolicy.sanitize((bset().downloadPower) || {}, downloadPowerPolicy.defaults());
  if (!downloadTray) {
    downloadTray = createDownloadTray({
      Tray, nativeImage,
      getIconPath: () => branding.iconPath && branding.iconPath(),
      getActiveCount: () => (downloads ? downloads.active() : 0),
      onShow: () => { if (!win) return; win.show(); if (win.isMinimized()) win.restore(); win.focus(); },
      onQuit: () => { isQuiting = true; app.quit(); },
    });
  }
  // Incognito never stays in the tray
  downloadTray.setEnabled(!!cfg.continueInTray && !INCOGNITO);
}

function gestureConfigFor(wc) {
  const g = gesturesLib.sanitizeConfig(bset().mouseGestures, gesturesLib.defaults());
  const url = wc && !wc.isDestroyed() ? wc.getURL() : '';
  const allowed = gesturesLib.pageAllowsGestures(url, {
    enabled: (g.enabled || !!(g.rocker && g.rocker.enabled)) && !INCOGNITO,
    isProtectedVisaHost: (u) => visaSites.isProtectedVisaHost(u),
    isNoActHost: (u) => gacctLib.isNoActHost(u),
    isChallengeUrl: (u) => { try { return !!(botBlock && botBlock.isChallengeUrl && botBlock.isChallengeUrl(u)); } catch { return false; } },
  });
  return { ...g, allowed, swipe: swipeConfigFor(wc) };
}

/** Two-finger touchpad swipe: on by default, separate from the (off by default) right-drag gestures, same blocklist. */
function swipeConfigFor(wc) {
  const s = swipeLib.sanitizeConfig(bset().touchpadSwipe);
  const url = wc && !wc.isDestroyed() ? wc.getURL() : '';
  const allowed = gesturesLib.pageAllowsGestures(url, {
    enabled: s.enabled,
    isProtectedVisaHost: (u) => visaSites.isProtectedVisaHost(u),
    isNoActHost: (u) => gacctLib.isNoActHost(u),
    isChallengeUrl: (u) => { try { return !!(botBlock && botBlock.isChallengeUrl && botBlock.isChallengeUrl(u)); } catch { return false; } },
  });
  return { enabled: s.enabled, allowed, debug: process.env.JIV_DEBUG_SWIPE === '1' };
}

function runGestureAction(action, wc) {
  const a = gesturesLib.validateAction(action);
  if (!a) return false;
  const t = tabOfWc(wc);
  if (!t) return false;
  if (a === 'back') { if (wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack()) wc.goBack(); return true; }
  if (a === 'forward') { if (wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward()) wc.goForward(); return true; }
  if (a === 'reload') { wc.reload(); return true; }
  if (a === 'closeTab') { closeTab(t.id); return true; }
  // v0.14 extra gesture actions (all allowlisted in shared/gestures.js; none of them submits a form or touches a trade)
  if (a === 'newTab') { createTab(null, { afterId: t.id }); return true; }
  if (a === 'reopenTab') { reopenClosed(); return true; }
  if (a === 'nextTab' || a === 'prevTab') {
    const all = ordered(); const i = all.indexOf(t);
    if (all.length > 1) activate(all[(i + (a === 'nextTab' ? 1 : -1) + all.length) % all.length].id);
    return true;
  }
  if (a === 'duplicateTab') { const sn = snapshotTab(t); if (sn) createTab(null, { restore: sn, afterId: t.id, groupId: t.groupId }); return true; }
  if (a === 'stop') { wc.stop(); return true; }
  if (a === 'fullscreen') { if (win && !win.isDestroyed()) win.setFullScreen(!win.isFullScreen()); return true; }
  if (a === 'zoomIn') { zoom(1); return true; }
  if (a === 'zoomOut') { zoom(-1); return true; }
  if (a === 'downloads') { openInternal('downloads'); return true; }
  if (a === 'none') return true;
  // scrollTop / scrollBottom are executed in the page preload (no main privilege needed)
  return false;
}

// ---------------- window ----------------
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 900, minHeight: 600, title: TOR ? 'Jiv Browser (Tor)' : INCOGNITO ? 'Jiv Browser (Incognito)' : 'Jiv Browser', backgroundColor: TOR ? '#0b0712' : INCOGNITO ? '#07080a' : themeName() === 'hud' ? '#07080a' : themeName() === 'dark' ? '#202124' : '#f8fafd', show: true, autoHideMenuBar: true,
    icon: branding.iconPath(),
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'ui-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('before-input-event', (_e, input) => { if (input.type === 'keyDown' && input.key === 'Escape' && controlBridge?.status().enabled) controlBridge.stop(); });
  if (INCOGNITO) win.on('page-title-updated', (e) => e.preventDefault()); // keep "(Tor)" / "(Incognito)" in the window title
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('resize', layout);
  win.on('minimize', () => { if (controlBridge?.status().enabled) controlBridge.stop(); });
  win.on('hide', () => { if (controlBridge?.status().enabled) controlBridge.stop(); });
  win.on('enter-full-screen', () => send('fullscreen', { window: true }));
  win.on('leave-full-screen', () => send('fullscreen', { window: false, html: htmlFullscreen }));
  win.on('close', (e) => {
    if (controlBridge?.status().enabled) controlBridge.stop();
    saveSessionNow();
    const cfg = downloadPowerPolicy.sanitize((bset().downloadPower) || {}, downloadPowerPolicy.defaults());
    const act = downloadPowerPolicy.closeAction({ continueInTray: cfg.continueInTray && !INCOGNITO, isQuiting, hasTray: !!(downloadTray && downloadTray.get()) });
    if (act === 'hide') {
      e.preventDefault();
      win.hide();
      if (downloadTray) downloadTray.rebuild();
    }
  });
  win.webContents.once('did-finish-load', () => {
    if (splash) setTimeout(() => splash && splash.close(), SMOKE ? 1500 : 250);
    createMascot();
    send('browser:settings', publicBset()); send('theme', themeName());
    if (TOR) { torStart(); createTab(`jiv://tor${argvUrls(process.argv)[0] ? '?next=' + encodeURIComponent(argvUrls(process.argv)[0]) : ''}`); } else if (!SMOKE) startupTabs(argvUrls(process.argv));
    startup().catch((e) => send('notice', { level: 'warn', text: `Startup task failed: ${e.message}` }));
  });
}

async function startup() {
  const s = store.getSettings();
  send('startup', { migrated, version: app.getVersion(), needsResearchConsent: !TOR && !s.startupResearch.asked, profileEmpty: (() => { try { return !Object.keys(store.getProfile()).length; } catch { return false; } })(), locked: lock.status(), kb: kb.stats(), encryptionMode: store.encryptionMode, hasProvider: (() => { const a = activeProvider(); return !!a && (!INCOGNITO || providers.isLocalProvider(a)); })() });
  setTimeout(() => checkAlerts(true), 3000);
  if (SMOKE || TOR) return; // Tor windows: no update checks, AI detection or research requests
  setInterval(() => checkAlerts(true), 3600 * 1000);
  if (s.update.checkOnLaunch && updater.feedOptions()) setTimeout(() => updater.check({ silent: true }).catch(() => {}), 8000);
  if (s.startupDetect) detectLocalAI().then((d) => send('detect:done', d)).catch(() => {});
  if (aiMode.isAssisted()) runStartupResearch(false).catch((e) => send('notice', { level: 'warn', text: `Update check failed: ${e.message}` }));
}

/** Chrome "On startup": new tab page, continue where you left off, or specific pages; plus URLs passed on the command line. */
function startupTabs(urls = []) {
  const st = bset(); const last = data.lastSession;
  if (!INCOGNITO && st.startup.mode === 'continue' && last && last.tabs.length) {
    const gmap = new Map();
    for (const g of last.groups || []) gmap.set(g.id, restoreGroup(g));
    for (const s of last.tabs) createTab(null, { restore: s, pinned: s.pinned, muted: s.muted, groupId: gmap.get(s.groupId) || null, background: true });
    const all = ordered(); if (all.length) activate(all[Math.max(0, Math.min(all.length - 1, last.activeIndex || 0))].id);
  } else if (!INCOGNITO && st.startup.mode === 'pages' && st.startup.pages.length) {
    for (const u of st.startup.pages) createTab(u, { background: true });
    activate(ordered()[0].id);
  } else if (!INCOGNITO && last && last.tabs.some((x) => x.pinned)) {
    for (const s of last.tabs.filter((x) => x.pinned)) createTab(null, { restore: s, pinned: true, background: true }); // pinned tabs come back, like Chrome
  }
  for (const u of urls) createTab(u);
  if (!tabs.size) createTab('about:blank');
  else if (!activeTabId || !tabs.has(activeTabId)) activate(ordered()[ordered().length - 1].id);
}

function setupSession() {
  const ses = session.fromPartition(PARTITION);
  internal.registerProtocol(ses);
  policy = netPolicy.applyPolicy(ses, { getSettings: bset, data, incognito: INCOGNITO, smoke: SMOKE, onPermissionPrompt: permissionPrompt });
  if (TOR) torHardenSession(ses);
  downloads = createDownloads({
    data, getSettings: bset, incognito: INCOGNITO, dialog, win: () => win, clipboard, tor: TOR,
    engineRequest: require('./electronRequest').electronRequest(ses), // v0.14 Jiv download engine (same session: cookies, proxy, Tor)
    getDir: () => (SMOKE ? path.join(app.getPath('userData'), 'Downloads') : (bset().downloads.dir || app.getPath('downloads'))),
    verdict: (u) => safety.domainVerdict(u, kb.data),
    onChange: () => {
      const list = downloads.list();
      send('downloads:changed', { active: downloads.active(), items: list.slice(0, 6) });
      if (popup && popup.kind() === 'downloads') popup.update({ items: list });
      sendInternal('downloads', 'downloads:changed', list);
      if (downloadPower) downloadPower.sync();
      if (downloadTray) downloadTray.rebuild();
    },
    onStarted: (r) => send('downloads:started', r),
  });
  ses.on('will-download', (_e, _item, wc) => { const t = wc && tabOfWc(wc); if (t) t.downloadAt = Date.now(); });
  downloads.attach(ses);
  downloads.reconcile();
  sleeper = require('./sleepingTabs').createSleepingTabs({
    tabs, ordered, activeTabId: () => activeTabId, getConfig: () => sleepingLib.normalize(bset().sleepingTabs), wcOf, snapshotTab, createTab,
    ipcMain, isTabSender: (e) => isTabWc(e.sender) && e.senderFrame && e.senderFrame === e.sender.mainFrame, app, pushTabs,
  });
  if (!SMOKE) sleeper.start();
  // v0.14 Privacy Shield: filter lists (bundled first, offline; optional updates) + page IPC (fingerprint / cosmetic)
  if (!shield) {
    shieldLists = require('./shieldLists').createShieldLists({
      bundledDir: path.join(ROOT, 'assets', 'adblock'),
      storeDir: path.join(app.getPath('userData'), 'shield-lists'),
      // fetched through this window's session, so its proxy applies (updates never run in Tor or Incognito windows)
      fetchText: async (u) => { const r = await ses.fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); },
    });
    netPolicy.setShieldLists(shieldLists);
    shield = require('./shieldService').createShieldService({
      getSettings: bset, privateWindow: INCOGNITO || TOR, tor: TOR, data, lists: shieldLists, policy, isTab: isTabWc,
      isChallengeUrl: (u) => { try { return !!botBlock.isChallengeUrl(u); } catch { return false; } },
      isNoActHost: (u) => { try { return !!gacctLib.isNoActHost(u); } catch { return false; } },
      broadcast: () => { broadcastShield(true); pushTabs(); }, smoke: SMOKE,
      log: (m) => { if (SMOKE) try { console.log(m); } catch { /* ignore */ } },
    });
    shield.register(ipcMain);
    shield.start();
  }
  if (!downloadPower) {
    downloadPower = createDownloadPower({
      powerSaveBlocker, powerMonitor,
      getSettings: () => bset(),
      getDownloads: () => downloads.list(),
      log: (m) => { if (SMOKE) try { console.log(m); } catch { /* ignore */ } },
    });
    downloadPower.attachMonitor();
    // Bridge suspend/resume into the download manager for honest status + native resume attempts
    if (powerMonitor && typeof powerMonitor.on === 'function') {
      powerMonitor.on('suspend', () => { try { downloads.onSuspend(); } catch { /* ignore */ } });
      powerMonitor.on('resume', () => { try { downloads.onResume(); if (downloadPower) downloadPower.sync(); } catch { /* ignore */ } });
    }
  }
  downloadPower.sync();
  syncDownloadTray();
  passwords = createPasswords({ data, isTab: isTabWc, tabIdOf: (wc) => { const t = tabOfWc(wc); return t ? t.id : null; }, getSettings: bset, getProfile: () => { try { return store.getProfile(); } catch { return {}; } }, incognito: INCOGNITO, onPrompt: (tabId, p) => send('infobar', { tabId, kind: 'password', ...p }) });
  pwImport = createPwImport({ data });
  google = createGoogleAccount({ getSession: () => session.fromPartition(PARTITION), createTab: (u) => createTab(u, { afterId: activeTabId }), send, app, incognito: INCOGNITO });
  popup = createPopup({ win: () => win, send, onAction: popupAction });
  reader = createReader();
  if (bset().adblock) netPolicy.loadEngine();
  applyLiveSettings();
}

app.whenReady().then(async () => {
  if (!gotLock) { app.quit(); return; }
  if (!process.env.AIB_USERDATA) migrated = migrateLegacy(app.getPath('userData'), path.join(app.getPath('appData'), 'Visa AI Browser'));
  store = INCOGNITO ? new IncognitoStore(app.getPath('userData'), safeStorage) : new Store(app.getPath('userData'), safeStorage);
  data = new BrowserData(store, { ephemeral: INCOGNITO });
  tokenUsage = createTokenUsage(INCOGNITO ? {} : { load: () => store.readJson('ai-token-usage.json', []), save: (rows) => store.writeJson('ai-token-usage.json', rows) });
  providers.setUsageTracker(tokenUsage);
  if (!SMOKE && !INCOGNITO) { const s0 = store.getSettings(); if (!s0.aiMode) { s0.autoScanOnNavigate = false; s0.aiMode = aiModeLib.migrate(null); store.saveSettings(s0); } } // upgrade: start in Normal, no automatic page scans
  aiMode = aiModeLib.createAiMode({ load: () => (TOR ? { mode: 'normal' } : SMOKE ? { mode: 'assisted', consentAt: '2026-01-01T00:00:00.000Z' } : store.getSettings().aiMode), save: (m) => { if (SMOKE || TOR) return; const s = store.getSettings(); s.aiMode = m; store.saveSettings(s); } });
  aiMode.onNormal(() => onAiOff());
  if (TOR) { const set0 = aiMode.set; aiMode.set = (m, o) => { if (m === 'assisted') throw new Error('AI is not available in Tor windows. Use a normal window for Jiv’s AI features.'); return set0(m, o); }; }
  mascotState.aiMode = aiMode.get().mode;
  aiMode.onChange((m) => { if (controlBridge?.status().enabled) controlBridge.stop(); send('aimode:changed', m); setMascot({ aiMode: m.mode }); if (trading && trading.aiModeChanged) { try { trading.aiModeChanged(m); } catch { /* ignore */ } } });
  A = makeActions();
  if (!INCOGNITO) { try { for (const d of fs.readdirSync(os.tmpdir())) if (/^jiv-incognito-/.test(d)) { const p = path.join(os.tmpdir(), d); if (Date.now() - fs.statSync(p).mtimeMs > 12 * 3600e3) fs.rmSync(p, { recursive: true, force: true }); } } catch { /* ignore */ } }
  updater = new Updater({ getSettings: () => store.getSettings(), send, win: () => win });
  kb = KnowledgeBase.load(KB_FILE);
  Menu.setApplicationMenu(menus.appShortcuts(A)); // Chrome keyboard shortcuts (menu bar hidden)
  if (TOR) {
    try {
      await torLib.configureTorProxy([session.fromPartition(PARTITION), session.defaultSession], TOR_PORTS.socks);
    } catch {
      dialog.showErrorBox('Jiv Browser Tor window', 'The Tor proxy could not be configured. This Tor window will close.');
      app.quit();
      return;
    }
  }
  setupSession();
  files.configure({ langs: normLangs(store.getSettings().ocrLangs), cacheDir: app.getPath('userData'), rasterize });
  lock = createLock(store, (st) => { if (st.locked && controlBridge?.status().enabled) controlBridge.stop(); send('lock:status', st); pushMascot(); });
  lock.startTimer();
  if (!INCOGNITO && !SMOKE) {
    const browserControl = createControlBrowser({
      bridge, getWc: (id) => wcOf(tabs.get(id)), createTab: () => createTab('about:blank', { background: true }),
      focus: (id) => activate(id), close: (id) => closeTab(id), activeTab,
      pickFiles: async () => {
        if (!win || win.isDestroyed() || !win.isVisible() || store.locked) throw new Error('Browser window unavailable.');
        const result = await dialog.showOpenDialog(win, { title: 'Choose documents to share with this external control session',
          properties: ['openFile', 'multiSelections'], filters: [{ name: 'Application documents', extensions: require('./controlDocuments').EXTENSIONS }] });
        return result.canceled ? [] : result.filePaths;
      },
      capture: async (wc) => {
        let img = await wc.capturePage(); const size = img.getSize();
        if (size.width > 1280) img = img.resize({ width: 1280 });
        const bytes = img.toJPEG(75); if (!bytes.length || bytes.length > 3 * 1024 * 1024) throw new Error('Screenshot is unavailable or too large.');
        return bytes.toString('base64');
      },
      danger: (url) => externalGuard.siteVerdict(url, kb.data, store.getSettings()).level === 'lookalike',
      challenge: (id) => { const t = tabs.get(id); if (!t) return true; refreshChallenge(t); return challenges.paused(id); },
      approve: async (action, url, detail) => {
        if (!win || win.isDestroyed() || !win.isVisible() || store.locked || detail.length > 12000) return false;
        const r = await dialog.showMessageBox(win, { type: 'warning', title: 'JIV external control', message: action,
          detail: new URL(url).origin + '\n\n' + detail, buttons: ['Cancel', 'Allow once'], defaultId: 0, cancelId: 0 });
        return r.response === 1;
      },
    });
    let wasEnabled = false;
    controlBridge = createControlBridge({
      execute: browserControl.execute, onStop: browserControl.stop,
      allowed: () => !store.locked && !aiMode.isAssisted() && !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized(),
      onChange: (st) => {
        if (st.enabled !== wasEnabled) {
          wasEnabled = st.enabled;
          send('notice', { level: 'info', text: st.enabled ? 'External control enabled. Press Escape to stop.' : 'External control stopped.' });
          if (win && !win.isDestroyed()) win.setTitle(st.enabled ? 'Jiv Browser — External control active (Esc to stop)' : 'Jiv Browser');
        }
      },
    });
  }
  slotMon = createSlotMonitor({ isPaused: (tabId) => challenges.paused(tabId) || !(aiMode && aiMode.isAssisted()), store, win: () => win, getTab: (id) => tabs.get(id), activeTab, activateTab: (id) => activate(id), send: (ch, p) => { send(ch, p); if (ch === 'slots:found') setMascot({ state: 'needs-you', note: 'Slot found!' }); }, SMOKE });
  uploader = createUploader({ win: () => win, activeTab, getLastPage: () => lastPage, scan, files, smoke: SMOKE, audit: (e) => { try { store.appendAudit(e); send('audit:changed', null); } catch { /* ignore */ } } });
  cap = createCapture({ store, win: () => win, activeTab, scan, activeProvider, providers: aiProviders, SMOKE, send });
  trading = createTrading({ store, isPackaged: app.isPackaged, electron: { BrowserWindow, ipcMain, dialog, Notification, session, screen, globalShortcut, shell }, appMetrics: () => app.getAppMetrics(), providers: tradeProviders, activeProvider: () => activeProvider('trade'), aiAssisted: () => !!(aiMode && aiMode.isAssisted()), userData: app.getPath('userData'), SMOKE, openConnectAI: () => { send('menu:route', { route: 'connectAI' }); if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); win.webContents.focus(); } }, // smoke runs use a fixed in-session IST clock (Wed 14 Oct 2026 11:00 IST + elapsed) so paper orders and screenshots are deterministic
    ...(SMOKE ? { now: ((t0) => () => Date.parse('2026-10-14T05:30:00Z') + (Date.now() - t0))(Date.now()) } : {}), preload: path.join(__dirname, '..', 'preload', 'trading-preload.js'), html: path.join(__dirname, '..', 'renderer', 'trading', 'index.html'), icon: branding.iconPath() });
  global.__trading = trading;
  agentHost = createAgentHost({ trading, store, kb, providers: aiProviders, files, send, activeTab, createTab: (u) => { aiMode.assert('opening a tab for the agent'); return createTab(u); }, scan, plan, fill, click, allowed: () => aiMode.isAssisted() && !challenges.paused((activeTab() || {}).id), capture: cap, slots: slotMon, checklistGet,
    addReminder: (o) => { const r = reminders.newReminder(o); const all = store.getReminders(); all.push(r); store.saveReminders(all); checkAlerts(false); return r; },
    activeProvider, SMOKE, searchUrls: (q) => searchLib.agentSearchUrls(bset().search, q), onState: (st) => setMascot({ state: st.state, note: st.note }), autoApprove: SMOKE ? (kind, p) => (global.__smokeApprove ? global.__smokeApprove(kind, p) : true) : null });
  registerIpc();
  splash = branding.createSplash({ version: app.getVersion(), minMs: SMOKE ? 2500 : 1100 });
  if (SMOKE) splash.win.webContents.once('did-finish-load', () => setTimeout(() => { if (!splash.win.isDestroyed()) splash.win.webContents.capturePage().then((img) => { global.__splashPng = img.toPNG(); }).catch(() => {}); }, 1200));
  createWindow();
  if (trading && trading.dock && win) trading.dock.track(win.webContents);
  loadExtensions().catch(() => {});
  taskbarAnim = branding.createTaskbarAnimator(() => win);
  global.__taskbarAnim = taskbarAnim;
  if (store.getSettings().animatedTaskbarIcon) taskbarAnim.apply(true);
  if (process.env.JIV_CAPTURE_DIR && !app.isPackaged && !SMOKE) require('./captureUi').run({ win: () => win, openInternal, trading, app }).catch((e) => console.error('capture failed', e));
  if (SMOKE) require('./smoke').run({ win: () => win, createTab, scan, plan, fill, click, store, kb, activeTab, getLastPage: () => lastPage, app, files, updater, proposeImport, mergeProfile, interviewNext, checklistGet, chatSend, slotMon: () => slotMon, cap: () => cap, agentHost: () => agentHost, lock: () => lock, mascot: () => mascot, mascotState: () => mascotState, setMascot, activate, bridge, uploader: () => uploader,
    browser: { data: () => data, H: browserHandlers(), A: () => A, tabs, groups, ordered, tabInfo, closeTab, reopenClosed, moveTab, startFind, stopFind, findState, zoom, saveSessionNow, startupTabs, policy: () => policy, downloads: () => downloads, popup: () => popup, sbAllow: (h) => sbAllowed.add(h), bset, saveBset, omniboxSuggest, openInternal, pendingPerm, permissionPrompt, normalizeUrl, newGroupFor, INCOGNITO, PARTITION, google: () => google } });
});

app.on('window-all-closed', () => { if (isQuiting || !(downloadTray && downloadTray.get())) app.quit(); });
app.on('second-instance', (_e, argv) => { if (!win) return; if (win.isMinimized()) win.restore(); win.focus(); for (const u of argvUrls(argv)) createTab(u); });
app.on('before-quit', () => { isQuiting = true; if (controlBridge?.status().enabled) controlBridge.stop(); try { if (downloadPower) downloadPower.release(); } catch { /* ignore */ } try { if (downloadTray) downloadTray.destroy(); } catch { /* ignore */ } try { if (trading) trading.stop(); } catch { /* ignore */ } saveSessionNow(); try { downloads && downloads.shutdownEngines(); } catch { /* ignore */ } try { data && data.flush(); } catch { /* ignore */ } });
app.on('will-quit', () => { if (torMgr) torMgr.killNow(); files.clear(); files.shutdown(); try { globalShortcut.unregisterAll(); } catch { /* ignore */ } });
process.on('exit', () => { if (torMgr) torMgr.killNow(); if (incognitoTmp) { try { fs.rmSync(incognitoTmp, { recursive: true, force: true }); } catch { /* best effort; cleaned on next normal start */ } } });
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (e) => e.preventDefault());
});
// page-preload reports trusted user edits (debounced) → auto-record when capture is armed
ipcMain.on('aib:changed', (e) => { const wc = e.sender; const t = tabOfWc(wc); if (cap && t && aiMode && aiMode.isAssisted() && !challenges.paused(t.id) && !internal.isJiv(wc.getURL()) && !gacctLib.isNoActHost(wc.getURL())) cap.onChanged(wc); });
