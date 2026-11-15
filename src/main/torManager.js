'use strict';
/**
 * Tor process manager for Jiv's Tor windows (main process of the Tor window only).
 *  - starts the bundled tor (Windows: resources/tor/tor.exe from the official expert bundle) with a torrc that Jiv
 *    writes: own DataDirectory in userData, 127.0.0.1-only SocksPort / ControlPort, cookie auth,
 *    __OwningControllerProcess (tor exits by itself if Jiv dies) and optional bridges;
 *  - reads bootstrap progress (stdout + STATUS_CLIENT events), New identity (SIGNAL NEWNYM), exit-relay country;
 *  - stops tor on quit (SIGNAL HALT, then kill).
 * Nothing here talks to the network directly; tor does.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const T = require('../shared/torConfig');

/** Where tor lives: JIV_TOR_BINARY override → packaged resources/tor → dev vendor/tor/<platform> → system tor (Linux QA). */
function findTor({ env = process.env, resourcesPath = process.resourcesPath || '', appPath = '', platform = process.platform, exists = fs.existsSync } = {}) {
  const exe = platform === 'win32' ? 'tor.exe' : 'tor';
  const plat = platform === 'win32' ? 'win-x64' : 'linux-x64';
  const cands = [];
  if (env.JIV_TOR_BINARY) cands.push({ bin: env.JIV_TOR_BINARY, source: 'JIV_TOR_BINARY' });
  if (resourcesPath) cands.push({ bin: path.join(resourcesPath, 'tor', 'tor', exe), source: 'bundled' });
  if (appPath) cands.push({ bin: path.join(appPath, 'vendor', 'tor', plat, 'tor', exe), source: 'vendor' });
  if (platform !== 'win32') for (const p of ['/usr/bin/tor', '/usr/sbin/tor', '/usr/local/bin/tor']) cands.push({ bin: p, source: 'system' });
  for (const c of cands) {
    if (!exists(c.bin)) continue;
    const torDir = path.dirname(c.bin); const root = path.dirname(torDir);
    const ptDir = path.join(torDir, 'pluggable_transports');
    const ptJson = path.join(ptDir, 'pt_config.json');
    return { ...c, torDir, ptConfigFile: exists(ptJson) ? ptJson : null, geoip: exists(path.join(root, 'data', 'geoip')) ? path.join(root, 'data', 'geoip') : null, geoip6: exists(path.join(root, 'data', 'geoip6')) ? path.join(root, 'data', 'geoip6') : null };
  }
  return null;
}

/** Minimal tor control-port client over a connected socket. */
function createTorControl(socket) {
  const parse = T.createReplyParser(); const waiting = []; const listeners = [];
  let closed = false;
  socket.setEncoding && socket.setEncoding('latin1');
  socket.on('data', (d) => {
    for (const r of parse(d)) {
      if (r.async) { for (const f of listeners) { try { f(r); } catch { /* ignore */ } } continue; }
      const w = waiting.shift(); if (w) w.resolve(r);
    }
  });
  const fail = (e) => { closed = true; while (waiting.length) waiting.shift().reject(e); };
  socket.on('close', () => fail(new Error('Tor control connection closed')));
  socket.on('error', (e) => fail(e));
  function command(line) {
    if (closed) return Promise.reject(new Error('Tor control connection closed'));
    if (/[\r\n]/.test(line)) return Promise.reject(new Error('bad control command'));
    return new Promise((resolve, reject) => { waiting.push({ resolve, reject }); socket.write(line + '\r\n'); });
  }
  async function ok(line) { const r = await command(line); if (!r.ok) throw new Error(`Tor: ${r.lines.join(' ').slice(0, 200)}`); return r; }
  return {
    command, ok,
    authenticate: (cookie) => ok(`AUTHENTICATE ${Buffer.from(cookie).toString('hex')}`),
    getInfo: async (key) => { const r = await ok(`GETINFO ${key}`); return r.data[key]; },
    signal: (sig) => ok(`SIGNAL ${sig}`),
    onEvent: (f) => listeners.push(f),
    close: () => { try { socket.end(); } catch { /* ignore */ } },
    get closed() { return closed; },
  };
}

/**
 * @param {object} o
 * @param {object} o.tor           findTor() result (bin, torDir, ptConfigFile, geoip…)
 * @param {string} o.dataDir       e.g. <userData>/tor-data
 * @param {number} o.socksPort / o.controlPort
 * @param {object} [o.settings]    { bridges, custom }
 * @param {Function} [o.onStatus]  status → UI
 * @param {Function} [o.spawn] [o.connect] [o.prefixArgs]  injection for tests (fake tor binary)
 */
function createTorManager(o) {
  const spawn = o.spawn || require('child_process').spawn;
  const connect = o.connect || ((port) => require('net').connect({ host: '127.0.0.1', port }));
  const onStatus = o.onStatus || (() => {});
  let child = null; let ctl = null; let stopping = false;
  let st = { state: 'stopped', progress: 0, summary: '', warning: '', log: [] };
  const set = (p) => { st = { ...st, ...p }; onStatus(publicStatus()); };
  const publicStatus = () => ({ state: st.state, progress: st.progress, summary: st.summary, warning: st.warning, bridges: (o.settings && o.settings.bridges) || 'none', socksPort: o.socksPort, source: o.tor && o.tor.source });
  const cookieFile = path.join(o.dataDir, 'control_auth_cookie');

  function writeTorrc() {
    fs.mkdirSync(o.dataDir, { recursive: true, mode: 0o700 });
    let pt = null; if (o.tor.ptConfigFile) { try { pt = T.parsePtConfig(fs.readFileSync(o.tor.ptConfigFile, 'utf8')); } catch { pt = null; } }
    const torrc = T.buildTorrc({ dataDir: o.dataDir, socksPort: o.socksPort, controlPort: o.controlPort, cookieFile, geoip: o.tor.geoip, geoip6: o.tor.geoip6, ownerPid: o.ownerPid || process.pid, tor: o.settings || {}, pt, ptDir: 'pluggable_transports', win: o.platform ? o.platform === 'win32' : process.platform === 'win32' });
    const file = path.join(o.dataDir, 'torrc'); fs.writeFileSync(file, torrc, { mode: 0o600 });
    try { fs.rmSync(cookieFile, { force: true }); } catch { /* ignore */ }
    return file;
  }

  async function attachControl() {
    const t0 = Date.now();
    for (;;) {
      if (stopping || !child) return;
      if (fs.existsSync(cookieFile)) {
        try {
          const sock = connect(o.controlPort);
          await new Promise((res, rej) => { sock.once('connect', res); sock.once('error', rej); });
          const c = createTorControl(sock);
          await c.authenticate(fs.readFileSync(cookieFile));
          await c.ok('TAKEOWNERSHIP'); await c.ok('RESETCONF __OwningControllerProcess');
          c.onEvent((r) => { for (const l of r.lines) { const b = T.parseBootstrapPhase(l.replace(/^STATUS_CLIENT /, '')); if (b && /BOOTSTRAP/.test(l)) applyBootstrap(b); } });
          await c.ok('SETEVENTS STATUS_CLIENT');
          ctl = c;
          const b = T.parseBootstrapPhase(await c.getInfo('status/bootstrap-phase')); if (b) applyBootstrap(b);
          return;
        } catch { /* tor not listening yet */ }
      }
      if (Date.now() - t0 > (o.controlTimeoutMs || 60000)) { set({ warning: 'Could not open Tor’s control port (New identity and circuit info are unavailable).' }); return; }
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  function applyBootstrap(b) {
    if (st.state === 'error' || st.state === 'stopped') return;
    set({ progress: Math.max(b.progress, b.progress === 0 ? 0 : st.progress), summary: b.summary || st.summary, warning: b.warning || '', state: b.progress >= 100 ? 'ready' : 'connecting' });
  }

  function start() {
    if (child) return publicStatus();
    if (!o.tor || !o.tor.bin) { set({ state: 'error', summary: 'Tor is not included in this build.' }); return publicStatus(); }
    stopping = false;
    let torrc; try { torrc = writeTorrc(); } catch (e) { set({ state: 'error', summary: e.message }); return publicStatus(); }
    set({ state: 'connecting', progress: 0, summary: 'Starting Tor…', warning: '' });
    const args = [...(o.prefixArgs || []), '-f', torrc, '--defaults-torrc', path.join(o.dataDir, 'torrc-defaults.empty')];
    try { fs.writeFileSync(path.join(o.dataDir, 'torrc-defaults.empty'), ''); } catch { /* ignore */ }
    const env = { ...process.env, ...(o.env || {}) };
    if ((o.platform || process.platform) === 'linux') env.LD_LIBRARY_PATH = [o.tor.torDir, env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    try { child = spawn(o.tor.bin, args, { cwd: o.tor.torDir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); } catch (e) { set({ state: 'error', summary: `Tor could not start: ${e.message}` }); return publicStatus(); }
    let buf = '';
    const onOut = (d) => {
      buf += String(d); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        st.log = [...st.log.slice(-39), line.replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, 'x.x.x.x').slice(0, 300)]; // no IPs in the visible log
        const b = T.parseBootstrapLine(line); if (b) applyBootstrap(b);
        if (/\[(warn|err)\]/.test(line) && !/Bootstrapped/.test(line) && st.state !== 'ready') set({ warning: line.replace(/^.*\[(warn|err)\]\s*/, '').replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, 'x.x.x.x').slice(0, 200) });
      }
    };
    child.stdout.on('data', onOut); child.stderr.on('data', onOut);
    child.on('error', (e) => { child = null; set({ state: 'error', summary: `Tor could not start: ${e.code || e.message}` }); });
    child.on('exit', (code, sig) => { child = null; if (ctl) { ctl.close(); ctl = null; } if (stopping) set({ state: 'stopped', progress: 0, summary: 'Tor stopped.' }); else set({ state: 'error', summary: `Tor exited unexpectedly (${sig || 'code ' + code}).` }); });
    attachControl();
    return publicStatus();
  }

  async function stop() {
    stopping = true;
    const c = child; if (!c) { set({ state: 'stopped' }); return; }
    try { if (ctl) await Promise.race([ctl.signal('HALT'), new Promise((r) => setTimeout(r, 1500))]); } catch { /* exiting */ }
    await new Promise((res) => { if (!child) return res(); const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch { /* ignore */ } res(); }, 2500); c.once('exit', () => { clearTimeout(t); res(); }); try { c.kill(); } catch { /* ignore */ } });
  }
  /** Synchronous last resort on process exit. */
  function killNow() { stopping = true; if (child) { try { child.kill('SIGKILL'); } catch { /* ignore */ } } }

  async function newIdentity() {
    if (!ctl) throw new Error('Tor is not connected yet.');
    await ctl.signal('NEWNYM');
    return { ok: true };
  }
  async function circuit() {
    if (!ctl) return null;
    const circs = T.parseCircuitStatus(await ctl.getInfo('circuit-status')).filter((c) => c.status === 'BUILT' && /GENERAL|^$/.test(c.purpose) && c.path.length >= 3);
    const c = circs[circs.length - 1]; if (!c) return { hops: 0, path: [] };
    const exit = c.path[c.path.length - 1];
    let country = '';
    try { const ip = T.relayIpFromNs(await ctl.getInfo(`ns/id/${exit.fp}`)); if (ip) country = String(await ctl.getInfo(`ip-to-country/${ip}`) || '').replace(/[^a-z?]/gi, '').slice(0, 3); } catch { /* geoip missing */ }
    return { hops: c.path.length, path: c.path.map((h, i) => ({ name: h.name, country: i === c.path.length - 1 ? country : '' })), exit: { name: exit.name, country } };
  }
  return { start, stop, killNow, newIdentity, circuit, status: publicStatus, log: () => st.log.slice(), get running() { return !!child; }, _writeTorrc: writeTorrc };
}

/**
 * Open (then close) a SOCKS5 connection to host:port through Tor, without sending any application data. Onion services
 * can take a minute to answer the first time – longer than Chromium's 30 s SOCKS timeout – and once Tor has built the
 * rendezvous circuit here, the browser's own retry connects quickly. Resolves true on success.
 */
function warmSocks({ socksPort, host, port, timeoutMs = 120000, connect = (p) => require('net').connect({ host: '127.0.0.1', port: p }) }) {
  return new Promise((resolve) => {
    const h = Buffer.from(String(host || ''), 'latin1');
    if (!h.length || h.length > 255 || /[^a-z0-9.-]/i.test(String(host))) { resolve(false); return; }
    const p = Number(port) || 80;
    const sock = connect(socksPort); let stage = 0; let buf = Buffer.alloc(0); let done = false;
    const finish = (ok) => { if (done) return; done = true; clearTimeout(timer); try { sock.destroy(); } catch { /* ignore */ } resolve(ok); };
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.on('error', () => finish(false)); sock.on('close', () => finish(false));
    sock.on('connect', () => sock.write(Buffer.from([5, 1, 0])));
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2) {
        if (buf[0] !== 5 || buf[1] !== 0) return finish(false);
        buf = buf.subarray(2); stage = 1;
        sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([(p >> 8) & 255, p & 255])]));
      }
      if (stage === 1 && buf.length >= 2) finish(buf[0] === 5 && buf[1] === 0);
      return undefined;
    });
  });
}

/** Two free localhost ports (asked from the OS, then released; tor binds them right after). */
async function freePorts(n = 2, netMod = require('net')) {
  const out = [];
  while (out.length < n) {
    const p = await new Promise((res, rej) => { const s = netMod.createServer(); s.unref(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
    if (!out.includes(p)) out.push(p);
  }
  return out;
}
const randomToken = () => crypto.randomBytes(8).toString('hex');

module.exports = { findTor, createTorControl, createTorManager, freePorts, randomToken, warmSocks };
