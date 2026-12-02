'use strict';
/**
 * Fast order desk (main process): one-click exits, parallel Exit All / Cancel All, the market-open queue
 * and the keep-warm loop. Every order still goes through Executor.place (RiskGuard → broker → audit);
 * the desk only removes waiting: no fixed sleeps, no sequential round trips, no renderer hops.
 *
 * Pacing: one RateGate shared by place / modify / cancel – ≤ exitMaxOps (default 8, hard cap 8) in any
 * rolling second and ≤ 300 per minute, below Kite's 10/s · 400/min and SEBI's 10 orders/second TOPS.
 */
const market = require('../../shared/trading/market');
const { RateGate } = require('../../shared/trading/rateGate');
const prep = require('../../shared/trading/orderPrep');
const { OpenQueue, RETRYABLE } = require('../../shared/trading/openQueue');

const OPEN_LIVE = ['OPEN', 'TRIGGER PENDING', 'AMO REQ RECEIVED', 'OPEN PENDING', 'VALIDATION PENDING', 'PUT ORDER REQ RECEIVED', 'MODIFY PENDING', 'MODIFIED'];

function createDesk({ exec, guard, paper, kite = () => null, live = () => false, now = () => Date.now(), marketNow, audit = () => {}, push = () => {}, marketProtection = () => -1, meta = () => null, ltpOf = () => undefined, clockOffset = () => 0, sleep, gate, setTimer, clearTimer, spin, prepare = null } = {}) {
  const g = gate || new RateGate({ perSec: guard.limits.exitMaxOps, now, sleep });
  const syncGate = () => g.set({ perSec: guard.limits.exitMaxOps });
  const mNow = marketNow || now;
  const nap = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));

  // ---------- reads ----------
  async function openOrders() {
    if (live()) { const k = kite(); if (!k) throw new Error('Not logged in to Kite.'); return ((await k.orders()) || []).filter((o) => OPEN_LIVE.includes(o.status)); }
    const out = paper.openOrders().map((o) => ({ ...o })); for (const a of exec.paperAmo) if (a.status === 'AMO REQ RECEIVED') out.push({ ...a.order, order_id: a.order_id, status: a.status, variety: 'amo' });
    return out;
  }
  async function positions() {
    if (live()) { const k = kite(); if (!k) throw new Error('Not logged in to Kite.'); const p = await k.positions(); return (p && p.net) || []; }
    return paper.positions();
  }

  // ---------- cancel ----------
  /** Cancel orders in parallel through the gate. ops = [{order_id, variety}] */
  async function cancelMany(list, { source = 'cancelAll' } = {}) {
    syncGate(); const t0 = now();
    const out = await Promise.all(list.map(async (o) => {
      await g.take(); guard.recordOp(); const s = now();
      try { const ok = await exec.cancel(o.order_id, { variety: o.variety }); return { id: String(o.order_id), symbol: o.tradingsymbol, ok: ok !== false, ms: now() - s }; } catch (e) { return { id: String(o.order_id), symbol: o.tradingsymbol, ok: false, error: e.message, plain: prep.plainError(e.message), ms: now() - s }; }
    }));
    if (list.length) audit({ kind: 'exit', action: 'cancel_many', source, count: out.length, failed: out.filter((x) => !x.ok).length, ms: now() - t0 });
    return out;
  }
  async function cancelAll({ source = 'cancelAll', filter } = {}) { const t0 = now(); let list = await openOrders(); if (filter) list = list.filter(filter); const cancelled = await cancelMany(list, { source }); return { cancelled, ms: now() - t0 }; }

  // ---------- exits ----------
  async function placeExit(p, opts, source) {
    const m = meta(p.exchange, p.tradingsymbol);
    const o = prep.exitOrder(p, { how: opts.how, limitPct: opts.limitPct, marketProtection: opts.marketProtection != null ? opts.marketProtection : marketProtection(), tag: source === 'exitAll' ? 'jivexitall' : 'jivexit', meta: m });
    if (!o) return null;
    const v = market.varietyNow(mNow(), o.exchange, { orderType: o.order_type });
    if (!v.variety) return { symbol: p.tradingsymbol, qty: o.quantity, side: o.transaction_type, ok: false, reason: 'Market is closed and the AMO window is shut – cannot exit right now.' };
    let r = null; const s = now();
    // a local guard "rate" refusal means nothing was sent → waiting for the next gate slot is safe (bounded)
    for (let i = 0; i < 10; i++) { await g.take(); r = await exec.place(o, { variety: v.variety, source, exit: true, ltp: Number(p.last_price) || undefined, meta: { protective: true } }); if (r.ok || r.code !== 'rate') break; }
    return { symbol: p.tradingsymbol, exchange: o.exchange, product: o.product, qty: o.quantity, side: o.transaction_type, type: o.order_type, price: o.price, ok: !!r.ok, reason: r.reason, plain: r.ok ? null : (r.plain || prep.plainError(r.reason)), order_id: r.order_id, ms: now() - s, latency: r.latency };
  }
  async function exitPositions(list, opts = {}, source = 'exit') {
    syncGate(); const open = list.filter((p) => Number(p.quantity));
    return (await Promise.all(open.map((p) => placeExit(p, opts, source)))).filter(Boolean);
  }
  /**
   * Re-read positions after cancelling only when a cancelled order could have (partly) filled meanwhile:
   * an OPEN order, any order with fills, or any failed cancel. Successfully cancelled untriggered stop-losses
   * (TRIGGER PENDING) / AMOs cannot have changed the position, so the snapshot read in parallel is still right.
   */
  function needRefresh(orders, cancelled) {
    if (!cancelled.length) return false; if (cancelled.some((c) => !c.ok)) return true;
    return orders.some((o) => !['TRIGGER PENDING', 'AMO REQ RECEIVED'].includes(o.status) || Number(o.filled_quantity) > 0);
  }
  const same = (a, b) => String(a.tradingsymbol).toUpperCase() === String(b.tradingsymbol).toUpperCase() && String(a.exchange || 'NSE') === String(b.exchange || 'NSE');
  /**
   * Exit everything: open orders and positions are read in parallel; open orders (incl. protective SLs, so they
   * cannot trigger after the square-off) are cancelled in parallel; positions are re-read only if something was
   * cancelled (a cancel can race a fill); then every exit is fired in parallel through the gate.
   */
  async function exitAll({ source = 'exitAll', how = 'market', limitPct, marketProtection: mp } = {}) {
    const t0 = now(); const warn = [];
    // a failed order-book read must not block a panic exit: exits still go out, the user is told
    const [ords, pos0] = await Promise.all([openOrders().catch((e) => { warn.push('Could not read open orders (' + prep.plainError(e.message) + ') – check for leftover stop-losses.'); return []; }), positions()]);
    const cancelled = await cancelMany(ords, { source });
    const pos = needRefresh(ords, cancelled) ? await positions() : pos0;
    const exits = await exitPositions(pos, { how, limitPct, marketProtection: mp }, source);
    const ms = now() - t0;
    audit({ kind: 'exit', action: 'exit_all', source, exits: exits.length, failed: exits.filter((x) => !x.ok).length, cancelled: cancelled.length, ms, warn });
    return { cancelled, exits, ms, warn };
  }
  /**
   * Exit selected positions (by symbol/exchange[/product]): one parallel read of orders + positions, cancel those
   * symbols' open orders (stop-losses, so they cannot fire after the exit), then fire the exits in parallel.
   */
  async function exitMany(wanted, { how = 'market', limitPct, marketProtection: mp, source = 'exit' } = {}) {
    const t0 = now(); const match = (x) => wanted.some((w) => same(x, w) && (!w.product || x.product === w.product));
    const warn = [];
    const [ords, pos0] = await Promise.all([openOrders().catch((e) => { warn.push('Could not read open orders (' + prep.plainError(e.message) + ') – check for a leftover stop-loss.'); return []; }), positions()]);
    const mine = ords.filter(match);
    const cancelled = await cancelMany(mine, { source });
    const pos = (needRefresh(mine, cancelled) ? await positions() : pos0).filter((p) => match(p) && Number(p.quantity));
    if (!pos.length) return { cancelled, exits: [], ms: now() - t0, note: 'No open position in ' + wanted.map((w) => w.tradingsymbol).join(', ') + '.' };
    const exits = await exitPositions(pos, { how, limitPct, marketProtection: mp }, source);
    audit({ kind: 'exit', action: 'exit_selected', source, symbols: wanted.map((w) => w.tradingsymbol).slice(0, 20), exits: exits.length, failed: exits.filter((x) => !x.ok).length, ms: now() - t0 });
    return { cancelled, exits, ms: now() - t0, warn };
  }
  const exitOne = ({ exchange = 'NSE', tradingsymbol, product, ...o } = {}) => exitMany([{ exchange, tradingsymbol, product }], o);

  /** Place through the ops gate; a local guard 'rate' refusal sent nothing → wait one guard slot and try again (bounded). */
  async function placePaced(order, { variety = 'regular', source = 'manual', exit = false, meta, ltp } = {}) {
    let r = null;
    for (let i = 0; i < 12; i++) { if (!(g.waiting === 0 && g.tryTake())) await g.take(); r = await exec.place(order, { variety, source, exit, meta, ltp: Number(order.price) || Number(ltp) || ltpOf(order.exchange, order.tradingsymbol) }); if (r.ok || r.code !== 'rate') break; await nap(Math.ceil(1000 / Math.max(1, exit ? guard.limits.exitMaxOps : guard.limits.maxOps))); }
    return r;
  }
  // ---------- open queue ----------
  const queue = new OpenQueue({
    now, offset: clockOffset, setTimer, clearTimer, spin,
    // QA simulated open: the mock and Jiv share this machine's clock, so the queue's (NTP-corrected) target is openAt + offset
    qaOpenAt: () => { const q = market.qaState().openAt; return q ? q + (Number(clockOffset()) || 0) : null; },
    prewarm: async () => { syncGate(); const k = kite(); if (!live() || !k) return; const ms = await k.warmMany(Math.max(2, Math.min(4, guard.limits.exitMaxOps >> 1))).catch(() => null); lastWarm = { ms, at: now(), sockets: k.warmSockets(), prewarm: true }; push('trd:warm', lastWarm); },
    fire: async (it) => {
      const mode = live() ? 'live' : 'paper';
      if (it.mode && it.mode !== mode) return { ok: false, code: 'mode', reason: `Queued in ${it.mode.toUpperCase()} mode but Jiv is now in ${mode.toUpperCase()} – not sent.` };
      // v0.12 Quick scalp: the order is built at fire time (best price / auto direction) by the scalp engine; a scalp item never fires its placeholder
      let order = it.order; let after = null; let ltp;
      if (it.scalp) { const p = prepare ? prepare(it) : null; if (!p) return { ok: false, code: 'scalp', reason: 'Quick scalp engine not available – not sent.' }; if (p.result) return p.result; order = p.order; after = p.after; ltp = p.ltp; }
      const v = market.varietyNow(mNow() + (Number(clockOffset()) || 0), order.exchange, { orderType: order.order_type });
      const r = await placePaced(order, { variety: v.variety || it.variety || 'regular', source: it.scalp ? 'scalp' : 'openQueue', ltp });
      if (after) {
        // H5: tell the scalp engine whether the queue will retry (nothing reached Zerodha) so the slot goes back to 'queued' instead of failing
        after(r, { willRetry: !(r && r.ok) && !(r && r.ambiguous) && RETRYABLE(r) && it.attempts < queue.maxAttempts });
        // H3: an ambiguous timeout on a scalp entry is reconciled by the scalp engine itself (by tag) – the queue must not re-send it
        if (r && r.ambiguous) return { ok: false, code: 'scalp', reason: 'No reply from Zerodha – the Quick scalp engine is checking the order book by tag (nothing re-sent).' };
      }
      return r;
    },
    reconcile: async (it) => { if (!live()) return null; const k = kite(); if (!k) return null; const l = (await k.orders()) || []; return l.find((o) => o.tag === it.tag) || null; },
    onChange: (l) => push('trd:queue', l),
  });

  // ---------- keep warm ----------
  let warmTimer = null; let lastWarm = null;
  /** Keep ≥2 TLS sockets to Kite open while logged in (ping every intervalMs). */
  function keepWarm(intervalMs = 8000) {
    stopWarm(); const tick = async () => { const k = kite(); if (!k) return; const sockets = Math.max(2, Math.min(4, guard.limits.exitMaxOps >> 1)); const ms = await k.warmMany(sockets).catch(() => null); lastWarm = { ms, at: now(), sockets: k.warmSockets() }; push('trd:warm', lastWarm); };
    tick(); warmTimer = setInterval(tick, intervalMs); if (warmTimer.unref) warmTimer.unref(); return true;
  }
  function stopWarm() { if (warmTimer) clearInterval(warmTimer); warmTimer = null; }

  function status() { const k = kite(); return { gate: g.status(), warm: lastWarm, warmSockets: k ? k.warmSockets() : 0, connects: k && k.netStats ? k.netStats.connects : 0, queue: queue.list() }; }
  return { gate: g, placePaced, openOrders, positions, cancelMany, cancelAll, exitAll, exitOne, exitMany, exitPositions, queue, keepWarm, stopWarm, status };
}
module.exports = { createDesk, OPEN_LIVE };
