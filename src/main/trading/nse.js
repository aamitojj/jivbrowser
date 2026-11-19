'use strict';
/**
 * Fetcher for NSE / niftyindices public files (universes, bhavcopy, sec_list, ASM/GSM, pre-open).
 * These are public but UNOFFICIAL endpoints: NSE needs a browser-like UA and cookies from the home page; they can change or rate-limit.
 * Results are cached on disk. Injectable transport for tests. Never sends any Kite data or secrets.
 */
const https = require('https');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const NSE_HOSTS = /(^|\.)(nseindia\.com|nseindia\.in|niftyindices\.com|nsearchives\.nseindia\.com)$/i;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

function defaultTransport(url, headers) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, timeout: 15000 }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { let b = Buffer.concat(chunks); const enc = res.headers['content-encoding'] || ''; try { if (/gzip/.test(enc)) b = zlib.gunzipSync(b); else if (/br/.test(enc)) b = zlib.brotliDecompressSync(b); else if (/deflate/.test(enc)) b = zlib.inflateSync(b); } catch { /* raw */ } resolve({ status: res.statusCode, headers: res.headers, text: b.toString('utf8') }); });
    });
    req.on('timeout', () => req.destroy(new Error('NSE request timed out'))); req.on('error', reject);
  });
}
class NseClient {
  constructor({ cacheDir, transport = defaultTransport, now = () => Date.now(), minGapMs = 1200, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) { this.cacheDir = cacheDir; this.transport = transport; this.now = now; this.cookie = ''; this.primedAt = 0; this.minGapMs = minGapMs; this.sleep = sleep; this.lastByHost = new Map(); this.chain = Promise.resolve(); }
  /** polite: at most one request per host every minGapMs, serialised */
  async polite(url) { const host = new URL(url).host; const p = this.chain.then(async () => { const wait = (this.lastByHost.get(host) || 0) + this.minGapMs - this.now(); if (wait > 0) await this.sleep(wait); this.lastByHost.set(host, this.now()); }); this.chain = p.catch(() => {}); return p; }
  async prime() {
    if (this.cookie && this.now() - this.primedAt < 5 * 60e3) return;
    const r = await this.transport('https://www.nseindia.com/', { 'User-Agent': UA, Accept: 'text/html', 'Accept-Language': 'en-IN,en;q=0.9', 'Accept-Encoding': 'gzip, deflate, br' });
    const sc = r.headers && r.headers['set-cookie']; this.cookie = (Array.isArray(sc) ? sc : sc ? [sc] : []).map((c) => c.split(';')[0]).join('; '); this.primedAt = this.now();
  }
  async get(url, { json = false, xml = false, headers: extra = {}, cacheKey, maxAgeMs = 0 } = {}) {
    const file = cacheKey && this.cacheDir ? path.join(this.cacheDir, 'nse-' + cacheKey.replace(/[^A-Za-z0-9_.-]/g, '_')) : null;
    if (file && maxAgeMs) { try { const st = fs.statSync(file); if (this.now() - st.mtimeMs < maxAgeMs) { const t = fs.readFileSync(file, 'utf8'); return json ? JSON.parse(t) : t; } } catch { /* miss */ } }
    const api = /nseindia\.com\/api\//.test(url);
    if (api) await this.prime();
    await this.polite(url);
    const headers = { 'User-Agent': UA, Accept: json ? 'application/json, text/plain, */*' : xml ? 'application/rss+xml, application/xml, text/xml, */*' : 'text/csv,*/*', 'Accept-Language': 'en-IN,en;q=0.9', 'Accept-Encoding': 'gzip, deflate, br', Referer: 'https://www.nseindia.com/', ...extra };
    if (api && this.cookie) headers.Cookie = this.cookie;
    let r = await this.transport(url, headers);
    if (api && (r.status === 401 || r.status === 403)) { this.cookie = ''; await this.prime(); headers.Cookie = this.cookie; r = await this.transport(url, headers); }
    // NSE moved some API paths (2026: www.nseindia.com/api/* → 301 www.nseindia.in/api/*). Follow up to 3 redirects, NSE hosts only.
    for (let hop = 0; hop < 3 && [301, 302, 303, 307, 308].includes(r.status); hop++) {
      const loc = r.headers && (r.headers.location || r.headers.Location); if (!loc) break;
      let next; try { next = new URL(loc, url); } catch { break; }
      if (next.protocol !== 'https:' || !NSE_HOSTS.test(next.hostname)) break;
      const h2 = { ...headers }; if (next.hostname !== new URL(url).hostname) delete h2.Cookie;
      url = next.toString(); r = await this.transport(url, h2);
    }
    if (r.status !== 200) {
      if (file) { try { const t = fs.readFileSync(file, 'utf8'); return json ? JSON.parse(t) : t; } catch { /* no stale copy */ } }
      throw new Error(`NSE returned HTTP ${r.status} for ${url.replace(/\?.*/, '')}`);
    }
    if (json) { const j = JSON.parse(r.text); if (file) fs.writeFileSync(file, r.text); return j; }
    if (!xml && /^\s*</.test(r.text)) throw new Error('NSE returned an HTML page instead of data (blocked or moved).');
    if (file) fs.writeFileSync(file, r.text); return r.text;
  }
  /** first URL that works */
  async getAny(urls, o) { let last; for (const u of [].concat(urls)) { try { return await this.get(u, o); } catch (e) { last = e; } } throw last; }
}
/** dd-mm-yyyy helpers for bhavcopy: walk back over weekends/holidays */
function ddmmyyyy(d) { return String(d.getUTCDate()).padStart(2, '0') + String(d.getUTCMonth() + 1).padStart(2, '0') + d.getUTCFullYear(); }
module.exports = { NseClient, UA, ddmmyyyy };
