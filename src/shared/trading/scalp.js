'use strict';
/**
 * v0.12 "Quick scalp" (opening scalp): book a small, fixed profit per share (default ₹0.50) right after the open.
 *
 * Flow per round: entry (MIS LIMIT at the best price, or MARKET with market protection) → on the FILL event the
 * target LIMIT (fill ± profit) and the SL-M (fill ∓ stop) go out at once, in parallel, linked as an OCO by Jiv
 * (one fills → the other is cancelled). Optional: pre-place the target with the entry; auto-repeat (default OFF, capped).
 *
 * Pure logic + a small engine with injected I/O so it runs the same in tests, PAPER and LIVE. Every order still goes
 * through the host's Executor (RiskGuard: kill switch, limits, Discipline Lock, ≤8 orders/s pacing, market hours).
 * Charges are Zerodha equity-intraday charges (shared/trading/charges.js): brokerage ₹20 or 0.03 % per executed order
 * (lower), STT 0.025 % on the sell side, NSE txn 0.00307 %, SEBI ₹10/crore, stamp 0.003 % on the buy side, GST 18 %.
 */
const charges = require('./charges');
const { rupee } = require('./fmt');
const fo = require('./failover');

const LIMITS = Object.freeze({ reconcileMs: [400, 1500, 4000], firstTickWaitMs: 1500, staleTickMs: 120000, unmatchedMax: 200, unmatchedMs: 30000, wsFallbackMs: 600, profitMin: 0.05, profitMax: 5, slMin: 0.05, slMax: 50, maxRepeat: 10, maxList: 5, repeatGapMs: 1000, biasWaitMs: 3000, entryTimeoutMs: 5000, entryTimeoutMaxMs: 60000 });
const DEFAULTS = Object.freeze({ profit: 0.5, sl: 0.5, side: 'BUY', entryHow: 'market', preTarget: false, repeat: 0, dailyTarget: 0, maxLoss: 0 });
const n0 = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const r2 = (x) => Math.round(x * 100) / 100;
const EPS = 1e-9;
/** Round to the tick: mode 'near' | 'up' | 'down'. No float noise (returns 2-decimal clean numbers for ≥0.01 ticks). */
function roundTick(x, tick = 0.05, mode = 'near') {
  const t = n0(tick) > 0 ? n0(tick) : 0.05; const q = x / t;
  const k = mode === 'up' ? Math.ceil(q - 1e-7) : mode === 'down' ? Math.floor(q + 1e-7) : Math.round(q);
  return Math.round(k * t * 1e6) / 1e6;
}
/** ₹ per share clamped to [0.05, 5] and snapped to a whole number of ticks (at least 1 tick). */
function snapProfit(p, tick = 0.05) {
  const t = n0(tick) > 0 ? n0(tick) : 0.05; let v = n0(p) || DEFAULTS.profit;
  v = Math.min(LIMITS.profitMax, Math.max(LIMITS.profitMin, v));
  return Math.max(t, roundTick(v, t, 'near'));
}
function snapSl(p, tick = 0.05) { const t = n0(tick) > 0 ? n0(tick) : 0.05; let v = n0(p) || DEFAULTS.sl; v = Math.min(LIMITS.slMax, Math.max(LIMITS.slMin, v)); return Math.max(t, roundTick(v, t, 'near')); }

/** Zerodha intraday charges for one round trip (entry + exit), any direction. */
function roundTrip({ side = 'BUY', entry, exit, qty, exchange = 'NSE' }) {
  const buy = side === 'BUY' ? entry : exit; const sell = side === 'BUY' ? exit : entry;
  return charges.calc({ segment: 'equity_intraday', exchange, buy, sell, qty });
}
const netAt = (price, qty, move, exchange, side = 'BUY') => {
  const exit = side === 'BUY' ? price + move : price - move; const c = roundTrip({ side, entry: price, exit, qty, exchange });
  return { gross: r2(move * qty), charges: c.total, net: r2(move * qty - c.total), c };
};
/** Smallest quantity for which `profit` per share is still positive AFTER all charges; null = never (charges per share ≥ profit). */
function breakEvenQty({ price, profit, exchange = 'NSE', side = 'BUY', maxQty = 1e7 }) {
  if (!(price > 0) || !(profit > 0)) return null;
  const f = (q) => netAt(price, q, profit, exchange, side).net;
  if (f(maxQty) <= 0) return null;
  let lo = 1; let hi = maxQty; if (f(1) > 0) return 1;
  while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if (f(mid) > 0) hi = mid; else lo = mid; }
  return hi;
}
/** Smallest ₹/share (whole ticks, ≤ ₹5) that is profitable after charges at this quantity; null if none ≤ ₹5. */
function minProfitFor({ price, qty, tick = 0.05, exchange = 'NSE', side = 'BUY' }) {
  if (!(price > 0) || !(qty > 0)) return null;
  for (let k = 1; k * tick <= LIMITS.profitMax + EPS; k++) { const p = roundTick(k * tick, tick); if (netAt(price, qty, p, exchange, side).net > 0) return p; }
  return null;
}
/** Shares needed so that the target nets at least `want` rupees after charges (null if impossible / > 1e7). */
function qtyForNet({ price, profit, want = 100, exchange = 'NSE', side = 'BUY' }) {
  if (!(price > 0) || !(profit > 0)) return null; const f = (q) => netAt(price, q, profit, exchange, side).net;
  if (f(1e7) < want) return null; let lo = 0; let hi = 1e7; while (hi - lo > 1) { const m = Math.floor((lo + hi) / 2); if (f(m) >= want) hi = m; else lo = m; } return hi;
}
function qtyFor({ qty, capital, price, lot = 1 }) {
  if (n0(qty) > 0) return Math.max(lot, Math.floor(n0(qty) / lot) * lot);
  if (n0(capital) > 0 && price > 0) return Math.floor(n0(capital) / price / lot) * lot;
  return 0;
}
/**
 * The numbers the panel shows: net profit at the target, net loss at the stop, break-even quantity, warnings.
 * inp: { price, qty | capital, profit, sl, tick, lot, exchange, side, bid, ask, limits: { maxQty, maxOrderValue } }
 */
function math(inp = {}) {
  const tick = n0(inp.tick) > 0 ? n0(inp.tick) : 0.05; const lot = n0(inp.lot) > 1 ? Math.floor(n0(inp.lot)) : 1; const ex = inp.exchange || 'NSE';
  const side = inp.side === 'SELL' ? 'SELL' : 'BUY'; const price = n0(inp.price); const profit = snapProfit(inp.profit, tick); const sl = snapSl(inp.sl, tick);
  // M5: an optional stop-loss cushion (ticks beyond the ₹ stop) is real extra risk – count it in the loss at the stop
  const slEff = r2(sl + Math.max(0, Math.floor(n0(inp.cushionTicks))) * tick);
  const qty = qtyFor({ qty: inp.qty, capital: inp.capital, price, lot });
  const out = { ok: price > 0 && qty > 0, side, price, qty, profit, sl, slEff, tick, warns: [] };
  if (!(price > 0)) { out.warns.push('No price yet for this symbol.'); return out; }
  const be = breakEvenQty({ price, profit, exchange: ex, side }); out.breakEvenQty = be;
  out.chargesPerShareBig = r2(roundTrip({ side, entry: price, exit: side === 'BUY' ? price + profit : price - profit, qty: 1e6, exchange: ex }).total / 1e6);
  if (be == null) out.warns.push(`₹${profit.toFixed(2)} per share can never beat the charges at ${rupee(price)} (they are about ${rupee(out.chargesPerShareBig)} per share even on a big order). Pick a cheaper stock or a bigger move.`);
  if (profit < tick * 2 - EPS) out.warns.push(`₹${profit.toFixed(2)} is just ${Math.round(profit / tick)} tick (tick ₹${tick}) – one tick of slippage wipes it out.`);
  const spread = n0(inp.ask) > 0 && n0(inp.bid) > 0 ? r2(n0(inp.ask) - n0(inp.bid)) : null; out.spread = spread;
  if (spread != null && spread >= profit - EPS) out.warns.push(`The spread is ${rupee(spread)} – as big as your ₹${profit.toFixed(2)} target, so buying at the offer and selling ₹${profit.toFixed(2)} higher needs a move of more than the whole spread. Unrealistic right now.`);
  else if (spread != null && spread >= profit / 2 - EPS) out.warns.push(`The spread (${rupee(spread)}) is half or more of your ₹${profit.toFixed(2)} target – fills may be slow.`);
  if (qty > 0) {
    const t = netAt(price, qty, profit, ex, side); const s = netAt(price, qty, -slEff, ex, side);
    Object.assign(out, { gross: t.gross, charges: t.charges, net: t.net, breakdown: t.c, lossAtSl: r2(-s.net), grossLoss: r2(slEff * qty), value: r2(price * qty), rrNet: t.net > 0 && s.net < 0 ? Math.floor((t.net / -s.net) * 100) / 100 : 0 });
    if (be != null && qty < be) out.warns.push(`${qty} shares is too few: charges eat the ₹${profit.toFixed(2)}. You need at least ${be} shares to make anything (net ${rupee(t.net)} now).`);
    else if (t.net <= 0) out.warns.push(`At ${qty} shares the target makes ${rupee(t.net)} after charges.`);
    out.winRateNeeded = t.net > 0 ? Math.round((out.lossAtSl / (t.net + out.lossAtSl)) * 100) : null;
    out.qtyFor100 = qtyForNet({ price, profit, want: 100, exchange: ex, side });
    const mp = minProfitFor({ price, qty, tick, exchange: ex, side }); out.minProfit = mp;
    const L = inp.limits || {};
    if (n0(L.maxQty) > 0 && qty > n0(L.maxQty)) out.warns.push(`Your Jiv limit allows max ${n0(L.maxQty)} shares per order (Settings ▸ Limits) – the order would be blocked.`);
    if (n0(L.maxOrderValue) > 0 && price * qty > n0(L.maxOrderValue)) out.warns.push(`Order value ${rupee(price * qty)} is above your max order value ${rupee(n0(L.maxOrderValue))} (Settings ▸ Limits) – the order would be blocked.`);
  }
  return out;
}

/** Direction from pre-open and the first ticks: gap of the IEP/open vs previous close, buy/sell quantity imbalance, first move vs ref. */
function bias(t, { ref, tick = 0.05 } = {}) {
  if (!t) return { side: null, score: 0, why: ['no tick yet'] };
  let s = 0; const why = []; const o = t.ohlc || {};
  const pc = n0(o.close); const op = n0(o.open);
  if (pc > 0 && op > 0) { const g = ((op - pc) / pc) * 100; if (g >= 0.1) { s++; why.push(`opened ${g.toFixed(2)}% above yesterday's close`); } else if (g <= -0.1) { s--; why.push(`opened ${Math.abs(g).toFixed(2)}% below yesterday's close`); } }
  const b = n0(t.total_buy_quantity); const q = n0(t.total_sell_quantity);
  if (b > 0 && q > 0) { const r = b / q; if (r >= 1.25) { s++; why.push(`buyers ${r.toFixed(2)}× sellers`); } else if (r <= 0.8) { s--; why.push(`sellers ${(1 / r).toFixed(2)}× buyers`); } }
  if (n0(ref) > 0 && n0(t.last_price) > 0) { const mv = n0(t.last_price) - n0(ref); if (mv >= 2 * tick - EPS) { s++; why.push(`first ticks up ${rupee(mv)}`); } else if (mv <= -2 * tick + EPS) { s--; why.push(`first ticks down ${rupee(-mv)}`); } }
  return { side: s > 0 ? 'BUY' : s < 0 ? 'SELL' : null, score: s, why: why.length ? why : ['no clear direction'] };
}

/** Entry order: LIMIT at the best price (buy at the offer / sell at the bid, else LTP), or MARKET with market protection. */
function entryOrder({ exchange = 'NSE', tradingsymbol, side, qty, how = 'limit', tick = 0.05, ltp, bid, ask, marketProtection = -1, tag }) {
  const o = { exchange, tradingsymbol, transaction_type: side, quantity: qty, product: 'MIS', validity: 'DAY', tag };
  if (how === 'market') { o.order_type = 'MARKET'; o.market_protection = marketProtection; return o; }
  const best = side === 'BUY' ? (n0(ask) > 0 ? n0(ask) : n0(ltp)) : (n0(bid) > 0 ? n0(bid) : n0(ltp));
  if (!(best > 0)) return null;
  o.order_type = 'LIMIT'; o.price = roundTick(best, tick, side === 'BUY' ? 'up' : 'down'); return o;
}
/** Target LIMIT at fill ± profit (never less than the profit after rounding) and SL-M at fill ∓ stop.
 *  Default rounding never widens the stop. `cushionTicks` (optional) places the trigger that many ticks further
 *  from the fill so a tight spread right after the fill is less likely to trip it – this increases risk by cushion times tick
 *  per share and is shown in the More options (default 0). */
function exitOrders({ exchange = 'NSE', tradingsymbol, side, qty, fill, profit, sl, tick = 0.05, marketProtection = -1, tag, cushionTicks = 0 }) {
  const xs = side === 'BUY' ? 'SELL' : 'BUY'; const base = { exchange, tradingsymbol, transaction_type: xs, quantity: qty, product: 'MIS', validity: 'DAY', tag };
  const target = { ...base, order_type: 'LIMIT', price: side === 'BUY' ? roundTick(fill + profit, tick, 'up') : roundTick(fill - profit, tick, 'down') };
  const pad = Math.max(0, Math.floor(Number(cushionTicks) || 0)) * (n0(tick) > 0 ? n0(tick) : 0.05);
  const trg = pad > 0
    ? (side === 'BUY' ? roundTick(fill - sl - pad, tick, 'down') : roundTick(fill + sl + pad, tick, 'up'))
    : (side === 'BUY' ? roundTick(fill - sl, tick, 'up') : roundTick(fill + sl, tick, 'down'));
  const stop = { ...base, order_type: 'SL-M', trigger_price: trg, market_protection: marketProtection };
  return { target, stop };
}

const OPEN_STATES = new Set(['queued', 'waitingBias', 'waitingTick', 'entering', 'stopping', 'inTrade', 'between']);
/** Local RiskGuard refusals where a different (smaller / allowed) backup can still pass. */
const SWITCHABLE_GUARD = new Set(['maxQty', 'maxValue', 'symbol']);
/**
 * Engine. deps: { now, hr (ms, high-res), place(order, { exit, role, scalpId }) → {ok, order_id, reason, code},
 * cancel(orderId) → any, quote(exchange, symbol) → { ltp, bid, ask, tick }, onChange(list), log(entry), setTimer, killed() }
 */
class Scalper {
  constructor(deps = {}) {
    this.d = { canTrade: () => true, onSwitch: () => {}, fallback: null, now: () => Date.now(), hr: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()), place: async () => ({ ok: false, reason: 'no broker' }), cancel: async () => true, quote: () => null, onChange: () => {}, log: () => {}, setTimer: (f, ms) => setTimeout(f, ms), killed: () => false, mode: () => 'paper', marketProtection: () => -1, reconcile: null, clock: () => null, ...deps };
    // unmatched: order updates that arrived before we knew the order id (WS postback before the REST reply, no tag) – replayed once the id is known
    this.items = new Map(); this.byTag = new Map(); this.byOrder = new Map(); this.unmatched = new Map(); this.seq = 0; this.lat = []; this.swLat = [];
  }
  /** cfg: { exchange, tradingsymbol, instrument_token, tick, lot, side BUY|SELL|AUTO, qty, capital, profit, sl, entryHow, preTarget, repeat, dailyTarget, maxLoss } */
  add(cfg = {}) {
    const sym = String(cfg.tradingsymbol || '').toUpperCase(); if (!sym) throw new Error('Pick a symbol.');
    if ([...this.items.values()].filter((x) => OPEN_STATES.has(x.state)).length >= LIMITS.maxList) throw new Error(`At most ${LIMITS.maxList} quick scalps at a time.`);
    // M9: one slot per symbol (also a not-yet-started one) – two slots on one symbol would share one position at Zerodha
    if ([...this.items.values()].some((x) => (OPEN_STATES.has(x.state) || x.state === 'idle') && x.tradingsymbol === sym)) throw new Error(`${sym} already has an active quick scalp – stop it first.`);
    const tick = n0(cfg.tick) > 0 ? n0(cfg.tick) : 0.05; const lot = n0(cfg.lot) > 1 ? Math.floor(n0(cfg.lot)) : 1;
    const q = this.d.quote(cfg.exchange || 'NSE', sym) || {}; const qty = qtyFor({ qty: cfg.qty, capital: cfg.capital, price: n0(q.ltp) || n0(cfg.price), lot });
    if (!(qty > 0)) throw new Error('Enter a quantity (or capital, with a live price).');
    const side = ['BUY', 'SELL', 'AUTO'].includes(cfg.side) ? cfg.side : 'BUY';
    const repeat = Math.max(0, Math.min(LIMITS.maxRepeat, Math.floor(n0(cfg.repeat))));
    const id = 'sc' + (++this.seq).toString(36) + (this.d.now() % 1e6).toString(36);
    const backups = (Array.isArray(cfg.backups) ? cfg.backups : []).map((b) => (typeof b === 'string' ? { tradingsymbol: b } : b)).filter((b) => b && b.tradingsymbol && String(b.tradingsymbol).toUpperCase() !== sym)
      .slice(0, fo.LIMITS.maxBackups).map((b) => ({ exchange: b.exchange || cfg.exchange || 'NSE', tradingsymbol: String(b.tradingsymbol).toUpperCase(), instrument_token: b.instrument_token || null, tick: n0(b.tick) > 0 ? n0(b.tick) : null, lot: n0(b.lot) > 1 ? Math.floor(n0(b.lot)) : 1, why: b.why || null, warn: b.warn || null }));
    const bkSource = ['yours', 'auto', 'none'].includes(cfg.backupSource) ? cfg.backupSource : null; // null = engine-level add() without a planner: no claim about where the list came from
    const bkDropped = (Array.isArray(cfg.backupDropped) ? cfg.backupDropped : []).slice(0, 12).map((d) => ({ symbol: String(d.symbol || '').toUpperCase(), why: String(d.why || '').slice(0, 160) })).filter((d) => d.symbol);
    const price0 = n0(q.ltp) || n0(cfg.price);
    const s = { id, exchange: cfg.exchange || 'NSE', tradingsymbol: sym, primary: sym, backups, bkSource, bkDropped, fo: fo.normCfg(cfg.failover), attempts: 1, tried: new Set([sym]), switches: [], profitAsked: n0(cfg.profit) || DEFAULTS.profit, slAsked: n0(cfg.sl) || DEFAULTS.sl, riskBudget: 0, riskPerTrade: 0, lossBooked: 0, primaryQty: qty, notional: price0 > 0 ? r2(qty * price0) : 0, aiReason: cfg.aiReason || null, instrument_token: cfg.instrument_token || null, tick, lot, side, qty, profit: snapProfit(cfg.profit, tick), sl: snapSl(cfg.sl, tick), entryHow: cfg.entryHow === 'limit' ? 'limit' : 'market', preTarget: !!cfg.preTarget, repeat, dailyTarget: Math.max(0, n0(cfg.dailyTarget)), maxLoss: Math.max(0, n0(cfg.maxLoss)), entryTimeoutMs: cfg.entryTimeoutMs == null ? LIMITS.entryTimeoutMs : Math.max(0, Math.min(LIMITS.entryTimeoutMaxMs, Math.floor(n0(cfg.entryTimeoutMs)))), mode: this.d.mode(), state: 'idle', round: 0, rounds: [], net: 0, cur: null, status: 'Ready', log: [], createdAt: this.d.now() };
    // M3/M5: each trade in the slot (primary or backup) risks at most the primary's stop (incl. any cushion); the slot in total
    // risks your 'stop at loss ₹' when set (never less than one primary stop), else exactly one primary stop
    s.riskPerTrade = r2(s.qty * (s.sl + this.padOf(s, s.tick)));
    s.riskBudget = s.maxLoss > 0 ? r2(Math.max(s.maxLoss, s.riskPerTrade)) : s.riskPerTrade;
    this.items.set(id, s); this.changed(); return this.view(s);
  }
  padOf(s, tick) { return Math.max(0, Math.floor(n0(s.fo && s.fo.slCushionTicks))) * (n0(tick) > 0 ? n0(tick) : 0.05); }
  /** byOrder entries are scoped to the round that placed them (M2): a late update of an old round never touches the current one. */
  track(s, oid, role) { this.byOrder.set(String(oid), { id: s.id, role, round: s.cur ? s.cur.round : s.round }); }
  park(u) {
    const now = this.d.now(); this.unmatched.set(String(u.order_id), { u, at: now });
    for (const [k, v] of this.unmatched) { if (this.unmatched.size <= LIMITS.unmatchedMax && now - v.at <= LIMITS.unmatchedMs) break; this.unmatched.delete(k); }
  }
  takeUnmatched(oid) { const v = this.unmatched.get(String(oid)); if (!v) return null; this.unmatched.delete(String(oid)); return this.d.now() - v.at <= LIMITS.unmatchedMs ? v.u : null; }
  /** live price for the RiskGuard's order-value check of a MARKET order (no price on the order itself) */
  ltpOf(s) { const q = this.d.quote(s.exchange, s.tradingsymbol) || {}; return n0(q.ltp) || undefined; }
  get(id) { return this.items.get(id) || null; }
  list() { return [...this.items.values()].map((s) => this.view(s)); }
  view(s) { const { cur, tried, ...rest } = s; return { ...rest, tried: [...(tried || [])], budgetLeft: r2(s.riskBudget - s.lossBooked), cur: cur ? { side: cur.side, entry: cur.entry || null, fill: cur.fill || null, target: cur.target || null, stop: cur.stop || null, latency: cur.latency || null } : null, log: s.log.slice(-8), latency: this.latencyStats() }; }
  remove(id) { const s = this.items.get(id); if (!s) return false; if (OPEN_STATES.has(s.state) && s.state !== 'queued') throw new Error('Stop it first.'); this.items.delete(id); this.changed(); return true; }
  changed() { try { this.d.onChange(this.list()); } catch { /* ignore */ } }
  note(s, text, extra) { s.status = text; s.log.push({ at: this.d.now(), text }); if (s.log.length > 50) s.log.shift(); this.d.log({ kind: 'scalp', id: s.id, symbol: s.tradingsymbol, text, ...(extra || {}) }); this.changed(); }
  newTag(s) { const t = ('jivs' + s.id + 'r' + (s.round + 1)).replace(/[^a-z0-9]/gi, '').slice(0, 20); return t; }
  /** queued for the open (the host's OpenQueue fires it via prepare()) */
  markQueued(id, { at, tag, queueId }) { const s = this.items.get(id); if (!s) throw new Error('No such scalp.'); s.state = 'queued'; s.queueAt = at; s.queueTag = tag; s.queueId = queueId; this.byTag.set(tag, s.id); this.note(s, `Queued for ${new Date(at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })} IST`); }
  /** Decide side now; null = wait for a clear first-tick bias. */
  sideNow(s) {
    if (s.side !== 'AUTO') return { side: s.side, why: ['your choice'] };
    if (s.preSide && !s.preUsed) { s.preUsed = true; return { side: s.preSide, why: [`pre-open${s.preBy === 'ai' ? ' (AI Assist)' : ''}: ${(s.preWhy || []).join(', ')}`] }; }
    const q = this.d.quote(s.exchange, s.tradingsymbol) || {}; const b = bias(q.tick, { ref: s.biasRef, tick: s.tick });
    return { side: b.side, why: b.why };
  }
  buildEntry(s, side, tag, how = s.entryHow) { const q = this.d.quote(s.exchange, s.tradingsymbol) || {}; return entryOrder({ exchange: s.exchange, tradingsymbol: s.tradingsymbol, side, qty: s.qty, how, tick: s.tick, ltp: q.ltp, bid: q.bid, ask: q.ask, marketProtection: this.d.marketProtection(), tag }); }
  /** Called by the host's queue at 09:15:00 (NTP-corrected). Returns { order } to fire now, or { result } when nothing is sent now. */
  prepare(id, tag) {
    const s = this.items.get(id); if (!s || s.state !== 'queued') return { result: { ok: false, code: 'scalp', reason: 'Quick scalp was stopped.' } };
    if (this.d.killed()) { s.state = 'stopped'; this.note(s, 'Kill switch is ON – not sent.'); return { result: { ok: false, code: 'killed', reason: 'Kill switch is ON.' } }; }
    // gap invalidation at the open: a primary whose opening gap breaks the plan is swapped for the next backup before anything is sent
    const g = this.gapOf(s, s.side === 'AUTO' ? null : s.side);
    if (!g.ok && !this.swapQueued(s, `gap invalidated ${s.tradingsymbol}: ${g.why}`)) return { result: { ok: false, code: 'scalp', reason: 'Gap invalidated the trade and no backup fits.' } };
    const q = this.d.quote(s.exchange, s.tradingsymbol) || {}; s.biasRef = n0(q.ltp) || null;
    const d = this.sideNow(s);
    if (!d.side) { this.waitBias(s); return { result: { ok: true, deferred: true, reason: 'waiting for a clear direction from the first ticks' } }; }
    // M8: a LIMIT entry at 09:15:00.000 would use the pre-open quote – wait for the first live tick (max 1.5 s), else market-protected
    if (s.entryHow === 'limit') { this.waitTick(s, d.side, d.why); return { result: { ok: true, deferred: true, reason: 'waiting for the first live tick after the open' } }; }
    const o = this.buildEntry(s, d.side, tag); if (!o) { s.state = 'failed'; this.note(s, 'No price at the open – not sent.'); return { result: { ok: false, reason: 'No price yet.' } }; }
    this.beginRound(s, d.side, tag, o, d.why); return { order: o, ltp: this.ltpOf(s), after: (r, x) => this.onEntryPlaced(s.id, r, tag, { queue: true, ...(x || {}) }) };
  }
  beginRound(s, side, tag, order, why) {
    s.round++; s.state = 'entering'; s.cur = { round: s.round, side, tag, entry: { price: order.price || null, type: order.order_type }, sentAt: this.d.now(), why };
    this.byTag.set(tag, s.id); this.note(s, `Round ${s.round}: ${side} ${s.qty} ${s.tradingsymbol} ${order.order_type}${order.price ? ' @ ' + rupee(order.price) : ''}${s.side === 'AUTO' ? ' (auto: ' + why.join(', ') + ')' : ''}`);
  }
  waitBias(s) {
    s.state = 'waitingBias'; s.biasUntil = this.d.now() + LIMITS.biasWaitMs; this.note(s, 'Auto: waiting for a clear direction from the first ticks (max 3 s)…');
    this.d.setTimer(() => { if (s.state === 'waitingBias') { s.state = 'stopped'; this.note(s, 'Auto: no clear direction in the first 3 s – not traded (safe).'); } }, LIMITS.biasWaitMs + 20);
  }
  waitTick(s, side, why) {
    s.state = 'waitingTick'; s.tickSince = this.d.now(); s.tickWait = { side, why: why || [] };
    this.note(s, 'Limit entry: waiting for the first live tick after the open (max 1.5 s)…');
    this.d.setTimer(() => {
      if (s.state !== 'waitingTick') return; s.state = 'idle';
      this.fire(s, side, [...(why || []), 'no live tick in 1.5 s – market-protected entry'], { how: 'market' }).catch((e) => { s.state = 'failed'; this.note(s, e.message); });
    }, LIMITS.firstTickWaitMs);
  }
  /** Start now (market open) – or the next round of a repeat. */
  async start(id) {
    const s = this.items.get(id); if (!s) throw new Error('No such scalp.');
    if (this.d.killed()) throw new Error('Kill switch is ON – resume first.');
    if (['entering', 'stopping', 'inTrade', 'waitingBias', 'waitingTick'].includes(s.state)) throw new Error('Already running.');
    const q = this.d.quote(s.exchange, s.tradingsymbol) || {}; s.biasRef = n0(q.ltp) || null;
    const d = this.sideNow(s); if (!d.side) { this.waitBias(s); return this.view(s); }
    return this.fire(s, d.side, d.why);
  }
  async fire(s, side, why, { t0, how } = {}) {
    const tag = this.newTag(s); const o = this.buildEntry(s, side, tag, how || s.entryHow);
    if (!o) { s.state = 'failed'; this.note(s, 'No live price yet – nothing sent.'); return this.view(s); }
    this.beginRound(s, side, tag, o, why || []);
    if (t0 != null) { const sw = s.switches[s.switches.length - 1]; if (sw && sw.switchMs == null) { sw.switchMs = r2(this.d.hr() - t0); this.swLat.push(sw.switchMs); if (this.swLat.length > 200) this.swLat.shift(); } }
    const r = await this.d.place(o, { exit: false, role: 'entry', scalpId: s.id, ltp: this.ltpOf(s) });
    this.onEntryPlaced(s.id, r, tag); return this.view(s);
  }
  /** Result of the entry's place() (REST reply / local guard). queue: fired by the 09:15 queue; willRetry: the queue will retry it. */
  onEntryPlaced(id, r, tag, { queue = false, willRetry = false } = {}) {
    const s = this.items.get(id); if (!s || !s.cur) return;
    // a synchronous reject may already have failed over to a backup round – never apply this (old) result to it
    if (tag && s.cur.tag !== tag) return;
    if (r && r.ok && r.deferred) return;
    if (!r || !r.ok) {
      if (!['entering', 'stopping'].includes(s.state) || s.cur.entryId) return; // already adopted (postback before the reply)
      if (r && r.ambiguous) { this.reconcileEntry(s, 0); return; } // H3: it may have reached Zerodha – find it by tag, never assume
      if (s.state === 'stopping') { s.state = 'stopped'; this.note(s, 'Stopped – the entry was not sent.'); return; }
      if (queue && willRetry) { s.round--; s.cur = null; s.state = 'queued'; this.note(s, `Open: ${(r && (r.plain || r.reason)) || 'not accepted'} – the queue retries in a moment.`); return; } // H5
      this.entryRejected(s, r); return;
    }
    this.entryAccepted(s, String(r.order_id));
  }
  /** H2: a REST-level (HTTP 4xx) or local-guard reject → classify → backup at once when a backup can pass. */
  entryRejected(s, r) {
    const reason = String((r && (r.reason || r.plain)) || 'unknown error'); const code = r && r.code;
    const cls = code && code !== 'broker' ? { kind: code, switchable: SWITCHABLE_GUARD.has(code), plain: (r && r.plain) || reason } : fo.classify(reason);
    if (s.fo.enabled && cls.switchable && this.canSwitch(s)) { this.failover(s, `rejected – ${cls.plain}`, { cls, kind: cls.kind }); return; }
    s.state = 'failed'; this.note(s, `Entry not sent: ${(r && r.plain) || reason}`);
  }
  entryAccepted(s, oid) {
    if (s.cur.accepted && s.cur.entryId === oid) return;
    s.cur.entryId = oid; s.cur.accepted = true; this.track(s, oid, 'entry');
    if (s.state === 'stopping' && !s.cur.partialEntry) this.cancelLeg(s, 'entryId'); // Stop pressed while the order was in flight
    // an unfilled LIMIT entry is cancelled after entryTimeoutMs (0 = keep it); a fill racing the cancel still gets its exits
    if (s.entryTimeoutMs > 0 && s.state === 'entering' && s.cur.entry.type === 'LIMIT') { const round = s.round; this.d.setTimer(() => { if (s.state === 'entering' && s.round === round && s.cur && !s.cur.fill && !s.cur.partialEntry) { s.cur.timedOut = true; this.note(s, `Entry not filled in ${s.entryTimeoutMs / 1000} s – cancelling it.`); this.cancelLeg(s, 'entryId'); } }, s.entryTimeoutMs); }
    // H1: a postback that came before this reply (no tag, unknown id) is replayed now
    const early = this.takeUnmatched(oid); if (early) s.cur.pendingEntryUpdate = early;
    if (s.cur.pendingEntryUpdate) { const u = s.cur.pendingEntryUpdate; s.cur.pendingEntryUpdate = null; this.onOrderUpdate(u); }
    // WebSocket first; if no postback for the entry within wsFallbackMs (LIVE), ask the REST order book once
    if (this.d.fallback && this.d.mode() === 'live' && s.state === 'entering') { const round = s.round; this.d.setTimer(() => { if (s.state === 'entering' && s.round === round && s.cur && !s.cur.seen) { s.cur.restFallback = true; Promise.resolve(this.d.fallback(s.cur.entryId)).catch(() => {}); } }, LIMITS.wsFallbackMs); }
    if (s.preTarget && this.d.mode() === 'paper' && !s.cur.partialEntry && !s.cur.targetId && s.state === 'entering' && s.cur.entry.price) this.placeTarget(s, s.cur.entry.price, { pre: true }).catch(() => {});
  }
  /** H3: the entry's REST call timed out after sending – look the order up by its tag (0.4 s, 1.5 s, 4 s) before deciding. */
  reconcileEntry(s, i) {
    const cur = s.cur; if (!cur) return;
    if (i === 0) { cur.ambiguous = true; this.note(s, 'Entry: no reply from Zerodha (timeout) – checking the order book by tag, nothing is re-sent…'); }
    this.d.setTimer(async () => {
      if (s.cur !== cur || cur.entryId) return; // adopted meanwhile (postback by tag)
      let o = null; try { o = this.d.reconcile ? await this.d.reconcile(cur.tag) : null; } catch { o = null; }
      if (s.cur !== cur || cur.entryId) return;
      if (o && o.order_id) {
        this.note(s, `Entry found at Zerodha by its tag (${o.order_id}).`); this.entryAccepted(s, String(o.order_id));
        this.onOrderUpdate({ order_id: String(o.order_id), status: o.status, filled_quantity: n0(o.filled_quantity), average_price: n0(o.average_price), status_message: o.status_message, tag: cur.tag }, cur.tag); return;
      }
      if (i + 1 < LIMITS.reconcileMs.length) { this.reconcileEntry(s, i + 1); return; }
      if (s.state === 'stopping') { s.state = 'stopped'; this.note(s, 'Stopped – the entry never reached Zerodha.'); return; }
      if (s.state === 'entering') this.entryRejected(s, { ok: false, code: 'broker', reason: 'Order not found at Zerodha after a timeout', plain: 'Entry not placed (timeout, not in the order book)' });
    }, LIMITS.reconcileMs[i]);
  }
  async placeTarget(s, fill, { pre = false } = {}) {
    const { target } = exitOrders({ exchange: s.exchange, tradingsymbol: s.tradingsymbol, side: s.cur.side, qty: s.qty, fill, profit: s.profit, sl: s.sl, tick: s.tick, marketProtection: this.d.marketProtection(), tag: s.cur.tag });
    s.cur.target = { price: target.price, pre }; const r = await this.d.place(target, { exit: true, role: 'target', scalpId: s.id });
    if (r && r.ok) { s.cur.targetId = String(r.order_id); this.track(s, s.cur.targetId, 'target'); const early = this.takeUnmatched(s.cur.targetId); if (early) s.cur.pendingTargetUpdate = early; if (s.cur.pendingTargetUpdate) { const u = s.cur.pendingTargetUpdate; s.cur.pendingTargetUpdate = null; this.onOrderUpdate(u); } }
    else this.note(s, `Target not placed: ${(r && (r.plain || r.reason)) || 'error'}`);
    return r;
  }
  _takeExitAck(s, role, r) {
    if (!s || !s.cur) return;
    if (r && r.ok) { const oid = String(r.order_id); s.cur[role === 'target' ? 'targetId' : 'slId'] = oid; this.track(s, oid, role); const pk = role === 'target' ? 'pendingTargetUpdate' : 'pendingStopUpdate'; const early = this.takeUnmatched(oid); if (early) s.cur[pk] = early; if (s.cur[pk]) { const pu = s.cur[pk]; s.cur[pk] = null; this.onOrderUpdate(pu); } }
    else if (role === 'stop' && !s.cur.done) {
      if (r?.ambiguous || r?.status >= 500) {
        this.note(s, 'Stop-loss placement could not be confirmed. Check the orders and position in Kite before placing another exit.', { critical: true });
        return;
      }
      // M1: no stop-loss at Zerodha → never leave the position naked: cancel the target and exit at market (protected)
      this.note(s, `STOP-LOSS NOT placed: ${(r && (r.plain || r.reason)) || 'error'} – checking the target before sending a protective exit.`, { critical: true });
      this.flatten(s, 'stop-loss rejected').catch((e) => this.note(s, `Protective exit FAILED: ${(e && e.message) || e} – check the orders and position in Kite now.`, { critical: true }));
    } else if (role === 'target') {
      s.cur.targetUnconfirmed = !!r?.ambiguous || r?.status >= 500;
      this.note(s, s.cur.targetUnconfirmed ? 'Target placement could not be confirmed. Check the order book.' : `Target NOT placed: ${(r && (r.plain || r.reason)) || 'error'}.`, { critical: s.cur.targetUnconfirmed });
    }
    if (role === 'stop' && r && r.ok && s.cur.done && s.cur.done.how === 'target') this.cancelLeg(s, 'slId');
    if (role === 'stop' && s.cur.done && s.cur.done.how !== 'target' && s.state === 'inTrade') this.finish(s);
  }
  /** Cancel a remaining leg and check the broker for its terminal status. A cancel response is only an acknowledgment. */
  async cancelAndCheck(s, key, stillPending, warning) {
    const cur = s.cur;
    const id = cur[key];
    const pending = () => s.cur === cur && stillPending(cur);
    const check = (index) => {
      this.d.setTimer(async () => {
        if (!pending()) return;
        try { if (this.d.fallback) await this.d.fallback(id); } catch { /* wait for the next check or postback */ }
        if (!pending()) return;
        if (index + 1 < LIMITS.reconcileMs.length) check(index + 1);
        else this.note(s, warning, { critical: true });
      }, LIMITS.reconcileMs[index]);
    };
    check(0);
    try {
      if (await this.d.cancel(id) !== false) return;
    } catch { /* the cancellation may still have reached the broker */ }
    if (pending()) this.note(s, warning, { critical: true });
  }

  async flatten(s, why) {
    const cur = s.cur;
    if (!cur || cur.flattenId || cur.flattening || cur.done) return;
    s.repeat = 0;
    if (cur.targetUnconfirmed) {
      this.note(s, 'Protective exit paused because target placement is unconfirmed. Check the orders and position in Kite.', { critical: true });
      return;
    }
    if (cur.targetId && !cur.targetTerminal) {
      if (cur.flattenWait) return;
      cur.flattenWait = why;
      await this.cancelAndCheck(s, 'targetId', (c) => !!c.flattenWait && !c.done,
        'Target cancellation is unconfirmed. No market exit was sent. Check the orders and position in Kite now.');
      return;
    }
    cur.flattening = true;
    const quantity = (cur.qty || s.qty) - (cur.targetFilled || 0);
    if (quantity <= 0) {
      this.note(s, 'Target already filled the position quantity. Check the position in Kite.', { critical: true });
      return;
    }
    const o = { exchange: s.exchange, tradingsymbol: s.tradingsymbol, transaction_type: cur.side === 'BUY' ? 'SELL' : 'BUY', quantity, product: 'MIS', validity: 'DAY', order_type: 'MARKET', market_protection: this.d.marketProtection(), tag: (String(cur.tag).slice(0, 19) + 'x') };
    const r = await this.d.place(o, { exit: true, role: 'flatten', scalpId: s.id, ltp: this.ltpOf(s) });
    if (!(r && r.ok)) { this.note(s, `Protective exit FAILED: ${(r && (r.plain || r.reason)) || 'error'} – check the orders and position in Kite now.`, { critical: true }); return; }
    cur.flattenId = String(r.order_id); this.track(s, cur.flattenId, 'flatten'); this.note(s, `Protective market exit sent (${why}).`);
    const early = this.takeUnmatched(cur.flattenId); if (early) this.onOrderUpdate(early);
  }
  /** Fill → target + SL-M in parallel (or the SL after slGraceMs). Latency is fill → legs sent (the delayed SL is excluded from fillToSentMs). */
  async onEntryFill(s, u, tHr) {
    const fill = n0(u.average_price) || n0(s.cur.entry.price);
    const qty = Math.min(s.qty, Math.max(n0(u.filled_quantity), s.cur.partialQty || 0) || s.qty);
    if (qty < s.qty) { s.cur.partialEntry = true; s.repeat = 0; }
    if (fill <= 0) {
      s.state = 'stopping';
      this.note(s, 'Entry filled but its average price is unavailable. Check Kite and protect the position now.', { critical: true });
      return;
    }
    s.cur.fill = fill; s.cur.fillAt = this.d.now(); s.cur.qty = qty; s.state = 'inTrade';
    const cushion = (s.fo && s.fo.slCushionTicks) || 0; const grace = s.cur.partialEntry ? 0 : (s.fo && s.fo.slGraceMs) || 0;
    const ex = exitOrders({ exchange: s.exchange, tradingsymbol: s.tradingsymbol, side: s.cur.side, qty, fill, profit: s.profit, sl: s.sl, tick: s.tick, marketProtection: this.d.marketProtection(), tag: s.cur.tag, cushionTicks: cushion });
    const jobs = [];
    const needTarget = !s.cur.targetId;
    if (needTarget) { s.cur.target = { price: ex.target.price, pre: false }; jobs.push(this.d.place(ex.target, { exit: true, role: 'target', scalpId: s.id }).then((r) => ({ role: 'target', r }))); }
    s.cur.stop = { trigger: ex.stop.trigger_price, cushionTicks: cushion, graceMs: grace };
    const placeStop = () => this.d.place(ex.stop, { exit: true, role: 'stop', scalpId: s.id }).then((r) => ({ role: 'stop', r }));
    if (grace > 0) {
      const round = s.round;
      this.d.setTimer(() => {
        if (s.state !== 'inTrade' || !s.cur || s.round !== round || s.cur.slId || (s.cur.done && s.cur.done.how === 'target')) return;
        placeStop().then(({ r }) => this._takeExitAck(s, 'stop', r)).catch((e) => this._takeExitAck(s, 'stop', { ok: false, reason: (e && e.message) || String(e) }));
      }, grace);
    } else jobs.push(placeStop());
    const sentMs = r2(this.d.hr() - tHr);
    const res = await Promise.all(jobs); const ackMs = r2(this.d.hr() - tHr);
    for (const { role, r } of res) this._takeExitAck(s, role, r);
    s.cur.latency = { fillToSentMs: sentMs, fillToAckMs: ackMs, targetPre: !needTarget };
    this.lat.push(s.cur.latency); if (this.lat.length > 200) this.lat.shift();
    if (s.state === 'inTrade') this.note(s, `Entered @ ${rupee(fill)} → target ${rupee(s.cur.target.price)}${needTarget ? '' : ' (pre-placed)'} · SL-M ${rupee(s.cur.stop.trigger)}${cushion ? ` (${cushion} ticks wider)` : ''}${grace > 0 ? ` in ${grace} ms` : ` placed ${sentMs} ms after the fill (acked ${ackMs} ms)`}`, { latency: s.cur.latency });
    if (s.cur.pendingTargetUpdate) { const pu = s.cur.pendingTargetUpdate; s.cur.pendingTargetUpdate = null; this.onOrderUpdate(pu); }
    // a leg may have filled while we were waiting for the acks: cancel the other one now that its id is known, then book
    if (s.cur.done) { const other = s.cur.done.how === 'target' ? 'slId' : 'targetId'; if (s.cur[other] && !(s.cur.expect && s.cur.expect.has(s.cur[other]))) this.cancelLeg(s, other); this.finish(s); }
    return s.cur.latency;
  }
  latencyStats() { const xs = this.lat.map((l) => l.fillToSentMs).sort((a, b) => a - b); const ys = this.lat.map((l) => l.fillToAckMs).sort((a, b) => a - b); const q = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null); return { count: xs.length, sentP50: q(xs, 0.5), sentMax: xs.length ? xs[xs.length - 1] : null, ackP50: q(ys, 0.5), ackP95: q(ys, 0.95), last: this.lat[this.lat.length - 1] || null }; }
  /** Order update fan-in (paper: synchronous inside place(); live: Kite WebSocket postback). tag = the order's tag if known. */
  onOrderUpdate(u, tag) {
    const tHr = this.d.hr(); if (!u || !u.order_id) return null;
    let ref = this.byOrder.get(String(u.order_id)); let s = ref ? this.items.get(ref.id) : null;
    if (!s && tag && this.byTag.has(tag)) {
      // our own order whose id we do not know yet (paper fills inside place(); WS postback before the REST reply)
      s = this.items.get(this.byTag.get(tag)); if (!s || !s.cur) return null;
      if (tag !== s.cur.tag) return null; // a tag of an earlier round (M2)
      const role = !s.cur.entryId ? 'entry' : null;
      if (role === 'entry') { s.cur.entryId = String(u.order_id); this.track(s, s.cur.entryId, 'entry'); ref = this.byOrder.get(s.cur.entryId); }
      else if (s.state === 'inTrade' || s.state === 'entering' || s.state === 'stopping') {
        // Exit legs share the entry tag. Match early updates by order ID once the REST reply arrives.
        this.park(u);
        return null;
      } else return null;
    }
    if (!s) { this.park(u); return null; } // H1: maybe ours, id not known yet → replayed once place() returns
    // M2: an update for an order of an earlier round (late / out of order) must never be applied to the current round
    if (ref.round != null && (!s.cur || ref.round !== s.cur.round)) {
      if (String(u.status) === 'COMPLETE' && !(s.staleSeen || (s.staleSeen = new Set())).has(String(u.order_id))) { s.staleSeen.add(String(u.order_id)); this.note(s, `Order ${u.order_id} (${ref.role}, round ${ref.round}) filled after its round ended – check the ${s.tradingsymbol} position.`, { critical: true }); }
      return null;
    }
    if (!s.cur) return null;
    if (ref.role === 'entry') s.cur.seen = true;
    const st = String(u.status || '').toUpperCase();
    if (ref.role === 'target') {
      s.cur.targetFilled = Math.max(s.cur.targetFilled || 0, n0(u.filled_quantity));
      s.cur.targetAverage = n0(u.average_price) || s.cur.targetAverage || s.cur.target?.price;
      if (['COMPLETE', 'CANCELLED', 'REJECTED'].includes(st)) {
        s.cur.targetTerminal = true;
        const why = s.cur.flattenWait;
        s.cur.flattenWait = null;
        if (why && st !== 'COMPLETE') return this.flatten(s, why);
      }
    }
    if (ref.role === 'entry') {
      s.cur.partialQty = Math.max(s.cur.partialQty || 0, n0(u.filled_quantity));
      if (st === 'COMPLETE' && (s.state === 'entering' || s.state === 'stopping')) return this.onEntryFill(s, u, tHr);
      if (['REJECTED', 'CANCELLED'].includes(st) && s.state === 'stopping') {
        if (s.cur.partialQty > 0) return this.onEntryFill(s, u, tHr); // part-filled before the cancel: protect that part
        s.state = 'stopped'; this.note(s, 'Stopped – the entry was cancelled, nothing bought.'); return null;
      }
      if (['REJECTED', 'CANCELLED'].includes(st) && s.state === 'entering') {
        if (s.cur.partialQty > 0) return this.onEntryFill(s, u, tHr);
        if (s.cur.targetId) this.cancelLeg(s, 'targetId');
        // v0.13 failover: a reject, an unfilled entry or a run-away price moves straight to the next backup
        const cls = st === 'REJECTED' ? fo.classify(u.status_message) : null;
        const why = s.cur.ranAway ? `price ran ${s.fo.runTicks} ticks past the entry` : s.cur.timedOut ? `no fill in ${s.entryTimeoutMs / 1000} s` : cls ? `rejected – ${cls.plain}` : null;
        if (why && s.fo.enabled && (!cls || cls.switchable) && this.canSwitch(s)) { this.failover(s, why, { cls, t0: tHr, kind: s.cur.ranAway ? 'ran' : s.cur.timedOut ? 'nofill' : cls.kind }); return null; }
        s.state = s.cur.timedOut || s.cur.ranAway ? 'stopped' : 'failed';
        this.note(s, s.cur.timedOut ? `Missed: the price moved away and the entry was not filled in ${s.entryTimeoutMs / 1000} s – nothing bought.${s.rounds.length ? ` Total ${s.net >= 0 ? '+' : ''}${rupee(s.net)} net.` : ''}` : `Entry ${st.toLowerCase()}${u.status_message ? ': ' + u.status_message : ''}`); return null;
      }
      if ((s.state === 'entering' || s.state === 'stopping') && n0(u.filled_quantity) > 0 && !s.cur.partialEntry) {
        s.cur.partialEntry = true;
        const wasStopping = s.state === 'stopping';
        s.repeat = 0;
        s.state = 'stopping';
        this.note(s, `Entry partially filled (${u.filled_quantity}/${s.qty}). Cancelling the remainder before placing exits. Check Kite if confirmation is delayed.`, { critical: true });
        if (!wasStopping) return this.cancelAndCheck(s, 'entryId', () => s.state === 'stopping',
          'Partial entry cancellation is unconfirmed. Check the filled quantity and protect the position in Kite now.');
      }
      return null;
    }
    if (st === 'COMPLETE' && s.state === 'inTrade' && !s.cur.done) {
      const how = ref.role === 'target' ? 'target' : ref.role === 'flatten' ? 'flatten' : 'stop'; s.cur.done = { how, px: n0(u.average_price) || (how === 'target' ? s.cur.target.price : s.cur.stop.trigger), at: this.d.now() };
      if (how === 'flatten' && s.cur.targetFilled > 0) {
        const qty = s.cur.qty || s.qty;
        if (s.cur.targetAverage && s.cur.done.px) s.cur.done.px = (s.cur.targetAverage * s.cur.targetFilled + s.cur.done.px * (qty - s.cur.targetFilled)) / qty;
      }
      if (how !== 'flatten') this.cancelLeg(s, how === 'target' ? 'slId' : 'targetId'); // OCO (if the other id is not known yet, onEntryFill cancels it after the ack)
      if (s.cur.latency) this.finish(s);
      return null;
    }
    if (st === 'COMPLETE' && s.state === 'entering' && ref.role === 'target') { s.cur.pendingTargetUpdate = u; return null; }
    if (['CANCELLED', 'REJECTED'].includes(st) && s.state === 'inTrade' && !s.cur.done && !(s.cur.expect && s.cur.expect.has(String(u.order_id)))) {
      // M1: Zerodha accepted the SL-M over REST and then RMS rejected it → the position is naked: exit at market (protected)
      if (ref.role === 'stop' && st === 'REJECTED') { this._takeExitAck(s, 'stop', { ok: false, reason: u.status_message || 'stop-loss rejected', plain: `stop-loss rejected${u.status_message ? ': ' + u.status_message : ''}` }); return null; }
      this.note(s, `${ref.role === 'target' ? 'Target' : 'Stop-loss'} ${st.toLowerCase()} outside the scalp (manual cancel / Exit?) – check the position.`, { critical: ref.role === 'stop' });
    }
    return null;
  }
  cancelLeg(s, key) { const oid = s.cur[key]; if (!oid) return; (s.cur.expect || (s.cur.expect = new Set())).add(oid); Promise.resolve(this.d.cancel(oid)).catch(() => {}); }
  finish(s) {
    if (!s.cur || !s.cur.done || s.cur.booked) return; s.cur.booked = true;
    const { how, px } = s.cur.done; const qty = s.cur.qty || s.qty;
    const c = roundTrip({ side: s.cur.side, entry: s.cur.fill, exit: px, qty, exchange: s.exchange });
    const gross = r2((s.cur.side === 'BUY' ? px - s.cur.fill : s.cur.fill - px) * qty); const net = r2(gross - c.total);
    s.rounds.push({ round: s.round, side: s.cur.side, qty, fill: s.cur.fill, exit: px, how, gross, charges: c.total, net, latency: s.cur.latency || null, at: this.d.now() });
    s.net = r2(s.net + net);
    this.note(s, how === 'target' ? `Booked +${rupee(gross)} gross, ${net >= 0 ? '+' : ''}${rupee(net)} net (charges ${rupee(c.total)})` : how === 'flatten' ? `Protective exit filled @ ${rupee(px)}: ${rupee(net)} net (charges ${rupee(c.total)})` : `Stop-loss hit @ ${rupee(px)}: ${rupee(net)} net (charges ${rupee(c.total)})`, { net, how });
    if (net < 0) s.lossBooked = r2(s.lossBooked + -net);
    const heldMs = s.cur.fillAt ? s.cur.done.at - s.cur.fillAt : Infinity;
    if (how === 'stop' && !s.cur.partialEntry && s.fo.enabled && s.fo.earlySlS > 0 && heldMs <= s.fo.earlySlS * 1000 && !this.d.killed() && !(s.maxLoss > 0 && s.net <= -s.maxLoss) && this.canSwitch(s)) {
      s.state = 'between'; this.failover(s, `early stop-loss (${Math.round(heldMs / 1000)} s after the fill)`, { kind: 'earlySl' }); return;
    }
    s.state = 'between'; const why = this.repeatBlock(s);
    if (why === 'Done') { s.state = 'done'; this.changed(); return; } // single round: the "Booked …" line stays
    if (why) { s.state = 'done'; this.note(s, `${why} – total ${s.net >= 0 ? '+' : ''}${rupee(s.net)} net over ${s.rounds.length} round${s.rounds.length > 1 ? 's' : ''}.`); return; }
    this.note(s, `Repeat ${s.rounds.length}/${s.repeat}: next entry in ${LIMITS.repeatGapMs / 1000} s…`);
    this.d.setTimer(() => { if (s.state !== 'between') return; const d = this.sideNow(s); if (!d.side) { s.state = 'done'; this.note(s, 'Auto: no clear direction for the next round – stopped.'); return; } this.fire(s, d.side, d.why).catch((e) => { s.state = 'failed'; this.note(s, e.message); }); }, LIMITS.repeatGapMs);
  }
  /** Why the next repeat round must NOT start (null = go). Repeats are capped at LIMITS.maxRepeat. */
  repeatBlock(s) {
    if (!(s.repeat > 0)) return 'Done';
    if (s.rounds.length >= Math.min(s.repeat, LIMITS.maxRepeat) + 1) return `Repeated ${Math.min(s.repeat, LIMITS.maxRepeat)} time${s.repeat > 1 ? 's' : ''}`;
    if (s.dailyTarget > 0 && s.net >= s.dailyTarget) return `Daily profit target ${rupee(s.dailyTarget)} reached`;
    if (s.maxLoss > 0 && s.net <= -s.maxLoss) return `Max loss ${rupee(s.maxLoss)} reached`;
    if (this.d.killed()) return 'Kill switch / trading halt';
    return null;
  }
  // ---------- v0.13 backup trades (failover) ----------
  inUse(except) { const u = new Set(); for (const x of this.items.values()) if (x !== except && OPEN_STATES.has(x.state)) u.add(x.tradingsymbol); return u; }
  canSwitch(s) { return s.fo.enabled && s.backups.length > 0 && s.attempts < s.fo.maxAttempts && !this.d.killed(); }
  /** Gap of the open (pre-open IEP in ohlc.open, or the first print) vs yesterday's close for this slot's symbol. */
  gapOf(s, side, sym = s.tradingsymbol, sl = s.sl) {
    const q = this.d.quote(s.exchange, sym) || {}; const t = q.tick || {}; const o = t.ohlc || {};
    // M11: the IEP is not final during 09:00–09:08 order entry, and an old / zero quote says nothing about today's gap
    if (this.d.clock() === 'order-entry') return { ok: true, gapPct: null, why: 'pre-open price not final before 09:08' };
    const at = n0(t.recv_ts || q.at); if (at > 0 && this.d.now() - at > LIMITS.staleTickMs) return { ok: true, gapPct: null, why: 'stale quote – gap not checked' };
    const open = n0(o.open) > 0 ? n0(o.open) : n0(t.last_price) > 0 ? n0(t.last_price) : 0;
    return fo.gapCheck({ side, prevClose: n0(o.close) > 0 ? n0(o.close) : 0, open, sl, gapMaxPct: s.fo.gapMaxPct });
  }
  /** Backup that fits: not tried, not used by another slot, passes the gap check, ≥ 1 lot inside the budget. */
  nextBackup(s) {
    const budgetLeft = r2(s.riskBudget - s.lossBooked); const perTrade = s.riskPerTrade > 0 ? s.riskPerTrade : budgetLeft; const skipped = []; const tried = new Set(s.tried);
    for (;;) {
      const p = fo.pickNext(s.backups, { tried, inUse: this.inUse(s), check: (b) => this.gapOf(s, s.side === 'AUTO' ? null : s.side, b.tradingsymbol, s.slAsked) }); skipped.push(...p.skipped);
      if (!p.backup) return { backup: null, skipped, budgetLeft };
      const b = p.backup; tried.add(b.tradingsymbol); const q = this.d.quote(b.exchange, b.tradingsymbol) || {};
      const tick = b.tick || n0(q.tickSize) || 0.05; const lot = b.lot > 1 ? b.lot : (n0(q.lot) || 1); const price = n0(q.ltp);
      const sl = snapSl(s.slAsked, tick); const riskPerShare = r2(sl + this.padOf(s, tick));
      // M3: never more ₹ at risk than the primary per trade, nor than the slot has left; M4: no live price at arm time → never more shares than the primary
      const qty = fo.budgetQty({ budgetLeft: Math.min(budgetLeft, perTrade), sl: riskPerShare, price, notional: s.notional, lot, capQty: s.notional > 0 ? Infinity : (s.primaryQty || s.qty) });
      if (!(qty > 0)) { skipped.push({ symbol: b.tradingsymbol, why: price > 0 ? `not even 1 share fits the ₹${budgetLeft.toFixed(2)} risk budget left` : 'no live price' }); continue; }
      const profit = snapProfit(s.profitAsked, tick); const be = breakEvenQty({ price, profit, exchange: b.exchange || s.exchange, side: s.side === 'SELL' ? 'SELL' : 'BUY' });
      const minQ = Math.max(0, s.fo.minQty || 0);
      if (be == null) { skipped.push({ symbol: b.tradingsymbol, why: `₹${profit.toFixed(2)}/share can never beat the charges at ${rupee(price)} – not fired` }); continue; }
      if (minQ > 0 && qty < minQ) { skipped.push({ symbol: b.tradingsymbol, why: `qty ${qty} is below your minimum ${minQ} shares – not fired` }); continue; }
      if (qty < be) { skipped.push({ symbol: b.tradingsymbol, why: `qty ${qty} is below the break-even ${be} shares for a ₹${profit.toFixed(2)} target after charges – not fired` }); continue; }
      return { backup: { ...b, tick, lot, price, sl, qty, token: b.instrument_token || q.token || null }, skipped, budgetLeft };
    }
  }
  applyBackup(s, b, reason, kind) {
    const from = s.tradingsymbol; s.switches.push({ at: this.d.now(), from, to: b.tradingsymbol, reason, kind, attempt: s.attempts + 1, qty: b.qty, why: b.why || null, switchMs: null });
    Object.assign(s, { tradingsymbol: b.tradingsymbol, exchange: b.exchange || s.exchange, instrument_token: b.token, tick: b.tick, lot: b.lot, qty: b.qty, profit: snapProfit(s.profitAsked, b.tick), sl: b.sl, cur: null });
    s.tried.add(b.tradingsymbol); try { this.d.onSwitch(s, { from, to: b.tradingsymbol, token: b.token }); } catch { /* ignore */ }
    return from;
  }
  /** Primary failed after the open: cancel leftovers (done by the caller), switch to the next backup and fire it at once. */
  failover(s, reason, { cls = null, t0 = null, kind = 'other' } = {}) {
    const start = t0 != null ? t0 : this.d.hr();
    const nb = this.nextBackup(s);
    for (const k of nb.skipped) this.note(s, `Backup ${k.symbol} skipped: ${k.why}`);
    if (!nb.backup) { s.state = 'failed'; this.note(s, `${s.tradingsymbol}: ${reason} – no backup left inside the risk budget (₹${nb.budgetLeft.toFixed(2)} left). Nothing more sent.`, { failover: 'exhausted', reason }); return null; }
    const from = this.applyBackup(s, nb.backup, reason, kind); s.attempts++; s.state = 'idle';
    this.note(s, `⤳ Backup ${s.attempts - 1}/${s.fo.maxAttempts - 1}: ${from} → ${s.tradingsymbol} (${reason}) · ${s.qty} shares, risk ₹${r2(s.qty * (s.sl + this.padOf(s, s.tick))).toFixed(2)} (≤ ₹${s.riskPerTrade.toFixed(2)} per trade) of ₹${nb.budgetLeft.toFixed(2)} left`, { failover: 'switch', from, to: s.tradingsymbol, reason, kind });
    if (!this.d.canTrade()) { this.note(s, 'Market not open – the backup waits for Start now.'); return s; }
    const d = this.sideNow(s);
    if (!d.side) { s.biasRef = n0((this.d.quote(s.exchange, s.tradingsymbol) || {}).ltp) || null; this.waitBias(s); return s; }
    this.fire(s, d.side, [...(d.why || []), `backup after ${from}`], { t0: start }).catch((e) => { s.state = 'failed'; this.note(s, e.message); });
    return s;
  }
  /** Before the open (queued): swap an invalidated primary for the next backup – no order has been sent, no attempt used. */
  swapQueued(s, reason) {
    const nb = this.nextBackup(s); for (const k of nb.skipped) this.note(s, `Backup ${k.symbol} skipped: ${k.why}`);
    if (!nb.backup) { s.state = 'stopped'; this.note(s, `${reason} – no backup fits. Not traded (safe).`, { failover: 'exhausted', reason }); return false; }
    const from = this.applyBackup(s, nb.backup, reason, 'gap');
    this.note(s, `⤳ Pre-open swap: ${from} → ${s.tradingsymbol} (${reason}) · ${s.qty} shares`, { failover: 'swap', from, to: s.tradingsymbol, reason });
    return true;
  }
  /**
   * Pre-open decision for a queued slot (rules or validated AI Assist): action 'keep' | 'side' (Auto direction) | 'swap' |
   * 'skip'; backups = new ranked order (only symbols already in the list). Applied once per pre-open phase.
   */
  preopenApply(id, { action = 'keep', side = null, why = [], backups = null, by = 'rules', phase = 'pre', reason = null } = {}) {
    const s = this.items.get(id); if (!s || s.state !== 'queued') return null; s.preApplied = s.preApplied || {}; if (s.preApplied[phase]) return this.view(s); s.preApplied[phase] = by;
    const w = [].concat(why || []).filter(Boolean); const tag = by === 'ai' ? 'AI Assist' : 'Pre-open';
    if (Array.isArray(backups) && backups.length && s.bkSource === 'yours') { /* v0.13.0 QA round 2: a list you typed keeps your order – the pre-open / AI only filter it (gap check at switch time) */ }
    else if (Array.isArray(backups) && backups.length) { const order = backups.map((x) => String(x).toUpperCase()); const rank = (b) => { const i = order.indexOf(b.tradingsymbol); return i < 0 ? 999 : i; }; const before = s.backups.map((b) => b.tradingsymbol).join(','); s.backups.sort((a, b) => rank(a) - rank(b)); const after = s.backups.map((b) => b.tradingsymbol).join(','); if (before !== after) this.note(s, `${tag}: backups re-ranked → ${after.replace(/,/g, ', ')}`, { preopen: 'rerank', by }); }
    if (reason) s.aiReason = reason;
    if (action === 'side' && s.side === 'AUTO' && (side === 'BUY' || side === 'SELL')) { s.preSide = side; s.preWhy = w; s.preBy = by; s.preUsed = false; this.note(s, `${tag}: Auto direction → ${side} (${w.join(', ') || 'pre-open'})${reason ? ' · AI: ' + reason : ''}`, { preopen: 'side', side, by }); }
    else if (action === 'swap') this.swapQueued(s, `${tag}: ${w.join(', ') || 'invalidated'}`);
    else if (action === 'skip') { s.state = 'stopped'; this.note(s, `${tag}: skipped – ${w.join(', ') || reason || 'pre-open'} (nothing sent)`, { preopen: 'skip', by }); }
    else if (w.length) this.note(s, `${tag}: keep – ${w.join(', ')}${reason ? ' · AI: ' + reason : ''}`, { preopen: 'keep', by });
    return this.view(s);
  }
  switchStats() { const xs = this.swLat.slice().sort((a, b) => a - b); return { count: xs.length, p50: xs.length ? xs[Math.floor(xs.length / 2)] : null, max: xs.length ? xs[xs.length - 1] : null }; }
  /** Stop: no new entries; cancels a not-yet-filled entry (and a pre-placed target). Exits of a live trade stay (OCO). */
  stop(id, why = 'Stopped') {
    const s = this.items.get(id); if (!s) return null;
    if (s.state === 'stopping') return this.view(s);
    // H4: an entry in flight may already be filled – keep listening ('stopping') until it is CANCELLED or COMPLETE; a fill still gets its exits
    if (s.state === 'entering' && s.cur) {
      s.repeat = 0; s.state = 'stopping'; if (s.cur.entryId) this.cancelLeg(s, 'entryId'); if (s.cur.targetId && !s.cur.fill) this.cancelLeg(s, 'targetId');
      this.note(s, `${why}: cancelling the entry – if it already filled, its target and stop-loss still go out.`); return this.view(s);
    }
    const wasTrade = s.state === 'inTrade'; s.repeat = 0;
    if (!wasTrade) s.state = 'stopped';
    this.note(s, wasTrade ? `${why}: no more rounds; the open trade keeps its target and stop-loss (press X to exit now).` : `${why}.`);
    return this.view(s);
  }
  stopAll(why) { for (const s of this.items.values()) if (OPEN_STATES.has(s.state)) this.stop(s.id, why); }
  onTick(t) {
    for (const s of this.items.values()) {
      if (s.instrument_token && Number(s.instrument_token) !== Number(t.instrument_token)) continue;
      if (s.state === 'entering' && s.fo.enabled && s.cur && s.cur.entryId && !s.cur.fill && !s.cur.ranAway && !s.cur.timedOut && s.cur.entry.price && this.canSwitch(s)) {
        const px = n0(t.last_price); const lim = s.fo.runTicks * s.tick; const e = s.cur.entry.price;
        if (px > 0 && (s.cur.side === 'BUY' ? px >= e + lim - EPS : px <= e - lim + EPS)) { s.cur.ranAway = true; this.note(s, `Price ran to ${rupee(px)} – ${s.fo.runTicks} ticks past the ${rupee(e)} entry without a fill: cancelling, switching to the backup.`); this.cancelLeg(s, 'entryId'); }
        continue;
      }
      if (s.state === 'waitingTick') {
        if (n0(t.last_price) > 0 && n0(t.recv_ts || this.d.now()) >= s.tickSince) { const w = s.tickWait || { side: 'BUY', why: [] }; s.state = 'idle'; this.fire(s, w.side, [...w.why, 'first live tick']).catch((e) => { s.state = 'failed'; this.note(s, e.message); }); }
        continue;
      }
      if (s.state !== 'waitingBias') continue;
      if (this.d.now() > s.biasUntil) continue;
      const b = bias(t, { ref: s.biasRef, tick: s.tick }); if (!b.side) continue;
      s.state = 'idle'; this.fire(s, b.side, b.why).catch((e) => { s.state = 'failed'; this.note(s, e.message); });
    }
  }
}

module.exports = { failover: fo, OPEN_STATES, LIMITS, DEFAULTS, roundTick, snapProfit, snapSl, roundTrip, netAt, breakEvenQty, minProfitFor, qtyFor, qtyForNet, math, bias, entryOrder, exitOrders, Scalper };
