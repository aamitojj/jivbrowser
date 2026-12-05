'use strict';
/**
 * Single choke-point for EVERY order (paper and live, manual, rule, plan, AI-approved):
 * RiskGuard check → (paper broker | Kite REST) → audit → latency stats → order-update fan-out.
 * Also simulates AMO and GTT for paper mode. Main process only.
 */
const market = require('../../shared/trading/market');
const { form } = require('./kite');
const { plainError } = require('../../shared/trading/orderPrep');
const MAX_MODS = 25; // Kite: max 25 modifications per order
/** Did a failed request reach Kite? notSent = provably not (connection never opened); ambiguous = maybe (timeout / reset). */
function netFate(e) {
  if (e && e.status) return { status: e.status };
  const c = String((e && (e.code || e.message)) || '');
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|Not logged in/i.test(c)) return { notSent: true };
  return { ambiguous: true };
}
const OPEN = new Set(['OPEN', 'TRIGGER PENDING', 'AMO REQ RECEIVED', 'OPEN PENDING', 'VALIDATION PENDING', 'PUT ORDER REQ RECEIVED', 'MODIFY PENDING', 'MODIFIED']);

class Executor {
  constructor({ guard, paper, kite = () => null, mode = () => 'paper', audit = () => {}, now = () => Date.now(), onUpdate = () => {}, onLatency = () => {} }) {
    Object.assign(this, { guard, paper, kite, mode, audit, now, onUpdate, onLatency });
    this.tracked = new Map(); this.lat = []; this.paperAmo = []; this.paperGtt = new Map(); this.gttSeq = 0;
  }
  isLive() { return this.mode() === 'live'; }
  /** @returns {ok, order_id?, reason?, code?, latency?} – never throws for guard blocks */
  async place(order, { variety = 'regular', source = 'manual', exit = false, ltp, recvTs, meta = {}, body } = {}) {
    const t0 = this.now();
    if (variety === 'amo') { const w = market.amoWindow(t0, order.exchange, { orderType: order.order_type, validity: order.validity }); if (!w.canPlace) return this.blocked(order, source, { code: 'amo', reason: w.reason }); }
    const g = this.guard.check(order, { ltp, exit, allowAfterHours: variety === 'amo' });
    if (!g.ok) return this.blocked(order, source, g);
    this.guard.record(order);
    const live = this.isLive();
    try {
      let orderId; let sendTs; let ackTs;
      if (live) {
        const k = this.kite(); if (!k) throw new Error('Not logged in to Kite.');
        sendTs = this.now(); const d = body ? await k.placeOrderRaw(variety, body) : await k.placeOrder(variety, order); ackTs = this.now(); orderId = d.order_id;
      } else {
        sendTs = this.now();
        if (variety === 'amo') { orderId = 'PAPERAMO' + String(this.paperAmo.length + 1).padStart(4, '0') + '_' + t0; this.paperAmo.push({ order_id: orderId, order, status: 'AMO REQ RECEIVED', at: t0 }); } else { const r = this.paper.place(order); orderId = r.order_id; }
        ackTs = this.now();
      }
      const latency = { tickToSend: recvTs ? sendTs - recvTs : null, sendToAck: ackTs - sendTs, total: recvTs ? ackTs - recvTs : ackTs - t0, guardMs: sendTs - t0, sentAt: sendTs, live, at: ackTs, source };
      this.lat.push(latency); if (this.lat.length > 100) this.lat.shift(); this.onLatency(latency);
      this.tracked.set(String(orderId), { order, variety, source, meta, status: variety === 'amo' ? 'AMO REQ RECEIVED' : 'OPEN', live, expected: Number(order.price) || Number(order.trigger_price) || Number(ltp) || null, placedAt: ackTs });
      this.audit({ kind: 'order', action: 'place', live, variety, source, order_id: orderId, order: redact(order), latency });
      if (!live && variety !== 'amo') this.flushPaper(order);
      return { ok: true, order_id: orderId, latency, live };
    } catch (e) {
      this.audit({ kind: 'order', action: 'error', live, variety, source, order: redact(order), error: e.message });
      return { ok: false, code: 'broker', reason: e.message, plain: plainError(e.message), tokenExpired: !!e.tokenExpired, ...netFate(e) };
    }
  }
  /** Modify an open order (trailing SL, SL→MARKET guard). Rate-limited with orders (≤maxOps/s). Not blocked by kill/discipline: it only protects. */
  async modify(orderId, patch, { variety, source = 'exit' } = {}) {
    const id = String(orderId); const t = this.tracked.get(id); const clean = {};
    for (const k of ['trigger_price', 'price', 'quantity', 'order_type', 'market_protection']) if (patch && patch[k] != null) clean[k] = patch[k];
    if (!Object.keys(clean).length) return { ok: false, reason: 'Nothing to modify.' };
    if (t && (t.mods || 0) >= MAX_MODS) return { ok: false, code: 'mods', reason: `Kite allows ${MAX_MODS} modifications per order – cancel and place a new order.` };
    if (!this.guard.rateOk({ exit: source === 'exit' || source === 'manual' })) return { ok: false, code: 'rate', reason: 'Rate limit – modify retried on the next tick.' };
    this.guard.recordOp();
    if (/^PAPERAMO/.test(id)) { // paper AMO: still held by Jiv until the open → change it in place; once released, modify the paper order it became
      const a = this.paperAmo.find((x) => x.order_id === id);
      if (a && a.status === 'AMO REQ RECEIVED') {
        if (clean.order_type === 'MARKET') delete a.order.price; Object.assign(a.order, clean); if (t) { Object.assign(t.order, clean); t.mods = (t.mods || 0) + 1; }
        this.audit({ kind: 'order', action: 'modify', live: false, source, order_id: id, patch: clean, ok: true });
        this.onUpdate({ order_id: id, status: 'AMO REQ RECEIVED', filled_quantity: 0, modified: true, price: a.order.price, trigger_price: a.order.trigger_price, quantity: a.order.quantity }, t || null);
        return { ok: true };
      }
      if (!(a && a.paperId)) { this.audit({ kind: 'order', action: 'modify', live: false, source, order_id: id, patch: clean, ok: false }); return { ok: false, reason: 'Order is not open.' }; }
      const r2 = this.paper.modify(a.paperId, clean); this.audit({ kind: 'order', action: 'modify', live: false, source, order_id: id, patch: clean, ok: r2.ok });
      if (r2.ok && t) { Object.assign(t.order, clean); t.mods = (t.mods || 0) + 1; }
      if (r2.fill) this.emitAlias({ order_id: a.paperId, status: 'COMPLETE', filled_quantity: r2.fill.quantity, average_price: r2.fill.price });
      return { ok: r2.ok, reason: r2.reason };
    }
    if (/^PAPER/.test(id)) {
      const r = this.paper.modify(id, clean); this.audit({ kind: 'order', action: 'modify', live: false, source, order_id: id, patch: clean, ok: r.ok });
      if (r.ok && t) { Object.assign(t.order, clean); t.mods = (t.mods || 0) + 1; }
      if (r.fill) this.emitAlias({ order_id: id, status: 'COMPLETE', filled_quantity: r.fill.quantity, average_price: r.fill.price });
      return { ok: r.ok, reason: r.reason };
    }
    const k = this.kite(); if (!k) return { ok: false, reason: 'Not logged in to Kite.' };
    try {
      const body = { ...clean }; if (clean.order_type === 'MARKET') { if (body.market_protection == null) body.market_protection = -1; delete body.price; }
      await k.modifyOrder(variety || (t && t.variety) || 'regular', id, body);
      if (t) { Object.assign(t.order, clean); t.mods = (t.mods || 0) + 1; }
      this.audit({ kind: 'order', action: 'modify', live: true, source, order_id: id, patch: clean, ok: true }); return { ok: true };
    } catch (e) { this.audit({ kind: 'order', action: 'modify', live: true, source, order_id: id, patch: clean, ok: false, error: e.message }); return { ok: false, reason: e.message, plain: plainError(e.message) }; }
  }
  openTracked() { return [...this.tracked.entries()].filter(([, t]) => OPEN.has(t.status)).map(([id, t]) => ({ id, ...t })); }
  blocked(order, source, g) { this.audit({ kind: 'order', action: 'blocked', live: this.isLive(), source, order: redact(order), code: g.code, reason: g.reason }); return { ok: false, code: g.code, reason: g.reason }; }
  async cancel(orderId, { variety } = {}) {
    const id = String(orderId); const t = this.tracked.get(id);
    if (/^PAPERAMO/.test(id)) { const a = this.paperAmo.find((x) => x.order_id === id); if (a && a.status === 'AMO REQ RECEIVED') { a.status = 'CANCELLED'; this.emit({ order_id: id, status: 'CANCELLED', filled_quantity: 0 }); } this.audit({ kind: 'order', action: 'cancel', live: false, order_id: id }); return true; }
    if (/^PAPER/.test(id)) { const ok = this.paper.cancel(id); if (ok) this.emit({ order_id: id, status: 'CANCELLED', filled_quantity: 0 }); this.audit({ kind: 'order', action: 'cancel', live: false, order_id: id }); return ok; }
    const k = this.kite(); if (!k) throw new Error('Not logged in to Kite.');
    await k.cancelOrder(variety || (t && t.variety) || 'regular', id); this.audit({ kind: 'order', action: 'cancel', live: true, order_id: id }); return true;
  }
  /** GTT (live → Kite; paper → simulated). params = kite.gttOco(...) output */
  async placeGtt(g, { source = 'plan' } = {}) {
    if (this.guard.killed) return { ok: false, code: 'killed', reason: 'Kill switch is ON.' };
    if (this.isLive()) { const k = this.kite(); if (!k) throw new Error('Not logged in to Kite.'); const d = await k.placeGTT(g); this.audit({ kind: 'gtt', action: 'place', live: true, source, id: d.trigger_id, gtt: g }); return { ok: true, id: d.trigger_id }; }
    const id = 'PGTT' + (++this.gttSeq); this.paperGtt.set(id, { ...g, id, status: 'active' }); this.audit({ kind: 'gtt', action: 'place', live: false, source, id, gtt: g }); return { ok: true, id };
  }
  async deleteGtt(id) {
    if (String(id).startsWith('PGTT')) { const g = this.paperGtt.get(String(id)); if (g) g.status = 'deleted'; return true; }
    const k = this.kite(); if (!k) throw new Error('Not logged in to Kite.'); await k.deleteGTT(id); this.audit({ kind: 'gtt', action: 'delete', live: true, id }); return true;
  }
  gttList() { return [...this.paperGtt.values()]; }
  emit(u) {
    const id = String(u.order_id); const t = this.tracked.get(id);
    if (t) { if (t.status === u.status && t.filled === u.filled_quantity) return; t.status = u.status; t.filled = u.filled_quantity; }
    this.onUpdate(u, t || null);
  }
  /** Paper: feed every tick (releases AMOs at the open, triggers paper GTTs, fills orders). */
  onPaperTick(sym, tick) {
    if (this.paperAmo.length) {
      for (const a of this.paperAmo) {
        if (a.status !== 'AMO REQ RECEIVED' || `${a.order.exchange}:${a.order.tradingsymbol}` !== sym) continue;
        const st = market.status(this.now(), a.order.exchange); const late = /^SL/.test(a.order.order_type) || market.kindOf(a.order.exchange) === 'fo';
        if (!(st.session === 'open' || (!late && st.session === 'pre-open'))) continue;
        this.paper.setTick(sym, tick); const r = this.paper.place(a.order); a.status = 'SENT'; a.paperId = r.order_id;
        const tr = this.tracked.get(a.order_id); this.tracked.set(r.order_id, { ...(tr || {}), status: 'OPEN', aliasOf: a.order_id });
        this.aliases = this.aliases || new Map(); this.aliases.set(r.order_id, a.order_id);
        if (r.order.status === 'COMPLETE') this.emitAlias({ order_id: r.order_id, status: 'COMPLETE', filled_quantity: r.order.filled_quantity, average_price: r.order.average_price });
      }
    }
    for (const g of this.paperGtt.values()) {
      if (g.status !== 'active' || `${g.condition.exchange}:${g.condition.tradingsymbol}` !== sym) continue;
      const st = market.status(this.now(), g.condition.exchange); if (st.session !== 'open') continue;
      const [lo, hi] = g.condition.trigger_values; const p = tick.last_price; let leg = null;
      if (g.type === 'two-leg') { if (p <= lo) leg = g.orders[0]; else if (p >= hi) leg = g.orders[1]; } else if ((g.condition.last_price < lo && p >= lo) || (g.condition.last_price > lo && p <= lo)) leg = g.orders[0];
      if (!leg) continue; g.status = 'triggered'; this.paper.setTick(sym, tick); const r = this.paper.place({ ...leg, tag: 'jivgtt' }); g.orderId = r.order_id;
      this.audit({ kind: 'gtt', action: 'triggered', live: false, id: g.id, order_id: r.order_id });
      this.onUpdate({ gtt: g.id, status: 'triggered' }, null);
    }
    for (const f of this.paper.onTick(sym, tick)) this.emitAlias({ order_id: f.order_id, status: 'COMPLETE', filled_quantity: f.quantity, average_price: f.price });
  }
  flushPaper(order) { const sym = `${order.exchange}:${order.tradingsymbol}`; for (const o of this.paper.orders()) if (`${o.exchange}:${o.tradingsymbol}` === sym && (o.status === 'COMPLETE' || (o.validity === 'IOC' && o.status === 'CANCELLED')) && !(this.done || (this.done = new Set())).has(o.order_id)) { this.done.add(o.order_id); this.emitAlias({ order_id: o.order_id, status: o.status, filled_quantity: o.filled_quantity, average_price: o.average_price }); } else if (`${o.exchange}:${o.tradingsymbol}` === sym && o.status === 'REJECTED' && this.now() - (Number(o.placed_at) || 0) < 60000 && !(this.done || (this.done = new Set())).has(o.order_id)) { this.done.add(o.order_id); this.emitAlias({ order_id: o.order_id, status: 'REJECTED', filled_quantity: 0, status_message: o.status_message || 'Rejected' }); } }
  emitAlias(u) { (this.done || (this.done = new Set())).add(u.order_id); const a = this.aliases && this.aliases.get(u.order_id); this.emit(u); if (a) this.emit({ ...u, order_id: a }); }
  /** Live: Kite WebSocket order postback (text message type 'order'). */
  onKiteOrder(o) { if (o && o.order_id) this.emit({ order_id: o.order_id, status: o.status, filled_quantity: Number(o.filled_quantity) || 0, average_price: Number(o.average_price) || 0, status_message: o.status_message, ...(o.tag ? { tag: o.tag } : {}) }); } // H1: tag passthrough so a postback that beats the REST reply can still be matched
  /** Live polling fallback: fetch /orders when something we track is still open. */
  async poll(orderId) {
    if (!this.isLive()) return 0;
    const id = orderId == null ? null : String(orderId);
    const shouldPoll = id ? this.tracked.get(id)?.live : this.hasOpenLive();
    if (!shouldPoll) return 0;
    const k = this.kite(); if (!k) return 0; const list = await k.orders(); let n = 0;
    for (const o of list || []) {
      const order = String(o.order_id);
      if (this.tracked.has(order) && (!id || id === order)) { this.onKiteOrder(o); n++; }
    }
    return n;
  }
  hasOpenLive() { for (const t of this.tracked.values()) if (t.live && OPEN.has(t.status)) return true; return false; }
  latencyStats() {
    const xs = this.lat.map((l) => l.total).filter((x) => x != null).sort((a, b) => a - b); const q = (p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] : null);
    return { last: this.lat[this.lat.length - 1] || null, count: xs.length, p50: q(0.5), p95: q(0.95), min: xs[0] == null ? null : xs[0] };
  }
  /** Kill switch helper: cancel open orders whose tag starts with jiv (rules, exits, plans). */
  async cancelJivOrders({ includeExits = false } = {}) {
    const res = [];
    for (const [id, t] of this.tracked) {
      if (!OPEN.has(t.status)) continue; const tag = (t.order && t.order.tag) || '';
      if (!/^jiv/.test(tag)) continue; if (!includeExits && t.meta && t.meta.protective) continue;
      try { await this.cancel(id); res.push({ id, ok: true }); } catch (e) { res.push({ id, ok: false, error: e.message }); }
    }
    return res;
  }
  prebuild(order) { return form(order); }
}
/** Never put secrets into the audit (orders have none, but be defensive). */
function redact(o) { const c = { ...o }; for (const k of Object.keys(c)) if (/secret|token|password/i.test(k)) c[k] = '[redacted]'; return c; }
module.exports = { Executor, OPEN, redact, netFate, MAX_MODS };
