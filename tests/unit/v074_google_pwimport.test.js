'use strict';
// v0.7.4: password CSV import (Chrome / Edge / Firefox), masked review + conflicts, secure CSV delete,
// agent isolation (no password access, no acting on accounts.google.com), UA client hints and Google account helpers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const P = require('../../src/shared/pwcsv');
const UA = require('../../src/shared/uaHints');
const GA = require('../../src/shared/googleAccount');
const guard = require('../../src/shared/guard');
const agentTools = require('../../src/shared/agentTools');
const { BrowserData } = require('../../src/main/browserData');
const { Store } = require('../../src/main/store');
const { createPwImport } = require('../../src/main/pwImport');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-pwi-'));
const tmpStore = () => new Store(tmpDir(), null);
const SECRETS = ['Chr0me-Secret!', 'p,w"with\nnewline', 'Edge-Pw-77', 'Fx-Secret-1', 'Fx-Second-2', 'NEW-replacement-pw'];

const CHROME = 'name,url,username,password,note\r\n' +
  'login.example,https://login.example/signin?next=1,jane@example.com,Chr0me-Secret!,\r\n' +
  'quoted.example,https://quoted.example/,"Doe, Jane","p,w""with\nnewline","a ""note"", with comma"\r\n' +
  'app,android://hash@com.example.app/,jane,android-pw,\r\n' +
  'ftp,ftp://files.example/,jane,ftp-pw,\r\n' +
  'bad,not a url,jane,x,\r\n' +
  'nopw,https://nopw.example/,jane,,\r\n';
const EDGE = '\ufeffname,url,username,password,note\nedge.example,https://edge.example/login,sam,Edge-Pw-77,\n';
const FIREFOX = '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\n' +
  '"https://fx.example","fox","Fx-Secret-1",,"https://fx.example","{a1}","1700000000000","1700000000000","1700000000000"\n' +
  '"chrome://FirefoxAccounts","x","sync-token",,,"{a2}","1","1","1"\n' +
  '"","fallback","Fx-Second-2",,"https://form.example","{a3}","1","1","1"\n';

// ---------------- CSV parser ----------------
test('pwcsv: RFC4180 parser handles BOM, CRLF/CR/LF, quotes, "" escapes, commas and newlines in fields', () => {
  assert.deepStrictEqual(P.parseCSV('\ufeffa,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']]);
  assert.deepStrictEqual(P.parseCSV('a,b\r1,2'), [['a', 'b'], ['1', '2']]);
  assert.deepStrictEqual(P.parseCSV('a,"x, ""y""\nz",c\n'), [['a', 'x, "y"\nz', 'c']]);
  assert.deepStrictEqual(P.parseCSV('a,,\n\n\nb'), [['a', '', ''], ['b']], 'blank lines skipped, empty fields kept');
  assert.throws(() => P.parseCSV('a,"unterminated\n'), /quoted field/);
  assert.deepStrictEqual(P.parseCSV(''), []);
});

test('pwcsv: detects Chrome, Edge (same columns as Chrome), Firefox and generic headers', () => {
  assert.strictEqual(P.detectFormat(['name', 'url', 'username', 'password', 'note']), 'chrome');
  assert.strictEqual(P.detectFormat(['url', 'username', 'password', 'httpRealm', 'formActionOrigin', 'guid', 'timeCreated', 'timeLastUsed', 'timePasswordChanged']), 'firefox');
  assert.strictEqual(P.detectFormat(['URL', 'Username', 'Password']), 'generic');
  assert.strictEqual(P.detectFormat(['a', 'b']), null);
  assert.throws(() => P.parseExport('foo,bar\n1,2\n'));
});

test('pwcsv: Chrome export -> origins, usernames, passwords; android/non-web/bad/no-password rows skipped', () => {
  const r = P.parseExport(CHROME);
  assert.strictEqual(r.format, 'chrome');
  assert.deepStrictEqual(r.entries.map((e) => [e.origin, e.username, e.password]), [
    ['https://login.example', 'jane@example.com', 'Chr0me-Secret!'],
    ['https://quoted.example', 'Doe, Jane', 'p,w"with\nnewline'],
  ]);
  const reasons = Object.fromEntries(r.skipped.map((s) => [s.reason, s]));
  assert.ok(reasons.android && reasons['not-web'] && reasons['bad-url'] && reasons['no-password'], JSON.stringify(r.skipped.map((s) => s.reason)));
  assert.ok(r.skipped.every((s) => !('password' in s)), 'skipped rows carry no password');
});

test('pwcsv: Edge export with BOM and LF', () => {
  const r = P.parseExport(EDGE);
  assert.strictEqual(r.format, 'chrome');
  assert.deepStrictEqual(r.entries.map((e) => [e.origin, e.username, e.password]), [['https://edge.example', 'sam', 'Edge-Pw-77']]);
});

test('pwcsv: Firefox export, chrome:// skipped, formActionOrigin fallback when url is empty', () => {
  const r = P.parseExport(FIREFOX);
  assert.strictEqual(r.format, 'firefox');
  assert.deepStrictEqual(r.entries.map((e) => [e.origin, e.username, e.password]), [['https://fx.example', 'fox', 'Fx-Secret-1'], ['https://form.example', 'fallback', 'Fx-Second-2']]);
  assert.strictEqual(r.skipped.length, 1);
  assert.strictEqual(r.skipped[0].reason, 'not-web');
});

test('pwcsv: overly long values are skipped; originOf only allows http(s)', () => {
  const r = P.parseExport(`name,url,username,password,note\nx,https://a.example,u,${'x'.repeat(1001)},\n`);
  assert.strictEqual(r.entries.length, 0); assert.strictEqual(r.skipped[0].reason, 'too-long');
  assert.strictEqual(P.originOf('https://a.example:8443/x?y'), 'https://a.example:8443');
  assert.strictEqual(P.originOf('javascript:alert(1)'), null);
  assert.strictEqual(P.originOf('file:///c:/x'), null);
});

test('pwcsv: classify -> new / same / conflict / duplicate-in-file (last row wins)', () => {
  const saved = { 'https://a.example|u': 'pw-old', 'https://b.example|u': 'pw-same' };
  const entries = [
    { line: 2, origin: 'https://a.example', username: 'u', password: 'pw-new' },
    { line: 3, origin: 'https://b.example', username: 'u', password: 'pw-same' },
    { line: 4, origin: 'https://c.example', username: 'u', password: 'pw-first' },
    { line: 5, origin: 'https://c.example', username: 'u', password: 'pw-last' },
  ];
  const items = P.classify(entries, (o, u) => saved[`${o}|${u}`] ?? null);
  const by = items.map((i) => `${i.origin}:${i.status}${i.status === 'new' ? ':' + i.password : ''}`);
  assert.ok(by.includes('https://a.example:conflict'));
  assert.ok(by.includes('https://b.example:same'));
  assert.ok(by.includes('https://c.example:new:pw-last'), by.join(' '));
  assert.ok(by.includes('https://c.example:filedup'));
  const rv = P.maskedReview(items, [{ line: 9, reason: 'android', url: 'android://x', username: 'u' }], 'chrome');
  assert.deepStrictEqual([rv.counts.new, rv.counts.same, rv.counts.conflict, rv.counts.fileDup, rv.counts.android], [1, 1, 1, 1, 1]);
  assert.ok(/android/i.test(rv.skipped[0].why), 'android rows are explained');
  for (const s of ['pw-new', 'pw-old', 'pw-same', 'pw-first', 'pw-last']) assert.ok(!JSON.stringify(rv).includes(s), `masked review leaks ${s}`);
  assert.match(P.mask('abc'), /^•{8,12}$/);
});

// ---------------- pwImport (main process) ----------------
function setup() {
  const st = tmpStore(); const data = new BrowserData(st);
  data.savePassword({ origin: 'https://login.example', username: 'jane@example.com', password: 'Old-Saved-Pw' });
  data.savePassword({ origin: 'https://edge.example', username: 'sam', password: 'Edge-Pw-77' });
  return { st, data, pw: createPwImport({ data }) };
}
const noPlain = (obj, extra = []) => { const j = JSON.stringify(obj); for (const s of [...SECRETS, 'Old-Saved-Pw', ...extra]) assert.ok(!j.includes(JSON.stringify(s).slice(1, -1)), 'plaintext leaked: ' + s); };

test('pwImport: renderer only ever gets masked reviews; nothing plaintext in review, commit or delete results', () => {
  const { pw } = setup();
  const dir = tmpDir(); const f = path.join(dir, 'Chrome Passwords.csv'); fs.writeFileSync(f, CHROME + 'edge,https://edge.example/,sam,Edge-Pw-77,\n');
  const rv = pw.load(f);
  noPlain(rv);
  assert.strictEqual(rv.file, 'Chrome Passwords.csv', 'only the base name is shown');
  assert.strictEqual(rv.counts.conflict, 1); assert.strictEqual(rv.counts.same, 1); assert.strictEqual(rv.counts.new, 1);
  const c = pw.commit({ id: rv.id, choices: {} });
  noPlain(c);
  assert.strictEqual(pw._sessions.get(rv.id).vis.length, 0, 'plaintext dropped after save');
  const d = pw.deleteFile({ id: rv.id }); noPlain(d);
});

test('pwImport: conflict keep vs replace; new entries saved encrypted; identical ones untouched', () => {
  const { st, data, pw } = setup();
  const rv = pw.loadText(CHROME);
  const k = rv.items.find((i) => i.status === 'conflict').key;
  const r1 = pw.commit({ id: rv.id, choices: { [k]: 'keep' } });
  assert.deepStrictEqual([r1.added, r1.replaced, r1.kept], [1, 0, 1]);
  assert.strictEqual(data._pwLookup('https://login.example', 'jane@example.com'), 'Old-Saved-Pw');
  assert.strictEqual(data._pwLookup('https://quoted.example', 'Doe, Jane'), 'p,w"with\nnewline');
  assert.throws(() => pw.commit({ id: rv.id }), /Already saved/);
  const rv2 = pw.loadText(CHROME.replace('Chr0me-Secret!', 'NEW-replacement-pw'));
  const k2 = rv2.items.find((i) => i.status === 'conflict').key;
  const r2 = pw.commit({ id: rv2.id, choices: { [k2]: 'replace' } });
  assert.strictEqual(r2.replaced, 1);
  assert.strictEqual(data._pwLookup('https://login.example', 'jane@example.com'), 'NEW-replacement-pw');
  const disk = fs.readFileSync(path.join(st.dir, 'passwords.bin')).toString('latin1');
  for (const s of ['NEW-replacement-pw', 'p,w"with', 'Old-Saved-Pw']) assert.ok(!disk.includes(s), 'not plaintext on disk');
  const list = JSON.stringify(data.listPasswords());
  assert.ok(!list.includes('NEW-replacement-pw') && !list.includes('p,w'), 'list has no values');
  assert.strictEqual(new BrowserData(st).listPasswords().length, data.listPasswords().length, 'persisted');
});

test('pwImport: imported passwords are released only to their own origin', () => {
  const { data, pw } = setup();
  pw.commit({ id: pw.loadText(FIREFOX).id });
  const item = data.listPasswords().find((p) => p.origin === 'https://fx.example');
  assert.ok(item, 'imported');
  assert.strictEqual(data.passwordFor(item.id, 'https://evil.example'), null);
  assert.strictEqual(data.passwordFor(item.id, 'https://fx.example').password, 'Fx-Secret-1');
});

test('pwImport: cancel saves nothing; incognito cannot import; sessions expire', () => {
  const { data, pw } = setup();
  const before = data.listPasswords().length;
  const rv = pw.loadText(EDGE.replace('Edge-Pw-77', 'other'));
  pw.cancel({ id: rv.id });
  assert.throws(() => pw.commit({ id: rv.id }), /expired/);
  assert.strictEqual(data.listPasswords().length, before);
  const inc = createPwImport({ data: new BrowserData(tmpStore(), { ephemeral: true }) });
  assert.throws(() => inc.loadText(EDGE), /incognito/i);
  let t = 0; const pw2 = createPwImport({ data, now: () => t });
  const rv2 = pw2.loadText(EDGE); t += 16 * 60 * 1000;
  assert.throws(() => pw2.commit({ id: rv2.id }), /expired/);
});

test('pwImport: "Delete the CSV file" overwrites then deletes only the imported file', () => {
  const { pw } = setup();
  const dir = tmpDir(); const f = path.join(dir, 'logins.csv'); const other = path.join(dir, 'keep.txt');
  fs.writeFileSync(f, FIREFOX); fs.writeFileSync(other, 'keep');
  const writes = []; const realWrite = fs.writeSync;
  fs.writeSync = function (fd, buf, ...rest) { writes.push(Buffer.from(buf).toString('latin1')); return realWrite.call(fs, fd, buf, ...rest); };
  try {
    const rv = pw.load(f); pw.commit({ id: rv.id });
    assert.throws(() => pw.deleteFile({ id: 'nope' }), /expired/);
    const r = pw.deleteFile({ id: rv.id });
    assert.strictEqual(r.deleted, 'logins.csv');
  } finally { fs.writeSync = realWrite; }
  assert.ok(!fs.existsSync(f), 'deleted');
  assert.ok(fs.existsSync(other), 'other files untouched');
  assert.ok(writes.length >= 1 && writes.every((w) => !w.includes('Fx-Secret-1')), 'overwritten with random data, not plaintext');
  const noFile = pw.loadText(EDGE); pw.commit({ id: noFile.id });
  assert.throws(() => pw.deleteFile({ id: noFile.id }), /No file/);
});

test('pwImport: no logging, network or agent access in the import modules', () => {
  for (const f of ['src/main/pwImport.js', 'src/shared/pwcsv.js']) {
    const src = fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
    assert.ok(!/console\.|require\(['"](https?|net|electron)['"]\)|fetch\(|agent/i.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), f);
  }
});

// ---------------- the Jiv Agent can never read passwords ----------------
test('agent: no tool touches passwords; agent host has no route to password values or the import', () => {
  for (const t of agentTools.TOOLS) assert.ok(!/password|pwimport/i.test(t.name), t.name);
  const host = fs.readFileSync(path.join(__dirname, '../../src/main/agentHost.js'), 'utf8');
  assert.ok(!/passwordFor|revealPassword|_pwLookup|importPasswords|pwImport|pwimport:/.test(host));
  const main = fs.readFileSync(path.join(__dirname, '../../src/main/main.js'), 'utf8');
  assert.match(main, /'passwords:reveal': \(id, meta\) => \{ if \(!meta \|\| meta\.page !== 'settings'\)/, 'reveal only from jiv://settings');
  const internal = fs.readFileSync(path.join(__dirname, '../../src/main/internal.js'), 'utf8');
  const allowLines = internal.split('\n').filter((l) => /pwimport/.test(l));
  assert.ok(allowLines.length && allowLines.every((l) => /^\s*settings:/.test(l)), 'pwimport channels only for jiv://settings');
});

test('guard: the agent cannot open, read or act on accounts.google.com', () => {
  const ctx = (url) => ({ page: { url, fields: [] }, profile: {}, kbData: {}, settings: {}, approvals: new Set() });
  for (const tool of ['open_tab', 'navigate']) {
    assert.strictEqual(guard.check({ tool, args: { url: 'https://accounts.google.com/ServiceLogin' } }, ctx('https://example.com/')).decision, 'block');
    assert.strictEqual(guard.check({ tool, args: { url: 'https://ACCOUNTS.google.com./x' } }, ctx('https://example.com/')).decision, 'block');
  }
  for (const tool of guard.PAGE_TOOLS) assert.strictEqual(guard.check({ tool, args: {} }, ctx('https://accounts.google.com/v3/signin/identifier')).decision, 'block', tool);
  assert.notStrictEqual(guard.check({ tool: 'navigate', args: { url: 'https://mail.google.com/' } }, ctx('https://example.com/')).decision, 'block', 'other Google sites are fine');
  assert.ok(!guard.isNoActHost('https://accounts.google.com.evil.example/'));
});

// ---------------- UA client hints ----------------
test('uaHints: GREASE brand + Chromium brand, matching Electron 45 / Chromium 156 userAgentData', () => {
  assert.deepStrictEqual(UA.greaseBrand(156), { brand: 'Not:A-Brand', version: '8' });
  const l = UA.brandLists('156.0.8078.48');
  assert.deepStrictEqual(l.brands, [{ brand: 'Not:A-Brand', version: '8' }, { brand: 'Chromium', version: '156' }]);
  assert.deepStrictEqual(l.fullVersionList[1], { brand: 'Chromium', version: '156.0.8078.48' });
  const h = UA.hintHeaders({ fullVersion: '156.0.8078.48', platform: 'win32', arch: 'x64' });
  assert.strictEqual(h['sec-ch-ua'], '"Not:A-Brand";v="8", "Chromium";v="156"');
  assert.strictEqual(h['sec-ch-ua-mobile'], '?0'); assert.strictEqual(h['sec-ch-ua-platform'], '"Windows"');
  assert.ok(!('sec-ch-ua-full-version-list' in h), 'high-entropy hints only when asked');
  assert.ok(!/Google Chrome/.test(JSON.stringify(h)), 'never claims the Google Chrome brand');
});

test('uaHints: Accept-CH opt-in, https only, existing headers never overwritten; UA problems detected', () => {
  const req = UA.parseAcceptCH(['Sec-CH-UA-Full-Version-List, sec-ch-ua-arch', 'Sec-CH-UA-Bitness']);
  const h = UA.hintHeaders({ fullVersion: '156.0.8078.48', platform: 'linux', arch: 'x64', requested: req });
  assert.strictEqual(h['sec-ch-ua-full-version-list'], '"Not:A-Brand";v="8.0.0.0", "Chromium";v="156.0.8078.48"');
  assert.strictEqual(h['sec-ch-ua-arch'], '"x86"'); assert.strictEqual(h['sec-ch-ua-bitness'], '"64"');
  const o = { fullVersion: '156.0.8078.48', platform: 'win32' };
  assert.deepStrictEqual(UA.addHints({ A: '1' }, 'http://x.example/', o), { A: '1' });
  const out = UA.addHints({ 'Sec-CH-UA': 'engine' }, 'https://x.example/', o);
  assert.strictEqual(out['Sec-CH-UA'], 'engine'); assert.ok(!('sec-ch-ua' in out)); assert.ok(out['sec-ch-ua-platform']);
  // v0.7.5: Chromium's reduced UA (major version only), like every real Chromium browser
  const good = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
  assert.deepStrictEqual(UA.uaProblems(good, '156.0.8078.48'), []);
  assert.ok(UA.uaProblems(good.replace('156.0.0.0', '156.0.8078.48'), '156.0.8078.48').length, 'full build number is not what Chromium sends');
  assert.ok(UA.uaProblems(good + ' Electron/45.0.0', '156.0.8078.48').length);
  assert.ok(UA.uaProblems(good + ' jiv-browser/0.7.4', '156.0.8078.48').length);
  assert.deepStrictEqual(UA.uaProblems(good.replace('Chrome/', 'JivBrowser/0.7.4 Chrome/'), '156.0.8078.48'), [], 'an old JivBrowser product token is tolerated');
  assert.ok(UA.uaProblems(good.replace('156.0.0.0', '120.0.0.0'), '156.0.8078.48').length, 'version must match the engine');
});

// ---------------- Google account helpers ----------------
test('googleAccount: block page detection, signed-in by cookie names only, sign-out domains, 3p-cookie exception host', () => {
  assert.ok(GA.isBlockPage('https://accounts.google.com/v3/signin/rejected?rrk=46', ''));
  assert.ok(GA.isBlockPage('https://accounts.google.com/signin/v2/identifier', 'Couldn’t sign you in\nThis browser or app may not be secure.'));
  assert.ok(GA.isBlockPage('https://accounts.google.com/x', "Couldn't sign you in"));
  assert.ok(!GA.isBlockPage('https://accounts.google.com/v3/signin/identifier', 'Sign in. Use your Google Account'));
  assert.ok(!GA.isBlockPage('https://evil.example/signin/rejected', 'This browser or app may not be secure'), 'only on Google');
  assert.strictEqual(GA.signedInFromNames(['NID', 'SAPISID']), true);
  assert.strictEqual(GA.signedInFromNames(['SID']), true);
  assert.strictEqual(GA.signedInFromNames(['NID', '__Secure-ENID']), false);
  assert.ok(GA.isSignOutDomain('.google.com') && GA.isSignOutDomain('accounts.google.com') && GA.isSignOutDomain('.youtube.com'));
  assert.ok(!GA.isSignOutDomain('notgoogle.com') && !GA.isSignOutDomain('google.com.evil.example'));
  assert.ok(GA.isAuthCookieHost('https://accounts.google.com/x') && !GA.isAuthCookieHost('https://ads.google.com/') && !GA.isAuthCookieHost('https://accounts.google.com.evil.example/'));
  assert.match(GA.SIGNIN_URL, /^https:\/\/accounts\.google\.com\/ServiceLogin\?continue=https:\/\/myaccount\.google\.com/);
  assert.deepStrictEqual(GA.BANNER.options.map((o) => o.id || o.action || o), GA.BANNER.options.map((o) => o.id || o.action || o));
});

test('googleAccount (main): status reads cookie names only, sign-out removes google/youtube cookies, checks report flags', async () => {
  const { createGoogleAccount } = require('../../src/main/googleAccount');
  const removed = [];
  const valuesRead = [];
  const cookies = [
    { name: 'SAPISID', domain: '.google.com', path: '/', secure: true, get value() { valuesRead.push('SAPISID'); return 'secret'; } },
    { name: 'NID', domain: '.google.com', path: '/', secure: true, get value() { valuesRead.push('NID'); return 'x'; } },
  ];
  const ses = { cookies: {
    get: async (f) => (!f.domain ? [...cookies, { name: 'LOGIN_INFO', domain: '.youtube.com', path: '/', secure: true }, { name: 'X', domain: 'example.com', path: '/', secure: true }] : f.domain === 'youtube.com' ? [{ name: 'LOGIN_INFO', domain: '.youtube.com', path: '/', secure: true }] : f.domain === 'google.com' ? cookies : []),
    remove: async (url, name) => { removed.push(`${url}|${name}`); },
    flushStore: async () => {},
  } };
  const opened = [];
  const g = createGoogleAccount({ getSession: () => ses, createTab: (u) => opened.push(u), send: () => {}, app: { commandLine: { hasSwitch: () => false } }, incognito: false });
  assert.strictEqual((await g.status()).signedIn, true);
  assert.deepStrictEqual(valuesRead, [], 'cookie values never read');
  g.openSignIn(); assert.strictEqual(opened[0], GA.SIGNIN_URL);
  await g.signOut();
  assert.ok(removed.some((r) => /google\.com.*\|SAPISID$/.test(r)) && removed.some((r) => /youtube\.com.*\|LOGIN_INFO$/.test(r)), removed.join(' '));
  assert.ok(!removed.some((r) => /example\.com/.test(r)), 'other sites keep their cookies');
  assert.deepStrictEqual(valuesRead, []);
});

// ---------------- netPolicy wiring (fake session) ----------------
function fakeSession() {
  const L = {};
  const noop = () => {};
  const webRequest = new Proxy({}, { get: (_, k) => (filter, fn) => { L[k] = fn || filter; } });
  const ses = new Proxy({ webRequest, getUserAgent: () => `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) jiv-browser/0.7.4 Chrome/${process.versions.chrome || '156.0.8078.48'} Electron/45.0.0 Safari/537.36`, setUserAgent(u) { this.ua = u; } }, { get: (t, k) => (k in t ? t[k] : noop) });
  return { ses, L };
}
const run = (fn, d) => new Promise((res) => fn(d, res));
test('netPolicy: Sec-CH-UA added on https, cookies for accounts.google.com kept with 3p blocking, blockAll still wins', async () => {
  if (!process.versions.chrome) process.versions.chrome = '156.0.8078.48';
  const { applyPolicy } = require('../../src/main/netPolicy');
  let mode = 'block3p';
  const { ses, L } = fakeSession();
  const pol = applyPolicy(ses, { getSettings: () => ({ cookies: mode }), data: { httpAllowed: () => false, sitePermission: () => null }, incognito: false });
  assert.ok(!/Electron|jiv-browser/.test(ses.ua), ses.ua);
  const wc = { id: 1, getURL: () => 'https://www.youtube.com/' };
  const req = (url) => ({ url, resourceType: 'subFrame', webContents: wc, requestHeaders: { Cookie: 'a=b' } });
  let r = await run(L.onBeforeSendHeaders, req('https://accounts.google.com/RotateCookiesPage'));
  assert.strictEqual(r.requestHeaders.Cookie, 'a=b', 'Google sign-in cookies are kept');
  assert.match(r.requestHeaders['sec-ch-ua'], /"Chromium";v="\d+"/);
  r = await run(L.onBeforeSendHeaders, req('https://tracker.example/p'));
  assert.ok(!r.requestHeaders.Cookie, 'other third-party cookies still blocked');
  mode = 'blockAll';
  r = await run(L.onBeforeSendHeaders, req('https://accounts.google.com/x'));
  assert.ok(!r.requestHeaders.Cookie, 'block all cookies is honoured');
  r = await run(L.onBeforeSendHeaders, { url: 'http://plain.example/', resourceType: 'mainFrame', requestHeaders: {} });
  assert.ok(!('sec-ch-ua' in r.requestHeaders), 'no hints on http');
  await run(L.onHeadersReceived, { url: 'https://accounts.google.com/', resourceType: 'mainFrame', responseHeaders: { 'Accept-CH': ['Sec-CH-UA-Full-Version-List'] } });
  r = await run(L.onBeforeSendHeaders, { url: 'https://accounts.google.com/v3/signin', resourceType: 'mainFrame', requestHeaders: {} });
  assert.match(r.requestHeaders['sec-ch-ua-full-version-list'], new RegExp(`"Chromium";v="${process.versions.chrome.replace(/\./g, '\\.')}"`));
  assert.strictEqual(pol.calibrate({ brands: [{ brand: 'Google Chrome', version: '156' }], fullVersionList: [] }), false, 'never calibrates to a Google Chrome brand');
});
