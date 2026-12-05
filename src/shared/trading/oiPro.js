'use strict';
/**
 * OI Pro: per-strike OI change, intraday OI-change series, OI profile, PCR trend, participant-wise OI
 * (NSE daily fao_participant_oi_DDMMYYYY.csv), OI-spike alerts. Pure functions.
 * Row shape: {strike, ce:{oi, chg, ltp, iv, vol}, pe:{...}}.
 */
const URLS = {
  chainV3: (sym, expiry) => `https://www.nseindia.com/api/option-chain-v3?type=Indices&symbol=${encodeURIComponent(sym)}${expiry ? '&expiry=' + encodeURIComponent(expiry) : ''}`,
  chain: (sym) => `https://www.nseindia.com/api/option-chain-indices?symbol=${encodeURIComponent(sym)}`,
  contractInfo: (sym) => `https://www.nseindia.com/api/option-chain-contract-info?symbol=${encodeURIComponent(sym)}`,
  participant: (ddmmyyyy) => `https://nsearchives.nseindia.com/content/nsccl/fao_participant_oi_${ddmmyyyy}.csv`,
};
const n = (x) => { const v = Number(String(x == null ? '' : x).replace(/[,\s]/g, '')); return Number.isFinite(v) ? v : 0; };
const leg = (x) => (x ? { oi: n(x.openInterest), chg: n(x.changeinOpenInterest), ltp: n(x.lastPrice), iv: n(x.impliedVolatility), vol: n(x.totalTradedVolume) } : { oi: 0, chg: 0, ltp: 0, iv: 0, vol: 0 });
/** NSE option chain JSON (old or v3) → {spot, expiry, expiries, rows} for one expiry */
function fromNseChain(j, expiry) {
  const rec = (j && j.records) || {}; const all = rec.data || (j && j.filtered && j.filtered.data) || [];
  const expiries = rec.expiryDates || [...new Set(all.map((r) => r.expiryDate || r.expiryDates).filter(Boolean))];
  const ex = expiry || expiries[0]; const rows = [];
  for (const r of all) { if (ex && (r.expiryDate || r.expiryDates) && (r.expiryDate || r.expiryDates) !== ex) continue; rows.push({ strike: n(r.strikePrice), ce: leg(r.CE), pe: leg(r.PE) }); }
  rows.sort((a, b) => a.strike - b.strike);
  return { spot: n(rec.underlyingValue) || null, expiry: ex || null, expiries, rows, at: rec.timestamp || null };
}
/** Per-strike change between two snapshots (when the source has no change-in-OI). */
function diff(prev, cur) {
  const p = new Map((prev || []).map((r) => [r.strike, r]));
  return (cur || []).map((r) => { const q = p.get(r.strike); return { ...r, ce: { ...r.ce, chg: q ? r.ce.oi - q.ce.oi : r.ce.chg }, pe: { ...r.pe, chg: q ? r.pe.oi - q.pe.oi : r.pe.chg } }; });
}
function totals(rows) { let ce = 0; let pe = 0; let ceChg = 0; let peChg = 0; for (const r of rows || []) { ce += r.ce.oi; pe += r.pe.oi; ceChg += r.ce.chg; peChg += r.pe.chg; } return { ce, pe, ceChg, peChg, pcr: ce ? +(pe / ce).toFixed(3) : null, pcrChg: ceChg ? +(peChg / ceChg).toFixed(3) : null }; }
function pcr(rows) { return totals(rows).pcr; }
/** Strikes around spot with OI and change, plus resistance (max CE OI) / support (max PE OI). */
function profile(rows, spot, width = 12) {
  const rs = (rows || []).filter((r) => r.ce.oi || r.pe.oi); if (!rs.length) return { rows: [], support: null, resistance: null };
  const atmIdx = spot ? rs.reduce((bi, r, i) => (Math.abs(r.strike - spot) < Math.abs(rs[bi].strike - spot) ? i : bi), 0) : Math.floor(rs.length / 2);
  const view = rs.slice(Math.max(0, atmIdx - width), atmIdx + width + 1);
  const maxBy = (k) => rs.reduce((b, r) => (r[k].oi > b[k].oi ? r : b), rs[0]).strike;
  const maxOi = Math.max(1, ...view.map((r) => Math.max(r.ce.oi, r.pe.oi)));
  return { rows: view.map((r) => ({ ...r, ceW: r.ce.oi / maxOi, peW: r.pe.oi / maxOi, atm: r === rs[atmIdx] })), resistance: maxBy('ce'), support: maxBy('pe'), atm: rs[atmIdx].strike };
}
/** Snapshots [{t, rows}] → intraday series [{t, ceChg, peChg, pcr}] */
function series(snaps) { return (snaps || []).map((s) => { const x = totals(s.rows); return { t: s.t, ceChg: x.ceChg, peChg: x.peChg, pcr: x.pcr, ce: x.ce, pe: x.pe }; }); }
/** OI spikes between consecutive snapshots: |ΔOI| ≥ pct% of previous OI AND ≥ minAbs contracts. */
function spikes(prev, cur, { pct = 15, minAbs = 50000 } = {}) {
  const p = new Map((prev || []).map((r) => [r.strike, r])); const out = [];
  for (const r of cur || []) { const q = p.get(r.strike); if (!q) continue; for (const side of ['ce', 'pe']) { const a = q[side].oi; const b = r[side].oi; const d = b - a; if (Math.abs(d) >= minAbs && a > 0 && (Math.abs(d) / a) * 100 >= pct) out.push({ strike: r.strike, side: side.toUpperCase(), from: a, to: b, delta: d, pct: +((d / a) * 100).toFixed(1), text: `${r.strike} ${side.toUpperCase()} OI ${d > 0 ? '+' : ''}${(d / 1e5).toFixed(2)} L (${d > 0 ? '+' : ''}${((d / a) * 100).toFixed(0)}%) – ${side === 'ce' ? (d > 0 ? 'call writing (resistance building)' : 'call unwinding') : d > 0 ? 'put writing (support building)' : 'put unwinding'}` }); } }
  return out.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
}
/** NSE participant-wise OI CSV → {date, rows:{Client,DII,FII,Pro,TOTAL}, net:{FII:{indexFut, indexCall, indexPut}…}} */
function parseParticipant(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let date = null; const dm = (lines[0] || '').match(/as on\s+(.+)$/i); if (dm) date = dm[1].replace(/"/g, '').trim();
  const hi = lines.findIndex((l) => /^"?client type/i.test(l)); if (hi < 0) throw new Error('Not a participant OI file');
  const head = lines[hi].split(',').map((h) => h.replace(/"/g, '').trim().toLowerCase());
  const col = (re) => head.findIndex((h) => re.test(h)); const rows = {};
  const idx = { fil: col(/future index long/), fis: col(/future index short/), fsl: col(/future stock long/), fss: col(/future stock short/), icl: col(/option index call long/), ipl: col(/option index put long/), ics: col(/option index call short/), ips: col(/option index put short/), tl: col(/total long/), ts: col(/total short/) };
  for (const l of lines.slice(hi + 1)) { const c = l.split(',').map((x) => x.replace(/"/g, '').trim()); if (!c[0]) continue; const g = (k) => (idx[k] >= 0 ? n(c[idx[k]]) : 0); rows[c[0]] = { futIdxLong: g('fil'), futIdxShort: g('fis'), futStkLong: g('fsl'), futStkShort: g('fss'), idxCallLong: g('icl'), idxPutLong: g('ipl'), idxCallShort: g('ics'), idxPutShort: g('ips'), totalLong: g('tl'), totalShort: g('ts') }; }
  const net = {}; for (const [k, r] of Object.entries(rows)) { if (/total/i.test(k)) continue; const lsr = r.futIdxShort ? +(r.futIdxLong / r.futIdxShort).toFixed(2) : null; net[k] = { indexFut: r.futIdxLong - r.futIdxShort, indexCall: r.idxCallLong - r.idxCallShort, indexPut: r.idxPutLong - r.idxPutShort, longShortRatio: lsr, futLongPct: r.futIdxLong + r.futIdxShort ? +((r.futIdxLong / (r.futIdxLong + r.futIdxShort)) * 100).toFixed(1) : null }; }
  return { date, rows, net };
}
/** Deterministic demo chain (paper/demo only) – evolves with time so the intraday series moves. */
function demoChain(spot = 25000, t = 0, step = 50) {
  const atm = Math.round(spot / step) * step; const rows = []; const k = Math.sin(t / 7) * 0.08;
  for (let i = -15; i <= 15; i++) {
    const s = atm + i * step; const dist = Math.abs(i);
    const base = Math.round(9e5 * Math.exp(-dist / 6));
    const ceOi = Math.round(base * (i > 0 ? 1.5 : 0.6) * (1 + (i === 4 ? 0.9 : 0) + k * (i > 0 ? 1 : -1)));
    const peOi = Math.round(base * (i < 0 ? 1.5 : 0.6) * (1 + (i === -4 ? 0.8 : 0) - k * (i < 0 ? 1 : -1)));
    rows.push({ strike: s, ce: { oi: ceOi, chg: Math.round(ceOi * (0.12 + k)), ltp: Math.max(0.05, +(Math.max(0, spot - s) + 120 * Math.exp(-dist / 5)).toFixed(2)), iv: 12 + dist * 0.3, vol: base * 3 }, pe: { oi: peOi, chg: Math.round(peOi * (0.1 - k)), ltp: Math.max(0.05, +(Math.max(0, s - spot) + 120 * Math.exp(-dist / 5)).toFixed(2)), iv: 13 + dist * 0.35, vol: base * 3 } });
  }
  return rows;
}
module.exports = { URLS, fromNseChain, diff, totals, pcr, profile, series, spikes, parseParticipant, demoChain };
