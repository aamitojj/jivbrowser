'use strict';
/**
 * v0.13 analysis windows around the open and the close (pure functions, deterministic numbers – AI may only re-rank/explain).
 *
 * CLOSING (15:00–15:30 and after the close): for each symbol, the day's OHLC, VWAP, where it closed in the day's range,
 * the last 30 minutes' volume share and trend, delivery % (today's NSE bhavcopy, used only after ~18:00 IST once it is published), gap risk for tomorrow
 * (event within a day, wide ATR, close pinned at the high/low, news risk) → a score (−100…+100) and a side. The ranking
 * feeds Plan tomorrow and the Quick-scalp backup order (primaries + ranked backups).
 *
 * PRE-OPEN (NSE: 09:00–09:08 order entry, 09:08–09:12 price discovery, 09:12–09:15 buffer): the indicative equilibrium
 * price (IEP) vs yesterday's close (gap), the buy/sell quantity imbalance and global cues (GIFT Nifty) → a compact board.
 * From ~09:08 to 09:14 armed opening trades are checked: a gap that invalidates a plan swaps it for the next backup (or
 * skips it), Auto scalps get their direction, and the backups are re-ranked by how well the pre-open agrees with them.
 * Ideas, not investment advice.
 */
const n0 = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const IST = 5.5 * 3600e3;
const istMin = (sec) => { const d = new Date(sec * 1000 + IST); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
const istDate = (sec) => new Date(sec * 1000 + IST).toISOString().slice(0, 10);

/** The last session's 5-minute candles (time in seconds, oldest first). */
function lastSession(candles) { const c = (candles || []).filter((x) => x && x.close > 0); if (!c.length) return []; const d = istDate(c[c.length - 1].time); return c.filter((x) => istDate(x.time) === d); }
function vwapOf(c) { let pv = 0; let v = 0; for (const x of c) { const tp = (x.high + x.low + x.close) / 3; pv += tp * (x.volume || 0); v += x.volume || 0; } return v > 0 ? pv / v : (c.length ? c[c.length - 1].close : null); }
function atrOf(daily, n = 14) { const c = daily || []; if (c.length < 2) return null; const tr = []; for (let i = 1; i < c.length; i++) tr.push(Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close))); const k = tr.slice(-n); return k.reduce((a, b) => a + b, 0) / k.length; }
const smaClose = (daily, n) => { const c = (daily || []).slice(-n); return c.length === n ? c.reduce((a, x) => a + x.close, 0) / n : null; };

/**
 * One closing row. inp: { symbol, intraday (5-min candles, last session used), daily (daily candles, oldest first),
 * deliveryPct, eventRisk ('today'|'high'|…), newsRisk, profit (₹/share for the scalp fit) }
 */
function closingRow({ symbol, intraday, daily, deliveryPct = null, eventRisk = null, newsRisk = null, profit = 0.5 } = {}) {
  const day = lastSession(intraday); const d = daily || [];
  if (!day.length && !d.length) return { symbol, skip: true, reason: 'no price history' };
  const o = day.length ? day[0].open : d[d.length - 1].open; const c = day.length ? day[day.length - 1].close : d[d.length - 1].close;
  const h = day.length ? Math.max(...day.map((x) => x.high)) : d[d.length - 1].high; const l = day.length ? Math.min(...day.map((x) => x.low)) : d[d.length - 1].low;
  const vwap = day.length ? vwapOf(day) : null; const rng = h - l; const closeLoc = rng > 0 ? (c - l) / rng : 0.5;
  const last30 = day.filter((x) => istMin(x.time) >= 15 * 60); const volDay = day.reduce((a, x) => a + (x.volume || 0), 0); const vol30 = last30.reduce((a, x) => a + (x.volume || 0), 0);
  const volShare = volDay > 0 ? vol30 / volDay : null; const trend30 = last30.length ? ((last30[last30.length - 1].close - last30[0].open) / last30[0].open) * 100 : null;
  const atr = atrOf(d) || rng || c * 0.02; const atrPct = (atr / c) * 100; const sma20 = smaClose(d, 20); const prevClose = d.length >= 2 ? d[d.length - 2].close : null;
  let score = 0; const why = [];
  const loc = closeLoc - 0.5; score += loc * 60; why.push(`closed at ${Math.round(closeLoc * 100)}% of the day's range`);
  if (vwap) { const vv = ((c - vwap) / vwap) * 100; score += clamp(vv * 25, -20, 20); why.push(`${vv >= 0 ? 'above' : 'below'} VWAP ₹${r2(vwap)} (${vv >= 0 ? '+' : ''}${r2(vv)}%)`); }
  if (trend30 != null) { const w = volShare != null && volShare > 0.12 ? 1.5 : 1; score += clamp(trend30 * 30 * w, -20, 20); why.push(`last 30 min ${trend30 >= 0 ? '+' : ''}${r2(trend30)}%${volShare != null ? ` on ${Math.round(volShare * 100)}% of the day's volume` : ''}`); }
  if (sma20) { score += c > sma20 ? 8 : -8; why.push(`${c > sma20 ? 'above' : 'below'} its 20-day average`); }
  if (deliveryPct != null && deliveryPct > 0) { const k = deliveryPct >= 55 ? 1.25 : deliveryPct <= 25 ? 0.8 : 1; score *= k; why.push(`delivery ${Math.round(deliveryPct)}%${k > 1 ? ' (strong hands)' : k < 1 ? ' (mostly intraday)' : ''}`); }
  score = Math.round(clamp(score, -100, 100));
  const risk = []; if (eventRisk === 'today' || eventRisk === 'high') risk.push('event within a day'); if (atrPct > 3.5) risk.push(`wide daily range (ATR ${r2(atrPct)}%)`);
  if (closeLoc > 0.95 || closeLoc < 0.05) risk.push(`closed at the day's ${closeLoc > 0.5 ? 'high' : 'low'}`); if (newsRisk === 'high') risk.push('news risk');
  const gapRisk = risk.length >= 2 ? 'high' : risk.length === 1 ? 'medium' : 'low';
  const side = score >= 20 ? 'BUY' : score <= -20 ? 'SELL' : null;
  // ₹-scalp fit: the stock must move several times the target in a day, and a cheap price keeps charges per share low
  const scalpFit = atr >= profit * 4 && c <= 2500;
  return { symbol, open: r2(o), high: r2(h), low: r2(l), close: r2(c), prevClose: r2(prevClose), vwap: r2(vwap), closeLoc: r2(closeLoc), volShare30: volShare == null ? null : r2(volShare), trend30: r2(trend30), deliveryPct: deliveryPct == null ? null : r2(deliveryPct), atr: r2(atr), atrPct: r2(atrPct), score, side, gapRisk, gapRiskWhy: risk, scalpFit, why };
}
/** Rank closing rows: primaries = strongest clear sides (gap risk not high), backups = the next ones. */
function rankClosing(rows, { primaries = 3, backups = 8 } = {}) {
  const ok = (rows || []).filter((r) => r && !r.skip);
  const key = (r) => Math.abs(r.score) * (r.gapRisk === 'high' ? 0.5 : r.gapRisk === 'medium' ? 0.8 : 1) * (r.scalpFit ? 1.1 : 1);
  const ranked = ok.slice().sort((a, b) => key(b) - key(a) || a.symbol.localeCompare(b.symbol)).map((r, i) => ({ ...r, rank: i + 1, rankScore: r2(key(r)) }));
  const prim = ranked.filter((r) => r.side && r.gapRisk !== 'high').slice(0, primaries); const ps = new Set(prim.map((r) => r.symbol));
  return { rows: ranked, primaries: prim.map((r) => r.symbol), backups: ranked.filter((r) => !ps.has(r.symbol)).slice(0, backups).map((r) => r.symbol) };
}

/** Pre-open read of one symbol: rows from preopen.fromKite / fromNse. → { side, strength, why } */
function preopenBias(r, closing = null) {
  if (!r || r.gapPct == null) return { side: null, strength: 0, why: ['no pre-open price'] };
  let s = 0; const why = [];
  if (Math.abs(r.gapPct) >= 0.1) { s += clamp(r.gapPct, -3, 3); why.push(`IEP ₹${r.iep} is ${r.gapPct >= 0 ? '+' : ''}${r.gapPct}% vs yesterday's ₹${r.prevClose}`); }
  const im = r.imbalance === Infinity ? 5 : n0(r.imbalance);
  if (im > 0) { if (im >= 1.25) { s += Math.min(2, Math.log2(im)); why.push(`buyers ${r2(im)}× sellers`); } else if (im <= 0.8) { s -= Math.min(2, Math.log2(1 / im)); why.push(`sellers ${r2(1 / im)}× buyers`); } }
  if (closing && closing.score) { s += clamp(closing.score / 50, -1, 1); why.push(`closing score ${closing.score > 0 ? '+' : ''}${closing.score}`); }
  return { side: s >= 0.5 ? 'BUY' : s <= -0.5 ? 'SELL' : null, strength: r2(s), why: why.length ? why : ['flat pre-open'] };
}
/**
 * The compact board + decisions for armed opening trades.
 * inp: { rows (pre-open rows), armed: [{ id, symbol, side BUY|SELL|AUTO, sl, backups:[sym] }], closing: Map(symbol → row), gapMaxPct, clock, cues }
 * → { phase, rows:[…with bias], actions:[{ id, symbol, action 'keep'|'side'|'swap'|'skip', side, why, backups:[sym ranked] }] }
 */
function preopenBoard({ rows = [], armed = [], closing = new Map(), gapMaxPct = 1.5, clock = null, cues = null } = {}) {
  const by = new Map(rows.map((r) => [r.symbol, r]));
  const board = rows.map((r) => { const b = preopenBias(r, closing.get(r.symbol)); return { symbol: r.symbol, iep: r.iep, prevClose: r.prevClose, gapPct: r.gapPct, buyQty: r.buyQty, sellQty: r.sellQty, imbalance: r.imbalance === Infinity ? null : r.imbalance, side: b.side, strength: b.strength, why: b.why, gapOk: r.gapPct == null || Math.abs(r.gapPct) <= gapMaxPct }; })
    .sort((a, b) => Math.abs(b.strength) - Math.abs(a.strength));
  const fit = (sym, side) => { const r = by.get(sym); if (!r || r.gapPct == null) return 0; if (Math.abs(r.gapPct) > gapMaxPct) return -9; const b = preopenBias(r, closing.get(sym)); return side === 'SELL' ? -b.strength : side === 'BUY' ? b.strength : Math.abs(b.strength); };
  const actions = armed.map((a) => {
    const r = by.get(a.symbol); const b = preopenBias(r, closing.get(a.symbol)); let action = 'keep'; let side = a.side; const why = [];
    const gap = r && r.gapPct != null ? r.gapPct : null;
    if (gap != null && Math.abs(gap) > gapMaxPct) { action = 'swap'; why.push(`gap ${gap > 0 ? '+' : ''}${gap}% beyond your ${gapMaxPct}% limit`); }
    else if (a.side === 'AUTO') { if (b.side) { action = 'side'; side = b.side; why.push(...b.why); } else why.push('pre-open unclear – the first ticks decide'); }
    else if (b.side && b.side !== a.side && Math.abs(b.strength) >= 2) { action = 'swap'; why.push(`pre-open points the other way (${b.why.join(', ')})`); }
    else why.push(...b.why);
    const ranked = (a.backups || []).slice().map((s, i) => ({ s, f: fit(s, side === 'AUTO' ? null : side), i })).filter((x) => x.f > -9).sort((x, y) => y.f - x.f || x.i - y.i).map((x) => x.s);
    return { id: a.id, symbol: a.symbol, action, side, why, gapPct: gap, backups: ranked };
  });
  return { at: Date.now(), phase: clock ? clock.phase : null, clock: clock ? clock.vclock || null : null, sim: clock ? !!clock.sim : false, cues: cues ? { impliedGapPct: cues.impliedGapPct ?? null, notes: (cues.notes || []).slice(0, 2) } : null, rows: board, actions, label: 'Ideas, not investment advice.' };
}
module.exports = { closingRow, rankClosing, preopenBias, preopenBoard, lastSession, vwapOf };
