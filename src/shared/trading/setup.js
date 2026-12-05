'use strict';
/**
 * Trade Setup generator – combines technicals, order-book depth, pre-open, post-close score, news sentiment and
 * event risk into ONE plain-language trade idea with entry, ATR stop, two targets, risk-based quantity and a
 * confidence score. Ideas, not investment advice. Pure; every component is optional (missing data lowers confidence).
 *
 * input: { symbol, exchange='NSE', candles (daily, ≥30), tick?, depthA? (depth.analyse), preopenRow?, eod? (eod.score),
 *          sentiment? (sentiment.aggregate), risk? (news.eventRisk), capital=100000, riskPct=1, limits?, avgDailyVolume?,
 *          maxPctAdv=1, intraday=false, allowShort=false }
 */
const ind = require('./indicators');
const charges = require('./charges');
const universe = require('./universe');
const r05 = (x) => Math.round(x * 20) / 20;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function components(inp) {
  const out = []; const c = inp.candles || []; const closes = c.map((x) => x.close);
  if (c.length >= 30) {
    const last = c[c.length - 1]; const e20 = ind.last(ind.ema(closes, 20)); const e50 = ind.last(ind.ema(closes, Math.min(50, closes.length - 1)));
    const rsi = ind.last(ind.rsi(closes)); const mh = ind.macd(closes).hist; const st = ind.last(ind.supertrend(c).dir);
    let s = 0; const why = [];
    if (last.close > e20 && e20 > e50) { s += 1; why.push('price above rising 20/50 EMA (uptrend)'); } else if (last.close < e20 && e20 < e50) { s -= 1; why.push('price below falling 20/50 EMA (downtrend)'); }
    if (st === 1) { s += 0.5; why.push('Supertrend up'); } else if (st === -1) { s -= 0.5; why.push('Supertrend down'); }
    if (rsi != null) { if (rsi >= 55 && rsi < 72) { s += 0.5; why.push(`RSI ${rsi.toFixed(0)} – healthy momentum`); } else if (rsi >= 72) { s -= 0.25; why.push(`RSI ${rsi.toFixed(0)} – overbought, chase risk`); } else if (rsi <= 45 && rsi > 28) { s -= 0.5; why.push(`RSI ${rsi.toFixed(0)} – weak momentum`); } else if (rsi <= 28) { s += 0.25; why.push(`RSI ${rsi.toFixed(0)} – oversold, bounce possible`); } }
    const h1 = ind.last(mh); const h0 = mh[mh.length - 2]; if (h1 != null && h0 != null) { if (h0 <= 0 && h1 > 0) { s += 0.5; why.push('MACD turned positive'); } else if (h0 >= 0 && h1 < 0) { s -= 0.5; why.push('MACD turned negative'); } }
    out.push({ name: 'Technicals', score: clamp(s / 2.5, -1, 1), weight: 0.35, why });
  }
  if (inp.eod && !inp.eod.skip) { const s = clamp(inp.eod.score / 6, -1, 1); out.push({ name: 'Post-close scan', score: s, weight: 0.2, why: (inp.eod.reasons || []).slice(0, 4) }); }
  if (inp.preopenRow && inp.preopenRow.gapPct != null) {
    const g = inp.preopenRow.gapPct; const im = inp.preopenRow.imbalance; let s = clamp(g / 3, -1, 1); const why = [`pre-open gap ${g > 0 ? '+' : ''}${g}%`];
    if (im != null) { const agree = (g > 0 && im > 1.2) || (g < 0 && im < 0.83); s *= agree ? 1 : 0.4; why.push(`buy/sell imbalance ${im === Infinity ? '∞' : im}${agree ? ' agrees' : ' disagrees – gap may fade'}`); }
    if (Math.abs(g) > 6) { s *= 0.5; why.push('very large gap – fade/whipsaw risk'); }
    out.push({ name: 'Pre-open', score: s, weight: 0.15, why });
  }
  if (inp.depthA) {
    const a = inp.depthA; const im = a.imbalance5 === Infinity ? 5 : a.imbalance5; let s = 0; const why = [];
    if (im != null) { s = clamp(Math.log(Math.max(im, 0.01)) / Math.log(3), -1, 1); why.push(`top-5 bid/ask qty ratio ${im.toFixed(2)}`); }
    if (a.buySellRatio != null && a.buySellRatio !== Infinity) { s = (s + clamp(Math.log(Math.max(a.buySellRatio, 0.01)) / Math.log(3), -1, 1)) / 2; why.push(`total buy/sell qty ${a.buySellRatio.toFixed(2)}`); }
    if (a.spreadPct != null && a.spreadPct > 0.3) why.push(`wide spread ${a.spreadPct.toFixed(2)}% – use LIMIT orders`);
    out.push({ name: 'Order book', score: s, weight: 0.1, why });
  }
  if (inp.sentiment && inp.sentiment.n) { const s = inp.sentiment; out.push({ name: 'News sentiment', score: clamp(s.score, -1, 1), weight: 0.2, why: [`${s.n} item(s): ${s.positive} positive, ${s.negative} negative (${s.method || 'offline'})`].concat(s.items.slice(0, 2).map((i) => `“${String(i.title).slice(0, 80)}” (${i.label})`)) }); }
  return out;
}

function generate(inp) {
  const comps = components(inp); const c = inp.candles || []; const last = c[c.length - 1];
  const reasons = []; const warnings = []; const label = 'Ideas, not investment advice.';
  if (!last) return { symbol: inp.symbol, direction: 'NONE', confidence: 0, reasons: ['No price history – cannot build a setup.'], warnings, components: comps, label };
  const wsum = comps.reduce((s, x) => s + x.weight, 0) || 1; const net = comps.reduce((s, x) => s + x.score * x.weight, 0) / wsum;
  const signs = comps.filter((x) => Math.abs(x.score) >= 0.15).map((x) => Math.sign(x.score)); const agree = signs.length ? Math.abs(signs.reduce((s, x) => s + x, 0)) / signs.length : 0;
  const coverage = clamp(wsum / 1.0, 0, 1);
  let direction = net >= 0.2 ? 'BUY' : net <= -0.2 ? 'SELL' : 'NONE';
  let confidence = Math.round(clamp(Math.abs(net) * 100 * (0.5 + 0.5 * agree) * (0.6 + 0.4 * coverage) + (direction === 'NONE' ? 0 : 20), 0, 95));
  const risk = inp.risk || { level: 'none', sizeMult: 1, notes: [] };
  for (const n of risk.notes || []) warnings.push(n);
  if (risk.level === 'today') { confidence = Math.min(confidence, 25); if (direction !== 'NONE') reasons.push('Event today – AVOID: setup kept for reference only.'); }
  else if (risk.level === 'high') confidence = Math.round(confidence * 0.7);
  const atr = ind.last(ind.atr(c)) || last.close * 0.02; const atrPct = (atr / last.close) * 100;
  if (atrPct > 6) { warnings.push(`High volatility (ATR ${atrPct.toFixed(1)}% of price) – wider stop, smaller size.`); confidence = Math.round(confidence * 0.85); }
  for (const x of comps.sort((a, b) => Math.abs(b.score * b.weight) - Math.abs(a.score * a.weight))) reasons.push(`${x.name}: ${x.score > 0.15 ? 'bullish' : x.score < -0.15 ? 'bearish' : 'neutral'} – ${x.why.join('; ') || 'n/a'}`);
  const base = { symbol: inp.symbol, exchange: inp.exchange || 'NSE', direction, net: +net.toFixed(3), agreement: +agree.toFixed(2), confidence, atr: +atr.toFixed(2), atrPct: +atrPct.toFixed(2), components: comps, reasons, warnings, eventRisk: risk.level, label };
  if (direction === 'NONE') { reasons.unshift('Signals are mixed or weak – no trade. Wait for a clearer setup.'); return { ...base, actionable: false }; }
  if (direction === 'SELL' && !inp.allowShort && !inp.intraday) { reasons.unshift('Bearish: avoid new longs / consider exiting holdings. Shorting equity is intraday (MIS) only – tick "intraday/short" to get a SELL plan.'); return { ...base, actionable: false }; }
  const long = direction === 'BUY'; const ltp = (inp.tick && inp.tick.last_price) || last.close;
  const e20 = ind.last(ind.ema(c.map((x) => x.close), 20)) || ltp;
  // momentum (strong + aligned) → stop-entry breakout over yesterday's high; otherwise → limit pullback toward EMA20 / 0.5 ATR
  const momentum = Math.abs(net) >= 0.45 && agree >= 0.6;
  let entry; let entryType; let trigger = null;
  if (momentum) { trigger = r05(long ? Math.max(last.high, ltp) + 0.1 * atr : Math.min(last.low, ltp) - 0.1 * atr); entry = r05(long ? trigger * 1.002 : trigger * 0.998); entryType = 'SL'; reasons.unshift(`Momentum setup: stop-entry ${long ? 'above' : 'below'} the previous ${long ? 'high' : 'low'} (₹${trigger}).`); }
  else { entry = r05(long ? Math.max(Math.min(ltp - 0.5 * atr, ltp), e20) : Math.min(Math.max(ltp + 0.5 * atr, ltp), e20)); if (long ? entry > ltp : entry < ltp) entry = r05(ltp); entryType = 'LIMIT'; reasons.unshift(`Pullback setup: LIMIT ${long ? 'buy' : 'sell'} near ₹${entry} (EMA20 / ½ ATR).`); }
  const stop = r05(long ? entry - 1.5 * atr : entry + 1.5 * atr); const t1 = r05(long ? entry + 1.5 * atr : entry - 1.5 * atr); const t2 = r05(long ? entry + 3 * atr : entry - 3 * atr);
  const ps = charges.positionSize({ capital: inp.capital || 100000, riskPct: inp.riskPct || 1, entry, stop });
  let qty = Math.floor(ps.qty * (risk.sizeMult == null ? 1 : risk.sizeMult)); const qtyNotes = [];
  if (risk.sizeMult != null && risk.sizeMult < 1) qtyNotes.push(`size × ${risk.sizeMult} for event risk`);
  const lim = inp.limits || {};
  if (lim.maxQty && qty > lim.maxQty) { qty = lim.maxQty; qtyNotes.push(`capped at max qty ${lim.maxQty}`); }
  if (lim.maxOrderValue && qty * entry > lim.maxOrderValue) { qty = Math.floor(lim.maxOrderValue / entry); qtyNotes.push(`capped by max order value ₹${lim.maxOrderValue}`); }
  if (inp.avgDailyVolume) { const cap = universe.thinCap({ qty, price: entry, avgDailyVolume: inp.avgDailyVolume, maxPctAdv: inp.maxPctAdv || 1 }); if (cap.qty < qty) { qty = cap.qty; qtyNotes.push(...cap.reasons); } }
  const product = long && !inp.intraday ? 'CNC' : 'MIS';
  const rr = +((Math.abs(t2 - entry)) / Math.abs(entry - stop)).toFixed(2);
  const cost = qty > 0 ? charges.calc({ segment: charges.segmentFor(base.exchange, product), exchange: base.exchange, product, buy: long ? entry : t2, sell: long ? t2 : entry, qty }) : null;
  const setup = { ...base, actionable: risk.level !== 'today', entryType, entry, trigger, stop, stopType: 'SL-M', targets: [t1, t2], rr, qty, qtyNotes, riskAmount: +(qty * Math.abs(entry - stop)).toFixed(2), value: +(qty * entry).toFixed(2), product, estCharges: cost && cost.total };
  if (qty < 1) setup.actionable = false;
  if (qty < 1) warnings.push('Quantity is 0 with your risk settings/limits – increase capital/risk % or skip.');
  // ready-made inputs for the Planner, a paper rule and a GTT (host validates again + all RiskGuard limits apply)
  // buy-side OCO GTT is F&O only → equity SELL plans must be local/MIS
  setup.planInput = { mode: long && product !== 'MIS' ? 'server' : 'local', exchange: setup.exchange, tradingsymbol: inp.symbol, side: direction, qty: Math.max(qty, 1), product: long ? product : 'MIS', entry: entryType === 'SL' ? { type: 'SL', trigger, price: entry } : { type: 'LIMIT', price: entry }, stop: { trigger: stop, type: 'SL-M' }, target: { price: t2 } };
  setup.ruleInput = { name: `Setup ${direction} ${inp.symbol}`, exchange: setup.exchange, tradingsymbol: inp.symbol, side: direction, qty: Math.max(qty, 1), product: long ? product : 'MIS', orderType: entryType === 'SL' ? 'SL' : 'LIMIT', limitPrice: entry, triggerPrice: trigger || undefined, logic: 'AND', conditions: [{ type: 'price', op: long ? '>=' : '<=', value: entryType === 'SL' ? trigger : entry }].map((x) => (entryType === 'LIMIT' ? { ...x, op: long ? '<=' : '>=' } : x)), exit: { mode: long && product === 'CNC' ? 'gtt' : 'local', stop, target: t2 } };
  setup.gttInput = long && product === 'CNC' ? { exchange: setup.exchange, tradingsymbol: inp.symbol, qty: Math.max(qty, 1), product, side: 'BUY', target: t2, stop, note: 'Create after you hold the shares (sell GTT needs holdings).' } : null;
  return setup;
}
module.exports = { generate, components };
