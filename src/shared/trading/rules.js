'use strict';
/**
 * Rules engine: evaluated on every tick (main process). Pure logic – the host decides paper vs live and
 * passes every intent through RiskGuard before any order is sent.
 *
 * Rule: { id, name, enabled, exchange, tradingsymbol, instrument_token, side:'BUY'|'SELL', qty, product:'CNC'|'MIS'|'NRML',
 *         orderType:'MARKET'|'LIMIT'|'SL', limitPrice?, triggerPrice?, logic:'AND'|'OR', conditions:[...],
 *         exit?: { mode:'none'|'local'|'gtt', target?, stop?, targetPct?, stopPct? }, repeat?:false, cooldownSec?:30 }
 * Conditions (type):
 *  price {op:'>='|'<=', value} · change_pct {op, value} · rsi {op, value, n} ·
 *  cross {fast:{kind:'ema'|'sma'|'price', n}, slow:{kind, n}, dir:'above'|'below'} · supertrend {dir:'up'|'down'} ·
 *  buy_sell_ratio {op, value} (total buy qty / total sell qty) · depth_imbalance {op, value} (top-5 bid qty / ask qty) ·
 *  wall {side:'bid'|'ask', minQty, price?, tolPct?, event:'present'|'appear'|'disappear'} ·
 *  volume_spike {value} (this interval's volume ≥ value × average) · spread {op:'<=', value, unit:'abs'|'pct'}
 */
const ind = require('./indicators');
const depth = require('./depth');

const cmp = (a, op, b) => (a == null || Number.isNaN(a) ? false : op === '>=' ? a >= b : op === '<=' ? a <= b : op === '>' ? a > b : op === '<' ? a < b : false);
const DEPTH_TYPES = new Set(['buy_sell_ratio', 'depth_imbalance', 'wall', 'volume_spike', 'spread']);
const PRICE_TYPES = new Set(['price', 'change_pct', 'rsi', 'cross', 'supertrend']);

function series(kind, n, closes) { if (kind === 'ema') return ind.ema(closes, n); if (kind === 'sma') return ind.sma(closes, n); return closes; }

/** ctx: {tick, a: depth.analyse(tick), flow: FlowTracker result, candles: [...]} */
function evalCond(c, ctx) {
  const t = ctx.tick; const a = ctx.a || {};
  switch (c.type) {
    case 'price': return cmp(t.last_price, c.op, Number(c.value));
    case 'change_pct': return cmp(t.change_pct, c.op, Number(c.value));
    case 'rsi': { const cl = (ctx.candles || []).map((x) => x.close); return cmp(ind.last(ind.rsi(cl, Number(c.n) || 14)), c.op, Number(c.value)); }
    case 'cross': {
      const cl = (ctx.candles || []).map((x) => x.close); if (cl.length < 3) return false;
      const f = series(c.fast && c.fast.kind, Number(c.fast && c.fast.n) || 9, cl); const s = c.slow && c.slow.kind === 'value' ? Number(c.slow.n) : series(c.slow && c.slow.kind, Number(c.slow && c.slow.n) || 21, cl);
      return ind.crossed(f, s, c.dir === 'below' ? 'below' : 'above');
    }
    case 'supertrend': { const st = ind.supertrend(ctx.candles || [], Number(c.n) || 10, Number(c.mult) || 3); const d = ind.last(st.dir); return d === (c.dir === 'down' ? -1 : 1); }
    case 'buy_sell_ratio': return cmp(a.buySellRatio === Infinity ? 1e9 : a.buySellRatio, c.op || '>=', Number(c.value));
    case 'depth_imbalance': return cmp(a.imbalance5 === Infinity ? 1e9 : a.imbalance5, c.op || '>=', Number(c.value));
    case 'spread': return cmp(c.unit === 'pct' ? a.spreadPct : a.spread, c.op || '<=', Number(c.value));
    case 'volume_spike': return cmp(ctx.flow && ctx.flow.spike, '>=', Number(c.value));
    case 'wall': {
      const now = depth.hasWall(t, c.side, Number(c.minQty), c.price === '' || c.price == null ? null : Number(c.price), c.tolPct == null ? 0.1 : Number(c.tolPct));
      if (!c.event || c.event === 'present') return now;
      const prevT = ctx.flow && ctx.flow.prevDepth ? { depth: ctx.flow.prevDepth } : null; if (!prevT) return false;
      const before = depth.hasWall(prevT, c.side, Number(c.minQty), c.price === '' || c.price == null ? null : Number(c.price), c.tolPct == null ? 0.1 : Number(c.tolPct));
      return c.event === 'appear' ? !before && now : before && !now;
    }
    default: return false;
  }
}
function evalRule(r, ctx) {
  const cs = r.conditions || []; if (!cs.length) return false;
  return (r.logic || 'AND') === 'OR' ? cs.some((c) => evalCond(c, ctx)) : cs.every((c) => evalCond(c, ctx));
}
function needsDepth(r) { return (r.conditions || []).some((c) => DEPTH_TYPES.has(c.type)); }

function validateRule(r) {
  const errs = [];
  if (!r.tradingsymbol || !r.exchange) errs.push('Pick a symbol.');
  if (!['BUY', 'SELL'].includes(r.side)) errs.push('Side must be BUY or SELL.');
  if (!(Number(r.qty) > 0) || !Number.isInteger(Number(r.qty))) errs.push('Quantity must be a positive whole number.');
  if (!['CNC', 'MIS', 'NRML', 'MTF'].includes(r.product)) errs.push('Product must be CNC, MIS or NRML.');
  if (!['MARKET', 'LIMIT', 'SL'].includes(r.orderType)) errs.push('Order type must be MARKET, LIMIT or SL.');
  if (r.orderType === 'SL' && !(Number(r.triggerPrice) > 0)) errs.push('SL orders need a trigger price.');
  if (!(r.conditions || []).length) errs.push('Add at least one condition.');
  for (const c of r.conditions || []) if (!DEPTH_TYPES.has(c.type) && !PRICE_TYPES.has(c.type)) errs.push('Unknown condition ' + c.type);
  if (r.exit && r.exit.mode === 'gtt' && r.product === 'MIS') errs.push('GTT exits are not allowed for MIS (intraday) – use local exits.');
  return errs;
}

/** Build the Kite order params for a rule entry. */
function entryOrder(r, t, a = {}, marketProtection = -1) {
  const o = { exchange: r.exchange, tradingsymbol: r.tradingsymbol, transaction_type: r.side, quantity: Number(r.qty), product: r.product, order_type: r.orderType, validity: 'DAY', tag: 'jivrule' };
  if (r.orderType === 'LIMIT') o.price = Number(r.limitPrice) > 0 ? Number(r.limitPrice) : (r.side === 'BUY' ? a.bestAsk || t.last_price : a.bestBid || t.last_price);
  if (r.orderType === 'SL') { o.trigger_price = Number(r.triggerPrice); o.price = Number(r.limitPrice) > 0 ? Number(r.limitPrice) : Number(r.triggerPrice); }
  if (r.orderType === 'MARKET') o.market_protection = marketProtection;
  return o;
}
function exitLevels(r, fill) {
  const e = r.exit || {}; const up = r.side === 'BUY' ? 1 : -1;
  const target = Number(e.target) > 0 ? Number(e.target) : Number(e.targetPct) > 0 ? fill * (1 + (up * e.targetPct) / 100) : null;
  const stop = Number(e.stop) > 0 ? Number(e.stop) : Number(e.stopPct) > 0 ? fill * (1 - (up * e.stopPct) / 100) : null;
  return { target: target && +target.toFixed(2), stop: stop && +stop.toFixed(2) };
}

class RulesEngine {
  constructor({ now = () => Date.now(), flow = new depth.FlowTracker() } = {}) { this.now = now; this.rules = new Map(); this.flow = flow; this.candles = new Map(); this.stopped = false; }
  upsert(r) {
    const errs = validateRule(r); if (errs.length) throw new Error(errs.join(' '));
    const old = this.rules.get(r.id) || {};
    const rule = { enabled: true, logic: 'AND', repeat: false, cooldownSec: 30, ...r, state: r.enabled === false ? 'off' : (old.state && old.state !== 'off' && old.state !== 'done' ? old.state : 'armed'), lastFire: old.lastFire || 0, wasTrue: old.wasTrue || false };
    this.rules.set(rule.id, rule); return rule;
  }
  remove(id) { this.rules.delete(id); }
  list() { return [...this.rules.values()]; }
  get(id) { return this.rules.get(id); }
  setEnabled(id, on) { const r = this.rules.get(id); if (!r) return null; r.enabled = !!on; r.state = on ? 'armed' : 'off'; r.wasTrue = false; return r; }
  /** Kill switch: disarm everything. */
  stopAll() { this.stopped = true; for (const r of this.rules.values()) { r.enabled = false; if (r.state !== 'in-position') r.state = 'off'; } }
  resume() { this.stopped = false; }
  seedCandles(token, candles) { this.candles.set(token, candles.slice(-2000)); }
  context(tick) {
    let cs = this.candles.get(tick.instrument_token); if (!cs) { cs = []; this.candles.set(tick.instrument_token, cs); }
    ind.addTick(cs, tick.last_price, tick.volume_traded, tick.exchange_timestamp || tick.recv_ts || this.now(), 60);
    return { tick, a: depth.analyse(tick), flow: this.flow.update(tick, this.now()), candles: cs };
  }
  /** Evaluate one tick. Returns intents [{kind:'entry'|'exit', rule, order, reason}] */
  onTick(tick, { marketProtection = -1 } = {}) {
    const ctx = this.context(tick); const out = [];
    for (const r of this.rules.values()) {
      if (r.instrument_token !== tick.instrument_token) continue;
      if (r.state === 'in-position' && r.levels) {
        const p = tick.last_price; const long = r.side === 'BUY';
        const hitT = r.levels.target && (long ? p >= r.levels.target : p <= r.levels.target);
        const hitS = r.levels.stop && (long ? p <= r.levels.stop : p >= r.levels.stop);
        if (hitT || hitS) {
          r.state = 'exiting';
          out.push({ kind: 'exit', rule: r, reason: hitT ? 'target' : 'stop', order: { exchange: r.exchange, tradingsymbol: r.tradingsymbol, transaction_type: long ? 'SELL' : 'BUY', quantity: r.filledQty || Number(r.qty), product: r.product, order_type: 'MARKET', market_protection: marketProtection, validity: 'DAY', tag: 'jivexit' } });
        }
        continue;
      }
      if (this.stopped || !r.enabled || r.state !== 'armed') continue;
      if (needsDepth(r) && !tick.depth && (r.conditions || []).some((c) => ['depth_imbalance', 'wall', 'spread'].includes(c.type))) continue;
      const ok = evalRule(r, ctx);
      const edge = ok && !(r.repeat && r.wasTrue);
      r.wasTrue = ok;
      if (!edge) continue;
      if (r.repeat && this.now() - r.lastFire < (r.cooldownSec || 0) * 1000) continue;
      r.state = 'pending'; r.lastFire = this.now();
      out.push({ kind: 'entry', rule: r, order: entryOrder(r, tick, ctx.a, marketProtection), ctx: { ltp: tick.last_price, a: ctx.a } });
    }
    return out;
  }
  /** Host callbacks */
  onEntryFilled(id, fillPrice, qty) {
    const r = this.rules.get(id); if (!r) return null; r.filledQty = qty || Number(r.qty); r.fillPrice = fillPrice;
    const mode = r.exit && r.exit.mode;
    if (mode === 'local') { r.levels = exitLevels(r, fillPrice); if (r.levels.target || r.levels.stop) { r.state = 'in-position'; return r; } }
    if (mode === 'gtt') r.levels = exitLevels(r, fillPrice);
    this.finish(r); return r;
  }
  onEntryFailed(id, reason) { const r = this.rules.get(id); if (!r) return; r.lastError = reason; r.state = r.repeat && r.enabled ? 'armed' : 'error'; }
  onExitDone(id) { const r = this.rules.get(id); if (r) this.finish(r); }
  finish(r) { r.state = r.repeat && r.enabled && !this.stopped ? 'armed' : 'done'; r.wasTrue = true; }
}

module.exports = { RulesEngine, evalCond, evalRule, validateRule, entryOrder, exitLevels, DEPTH_TYPES, PRICE_TYPES };
