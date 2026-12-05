'use strict';
const { randomBytes } = require('crypto');
const { rupee } = require('./fmt');
/**
 * Pre-market Order Planner – a pure state machine. The host executes the returned actions and feeds events back.
 *
 * server mode: entry as AMO (or regular in session) → on fill, GTT OCO (stop + target) held on Zerodha's servers.
 *   Optional upfront GTT (created with the AMO) – may be rejected on trigger if shares are not yet in holdings.
 * local mode:  plan armed before the open → first qualifying tick after 09:15 places the entry →
 *   on fill, SL/SL-M + LIMIT target placed immediately → when one fills the other is cancelled (local OCO; Jiv must stay running).
 *
 * States: draft → armed | entry_pending → entry_open → protecting → protected → done
 *         plus cancelled · rejected · error · unprotected (an exit leg failed – user alerted)
 * Actions: {op:'place', role:'entry'|'sl'|'target', variety, order} · {op:'cancel', role, orderId}
 *          {op:'gtt', role:'oco', params} · {op:'deleteGtt', gttId} · {op:'alert', level, text}
 */
const market = require('./market');
const TAG = 'jivplan';
const MODES = ['server', 'local'];
const ENTRY_TYPES = ['LIMIT', 'MARKET', 'SL', 'SL-M'];
const FINAL = new Set(['done', 'cancelled', 'rejected', 'error']);

function num(x) { const n = Number(x); return Number.isFinite(n) ? n : 0; }
function refPrice(p, ltp) { return num(p.entry.price) || num(p.entry.trigger) || num(ltp); }

function validatePlan(p, { ltp } = {}) {
  const errs = []; const warns = [];
  if (!MODES.includes(p.mode)) errs.push('Mode must be server or local.');
  if (!p.exchange || !p.tradingsymbol) errs.push('Pick a symbol.');
  if (!['BUY', 'SELL'].includes(p.side)) errs.push('Side must be BUY or SELL.');
  if (!(num(p.qty) > 0) || !Number.isInteger(num(p.qty))) errs.push('Quantity must be a positive whole number.');
  if (!['CNC', 'MIS', 'NRML', 'MTF'].includes(p.product)) errs.push('Product must be CNC, MIS, NRML or MTF.');
  const e = p.entry || {};
  if (p.fastEntry && (p.mode !== 'local' || e.type !== 'LIMIT' || e.auto ||
      !['NSE', 'BSE'].includes(p.exchange) || !['MIS', 'CNC'].includes(p.product) ||
      !(p.fastEntry.maxSpreadPct > 0 && p.fastEntry.maxSpreadPct <= 5)))
    errs.push('Fast entry requires a local equity limit order and a spread cap above 0% and at most 5%.');
  if (!ENTRY_TYPES.includes(e.type)) errs.push('Entry type must be LIMIT, MARKET, SL or SL-M.');
  if ((e.type === 'LIMIT' || e.type === 'SL') && !(num(e.price) > 0)) errs.push('Entry needs a limit price.');
  if ((e.type === 'SL' || e.type === 'SL-M') && !(num(e.trigger) > 0)) errs.push('Entry needs a trigger price.');
  const stop = num(p.stop && p.stop.trigger); const tgt = num(p.target && p.target.price);
  if (!(stop > 0)) errs.push('Set a stop-loss trigger price.');
  const ref = refPrice(p, ltp);
  if (ref > 0 && stop > 0) {
    if (p.side === 'BUY' && stop >= ref) errs.push('For a BUY, the stop-loss must be below the entry price.');
    if (p.side === 'SELL' && stop <= ref) errs.push('For a SELL, the stop-loss must be above the entry price.');
  }
  if (ref > 0 && tgt > 0) {
    if (p.side === 'BUY' && tgt <= ref) errs.push('For a BUY, the target must be above the entry price.');
    if (p.side === 'SELL' && tgt >= ref) errs.push('For a SELL, the target must be below the entry price.');
  }
  if (p.mode === 'server') {
    if (p.product === 'MIS') errs.push('Server-side (GTT) protection is not available for MIS – use local mode or CNC/NRML.');
    if (!(tgt > 0)) errs.push('Server-side mode needs a target (GTT OCO has two legs).');
    if (p.side === 'SELL' && ['NSE', 'BSE'].includes(p.exchange)) errs.push('Buy-side GTT OCO is only allowed in F&O – short equity plans must use local mode (MIS).');
    if (ref > 50 && stop > 0 && Math.abs(ref - stop) / ref < 0.0025) errs.push('GTT triggers must be at least 0.25% away from the price.');
    if (p.upfrontGtt) warns.push('Upfront GTT: if it triggers before your shares are in holdings (or without CDSL TPIN/DDPI), Zerodha will reject the exit.');
  }
  if (p.mode === 'local') warns.push('Local OCO needs Jiv running and online until the position is closed.');
  if (e.type === 'MARKET' || e.type === 'SL-M' || (p.stop && p.stop.type === 'SL-M')) warns.push('MARKET/SL-M orders are sent with market protection; fill price is not guaranteed.');
  if (p.product === 'MIS') warns.push('MIS positions are auto-squared-off by Zerodha from 15:12–15:25.');
  return { errs, warns };
}

function entryParams(p, marketProtection = -1) {
  const e = p.entry; const o = { exchange: p.exchange, tradingsymbol: p.tradingsymbol, transaction_type: p.side, quantity: num(p.qty), product: p.product, order_type: e.type, validity: 'DAY', tag: TAG };
  if (p.fastEntry) { o.validity = 'IOC'; o.tag = p.entryTag; }
  if (e.type === 'LIMIT' || e.type === 'SL') o.price = num(e.price);
  if (e.type === 'SL' || e.type === 'SL-M') o.trigger_price = num(e.trigger);
  if (e.type === 'MARKET' || e.type === 'SL-M') o.market_protection = marketProtection;
  return o;
}
const exitSide = (p) => (p.side === 'BUY' ? 'SELL' : 'BUY');
const tick05 = (x) => Math.round(x * 20) / 20;
function slParams(p, qty, marketProtection = -1) {
  const s = p.stop; const o = { exchange: p.exchange, tradingsymbol: p.tradingsymbol, transaction_type: exitSide(p), quantity: qty, product: p.product, validity: 'DAY', tag: TAG, trigger_price: num(s.trigger) };
  if (s.type === 'SL') { const buf = num(s.limitBufPct || 1) / 100; o.order_type = 'SL'; o.price = tick05(exitSide(p) === 'SELL' ? o.trigger_price * (1 - buf) : o.trigger_price * (1 + buf)); } else { o.order_type = 'SL-M'; o.market_protection = marketProtection; }
  return o;
}
function targetParams(p, qty) { return { exchange: p.exchange, tradingsymbol: p.tradingsymbol, transaction_type: exitSide(p), quantity: qty, product: p.product, order_type: 'LIMIT', price: num(p.target.price), validity: 'DAY', tag: TAG }; }
function gttParams(p, qty, ltp) { return { exchange: p.exchange, tradingsymbol: p.tradingsymbol, ltp: num(ltp) || refPrice(p), qty, product: p.product, side: p.side, target: num(p.target.price), stop: num(p.stop.trigger), ...(num(p.tick) > 0 ? { tick: num(p.tick) } : {}) }; }

/** v0.12 QA round 2 (#8): a profit-plan entry is a price to REACH. BUY above the LTP (breakout) → SL-limit with trigger = entry
 *  (waits until the price rises to it, instead of a LIMIT that fills at once); BUY at/below the LTP → plain LIMIT (stays OPEN
 *  until the price comes down). Mirrored for SELL. Returns the entry spec to send. */
function autoEntry(p, ltp) {
  const e = p.entry || {}; const px = num(e.price); const l = num(ltp); if (!e.auto || !(px > 0) || !(l > 0)) return e;
  const t = num(p.tick) > 0 ? num(p.tick) : 0.05; const r = (x, up) => Math.round((up ? Math.ceil(x / t - 1e-9) : Math.floor(x / t + 1e-9)) * t * 100) / 100;
  if (p.side === 'BUY' && px > l) return { ...e, type: 'SL', trigger: px, price: r(px * 1.002, true) };
  if (p.side === 'SELL' && px < l) return { ...e, type: 'SL', trigger: px, price: r(px * 0.998, false) };
  return { ...e, type: 'LIMIT' };
}
class Planner {
  constructor({ now = () => Date.now(), marketProtection = -1 } = {}) { this.now = now; this.mp = marketProtection; this.plans = new Map(); this.byOrder = new Map(); this.seq = 0; }
  log(p, msg) { p.log.push({ t: this.now(), msg }); if (p.log.length > 100) p.log.shift(); }
  create(input, { ltp } = {}) {
    const p = { stop: { type: 'SL-M' }, target: {}, entry: {}, ...JSON.parse(JSON.stringify(input)) };
    p.qty = num(p.qty); p.id = p.id || `plan${++this.seq}_${this.now()}`;
    const v = validatePlan(p, { ltp }); if (v.errs.length) throw new Error(v.errs.join(' '));
    Object.assign(p, { state: 'draft', warns: v.warns, orders: {}, filledQty: 0, fillPrice: null, gttId: null, outcome: null, log: [], createdAt: this.now() });
    if (p.fastEntry) p.entryTag = 'jivfast' + randomBytes(6).toString('hex');
    p.prebuilt = { entry: entryParams(p, this.mp), sl: slParams(p, p.qty, this.mp), target: num(p.target.price) > 0 ? targetParams(p, p.qty) : null };
    this.log(p, `created (${p.mode})`); this.plans.set(p.id, p); return p;
  }
  get(id) { return this.plans.get(id); }
  list() { return [...this.plans.values()]; }
  remove(id) { const p = this.plans.get(id); if (p && !FINAL.has(p.state) && p.state !== 'draft') throw new Error('Cancel the plan first.'); this.plans.delete(id); }
  /** User confirmed. Returns actions. */
  arm(id, { ltp } = {}) {
    const p = this.plans.get(id); if (!p) throw new Error('No such plan'); if (p.state !== 'draft') throw new Error('Plan already ' + p.state);
    if (p.mode === 'local') { p.state = 'armed'; this.log(p, 'armed – fires on the first qualifying tick after 09:15'); return []; }
    if (p.entry && p.entry.auto && num(ltp) > 0) { const e2 = autoEntry(p, ltp); if (e2.type !== p.entry.type) { if (p.prebuiltBody) p.prebuiltBody.entry = undefined; this.log(p, `entry ${e2.type === 'SL' ? 'is beyond the price – stop-limit entry' : 'at/better than the price – LIMIT'}`); } p.entry = e2; p.prebuilt.entry = entryParams(p, this.mp); }
    const v = market.varietyNow(this.now(), p.exchange, { orderType: p.entry.type });
    if (!v.variety) throw new Error(v.reason || 'Orders cannot be placed right now.');
    p.state = 'entry_pending'; p.variety = v.variety; this.log(p, `sending entry as ${v.variety.toUpperCase()}${v.amo ? ' – ' + v.amo.note : ''}`);
    const acts = [{ op: 'place', role: 'entry', variety: v.variety, order: p.prebuilt.entry, plan: p.id }];
    if (p.upfrontGtt) acts.push({ op: 'gtt', role: 'oco', params: gttParams(p, p.qty, ltp), plan: p.id });
    return acts;
  }
  /** Local plans: evaluate the trigger on each tick. */
  onTick(tick) {
    const out = [];
    // protective exits that hit the order rate limit go first (≤3 orders/s is never exceeded – they wait for the next tick)
    for (const p of this.plans.values()) {
      if (!p.retryExits || p.instrument_token !== tick.instrument_token) continue;
      const roles = p.retryExits; p.retryExits = null;
      if (p.state !== 'protecting' && p.state !== 'protected' && p.state !== 'unprotected') continue;
      for (const role of roles) if (p.exitOrders && p.exitOrders[role] && !p.orders[role]) out.push({ op: 'place', role, variety: 'regular', order: p.exitOrders[role], plan: p.id });
    }
    for (const p of this.plans.values()) {
      if (p.mode !== 'local' || p.state !== 'armed' || p.instrument_token !== tick.instrument_token) continue;
      if (num(p.notBefore) > this.now()) continue;
      const st = market.status(this.now(), p.exchange); if (st.session !== 'open') continue;
      const w = p.when || { type: 'open' }; const px = tick.last_price;
      const ok = w.type === 'open' || (w.type === 'ltp_above' && px >= num(w.level)) || (w.type === 'ltp_below' && px <= num(w.level));
      if (!ok) continue;
      if (p.fastEntry) {
        const at = this.now();
        const fresh = (ts) => Number.isFinite(ts) && ts <= at + 1000 && at - ts <= 2500;
        const bid = tick.depth?.buy?.find((q) => q.price > 0 && q.quantity > 0)?.price;
        const ask = tick.depth?.sell?.find((q) => q.price > 0 && q.quantity > 0)?.price;
        let reason;
        if (!fresh(tick.recv_ts) || (p.armedLive && !fresh(tick.exchange_timestamp))) reason = 'Quote is stale or missing its timestamp.';
        else if (!(bid > 0 && ask >= bid) || 200 * (ask - bid) / (bid + ask) > p.fastEntry.maxSpreadPct) reason = 'Bid/ask unavailable or spread above your limit.';
        else if (p.side === 'BUY' ? ask > p.entry.price : bid < p.entry.price) reason = 'Executable price moved beyond your limit.';
        else if (p.side === 'BUY' ? bid <= p.stop.trigger : ask >= p.stop.trigger) reason = 'The stop price was already crossed.';
        if (reason) {
          p.state = 'cancelled'; p.skipped = true; p.error = reason;
          this.log(p, 'Fast entry skipped: ' + reason);
          out.push({ op: 'alert', level: 'warn', text: p.tradingsymbol + ': ' + reason, plan: p.id });
          continue;
        }
      }
      p.state = 'entry_pending'; p.variety = 'regular'; p.firedTick = tick.recv_ts || this.now();
      if (p.entry && p.entry.auto) { const e2 = autoEntry(p, px); if (e2.type !== p.entry.type) this.log(p, e2.type === 'SL' ? `entry ${rupee(num(p.entry.price))} is beyond the price ${rupee(px)} – sending a stop-limit entry (waits for the price to reach it)` : 'entry at/better than the price – LIMIT stays open until filled'); if (e2.type !== p.entry.type && p.prebuiltBody) p.prebuiltBody.entry = undefined; p.entry = e2; p.prebuilt.entry = entryParams(p, this.mp); }
      this.log(p, `trigger met at ${rupee(px)} – sending entry`);
      out.push({ op: 'place', role: 'entry', variety: 'regular', order: p.prebuilt.entry, plan: p.id, tick });
    }
    return out;
  }
  onPlaced(id, role, orderId) {
    const p = this.plans.get(id); if (!p) return [];
    if (role === 'oco') { p.gttId = orderId; this.log(p, `GTT OCO ${orderId} active`); if (p.state === 'protecting') p.state = 'protected'; return []; }
    if (p.fastEntry && p.state === 'done' && (role === 'sl' || role === 'target'))
      return [{ op: 'cancel', role, orderId, plan: p.id }];
    p.orders[role] = orderId; this.byOrder.set(String(orderId), { id, role });
    if (role === 'entry' && p.state === 'entry_pending') { p.state = 'entry_open'; this.log(p, `entry order ${orderId} open`); }
    if ((role === 'sl' || role === 'target') && p.state === 'protecting' && p.orders.sl && (p.orders.target || !p.prebuilt.target)) { p.state = 'protected'; this.log(p, 'stop-loss and target are live (local OCO)'); }
    // an instant fill (paper, or a fast Kite postback) can arrive before the place() response gave us the id – replay it now
    const early = this.early && this.early.get(String(orderId));
    if (early) { this.early.delete(String(orderId)); return this.onOrderUpdate(early); }
    return [];
  }
  onPlaceFailed(id, role, reason, code) {
    const p = this.plans.get(id); if (!p) return [];
    if (code === 'rate' && p.mode === 'local') { // order rate limit: not a failure – retry on the next tick
      this.log(p, `${role} waiting for the order rate limit – retrying on the next tick`);
      if (role === 'entry' && p.state === 'entry_pending') { p.state = 'armed'; return []; }
      if ((role === 'sl' || role === 'target') && p.exitOrders && p.exitOrders[role]) { p.retryExits = [...new Set([...(p.retryExits || []), role])]; return []; }
    }
    this.log(p, `${role} failed: ${reason}`);
    if (role === 'entry') { p.state = 'error'; p.error = reason; return p.gttId ? [{ op: 'deleteGtt', gttId: p.gttId, plan: id }] : []; }
    p.state = 'unprotected'; p.error = reason;
    return [{ op: 'alert', level: 'critical', text: `${p.tradingsymbol}: ${role === 'oco' ? 'GTT' : role} could not be placed (${reason}). Your position is NOT protected – act now.`, plan: id }];
  }
  /** Kite order update (WebSocket postback or polling): {order_id, status, filled_quantity, average_price, status_message} */
  onOrderUpdate(u) {
    const ref = this.byOrder.get(String(u.order_id));
    if (!ref) { // remember updates for ids we don't know yet (they may belong to an order whose place() is still returning)
      if (u && u.order_id != null) { const m = this.early || (this.early = new Map()); m.set(String(u.order_id), u); if (m.size > 200) m.delete(m.keys().next().value); }
      return [];
    }
    const p = this.plans.get(ref.id); if (!p || FINAL.has(p.state)) return [];
    const st = String(u.status || '').toUpperCase(); const filled = num(u.filled_quantity); const role = ref.role;
    if (role === 'entry') {
      if (p.state !== 'entry_open' && p.state !== 'entry_pending') return [];
      if (filled > (p.filledQty || 0)) { p.filledQty = filled; p.fillObservedAt = u.observedAt ?? this.now(); }
      if (st === 'COMPLETE' || ((st === 'CANCELLED' || st === 'REJECTED') && p.filledQty > 0))
        return this.protect(p, p.filledQty || p.qty, num(u.average_price) || p.fillPrice);
      if (filled > 0 && num(u.average_price)) p.fillPrice = num(u.average_price);
      if (st === 'CANCELLED' || st === 'REJECTED') { p.state = st === 'REJECTED' ? 'rejected' : 'cancelled'; p.error = u.status_message || (p.fastEntry ? 'Immediate-or-cancel entry did not fill.' : null); this.log(p, `entry ${st.toLowerCase()}${u.status_message ? ': ' + u.status_message : ''}`); return p.gttId ? [{ op: 'deleteGtt', gttId: p.gttId, plan: p.id }] : []; }
      return [];
    }
    if (role === 'sl' || role === 'target') {
      const other = role === 'sl' ? 'target' : 'sl';
      if (st === 'COMPLETE') {
        p.state = 'done'; p.outcome = role === 'sl' ? 'stop' : 'target'; p.exitPrice = num(u.average_price); this.log(p, `${role === 'sl' ? 'stop-loss' : 'target'} filled at ${rupee(p.exitPrice)} – cancelling the other leg`);
        return p.orders[other] ? [{ op: 'cancel', role: other, orderId: p.orders[other], plan: p.id }] : [];
      }
      if (st === 'REJECTED' || (st === 'CANCELLED' && !p.cancelling)) { p.state = 'unprotected'; return [{ op: 'alert', level: 'critical', text: `${p.tradingsymbol}: ${role} order ${st.toLowerCase()} (${u.status_message || ''}). Position may be unprotected.`, plan: p.id }]; }
    }
    return [];
  }
  protect(p, qty, price) {
    p.fillObservedAt ??= this.now();
    p.filledQty = qty; p.fillPrice = price; p.state = 'protecting'; this.log(p, `entry filled ${qty} @ ${rupee(price)}`);
    if (p.mode === 'server') {
      if (p.gttId) { p.state = 'protected'; return qty !== p.qty ? [{ op: 'alert', level: 'warn', text: `${p.tradingsymbol}: entry partly filled (${qty}/${p.qty}); upfront GTT is for ${p.qty}. Review it.`, plan: p.id }] : []; }
      return [{ op: 'gtt', role: 'oco', params: gttParams(p, qty, price), plan: p.id }];
    }
    const sl = qty === p.qty ? p.prebuilt.sl : slParams(p, qty, this.mp);
    const acts = [{ op: 'place', role: 'sl', variety: 'regular', order: sl, plan: p.id }];
    if (p.prebuilt.target) acts.push({ op: 'place', role: 'target', variety: 'regular', order: qty === p.qty ? p.prebuilt.target : targetParams(p, qty), plan: p.id });
    p.exitOrders = Object.fromEntries(acts.map((x) => [x.role, x.order]));
    return acts;
  }
  /** Server mode: GTT reported triggered/deleted by polling. */
  onGttStatus(id, status) { const p = this.plans.get(id); if (!p || p.state !== 'protected') return []; if (status === 'triggered') { p.state = 'done'; p.outcome = 'gtt'; this.log(p, 'GTT triggered'); } return []; }
  /**
   * Move the stop-loss of a live plan (e.g. trail it). Before the entry fills only the stored stop changes; for a
   * protected local plan the old SL order is cancelled and a new one placed. GTT (server) stops must be edited in Kite.
   */
  modifyStop(id, trigger, { ltp } = {}) {
    const p = this.plans.get(id); if (!p) throw new Error('No such plan'); if (FINAL.has(p.state)) throw new Error('Plan already ' + p.state);
    const t = num(trigger); if (!(t > 0)) throw new Error('Give a valid stop-loss price.');
    const ref = num(ltp) || num(p.fillPrice) || refPrice(p);
    if (ref > 0 && p.side === 'BUY' && t >= ref) throw new Error(`For a BUY the stop-loss must be below the current price (${rupee(ref)}).`);
    if (ref > 0 && p.side === 'SELL' && t <= ref) throw new Error(`For a SELL the stop-loss must be above the current price (${rupee(ref)}).`);
    const live = ['protected', 'protecting', 'unprotected'].includes(p.state);
    if (p.mode === 'server' && (p.gttId || live)) throw new Error('This plan\'s stop-loss is a GTT on Zerodha – change it in Kite → GTT (or cancel the plan and make a new one).');
    const old = num(p.stop.trigger); p.stop = { ...p.stop, trigger: t }; p.prebuilt.sl = slParams(p, p.qty, this.mp);
    this.log(p, `stop-loss moved ${rupee(old)} → ${rupee(t)}`);
    if (!live) return { acts: [], old };
    const acts = [];
    if (p.orders.sl) { acts.push({ op: 'cancel', role: 'sl', orderId: p.orders.sl, plan: p.id }); this.byOrder.delete(String(p.orders.sl)); delete p.orders.sl; }
    p.state = 'protecting';
    acts.push({ op: 'place', role: 'sl', variety: 'regular', order: slParams(p, p.filledQty || p.qty, this.mp), plan: p.id });
    return { acts, old };
  }
  /** User cancel or kill switch. Cancels unfilled entries; with exits=true also cancels protective legs/GTT. */
  cancel(id, { exits = false } = {}) {
    const p = this.plans.get(id); if (!p || FINAL.has(p.state)) return [];
    const acts = [];
    if (p.state === 'draft' || p.state === 'armed') { p.state = 'cancelled'; this.log(p, 'cancelled before sending'); return acts; }
    if (p.state === 'entry_open' && p.orders.entry) { acts.push({ op: 'cancel', role: 'entry', orderId: p.orders.entry, plan: p.id }); p.cancelling = true; if (p.gttId) acts.push({ op: 'deleteGtt', gttId: p.gttId, plan: p.id }); this.log(p, 'cancelling entry'); }
    if (exits && ['protected', 'protecting', 'unprotected'].includes(p.state)) {
      p.cancelling = true; for (const r of ['sl', 'target']) if (p.orders[r]) acts.push({ op: 'cancel', role: r, orderId: p.orders[r], plan: p.id });
      if (p.gttId) acts.push({ op: 'deleteGtt', gttId: p.gttId, plan: p.id }); p.state = 'cancelled'; this.log(p, 'exits cancelled by user – position is now unmanaged');
    }
    return acts;
  }
  /** Kill switch: stop armed plans and pending entries; keep protective exits so open positions stay protected. */
  killAll() { let acts = []; for (const p of this.plans.values()) if (['draft', 'armed', 'entry_pending', 'entry_open'].includes(p.state)) acts = acts.concat(this.cancel(p.id)); return acts; }
  toJSON() { return this.list(); }
  load(arr) { for (const p of arr || []) {
    if (p.fastEntry && p.state === 'armed') { p.state = 'cancelled'; p.error = 'Disarmed on restart. Review broker orders before creating a new plan.'; }
    if (p.fastEntry && p.state === 'entry_pending' && !p.orders?.entry) p.state = 'entry_unknown';
    this.plans.set(p.id, p); for (const [role, oid] of Object.entries(p.orders || {})) this.byOrder.set(String(oid), { id: p.id, role }); } }
}

/** SNTP offset maths: t0 client send, t1 server receive, t2 server transmit, t3 client receive (ms). */
function ntpOffset(t0, t1, t2, t3) { return { offset: ((t1 - t0) + (t2 - t3)) / 2, delay: (t3 - t0) - (t2 - t1) }; }

/** v0.12 QA (#6): the stop-loss / target legs a plan will send once its entry fills – shown as child rows under the entry in Orders. */
function pendingLegs(plans) {
  const out = [];
  for (const p of plans || []) {
    if (!['armed', 'entry_pending', 'entry_open'].includes(p.state)) continue;
    const pb = p.prebuilt || {}; const legs = [];
    const gtt = p.mode === 'server';
    if (pb.sl) legs.push({ role: 'sl', label: gtt ? 'GTT stop' : 'Stop-loss', order_type: pb.sl.order_type, transaction_type: pb.sl.transaction_type, quantity: pb.sl.quantity, trigger_price: pb.sl.trigger_price, price: pb.sl.price || null });
    if (pb.target) legs.push({ role: 'target', label: gtt ? 'GTT target' : 'Target', order_type: pb.target.order_type, transaction_type: pb.target.transaction_type, quantity: pb.target.quantity, price: pb.target.price });
    if (!legs.length) continue;
    out.push({ plan: p.id, entryOrderId: p.orders && p.orders.entry ? String(p.orders.entry) : null, state: p.state, exchange: p.exchange, tradingsymbol: p.tradingsymbol, product: p.product, side: p.side, qty: p.qty, entry: pb.entry || null, notBefore: p.notBefore || null, status: 'waits for entry fill', legs });
  }
  return out;
}
module.exports = { autoEntry, pendingLegs, Planner, validatePlan, entryParams, slParams, targetParams, gttParams, ntpOffset, TAG };
