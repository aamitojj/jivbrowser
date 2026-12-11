'use strict';
// v0.14.0: Privacy Shield wiring (page IPC, fingerprint + cosmetic config, filter list lifecycle) and the Settings
// screens for Privacy Shield, the Jiv download engine, sleeping tabs and mouse / rocker gestures.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const shieldLib = require('../../src/shared/privacyShield');
const sleeping = require('../../src/shared/sleepingTabs');
const BS = require('../../src/shared/browserSettings');
const gestures = require('../../src/shared/gestures');
const { createShieldService } = require('../../src/main/shieldService');
const { createShieldLists } = require('../../src/main/shieldLists');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function fakeData() {
  const perms = {};
  return {
    perms,
    getPerm: (o, k) => (perms[o] || {})[k] || null,
    setPerm: (o, k, v) => { perms[o] = perms[o] || {}; if (v === 'allow' || v === 'block') perms[o][k] = v; else delete perms[o][k]; if (!Object.keys(perms[o]).length) delete perms[o]; },
    listSites: () => ({ perms }),
  };
}
function fakeIpc() {
  const on = new Map(); const handle = new Map();
  return { on: (ch, fn) => on.set(ch, fn), handle: (ch, fn) => handle.set(ch, fn), _on: on, _handle: handle };
}
function service(over = {}) {
  let settings = BS.merge({}, over.settings || {});
  const data = over.data || fakeData();
  const stats = new Map();
  const policy = {
    cosmeticCss: (url, o) => { policy.calls.push({ url, ...o }); return '.ad{display:none!important}'; }, calls: [],
    bumpStat: (wc, k) => { const s = stats.get(wc.id) || {}; s[k] = (s[k] || 0) + 1; stats.set(wc.id, s); },
    stats: (id) => stats.get(id) || { ads: 0 },
  };
  let broadcasts = 0;
  const svc = createShieldService({
    getSettings: () => settings, privateWindow: !!over.privateWindow, tor: !!over.tor, data, lists: over.lists || null, policy,
    isTab: (wc) => !!(wc && wc.isTab), broadcast: () => { broadcasts++; }, smoke: !!over.smoke,
    isNoActHost: (u) => /accounts\.google\.com/.test(u), isChallengeUrl: (u) => /challenges\.cloudflare\.com/.test(u),
    setTimer: over.setTimer || setTimeout, setRepeat: over.setRepeat || setInterval,
  });
  return { svc, data, policy, stats, set: (p) => { settings = BS.merge(settings, p); }, broadcasts: () => broadcasts };
}

// ---------------- shared settings ----------------
test('v014 shield settings: new sub-toggles default on, list updates opt-in, and they gate Strict protections', () => {
  const s = shieldLib.normalize();
  assert.deepStrictEqual([s.thirdPartyCookies, s.stripTrackers, s.autoUpdateLists], [true, true, false]);
  const strict = (p) => shieldLib.effective({ privacyShield: shieldLib.normalize({}, { level: 'strict', ...p }) });
  assert.ok(strict({}).blockThirdPartyCookies && strict({}).stripTracking && strict({}).unwrapRedirects && strict({}).fingerprint);
  assert.strictEqual(strict({ thirdPartyCookies: false }).blockThirdPartyCookies, false);
  const noStrip = strict({ stripTrackers: false });
  assert.strictEqual(noStrip.stripTracking, false); assert.strictEqual(noStrip.unwrapRedirects, false);
  assert.strictEqual(strict({ fingerprint: false }).fingerprint, false);
  // Standard never fingerprints or blocks cookies, even with the toggles on
  const std = shieldLib.effective({ privacyShield: shieldLib.normalize({}, { level: 'standard' }) });
  assert.strictEqual(std.fingerprint, false); assert.strictEqual(std.blockThirdPartyCookies, false); assert.strictEqual(std.unwrapRedirects, true);
  // private windows: Strict by default, whatever the normal level is
  assert.strictEqual(shieldLib.effective({ privacyShield: shieldLib.normalize({}, { level: 'off' }) }, { privateWindow: true }).level, 'strict');
});

test('v014 shield: originFor accepts typed sites, rejects credentials / non-web; exemptSites lists shield=allow only', () => {
  assert.strictEqual(shieldLib.originFor('example.com'), 'https://example.com');
  assert.strictEqual(shieldLib.originFor('http://a.example.org/x?y'), 'http://a.example.org');
  assert.strictEqual(shieldLib.originFor('javascript:alert(1)'), '');
  assert.strictEqual(shieldLib.originFor('https://u:p@x.com'), '');
  assert.strictEqual(shieldLib.originFor(''), '');
  const d = fakeData(); d.setPerm('https://b.com', 'shield', 'allow'); d.setPerm('https://a.com', 'shield', 'allow'); d.setPerm('https://c.com', 'ads', 'allow');
  assert.deepStrictEqual(shieldLib.exemptSites(d), ['https://a.com', 'https://b.com']);
});

test('v014 settings persistence: shield, engine, sleeping tabs and gestures survive save + reload and are sanitised', () => {
  let s = BS.merge({}, { privacyShield: { level: 'strict', fingerprint: false, autoUpdateLists: true, bogus: 1 } });
  s = BS.merge(s, { downloads: { ...s.downloads, segmentedEngine: false, engineConnections: 8, speedLimitKBps: 500, autoRetry: false } });
  s = BS.merge(s, { sleepingTabs: { enabled: false, minutes: 60, memorySaver: false, neverSleepSites: ['https://www.Chat.Example.com/x', 'bad', 'news.site.in', 'news.site.in'] } });
  s = BS.merge(s, { mouseGestures: { enabled: true, trail: false, map: { 'up-left': 'newTab', 'left-left': 'back', down: 'evil' }, rocker: { enabled: true, leftThenRight: 'nextTab', rightThenLeft: 'rm -rf' } } });
  const again = BS.merge(JSON.parse(JSON.stringify(s)), {});
  assert.strictEqual(again.privacyShield.level, 'strict'); assert.strictEqual(again.privacyShield.fingerprint, false); assert.strictEqual(again.privacyShield.autoUpdateLists, true);
  assert.ok(!('bogus' in again.privacyShield)); assert.strictEqual(again.privacyShield.levelExplicit, true);
  assert.deepStrictEqual([again.downloads.segmentedEngine, again.downloads.engineConnections, again.downloads.speedLimitKBps, again.downloads.autoRetry], [false, 8, 500, false]);
  assert.ok(again.downloads.schedule && 'categoryFolders' in again.downloads, 'v0.13 download settings kept');
  assert.deepStrictEqual(again.sleepingTabs, { enabled: false, minutes: 60, memorySaver: false, neverSleepSites: ['chat.example.com', 'news.site.in'] });
  assert.strictEqual(again.mouseGestures.enabled, true); assert.strictEqual(again.mouseGestures.trail, false);
  assert.strictEqual(again.mouseGestures.map['up-left'], 'newTab');
  assert.ok(!('left-left' in again.mouseGestures.map) || again.mouseGestures.map['left-left'] === 'back');
  assert.strictEqual(again.mouseGestures.map.down, 'scrollBottom', 'invalid action ignored, default kept');
  assert.deepStrictEqual(again.mouseGestures.rocker, { enabled: true, leftThenRight: 'nextTab', rightThenLeft: 'back' });
  // bad values fall back
  const bad = BS.merge({}, { downloads: { engineConnections: 3, speedLimitKBps: -5 }, sleepingTabs: { minutes: 7 } });
  assert.strictEqual(bad.downloads.engineConnections, 4); assert.strictEqual(bad.downloads.speedLimitKBps, 0); assert.strictEqual(bad.sleepingTabs.minutes, 30);
  // removing a custom gesture and restoring defaults
  const restored = BS.merge(again, { mouseGestures: { map: {} } });
  assert.deepStrictEqual(restored.mouseGestures.map, { ...gestures.DEFAULT_MAP });
});

test('v014 sleeping tabs: never-sleep sites (and subdomains) are protected; trading always is', () => {
  const cfg = sleeping.normalize({}, { neverSleepSites: ['slack.com'] });
  const t = (url) => ({ url, lastActive: 1, created: 1 });
  assert.strictEqual(sleeping.blockReason(t('https://app.slack.com/client'), cfg), 'never-sleep-site');
  assert.strictEqual(sleeping.blockReason(t('https://slack.com/'), cfg), 'never-sleep-site');
  assert.strictEqual(sleeping.blockReason(t('https://notslack.com/'), cfg), null);
  assert.strictEqual(sleeping.blockReason(t('https://kite.zerodha.com/'), sleeping.normalize()), 'trading');
  assert.strictEqual(sleeping.blockReason(t('jiv://settings/'), sleeping.normalize()), 'internal');
  assert.deepStrictEqual(sleeping.pickToSleep([{ id: 1, ...t('https://app.slack.com') }, { id: 2, ...t('https://example.com') }], cfg, { level: 'normal' }, 3600e3).map((x) => x.id), [2]);
});

// ---------------- page IPC: frame config / cosmetic / fingerprint attempts ----------------
test('v014 shield IPC: frame config follows the level, private windows and per-site exceptions', () => {
  const off = service();
  assert.strictEqual(off.svc.frameConfig('https://news.example.com/', 'https://news.example.com/').fingerprint, false);
  assert.strictEqual(off.svc.frameConfig('https://news.example.com/').cosmetic, false);
  const std = service({ settings: { privacyShield: { level: 'standard' } } });
  const c1 = std.svc.frameConfig('https://news.example.com/');
  assert.deepStrictEqual([c1.level, c1.fingerprint, c1.cosmetic], ['standard', false, true]);
  const strict = service({ settings: { privacyShield: { level: 'strict' } } });
  const c2 = strict.svc.frameConfig('https://ads.tracker.net/frame', 'https://news.example.com/');
  assert.strictEqual(c2.fingerprint, true); assert.strictEqual(c2.fingerprintLevel, 'strict');
  assert.ok(/^[0-9a-f]{32}$/.test(c2.seed)); assert.ok(/^__jiv_[0-9a-f]{12}$/.test(c2.mark)); assert.ok(/^jiv-[0-9a-f]{12}$/.test(c2.evt));
  assert.strictEqual(strict.svc.frameConfig('https://a.com/').seed, c2.seed, 'one seed per session');
  assert.notStrictEqual(service({ settings: { privacyShield: { level: 'strict' } } }).svc.frameConfig('https://a.com/').seed, c2.seed, 'new seed every start');
  // private window: strict even when normal windows are off
  const priv = service({ privateWindow: true });
  assert.strictEqual(priv.svc.frameConfig('https://a.com/').fingerprint, true);
  // site exception on the TOP site turns everything off, including in its third-party frames
  strict.svc.setSite('news.example.com', false);
  assert.strictEqual(strict.svc.frameConfig('https://ads.tracker.net/frame', 'https://news.example.com/').skip, 'site-off');
  assert.ok(strict.broadcasts() >= 1);
  strict.svc.setSite('https://news.example.com/page', true);
  assert.strictEqual(strict.svc.frameConfig('https://ads.tracker.net/frame', 'https://news.example.com/').fingerprint, true);
});

test('v014 shield IPC: never on Zerodha/Kite, Google sign-in, human checks or non-web pages', () => {
  const { svc } = service({ settings: { privacyShield: { level: 'strict' } } });
  assert.strictEqual(svc.frameConfig('https://kite.zerodha.com/dashboard').skip, 'trading');
  assert.strictEqual(svc.frameConfig('https://cdn.example.com/chart', 'https://kite.zerodha.com/').skip, 'trading');
  assert.strictEqual(svc.frameConfig('https://accounts.google.com/signin').skip, 'sign-in-or-check');
  assert.strictEqual(svc.frameConfig('https://challenges.cloudflare.com/x', 'https://shop.example/').skip, 'sign-in-or-check');
  assert.strictEqual(svc.frameConfig('jiv://settings/').skip, 'not-web');
  assert.strictEqual(svc.cosmetic('https://kite.zerodha.com/'), '');
});

test('v014 shield IPC: cosmetic CSS (site rules on Standard, generic on Strict), sender checks, fp attempts counted', () => {
  const std = service({ settings: { privacyShield: { level: 'standard' } } });
  assert.match(std.svc.cosmetic('https://news.example.com/'), /display:none/);
  assert.strictEqual(std.policy.calls[0].generic, false);
  const strict = service({ settings: { privacyShield: { level: 'strict' } } });
  strict.svc.cosmetic('https://news.example.com/'); assert.strictEqual(strict.policy.calls[0].generic, true);
  const nocos = service({ settings: { privacyShield: { level: 'strict', cosmetic: false } } });
  assert.strictEqual(nocos.svc.cosmetic('https://news.example.com/'), '');

  const ipc = fakeIpc(); strict.svc.register(ipc);
  for (const ch of ['shield:frameConfig', 'shield:cosmetic', 'shield:fpAttempt']) assert.ok(ipc._on.has(ch), ch);
  for (const ch of ['shield:frameConfig', 'shield:cosmetic']) assert.ok(ipc._handle.has(ch), ch + ' (invoke)');
  const tab = { id: 7, isTab: true, getURL: () => 'https://news.example.com/' };
  const frame = { url: 'https://ads.example.net/f', top: { url: 'https://news.example.com/' } };
  const e = { sender: tab, senderFrame: frame };
  ipc._on.get('shield:frameConfig')(e); assert.strictEqual(e.returnValue.fingerprint, true);
  const notTab = { sender: { id: 9, isTab: false, getURL: () => 'https://x.com/' }, senderFrame: frame };
  ipc._on.get('shield:frameConfig')(notTab); assert.strictEqual(notTab.returnValue, null, 'only tabs get a config');
  ipc._on.get('shield:cosmetic')(notTab); assert.strictEqual(notTab.returnValue, '');
  // the page-supplied URL is ignored: CSS is for the asking frame
  const e2 = { sender: tab, senderFrame: frame };
  ipc._on.get('shield:cosmetic')(e2, { url: 'https://other.site/' });
  assert.strictEqual(strict.policy.calls.at(-1).url, 'https://ads.example.net/f');
  // the top URL comes from the frame tree (mid-navigation the webContents URL is still the old page)
  const kiteFrame = { sender: { ...tab, getURL: () => 'https://old.example/' }, senderFrame: { url: 'https://kite.zerodha.com/', top: { url: 'https://kite.zerodha.com/' } } };
  ipc._on.get('shield:frameConfig')(kiteFrame); assert.strictEqual(kiteFrame.returnValue.skip, 'trading');
  ipc._on.get('shield:fpAttempt')({ sender: tab, senderFrame: frame }, 'canvas');
  ipc._on.get('shield:fpAttempt')({ sender: tab, senderFrame: frame }, 'webgl');
  ipc._on.get('shield:fpAttempt')(notTab, 'canvas');
  assert.strictEqual(strict.stats.get(7).fp, 2); assert.ok(!strict.stats.get(9));
});

test('v014 shield: site exceptions add / remove / clear, and bad input is refused', () => {
  const { svc, data } = service({ settings: { privacyShield: { level: 'standard' } } });
  svc.setSite('a.example', false); svc.setSite('https://b.example/x', false);
  assert.deepStrictEqual(svc.info().exceptions, ['https://a.example', 'https://b.example']);
  assert.strictEqual(svc.siteState('https://a.example/page').on, false);
  svc.setSite('a.example', true);
  assert.deepStrictEqual(svc.info().exceptions, ['https://b.example']);
  assert.throws(() => svc.setSite('javascript:1', false), /Enter a website/);
  svc.clearSites();
  assert.deepStrictEqual(svc.info().exceptions, []); assert.deepStrictEqual(data.perms, {});
});

// ---------------- filter lists lifecycle ----------------
test('v014 shield lists: bundled engine loads offline; failed updates keep the lists; reset goes back to bundled', async () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-shield-'));
  try {
    let fetched = 0;
    const lists = createShieldLists({ bundledDir: path.join(ROOT, 'assets', 'adblock'), storeDir: store, fetchText: async () => { fetched++; return 'not a list'; } });
    const eng = lists.load();
    assert.ok(eng && typeof eng.match === 'function', 'bundled engine');
    const i = lists.info();
    assert.strictEqual(i.available, true); assert.strictEqual(i.source, 'bundled'); assert.strictEqual(i.cosmetic, true);
    await assert.rejects(lists.update(), /unexpected response|not a filter list/);
    assert.strictEqual(fetched, 1); assert.strictEqual(lists.info().source, 'bundled');
    assert.ok(!fs.existsSync(path.join(store, 'engine.bin')), 'nothing written on failure');
    // a corrupt stored engine is ignored
    fs.writeFileSync(path.join(store, 'engine.bin'), 'garbage');
    const l2 = createShieldLists({ bundledDir: path.join(ROOT, 'assets', 'adblock'), storeDir: store, fetchText: async () => '' });
    assert.ok(l2.load()); assert.strictEqual(l2.info().source, 'bundled');
    assert.strictEqual(l2.resetToBundled().source, 'bundled');
    assert.ok(!fs.existsSync(path.join(store, 'engine.bin')));
    // due once the lists are older than 4 days
    const later = createShieldLists({ bundledDir: path.join(ROOT, 'assets', 'adblock'), storeDir: store, fetchText: async () => '', now: () => Date.now() + 30 * 864e5 });
    assert.strictEqual(later.updateDue(), true);
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('v014 shield service: updates refused in Tor / Incognito, recorded on success and failure', async () => {
  const okLists = { update: async () => ({ source: 'updated' }), info: () => ({ available: true, source: 'updated' }), updateDue: () => true, load: () => ({}), resetToBundled: () => ({ source: 'bundled' }) };
  await assert.rejects(service({ tor: true, privateWindow: true, lists: okLists }).svc.updateLists(), /Tor/);
  await assert.rejects(service({ privateWindow: true, lists: okLists }).svc.updateLists(), /Incognito/);
  assert.throws(() => service({ privateWindow: true, lists: okLists }).svc.resetLists(), /normal window/);
  const ok = service({ lists: okLists });
  await ok.svc.updateLists({ manual: true });
  assert.strictEqual(ok.svc.info().lastUpdate.ok, true); assert.ok(ok.broadcasts() >= 1);
  const bad = service({ lists: { ...okLists, update: async () => { throw new Error('offline'); } } });
  await assert.rejects(bad.svc.updateLists(), /offline/);
  assert.strictEqual(bad.svc.info().lastUpdate.ok, false); assert.match(bad.svc.info().lastUpdate.error, /offline/);
  assert.strictEqual(service({ privateWindow: true, lists: okLists }).svc.info().canUpdate, false);
});

test('v014 shield service: start() is non-blocking, schedules opt-in checks only, and does nothing in smoke runs', async () => {
  const mk = (settings, extra = {}) => {
    const timers = []; let updates = 0;
    const lists = { update: async () => { updates++; return {}; }, info: () => ({}), updateDue: () => true, load: () => ({}), resetToBundled: () => ({}) };
    const s = service({ settings, lists, setTimer: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; }, setRepeat: (fn, ms) => { timers.push({ fn, ms, repeat: true }); return { unref() {} }; }, ...extra });
    s.svc.start();
    return { timers, run: async () => { for (const t of timers) t.fn(); await new Promise((r) => setImmediate(r)); }, updates: () => updates, stop: () => s.svc.stop() };
  };
  const off = mk({});
  assert.ok(off.timers.length >= 2 && off.timers.every((t) => t.ms >= 1000), 'nothing runs synchronously at startup');
  assert.ok(off.timers.some((t) => t.repeat && t.ms === 6 * 3600e3));
  await off.run(); assert.strictEqual(off.updates(), 0, 'auto updates are opt-in');
  const on = mk({ privacyShield: { autoUpdateLists: true } });
  await on.run(); assert.ok(on.updates() >= 1, 'due + opted in: updates');
  const tor = mk({ privacyShield: { autoUpdateLists: true } }, { tor: true, privateWindow: true });
  await tor.run(); assert.strictEqual(tor.updates(), 0, 'never in Tor');
  const smoke = mk({ privacyShield: { autoUpdateLists: true } }, { smoke: true });
  assert.strictEqual(smoke.timers.length, 0);
  for (const x of [off, on, tor, smoke]) x.stop();
});

test('v014 netPolicy: blocked-count stats always have every counter (fp / unwrapped no longer NaN)', () => {
  const netPolicy = require('../../src/main/netPolicy');
  const noop = () => {};
  const ses = { setUserAgent: noop, setPermissionRequestHandler: noop, setPermissionCheckHandler: noop, webRequest: { onBeforeRequest: noop, onBeforeSendHeaders: noop, onHeadersReceived: noop } };
  const p = netPolicy.applyPolicy(ses, { getSettings: () => BS.merge({}, {}), data: fakeData(), incognito: false });
  const wc = { id: 42 };
  p.bumpStat(wc, 'fp'); p.bumpStat(wc, 'fp'); p.bumpStat(wc, 'unwrapped');
  assert.deepStrictEqual(p.stats(42), { ads: 0, cookies: 0, unwrapped: 1, fp: 2 });
});

// ---------------- wiring / UI hooks ----------------
test('v014 wiring: main registers the shield service, lists and handlers; UI channels are allow-listed', () => {
  const main = read('src/main/main.js');
  assert.match(main, /netPolicy\.setShieldLists\(shieldLists\)/);
  assert.match(main, /shield\.register\(ipcMain\)/);
  assert.match(main, /shield\.start\(\)/);
  assert.match(main, /privateWindow: INCOGNITO \|\| TOR, tor: TOR/);
  for (const ch of ['shield:info', 'shield:set', 'shield:updateLists', 'shield:resetLists', 'shield:siteAdd', 'shield:siteRemove', 'shield:siteClear', 'shield:siteToggle', 'sleep:status', 'sleep:wakeAll']) assert.ok(main.includes(`'${ch}':`), ch);
  assert.ok(main.includes("handle('shield:menu'"));
  const internal = require('../../src/main/internal');
  void internal;
  const allow = read('src/main/internal.js');
  assert.match(allow, /\|shield\|sleep\|/);
  const ui = read('src/preload/ui-preload.js');
  for (const ch of ['shield:menu', 'shield:info', 'shield:siteToggle', 'sleep:status', 'sleep:wakeAll']) assert.ok(ui.includes(`'${ch}'`), ch + ' in ui-preload');
  // the page preload asks for exactly the channels the service answers
  const pre = read('src/preload/page-preload.js');
  for (const ch of ['shield:frameConfig', 'shield:cosmetic', 'shield:fpAttempt']) assert.ok(pre.includes(`'${ch}'`), ch);
  const menus = read('src/main/menus.js');
  assert.match(menus, /Put tab to sleep now/); assert.match(menus, /Never put this tab to sleep/);
});

test('v014 Settings UI: Privacy Shield, Sleeping tabs, download engine and gesture editors are present', () => {
  const html = read('src/renderer/internal/settings.html');
  assert.match(html, /href="#shield" data-s="shield"/); assert.match(html, /href="#sleep" data-s="sleep"/); assert.match(html, /href="#gestures"/);
  const js = read('src/renderer/internal/settings.js');
  assert.match(js, /section\('shield', 'Privacy Shield'/); assert.match(js, /section\('sleep', 'Sleeping tabs'/);
  assert.match(js, /shieldSection\(\), sleepSection\(\)/);
  for (const k of ['fingerprint', 'cosmetic', 'thirdPartyCookies', 'stripTrackers', 'autoUpdateLists', 'privateLevel']) assert.ok(js.includes(`set({ ${k}:`), 'shield toggle ' + k);
  for (const ch of ['shield:info', 'shield:set', 'shield:updateLists', 'shield:resetLists', 'shield:siteAdd', 'shield:siteRemove', 'shield:siteClear', 'sleep:status', 'sleep:wakeAll']) assert.ok(js.includes(`api('${ch}'`), ch);
  for (const k of ['segmentedEngine', 'engineConnections', 'speedLimitKBps', 'autoRetry']) assert.ok(js.includes(`setD({ ${k}:`), 'engine ' + k);
  for (const k of ['enabled', 'minutes', 'memorySaver', 'neverSleepSites']) assert.ok(js.includes(`set({ ${k}:`), 'sleep ' + k);
  assert.match(js, /Zerodha \/ Kite and Jiv Trade/);
  assert.ok(js.includes('setG({ trail:')); assert.ok(js.includes('setG({ rocker:')); assert.ok(js.includes('setG({ map:'));
  assert.match(js, /ALIAS = \{[^}]*adblock: 'shield'/);
  // gesture actions offered in Settings are exactly the allow-listed ones
  const offered = [...js.matchAll(/\['(\w+)', '[^']+'\]/g)].map((m) => m[1]).filter((a) => gestures.ALLOWED_ACTIONS.includes(a));
  for (const a of gestures.ALLOWED_ACTIONS) assert.ok(offered.includes(a), 'action offered: ' + a);
  const br = read('src/renderer/browser.js');
  assert.match(br, /t\.sleeping \? ' sleeping'/); assert.match(br, /class: 'zz'/); assert.match(br, /inv\('shield:menu'/);
  assert.match(read('src/renderer/browser.css'), /\.tab\.sleeping/);
  assert.match(read('src/renderer/theme/hud.css'), /body\.hud \.tab\.sleeping/);
});

test('v014 gestures: Settings never let gestures act while typing / selecting (preload guards still in place)', () => {
  const pre = read('src/preload/page-preload.js');
  assert.match(pre, /hasTextSelection\(\)/);
  assert.ok(gestures.isEditableTarget && gestures.hasTextSelection);
});
