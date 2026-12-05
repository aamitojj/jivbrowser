'use strict';
/** Kite WebSocket connection with auto-reconnect (exponential backoff + jitter) and resubscription. Main process only. */
const parser = require('../../shared/trading/ticker');
const { isDemoToken } = require('../../shared/trading/sim');

class TickerConn {
  constructor({ apiKey, accessToken, wsFactory, url = 'wss://ws.kite.trade', onTicks, onText, onStatus, maxDelay = 30000, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
    Object.assign(this, { apiKey, accessToken, url, onTicks, onText, onStatus, maxDelay, now, setTimer, clearTimer });
    this.wsFactory = wsFactory || ((u) => new globalThis.WebSocket(u));
    this.subs = new Map(); this.ws = null; this.attempt = 0; this.closed = true; this.timer = null; this.lastMsg = 0; this.watch = null;
  }
  status(s, extra = {}) { this.state = s; if (this.onStatus) this.onStatus({ state: s, attempt: this.attempt, ...extra }); }
  connect() {
    this.closed = false; this.clearTimer(this.timer);
    const u = `${this.url}?api_key=${encodeURIComponent(this.apiKey)}&access_token=${encodeURIComponent(this.accessToken)}`;
    let ws; try { ws = this.wsFactory(u); } catch (e) { this.status('error', { error: e.message }); this.schedule(); return; }
    this.ws = ws; ws.binaryType = 'arraybuffer'; this.status('connecting');
    ws.onopen = () => { this.attempt = 0; this.lastMsg = this.now(); this.status('connected'); this.resubscribe(); this.startWatch(); };
    ws.onmessage = (ev) => {
      const t = this.now(); this.lastMsg = t; const d = ev.data;
      if (typeof d === 'string') { const m = parser.parseText(d); if (m && this.onText) this.onText(m); return; }
      if (d && d.byteLength > 1 && this.onTicks) { const ticks = parser.parseBinary(d, t); if (ticks.length) this.onTicks(ticks, t); }
    };
    ws.onerror = (e) => { this.status('error', { error: (e && e.message) || 'WebSocket error' }); };
    ws.onclose = (e) => { this.stopWatch(); this.ws = null; if (this.closed) { this.status('closed'); return; } this.status('disconnected', { code: e && e.code }); if (e && e.code === 1008) { this.status('auth-failed'); return; } this.schedule(); };
  }
  delay() { const base = Math.min(this.maxDelay, 1000 * 2 ** Math.min(this.attempt, 6)); return Math.round(base * (0.8 + Math.random() * 0.4)); }
  schedule() { if (this.closed) return; const d = this.delay(); this.attempt++; this.status('reconnecting', { inMs: d }); this.timer = this.setTimer(() => this.connect(), d); }
  startWatch() { this.stopWatch(); this.watch = setInterval(() => { if (this.ws && this.now() - this.lastMsg > 10000) { try { this.ws.close(); } catch { /* ignore */ } } }, 5000); if (this.watch.unref) this.watch.unref(); }
  stopWatch() { if (this.watch) clearInterval(this.watch); this.watch = null; }
  sendJson(o) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(o)); return true; } return false; }
  resubscribe() {
    const byMode = {}; for (const [t, m] of this.subs) (byMode[m] = byMode[m] || []).push(t);
    const all = [...this.subs.keys()]; if (!all.length) return;
    this.sendJson({ a: 'subscribe', v: all }); for (const [m, ts] of Object.entries(byMode)) this.sendJson({ a: 'mode', v: [m, ts] });
  }
  subscribe(tokens, mode = 'full') { const ts = tokens.map(Number).filter((x) => x > 0 && !isDemoToken(x)); for (const t of ts) this.subs.set(t, mode); if (ts.length) { this.sendJson({ a: 'subscribe', v: ts }); this.sendJson({ a: 'mode', v: [mode, ts] }); } }
  unsubscribe(tokens) { const ts = tokens.map(Number); for (const t of ts) this.subs.delete(t); this.sendJson({ a: 'unsubscribe', v: ts }); }
  close() { this.closed = true; this.clearTimer(this.timer); this.stopWatch(); if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } } }
}
module.exports = { TickerConn };
