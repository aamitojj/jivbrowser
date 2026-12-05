'use strict';
// v0.7.5: US visa sites flagged Jiv as a bot. Chromium-consistent identity (reduced UA, hint header order,
// Accept-Language from navigator.languages), no automatic scanning on the visa portals, and a plain-language
// "This site thinks you might be a bot" banner (never a bypass).
const test = require('node:test');
const assert = require('node:assert');
const UA = require('../../src/shared/uaHints');
const BB = require('../../src/shared/botBlock');
const VS = require('../../src/shared/visaSites');
const OB = require('../../src/main/openBrowser');
const { BrowserData } = require('../../src/main/browserData');
const os = require('os'); const fs = require('fs'); const path = require('path');

test('chromiumUA: reduced UA per platform, consistent with Sec-CH-UA and without product tokens', () => {
  const v = '156.0.8078.48';
  assert.strictEqual(UA.chromiumUA(v, 'win32'), 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
  assert.strictEqual(UA.chromiumUA(v, 'darwin'), 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36');
  assert.match(UA.chromiumUA(v, 'linux'), /\(X11; Linux x86_64\)/);
  for (const p of ['win32', 'darwin', 'linux']) {
    const ua = UA.chromiumUA(v, p);
    assert.deepStrictEqual(UA.uaProblems(ua, v), [], p);
    assert.ok(!/Electron|JivBrowser|jiv-browser|Google Chrome|Edg\//.test(ua), 'no extra product tokens and no Chrome brand claim');
    // the UA major version is the one Sec-CH-UA reports
    const major = /Chrome\/(\d+)\./.exec(ua)[1];
    assert.match(UA.hintHeaders({ fullVersion: v, platform: p })['sec-ch-ua'], new RegExp(`"Chromium";v="${major}"`));
  }
});

test('addHints: low-entropy hints come first (Chromium header order), existing headers kept in their order', () => {
  const out = UA.addHints({ 'Upgrade-Insecure-Requests': '1', 'User-Agent': 'x', Accept: '*/*', 'Accept-Language': 'en-US' }, 'https://a.example/', { fullVersion: '156.0.8078.48', platform: 'win32' });
  assert.deepStrictEqual(Object.keys(out), ['sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'Upgrade-Insecure-Requests', 'User-Agent', 'Accept', 'Accept-Language']);
  const kept = UA.addHints({ 'sec-ch-ua': 'engine', A: '1' }, 'https://a.example/', { fullVersion: '156.0.8078.48', platform: 'win32' });
  assert.strictEqual(kept['sec-ch-ua'], 'engine');
  assert.strictEqual(Object.keys(kept).filter((k) => k.toLowerCase() === 'sec-ch-ua').length, 1, 'never duplicated');
});

test('acceptLanguage: Chromium q-values from navigator.languages, invalid tags dropped', () => {
  assert.strictEqual(UA.acceptLanguage(['en-US', 'en']), 'en-US,en;q=0.9');
  assert.strictEqual(UA.acceptLanguage(['en-IN', 'en', 'hi-IN', 'hi']), 'en-IN,en;q=0.9,hi-IN;q=0.8,hi;q=0.7');
  assert.strictEqual(UA.acceptLanguage(['en-US', 'c', 'en-US']), 'en-US');
  assert.strictEqual(UA.acceptLanguage([]), '');
  assert.strictEqual(UA.acceptLanguage(['a;b', '"x"']), '');
});

test('visaSites: the protected US visa portals (and only those) are recognised', () => {
  for (const u of ['https://ceac.state.gov/genniv/', 'https://travel.state.gov/content/travel/en/us-visas.html', 'https://www.usvisascheduling.com/', 'https://ais.usvisa-info.com/en-in/niv/users/sign_in', 'https://www.ustraveldocs.com/in/', 'http://state.gov/']) assert.ok(VS.isProtectedVisaHost(u), u);
  for (const u of ['https://in.usembassy.gov/visas/', 'https://example.com/', 'https://state.gov.evil.example/', 'https://notstate.gov/', 'jiv://settings', 'file:///C:/x.html', '', 'https://usvisa-info.com.example.net/']) assert.ok(!VS.isProtectedVisaHost(u), u);
});

test('botBlock.detect: Cloudflare challenge, CloudFront/Akamai/Imperva blocks; normal pages are not flagged', () => {
  assert.deepStrictEqual(BB.detect({ status: 403, headers: { 'cf-mitigated': 'challenge', server: 'cloudflare' }, title: 'Just a moment...' }), { provider: 'Cloudflare', kind: 'challenge', status: 403 });
  assert.strictEqual(BB.detect({ status: 403, headers: { Server: 'cloudflare' }, title: 'Just a moment...' }).kind, 'challenge');
  assert.strictEqual(BB.detect({ status: 403, headers: { server: 'cloudflare' }, title: 'Attention Required! | Cloudflare' }).kind, 'block');
  assert.deepStrictEqual(BB.detect({ status: 403, headers: { 'x-amz-cf-id': 'abc', server: 'CloudFront' }, title: 'ERROR: The request could not be satisfied' }), { provider: 'AWS CloudFront', kind: 'block', status: 403 });
  assert.strictEqual(BB.detect({ status: 403, headers: { server: 'AkamaiGHost' }, title: 'Access Denied' }).provider, 'Akamai');
  assert.strictEqual(BB.detect({ status: 200, headers: { 'x-iinfo': '1-2-3' }, title: '' }), null, 'Imperva on a normal 200 page is fine');
  assert.strictEqual(BB.detect({ status: 403, headers: { 'X-Iinfo': '1-2-3' }, title: '' }).provider, 'Imperva');
  assert.strictEqual(BB.detect({ status: 429, headers: { server: 'cloudflare' }, title: 'x' }).kind, 'ratelimit');
  // normal pages served by the same CDNs
  assert.strictEqual(BB.detect({ status: 200, headers: { server: 'cloudflare', 'cf-ray': '1' }, title: 'Apply for a U.S. Visa' }), null);
  assert.strictEqual(BB.detect({ status: 404, headers: { server: 'cloudflare' }, title: '404: Page Not Found | Official U.S. Department of State Visa Appointment Service' }), null);
  assert.strictEqual(BB.detect({ status: 200, headers: {}, title: 'Access Denied' }), null, 'a page merely titled "Access Denied" with no provider/error is not flagged');
  assert.strictEqual(BB.detect({ status: 200, headers: { server: 'AkamaiGHost' }, title: 'Visas - U.S. Embassy & Consulates in India' }), null);
  assert.strictEqual(BB.detect({}), null);
});

test('botBlock.banner: plain language, reload / VPN / other browser, ad-blocker tip only when it is on, no bypass', () => {
  const b = BB.banner({ provider: 'Cloudflare', kind: 'challenge' }, { adblock: false, host: 'ceac.state.gov' });
  assert.match(b.title, /bot/i);
  assert.match(b.text, /ceac\.state\.gov uses Cloudflare/); assert.match(b.text, /Reload/i); assert.match(b.text, /VPN/); assert.match(b.text, /Chrome or Edge/);
  assert.match(b.text, /tick it yourself/); assert.ok(!/ad blocker/i.test(b.text));
  assert.match(BB.banner({ provider: null, kind: 'block' }, { adblock: true, extensions: true }).text, /ad blocker.*extensions/);
  assert.match(b.text, /does not try to get around/);
});

test('openBrowser: https only, prefers Chrome then Edge, falls back to the Windows Edge scheme / default browser', async () => {
  assert.strictEqual(OB.safeUrl('https://ceac.state.gov/genniv/'), 'https://ceac.state.gov/genniv/');
  for (const u of ['http://x.example/', 'file:///etc/passwd', 'javascript:alert(1)', 'jiv://settings', 'https://u:p@x.example/']) assert.strictEqual(OB.safeUrl(u), null, u);
  const env = { PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' };
  const ran = [];
  const run = (f, a) => { ran.push([f, a]); return { unref() {} }; };
  const edgeOnly = (f) => /msedge\.exe$/.test(f);
  let r = await OB.openInChromeOrEdge('https://ceac.state.gov/genniv/', { platform: 'win32', env, exists: edgeOnly, run });
  assert.deepStrictEqual(r, { ok: true, browser: 'Edge' }); assert.match(ran[0][0], /msedge\.exe$/); assert.deepStrictEqual(ran[0][1], ['https://ceac.state.gov/genniv/']);
  r = await OB.openInChromeOrEdge('https://ceac.state.gov/', { platform: 'win32', env, exists: () => true, run });
  assert.strictEqual(r.browser, 'Chrome');
  const opened = [];
  r = await OB.openInChromeOrEdge('https://ceac.state.gov/', { platform: 'win32', env, exists: () => false, run, shell: { openExternal: async (u) => opened.push(u) } });
  assert.deepStrictEqual(opened, ['microsoft-edge:https://ceac.state.gov/']); assert.ok(r.ok);
  r = await OB.openInChromeOrEdge('http://ceac.state.gov/', { platform: 'win32', env, exists: () => true, run });
  assert.strictEqual(r.ok, false);
});

test('site setting "ads" (ad blocker off for one site) is accepted and resettable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-bd-'));
  const store = { readJson: (n, d) => { try { return JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { return d; } }, writeJson: (n, v) => fs.writeFileSync(path.join(dir, n), JSON.stringify(v)) };
  const bd = new BrowserData(store);
  bd.setPerm('https://ceac.state.gov', 'ads', 'allow');
  assert.strictEqual(bd.getPerm('https://ceac.state.gov', 'ads'), 'allow');
  bd.resetSite('https://ceac.state.gov');
  assert.strictEqual(bd.getPerm('https://ceac.state.gov', 'ads'), null);
});

// ---- Cloudflare "Verify you are human" loop (Turnstile): Jiv must leave the check frame alone ----
function fakeSession() {
  const L = {};
  const noop = () => {};
  const webRequest = new Proxy({}, { get: (_, k) => (filter, fn) => { L[k] = fn || filter; } });
  const ses = new Proxy({ webRequest, getUserAgent: () => '', setUserAgent(u, al) { this.ua = u; this.al = al; } }, { get: (t, k) => (k in t ? t[k] : noop) });
  return { ses, L };
}
const run = (fn, d) => new Promise((res) => fn(d, res));

test('botBlock: challenge frames and Cloudflare challenge endpoints are recognised (and look-alikes are not)', () => {
  assert.ok(BB.isChallengeUrl('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x/0x4AAA/auto/'));
  assert.ok(BB.isChallengeUrl('https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html'));
  assert.ok(BB.isChallengeUrl('https://www.google.com/recaptcha/api2/anchor?k=x'));
  assert.ok(!BB.isChallengeUrl('https://www.google.com/search?q=recaptcha'));
  assert.ok(!BB.isChallengeUrl('https://challenges.cloudflare.com.evil.example/'));
  assert.ok(!BB.isChallengeUrl('jiv://settings'));
  assert.ok(BB.adblockExempt('https://ceac.state.gov/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=1'));
  assert.ok(BB.adblockExempt('https://ceac.state.gov/cdn-cgi/challenge-platform/h/b/pat/abc'));
  assert.ok(!BB.adblockExempt('https://ceac.state.gov/cdn-cgi/rum?'), 'Cloudflare analytics beacon is not exempt');
});

test('netPolicy: with "Block third-party cookies", the Turnstile frame keeps its cookies (incl. SameSite=None; Secure Set-Cookie); trackers do not', async () => {
  if (!process.versions.chrome) process.versions.chrome = '156.0.8078.48';
  const { applyPolicy } = require('../../src/main/netPolicy');
  const { ses, L } = fakeSession();
  applyPolicy(ses, { getSettings: () => ({ cookies: 'block3p' }), data: { httpAllowed: () => false, getPerm: () => null }, incognito: false });
  const wc = { id: 7, getURL: () => 'https://ceac.state.gov/genniv/' };
  const cf = 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x/';
  let r = await run(L.onBeforeSendHeaders, { url: cf, resourceType: 'subFrame', webContents: wc, requestHeaders: { Cookie: '__cf_bm=1' } });
  assert.strictEqual(r.requestHeaders.Cookie, '__cf_bm=1', 'challenge frame cookies are sent');
  const setc = ['cf_chl_rc_ni=1; Path=/; SameSite=None; Secure; Partitioned'];
  r = await run(L.onHeadersReceived, { url: cf, resourceType: 'subFrame', webContents: wc, responseHeaders: { 'Set-Cookie': setc } });
  assert.ok(!r.responseHeaders, 'Set-Cookie from the challenge frame is left untouched');
  // a sub-request made by the challenge frame (frame URL is the challenge host)
  r = await run(L.onBeforeSendHeaders, { url: 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/flow/ov1/x', resourceType: 'xhr', webContents: wc, frame: { url: cf }, requestHeaders: { Cookie: 'a=1' } });
  assert.strictEqual(r.requestHeaders.Cookie, 'a=1');
  // the site's own cf_clearance (first party) is of course kept
  r = await run(L.onBeforeSendHeaders, { url: 'https://ceac.state.gov/genniv/', resourceType: 'mainFrame', webContents: wc, requestHeaders: { Cookie: 'cf_clearance=x' } });
  assert.strictEqual(r.requestHeaders.Cookie, 'cf_clearance=x');
  // ordinary third-party cookies are still blocked
  r = await run(L.onBeforeSendHeaders, { url: 'https://tracker.example/p', resourceType: 'subFrame', webContents: wc, requestHeaders: { Cookie: 't=1' } });
  assert.ok(!r.requestHeaders.Cookie);
  r = await run(L.onHeadersReceived, { url: 'https://tracker.example/p', resourceType: 'subFrame', webContents: wc, responseHeaders: { 'Set-Cookie': ['t=1; SameSite=None; Secure'], 'content-type': ['text/html'] } });
  assert.ok(r.responseHeaders && !('Set-Cookie' in r.responseHeaders));
});

test('netPolicy: the ad/tracker blocker never blocks or rewrites challenge frames or /cdn-cgi/challenge-platform', async () => {
  if (!process.versions.chrome) process.versions.chrome = '156.0.8078.48';
  const np = require('../../src/main/netPolicy');
  if (!np.loadEngine()) return; // no filter list bundled in this checkout
  const { ses, L } = fakeSession();
  np.applyPolicy(ses, { getSettings: () => ({ adblock: true, cookies: 'allow' }), data: { httpAllowed: () => false, getPerm: () => null }, incognito: false });
  const wc = { id: 8, getURL: () => 'https://ceac.state.gov/genniv/' };
  const req = (url, resourceType) => run(L.onBeforeRequest, { url, resourceType, webContents: wc, referrer: 'https://ceac.state.gov/genniv/' });
  for (const [u, t] of [['https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', 'script'], ['https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/', 'subFrame'], ['https://ceac.state.gov/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1?ray=1', 'script'], ['https://ceac.state.gov/cdn-cgi/challenge-platform/h/b/pat/x', 'xhr']]) {
    const r = await req(u, t);
    assert.ok(!r.cancel && !r.redirectURL, `${u} must not be blocked or rewritten`);
  }
  const blocked = await req('https://ceac.state.gov/cdn-cgi/rum?', 'xhr');
  assert.strictEqual(blocked.cancel, true, 'the blocker is otherwise live (Cloudflare analytics beacon still blocked)');
});

test('uaHints: languageList is a plain list for Chromium (it adds q-values itself; no doubled ";q=")', () => {
  assert.strictEqual(UA.languageList(['en-IN', 'en', 'hi', 'en']), 'en-IN,en,hi');
  assert.strictEqual(UA.languageList(['x;q=1']), '');
});

test('preload: the page script does nothing inside human-verification frames; the bridge never messages them', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/preload/page-preload.js'), 'utf8');
  const i = src.indexOf('if (IS_CHALLENGE_FRAME) return;');
  assert.ok(i > 0 && i < src.indexOf('ipcRenderer.on(') && i < src.indexOf('addEventListener('), 'early return before any listener');
  assert.match(src, /challenges\.cloudflare\.com/);
  const br = fs.readFileSync(path.join(__dirname, '../../src/main/bridge.js'), 'utf8');
  assert.match(br, /isChallengeUrl/);
  assert.match(fs.readFileSync(path.join(__dirname, '../../src/main/main.js'), 'utf8'), /app\.userAgentFallback = netPolicy\.chromeUA\(\)/);
});
