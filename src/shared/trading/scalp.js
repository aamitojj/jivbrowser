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

const LIMITS = Object.freeze({ wsFallbackMs: 600, profitMin: 0.05, profitMax: 5, slMin: 0.05, slMax: 50, maxRepeat: 10, maxList: 5, repeatGapMs: 1000, biasWaitMs: 3000, entryTimeoutMs: 5000, entryTimeoutMaxMs: 60000 });
const DEFAULTS = Object.freeze({ profit: 0.5, sl: 0.5, side: 'BUY', entryHow: 'limit', preTarget: false, repeat: 0, dailyTarget: 0, maxLoss: 0 });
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
  const qty = qtyFor({ qty: inp.qty, capital: inp.capital, price, lot });
  const out = { ok: price > 0 && qty > 0, side, price, qty, profit, sl, tick, warns: [] };
  if (!(price > 0)) { out.warns.push('No price yet for this symbol.'); return out; }
  const be = breakEvenQty({ price, profit, exchange: ex, side }); out.breakEvenQty = be;
  out.chargesPerShareBig = r2(roundTrip({ side, entry: price, exit: side === 'BUY' ? price + profit : price - profit, qty: 1e6, exchange: ex }).total / 1e6);
  if (be == null) out.warns.push(`₹${profit.toFixed(2)} per share can never beat the charges at ${rupee(price)} (they are about ${rupee(out.chargesPerShareBig)} per share even on a big order). Pick a cheaper stock or a bigger move.`);
  if (profit < tick * 2 - EPS) out.warns.push(`₹${profit.toFixed(2)} is just ${Math.round(profit / tick)} tick (tick ₹${tick}) – one tick of slippage wipes it out.`);
  const spread = n0(inp.ask) > 0 && n0(inp.bid) > 0 ? r2(n0(inp.ask) - n0(inp.bid)) : null; out.spread = spread;
  if (spread != null && spread >= profit - EPS) out.warns.push(`The spread is ${rupee(spread)} – as big as your ₹${profit.toFixed(2)} target, so buying at the offer and selling ₹${profit.toFixed(2)} higher needs a move of more than the whole spread. Unrealistic right now.`);
  else if (spread != null && spread >= profit / 2 - EPS) out.warns.push(`The spread (${rupee(spread)}) is half or more of your ₹${profit.toFixed(2)} target – fills may be slow.`);
  if (qty > 0) {
    const t = netAt(price, qty, profit, ex, side); const s = netAt(price, qty, -sl, ex, side);
    Object.assign(out, { gross: t.gross, charges: t.charges, net: t.net, breakdown: t.c, lossAtSl: r2(-s.net), grossLoss: r2(sl * qty), value: r2(price * qty), rrNet: t.net > 0 && s.net < 0 ? Math.floor((t.net / -s.net) * 100) / 100 : 0 });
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

const OPEN_STATES = new Set(['queued', 'waitingBias', 'entering', 'inTrade', 'between']);
/**
 * Engine. deps: { now, hr (ms, high-res), place(order, { exit, role, scalpId }) → {ok, order_id, reason, code},
 * cancel(orderId) → any, quote(exchange, symbol) → { ltp, bid, ask, tick }, onChange(list), log(entry), setTimer, killed() }
 */
class Scalper {
  constructor(deps = {}) {
    this.d = { canTrade: () => true, onSwitch: () => {}, fallback: null, now: () => Date.now(), hr: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()), place: async () => ({ ok: false, reason: 'no broker' }), cancel: async () => true, quote: () => null, onChange: () => {}, log: () => {}, setTimer: (f, ms) => setTimeout(f, ms), killed: () => false, mode: () => 'paper', marketProtection: () => -1, ...deps };
    this.items = new Map(); this.byTag = new Map(); this.byOrder = new Map(); this.seq = 0; this.lat = []; this.swLat = [];
  }
  /** cfg: { exchange, tradingsymbol, instrument_token, tick, lot, side BUY|SELL|AUTO, qty, capital, profit, sl, entryHow, preTarget, repeat, dailyTarget, maxLoss } */
  add(cfg = {}) {
    const sym = String(cfg.tradingsymbol || '').toUpperCase(); if (!sym) throw new Error('Pick a symbol.');
    if ([...this.items.values()].filter((x) => OPEN_STATES.has(x.state)).length >= LIMITS.maxList) throw new Error(`At most ${LIMITS.maxList} quick scalps at a time.`);
    const tick = n0(cfg.tick) > 0 ? n0(cfg.tick) : 0.05; const lot = n0(cfg.lot) > 1 ? Math.floor(n0(cfg.lot)) : 1;
    const q = this.d.quote(cfg.exchange || 'NSE', sym) || {}; const qty = qtyFor({ qty: cfg.qty, capital: cfg.capital, price: n0(q.ltp) || n0(cfg.price), lot });
    if (!(qty > 0)) throw new Error('Enter a quantity (or capital, with a live price).');
    const side = ['BUY', 'SELL', 'AUTO'].includes(cfg.side) ? cfg.side : 'BUY';
    const repeat = Math.max(0, Math.min(LIMITS.maxRepeat, Math.floor(n0(cfg.repeat))));
    const id = 'sc' + (++this.seq).toString(36) + (this.d.now() % 1e6).toString(36);
    const backups = (Array.isArray(cfg.backups) ? cfg.backups : []).map((b) => (typeof b === 'string' ? { tradingsymbol: b } : b)).filter((b) => b && b.tradingsymbol && String(b.tradingsymbol).toUpperCase() !== sym)
      .slice(0, fo.LIMITS.maxBackups).map((b) => ({ exchange: b.exchange || cfg.exchange || 'NSE', tradingsymbol: String(b.tradingsymbol).toUpperCase(), instrument_token: b.instrument_token || null, tick: n0(b.tick) > 0 ? n0(b.tick) : null, lot: n0(b.lot) > 1 ? Math.floor(n0(b.lot)) : 1, why: b.why || null }));
    const price0 = n0(q.ltp) || n0(cfg.price);
    const s = { id, exchange: cfg.exchange || 'NSE', tradingsymbol: sym, primary: sym, backups, fo: fo.normCfg(cfg.failover), attempts: 1, tried: new Set([sym]), switches: [], profitAsked: n0(cfg.profit) || DEFAULTS.profit, slAsked: n0(cfg.sl) || DEFAULTS.sl, riskBudget: 0, lossBooked: 0, notional: r2(qty * price0), aiReason: cfg.aiReason || null, instrument_token: cfg.instrument_token || null, tick, lot, side, qty, profit: snapProfit(cfg.profit, tick), sl: snapSl(cfg.sl, tick), entryHow: cfg.entryHow === 'market' ? 'market' : 'limit', preTarget: !!cfg.preTarget, repeat, dailyTarget: Math.max(0, n0(cfg.dailyTarget)), maxLoss: Math.max(0, n0(cfg.maxLoss)), entryTimeoutMs: cfg.entryTimeoutMs == null ? LIMITS.entryTimeoutMs : Math.max(0, Math.min(LIMITS.entryTimeoutMaxMs, Math.floor(n0(cfg.entryTimeoutMs)))), mode: this.d.mode(), state: 'idle', round: 0, rounds: [], net: 0, cur: null, status: 'Ready', log: [], createdAt: this.d.now() };
    // slot risk budget: your 'stop at loss ₹' when set (the daily risk you accepted for this slot), else one stop of the primary
    s.riskBudget = s.maxLoss > 0 ? r2(s.maxLoss) : r2(s.qty * s.sl);
    this.items.set(id, s); this.changed(); return this.view(s);
  }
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
  buildEntry(s, side, tag) { const q = this.d.quote(s.exchange, s.tradingsymbol) || {}; return entryOrder({ exchange: s.exchange, tradingsymbol: s.tradingsymbol, side, qty: s.qty, how: s.entryHow, tick: s.tick, ltp: q.ltp, bid: q.bid, ask: q.ask, marketProtection: this.d.marketProtection(), tag }); }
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
    const o = this.buildEntry(s, d.side, tag); if (!o) { s.state = 'failed'; this.note(s, 'No price at the open – not sent.'); return { result: { ok: false, reason: 'No price yet.' } }; }
    this.beginRound(s, d.side, tag, o, d.why); return { order: o, after: (r) => this.onEntryPlaced(s.id, r, tag) };
  }
  beginRound(s, side, tag, order, why) {
    s.round++; s.state = 'entering'; s.cur = { side, tag, entry: { price: order.price || null, type: order.order_type }, sentAt: this.d.now(), why };
    this.byTag.set(tag, s.id); this.note(s, `Round ${s.round}: ${side} ${s.qty} ${s.tradingsymbol} ${order.order_type}${order.price ? ' @ ' + rupee(order.price) : ''}${s.side === 'AUTO' ? ' (auto: ' + why.join(', ') + ')' : ''}`);
  }
  waitBias(s) {
    s.state = 'waitingBias'; s.biasUntil = this.d.now() + LIMITS.biasWaitMs; this.note(s, 'Auto: waiting for a clear direction from the first ticks (max 3 s)…');
    this.d.setTimer(() => { if (s.state === 'waitingBias') { s.state = 'stopped'; this.note(s, 'Auto: no clear direction in the first 3 s – not traded (safe).'); } }, LIMITS.biasWaitMs + 20);
  }
  /** Start now (market open) – or the next round of a repeat. */
  async start(id) {
    const s = this.items.get(id); if (!s) throw new Error('No such scalp.');
    if (this.d.killed()) throw new Error('Kill switch is ON – resume first.');
    if (['entering', 'inTrade', 'waitingBias'].includes(s.state)) throw new Error('Already running.');
    const q = this.d.quote(s.exchange, s.tradingsymbol) || {}; s.biasRef = n0(q.ltp) || null;
    const d = this.sideNow(s); if (!d.side) { this.waitBias(s); return this.view(s); }
    return this.fire(s, d.side, d.why);
  }
  async fire(s, side, why, { t0 } = {}) {
    const tag = this.newTag(s); const o = this.buildEntry(s, side, tag);
    if (!o) { s.state = 'failed'; this.note(s, 'No live price yet – nothing sent.'); return this.view(s); }
    this.beginRound(s, side, tag, o, why || []);
    if (t0 != null) { const sw = s.switches[s.switches.length - 1]; if (sw && sw.switchMs == null) { sw.switchMs = r2(this.d.hr() - t0); this.swLat.push(sw.switchMs); if (this.swLat.length > 200) this.swLat.shift(); } }
    const r = await this.d.place(o, { exit: false, role: 'entry', scalpId: s.id });
    this.onEntryPlaced(s.id, r, tag); return this.view(s);
  }
  onEntryPlaced(id, r, tag) {
    const s = this.items.get(id); if (!s || !s.cur) return;
    // a synchronous reject may already have failed over to a backup round – never apply this (old) result to it
    if (tag && s.cur.tag !== tag) return;
    if (!r || !r.ok) { if (s.state === 'entering') { s.state = 'failed'; this.note(s, `Entry not sent: ${(r && (r.plain || r.reason)) || 'unknown error'}`); } return; }
    if (r.deferred) return;
    s.cur.entryId = String(r.order_id); this.byOrder.set(s.cur.entryId, { id: s.id, role: 'entry' });
    // an unfilled LIMIT entry is cancelled after entryTimeoutMs (0 = keep it); a fill racing the cancel still gets its exits
    if (s.entryTimeoutMs > 0 && s.state === 'entering') { const round = s.round; this.d.setTimer(() => { if (s.state === 'entering' && s.round === round && s.cur && !s.cur.fill) { s.cur.timedOut = true; this.note(s, `Entry not filled in ${s.entryTimeoutMs / 1000} s – cancelling it.`); this.cancelLeg(s, 'entryId'); } }, s.entryTimeoutMs); }
    if (s.cur.pendingEntryUpdate) { const u = s.cur.pendingEntryUpdate; s.cur.pendingEntryUpdate = null; this.onOrderUpdate(u); }
    // WebSocket first; if no postback for the entry within wsFallbackMs (LIVE), ask the REST order book once
    if (this.d.fallback && this.d.mode() === 'live' && s.state === 'entering') { const round = s.round; this.d.setTimer(() => { if (s.state === 'entering' && s.round === round && s.cur && !s.cur.seen) { s.cur.restFallback = true; Promise.resolve(this.d.fallback(s.cur.entryId)).catch(() => {}); } }, LIMITS.wsFallbackMs); }
    if (s.preTarget && !s.cur.targetId && s.state === 'entering' && s.cur.entry.price) this.placeTarget(s, s.cur.entry.price, { pre: true }).catch(() => {});
  }
  async placeTarget(s, fill, { pre = false } = {}) {
    const { target } = exitOrders({ exchange: s.exchange, tradingsymbol: s.tradingsymbol, side: s.cur.side, qty: s.qty, fill, profit: s.profit, sl: s.sl, tick: s.tick, marketProtection: this.d.marketProtection(), tag: s.cur.tag });
    s.cur.target = { price: target.price, pre }; const r = await this.d.place(target, { exit: true, role: 'target', scalpId: s.id });
    if (r && r.ok) { s.cur.targetId = String(r.order_id); this.byOrder.set(s.cur.targetId, { id: s.id, role: 'target' }); if (s.cur.pendingTargetUpdate) { const u = s.cur.pendingTargetUpdate; s.cur.pendingTargetUpdate = null; this.onOrderUpdate(u); } }
    else this.note(s, `Target not placed: ${(r && (r.plain || r.reason)) || 'error'}`);
    return r;
  }
  _takeExitAck(s, role, r) {
    if (!s || !s.cur) return;
    if (r && r.ok) { const oid = String(r.order_id); s.cur[role === 'target' ? 'targetId' : 'slId'] = oid; this.byOrder.set(oid, { id: s.id, role }); const pk = role === 'target' ? 'pendingTargetUpdate' : 'pendingStopUpdate'; if (s.cur[pk]) { const pu = s.cur[pk]; s.cur[pk] = null; this.onOrderUpdate(pu); } }
    else this.note(s, `${role === 'target' ? 'Target' : 'STOP-LOSS'} NOT placed: ${(r && (r.plain || r.reason)) || 'error'}${role === 'stop' ? ' – the position has no stop. Press X to exit.' : ''}`, { critical: role === 'stop' });
    if (role === 'stop' && r && r.ok && s.cur.done && s.cur.done.how === 'target') this.cancelLeg(s, 'slId');
    if (role === 'stop' && s.cur.done && s.cur.done.how !== 'target' && s.state === 'inTrade') this.finish(s);
  }
  /** Fill → target + SL-M in parallel (or the SL after slGraceMs). Latency is fill → legs sent (the delayed SL is excluded from fillToSentMs). */
  async onEntryFill(s, u, tHr) {
    const fill = n0(u.average_price) || n0(s.cur.entry.price); const qty = Math.min(s.qty, n0(u.filled_quantity) || s.qty);
    s.cur.fill = fill; s.cur.fillAt = this.d.now(); s.cur.qty = qty; s.state = 'inTrade';
    const cushion = (s.fo && s.fo.slCushionTicks) || 0; const grace = (s.fo && s.fo.slGraceMs) || 0;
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
        placeStop().then(({ r }) => this._takeExitAck(s, 'stop', r)).catch((e) => this.note(s, 'STOP-LOSS NOT placed: ' + (e && e.message || e) + ' – the position has no stop. Press X to exit.', { critical: true }));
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
      const role = !s.cur.entryId ? 'entry' : null;
      if (role === 'entry') { s.cur.entryId = String(u.order_id); this.byOrder.set(s.cur.entryId, { id: s.id, role }); ref = { id: s.id, role }; }
      else if (s.state === 'inTrade' || s.state === 'entering') {
        // exit leg update before its place() returned: park it, replayed once the id is known
        if (u.status === 'COMPLETE') { const tp = s.cur.target && n0(u.average_price) && Math.abs(n0(u.average_price) - s.cur.target.price) < s.tick / 2; s.cur[tp || !s.cur.stop ? 'pendingTargetUpdate' : 'pendingStopUpdate'] = u; }
        return null;
      } else return null;
    }
    if (!s || !s.cur) return null;
    if (ref.role === 'entry') s.cur.seen = true;
    const st = String(u.status || '');
    if (ref.role === 'entry') {
      if (st === 'COMPLETE' && s.state === 'entering') return this.onEntryFill(s, u, tHr);
      if (['REJECTED', 'CANCELLED'].includes(st) && s.state === 'entering') {
        if (n0(u.filled_quantity) > 0) return this.onEntryFill(s, u, tHr);
        if (s.cur.targetId) this.cancelLeg(s, 'targetId');
        // v0.13 failover: a reject, an unfilled entry or a run-away price moves straight to the next backup
        const cls = st === 'REJECTED' ? fo.classify(u.status_message) : null;
        const why = s.cur.ranAway ? `price ran ${s.fo.runTicks} ticks past the entry` : s.cur.timedOut ? `no fill in ${s.entryTimeoutMs / 1000} s` : cls ? `rejected – ${cls.plain}` : null;
        if (why && s.fo.enabled && (!cls || cls.switchable) && this.canSwitch(s)) { this.failover(s, why, { cls, t0: tHr, kind: s.cur.ranAway ? 'ran' : s.cur.timedOut ? 'nofill' : cls.kind }); return null; }
        s.state = s.cur.timedOut || s.cur.ranAway ? 'stopped' : 'failed';
        this.note(s, s.cur.timedOut ? `Missed: the price moved away and the entry was not filled in ${s.entryTimeoutMs / 1000} s – nothing bought.${s.rounds.length ? ` Total ${s.net >= 0 ? '+' : ''}${rupee(s.net)} net.` : ''}` : `Entry ${st.toLowerCase()}${u.status_message ? ': ' + u.status_message : ''}`); return null;
      }
      return null;
    }
    if (st === 'COMPLETE' && s.state === 'inTrade' && !s.cur.done) {
      const how = ref.role === 'target' ? 'target' : 'stop'; s.cur.done = { how, px: n0(u.average_price) || (how === 'target' ? s.cur.target.price : s.cur.stop.trigger), at: this.d.now() };
      this.cancelLeg(s, how === 'target' ? 'slId' : 'targetId'); // OCO (if the other id is not known yet, onEntryFill cancels it after the ack)
      if (s.cur.latency) this.finish(s);
      return null;
    }
    if (st === 'COMPLETE' && s.state === 'entering' && ref.role === 'target') { s.cur.pendingTargetUpdate = u; return null; }
    if (['CANCELLED', 'REJECTED'].includes(st) && s.state === 'inTrade' && !s.cur.done && !(s.cur.expect && s.cur.expect.has(String(u.order_id)))) {
      this.note(s, `${ref.role === 'target' ? 'Target' : 'Stop-loss'} ${st.toLowerCase()} outside the scalp (manual cancel / Exit?) – check the position.`, { critical: ref.role === 'stop' });
    }
    return null;
  }
  cancelLeg(s, key) { const oid = s.cur[key]; if (!oid) return; (s.cur.expect || (s.cur.expect = new Set())).add(oid); Promise.resolve(this.d.cancel(oid)).catch(() => {}); }
  finish(s) {
    if (!s.cur || !s.cur.done || s.cur.booked) return; s.cur.booked = true;
    const { how, px } = s.cur.done; const qty = s.cur.qty || s.qty; const c = roundTrip({ side: s.cur.side, entry: s.cur.fill, exit: px, qty, exchange: s.exchange });
    const gross = r2((s.cur.side === 'BUY' ? px - s.cur.fill : s.cur.fill - px) * qty); const net = r2(gross - c.total);
    s.rounds.push({ round: s.round, side: s.cur.side, qty, fill: s.cur.fill, exit: px, how, gross, charges: c.total, net, latency: s.cur.latency || null, at: this.d.now() });
    s.net = r2(s.net + net);
    this.note(s, how === 'target' ? `Booked +${rupee(gross)} gross, ${net >= 0 ? '+' : ''}${rupee(net)} net (charges ${rupee(c.total)})` : `Stop-loss hit @ ${rupee(px)}: ${rupee(net)} net (charges ${rupee(c.total)})`, { net, how });
    if (net < 0) s.lossBooked = r2(s.lossBooked + -net);
    const heldMs = s.cur.fillAt ? s.cur.done.at - s.cur.fillAt : Infinity;
    if (how === 'stop' && s.fo.enabled && s.fo.earlySlS > 0 && heldMs <= s.fo.earlySlS * 1000 && !this.d.killed() && !(s.maxLoss > 0 && s.net <= -s.maxLoss) && this.canSwitch(s)) {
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
    return fo.gapCheck({ side, prevClose: n0(o.close), open: n0(o.open) || n0(t.last_price), sl, gapMaxPct: s.fo.gapMaxPct });
  }
  /** Backup that fits: not tried, not used by another slot, passes the gap check, ≥ 1 lot inside the budget. */
  nextBackup(s, { scale = null } = {}) {
    const budgetLeft = r2(s.riskBudget - s.lossBooked); const skipped = []; const tried = new Set(s.tried);
    for (;;) {
      const p = fo.pickNext(s.backups, { tried, inUse: this.inUse(s), check: (b) => this.gapOf(s, s.side === 'AUTO' ? null : s.side, b.tradingsymbol, s.slAsked) }); skipped.push(...p.skipped);
      if (!p.backup) return { backup: null, skipped, budgetLeft };
      const b = p.backup; tried.add(b.tradingsymbol); const q = this.d.quote(b.exchange, b.tradingsymbol) || {};
      const tick = b.tick || n0(q.tickSize) || 0.05; const lot = b.lot > 1 ? b.lot : (n0(q.lot) || 1); const price = n0(q.ltp);
      const sl = snapSl(s.slAsked, tick); const qty = fo.budgetQty({ budgetLeft, sl, price, notional: s.notional, lot, scale });
      if (!(qty > 0)) { skipped.push({ symbol: b.tradingsymbol, why: price > 0 ? `not even 1 share fits the ₹${budgetLeft.toFixed(2)} risk budget left` : 'no live price' }); continue; }
      const profit = snapProfit(s.profitAsked, tick); const be = breakEvenQty({ price, profit, exchange: b.exchange || s.exchange, side: s.side === 'SELL' ? 'SELL' : 'BUY' });
      const minQ = Math.max(0, s.fo.minQty || 0);
      if (be == null) { skipped.push({ symbol: b.tradingsymbol, why: `₹${profit.toFixed(2)}/share can never beat the charges at ${rupee(price)} – not fired` }); continue; }
      if (minQ > 0 && qty < minQ) { skipped.push({ symbol: b.tradingsymbol, why: `qty ${qty} is below your minimum ${minQ} shares – not fired` }); continue; }
      if (qty < be && (qty < 10 || qty < be * 0.25)) { skipped.push({ symbol: b.tradingsymbol, why: `qty ${qty} is below the break-even ${be} shares for a ₹${profit.toFixed(2)} target after charges – not fired` }); continue; }
      if (qty < be) { /* close to break-even: fire, the switch log still shows the sized qty */ }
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
    this.note(s, `⤳ Backup ${s.attempts - 1}/${s.fo.maxAttempts - 1}: ${from} → ${s.tradingsymbol} (${reason}) · ${s.qty} shares, risk ₹${r2(s.qty * s.sl).toFixed(2)} of ₹${nb.budgetLeft.toFixed(2)} left`, { failover: 'switch', from, to: s.tradingsymbol, reason, kind });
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
    if (Array.isArray(backups) && backups.length) { const order = backups.map((x) => String(x).toUpperCase()); const rank = (b) => { const i = order.indexOf(b.tradingsymbol); return i < 0 ? 999 : i; }; const before = s.backups.map((b) => b.tradingsymbol).join(','); s.backups.sort((a, b) => rank(a) - rank(b)); const after = s.backups.map((b) => b.tradingsymbol).join(','); if (before !== after) this.note(s, `${tag}: backups re-ranked → ${after.replace(/,/g, ', ')}`, { preopen: 'rerank', by }); }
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
    if (s.state === 'entering' && s.cur) { if (s.cur.entryId) this.cancelLeg(s, 'entryId'); if (s.cur.targetId && !s.cur.fill) this.cancelLeg(s, 'targetId'); }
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
      if (s.state !== 'waitingBias') continue;
      if (this.d.now() > s.biasUntil) continue;
      const b = bias(t, { ref: s.biasRef, tick: s.tick }); if (!b.side) continue;
      s.state = 'idle'; this.fire(s, b.side, b.why).catch((e) => { s.state = 'failed'; this.note(s, e.message); });
    }
  }
}

module.exports = { failover: fo, LIMITS, DEFAULTS, roundTick, snapProfit, snapSl, roundTrip, netAt, breakEvenQty, minProfitFor, qtyFor, qtyForNet, math, bias, entryOrder, exitOrders, Scalper };
