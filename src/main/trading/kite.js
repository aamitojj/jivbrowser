'use strict';
/**
 * Minimal Kite Connect v3 REST client for the MAIN process only.
 * - Pre-warmed keep-alive HTTPS agent (TLS socket reused => lowest order latency).
 * - Injectable transport for tests. api_secret is used only in exchangeToken() and never logged.
 * Docs: https://kite.trade/docs/connect/v3/
 */
const https = require('https');
const crypto = require('crypto');
const zlib = require('zlib');

const ROOT = 'https://api.kite.trade';
const LOGIN = 'https://kite.zerodha.com/connect/login';

function loginUrl(apiKey) { return `${LOGIN}?v=3&api_key=${encodeURIComponent(apiKey)}`; }
function checksum(apiKey, requestToken, apiSecret) { return crypto.createHash('sha256').update(String(apiKey) + String(requestToken) + String(apiSecret)).digest('hex'); }
/** Extract request_token from a redirect URL (only when status=success / action=login). */
function parseRedirect(u) {
  let url; try { url = new URL(u); } catch { return null; }
  const rt = url.searchParams.get('request_token'); if (!rt) return null;
  const st = url.searchParams.get('status'); if (st && st !== 'success') return { error: st };
  return /^[A-Za-z0-9]{8,64}$/.test(rt) ? { requestToken: rt } : null;
}
function form(o) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o || {})) { if (v == null || v === '') continue; p.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v)); }
  return p.toString();
}
class KiteError extends Error { constructor(msg, { status, type, data } = {}) { super(msg); this.name = 'KiteError'; this.status = status; this.type = type; this.data = data; } }

function makeTransport(agent) {
  return (method, url, { headers = {}, body, timeoutMs = 10000, raw = false } = {}) => new Promise((resolve, reject) => {
    const req = https.request(url, { method, agent, headers: { 'Accept-Encoding': 'gzip', ...headers, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }, timeout: timeoutMs }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let buf = Buffer.concat(chunks);
        try { if (/gzip/.test(res.headers['content-encoding'] || '')) buf = zlib.gunzipSync(buf); } catch { /* not gzip */ }
        resolve({ status: res.statusCode, headers: res.headers, text: buf.toString('utf8'), raw: raw ? buf : undefined });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Kite request timed out')));
    req.on('error', reject);
    if (body) req.write(body); req.end();
  });
}

/**
 * Local QA only: point the client at a loopback mock Kite (scripts/mock-kite.js). Honoured only for
 * 127.0.0.1 / localhost / ::1 over https with an explicit CA file for that mock – TLS verification stays ON,
 * real hosts are never affected, and packaged builds ignore it (the caller passes allow=false).
 */
/** Mock Kite may only run in an unpackaged (dev/QA) build: isPackaged must be EXPLICITLY false – unknown/missing ⇒ no mock. */
const mockAllowed = ({ isPackaged } = {}) => isPackaged === false;
function mockConfig(env = process.env, { allow = false } = {}) {
  const root = env.JIV_KITE_MOCK_ROOT; if (allow !== true || !root) return null; // fail closed
  let u; try { u = new URL(root); } catch { return null; }
  if (u.protocol !== 'https:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return null;
  const ws = env.JIV_KITE_MOCK_WS ? (() => { try { const w = new URL(env.JIV_KITE_MOCK_WS); return ['127.0.0.1', 'localhost', '[::1]'].includes(w.hostname) && /^wss?:$/.test(w.protocol) ? w.toString().replace(/\/$/, '') : null; } catch { return null; } })() : null;
  const login = env.JIV_KITE_MOCK_LOGIN ? (() => { try { const l = new URL(env.JIV_KITE_MOCK_LOGIN); return ['127.0.0.1', 'localhost', '[::1]'].includes(l.hostname) ? l.toString() : null; } catch { return null; } })() : null;
  let ca = null; if (env.JIV_KITE_MOCK_CA) { try { ca = require('fs').readFileSync(env.JIV_KITE_MOCK_CA, 'utf8'); } catch { return null; } }
  if (!ca) return null;
  return { root: u.origin, ws, login, ca };
}

class Kite {
  constructor({ apiKey, accessToken = null, transport, root = ROOT, ca, now = () => Date.now(), timeoutMs = 10000 } = {}) {
    this.apiKey = apiKey; this.accessToken = accessToken; this.root = root; this.now = now; this.timeoutMs = Math.max(50, Number(timeoutMs) || 10000);
    this.agent = new https.Agent({ keepAlive: true, keepAliveMsecs: 1000, maxSockets: 10, maxFreeSockets: 10, scheduling: 'lifo', ...(ca ? { ca } : {}) });
    // count new TLS connections (each one costs extra round trips) – shown as "socket warm" and used by the benchmark
    this.netStats = { connects: 0, lastConnectAt: 0 };
    const cc = this.agent.createConnection.bind(this.agent);
    this.agent.createConnection = (...a) => { this.netStats.connects++; this.netStats.lastConnectAt = this.now(); const sock = cc(...a); try { sock.setNoDelay(true); } catch { /* ignore */ } return sock; };
    this.transport = transport || makeTransport(this.agent);
    this.lastCall = {}; // per-bucket throttle
    this.onTokenError = null;
  }
  headers(extra = {}) { const h = { 'X-Kite-Version': '3', 'User-Agent': 'JivBrowser', ...extra }; if (this.accessToken) h.Authorization = `token ${this.apiKey}:${this.accessToken}`; return h; }
  /**
   * Per-bucket rate limit as a sliding window of floor(1000/minGapMs) requests per rolling second (Kite: 10/s for
   * "other" endpoints, 1/s quote, 3/s historical). v0.10.0 spaced every request ≥ minGapMs apart, which made two
   * reads fired together (orders + positions) wait 100 ms for no reason; bursts within the limit now go at once.
   */
  async throttle(bucket, minGapMs) {
    if (!minGapMs) return; const per = Math.max(1, Math.floor(1000 / minGapMs));
    const log = this.lastCall[bucket] || (this.lastCall[bucket] = []);
    for (;;) {
      const t = this.now(); while (log.length && t - log[0] >= 1000) log.shift();
      if (log.length < per) { log.push(t); return; }
      await new Promise((r) => setTimeout(r, Math.max(1, log[0] + 1000 - t)));
    }
  }
  async call(method, path, { params, body: prebuilt, query, bucket, gap, raw, json } = {}) {
    if (bucket) await this.throttle(bucket, gap);
    let url = this.root + path; if (query) url += (url.includes('?') ? '&' : '?') + (typeof query === 'string' ? query : form(query));
    const body = json !== undefined ? JSON.stringify(json) : prebuilt || (params ? form(params) : undefined);
    const res = await this.transport(method, url, { headers: this.headers(body ? { 'Content-Type': json !== undefined ? 'application/json' : 'application/x-www-form-urlencoded' } : {}), body, raw, timeoutMs: this.timeoutMs });
    if (raw && res.status === 200) return res;
    let j = null; try { j = JSON.parse(res.text); } catch { /* non-json */ }
    if (res.status >= 400 || !j || j.status === 'error') {
      const type = (j && j.error_type) || (res.status === 429 ? 'NetworkException' : 'GeneralException');
      const what = path.replace(/\?.*/, '').replace(/\/\d{3,}/g, '/…');
      const msg = (j && j.message) || (res.status < 400 ? `Kite sent an unexpected reply for ${what} (not JSON) – try again; if it repeats, Kite may be down` : `Kite error ${res.status} for ${what}`);
      const err = new KiteError(msg, { status: res.status, type, data: j && j.data });
      if (res.status === 403 || type === 'TokenException') { err.tokenExpired = true; if (this.onTokenError) this.onTokenError(err); }
      throw err;
    }
    return j.data;
  }
  /** Open TLS socket(s) ahead of time so the first order does not pay the handshake. */
  async warm() { const t = this.now(); try { await this.transport('HEAD', this.root + '/', { headers: { 'User-Agent': 'JivBrowser' }, timeoutMs: 5000 }); } catch { /* ignore */ } return this.now() - t; }
  /** Open n sockets in parallel (exit-all fires several orders at once; each should find a warm socket). */
  async warmMany(n = 2) { const t = this.now(); await Promise.all(Array.from({ length: Math.max(1, Math.min(8, n)) }, () => this.warm())); return this.now() - t; }
  /** Free (idle, already-connected) sockets right now. */
  warmSockets() { let n = 0; for (const l of Object.values(this.agent.freeSockets || {})) n += l.length; return n; }
  destroy() { try { this.agent.destroy(); } catch { /* ignore */ } }

  async exchangeToken(requestToken, apiSecret) {
    const params = { api_key: this.apiKey, request_token: requestToken, checksum: checksum(this.apiKey, requestToken, apiSecret) };
    const d = await this.call('POST', '/session/token', { params });
    this.accessToken = d.access_token; return d;
  }
  logout() { return this.call('DELETE', '/session/token', { query: { api_key: this.apiKey, access_token: this.accessToken } }); }
  profile() { return this.call('GET', '/user/profile', { bucket: 'other', gap: 100 }); }
  margins(segment) { return this.call('GET', '/user/margins' + (segment ? '/' + segment : ''), { bucket: 'other', gap: 100 }); }
  /** POST /margins/orders (JSON list) → required margin + charges per order. */
  orderMargins(list) { return this.call('POST', '/margins/orders', { json: list.map((o) => ({ exchange: o.exchange, tradingsymbol: o.tradingsymbol, transaction_type: o.transaction_type, variety: o.variety || 'regular', product: o.product, order_type: o.order_type, quantity: Number(o.quantity), price: Number(o.price) || 0, trigger_price: Number(o.trigger_price) || 0 })), bucket: 'other', gap: 100 }); }
  positions() { return this.call('GET', '/portfolio/positions', { bucket: 'other', gap: 100 }); }
  holdings() { return this.call('GET', '/portfolio/holdings', { bucket: 'other', gap: 100 }); }
  orders() { return this.call('GET', '/orders', { bucket: 'other', gap: 100 }); }
  order(id) { return this.call('GET', '/orders/' + encodeURIComponent(id), { bucket: 'other', gap: 100 }); }
  trades() { return this.call('GET', '/trades', { bucket: 'other', gap: 100 }); }
  /** Place an order. No throttle here: RiskGuard already rate-limits; the sole goal is minimal latency. */
  placeOrder(variety, p) { return this.call('POST', '/orders/' + (variety || 'regular'), { params: p }); }
  /** Fast path: a payload encoded & validated ahead of time (planner / armed rules). */
  placeOrderRaw(variety, body) { return this.call('POST', '/orders/' + (variety || 'regular'), { body }); }
  modifyOrder(variety, id, p) { return this.call('PUT', `/orders/${variety || 'regular'}/${encodeURIComponent(id)}`, { params: p }); }
  cancelOrder(variety, id) { return this.call('DELETE', `/orders/${variety || 'regular'}/${encodeURIComponent(id)}`); }
  quote(instruments) { return this.call('GET', '/quote', { query: instruments.map((i) => 'i=' + encodeURIComponent(i)).join('&'), bucket: 'quote', gap: 1000 }); }
  ltp(instruments) { return this.call('GET', '/quote/ltp', { query: instruments.map((i) => 'i=' + encodeURIComponent(i)).join('&'), bucket: 'quote', gap: 1000 }); }
  historical(token, interval, from, to, { continuous = false, oi = false } = {}) {
    return this.call('GET', `/instruments/historical/${Number(token)}/${interval}`, { query: { from, to, continuous: continuous ? 1 : 0, oi: oi ? 1 : 0 }, bucket: 'hist', gap: 350 });
  }
  async instrumentsCsv(exchange) { const r = await this.call('GET', '/instruments' + (exchange ? '/' + exchange : ''), { raw: true, bucket: 'other', gap: 100 }); return r.text; }
  placeGTT(g) { return this.call('POST', '/gtt/triggers', { params: { type: g.type, condition: g.condition, orders: g.orders } }); }
  gtts() { return this.call('GET', '/gtt/triggers', { bucket: 'other', gap: 100 }); }
  deleteGTT(id) { return this.call('DELETE', '/gtt/triggers/' + Number(id)); }
}

/** Parse the instruments CSV (header row) into objects. */
function parseInstruments(csv) {
  const lines = String(csv).split(/\r?\n/); const head = lines.shift().split(','); const out = [];
  for (const l of lines) {
    if (!l) continue; const cols = []; let cur = ''; let q = false;
    for (let i = 0; i < l.length; i++) { const ch = l[i]; if (ch === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++; } else q = !q; } else if (ch === ',' && !q) { cols.push(cur); cur = ''; } else cur += ch; }
    cols.push(cur); const o = {}; head.forEach((h, i) => { o[h] = cols[i]; });
    o.instrument_token = Number(o.instrument_token); o.strike = Number(o.strike) || 0; o.lot_size = Number(o.lot_size) || 1; o.tick_size = Number(o.tick_size) || 0.05; o.last_price = Number(o.last_price) || 0;
    out.push(o);
  }
  return out;
}
/** Two-leg GTT OCO for an existing position: target & stop (LIMIT orders, per Kite rules). */
function gttOco({ exchange, tradingsymbol, ltp, qty, product, side, target, stop, buffer = 0.005, tick = 0.05 }) {
  const exitSide = side === 'BUY' ? 'SELL' : 'BUY'; const lower = Math.min(target, stop); const upper = Math.max(target, stop);
  // v0.12: limit prices on the instrument tick (Kite rejects off-tick prices) – rounded away from the trigger so the exit still fills
  const t = Number(tick) > 0 ? Number(tick) : 0.05; const onTick = (x, up) => +((up ? Math.ceil(x / t - 1e-9) : Math.floor(x / t + 1e-9)) * t).toFixed(2);
  const lim = (p) => (exitSide === 'SELL' ? onTick(p * (1 - buffer), false) : onTick(p * (1 + buffer), true));
  return { type: 'two-leg', condition: { exchange, tradingsymbol, trigger_values: [lower, upper], last_price: ltp },
    orders: [lower, upper].map((p) => ({ exchange, tradingsymbol, transaction_type: exitSide, quantity: qty, order_type: 'LIMIT', product, price: lim(p) })) };
}
module.exports = { Kite, KiteError, loginUrl, checksum, parseRedirect, parseInstruments, gttOco, form, ROOT, mockConfig, mockAllowed };
