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

class Kite {
  constructor({ apiKey, accessToken = null, transport, root = ROOT, now = () => Date.now() } = {}) {
    this.apiKey = apiKey; this.accessToken = accessToken; this.root = root; this.now = now;
    this.agent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 6, maxFreeSockets: 4, scheduling: 'lifo' });
    this.transport = transport || makeTransport(this.agent);
    this.lastCall = {}; // per-bucket throttle
    this.onTokenError = null;
  }
  headers(extra = {}) { const h = { 'X-Kite-Version': '3', 'User-Agent': 'JivBrowser', ...extra }; if (this.accessToken) h.Authorization = `token ${this.apiKey}:${this.accessToken}`; return h; }
  async throttle(bucket, minGapMs) {
    if (!minGapMs) return; const last = this.lastCall[bucket] || 0; const wait = last + minGapMs - this.now();
    this.lastCall[bucket] = Math.max(this.now(), last + minGapMs);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  async call(method, path, { params, body: prebuilt, query, bucket, gap, raw, json } = {}) {
    if (bucket) await this.throttle(bucket, gap);
    let url = this.root + path; if (query) url += (url.includes('?') ? '&' : '?') + (typeof query === 'string' ? query : form(query));
    const body = json !== undefined ? JSON.stringify(json) : prebuilt || (params ? form(params) : undefined);
    const res = await this.transport(method, url, { headers: this.headers(body ? { 'Content-Type': json !== undefined ? 'application/json' : 'application/x-www-form-urlencoded' } : {}), body, raw });
    if (raw && res.status === 200) return res;
    let j = null; try { j = JSON.parse(res.text); } catch { /* non-json */ }
    if (res.status >= 400 || !j || j.status === 'error') {
      const type = (j && j.error_type) || (res.status === 429 ? 'NetworkException' : 'GeneralException');
      const err = new KiteError((j && j.message) || `Kite HTTP ${res.status}`, { status: res.status, type, data: j && j.data });
      if (res.status === 403 || type === 'TokenException') { err.tokenExpired = true; if (this.onTokenError) this.onTokenError(err); }
      throw err;
    }
    return j.data;
  }
  /** Open TLS socket(s) ahead of time so the first order does not pay the handshake. */
  async warm() { const t = this.now(); try { await this.transport('HEAD', this.root + '/', { headers: { 'User-Agent': 'JivBrowser' }, timeoutMs: 5000 }); } catch { /* ignore */ } return this.now() - t; }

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
function gttOco({ exchange, tradingsymbol, ltp, qty, product, side, target, stop, buffer = 0.005 }) {
  const exitSide = side === 'BUY' ? 'SELL' : 'BUY'; const lower = Math.min(target, stop); const upper = Math.max(target, stop);
  const lim = (p) => +(exitSide === 'SELL' ? p * (1 - buffer) : p * (1 + buffer)).toFixed(2);
  return { type: 'two-leg', condition: { exchange, tradingsymbol, trigger_values: [lower, upper], last_price: ltp },
    orders: [lower, upper].map((p) => ({ exchange, tradingsymbol, transaction_type: exitSide, quantity: qty, order_type: 'LIMIT', product, price: lim(p) })) };
}
module.exports = { Kite, KiteError, loginUrl, checksum, parseRedirect, parseInstruments, gttOco, form, ROOT };
