'use strict';
/**
 * Reliable exits (pure logic, the host performs the broker calls):
 *  - Trailing stop-loss by points / % / ATR. Kite Connect has no trailing-SL API, so Jiv modifies a REAL SL /
 *    SL-M order that already sits at the broker. That broker order is the backstop: if Jiv closes, the last
 *    stop stays live at Zerodha. Trailing only moves while Jiv is open. The stop only ever ratchets in your favour.
 *  - SL-limit "not filled" guard: if an SL (limit) order triggered but is still open N seconds later (price gapped
 *    through the limit), convert it to MARKET (with market protection).
 *  - GTT "triggered but order rejected" detection (e.g. the 3 Feb 2026 incident): alert and offer a retry.
 */
const roundTick = (x, tick = 0.05) => Math.round(Math.round(x / tick) * tick * 100) / 100;
const MAX_MODIFY = 25; // Kite allows ~25 modifications per order

/** New stop for a trail. side = position side ('long' | 'short'). Returns the better of the old stop and the trail. */
function trailStop({ side = 'long', stop, peak, mode = 'points', value, atr, tick = 0.05 }) {
  const v = Number(value); if (!(v > 0) || !(peak > 0)) return stop;
  const dist = mode === 'pct' ? (peak * v) / 100 : mode === 'atr' ? (Number(atr) || 0) * v : v;
  if (!(dist > 0)) return stop;
  const cand = roundTick(side === 'long' ? peak - dist : peak + dist, tick);
  if (stop == null) return cand;
  return side === 'long' ? Math.max(stop, cand) : Math.min(stop, cand);
}

class TrailManager {
  constructor({ now = () => Date.now(), minGapMs = 2000 } = {}) { this.now = now; this.minGapMs = minGapMs; this.items = new Map(); }
  /** t = {orderId, sym, side:'long'|'short', qty, stop, mode, value, atr, tick, minStep(₹), variety, orderType} */
  add(t) {
    const id = t.id || 'tsl' + (this.items.size + 1) + '_' + this.now();
    const it = { id, active: true, mods: 0, peak: null, lastModAt: -Infinity, minStep: t.minStep || (t.tick || 0.05) * 2, ...t, stop: Number(t.stop) };
    this.items.set(id, it); return it;
  }
  remove(id) { return this.items.delete(id); }
  list() { return [...this.items.values()]; }
  /** Feed a price. Returns broker actions: {op:'modify', id, orderId, trigger_price, price?} */
  onTick(sym, ltp) {
    const out = []; const t = this.now();
    for (const it of this.items.values()) {
      if (!it.active || it.sym !== sym || !(ltp > 0)) continue;
      it.peak = it.peak == null ? ltp : it.side === 'long' ? Math.max(it.peak, ltp) : Math.min(it.peak, ltp);
      const ns = trailStop({ side: it.side, stop: it.stop, peak: it.peak, mode: it.mode, value: it.value, atr: it.atr, tick: it.tick });
      const gain = it.side === 'long' ? ns - it.stop : it.stop - ns;
      if (!(gain >= it.minStep - 1e-9) || t - it.lastModAt < this.minGapMs) continue;
      if (it.mods >= MAX_MODIFY - 1) { it.active = false; out.push({ op: 'alert', id: it.id, text: `Trailing stopped for ${sym}: Kite's ~${MAX_MODIFY} modifications/order limit is near. Your SL stays at ₹${it.stop}.` }); continue; }
      const a = { op: 'modify', id: it.id, orderId: it.orderId, trigger_price: ns, variety: it.variety || 'regular' };
      if (it.orderType === 'SL') a.price = roundTick(it.side === 'long' ? ns - Math.max(it.tick || 0.05, ns * 0.005) : ns + Math.max(it.tick || 0.05, ns * 0.005), it.tick);
      it.pending = ns; it.lastModAt = t; out.push(a);
    }
    return out;
  }
  /** Host confirms a modify result. */
  onModified(id, ok, triggerPrice) { const it = this.items.get(id); if (!it) return; if (ok) { it.stop = triggerPrice; it.mods++; } it.pending = null; }
  /** The SL order completed/cancelled → stop trailing it. */
  onOrder(u) { for (const it of this.items.values()) if (String(it.orderId) === String(u.order_id) && ['COMPLETE', 'CANCELLED', 'REJECTED'].includes(u.status)) { it.active = false; it.endedBy = u.status; } }
}

/** SL (limit) order guard. Watches SL orders; if the trigger was crossed and the order is not filled after `afterMs`, convert to MARKET. */
class SlGuard {
  constructor({ now = () => Date.now(), afterMs = 3000 } = {}) { this.now = now; this.afterMs = afterMs; this.w = new Map(); }
  /** o = {orderId, sym, side:'BUY'|'SELL' (the SL order's side), trigger, price, qty, variety} */
  watch(o) { this.w.set(String(o.orderId), { ...o, triggeredAt: 0, done: false, converted: false }); }
  unwatch(id) { this.w.delete(String(id)); }
  list() { return [...this.w.values()]; }
  onOrder(u) {
    const x = this.w.get(String(u.order_id)); if (!x) return;
    if (['COMPLETE', 'CANCELLED', 'REJECTED'].includes(u.status)) x.done = true;
    else if (u.status === 'OPEN' && !x.triggeredAt) x.triggeredAt = this.now(); // TRIGGER PENDING → OPEN = triggered
  }
  /** Returns [{op:'modify', orderId, order_type:'MARKET', reason}] */
  onTick(sym, ltp) {
    const out = []; const t = this.now();
    for (const x of this.w.values()) {
      if (x.done || x.converted || x.sym !== sym) continue;
      const crossed = x.side === 'SELL' ? ltp <= x.trigger : ltp >= x.trigger;
      if (crossed && !x.triggeredAt) x.triggeredAt = t;
      if (x.triggeredAt && t - x.triggeredAt >= this.afterMs) {
        x.converted = true;
        out.push({ op: 'modify', orderId: x.orderId, order_type: 'MARKET', variety: x.variety || 'regular', reason: `SL-limit ${x.sym} triggered at ₹${x.trigger} but not filled after ${Math.round(this.afterMs / 1000)}s – converting to MARKET (protected).` });
      }
    }
    return out;
  }
}

/**
 * Kite GTT list (+ optional order book) → rejected triggers.
 * A triggered GTT carries orders[i].result.order_result {status:'failed'|'success', order_id, rejection_reason}.
 */
function gttRejections(gtts, orders = [], seen = new Set()) {
  const byId = new Map((orders || []).map((o) => [String(o.order_id), o])); const out = [];
  for (const g of gtts || []) {
    if (!g || !['triggered', 'rejected', 'cancelled', 'failed'].includes(String(g.status).toLowerCase())) continue;
    for (const leg of g.orders || []) {
      const r = leg.result && (leg.result.order_result || leg.result); if (!r) continue;
      const ord = r.order_id ? byId.get(String(r.order_id)) : null;
      const failed = String(r.status || '').toLowerCase() === 'failed' || (ord && ord.status === 'REJECTED') || (String(g.status).toLowerCase() === 'rejected');
      if (!failed) continue; const key = `${g.id}:${r.order_id || leg.transaction_type}`; if (seen.has(key)) continue;
      out.push({ key, gttId: g.id, symbol: (g.condition && g.condition.tradingsymbol) || leg.tradingsymbol, exchange: (g.condition && g.condition.exchange) || leg.exchange, reason: r.rejection_reason || (ord && ord.status_message) || 'Order was rejected after the GTT triggered', triggeredAt: leg.result.triggered_at || leg.result.timestamp || null,
        retry: { exchange: leg.exchange || (g.condition && g.condition.exchange), tradingsymbol: leg.tradingsymbol || (g.condition && g.condition.tradingsymbol), transaction_type: leg.transaction_type, quantity: Number(leg.quantity), product: leg.product, order_type: 'MARKET', validity: 'DAY', tag: 'jivgttretry' } });
    }
  }
  return out;
}
module.exports = { trailStop, TrailManager, SlGuard, gttRejections, roundTick, MAX_MODIFY };
