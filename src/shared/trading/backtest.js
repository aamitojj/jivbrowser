'use strict';
/**
 * Candle backtester for price/indicator rules (depth/order-flow conditions cannot be backtested –
 * historical depth is not available from Kite – so they are reported as skipped).
 * Fills at the close of the signal candle (+ slippage); exits on target/stop intrabar (stop first if both hit) or at end.
 */
const { evalRule, exitLevels, DEPTH_TYPES } = require('./rules');
const charges = require('./charges');

function run(candles, rule, { slippagePct = 0.02, segment, exchange = 'NSE', maxBars = 0 } = {}) {
  const skipped = (rule.conditions || []).filter((c) => DEPTH_TYPES.has(c.type)).map((c) => c.type);
  const r = { ...rule, conditions: (rule.conditions || []).filter((c) => !DEPTH_TYPES.has(c.type)) };
  const seg = segment || charges.segmentFor(exchange, rule.product);
  const trades = []; let pos = null; let wasTrue = false; let equity = 0; let peak = 0; let maxDD = 0; const curve = [];
  const long = rule.side !== 'SELL'; const qty = Number(rule.qty) || 1;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (pos) {
      let exit = null; let why = null;
      if (pos.lv.stop && (long ? c.low <= pos.lv.stop : c.high >= pos.lv.stop)) { exit = pos.lv.stop; why = 'stop'; }
      else if (pos.lv.target && (long ? c.high >= pos.lv.target : c.low <= pos.lv.target)) { exit = pos.lv.target; why = 'target'; }
      else if (maxBars && i - pos.i >= maxBars) { exit = c.close; why = 'time'; }
      else if (i === candles.length - 1) { exit = c.close; why = 'end'; }
      if (exit != null) {
        exit *= long ? 1 - slippagePct / 100 : 1 + slippagePct / 100;
        const gross = (exit - pos.entry) * qty * (long ? 1 : -1);
        const ch = charges.calc({ segment: seg, exchange, buy: long ? pos.entry : exit, sell: long ? exit : pos.entry, qty }).total;
        trades.push({ entryTime: pos.t, exitTime: c.time, entry: +pos.entry.toFixed(2), exit: +exit.toFixed(2), qty, gross: +gross.toFixed(2), charges: ch, net: +(gross - ch).toFixed(2), reason: why });
        equity += gross - ch; pos = null;
      }
    }
    peak = Math.max(peak, equity); maxDD = Math.max(maxDD, peak - equity); curve.push({ time: c.time, equity: +equity.toFixed(2) });
    if (pos || i === candles.length - 1) continue;
    const prev = candles[i - 1];
    const tick = { last_price: c.close, change_pct: prev ? ((c.close - (candles[0].open)) / candles[0].open) * 100 : 0 };
    const ok = r.conditions.length ? evalRule(r, { tick, candles: candles.slice(Math.max(0, i - 300), i + 1) }) : false;
    if (ok && !wasTrue) { const entry = c.close * (long ? 1 + slippagePct / 100 : 1 - slippagePct / 100); pos = { entry, t: c.time, i, lv: exitLevels(rule, entry) }; }
    wasTrue = ok;
  }
  const wins = trades.filter((t) => t.net > 0);
  return { trades, skipped, curve, summary: { trades: trades.length, wins: wins.length, winRate: trades.length ? +((wins.length / trades.length) * 100).toFixed(1) : 0, net: +equity.toFixed(2), maxDrawdown: +maxDD.toFixed(2), avgTrade: trades.length ? +(equity / trades.length).toFixed(2) : 0, charges: +trades.reduce((s, t) => s + t.charges, 0).toFixed(2) } };
}
module.exports = { run };
