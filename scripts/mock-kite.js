'use strict';
/**
 * Local MOCK Kite Connect server for QA and latency benchmarks – loopback only, fake money, fake orders.
 *
 *   REST  https://127.0.0.1:<port>   (self-signed CA written to <dir>/ca.pem – pass it explicitly; TLS stays verified)
 *   WS    ws://127.0.0.1:<wsPort>    (order postbacks {type:'order'} + 44-byte quote ticks + 1 s heartbeats)
 *   Login http://127.0.0.1:<wsPort>/connect/login   (one "Authorize" button → redirect with request_token)
 *
 * Every connection goes through a latency proxy that delays each chunk by a random one-way delay, so a round
 * trip costs 20–60 ms and a fresh TLS handshake costs extra round trips – like a real internet path.
 * The server closes idle keep-alive sockets after keepAliveMs (default 15 s) like a real load balancer.
 *
 * CLI:  node scripts/mock-kite.js [--port 8443] [--ws-port 8444] [--rtt 20-60] [--keepalive 15000] [--dir /tmp/jiv-mock-kite]
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const qa = require('../src/shared/trading/qaFaults');
const qaStream = require('../src/shared/trading/qaStream');

const MOCK = { apiKey: 'mockapikey01', apiSecret: 'mockapisecret0001', accessToken: 'mockaccesstoken0001', userId: 'MK0001' };
const INSTRUMENTS = [
  { instrument_token: 738561, exchange_token: 2885, tradingsymbol: 'RELIANCE', name: 'RELIANCE INDUSTRIES', last_price: 1412.5, tick_size: 0.1, lot_size: 1, instrument_type: 'EQ', segment: 'NSE', exchange: 'NSE' },
  { instrument_token: 408065, exchange_token: 1594, tradingsymbol: 'INFY', name: 'INFOSYS', last_price: 1525.3, tick_size: 0.1, lot_size: 1, instrument_type: 'EQ', segment: 'NSE', exchange: 'NSE' },
  { instrument_token: 2953217, exchange_token: 11536, tradingsymbol: 'TCS', name: 'TATA CONSULTANCY SERV', last_price: 3120.4, tick_size: 0.1, lot_size: 1, instrument_type: 'EQ', segment: 'NSE', exchange: 'NSE' },
  { instrument_token: 779521, exchange_token: 3045, tradingsymbol: 'SBIN', name: 'STATE BANK OF INDIA', last_price: 812.35, tick_size: 0.05, lot_size: 1, instrument_type: 'EQ', segment: 'NSE', exchange: 'NSE' },
  { instrument_token: 341249, exchange_token: 1333, tradingsymbol: 'HDFCBANK', name: 'HDFC BANK', last_price: 1688.2, tick_size: 0.1, lot_size: 1, instrument_type: 'EQ', segment: 'NSE', exchange: 'NSE' },
  { instrument_token: 2714625, exchange_token: 10604, tradingsymbol: 'BHARTIARTL', name: 'BHARTI AIRTEL', last_price: 1890.6, tick_size: 0.1, lot_size: 1, instrument_type: 'EQ', segment: 'NSE', exchange: 'NSE' },
  // v0.12 Quick scalp: a ~₹164 stock with the NSE ₹0.01 tick (price < ₹250) for the opening ±paisa stream
  { instrument_token: 758529, exchange_token: 2963, tradingsymbol: 'SAIL', name: 'STEEL AUTHORITY OF INDIA', last_price: 164.2, tick_size: 0.01, lot_size: 1, instrument_type: 'EQ', segment: 'NSE', exchange: 'NSE' },
  { instrument_token: 13368834, exchange_token: 52222, tradingsymbol: 'NIFTY26NOVFUT', name: 'NIFTY', last_price: 25810, tick_size: 0.1, lot_size: 75, instrument_type: 'FUT', segment: 'NFO-FUT', exchange: 'NFO', expiry: '2026-11-24' },
];
const OPEN = ['OPEN', 'TRIGGER PENDING', 'AMO REQ RECEIVED'];

/**
 * Real Kite shape: GET /instruments/historical/{token}/{interval}?from=yyyy-mm-dd hh:mm:ss&to=… →
 * { status:'success', data:{ candles:[["2026-11-19T00:00:00+0530", open, high, low, close, volume], …] } }.
 * Deterministic per token (seeded walk that ends at the current mock LTP); weekdays only; intraday 09:15–15:29 IST.
 */
function historicalCandles(inst, interval, from, to, ltp) {
  const step = { minute: 1, '3minute': 3, '5minute': 5, '10minute': 10, '15minute': 15, '30minute': 30, '60minute': 60, day: 1440 }[interval]; if (!step) return [];
  const ist = (s) => Date.parse(String(s).replace(' ', 'T') + (String(s).length <= 10 ? 'T00:00:00' : '') + '+05:30');
  const t0 = ist(from); const t1 = Math.min(ist(to), Date.now() + 5.5 * 3600e3); if (!(t1 > t0)) return [];
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (ms) => { const d = new Date(ms + 5.5 * 3600e3); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00+0530`; };
  const times = [];
  for (let day = Math.floor((t0 + 5.5 * 3600e3) / 86400e3) * 86400e3 - 5.5 * 3600e3; day <= t1; day += 86400e3) {
    const dow = new Date(day + 5.5 * 3600e3).getUTCDay(); if (dow === 0 || dow === 6) continue;
    if (step === 1440) { if (day >= t0 - 86400e3) times.push(day); continue; }
    for (let m = 555; m < 930; m += step) { const t = day + m * 60e3; if (t >= t0 && t <= t1) times.push(t); }
  }
  const keep = times.slice(-2000); let seed = inst.instrument_token % 2147483647 || 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const vol = step === 1440 ? 0.016 : 0.0015 * Math.sqrt(step); const drift = (inst.instrument_token % 3 === 0 ? -1 : 1) * vol * 0.12;
  const rets = keep.map(() => drift + (rnd() - 0.5) * 2 * vol); let px = Number(ltp) || inst.last_price; const closes = new Array(keep.length);
  for (let k = keep.length - 1; k >= 0; k--) { closes[k] = px; px = px / (1 + rets[k]); }
  const r2 = (x) => Math.round(x / inst.tick_size) * inst.tick_size;
  return keep.map((t, k) => {
    const c = closes[k]; const o = k ? closes[k - 1] * (1 + (rnd() - 0.5) * vol * 0.6) : c * (1 - rets[k]); const hi = Math.max(o, c) * (1 + rnd() * vol * 0.8); const lo = Math.min(o, c) * (1 - rnd() * vol * 0.8);
    return [stamp(t), +r2(o).toFixed(2), +r2(hi).toFixed(2), +r2(lo).toFixed(2), +r2(c).toFixed(2), Math.round((step === 1440 ? 2e6 : 2e4) * (0.5 + rnd()))];
  });
}

// ---------- certs (self-signed CA + leaf for 127.0.0.1/localhost) ----------
function ensureCerts(dir) {
  fs.mkdirSync(dir, { recursive: true }); const f = (n) => path.join(dir, n);
  if (fs.existsSync(f('ca.pem')) && fs.existsSync(f('key.pem')) && fs.existsSync(f('cert.pem'))) return { ca: f('ca.pem'), key: fs.readFileSync(f('key.pem')), cert: fs.readFileSync(f('cert.pem')) };
  const run = (args) => execFileSync('openssl', args, { stdio: 'pipe' });
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('ca.key'), '-out', f('ca.pem'), '-days', '30', '-subj', '/CN=Jiv Mock Kite CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
  run(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('key.pem'), '-out', f('leaf.csr'), '-subj', '/CN=127.0.0.1']);
  fs.writeFileSync(f('leaf.ext'), 'subjectAltName=IP:127.0.0.1,DNS:localhost\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n');
  run(['x509', '-req', '-in', f('leaf.csr'), '-CA', f('ca.pem'), '-CAkey', f('ca.key'), '-CAcreateserial', '-out', f('cert.pem'), '-days', '30', '-extfile', f('leaf.ext')]);
  return { ca: f('ca.pem'), key: fs.readFileSync(f('key.pem')), cert: fs.readFileSync(f('cert.pem')) };
}

// ---------- latency proxy ----------
function latencyProxy(targetPort, { rtt = [20, 60], rand = Math.random } = {}) {
  const oneWay = () => (rtt[0] + rand() * (rtt[1] - rtt[0])) / 2;
  const socks = new Set();
  const pipeDelayed = (from, to) => { let last = 0; from.on('data', (c) => { const at = Math.max(last, Date.now() + oneWay()); last = at; setTimeout(() => { if (!to.destroyed) to.write(c); }, at - Date.now()); }); from.on('end', () => { setTimeout(() => to.end(), Math.max(0, last - Date.now()) + 1); }); from.on('error', () => to.destroy()); from.on('close', () => setTimeout(() => to.destroy(), Math.max(0, last - Date.now()) + 2)); };
  const srv = net.createServer((client) => {
    client.setNoDelay(true); const up = net.connect(targetPort, '127.0.0.1'); up.setNoDelay(true); socks.add(client); socks.add(up);
    client.on('close', () => socks.delete(client)); up.on('close', () => socks.delete(up));
    pipeDelayed(client, up); pipeDelayed(up, client);
  });
  srv.closeAll = () => { for (const s of socks) s.destroy(); };
  return srv;
}

// ---------- tiny WebSocket server (RFC 6455, text + binary frames out, masked frames in) ----------
function wsAccept(req, socket) {
  const k = req.headers['sec-websocket-key']; if (!k) { socket.destroy(); return null; }
  const acc = crypto.createHash('sha1').update(k + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acc}\r\n\r\n`); socket.setNoDelay(true);
  const c = { socket, open: true, subs: new Set(), onText: null };
  c.send = (data, binary = false) => { if (!c.open) return; const b = Buffer.isBuffer(data) ? data : Buffer.from(String(data)); const n = b.length; const h = n < 126 ? Buffer.from([binary ? 0x82 : 0x81, n]) : n < 65536 ? Buffer.from([binary ? 0x82 : 0x81, 126, n >> 8, n & 255]) : null; if (!h) return; socket.write(Buffer.concat([h, b])); };
  let buf = Buffer.alloc(0);
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) break; const op = buf[0] & 15; let len = buf[1] & 127; let off = 2; const masked = buf[1] & 128;
      if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; } else if (len === 127) { socket.destroy(); return; }
      const mOff = off; if (masked) off += 4; if (buf.length < off + len) break;
      let p = buf.subarray(off, off + len); if (masked) { const m = buf.subarray(mOff, mOff + 4); p = Buffer.from(p.map((x, i) => x ^ m[i % 4])); }
      buf = buf.subarray(off + len);
      if (op === 8) { c.open = false; try { socket.end(Buffer.from([0x88, 0])); } catch { /* ignore */ } return; }
      if (op === 9) { socket.write(Buffer.concat([Buffer.from([0x8a, p.length]), p])); continue; }
      if (op === 1 && c.onText) c.onText(p.toString('utf8'));
    }
  });
  socket.on('close', () => { c.open = false; }); socket.on('error', () => { c.open = false; });
  return c;
}

function quotePacket(i, ltp, { buyQty = 5000, sellQty = 4800, open = i.last_price, close = i.last_price } = {}) {
  const b = Buffer.alloc(44); const p = (x) => Math.round(x * 100);
  b.writeUInt32BE(i.instrument_token, 0); b.writeInt32BE(p(ltp), 4); b.writeInt32BE(1, 8); b.writeInt32BE(p(ltp), 12); b.writeInt32BE(100000, 16); b.writeInt32BE(buyQty, 20); b.writeInt32BE(sellQty, 24);
  b.writeInt32BE(p(open), 28); b.writeInt32BE(p(Math.max(ltp, open) * 1.002), 32); b.writeInt32BE(p(Math.min(ltp, open) * 0.998), 36); b.writeInt32BE(p(close), 40);
  return b;
}
function frame(packets) { const parts = [Buffer.alloc(2)]; parts[0].writeInt16BE(packets.length, 0); for (const p of packets) { const l = Buffer.alloc(2); l.writeInt16BE(p.length, 0); parts.push(l, p); } return Buffer.concat(parts); }

/**
 * Start the mock. opts: { port, wsPort, rtt:[lo,hi], keepAliveMs, dir, fillMs:[lo,hi], openAt (epoch ms; regular orders before it are rejected "markets closed"), seed: true, ticks: true, rateLimit: 10,
 *   openStream (true | 'all' | { symbols, everyMs, amp }: ±paisa opening ticks), preopen (v0.13: before openAt quotes carry the
 *   pre-open IEP in ohlc.open, last_price = yesterday's close and a buy/sell imbalance; at openAt the price opens at the IEP),
 *   faults (v0.13: true = shared/trading/qaFaults.js FAULTS, or a table: margin / circuit rejects, slow fills on entries),
 *   scenarios (v0.13.1 order-safety QA; each value is true = every symbol, or an array of symbols):
 *     wsBeforeRest   – the WebSocket postbacks (OPEN, then the fill) are sent before the REST reply (reply held wsLeadMs, default 120)
 *     rest400Margin  – entries are refused at the REST level: HTTP 400 InputException "Insufficient funds…" (no order created)
 *     hangAfterLand  – the order is created and works normally, but the REST reply is held hangMs (default 15000) – past the client timeout
 *                      (hangCount: only the first N such orders)
 *     slReject       – SL / SL-M orders are accepted (200) and then REJECTED by RMS over the WebSocket }
 */
async function startMockKite(opts = {}) {
  const o = { port: 0, wsPort: 0, rtt: [20, 60], keepAliveMs: 15000, dir: path.join(os.tmpdir(), 'jiv-mock-kite'), fillMs: [10, 40], openAt: 0, seed: true, ticks: true, rateLimit: 10, openStream: false, preopen: false, faults: false, ...opts };
  const faults = o.faults === true ? qa.FAULTS : o.faults || null;
  const sc = { wsLeadMs: 120, hangMs: 15000, ...(o.scenarios || {}) }; const hit = (v, sym) => v === true || (Array.isArray(v) && v.includes(sym));
  const preOpenNow = () => !!(o.preopen && o.openAt && Date.now() < o.openAt);
  const iep = (i) => qa.iepOf(i.last_price, i.tradingsymbol, i.tick_size);
  const certs = ensureCerts(o.dir);
  const st = { open: new Map(), orders: new Map(), pos: new Map(), ltp: new Map(INSTRUMENTS.map((i) => [i.instrument_token, i.last_price])), seq: 0, reqLog: [], conns: new Set(), stats: { requests: 0, tlsHandshakes: 0, orders: 0, rejected429: 0 } };
  const bySym = (ex, s) => INSTRUMENTS.find((i) => i.exchange === ex && i.tradingsymbol === s);
  const posKey = (o2) => `${o2.exchange}:${o2.tradingsymbol}:${o2.product}`;
  const push = (msg) => { for (const c of st.conns) c.send(JSON.stringify(msg)); };
  const pubOrder = (x) => ({ ...x });
  function fill(x, price) {
    x.status = 'COMPLETE'; x.filled_quantity = x.quantity; x.pending_quantity = 0; x.average_price = price; x.exchange_update_timestamp = new Date().toISOString();
    const k = posKey(x); const p = st.pos.get(k) || { tradingsymbol: x.tradingsymbol, exchange: x.exchange, instrument_token: x.instrument_token, product: x.product, quantity: 0, average_price: 0, realised: 0, buy_quantity: 0, sell_quantity: 0 };
    const sgn = x.transaction_type === 'BUY' ? 1 : -1; const q0 = p.quantity; const q1 = q0 + sgn * x.quantity;
    if (q0 === 0 || Math.sign(q0) === sgn) p.average_price = (Math.abs(q0) * p.average_price + x.quantity * price) / Math.abs(q1 || 1);
    else { const closed = Math.min(Math.abs(q0), x.quantity); p.realised += closed * (price - p.average_price) * Math.sign(q0); if (Math.abs(q1) > 0 && Math.sign(q1) !== Math.sign(q0)) p.average_price = price; }
    p.quantity = q1; if (sgn > 0) p.buy_quantity += x.quantity; else p.sell_quantity += x.quantity; st.pos.set(k, p);
    push({ type: 'order', data: pubOrder(x) });
  }
  const fillDelay = () => o.fillMs[0] + Math.random() * (o.fillMs[1] - o.fillMs[0]);
  function evaluate(x) {
    const ltp = st.ltp.get(x.instrument_token); if (!OPEN.includes(x.status) || x.status === 'AMO REQ RECEIVED') return;
    if (x.slowUntil && Date.now() < x.slowUntil) return; // v0.13 QA fault: a slow (unfilled) entry
    if (x.order_type === 'MARKET') return fill(x, ltp);
    if (x.order_type === 'LIMIT') { if ((x.transaction_type === 'BUY' && ltp <= x.price) || (x.transaction_type === 'SELL' && ltp >= x.price)) fill(x, x.transaction_type === 'BUY' ? Math.min(ltp, x.price) : Math.max(ltp, x.price)); return; }
    if (x.order_type === 'SL' || x.order_type === 'SL-M') { const hit = x.transaction_type === 'BUY' ? ltp >= x.trigger_price : ltp <= x.trigger_price; if (hit) fill(x, x.order_type === 'SL' ? x.price : ltp); }
  }
  function placeOrder(variety, b) {
    const i = bySym(b.exchange, b.tradingsymbol); if (!i) return [400, 'InputException', 'Invalid `tradingsymbol`.'];
    const q = Number(b.quantity); if (!(q > 0) || q % i.lot_size) return [400, 'InputException', `Quantity should be a multiple of lot size ${i.lot_size}.`];
    if ((b.order_type === 'MARKET' || b.order_type === 'SL-M') && !(Number(b.market_protection) === -1 || Number(b.market_protection) > 0)) return [400, 'InputException', 'Market orders without market protection are not allowed via API.'];
    for (const f of ['price', 'trigger_price']) if (b[f] != null && Math.abs(Math.round(Number(b[f]) / i.tick_size) * i.tick_size - Number(b[f])) > 1e-6) return [400, 'InputException', `Tick size for this script is ${i.tick_size}. Kindly enter ${f} in the multiple of tick size for this script.`];
    if (variety === 'regular' && o.openAt && Date.now() < o.openAt) return [400, 'InputException', 'Markets are closed right now. Use GTT for placing long standing orders instead.'];
    const isStop = b.order_type === 'SL' || b.order_type === 'SL-M';
    if (!isStop && hit(sc.rest400Margin, i.tradingsymbol)) { const need = q * (Number(b.price) || st.ltp.get(i.instrument_token)) / 5; st.stats.rest400 = (st.stats.rest400 || 0) + 1; return [400, 'InputException', `Insufficient funds. Required margin is ${need.toFixed(2)} but available margin is ${(need * 0.4).toFixed(2)}. Check the orderbook for open orders.`]; }
    const id = String(261115000000000 + (++st.seq)); const now = new Date().toISOString();
    const x = { order_id: id, variety, exchange: i.exchange, tradingsymbol: i.tradingsymbol, instrument_token: i.instrument_token, transaction_type: b.transaction_type, product: b.product, order_type: b.order_type, quantity: q, price: Number(b.price) || 0, trigger_price: Number(b.trigger_price) || 0, validity: b.validity || 'DAY', tag: b.tag || null, status: variety === 'amo' ? 'AMO REQ RECEIVED' : (b.order_type === 'SL' || b.order_type === 'SL-M') ? 'TRIGGER PENDING' : 'OPEN', filled_quantity: 0, pending_quantity: q, average_price: 0, order_timestamp: now, status_message: null };
    st.orders.set(id, x); st.stats.orders++;
    const f = faults && variety === 'regular' ? qa.faultFor({ ...b, ltp: st.ltp.get(i.instrument_token) }, faults) : null;
    if (f && f.reject) { x.status = 'REJECTED'; x.pending_quantity = 0; x.status_message = f.reject; st.stats.rejectedFaults = (st.stats.rejectedFaults || 0) + 1; setTimeout(() => push({ type: 'order', data: pubOrder(x) }), 2); return [200, null, { order_id: id }]; }
    if (f && f.slowFillMs) x.slowUntil = Date.now() + f.slowFillMs;
    if (isStop && hit(sc.slReject, i.tradingsymbol)) { x.status = 'REJECTED'; x.pending_quantity = 0; x.status_message = 'RMS:Rule: Check circuit limit including square off order exceeds for entity account-MK0001 across exchange across segment across product'; st.stats.slRejected = (st.stats.slRejected || 0) + 1; setTimeout(() => push({ type: 'order', data: pubOrder(x) }), 2); return [200, null, { order_id: id }]; }
    if (hit(sc.wsBeforeRest, i.tradingsymbol)) { push({ type: 'order', data: pubOrder(x) }); evaluate(x); st.stats.wsFirst = (st.stats.wsFirst || 0) + 1; return [200, null, { order_id: id }, sc.wsLeadMs]; }
    const hold = !isStop && hit(sc.hangAfterLand, i.tradingsymbol) && (sc.hangCount == null || sc.hangCount-- > 0) ? sc.hangMs : 0; if (hold) st.stats.hung = (st.stats.hung || 0) + 1;
    setTimeout(() => { push({ type: 'order', data: pubOrder(x) }); setTimeout(() => evaluate(x), fillDelay()); }, 2);
    return [200, null, { order_id: id }, hold];
  }
  const recent = [];
  function rateOk() { const t = Date.now(); while (recent.length && t - recent[0] >= 1000) recent.shift(); if (recent.length >= o.rateLimit) return false; recent.push(t); return true; }
  function handle(req, res, body) {
    st.stats.requests++; const u = new URL(req.url, 'https://127.0.0.1'); const p = u.pathname; const m = req.method;
    const send = (code, data, type) => { const j = code === 200 ? { status: 'success', data } : { status: 'error', message: data, error_type: type, data: null }; const s = JSON.stringify(j); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s), Date: new Date().toUTCString() }); res.end(s); };
    st.reqLog.push({ at: Date.now(), m, p }); if (st.reqLog.length > 500) st.reqLog.shift();
    if (m === 'HEAD' && p === '/') { res.writeHead(200, { Date: new Date().toUTCString(), 'Content-Length': 0 }); return res.end(); }
    if (p === '/session/token' && m === 'POST') { const b = new URLSearchParams(body); const ok = b.get('api_key') === MOCK.apiKey && b.get('checksum') === crypto.createHash('sha256').update(MOCK.apiKey + b.get('request_token') + MOCK.apiSecret).digest('hex'); return ok ? send(200, { user_id: MOCK.userId, user_name: 'Mock Trader', user_shortname: 'Mock', access_token: MOCK.accessToken, login_time: new Date().toISOString() }) : send(403, 'Invalid checksum', 'TokenException'); }
    if (req.headers.authorization !== `token ${MOCK.apiKey}:${MOCK.accessToken}`) return send(403, 'Incorrect `api_key` or `access_token`.', 'TokenException');
    if (p === '/session/token' && m === 'DELETE') return send(200, true);
    const om = p.match(/^\/orders\/(regular|amo|co|iceberg)(?:\/(\d+))?$/);
    if (om && ['POST', 'PUT', 'DELETE'].includes(m)) {
      if (!rateOk()) { st.stats.rejected429++; return send(429, 'Too many requests', 'NetworkException'); }
      const b = Object.fromEntries(new URLSearchParams(body));
      if (m === 'POST') { const [code, type, d, holdMs] = placeOrder(om[1], b); if (code === 200 && holdMs > 0) { const ht = setTimeout(() => { if (!res.writableEnded && !res.destroyed) send(200, d); }, holdMs); if (ht.unref) ht.unref(); return undefined; } return code === 200 ? send(200, d) : send(code, d, type); }
      const x = st.orders.get(om[2]); if (!x) return send(400, 'Order not found', 'InputException');
      if (!OPEN.includes(x.status)) return send(400, `Order cannot be ${m === 'PUT' ? 'modified' : 'cancelled'} as it is being processed or already ${x.status.toLowerCase()}.`, 'InputException');
      if (m === 'DELETE') { x.status = 'CANCELLED'; x.pending_quantity = 0; setTimeout(() => push({ type: 'order', data: pubOrder(x) }), 2); return send(200, { order_id: x.order_id }); }
      for (const k of ['price', 'trigger_price', 'quantity']) if (b[k] != null) x[k] = Number(b[k]); if (b.order_type) x.order_type = b.order_type; x.modified = (x.modified || 0) + 1;
      if ((x.order_type === 'LIMIT' || x.order_type === 'MARKET') && x.status !== 'AMO REQ RECEIVED') x.status = 'OPEN'; // an AMO stays queued until the open
      setTimeout(() => { push({ type: 'order', data: pubOrder(x) }); setTimeout(() => evaluate(x), fillDelay()); }, 2); return send(200, { order_id: x.order_id });
    }
    if (p === '/orders' && m === 'GET') return send(200, [...st.orders.values()].map(pubOrder));
    const oi = p.match(/^\/orders\/(\d+)$/); if (oi && m === 'GET') { const x = st.orders.get(oi[1]); return x ? send(200, [pubOrder(x)]) : send(400, 'Order not found', 'InputException'); }
    if (p === '/portfolio/positions') { const net = [...st.pos.values()].map((x) => { const ltp = st.ltp.get(x.instrument_token); const unreal = x.quantity * (ltp - x.average_price); return { ...x, last_price: ltp, unrealised: +unreal.toFixed(2), m2m: +unreal.toFixed(2), pnl: +(x.realised + unreal).toFixed(2) }; }); return send(200, { net, day: net }); }
    if (p === '/portfolio/holdings') return send(200, []);
    if (p.startsWith('/user/margins')) return send(200, { equity: { enabled: true, net: 250000, available: { cash: 250000, live_balance: 250000 }, utilised: { debits: 0 } } });
    if (p === '/user/profile') return send(200, { user_id: MOCK.userId, user_name: 'Mock Trader', email: 'mock@example.invalid', broker: 'MOCK', exchanges: ['NSE', 'NFO'] });
    if (p === '/gtt/triggers' && m === 'GET') return send(200, []);
    if (p === '/margins/orders') { let list = []; try { list = JSON.parse(body); } catch { /* ignore */ } return send(200, list.map((x) => ({ type: 'equity', tradingsymbol: x.tradingsymbol, exchange: x.exchange, total: +(x.quantity * (st.ltp.get((bySym(x.exchange, x.tradingsymbol) || {}).instrument_token) || x.price || 0) / (x.product === 'MIS' ? 5 : 1)).toFixed(2), charges: { total: 12.5 } })));
    }
    const hm = p.match(/^\/instruments\/historical\/(\d+)\/([a-z0-9]+)$/);
    if (hm && m === 'GET') {
      const i = INSTRUMENTS.find((x) => x.instrument_token === Number(hm[1])); if (!i) return send(400, 'Invalid instrument token', 'InputException');
      const from = u.searchParams.get('from'); const to = u.searchParams.get('to'); if (!from || !to) return send(400, 'Missing from/to', 'InputException');
      return send(200, { candles: historicalCandles(i, hm[2], from, to, st.ltp.get(i.instrument_token)) });
    }
    if (p.startsWith('/instruments')) { const ex = p.split('/')[2]; const head = 'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange'; const rows = INSTRUMENTS.filter((i) => !ex || i.exchange === ex).map((i) => [i.instrument_token, i.exchange_token, i.tradingsymbol, `"${i.name}"`, i.last_price, i.expiry || '', 0, i.tick_size, i.lot_size, i.instrument_type, i.segment, i.exchange].join(',')); const s = [head, ...rows].join('\n') + '\n'; res.writeHead(200, { 'Content-Type': 'text/csv' }); return res.end(s); }
    if (p === '/quote' || p === '/quote/ltp' || p === '/quote/ohlc') { const out = {}; for (const k of u.searchParams.getAll('i')) { const [ex, s] = k.split(':'); const i = bySym(ex, s); if (i) { const l = st.ltp.get(i.instrument_token); const po = preOpenNow(); const op = po ? iep(i) : (st.open.get(i.instrument_token) || i.last_price); const qq = o.preopen ? qa.qtys(i.tradingsymbol) : { buy: 5000, sell: 4800 }; out[k] = { instrument_token: i.instrument_token, last_price: l, ohlc: { open: +op.toFixed(2), high: Math.max(l, op), low: Math.min(l, op), close: i.last_price }, net_change: +(l - i.last_price).toFixed(2), volume: po ? 0 : 100000, buy_quantity: qq.buy, sell_quantity: qq.sell, upper_circuit_limit: +(i.last_price * 1.2).toFixed(2), lower_circuit_limit: +(i.last_price * 0.8).toFixed(2) }; } } return send(200, out); }
    return send(404, 'Not found', 'GeneralException');
  }
  const api = https.createServer({ key: certs.key, cert: certs.cert, keepAliveTimeout: o.keepAliveMs }, (req, res) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => handle(req, res, Buffer.concat(ch).toString('utf8'))); });
  api.on('secureConnection', () => { st.stats.tlsHandshakes++; });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const apiProxy = latencyProxy(api.address().port, { rtt: o.rtt });
  await new Promise((r) => apiProxy.listen(o.port, '127.0.0.1', r));
  const port = apiProxy.address().port;

  // ws + login (plain http on loopback)
  const side = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/connect/login') {
      const rt = 'mockreq' + crypto.randomBytes(8).toString('hex'); const redirect = `http://127.0.0.1:${side.address().port}/jiv-mock-redirect?action=login&type=login&status=success&request_token=${rt}`;
      const html = `<!doctype html><meta charset="utf-8"><title>MOCK Kite login (local test server)</title><body style="font:15px system-ui;padding:32px;background:#fff8e1"><h2>MOCK Kite Connect (local test server)</h2><p>No real Zerodha account is involved. This only authorises the local mock at 127.0.0.1.</p><p><a id="go" href="${redirect}" style="display:inline-block;padding:10px 18px;background:#387ed1;color:#fff;border-radius:4px;text-decoration:none">Authorize mock login</a></p></body>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(html);
    }
    if (u.pathname === '/jiv-mock-redirect') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('Mock login done. You can close this window.'); }
    res.writeHead(404); res.end();
  });
  side.on('upgrade', (req, socket) => {
    const u = new URL(req.url, 'http://127.0.0.1'); if (u.searchParams.get('api_key') !== MOCK.apiKey || u.searchParams.get('access_token') !== MOCK.accessToken) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const c = wsAccept(req, socket); if (!c) return; st.conns.add(c); socket.on('close', () => st.conns.delete(c));
    c.onText = (t) => { let j = null; try { j = JSON.parse(t); } catch { return; } if (j.a === 'subscribe') for (const x of j.v || []) c.subs.add(Number(x)); if (j.a === 'unsubscribe') for (const x of j.v || []) c.subs.delete(Number(x)); };
  });
  await new Promise((r) => side.listen(0, '127.0.0.1', r));
  const sideProxy = latencyProxy(side.address().port, { rtt: o.rtt });
  await new Promise((r) => sideProxy.listen(o.wsPort, '127.0.0.1', r));
  const wsPort = sideProxy.address().port;

  const timers = [];
  timers.push(setInterval(() => { for (const c of st.conns) c.send(Buffer.from([0]), true); }, 1000));
  if (o.ticks) timers.push(setInterval(() => tickAll(), 1000));
  // v0.13 QA: opening tick stream – a slow ±₹0.15 drift plus occasional ±₹0.55 bursts that fade (see qaStream.js).
  // A ₹0.50 target can fill during a burst; a ₹0.50 stop is not walked through every 8 s (the old ±₹0.60 / 16 s sine was).
  // Burst direction is random, not biased against a just-filled scalp. Buy/sell quantities still lean with the slow drift for Auto.
  const os2 = o.openStream === true ? {} : o.openStream === 'all' ? { symbols: INSTRUMENTS.filter((i) => i.instrument_type === 'EQ').map((i) => i.tradingsymbol) } : o.openStream; const stream = os2 ? { symbols: ['SAIL'], everyMs: 250, noiseTicks: 2, rand: Math.random, ...os2 } : null;
  const streamToks = new Set(stream ? INSTRUMENTS.filter((i) => stream.symbols.includes(i.tradingsymbol)).map((i) => i.instrument_token) : []);
  const anchor = new Map(); const bursts = new Map(); let t0s = Date.now();
  function streamTick(at = Date.now()) {
    const pk = []; const lean = new Map();
    for (const i of INSTRUMENTS) {
      if (!streamToks.has(i.instrument_token)) continue; if (!anchor.has(i.instrument_token)) anchor.set(i.instrument_token, st.ltp.get(i.instrument_token));
      let px, leanV;
      if (stream.amp > 0 && stream.periodMs > 0) { // explicit sine (tests / benches that pass amp+periodMs)
        const ph = (2 * Math.PI * (at - t0s)) / stream.periodMs; const noise = Math.round((stream.rand() * 2 - 1) * (stream.noiseTicks ?? 2)) * i.tick_size;
        px = Math.max(i.tick_size, Math.round((anchor.get(i.instrument_token) + stream.amp * Math.sin(ph) + noise) / i.tick_size) * i.tick_size);
        leanV = Math.cos(ph);
      } else {
        const b = qaStream.stepBurst(bursts.get(i.instrument_token), at, stream.rand, stream); bursts.set(i.instrument_token, b);
        px = qaStream.pxAt({ anchor: anchor.get(i.instrument_token), tick: i.tick_size, at, t0: t0s, burst: b, rand: stream.rand, noiseTicks: stream.noiseTicks });
        leanV = b.dir || Math.sin((2 * Math.PI * (at - t0s)) / (stream.slowPeriodMs || 40000));
      }
      st.ltp.set(i.instrument_token, +px.toFixed(2)); lean.set(i.instrument_token, leanV);
    }
    for (const x of st.orders.values()) if (streamToks.has(x.instrument_token)) evaluate(x);
    for (const c of st.conns) { const ps = INSTRUMENTS.filter((i) => streamToks.has(i.instrument_token) && c.subs.has(i.instrument_token)).map((i) => { const l = lean.get(i.instrument_token) || 0; return quotePacket(i, st.ltp.get(i.instrument_token), { open: st.open.get(i.instrument_token) || i.last_price, buyQty: Math.round(5000 * (1 + 0.6 * l)), sellQty: Math.round(5000 * (1 - 0.6 * l)) }); }); if (ps.length) c.send(frame(ps), true); }
    return pk;
  }
  if (stream) timers.push(setInterval(() => { if (!(o.openAt && Date.now() < o.openAt)) streamTick(); }, stream.everyMs));
  // v0.13 simulated opening: at openAt every symbol opens at its pre-open IEP; the opening stream swings around it
  function openNow() { for (const i of INSTRUMENTS) { const px = o.preopen ? iep(i) : st.ltp.get(i.instrument_token); st.ltp.set(i.instrument_token, +px.toFixed(2)); st.open.set(i.instrument_token, +px.toFixed(2)); } anchor.clear(); bursts.clear(); t0s = Date.now(); tickAll(false); }
  if (o.openAt && o.openAt > Date.now()) { const tt = setTimeout(openNow, o.openAt - Date.now()); timers.push(tt); }
  function tickAll(move = true) {
    if (preOpenNow()) { // pre-open: last_price = yesterday's close, ohlc.open = IEP, buy/sell quantity imbalance; nothing trades
      for (const c of st.conns) { const pk = INSTRUMENTS.filter((i) => c.subs.has(i.instrument_token)).map((i) => { const q = qa.qtys(i.tradingsymbol); return quotePacket(i, i.last_price, { buyQty: q.buy, sellQty: q.sell, open: iep(i), close: i.last_price }); }); if (pk.length) c.send(frame(pk), true); }
      return;
    }
    for (const i of INSTRUMENTS) { if (streamToks.has(i.instrument_token)) continue; if (move) { const l = st.ltp.get(i.instrument_token); st.ltp.set(i.instrument_token, Math.max(i.tick_size, Math.round((l * (1 + (Math.random() - 0.5) * 0.002)) / i.tick_size) * i.tick_size)); } }
    for (const x of st.orders.values()) evaluate(x);
    for (const c of st.conns) { const pk = INSTRUMENTS.filter((i) => c.subs.has(i.instrument_token)).map((i) => quotePacket(i, st.ltp.get(i.instrument_token), { open: st.open.get(i.instrument_token) || i.last_price })); if (pk.length) c.send(frame(pk), true); }
  }
  for (const t of timers) if (t.unref) t.unref();

  function seed() {
    // 3 open positions + a protective SL on one of them (for Exit / Exit All demos)
    const mk = (s, side2, q, product) => { const i = INSTRUMENTS.find((x) => x.tradingsymbol === s); const [, , d] = placeOrder('regular', { exchange: i.exchange, tradingsymbol: s, transaction_type: side2, quantity: q, product, order_type: 'MARKET', market_protection: -1, tag: 'seed' }); fill(st.orders.get(d.order_id), st.ltp.get(i.instrument_token)); };
    const save = o.openAt; o.openAt = 0; mk('RELIANCE', 'BUY', 5, 'MIS'); mk('INFY', 'SELL', 3, 'MIS'); mk('SBIN', 'BUY', 10, 'CNC'); o.openAt = save;
    placeOrder('regular', { exchange: 'NSE', tradingsymbol: 'RELIANCE', transaction_type: 'SELL', quantity: 5, product: 'MIS', order_type: 'SL-M', trigger_price: Math.round(st.ltp.get(738561) * 0.97 * 10) / 10, market_protection: -1, tag: 'seedsl' });
  }
  if (o.seed) seed();

  const ctl = {
    root: `https://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${wsPort}`, login: `http://127.0.0.1:${wsPort}/connect/login`, caFile: certs.ca, ca: fs.readFileSync(certs.ca, 'utf8'), port, wsPort, MOCK, INSTRUMENTS, stats: st.stats, state: st, opts: o,
    /** test/bench helpers */
    setPosition(sym, qty, product = 'MIS', price) { const i = INSTRUMENTS.find((x) => x.tradingsymbol === sym); const k = `${i.exchange}:${sym}:${product}`; if (!qty) { st.pos.delete(k); return; } st.pos.set(k, { tradingsymbol: sym, exchange: i.exchange, instrument_token: i.instrument_token, product, quantity: qty, average_price: price || st.ltp.get(i.instrument_token), realised: 0, buy_quantity: qty > 0 ? qty : 0, sell_quantity: qty < 0 ? -qty : 0 }); },
    addOrder(b) { const save = o.openAt; o.openAt = 0; const r = placeOrder('regular', { market_protection: -1, ...b }); o.openAt = save; return r[2] && r[2].order_id; },
    reset() { st.orders.clear(); st.pos.clear(); recent.length = 0; },
    tick: (move) => tickAll(move),
    streamTick: (at) => (stream ? streamTick(at) : null),
    setLtp(sym, px) { const i = INSTRUMENTS.find((x) => x.tradingsymbol === sym); st.ltp.set(i.instrument_token, px); anchor.delete(i.instrument_token); for (const x of st.orders.values()) if (x.instrument_token === i.instrument_token) evaluate(x); for (const c of st.conns) if (c.subs.has(i.instrument_token)) c.send(frame([quotePacket(i, px)]), true); },
    closeIdle() { apiProxy.closeAll(); },
    async close() { for (const t of timers) clearInterval(t); for (const c of st.conns) { try { c.socket.destroy(); } catch { /* ignore */ } } apiProxy.closeAll(); sideProxy.closeAll(); await Promise.all([api, apiProxy, side, sideProxy].map((s) => new Promise((r) => { try { if (s.closeAllConnections) s.closeAllConnections(); s.close(() => r()); } catch { r(); } }))); },
  };
  return ctl;
}

module.exports = { historicalCandles, startMockKite, MOCK, INSTRUMENTS, latencyProxy, ensureCerts };

if (require.main === module) {
  const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
  const rtt = String(arg('rtt', '20-60')).split('-').map(Number);
  const openStream = process.argv.includes('--open-stream-all') ? 'all' : process.argv.includes('--open-stream') || process.env.JIV_KITE_MOCK_OPEN_STREAM === '1';
  // v0.13: --open-at <epoch ms> or --open-in <seconds> → simulated opening (pre-open IEP data until then); --qa-faults → margin/circuit rejects + slow fill
  const openAt = Number(arg('open-at', 0)) || (Number(arg('open-in', 0)) > 0 ? Date.now() + Number(arg('open-in', 0)) * 1000 : 0);
  const qaFaults = process.argv.includes('--qa-faults');
  startMockKite({ port: Number(arg('port', 8443)), wsPort: Number(arg('ws-port', 8444)), rtt, keepAliveMs: Number(arg('keepalive', 15000)), dir: arg('dir', path.join(os.tmpdir(), 'jiv-mock-kite')), openStream, openAt, preopen: openAt > 0, faults: qaFaults }).then((m) => {
    const info = { pid: process.pid, root: m.root, ws: m.ws, login: m.login, caFile: m.caFile, rtt, openStream, openAt: openAt || null, openAtIst: openAt ? new Date(openAt + 5.5 * 3600e3).toISOString().slice(11, 23) + ' IST' : null, qaFaults, keepAliveMs: m.opts.keepAliveMs, apiKey: MOCK.apiKey, note: 'MOCK only – fake orders, fake money. Mock API secret is a public test value.' };
    console.log(JSON.stringify(info, null, 2));
    const out = arg('info'); if (out) fs.writeFileSync(out, JSON.stringify(info, null, 2));
  }).catch((e) => { console.error(e); process.exit(1); });
}
