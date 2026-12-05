'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os'); const net = require('net');
const T = require('../../src/shared/torConfig');
const M = require('../../src/main/torManager');
const BS = require('../../src/shared/browserSettings');
const searchLib = require('../../src/shared/search');
const netutil = require('../../src/shared/netutil');
const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const FAKE = path.join(__dirname, '..', 'fixtures', 'fake-tor.js');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-tor-'));
const waitFor = async (fn, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); } throw new Error('timeout'); };

// ---------------------------------------------------------------- proxy / DNS / WebRTC
test('proxy config: SOCKS5 on loopback, every name resolved by Tor (local DNS mapped to NOTFOUND), WebRTC proxied only', () => {
  const sw = new Map(T.chromiumSwitches(43210).map(([k, v]) => [k, v]));
  assert.strictEqual(sw.get('proxy-server'), 'socks5://127.0.0.1:43210');
  assert.match(sw.get('host-resolver-rules'), /^MAP \* ~NOTFOUND , EXCLUDE 127\.0\.0\.1$/);
  assert.strictEqual(sw.get('force-webrtc-ip-handling-policy'), 'disable_non_proxied_udp');
  assert.match(sw.get('disable-features'), /DnsOverHttps/); assert.match(sw.get('disable-features'), /NetworkPrediction/);
  assert.ok(sw.has('dns-prefetch-disable'));
  assert.throws(() => T.chromiumSwitches('80; rm'), /bad SOCKS port/); assert.throws(() => T.chromiumSwitches(80));
  assert.deepStrictEqual(T.proxyConfig(43210), { mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:43210', proxyBypassRules: '<-loopback>' });
  assert.strictEqual(T.WEBRTC_POLICY, 'disable_non_proxied_udp');
});

test('partition is in-memory (non-persistent) and never the normal or Incognito one', () => {
  assert.strictEqual(T.TOR_PARTITION, 'jiv-tor');
  assert.strictEqual(T.isPersistentPartition(T.TOR_PARTITION), false);
  assert.strictEqual(T.isPersistentPartition('persist:browse'), true);
  const main = read('src/main/main.js');
  assert.match(main, /const PARTITION = TOR \? torLib\.TOR_PARTITION : INCOGNITO \? 'jiv-incognito' : 'persist:browse';/);
  assert.match(main, /const INCOGNITO = TOR \|\|/, 'Tor windows inherit every Incognito rule (no history, ephemeral data)');
});

test('permissions: only harmless ones; camera, mic, location, notifications, MIDI, HID, clipboard read are denied', () => {
  for (const p of ['fullscreen', 'clipboard-sanitized-write', 'pointerLock']) assert.strictEqual(T.permissionAllowed(p), true, p);
  for (const p of ['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'hid', 'serial', 'usb', 'clipboard-read', 'display-capture', 'idle-detection', 'openExternal', 'storage-access', 'window-management', 'unknown']) assert.strictEqual(T.permissionAllowed(p), false, p);
});

test('forced settings: no passwords/autofill/extensions/spellcheck/remote suggest/Jiv Search default; HTTPS-first, 3p cookies blocked, single-connection downloads that ask', () => {
  const user = BS.merge(BS.defaults(), { passwords: { offer: true, autofill: true }, httpsFirst: false, cookies: 'allow', spellcheck: true, extensions: { enabled: true, paths: ['/x'] }, downloads: { ask: false, parallelAccelerated: true, maxConcurrent: 6 }, permDefaults: { camera: 'allow' } });
  const f = T.forcedSettings(user);
  assert.deepStrictEqual(f.passwords, { offer: false, autofill: false });
  assert.strictEqual(f.addressAutofill, false); assert.strictEqual(f.spellcheck, false);
  assert.deepStrictEqual(f.extensions, { enabled: false, paths: [] });
  assert.strictEqual(f.httpsFirst, true); assert.strictEqual(f.cookies, 'block3p');
  assert.strictEqual(f.downloads.ask, true); assert.strictEqual(f.downloads.parallelAccelerated, false); assert.strictEqual(f.downloads.maxConcurrent, 1);
  assert.strictEqual(f.permDefaults.camera, 'block'); assert.strictEqual(f.permDefaults.geolocation, 'block');
  assert.strictEqual(user.passwords.offer, true, 'input not mutated');
  const withCfg = T.forcedSettings({ ...user, search: { ...searchLib.defaults(), remoteSuggest: true, jivDefault: true } });
  assert.strictEqual(withCfg.search.remoteSuggest, false); assert.strictEqual(withCfg.search.jivDefault, false);
  assert.strictEqual(T.forcedSettings({ search: 'google' }).search, 'google', 'engine id string kept');
  // round trip through the normal settings merge keeps the forced values
  const m = T.forcedSettings(BS.merge(BS.defaults(), f));
  assert.strictEqual(m.passwords.offer, false); assert.strictEqual(m.downloads.maxConcurrent, 1);
});

test('letterboxing: 200×100 steps, centred, capped at 1400×900', () => {
  assert.deepStrictEqual(T.letterbox(1366, 768), { width: 1200, height: 700, x: 83, y: 34 });
  assert.deepStrictEqual(T.letterbox(2560, 1300), { width: 1400, height: 900, x: 580, y: 200 });
  const s = T.letterbox(150, 80); assert.ok(s.width <= 150 && s.height <= 80);
});

test('.onion: detection, validation, plain http (no HTTPS upgrade), normal windows hand them to a Tor window', () => {
  const ddg = 'duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion';
  assert.ok(T.isOnionUrl(`http://${ddg}/`)); assert.ok(T.isValidOnionHost(ddg)); assert.ok(T.isValidOnionHost(`www.${ddg}`));
  assert.ok(!T.isValidOnionHost('short.onion')); assert.ok(!T.isOnionUrl('https://onion.example.com/'));
  assert.strictEqual(searchLib.resolveInput(ddg, null).url, `http://${ddg}`);
  assert.strictEqual(searchLib.resolveInput(`${ddg}/?q=x`, null).url, `http://${ddg}/?q=x`);
  assert.strictEqual(netutil.shouldUpgrade(`http://${ddg}/`), false);
  assert.strictEqual(netutil.shouldUpgrade('http://example.com/'), true);
  const main = read('src/main/main.js');
  assert.match(main, /if \(!TOR\) wc\.on\('will-navigate', \(e, u\) => \{ if \(torLib\.isOnionUrl\(u\)\) \{ e\.preventDefault\(\); offerTor\(u\); \} \}\);/);
  assert.match(main, /handle\('tabs:navigate', \(url\) => \{ if \(!TOR && torLib\.isOnionUrl\(normalizeUrl\(url\)\)\)/);
});

// ---------------------------------------------------------------- torrc / bridges
test('torrc: own DataDirectory, loopback ports, cookie auth, owner process, IsolateDestAddr; no user text injection', () => {
  const t = T.buildTorrc({ dataDir: 'C:\\Users\\A B\\AppData\\Jiv\\tor-data', socksPort: 40001, controlPort: 40002, cookieFile: '/d/control_auth_cookie', ownerPid: 1234, geoip: '/g/geoip', win: true });
  assert.match(t, /^DataDirectory "C:\/Users\/A B\/AppData\/Jiv\/tor-data"$/m);
  assert.match(t, /^SocksPort 127\.0\.0\.1:40001 IsolateDestAddr$/m); assert.match(t, /^ControlPort 127\.0\.0\.1:40002$/m);
  assert.match(t, /^CookieAuthentication 1$/m); assert.match(t, /^__OwningControllerProcess 1234$/m); assert.match(t, /^GeoIPFile "\/g\/geoip"$/m);
  assert.doesNotMatch(t, /UseBridges/);
  const evil = T.buildTorrc({ dataDir: '/d', socksPort: 1, controlPort: 2, cookieFile: '/c', tor: { bridges: 'custom', custom: '1.2.3.4:443\nControlPort 0.0.0.0:9051\nobfs4 5.6.7.8:443 ABC cert=x iat-mode=0\nBridge 9.9.9.9:9001\r\nSocksPort 0.0.0.0:1' }, pt: { transports: { lyrebird: 'ClientTransportPlugin meek_lite,obfs2,obfs3,obfs4,scramblesuit,webtunnel exec ${pt_path}lyrebird' }, bridges: {} }, win: true });
  assert.match(evil, /^UseBridges 1$/m); assert.match(evil, /^Bridge 1\.2\.3\.4:443$/m); assert.match(evil, /^Bridge 9\.9\.9\.9:9001$/m);
  assert.doesNotMatch(evil, /0\.0\.0\.0/); assert.strictEqual((evil.match(/^ControlPort/mg) || []).length, 1);
  assert.match(evil, /^ClientTransportPlugin meek_lite,obfs2,obfs3,obfs4,scramblesuit,webtunnel exec pluggable_transports\/lyrebird\.exe$/m, 'relative PT path (tor splits on spaces)');
  assert.throws(() => T.buildTorrc({ dataDir: '/d', socksPort: 1, controlPort: 2, cookieFile: '/c', tor: { bridges: 'custom', custom: 'snowflake 192.0.2.3:80 X' } }), /pluggable transports/);
});

test('built-in bridges come from the bundle’s pt_config.json; settings are sanitized', () => {
  const pt = T.parsePtConfig(JSON.stringify({ recommendedDefault: 'obfs4', pluggableTransports: { lyrebird: 'ClientTransportPlugin meek_lite,obfs2,obfs3,obfs4,scramblesuit,webtunnel exec ${pt_path}lyrebird', snowflake: 'ClientTransportPlugin snowflake exec ${pt_path}snowflake-client' }, bridges: { obfs4: ['obfs4 192.0.2.10:443 FP cert=c iat-mode=0'], snowflake: ['snowflake 192.0.2.3:80 2B28 fingerprint=2B28 url=https://x/'] } }));
  const t = T.buildTorrc({ dataDir: '/d', socksPort: 1, controlPort: 2, cookieFile: '/c', tor: { bridges: 'snowflake' }, pt, win: false });
  assert.match(t, /^ClientTransportPlugin snowflake exec pluggable_transports\/snowflake-client$/m); assert.match(t, /^Bridge snowflake 192\.0\.2\.3:80 /m);
  assert.deepStrictEqual(T.sanitizeTorSettings({ bridges: 'evil', custom: ['x'], firstRunSeen: 'yes' }), { bridges: 'none', custom: [], firstRunSeen: false });
  assert.strictEqual(T.parsePtConfig('not json'), null);
});

test('real expert bundle pin: version, https source on dist.torproject.org, 64-hex SHA-256 for Windows x64; fetch script verifies it', () => {
  assert.match(T.TOR_VERSION, /^\d+\.\d+(\.\d+)?$/);
  for (const id of ['win-x64', 'linux-x64']) { assert.match(T.BUNDLES[id].sha256, /^[0-9a-f]{64}$/); assert.match(T.bundleUrl(id), /^https:\/\/dist\.torproject\.org\/torbrowser\/[\d.]+\/tor-expert-bundle-/); }
  const s = read('scripts/fetch-tor.js');
  assert.match(s, /createHash\('sha256'\)/); assert.match(s, /SHA-256 mismatch/); assert.match(s, /refusing non-https redirect/);
  const pkg = JSON.parse(read('package.json'));
  assert.deepStrictEqual(pkg.build.extraResources.find((r) => r.to === 'tor').from, 'vendor/tor/win-x64');
  for (const wf of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) { const y = read(wf); assert.ok(y.indexOf('node scripts/fetch-tor.js win-x64') > 0 && y.indexOf('node scripts/fetch-tor.js win-x64') < y.indexOf('npm run dist:win'), wf); }
  assert.match(read('.gitignore'), /^vendor\/tor\/$/m);
});

// ---------------------------------------------------------------- control protocol (mock socket)
function mockSocket(replies) {
  const { EventEmitter } = require('events'); const s = new EventEmitter(); s.sent = [];
  s.setEncoding = () => {}; s.end = () => s.emit('close');
  s.write = (line) => { s.sent.push(line); const r = replies(line.trim()); if (r) setImmediate(() => s.emit('data', r)); };
  return s;
}
test('control protocol: cookie AUTHENTICATE (hex), SIGNAL NEWNYM, multi-line GETINFO, async events, errors, no CR/LF injection', async () => {
  const sock = mockSocket((l) => {
    if (l.startsWith('AUTHENTICATE ')) return l === `AUTHENTICATE ${'07'.repeat(32)}` ? '250 OK\r\n' : '515 Bad\r\n';
    if (l === 'SIGNAL NEWNYM') return '650 STATUS_CLIENT NOTICE BOOTSTRAP PROGRESS=100 TAG=done SUMMARY="Done"\r\n250 OK\r\n';
    if (l === 'GETINFO circuit-status') return '250+circuit-status=\r\n1 BUILT $' + 'A'.repeat(40) + '~G PURPOSE=GENERAL\r\n.\r\n250 OK\r\n';
    return '510 Unrecognized\r\n';
  });
  const c = M.createTorControl(sock); const events = []; c.onEvent((r) => events.push(r.lines[0]));
  await c.authenticate(Buffer.alloc(32, 7));
  await c.signal('NEWNYM');
  assert.deepStrictEqual(sock.sent.slice(0, 2), [`AUTHENTICATE ${'07'.repeat(32)}\r\n`, 'SIGNAL NEWNYM\r\n']);
  assert.match(events[0], /BOOTSTRAP PROGRESS=100/);
  assert.match(await c.getInfo('circuit-status'), /^1 BUILT \$A{40}~G/);
  await assert.rejects(c.ok('FOO'), /Tor: Unrecognized/);
  await assert.rejects(c.command('SIGNAL NEWNYM\r\nSETCONF SocksPort=0.0.0.0'), /bad control command/);
  await assert.rejects(M.createTorControl(mockSocket(() => '515 Authentication failed\r\n')).authenticate(Buffer.alloc(32, 1)), /Authentication failed/);
  const p = T.createReplyParser(); assert.deepStrictEqual(p('250-a=1\r\n25'), []); const r = p('0 OK\r\n'); assert.strictEqual(r[0].data.a, '1');
  assert.deepStrictEqual(T.parseBootstrapLine('Nov 15 [notice] Bootstrapped 45% (requesting_descriptors): Asking for relay descriptors'), { progress: 45, tag: 'requesting_descriptors', summary: 'Asking for relay descriptors' });
  assert.strictEqual(T.parseBootstrapPhase('WARN BOOTSTRAP PROGRESS=10 TAG=conn WARNING="Connection refused"').warning, 'Connection refused');
});

// ---------------------------------------------------------------- lifecycle with a fake tor binary
async function startFake(env = {}) {
  const dir = tmp(); const [socks, control] = await M.freePorts(2);
  const torDir = path.join(dir, 'bin'); fs.mkdirSync(torDir);
  const statuses = [];
  const mgr = M.createTorManager({ tor: { bin: process.execPath, torDir, source: 'test' }, prefixArgs: [FAKE], dataDir: path.join(dir, 'tor-data'), socksPort: socks, controlPort: control, settings: { bridges: 'none' }, onStatus: (s) => statuses.push(s), env, controlTimeoutMs: 5000, platform: 'linux' });
  return { dir, mgr, statuses, socks, control, log: () => { try { return fs.readFileSync(path.join(dir, 'tor-data', 'fake-tor.log'), 'utf8'); } catch { return ''; } } };
}
test('lifecycle (fake tor): torrc + cookie auth + TAKEOWNERSHIP, bootstrap progress to 100%, circuit with exit country, NEWNYM, HALT on stop', async (t) => {
  const f = await startFake();
  t.after(() => { f.mgr.killNow(); }); // never leave a (fake) tor running if an assertion fails
  const s0 = f.mgr.start(); assert.strictEqual(s0.state, 'connecting');
  await waitFor(() => f.mgr.status().state === 'ready');
  const prog = f.statuses.map((s) => s.progress); assert.ok(prog.includes(10) && prog.includes(100), prog.join(','));
  for (let i = 1; i < prog.length; i++) assert.ok(prog[i] >= prog[i - 1] || prog[i] === 0, 'progress never goes backwards');
  await waitFor(() => /SETEVENTS STATUS_CLIENT/.test(f.log()));
  const log = f.log();
  assert.match(log, /cmd AUTHENTICATE 0{0}(07){32}/); assert.match(log, /cmd TAKEOWNERSHIP/); assert.match(log, /cmd RESETCONF __OwningControllerProcess/);
  assert.ok(log.split(/\r?\n/).includes(`cwd ${path.join(f.dir, 'bin')}`), 'tor runs in its own folder (relative PT paths)');
  const torrc = fs.readFileSync(path.join(f.dir, 'tor-data', 'torrc'), 'utf8');
  assert.match(torrc, new RegExp(`SocksPort 127\\.0\\.0\\.1:${f.socks} IsolateDestAddr`)); assert.match(torrc, /^CookieAuthentication 1$/m);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(f.dir, 'tor-data', 'torrc')).mode & 0o077, 0, 'torrc is private');
  // 'ready' can come from tor's stdout before the control connection is attached: wait for it (no race)
  let c = null; for (let i = 0; i < 200 && !(c = await f.mgr.circuit()); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(c, 'control connection attached');
  assert.deepStrictEqual(c.exit, { name: 'ExitOne', country: 'de' }); assert.strictEqual(c.hops, 3); assert.deepStrictEqual(c.path.map((h) => h.name), ['Guard', 'Middle', 'ExitOne']);
  assert.deepStrictEqual(await f.mgr.newIdentity(), { ok: true });
  assert.match(f.log(), /cmd SIGNAL NEWNYM/);
  await f.mgr.stop();
  assert.match(f.log(), /cmd SIGNAL HALT/);
  assert.strictEqual(f.mgr.running, false); assert.strictEqual(f.mgr.status().state, 'stopped');
  fs.rmSync(f.dir, { recursive: true, force: true });
});

test('lifecycle (fake tor): crash → error status; killNow kills; missing tor → clear error; New identity before connect refuses', async (t) => {
  const f = await startFake({ FAKE_TOR_CRASH: '1' });
  const g = await startFake({ FAKE_TOR_STEP_MS: '100000' });
  t.after(() => { f.mgr.killNow(); g.mgr.killNow(); });
  f.mgr.start();
  const st = await waitFor(() => (f.mgr.status().state === 'error' ? f.mgr.status() : null));
  assert.match(st.summary, /exited unexpectedly/);
  await assert.rejects(f.mgr.newIdentity(), /not connected/);
  g.mgr.start(); await waitFor(() => g.mgr.running);
  g.mgr.killNow(); await waitFor(() => !g.mgr.running);
  const none = M.createTorManager({ tor: null, dataDir: path.join(f.dir, 'x'), socksPort: 1, controlPort: 2 });
  assert.match(none.start().summary, /not included/);
  for (const d of [f.dir, g.dir]) fs.rmSync(d, { recursive: true, force: true });
});

test('findTor: env override, bundled resources, vendor folder; picks pluggable transports + geoip next to tor', () => {
  const ex = new Set(['/res/tor/tor/tor.exe', '/res/tor/tor/pluggable_transports/pt_config.json', '/res/tor/data/geoip']);
  const w = M.findTor({ env: {}, resourcesPath: '/res', appPath: '/app', platform: 'win32', exists: (p) => ex.has(p.replace(/\\/g, '/')) });
  assert.strictEqual(w.source, 'bundled'); assert.match(w.ptConfigFile.replace(/\\/g, '/'), /pt_config\.json$/); assert.match(w.geoip.replace(/\\/g, '/'), /\/res\/tor\/data\/geoip$/); assert.strictEqual(w.geoip6, null);
  const e = M.findTor({ env: { JIV_TOR_BINARY: '/x/tor' }, exists: (p) => p === '/x/tor', platform: 'linux' }); assert.strictEqual(e.source, 'JIV_TOR_BINARY');
  assert.strictEqual(M.findTor({ env: {}, resourcesPath: '', appPath: '', platform: 'win32', exists: () => false }), null);
});

test('freePorts gives distinct bindable loopback ports', async () => {
  const [a, b] = await M.freePorts(2); assert.notStrictEqual(a, b);
  await new Promise((res, rej) => { const s = net.createServer().listen(a, '127.0.0.1', () => s.close(res)); s.on('error', rej); });
});

// ---------------------------------------------------------------- wiring in the app
test('wiring: Tor process switches before ready, forced + memory-only settings, AI off, Jiv Search off, no Node fetch bypass, tor killed on quit', () => {
  const main = read('src/main/main.js');
  assert.match(main, /const TOR = process\.argv\.includes\('--jiv-tor'\) \|\| process\.env\.AIB_TOR === '1';/);
  assert.match(main, /for \(const \[k, v\] of torLib\.chromiumSwitches\(TOR_PORTS\.socks\)\) app\.commandLine\.appendSwitch\(k, v\);/);
  assert.match(main, /process\.env\.TZ = 'UTC';/); assert.match(main, /Emulation\.setTimezoneOverride', \{ timezoneId: 'UTC' \}/);
  assert.match(main, /if \(TOR\) bsCache = torLib\.forcedSettings\(bsCache\);/);
  assert.match(main, /if \(TOR\) \{ torBrowserOverlay = BS\.merge\(bset\(\), partial \|\| \{\}\); bsCache = null; \} else \{/, 'Tor windows never write browser settings to disk');
  assert.match(main, /load: \(\) => \(TOR \? \{ mode: 'normal' \}/); assert.match(main, /save: \(m\) => \{ if \(SMOKE \|\| TOR\) return;/);
  assert.match(main, /AI is not available in Tor windows/);
  assert.match(main, /Jiv Search is off in Tor windows/);
  assert.match(main, /Direct network access is off in Tor windows/);
  assert.match(main, /if \(TOR\) return Promise\.resolve\(\{ ok: false, error: 'Tor windows never hand pages to another browser/); assert.ok(!/openBrowser\.openInChromeOrEdge\((?!url, o\))/.test(main), 'every hand-off goes through the Tor check');
  assert.match(main, /handle\('open:external', \(url\) => \{ if \(TOR\) return;/);
  assert.match(read('src/renderer/browser.js'), /if \(B\.settings && B\.settings\.tor\) btns = btns\.filter\(\(b\) => b\[1\] !== 'external'\)/);
  assert.match(main, /ses\.setPermissionRequestHandler\(\(_wc, perm, cb\) => cb\(torLib\.permissionAllowed\(perm\)\)\);/);
  assert.match(main, /ses\.setPermissionCheckHandler\(\(_wc, perm\) => torLib\.permissionAllowed\(perm\)\);/);
  assert.match(main, /wc\.setWebRTCIPHandlingPolicy\(torLib\.WEBRTC_POLICY\)/);
  assert.match(main, /if \(TOR\) torHardenWc\(child\.webContents\);/, 'pop-ups hardened too');
  assert.match(main, /torLib\.letterbox\(viewport\.width, viewport\.height\)/);
  assert.match(main, /app\.on\('will-quit', \(\) => \{ if \(torMgr\) torMgr\.killNow\(\);/); assert.match(main, /process\.on\('exit', \(\) => \{ if \(torMgr\) torMgr\.killNow\(\);/);
  assert.match(main, /if \(SMOKE \|\| TOR\) return; \/\/ Tor windows: no update checks/);
  assert.ok(main.includes('if (TOR) { global.__jivChromiumFeatures = chromiumFeatures.planEarlyFlags({ existingEnable: app.commandLine.getSwitchValue(\'enable-features\'), parallelAccelerated: false'), 'no parallel downloader in Tor');
  assert.match(main, /AIB_TOR: '1', AIB_INCOGNITO: '', AIB_TOR_SOCKS: String\(socks\), AIB_TOR_CONTROL: String\(control\)/);
  assert.match(main, /AIB_INCOGNITO: '1', AIB_TOR: '', AIB_TOR_SOCKS: '', AIB_TOR_CONTROL: ''/, 'Incognito from a Tor window is not routed through Tor');
  // normal process never gets proxy switches: they are only applied inside if (TOR) { … }
  const i = main.indexOf('torLib.chromiumSwitches(TOR_PORTS.socks)'); assert.ok(main.lastIndexOf('if (TOR) {', i) > main.lastIndexOf('\n}', i));
  assert.match(main, /async function loadExtensions\(\) \{\n {2}if \(INCOGNITO \|\| !bset\(\)\.extensions\.enabled\) return \[\];/);
});

test('UI wiring: New Tor window (Ctrl+Alt+N) in menus + shortcut list, jiv://tor page allowlist, ui-preload channels, Settings section', () => {
  const menus = read('src/main/menus.js') + read('src/main/appMenu.js'); // the ⋮ template moved to appMenu.js (v0.13 QA round 2)
  assert.match(menus, /label: 'New Tor window', accelerator: 'CmdOrCtrl\+Alt\+N'/); assert.match(menus, /label: 'New Tor window', accelerator: 'Ctrl\+Alt\+N'/);
  assert.match(menus, /Open link in Tor window/);
  assert.ok(require('../../src/shared/shortcuts').CATALOG.some((r) => (r.label || r[0]) === 'New Tor window'));
  const internal = require('../../src/main/internal');
  assert.ok(internal.PAGES.includes('tor'));
  const ok = (page, ch) => internal.ALLOW[page].some((re) => re.test(ch));
  assert.ok(ok('tor', 'tor:newIdentity') && ok('tor', 'tor:status') && !ok('tor', 'jivsearch:start') && !ok('tor', 'settings:get'));
  assert.ok(ok('settings', 'tor:setConfig') && !ok('settings', 'tor:newIdentity'));
  assert.ok(!ok('search', 'tor:open'));
  const pre = read('src/preload/ui-preload.js');
  assert.match(pre, /'tor:status', 'tor:newIdentity', 'tor:circuit', 'tor:open'/); assert.match(pre, /'ai:pullProgress', 'tor:status'\]\)/);
  const page = read('src/renderer/internal/tor.js'); assert.doesNotMatch(page, /innerHTML/); assert.match(read('src/renderer/internal/tor.html'), /Not as strong as Tor Browser/);
  assert.match(page, /\/\^https\?:\\\/\\\/\/i\.test\(n\)/, 'next= only http(s)');
  assert.match(read('src/renderer/internal/settings.js'), /async function torSection\(\)/);
  assert.match(read('src/renderer/browser.css'), /body\.tor \{/);
  const aiMode = require('../../src/shared/aiMode'); for (const ch of ['tor:status', 'tor:newIdentity', 'tor:open']) assert.ok(!aiMode.AI_CHANNELS || !aiMode.AI_CHANNELS.has?.(ch));
});

test('onion timeouts: one GET retry per URL per 3 minutes, only for onion + timeout codes', () => {
  const seen = new Map(); const u = 'https://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/';
  assert.strictEqual(T.shouldRetryOnion(seen, u, -7, 1000), true);
  assert.strictEqual(T.shouldRetryOnion(seen, u, -7, 2000), false, 'no loop');
  assert.strictEqual(T.shouldRetryOnion(seen, u, -118, 1000 + 181000), true, 'again after 3 minutes');
  assert.strictEqual(T.shouldRetryOnion(new Map(), 'https://example.com/', -7), false);
  assert.strictEqual(T.shouldRetryOnion(new Map(), u, -105), false, 'name errors are not retried');
  assert.match(read('src/main/main.js'), /if \(TOR && torLib\.shouldRetryOnion\(t\.onionRetry \|\| \(t\.onionRetry = new Map\(\)\), u, code\)\) \{/);
});

test('warmSocks: SOCKS5 no-auth CONNECT by host name (remote DNS), no application data; fails closed', async () => {
  const seen = [];
  const srv = net.createServer((c) => {
    let stage = 0;
    c.on('data', (d) => {
      seen.push([...d]);
      if (stage === 0) { stage = 1; c.write(Buffer.from([5, 0])); return; }
      const host = d.subarray(5, 5 + d[4]).toString(); const port = d.readUInt16BE(5 + d[4]);
      c.write(Buffer.from(host.endsWith('.onion') && port === 443 ? [5, 0, 0, 1, 0, 0, 0, 0, 0, 0] : [5, 4, 0, 1, 0, 0, 0, 0, 0, 0]));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const socksPort = srv.address().port;
  const onion = 'duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion';
  assert.strictEqual(await M.warmSocks({ socksPort, host: onion, port: 443 }), true);
  assert.deepStrictEqual(seen[0], [5, 1, 0]);
  assert.deepStrictEqual(seen[1].slice(0, 5), [5, 1, 0, 3, onion.length], 'ATYP 3 = domain name: Tor resolves it');
  assert.strictEqual(seen.length, 2, 'nothing sent after CONNECT');
  assert.strictEqual(await M.warmSocks({ socksPort, host: onion, port: 80 }), false);
  assert.strictEqual(await M.warmSocks({ socksPort, host: 'bad host\r\n', port: 80 }), false);
  srv.close();
  const [dead] = await M.freePorts(1);
  assert.strictEqual(await M.warmSocks({ socksPort: dead, host: onion, port: 443, timeoutMs: 2000 }), false);
  assert.match(read('src/main/main.js'), /torMgrLib\.warmSocks\(\{ socksPort: TOR_PORTS\.socks, host: pu\.hostname, port \}\)/);
});

test('Tor windows have no AI sidebot: Jiv panel, toggle, mascot and AI buttons hidden; Alt+J and dock settings ignored', () => {
  const css = read('src/renderer/browser.css');
  const rule = /body\.tor #dock, body\.tor #resizer, body\.tor #btn-bot, body\.tor #btn-mode, body\.tor #btn-fill, body\.tor #btn-agent \{ display: none !important; \}/;
  assert.match(css, rule);
  const html = read('src/renderer/index.html');
  for (const id of ['dock', 'resizer', 'btn-bot', 'btn-mode', 'btn-fill', 'btn-agent']) assert.match(html, new RegExp(`id="${id}"`), `${id} still exists, so the CSS rule targets it`);
  assert.match(read('src/renderer/browser.js'), /document\.body\.classList\.toggle\('tor', !!s\.tor\);/);
  assert.match(read('src/renderer/app.js'), /function setCollapsed\(v, \{ save = true, focus = true \} = \{\}\) \{\n {2}if \(document\.body\.classList\.contains\('tor'\)\) return;/);
  const main = read('src/main/main.js');
  assert.match(main, /function mascotEnabled\(\) \{ if \(TOR\) return false;/);
  assert.match(main, /toggleDock: \(\) => \{ if \(!TOR\) send\('dock:toggle'/);
  assert.match(main, /if \(k in partial && !\(TOR && \/\^dock\/\.test\(k\)\)\) s\[k\] = partial\[k\];/);
  assert.match(main, /publicBset\(\) \{[^\n]*tor: TOR \}/, 'the UI learns it is a Tor window');
});

test('new blank tab does not steal the first typed character (focusOnNavigation off until its first real page)', () => {
  const main = read('src/main/main.js');
  assert.match(main, /const blankStart = !opts\.restore && \(!url \|\| url === 'about:blank'\);/);
  assert.match(main, /focusOnNavigation: !blankStart,/);
  assert.match(main, /if \(\/\^about:blank\/i\.test\(String\(u \|\| ''\)\)\) return; view\.webContents\.removeListener\('did-navigate', onNav\);/);
});
