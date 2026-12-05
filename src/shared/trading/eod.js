'use strict';
/**
 * Post-close (end-of-day) scanner for small/midcaps → ranked next-day BUY / SELL ideas with ATR levels.
 * Inputs per stock: daily candles (≥ 60, oldest first, last = today) + optional bhavcopy row (delivery %).
 * These are mechanical screens, NOT investment advice.
 */
const ind = require('./indicators');

function score(symbol, candles, bhav = null, opts = {}) {
  const o = { stopAtr: 1.5, targetAtr: 2.5, entryBufAtr: 0.1, ...opts };
  if (!candles || candles.length < 30) return { symbol, score: 0, side: null, reasons: ['not enough history'], skip: true };
  const c = candles; const n = c.length; const t = c[n - 1]; const y = c[n - 2]; const closes = c.map((x) => x.close);
  const reasons = []; let bull = 0; let bear = 0;
  const chg = ((t.close - y.close) / y.close) * 100;
  if (chg >= 2) { bull += Math.min(3, chg / 2); reasons.push(`up ${chg.toFixed(1)}% today`); } else if (chg <= -2) { bear += Math.min(3, -chg / 2); reasons.push(`down ${(-chg).toFixed(1)}% today`); }
  const vols = c.slice(n - 21, n - 1).map((x) => x.volume); const avgVol = vols.reduce((a, b) => a + b, 0) / (vols.length || 1); const vr = avgVol ? t.volume / avgVol : 0;
  if (vr >= 1.5) { (chg >= 0 ? (bull += Math.min(3, vr - 0.5)) : (bear += Math.min(3, vr - 0.5))); reasons.push(`volume ${vr.toFixed(1)}× 20-day average`); }
  const dp = bhav && bhav.delivPct;
  if (dp != null) { if (dp >= 50 && chg > 0) { bull += 1.5; reasons.push(`high delivery ${dp}% on an up day (accumulation)`); } else if (dp >= 50 && chg < 0) { bear += 1.5; reasons.push(`high delivery ${dp}% on a down day (distribution)`); } else if (dp < 20 && Math.abs(chg) >= 2) reasons.push(`low delivery ${dp}% – move is mostly intraday churn`); }
  const prev20 = c.slice(n - 21, n - 1); const h20 = Math.max(...prev20.map((x) => x.high)); const l20 = Math.min(...prev20.map((x) => x.low));
  const prev52 = c.slice(Math.max(0, n - 253), n - 1); const h52 = Math.max(...prev52.map((x) => x.high)); const l52 = Math.min(...prev52.map((x) => x.low));
  if (t.close > h52 && prev52.length >= 200) { bull += 3; reasons.push('closed at a 52-week high breakout'); } else if (t.close > h20) { bull += 2; reasons.push('closed above the 20-day high (breakout)'); }
  if (t.close < l52 && prev52.length >= 200) { bear += 3; reasons.push('closed at a 52-week low breakdown'); } else if (t.close < l20) { bear += 2; reasons.push('closed below the 20-day low (breakdown)'); }
  const r = ind.last(ind.rsi(closes, 14));
  if (r != null) { if (r >= 55 && r <= 72) { bull += 1; reasons.push(`RSI ${r.toFixed(0)} (bullish momentum)`); } else if (r > 78) { bear += 0.5; reasons.push(`RSI ${r.toFixed(0)} overbought – chase risk`); } else if (r <= 45 && r >= 28) { bear += 1; reasons.push(`RSI ${r.toFixed(0)} (weak)`); } else if (r < 25) { bull += 0.5; reasons.push(`RSI ${r.toFixed(0)} oversold – bounce possible`); } }
  const m = ind.macd(closes); const hN = m.hist[n - 1]; const hP = m.hist[n - 2];
  if (hN != null && hP != null) { if (hP <= 0 && hN > 0) { bull += 1.5; reasons.push('MACD bullish crossover'); } else if (hP >= 0 && hN < 0) { bear += 1.5; reasons.push('MACD bearish crossover'); } }
  const st = ind.supertrend(c, 10, 3); const dN = st.dir[n - 1]; const dP = st.dir[n - 2];
  if (dN === 1 && dP === -1) { bull += 1.5; reasons.push('Supertrend flipped up'); } else if (dN === -1 && dP === 1) { bear += 1.5; reasons.push('Supertrend flipped down'); } else if (dN === 1) bull += 0.5; else if (dN === -1) bear += 0.5;
  const range = t.high - t.low; const clv = range > 0 ? (t.close - t.low) / range : 0.5; // closing strength (close discovered in the closing auction/VWAP)
  if (clv >= 0.8) { bull += 1; reasons.push('closed near the day high (strong close)'); } else if (clv <= 0.2) { bear += 1; reasons.push('closed near the day low (weak close)'); }
  const atr = ind.last(ind.atr(c, 14)); const atrPct = atr ? (atr / t.close) * 100 : null;
  if (atrPct != null && atrPct > 6) reasons.push(`very volatile (ATR ${atrPct.toFixed(1)}% of price) – size down`);
  const net = +(bull - bear).toFixed(2); const side = net >= 3 ? 'BUY' : net <= -3 ? 'SELL' : null;
  const r2 = (x) => Math.round(x * 20) / 20; let levels = null;
  if (side && atr) {
    const entry = side === 'BUY' ? r2(t.high + o.entryBufAtr * atr) : r2(t.low - o.entryBufAtr * atr);
    levels = side === 'BUY' ? { entry, stop: r2(entry - o.stopAtr * atr), target: r2(entry + o.targetAtr * atr) } : { entry, stop: r2(entry + o.stopAtr * atr), target: r2(entry - o.targetAtr * atr) };
    levels.rr = +(o.targetAtr / o.stopAtr).toFixed(2);
  }
  return { symbol, score: net, bull: +bull.toFixed(2), bear: +bear.toFixed(2), side, reasons, levels, atr: atr && +atr.toFixed(2), atrPct: atrPct && +atrPct.toFixed(2), close: t.close, changePct: +chg.toFixed(2), volRatio: +vr.toFixed(2), delivPct: dp, avgTradedValue: avgVol * t.close };
}
function rankAll(results, top = 20) {
  const ok = results.filter((r) => !r.skip);
  return { buys: ok.filter((r) => r.side === 'BUY').sort((a, b) => b.score - a.score).slice(0, top), sells: ok.filter((r) => r.side === 'SELL').sort((a, b) => a.score - b.score).slice(0, top), scanned: ok.length };
}
module.exports = { score, rankAll };
