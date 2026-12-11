'use strict';
/**
 * Tor mode (v0.10.0): pure configuration helpers (no Electron, no network; unit tested).
 * A Tor window is its own Jiv process (like an Incognito window) whose every session — tabs, downloads, favicons and
 * main-process requests — goes through the local Tor SOCKS5 port with remote DNS. Normal windows never use Tor.
 * This is NOT Tor Browser: Chromium/Electron fingerprint differs and has no per-site circuit isolation (see UI note).
 */
const TOR_VERSION = '16.0.1'; // Tor Browser release the expert bundle comes from (tor 0.4.9.16)
/** Official expert bundles; SHA256 from sha256sums-signed-build.txt, whose GPG signature (Tor Browser Developers
 * signing key EF6E 286D DA85 EA2A 4BA7 DE68 4E2C 6E87 9329 8290) was verified when pinning. */
const BUNDLES = Object.freeze({
  'win-x64': { file: `tor-expert-bundle-windows-x86_64-${TOR_VERSION}.tar.gz`, sha256: '9eed3c3ff1fe43df034ce360196c9ec95472560d77ff55614d0cd5120edea27b', exe: 'tor.exe' },
  'linux-x64': { file: `tor-expert-bundle-linux-x86_64-${TOR_VERSION}.tar.gz`, sha256: '7039cb16060ab22e669852e55774d894b55f25ea8bd0ab7194d3478429a58725', exe: 'tor' },
});
const bundleUrl = (id) => `https://dist.torproject.org/torbrowser/${TOR_VERSION}/${BUNDLES[id].file}`;
const ARCHIVE_URL = (id) => `https://archive.torproject.org/tor-package-archive/torbrowser/${TOR_VERSION}/${BUNDLES[id].file}`;

// ---------------------------------------------------------------- Chromium / Electron network settings
/** Switches set before app 'ready' in the Tor process. host-resolver-rules makes every local DNS lookup fail, so
 * names can only be resolved by Tor through SOCKS5 (Chromium sends the host name to a socks5 proxy). */
function chromiumSwitches(socksPort) {
  const p = Number(socksPort);
  if (!Number.isInteger(p) || p < 1024 || p > 65535) throw new Error('bad SOCKS port');
  return [
    ['proxy-server', `socks5://127.0.0.1:${p}`],
    ['proxy-bypass-list', '<-loopback>'],
    ['host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'],
    ['force-webrtc-ip-handling-policy', 'disable_non_proxied_udp'],
    ['webrtc-ip-handling-policy', 'disable_non_proxied_udp'],
    ['disable-features', 'DnsOverHttps,AsyncDns,NetworkPrediction,Prefetch,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,AutofillServerCommunication'],
    ['dns-prefetch-disable'],
  ];
}
/** session.setProxy() config for every session in the Tor process. */
function proxyConfig(socksPort) { return { mode: 'fixed_servers', proxyRules: `socks5://127.0.0.1:${Number(socksPort)}`, proxyBypassRules: '<-loopback>' }; }

async function configureTorProxy(sessions, socksPort) {
  const config = proxyConfig(socksPort);
  await Promise.all(sessions.map(async (ses) => {
    await ses.setProxy(config);
    await ses.closeAllConnections();
  }));
}
/** In-memory (non-persistent) partition: no "persist:" prefix → nothing written to disk by Chromium. */
const TOR_PARTITION = 'jiv-tor';
const isPersistentPartition = (p) => /^persist:/.test(String(p));
/** Permissions in Tor windows: everything that can reveal the device or location is denied. */
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
const permissionAllowed = (perm) => ALLOWED_PERMISSIONS.has(String(perm));
const WEBRTC_POLICY = 'disable_non_proxied_udp';

/** Browser settings forced in Tor windows (whatever the user chose for normal windows). */
function forcedSettings(b) {
  const x = JSON.parse(JSON.stringify(b || {}));
  x.passwords = { offer: false, autofill: false };
  x.addressAutofill = false;
  x.extensions = { enabled: false, paths: [] };
  x.httpsFirst = true;
  x.cookies = 'block3p';
  x.spellcheck = false;
  x.doNotTrack = false;
  if (x.search && typeof x.search === 'object') x.search = { ...x.search, remoteSuggest: false, jivDefault: false };
  x.permDefaults = { camera: 'block', microphone: 'block', geolocation: 'block', notifications: 'block', popups: 'block', clipboard: 'block', midi: 'block' };
  x.downloads = { ...(x.downloads || {}), ask: true, parallelAccelerated: false, maxConcurrent: 1, segmentedEngine: false }; // Tor: Chromium's single-connection download
  x.downloadPower = { keepAwakeWhileDownloading: false, keepAwakeOnBattery: false, continueInTray: false };
  x.startup = { mode: 'newtab', pages: [] };
  x.itr = { autoCheckRules: false };
  x.theme = 'dark';
  return x;
}

/** Letterboxing (like Tor Browser): page area rounded down to 200×100 steps (max 1400×900), centred. */
function letterbox(w, h, { stepW = 200, stepH = 100, maxW = 1400, maxH = 900 } = {}) {
  const W = Math.max(0, Math.floor(w)); const H = Math.max(0, Math.floor(h));
  const lw = Math.max(Math.min(stepW, W), Math.min(maxW, Math.floor(W / stepW) * stepW));
  const lh = Math.max(Math.min(stepH, H), Math.min(maxH, Math.floor(H / stepH) * stepH));
  return { width: lw, height: lh, x: Math.floor((W - lw) / 2), y: Math.floor((H - lh) / 2) };
}

/**
 * Onion services often need longer than Chromium's 30 s SOCKS connect timeout the first time (the rendezvous circuit is
 * still being built). One automatic retry per URL (a plain GET via loadURL – never a form re-post), at most once every
 * 3 minutes; afterwards the user reloads. `seen` is a per-tab Map.
 */
const ONION_RETRY_CODES = new Set([-7, -118]); // ERR_TIMED_OUT, ERR_CONNECTION_TIMED_OUT
function shouldRetryOnion(seen, url, code, now = Date.now()) {
  if (!ONION_RETRY_CODES.has(Number(code)) || !isOnionUrl(url)) return false;
  const last = seen.get(url); if (last && now - last < 180000) return false;
  seen.set(url, now); if (seen.size > 50) seen.delete(seen.keys().next().value);
  return true;
}
const ONION_RE = /^(?:[a-z2-7]{56})\.onion$/i;
function isOnionHost(h) { return /\.onion$/i.test(String(h || '')); }
function isOnionUrl(u) { try { return isOnionHost(new URL(String(u)).hostname); } catch { return false; } }
function isValidOnionHost(h) { const parts = String(h || '').toLowerCase().split('.'); return parts.length >= 2 && ONION_RE.test(parts.slice(-2).join('.')); }

// ---------------------------------------------------------------- bridges / pluggable transports
const BRIDGE_MODES = ['none', 'obfs4', 'snowflake', 'meek', 'custom'];
/** One bridge line per row; "Bridge " prefix allowed; only known transports or plain IP:port lines; no newlines/specials. */
function sanitizeBridgeLines(text) {
  const out = [];
  for (let l of String(text || '').split(/\r?\n/)) {
    l = l.trim().replace(/^bridge\s+/i, '');
    if (!l || l.startsWith('#')) continue;
    if (l.length > 1500 || /[^\x20-\x7e]/.test(l)) continue;
    if (!/^((obfs4|meek_lite|snowflake|webtunnel|conjure|scramblesuit)\s+)?(\[[0-9a-f:]+\]|\d{1,3}(\.\d{1,3}){3}):\d{1,5}(\s|$)/i.test(l)) continue;
    out.push(l); if (out.length >= 20) break;
  }
  return out;
}
function sanitizeTorSettings(s) {
  const t = s && typeof s === 'object' ? s : {};
  return { bridges: BRIDGE_MODES.includes(t.bridges) ? t.bridges : 'none', custom: sanitizeBridgeLines(Array.isArray(t.custom) ? t.custom.join('\n') : t.custom), firstRunSeen: t.firstRunSeen === true };
}
/** pt_config.json from the expert bundle → { transports: {lyrebird, snowflake}, bridges: {obfs4:[], snowflake:[], meek:[]} } */
function parsePtConfig(json) {
  let j = json; if (typeof j === 'string') { try { j = JSON.parse(j); } catch { return null; } }
  if (!j || typeof j !== 'object' || !j.pluggableTransports || !j.bridges) return null;
  return { transports: j.pluggableTransports, bridges: j.bridges, recommendedDefault: j.recommendedDefault || 'obfs4' };
}
const transportOf = (line) => { const m = /^([a-z_0-9]+)\s/i.exec(line); return m && !/^\d/.test(m[1]) ? m[1].toLowerCase() : null; };

/** torrc text. Every value comes from Jiv, never from a web page; bridge lines are sanitized. */
function buildTorrc({ dataDir, socksPort, controlPort, cookieFile, geoip, geoip6, ownerPid, tor = {}, pt = null, ptDir = '', win = process.platform === 'win32' }) {
  const q = (p) => `"${String(p).replace(/\\/g, '/').replace(/"/g, '')}"`;
  const lines = [
    '# Written by Jiv Browser for its Tor windows. Regenerated on every start.',
    `DataDirectory ${q(dataDir)}`,
    `SocksPort 127.0.0.1:${Number(socksPort)} IsolateDestAddr`,
    `ControlPort 127.0.0.1:${Number(controlPort)}`,
    'CookieAuthentication 1',
    `CookieAuthFile ${q(cookieFile)}`,
    'ClientOnly 1', 'AvoidDiskWrites 1', 'Log notice stdout', 'SafeSocks 1', 'TestSocks 0', 'DormantCanceledByStartup 1',
    'ClientRejectInternalAddresses 1',
  ];
  if (ownerPid) lines.push(`__OwningControllerProcess ${Number(ownerPid)}`);
  if (geoip) lines.push(`GeoIPFile ${q(geoip)}`);
  if (geoip6) lines.push(`GeoIPv6File ${q(geoip6)}`);
  const st = sanitizeTorSettings(tor);
  let bridges = [];
  if (st.bridges === 'custom') bridges = st.custom;
  else if (st.bridges !== 'none' && pt && Array.isArray(pt.bridges[st.bridges])) bridges = pt.bridges[st.bridges];
  if (bridges.length) {
    const needed = new Set(bridges.map(transportOf).filter(Boolean));
    if (needed.size) {
      if (!pt) throw new Error('These bridges need pluggable transports, which are not bundled in this build.');
      // tor splits ClientTransportPlugin on spaces (no quoting), and install paths often contain spaces
      // ("C:\Program Files\…"), so the PT path is RELATIVE to tor's working directory (the folder tor.exe is in).
      const exe = (name) => `${ptDir || 'pluggable_transports'}/${name}${win && !/\.exe$/.test(name) ? '.exe' : ''}`;
      const fill = (s) => s.replace(/\$\{pt_path\}([\w.-]+)/g, (_, n) => exe(n));
      const lyrebird = ['meek_lite', 'obfs2', 'obfs3', 'obfs4', 'scramblesuit', 'webtunnel'];
      if ([...needed].some((t) => lyrebird.includes(t)) && pt.transports.lyrebird) lines.push(fill(pt.transports.lyrebird));
      if (needed.has('snowflake') && pt.transports.snowflake) lines.push(fill(pt.transports.snowflake));
      if (needed.has('conjure') && pt.transports.conjure) lines.push(fill(pt.transports.conjure));
    }
    lines.push('UseBridges 1', ...bridges.map((b) => `Bridge ${b}`));
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- tor output / control protocol parsing
/** "… [notice] Bootstrapped 45% (requesting_descriptors): Asking for relay descriptors" → {progress, tag, summary} */
function parseBootstrapLine(line) {
  const m = /Bootstrapped (\d{1,3})%(?: \(([\w-]+)\))?: (.*)$/.exec(String(line || ''));
  return m ? { progress: Math.min(100, Number(m[1])), tag: m[2] || '', summary: m[3].trim().slice(0, 160) } : null;
}
/** status/bootstrap-phase value: NOTICE BOOTSTRAP PROGRESS=100 TAG=done SUMMARY="Done" */
function parseBootstrapPhase(v) {
  const s = String(v || ''); const p = /PROGRESS=(\d+)/.exec(s); if (!p) return null;
  const tag = (/TAG=([\w-]+)/.exec(s) || [])[1] || ''; const summary = (/SUMMARY="((?:[^"\\]|\\.)*)"/.exec(s) || [])[1] || '';
  const warn = /^WARN/.test(s) ? ((/WARNING="((?:[^"\\]|\\.)*)"/.exec(s) || [])[1] || 'warning') : '';
  return { progress: Math.min(100, Number(p[1])), tag, summary, warning: warn };
}
/**
 * Incremental control-port reply parser (tor control-spec §2.3). push(chunk) → array of complete replies:
 * { code: '250', ok: true, lines: ['version=…', …], data: { key: value } }
 */
function createReplyParser() {
  let buf = ''; let cur = null; let inData = null;
  return function push(chunk) {
    buf += String(chunk); const out = [];
    let i;
    while ((i = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (!cur) cur = { lines: [], data: {} };
      if (inData) { if (line === '.') { cur.data[inData.key] = inData.val.join('\n'); cur.lines.push(`${inData.key}=${inData.val.join('\n')}`); inData = null; } else inData.val.push(line.startsWith('..') ? line.slice(1) : line); continue; }
      const m = /^(\d{3})([ +-])(.*)$/.exec(line); if (!m) continue;
      const [, code, sep, rest] = m;
      if (sep === '+') { const k = rest.replace(/=$/, ''); inData = { key: k, val: [] }; continue; }
      const kv = /^([\w/.:-]+)=(.*)$/.exec(rest); if (kv) cur.data[kv[1]] = kv[2];
      cur.lines.push(rest);
      if (sep === ' ') { cur.code = code; cur.ok = code[0] === '2'; cur.async = code === '650'; out.push(cur); cur = null; }
    }
    return out;
  };
}
/** Quote a control-protocol string argument. */
const quoteArg = (s) => `"${String(s).replace(/[\\"]/g, (c) => '\\' + c).replace(/[\r\n]/g, '')}"`;
/** circuit-status → [{id, status, path:[{fp, name}], purpose}] */
function parseCircuitStatus(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^(\d+) (\w+) (\S+)(.*)$/.exec(line.trim()); if (!m) continue;
    const hops = m[3].split(',').map((h) => { const x = /^\$([0-9A-F]{40})(?:[~=](\w+))?$/i.exec(h); return x ? { fp: x[1].toUpperCase(), name: x[2] || '' } : null; }).filter(Boolean);
    const purpose = (/PURPOSE=(\S+)/.exec(m[4]) || [])[1] || '';
    out.push({ id: m[1], status: m[2], path: hops, purpose });
  }
  return out;
}
/** ns/id/<fp> → the relay's IPv4 address ("r name id digest date time IP orport dirport") */
function relayIpFromNs(text) { const m = /^r \S+ \S+ \S+ \S+ \S+ (\d{1,3}(?:\.\d{1,3}){3}) /m.exec(String(text || '')); return m ? m[1] : null; }

module.exports = {
  TOR_VERSION, BUNDLES, bundleUrl, ARCHIVE_URL, chromiumSwitches, proxyConfig, configureTorProxy, TOR_PARTITION, isPersistentPartition, permissionAllowed, WEBRTC_POLICY,
  forcedSettings, letterbox, isOnionHost, isOnionUrl, isValidOnionHost, shouldRetryOnion, BRIDGE_MODES, sanitizeBridgeLines, sanitizeTorSettings, parsePtConfig, buildTorrc,
  parseBootstrapLine, parseBootstrapPhase, createReplyParser, quoteArg, parseCircuitStatus, relayIpFromNs, transportOf,
};
