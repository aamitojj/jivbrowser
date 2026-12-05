'use strict';
/**
 * v0.7.4 smoke block: Settings → Google account (status by cookie presence, sign-out, block-page banner, the
 * ⋮ menu entry, Sec-CH-UA = navigator.userAgentData) and password CSV import (review with masked values,
 * keep/replace conflicts, save to the encrypted store, "Delete the CSV file"). Never contacts Google: the
 * signed-in cookie is a local fake and the block page is fed to the real detector through a stand-in tab.
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
const { session } = require('electron');
const gacct = require('../shared/googleAccount');
const guard = require('../shared/guard');
const uaHints = require('../shared/uaHints');
const visaSites = require('../shared/visaSites');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms, label) => Promise.race([p, sleep(ms).then(() => { console.log(`[smoke] note: ${label} took over ${ms} ms`); return null; })]);
function waitLoad(wc) { return new Promise((r) => { if (!wc.isLoading()) r(); else wc.once('did-finish-load', r); }); }
async function until(fn, ms = 8000, every = 150) { const end = Date.now() + ms; let v; while (Date.now() < end) { try { v = await fn(); } catch { v = null; } if (v) return v; await sleep(every); } return v; }
const baseUrl = () => { try { return new URL(process.env.AIB_SMOKE_URL).origin; } catch { return 'http://127.0.0.1'; } };

const SECRETS = { a: 'Smoke-Imp-Alpha-91!', b: 'Smoke "quoted", pw\nline2', c: 'Smoke-Conflict-NEW-55', same: 'Smoke-Same-Pw-12', old: 'Smoke-Old-Saved-33', d: 'Smoke-Delta-07' };
const CSV = '\ufeffname,url,username,password,note\r\n' +
  `mail.example,https://mail.example/login?x=1,ann@mail.example,${SECRETS.a},\r\n` +
  `shop.example,https://shop.example/account,"Lee, Sam","${SECRETS.b.replace(/"/g, '""')}","note, with comma"\r\n` +
  `bank.example,https://bank.example/signin,ravi,${SECRETS.c},\r\n` +
  `news.example,https://news.example/,ravi,${SECRETS.same},\r\n` +
  `forum.example,https://forum.example/,kai,${SECRETS.d},\r\n` +
  'app,android://Zx9@com.example.app/,ravi,android-only-pw,\r\n' +
  'ftp,ftp://files.example/,ravi,ftp-pw,\r\n';

async function runGooglePw(ctx, { step, shot, outDir, shotsDir }) {
  const B = ctx.browser; const H = B.H; const data = B.data(); const google = B.google && B.google();
  shotsDir = shotsDir || path.join(outDir, 'trading_screens'); fs.mkdirSync(shotsDir, { recursive: true });
  const copyShot = async (name) => { const c = await shot(name); const f = path.join(shotsDir, name); if (c) fs.copyFileSync(path.join(outDir, name), f); step(`screenshot ${name} saved`, fs.existsSync(f), { file: f }); };
  if (!google) { step('Google account module available', false); return; }
  const ses = session.fromPartition(B.PARTITION);

  // ---- honest Chromium identity: UA without Electron, Sec-CH-UA = navigator.userAgentData, no webdriver ----
  const t0 = ctx.createTab(`${baseUrl()}/browser.html`); await waitLoad(t0.view.webContents); await sleep(600);
  const uad = await t0.view.webContents.executeJavaScript('navigator.userAgentData.getHighEntropyValues(["fullVersionList"]).then((v) => ({ brands: navigator.userAgentData.brands, fullVersionList: v.fullVersionList, webdriver: navigator.webdriver, ua: navigator.userAgent }))', true);
  await until(() => B.policy().calibrated(), 4000);
  const hints = B.policy().hintsFor('https://accounts.google.com/', new Set(['sec-ch-ua-full-version-list']));
  const fmt = (l) => l.map((b) => `"${b.brand}";v="${b.version}"`).join(', ');
  step('Google sign-in: Sec-CH-UA headers equal navigator.userAgentData (brand Chromium, never "Google Chrome")', hints['sec-ch-ua'] === fmt(uad.brands) && hints['sec-ch-ua-full-version-list'] === fmt(uad.fullVersionList) && !/Google Chrome/.test(JSON.stringify(hints)), { hints, brands: uad.brands });
  const wantUA = uaHints.chromiumUA(process.versions.chrome, process.platform);
  step('Identity: UA is the standard reduced Chromium UA (Chrome/<major>.0.0.0, no Electron or JivBrowser token), navigator.webdriver is false', uad.ua === wantUA && !/Electron\/|jiv-?browser\//i.test(uad.ua) && uad.webdriver === false && uaHints.uaProblems(uad.ua, process.versions.chrome).length === 0, { ua: uad.ua, wantUA });
  const major = process.versions.chrome.split('.')[0];
  step('Identity: UA major version = Sec-CH-UA Chromium version = navigator.userAgentData', new RegExp(`Chrome/${major}\\.0\\.0\\.0`).test(uad.ua) && uad.brands.some((b) => b.brand === 'Chromium' && b.version === major) && new RegExp(`"Chromium";v="${major}"`).test(hints['sec-ch-ua']), { brands: uad.brands, h: hints['sec-ch-ua'] });
  // what actually goes on the wire (local echo): same UA, Accept-Language derived from navigator.languages
  const echo = await t0.view.webContents.executeJavaScript(`fetch('${baseUrl()}/echo', { cache: 'no-store' }).then((r) => r.json()).then((j) => ({ ...j, langs: [...navigator.languages] }))`, true).catch((e) => ({ error: String(e) }));
  const al = uaHints.acceptLanguage(echo.langs || []);
  step('Identity: request User-Agent equals navigator.userAgent; Accept-Language matches navigator.languages', echo.headers && echo.headers['user-agent'] === uad.ua && (!al || echo.headers['accept-language'] === al), { ua: echo.headers && echo.headers['user-agent'], al: echo.headers && echo.headers['accept-language'], want: al, langs: echo.langs });
  // nothing from Jiv is exposed to page scripts (all Jiv scripts live in isolated worlds)
  const globals = await t0.view.webContents.executeJavaScript("Object.getOwnPropertyNames(window).filter((k) => /^_*(jiv|aib)/i.test(k) || /^(electron|ipcRenderer|require|process|module|exports|Buffer|global|__dirname|__filename|_phantom|callPhantom|__nightmare|domAutomation|domAutomationController)$/.test(k) || /^(cdc_|\\$cdc_|__webdriver|__selenium|__driver|__fxdriver)/.test(k))").catch((e) => ['error ' + e]);
  step('Identity: no Jiv / Node / automation globals in the page main world', Array.isArray(globals) && globals.length === 0, globals);
  const ck = await H['google:checks']();
  step('Google sign-in: checks report no automation, no remote debugging, JS on, 3p cookies for accounts.google.com', ck.uaOk && !ck.automation && !ck.remoteDebugging && ck.javascript && ck.thirdPartyCookiesForGoogleSignIn, ck);
  ctx.closeTab ? ctx.closeTab(t0.id) : B.closeTab(t0.id);

  // ---- v0.7.5: "This site thinks you might be a bot" banner on a bot-protection block page (never a bypass) ----
  {
    const tb = ctx.createTab(`${baseUrl()}/botblock.html`); await waitLoad(tb.view.webContents);
    if (ctx.activate) ctx.activate(tb.id);
    const q = (js) => ctx.win().webContents.executeJavaScript(js, true);
    const txt = await until(() => q("(() => { const b = document.querySelector('.infobar.botblock'); return b ? b.innerText : ''; })()"), 6000);
    const btns = await q("[...document.querySelectorAll('.infobar.botblock button')].map((b) => b.textContent)").catch(() => []);
    step('Bot check: a 403 "Access Denied" block page shows the plain-language help banner (reload, VPN, other browser)', /think[s]? you might be a bot/i.test(txt || '') && /Reload/i.test(txt) && /VPN/.test(txt) && /Chrome or Edge/.test(txt) && /does not try to get around/.test(txt), txt);
    step('Bot check: banner buttons Reload and "Open this page in Chrome/Edge" (ad-blocker button only when the ad blocker is on)', btns.includes('Reload') && btns.includes('Open this page in Chrome/Edge') && (btns.includes('Turn off ad blocker for this site') === !!(B.bset ? B.bset().adblock : btns.includes('Turn off ad blocker for this site'))), btns);
    const geo = await q("(() => { const b = document.querySelector('.infobar.botblock'); const v = document.querySelector('#viewport'); if (!b || !v) return null; const r = b.getBoundingClientRect(); return { h: r.height, bottom: r.bottom, vpTop: v.getBoundingClientRect().top, tabs: document.querySelectorAll('.tab').length }; })()").catch(() => null);
    step('Bot check: the banner is visible above the page (the page view is moved down, not covering it)', !!geo && geo.h > 20 && geo.vpTop >= geo.bottom - 1, geo);
    try { ctx.win().webContents.invalidate(); } catch { /* ignore */ }
    await sleep(2000); await within(shot('v075_botblock_banner.png'), 8000, 'botblock screenshot');
    await within(tb.view.webContents.loadURL(`${baseUrl()}/browser.html`).catch(() => {}), 8000, 'reload to a normal page'); await sleep(600);
    const gone = await until(async () => !(await q("!!document.querySelector('.infobar.botblock')")), 4000);
    step('Bot check: the banner goes away on a normal page; normal pages never show it', !!gone);
    step('Visa sites: automatic page scans are skipped on the US visa portals (and only there)', visaSites.isProtectedVisaHost('https://ceac.state.gov/genniv/') && visaSites.isProtectedVisaHost('https://www.usvisascheduling.com/') && visaSites.isProtectedVisaHost('https://ais.usvisa-info.com/en-in/niv') && visaSites.isProtectedVisaHost('https://www.ustraveldocs.com/in/') && !visaSites.isProtectedVisaHost(tb.view.webContents.getURL()));
    ctx.closeTab ? ctx.closeTab(tb.id) : B.closeTab(tb.id);
  }

  // ---- v0.7.5: Cloudflare "Verify you are human" loop regressions: one UA everywhere; cross-site iframe cookies stick ----
  {
    const top = baseUrl(); const other = top.replace('://127.0.0.1', '://localhost');
    const B2 = { ses };
    try { await B2.ses.cookies.remove(`${other}/`, 'jiv_xsite'); } catch { /* none yet */ }
    const tu = ctx.createTab(`${top}/ua_consistency.html`); await waitLoad(tu.view.webContents);
    const read = () => until(async () => { const r = await tu.view.webContents.executeJavaScript('window.__r', true).catch(() => null); return r && r.frame && r.worker && r.sw && r.topHdr ? r : null; }, 10000);
    const r1 = await read();
    const ua = r1 && r1.top; const want = uaHints.chromiumUA(process.versions.chrome, process.platform);
    const all = r1 ? { topHeader: r1.topHdr, iframe: r1.frame.ua, iframeHeader: r1.frame.hdr, worker: r1.worker.ua, workerHeader: r1.worker.hdr, serviceWorker: r1.sw.ua, serviceWorkerHeader: r1.sw.hdr } : {};
    step('Turnstile loop: the UA is identical in the page, a cross-site iframe, a web worker, a service worker and every request header (no Electron UA in iframes/workers)', !!r1 && ua === want && Object.values(all).every((v) => v === ua), { ua, want, ...all });
    const bj = (b) => JSON.stringify(b || []);
    step('Turnstile loop: navigator.userAgentData brands are identical in the page, the cross-site iframe and the workers', !!r1 && bj(r1.topBrands) === bj(r1.frame.brands) && bj(r1.topBrands) === bj(r1.worker.brands) && bj(r1.topBrands) === bj(r1.sw.brands) && /Chromium/.test(bj(r1.topBrands)), { top: r1 && r1.topBrands, frame: r1 && r1.frame.brands });
    step('Turnstile loop: Accept-Language is the same from the cross-site iframe as from the page', !!r1 && r1.frame.al === r1.topAl && !/;q=[\d.]+;q=/.test(r1.topAl || ''), { top: r1 && r1.topAl, frame: r1 && r1.frame.al });
    // reload: the SameSite=None; Secure cookie the cross-site frame received must be stored and sent back
    await within(tu.view.webContents.loadURL(`${top}/ua_consistency.html?reload=1`).catch(() => {}), 8000, 'ua reload');
    const r2 = await read();
    const stored = await B2.ses.cookies.get({ name: 'jiv_xsite' }).catch(() => []);
    step('Turnstile loop: a SameSite=None; Secure cookie set in a cross-site iframe persists and is sent again after reload', stored.length === 1 && stored[0].secure && stored[0].sameSite === 'no_restriction' && !stored[0].session && !!r2 && /(^|; )jiv_xsite=1(;|$)/.test(r2.frame.cookie || ''), { stored, sent: r2 && r2.frame.cookie });
    await sleep(300); await within(shot('v075_ua_consistency.png'), 8000, 'ua screenshot');
    try { await B2.ses.cookies.remove(`${other}/`, 'jiv_xsite'); } catch { /* ignore */ }
    ctx.closeTab ? ctx.closeTab(tu.id) : B.closeTab(tu.id);
  }

  // ---- the Jiv Agent may not open or act on accounts.google.com ----
  const gctx = { page: { url: 'https://accounts.google.com/v3/signin/identifier', fields: [] }, profile: {}, kbData: {}, settings: {}, approvals: new Set() };
  step('Google sign-in: the Jiv Agent is blocked from opening or acting on accounts.google.com', guard.check({ tool: 'navigate', args: { url: gacct.SIGNIN_URL } }, { ...gctx, page: { url: 'https://example.com/' } }).decision === 'block' && ['fill_fields', 'click', 'type', 'read_page', 'screenshot'].every((tool) => guard.check({ tool, args: {} }, gctx).decision === 'block'));

  // ---- ⋮ menu entry ----
  try {
    const menus = require('./menus');
    const labels = (st) => menus.appMenu(B.A(), { zoom: 1, bookmarksBar: true, extensions: [], http: false, ...st }).items.map((i) => i.label);
    const out = labels({ googleSignedIn: false }); const inn = labels({ googleSignedIn: true });
    step('⋮ menu: "Sign in with Google…" when signed out, "Google account" when signed in', out.includes('Sign in with Google…') && inn.includes('Google account') && !inn.includes('Sign in with Google…'), { out: out.slice(0, 6), inn: inn.slice(0, 6) });
  } catch (e) { step('⋮ menu: Google entry', false, e.message); }

  // ---- Settings → Google account ----
  for (const c of await ses.cookies.get({})) if (gacct.isSignOutDomain(c.domain)) await ses.cookies.remove(gacct.cookieUrl(c), c.name).catch(() => {});
  const st0 = await H['google:status']();
  const st1t = B.openInternal('settings', '#google'); const wc = st1t.view.webContents;
  await waitLoad(wc); await until(() => wc.executeJavaScript("document.body.dataset.ready === '1' && !!document.getElementById('google-signin')", true));
  const pj = (js) => wc.executeJavaScript(js, true);
  const card = await pj("(document.getElementById('google-card') || {}).innerText || ''");
  step('Settings: "Google account" is the first entry of You and Jiv, signed out, honest copy', !st0.signedIn && await pj("document.querySelector('#s-you h2').textContent === 'Google account'") && /Sign in with Google/.test(card) && /does not sync Chrome bookmarks, passwords/.test(card) && /Import/.test(card), card.slice(0, 300));
  // a (fake, local) SAPISID cookie → "Signed in to Google"; values are never read by Jiv
  await ses.cookies.set({ url: 'https://google.com/', domain: '.google.com', name: 'SAPISID', value: 'smoke-fake', secure: true, expirationDate: Math.floor(Date.now() / 1000) + 3600 });
  await ses.cookies.set({ url: 'https://youtube.com/', domain: '.youtube.com', name: 'LOGIN_INFO', value: 'smoke-fake', secure: true, expirationDate: Math.floor(Date.now() / 1000) + 3600 });
  await ses.cookies.set({ url: 'https://example.org/', name: 'keepme', value: '1', expirationDate: Math.floor(Date.now() / 1000) + 3600 });
  const st1 = await H['google:status']();
  await pj("window.dispatchEvent(new Event('focus'))");
  const signedTxt = await until(() => pj("(() => { const t = (document.getElementById('google-card') || {}).innerText || ''; return /Signed in to Google/.test(t) && document.getElementById('google-signout') ? t : ''; })()"), 5000);
  step('Settings: SAPISID cookie present → "Signed in to Google" with Sign out', st1.signedIn && !!signedTxt, String(signedTxt).slice(0, 120));
  const so = await H['google:signout']();
  const left = (await ses.cookies.get({})).map((c) => `${c.domain}|${c.name}`);
  step('Sign out of Google removes google.com + youtube.com cookies only', !so.signedIn && !left.some((x) => /google\.com|youtube\.com/.test(x)) && left.some((x) => /example\.org\|keepme/.test(x)), left.slice(0, 8));
  await pj("window.dispatchEvent(new Event('focus'))"); await until(() => pj("!!document.getElementById('google-signin')"), 4000);
  // the real block-page detector, fed a stand-in tab for Google's "Couldn't sign you in" page
  const fakeTab = { id: st1t.id, view: { webContents: { isDestroyed: () => false, getURL: () => 'https://accounts.google.com/v3/signin/rejected?rrk=46&hl=en', executeJavaScriptInIsolatedWorld: async () => "Couldn't sign you in\nThis browser or app may not be secure." } } };
  const blocked = await google.inspectTab(fakeTab);
  const bar = await until(() => ctx.win().webContents.executeJavaScript("(() => { const b = document.querySelector('.infobar.googleblock'); return b ? b.innerText : ''; })()", true), 4000);
  step('Google block page → plain-language banner with Try again / passkey / "Sign in with Google" on sites', blocked && /may not be secure|Google/.test(bar) && /Try again/i.test(bar) && /passkey/i.test(bar) && /Sign in with Google/i.test(bar), bar);
  await pj("{ const sc = (el) => { el.scrollIntoView({ block: 'start' }); let p = el.parentElement; while (p && p.scrollHeight <= p.clientHeight + 2) p = p.parentElement; (p || document.scrollingElement).scrollBy(0, -80); }; document.querySelector('#google-card details').open = true; sc(document.querySelector('[data-anchor=google]')); }");
  await until(() => pj("document.querySelectorAll('.gchecks-list li').length === 5"), 4000); await sleep(400);
  await copyShot('42-google-signin.png');
  await ctx.win().webContents.executeJavaScript("document.querySelectorAll('.infobar.googleblock button').forEach((b) => { if (/Use/.test(b.textContent)) b.click(); })", true); await sleep(500);
  step('banner: "Use Sign in with Google on sites" opens Settings → Google account', /jiv:\/\/settings\/#google/.test(wc.getURL()), wc.getURL());

  // ---- password import ----
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-pwcsv-')); const file = path.join(dir, 'Chrome Passwords.csv'); fs.writeFileSync(file, CSV);
  process.env.AIB_SMOKE_PWCSV = file;
  data.savePassword({ origin: 'https://bank.example', username: 'ravi', password: SECRETS.old });
  data.savePassword({ origin: 'https://news.example', username: 'ravi', password: SECRETS.same });
  B.openInternal('settings', '#pwimport'); await sleep(600);
  await until(() => pj("document.body.dataset.ready === '1' && !!document.getElementById('pwimport-pick')"));
  await pj("{ const sc = (el) => { el.scrollIntoView({ block: 'start' }); let p = el.parentElement; while (p && p.scrollHeight <= p.clientHeight + 2) p = p.parentElement; (p || document.scrollingElement).scrollBy(0, -80); }; document.querySelector('.howto[data-browser=chrome]').open = true; sc(document.querySelector('[data-anchor=pwimport]')); }"); await sleep(400);
  const howto = await pj("[...document.querySelectorAll('.howto')].map((d) => d.dataset.browser + ':' + d.textContent).join('\\n')");
  step('Import passwords: section with export steps for Chrome, Edge and Firefox', /chrome:.*Download file/s.test(howto) && /edge:/.test(howto) && /firefox:.*about:logins/s.test(howto) && await pj("!!document.getElementById('import-passwords')"), howto.slice(0, 200));
  await copyShot('43-password-import.png');
  await pj("document.getElementById('pwimport-pick').click()");
  const rv = await until(() => pj("(() => { const d = document.querySelector('.pwreview'); return d ? d.innerText : ''; })()"), 6000);
  const html = await pj('document.documentElement.outerHTML');
  const leaked = Object.values(SECRETS).filter((s) => html.includes(s) || html.includes(s.split('\n')[0]) || String(rv).includes(s.split('\n')[0]));
  step('review: counts, masked list, conflict choice, skipped rows with Android noted', /3\s*new/.test(rv) && /1\s*already saved/.test(rv) && /1\s*conflict/.test(rv) && /2\s*skipped/.test(rv) && /Android app login/.test(rv) && /Keep existing/.test(rv) && /••••••••/.test(rv), String(rv).slice(0, 500));
  step('review: no plaintext password anywhere in the page', leaked.length === 0, leaked.length);
  await pj("(() => { const s = document.querySelector('.pwreview tr.conflict select'); s.value = 'replace'; s.dispatchEvent(new Event('change')); })()");
  await sleep(300);
  await copyShot('44-password-import-review.png');
  await pj("document.getElementById('pwimport-save').click()");
  const done = await until(() => pj("(() => { const d = document.querySelector('.pwdone'); return d ? d.innerText : ''; })()"), 5000);
  const bank = data._pwLookup('https://bank.example', 'ravi'); const shop = data._pwLookup('https://shop.example', 'Lee, Sam');
  step('save: new + replaced passwords in the encrypted store; same one untouched', bank === SECRETS.c && shop === SECRETS.b && data._pwLookup('https://mail.example', 'ann@mail.example') === SECRETS.a && /Saved 3 new passwords, replaced 1/.test(done), String(done).slice(0, 200));
  const disk = (() => { try { return fs.readFileSync(path.join(data.store ? data.store.dir : '', 'passwords.bin')).toString('latin1'); } catch { return ''; } })();
  step('save: passwords.bin holds no plaintext', !disk || !Object.values(SECRETS).some((s) => disk.includes(s)));
  step('done: offers "Delete the CSV file" with an explanation', /plain text/.test(done) && await pj("!!document.getElementById('pwimport-delete')"));
  await pj("document.getElementById('pwimport-delete').click()");
  await until(() => !fs.existsSync(file), 4000);
  step('Delete the CSV file: overwritten and deleted on click', !fs.existsSync(file));
  const listed = await until(() => pj("(() => { const t = [...document.querySelectorAll('.pwrow')].map((r) => r.innerText).join('|'); return /mail\\.example/.test(t) ? t : ''; })()"), 4000);
  step('saved list shows the imported logins, values hidden', /mail\.example/.test(listed) && !Object.values(SECRETS).some((s) => String(listed).includes(s.split('\n')[0])));
  // the agent's view: listing has no values; the agent host has no route to them
  step('the Jiv Agent cannot read imported passwords (no values in listings, no agent route)', !JSON.stringify(data.listPasswords()).includes(SECRETS.a) && !/passwordFor|revealPassword|_pwLookup|pwimport/.test(fs.readFileSync(path.join(__dirname, 'agentHost.js'), 'utf8')));
  delete process.env.AIB_SMOKE_PWCSV;
  for (const p of data.listPasswords()) if (/\.(example)$/.test(new URL(p.origin).hostname) && /mail|shop|bank|news|forum/.test(p.origin)) data.deletePassword(p.id);
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Incognito: no import. */
async function runGooglePwIncognito(ctx, { step }) {
  let err = '';
  try { await ctx.browser.H['pwimport:pick'](); } catch (e) { err = String(e.message); }
  step('Incognito: passwords cannot be imported', /incognito/i.test(err), err);
}

module.exports = { runGooglePw, runGooglePwIncognito };
