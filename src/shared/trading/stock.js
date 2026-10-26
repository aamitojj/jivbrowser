'use strict';
/**
 * Stock detail: merges a Kite quote / live tick, NSE public symbol data (52-week range, price band, delivery %,
 * market cap, P/E, sector) and daily candles into one view model, plus a plain-language technical summary
 * and classic floor-trader pivots. Pure functions; every input is optional and missing fields stay null.
 */
const ind = require('./indicators');

const num = (x) => { if (x == null || x === '' || x === '-') return null; const n = Number(String(x).replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
const r05 = (x) => (x == null ? null : Math.round(x * 20) / 20);

/** NSE `GetQuoteApi?functionName=getSymbolData` (public website data; unofficial, may change). */
function fromNseSymbolData(j) {
  const r = j && Array.isArray(j.equityResponse) ? j.equityResponse[0] : null; if (!r) return null;
  const m = r.metaData || {}; const t = r.tradeInfo || {}; const p = r.priceInfo || {}; const s = r.secInfo || {};
  const band = String(p.priceBand || '').split('-').map(num);
  const ltp = num(t.lastPrice ?? m.closePrice);
  return {
    source: 'NSE website', symbol: m.symbol || null, name: m.companyName || null, isin: m.isinCode || null, series: m.series || null, status: m.symbolStatus || null,
    open: num(m.open), high: num(m.dayHigh), low: num(m.dayLow), prevClose: num(m.previousClose), close: num(m.closePrice), ltp, change: num(m.change), changePct: num(m.pChange), vwap: num(m.averagePrice),
    volume: num(t.totalTradedVolume), value: num(t.totalTradedValue),
    yearHigh: num(p.yearHigh ?? p.yearHight), yearLow: num(p.yearLow), yearHighDate: (p.yearHightDt || p.yearHighDt || '').slice(0, 11) || null, yearLowDate: (p.yearLowDt || '').slice(0, 11) || null,
    lowerCircuit: band.length === 2 ? band[0] : null, upperCircuit: band.length === 2 ? band[1] : null, priceBand: p.priceBand || null, priceBandType: p.ppriceBand || null, tickSize: num(p.tickSize), volatilityDaily: num(p.cmDailyVolatility), volatilityAnnual: num(p.cmAnnualVolatility),
    deliveryPct: num(t.deliveryToTradedQuantity ?? s.deliveryTotradedQuantity), deliveryQty: num(t.deliveryquantity ?? s.deliveryQuantity), deliveryDate: (t.secwisedelposdate || '').slice(0, 11) || null,
    marketCap: num(t.totalMarketCap), freeFloatCap: num(t.ffmc), sharesIssued: num(t.issuedSize), faceValue: num(t.faceValue), impactCost: num(t.impactCost), marginPct: num(t.applicableMargin ?? s.applicableMargin),
    pe: num(s.pdSymbolPe), sectorPe: num(s.pdSectorPe), sectorIndex: String(s.pdSectorInd || '').trim() || null, sector: s.sector || s.macro || null, industry: s.basicIndustry || s.industryInfo || null,
    index: s.index || null, indices: Array.isArray(s.indexList) ? s.indexList.slice(0, 12) : [], listingDate: (s.listingDate || '').slice(0, 11) || null,
    updated: r.lastUpdateTime || null,
  };
}
/** Kite /quote entry (or a full-mode tick, which has the same ohlc/depth shape). */
function fromKiteQuote(q) {
  if (!q) return null; const o = q.ohlc || {};
  const prev = num(o.close); const ltp = num(q.last_price);
  return { source: 'Kite', ltp, open: num(o.open), high: num(o.high), low: num(o.low), prevClose: prev, change: prev && ltp != null ? r2(ltp - prev) : num(q.net_change), changePct: prev && ltp != null ? r2(((ltp - prev) / prev) * 100) : num(q.change_pct ?? q.change),
    vwap: num(q.average_price ?? q.average_traded_price), volume: num(q.volume ?? q.volume_traded), upperCircuit: num(q.upper_circuit_limit), lowerCircuit: num(q.lower_circuit_limit), oi: num(q.oi), buyQty: num(q.buy_quantity ?? q.total_buy_quantity), sellQty: num(q.sell_quantity ?? q.total_sell_quantity), depth: q.depth || null, lastTradeTime: q.last_trade_time || null };
}

/** Plain-language technical summary from daily candles (needs ≥ 30). */
function technicalSummary(c) {
  if (!c || c.length < 30) return { ok: false, verdict: 'Not enough history', points: [] };
  const cl = c.map((x) => x.close); const last = c[c.length - 1];
  const e20 = ind.last(ind.ema(cl, 20)); const e50 = ind.last(ind.ema(cl, Math.min(50, cl.length - 1))); const e200 = cl.length > 200 ? ind.last(ind.ema(cl, 200)) : null;
  const rsi = ind.last(ind.rsi(cl)); const m = ind.macd(cl); const mh = ind.last(m.hist); const st = ind.last(ind.supertrend(c).dir); const atr = ind.last(ind.atr(c));
  const vols = c.slice(-21, -1).map((x) => x.volume || 0); const avgVol = vols.length ? vols.reduce((a, b) => a + b, 0) / vols.length : null;
  let score = 0; const points = [];
  const add = (s, txt) => { score += s; points.push({ s: Math.sign(s), text: txt }); };
  if (last.close > e20 && e20 > e50) add(1, 'Above rising 20 & 50 EMA (uptrend)'); else if (last.close < e20 && e20 < e50) add(-1, 'Below falling 20 & 50 EMA (downtrend)'); else add(0, 'Mixed moving averages (range)');
  if (e200 != null) add(last.close > e200 ? 0.5 : -0.5, `${last.close > e200 ? 'Above' : 'Below'} 200 EMA (long-term ${last.close > e200 ? 'up' : 'down'})`);
  if (st === 1) add(0.5, 'Supertrend: up'); else if (st === -1) add(-0.5, 'Supertrend: down');
  if (rsi != null) { if (rsi >= 70) add(-0.25, `RSI ${rsi.toFixed(0)}: overbought`); else if (rsi >= 55) add(0.5, `RSI ${rsi.toFixed(0)}: bullish momentum`); else if (rsi <= 30) add(0.25, `RSI ${rsi.toFixed(0)}: oversold`); else if (rsi <= 45) add(-0.5, `RSI ${rsi.toFixed(0)}: weak momentum`); else add(0, `RSI ${rsi.toFixed(0)}: neutral`); }
  if (mh != null) add(mh > 0 ? 0.25 : -0.25, `MACD histogram ${mh > 0 ? 'positive' : 'negative'}`);
  const volRatio = avgVol ? (last.volume || 0) / avgVol : null; if (volRatio != null && volRatio >= 1.5) points.push({ s: 0, text: `Volume ${volRatio.toFixed(1)}× the 20-day average` });
  const verdict = score >= 1.5 ? 'Strong bullish' : score >= 0.5 ? 'Bullish' : score <= -1.5 ? 'Strong bearish' : score <= -0.5 ? 'Bearish' : 'Neutral';
  return { ok: true, verdict, score: +score.toFixed(2), points, rsi: r2(rsi), ema20: r2(e20), ema50: r2(e50), ema200: r2(e200), atr: r2(atr), atrPct: atr ? r2((atr / last.close) * 100) : null, avgVol20: avgVol ? Math.round(avgVol) : null, volRatio: volRatio != null ? r2(volRatio) : null, supertrend: st === 1 ? 'up' : st === -1 ? 'down' : null };
}

/** Classic floor pivots + CPR from one session's H/L/C. */
function pivots({ high, low, close }) {
  if (![high, low, close].every((x) => Number.isFinite(x))) return null;
  const P = (high + low + close) / 3; const BC = (high + low) / 2; const TC = 2 * P - BC; const R = high - low;
  return { P: r05(P), R1: r05(2 * P - low), R2: r05(P + R), R3: r05(high + 2 * (P - low)), S1: r05(2 * P - high), S2: r05(P - R), S3: r05(low - 2 * (high - P)), cprTop: r05(Math.max(BC, TC)), cprBottom: r05(Math.min(BC, TC)), cprWidthPct: r2((Math.abs(TC - BC) / P) * 100) };
}
/** 52-week range from daily candles (fallback when NSE data is unavailable). */
function range52w(c) { const y = (c || []).slice(-250); if (!y.length) return { yearHigh: null, yearLow: null }; return { yearHigh: Math.max(...y.map((x) => x.high)), yearLow: Math.min(...y.map((x) => x.low)) }; }

/** One view model for the Stock detail panel. Later sources fill only missing fields. */
function detail({ inst, quote, tick, nse, candles }) {
  const q = fromKiteQuote(quote) || {}; const t = fromKiteQuote(tick) || {}; const n = nse || {};
  const pick = (k) => [t[k], q[k], n[k]].find((v) => v != null) ?? null;
  const tech = technicalSummary(candles); const yr = range52w(candles);
  const out = { exchange: inst && inst.exchange, tradingsymbol: inst && inst.tradingsymbol, name: n.name || (inst && inst.name) || null, demo: !!(inst && inst.instrument_token >= 9000000),
    ltp: pick('ltp'), change: pick('change'), changePct: pick('changePct'), open: pick('open'), high: pick('high'), low: pick('low'), prevClose: pick('prevClose'), vwap: pick('vwap'), volume: pick('volume'),
    upperCircuit: q.upperCircuit ?? n.upperCircuit ?? null, lowerCircuit: q.lowerCircuit ?? n.lowerCircuit ?? null,
    yearHigh: n.yearHigh ?? yr.yearHigh, yearLow: n.yearLow ?? yr.yearLow, yearHighDate: n.yearHighDate || null, yearLowDate: n.yearLowDate || null,
    deliveryPct: n.deliveryPct ?? null, deliveryDate: n.deliveryDate || null, avgVol20: tech.avgVol20 || null,
    fundamentals: n.symbol ? { marketCap: n.marketCap, freeFloatCap: n.freeFloatCap, pe: n.pe, sectorPe: n.sectorPe, sector: n.sector, industry: n.industry, sectorIndex: n.sectorIndex, faceValue: n.faceValue, index: n.index, indices: n.indices, listingDate: n.listingDate, marginPct: n.marginPct, impactCost: n.impactCost, source: n.source } : null,
    depth: (tick && tick.depth) || (quote && quote.depth) || null, buyQty: pick('buyQty'), sellQty: pick('sellQty'), technical: tech };
  out.volRatio = out.volume != null && out.avgVol20 ? r2(out.volume / out.avgVol20) : null;
  if (out.ltp != null && out.yearHigh && out.yearLow) out.from52wHighPct = r2(((out.ltp - out.yearHigh) / out.yearHigh) * 100);
  const lc = candles && candles.length ? candles[candles.length - 1] : null; const base = lc && out.high == null ? lc : null;
  if (base) { out.open = base.open; out.high = base.high; out.low = base.low; if (out.ltp == null) out.ltp = base.close; }
  out.pivots = lc ? pivots({ high: lc.high, low: lc.low, close: lc.close }) : null;
  return out;
}
module.exports = { fromNseSymbolData, fromKiteQuote, technicalSummary, pivots, range52w, detail, num };
