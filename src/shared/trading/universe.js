'use strict';
/**
 * Smallcap / midcap universes + liquidity & surveillance filters.
 * Sources: niftyindices.com IndexConstituent CSVs, NSE sec_list.csv (price bands), NSE reportASM / reportGSM, bhavcopy (sec_bhavdata_full).
 */
const URLS = {
  smallcap250: ['https://www.niftyindices.com/IndexConstituent/ind_niftysmallcap250list.csv', 'https://nsearchives.nseindia.com/content/indices/ind_niftysmallcap250list.csv'],
  midcap150: ['https://www.niftyindices.com/IndexConstituent/ind_niftymidcap150list.csv', 'https://nsearchives.nseindia.com/content/indices/ind_niftymidcap150list.csv'],
  secList: 'https://nsearchives.nseindia.com/content/equities/sec_list.csv',
  asm: 'https://www.nseindia.com/api/reportASM',
  gsm: 'https://www.nseindia.com/api/reportGSM',
  bhav: (ddmmyyyy) => `https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${ddmmyyyy}.csv`,
  preopen: (key = 'ALL') => `https://www.nseindia.com/api/market-data-pre-open?key=${encodeURIComponent(key)}`,
};
function csvRows(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const split = (l) => { const out = []; let cur = ''; let q = false; for (let i = 0; i < l.length; i++) { const c = l[i]; if (c === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++; } else q = !q; } else if (c === ',' && !q) { out.push(cur.trim()); cur = ''; } else cur += c; } out.push(cur.trim()); return out; };
  const head = split(lines[0]).map((h) => h.trim()); return lines.slice(1).map((l) => { const c = split(l); const o = {}; head.forEach((h, i) => { o[h] = c[i]; }); return o; });
}
function parseConstituents(text, index) { return csvRows(text).filter((r) => r.Symbol).map((r) => ({ symbol: r.Symbol.toUpperCase(), name: r['Company Name'], industry: r.Industry, series: (r.Series || 'EQ').toUpperCase(), isin: r['ISIN Code'], index })); }
/** sec_list.csv → Map(symbol → {series, band, remarks}) (stocks with no band – mostly F&O – are absent) */
function parseSecList(text) { const m = new Map(); for (const r of csvRows(text)) if (r.Symbol) m.set(r.Symbol.toUpperCase(), { series: (r.Series || '').toUpperCase(), band: Number(r.Band) || null, remarks: r.Remarks && r.Remarks !== '-' ? r.Remarks : '' }); return m; }
/** reportASM JSON + reportGSM JSON → Map(symbol → description) */
function parseSurveillance(asmJson, gsmJson) {
  const m = new Map();
  for (const k of ['longterm', 'shortterm']) for (const r of (asmJson && asmJson[k] && asmJson[k].data) || []) if (r.symbol) m.set(String(r.symbol).toUpperCase(), r.survDesc || r.asmSurvIndicator || 'ASM');
  for (const r of Array.isArray(gsmJson) ? gsmJson : (gsmJson && gsmJson.data) || []) if (r.symbol) m.set(String(r.symbol).toUpperCase(), r.survDesc || ('GSM ' + (r.gsmStage || '')));
  return m;
}
/** Bhavcopy with delivery → Map(symbol → row) for EQ series only */
function parseBhav(text) {
  const m = new Map(); const n = (x) => (x == null || x === '' || x === '-' ? null : Number(x));
  for (const r of csvRows(text)) {
    if (!r.SYMBOL || (r.SERIES || '').trim() !== 'EQ') continue;
    m.set(r.SYMBOL.trim().toUpperCase(), { date: r.DATE1, prevClose: n(r.PREV_CLOSE), open: n(r.OPEN_PRICE), high: n(r.HIGH_PRICE), low: n(r.LOW_PRICE), close: n(r.CLOSE_PRICE), avgPrice: n(r.AVG_PRICE), volume: n(r.TTL_TRD_QNTY), turnover: (n(r.TURNOVER_LACS) || 0) * 1e5, trades: n(r.NO_OF_TRADES), delivQty: n(r.DELIV_QTY), delivPct: n(r.DELIV_PER) });
  }
  return m;
}
const DEFAULT_FILTERS = { minAvgTradedValueCr: 5, maxSpreadPct: 0.3, allowedBands: [10, 20, null], excludeSurveillance: true, excludeSeries: ['BE', 'BZ', 'BT', 'T', 'TT', 'ST', 'SM'] };
/**
 * @param stocks [{symbol, series}]  @param data {secList: Map, surv: Map, metrics: Map(symbol→{avgTradedValue, spreadPct})}
 * Returns {pass:[...], rejected:[{symbol, reasons}]}
 */
function applyFilters(stocks, data = {}, f = {}) {
  const F = { ...DEFAULT_FILTERS, ...f }; const pass = []; const rejected = [];
  for (const s of stocks) {
    const why = []; const sl = data.secList && data.secList.get(s.symbol); const series = (sl && sl.series) || s.series || 'EQ';
    if (series !== 'EQ' || F.excludeSeries.includes(series)) why.push(`series ${series} (trade-for-trade / not EQ)`);
    const band = sl ? sl.band : null;
    if (!F.allowedBands.includes(band)) why.push(`${band}% price band`);
    if (sl && /GSM|ASM/i.test(sl.remarks) && F.excludeSurveillance) why.push(sl.remarks);
    const sv = data.surv && data.surv.get(s.symbol); if (sv && F.excludeSurveillance) why.push(`surveillance: ${sv}`);
    const m = data.metrics && data.metrics.get(s.symbol);
    if (m && m.avgTradedValue != null && m.avgTradedValue < F.minAvgTradedValueCr * 1e7) why.push(`avg traded value ₹${(m.avgTradedValue / 1e7).toFixed(1)} cr < ₹${F.minAvgTradedValueCr} cr`);
    if (m && m.spreadPct != null && m.spreadPct > F.maxSpreadPct) why.push(`spread ${m.spreadPct.toFixed(2)}% > ${F.maxSpreadPct}%`);
    (why.length ? rejected : pass).push(why.length ? { symbol: s.symbol, reasons: [...new Set(why)] } : { ...s, band });
  }
  return { pass, rejected };
}
/** Position-size cap for thin stocks: ≤ maxPctAdv % of 20-day avg daily volume and ≤ maxValue. */
function thinCap({ qty, price, avgDailyVolume, maxPctAdv = 1, maxValue = Infinity }) {
  let q = Math.floor(Number(qty) || 0); const reasons = [];
  if (avgDailyVolume > 0) { const capQ = Math.floor((avgDailyVolume * maxPctAdv) / 100); if (q > capQ) { q = capQ; reasons.push(`capped at ${maxPctAdv}% of avg daily volume (${capQ})`); } }
  if (price > 0 && q * price > maxValue) { q = Math.floor(maxValue / price); reasons.push(`capped at ₹${maxValue} order value`); }
  return { qty: Math.max(0, q), reasons };
}
module.exports = { URLS, csvRows, parseConstituents, parseSecList, parseSurveillance, parseBhav, applyFilters, thinCap, DEFAULT_FILTERS };
