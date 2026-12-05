'use strict';
/**
 * "Tomorrow" – next-day watchlist built after the close: expected bias, key levels (CPR/pivots, ATR range),
 * event calendar and a market-wide gap expectation from global cues (GIFT Nifty on NSE IX, read from the
 * public NSE marketStatus feed). Each row carries a ready plan for the Pre-market Planner.
 * Ideas, not investment advice: a bias is a probability tilt, not a forecast.
 */
const stock = require('./stock');
const ind = require('./indicators');
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

/** NSE /api/marketStatus → { gift:{last, change, pct, expiry, time}, nifty:{close, change, pct, date}, impliedGapPct, notes } */
function globalCues(ms) {
  if (!ms) return null; const g = ms.giftnifty || null; const cm = (ms.marketState || []).find((x) => x.index === 'NIFTY 50') || {}; const ind50 = ms.indicativenifty50 || {};
  const niftyClose = Number(ind50.finalClosingValue || ind50.closingValue || cm.last) || null;
  const gift = g ? { last: Number(g.LASTPRICE) || null, change: Number(g.DAYCHANGE) || 0, pct: Number(g.PERCHANGE) || 0, expiry: g.EXPIRYDATE || null, time: g.TIMESTMP || null, contracts: Number(g.CONTRACTSTRADED) || null } : null;
  const out = { gift, nifty: { close: niftyClose, change: Number(ind50.change ?? cm.variation) || null, pct: Number(ind50.perChange ?? cm.percentChange) || null, date: ind50.dateTime || cm.tradeDate || null }, impliedGapPct: null, premiumPct: null, notes: [] };
  if (gift && gift.last && niftyClose) {
    out.premiumPct = r2(((gift.last - niftyClose) / niftyClose) * 100);
    // GIFT Nifty is a near-month future: it carries a basis (cost of carry) over spot. Its own % change since the
    // last NSE close is the cleaner overnight cue, so use that; show the raw premium too.
    out.impliedGapPct = r2(gift.pct);
    out.notes.push(`GIFT Nifty ${gift.last} (${gift.pct >= 0 ? '+' : ''}${gift.pct}% , ${gift.time || 'time n/a'}) → indicates a ${Math.abs(gift.pct) < 0.15 ? 'flat' : gift.pct > 0 ? 'gap-up' : 'gap-down'} Nifty open of about ${gift.pct >= 0 ? '+' : ''}${gift.pct}%. Premium over the Nifty close: ${out.premiumPct}% (includes futures basis).`);
  } else out.notes.push('GIFT Nifty not available right now – gap expectation skipped.');
  return out;
}
const sideOf = (net) => (net >= 0.2 ? 'Bullish' : net <= -0.2 ? 'Bearish' : 'Neutral');
/** One row for the next-day list. */
function row({ inst, candles, setup, risk, cues, beta = 1 }) {
  const c = candles || []; const last = c[c.length - 1]; if (!last) return { symbol: inst.tradingsymbol, exchange: inst.exchange, skip: true, reason: 'no history' };
  const tech = stock.technicalSummary(c); const piv = stock.pivots(last); const atr = ind.last(ind.atr(c)) || last.close * 0.02;
  const net = setup ? setup.net : tech.score / 3; const bias = sideOf(net);
  const gap = cues && cues.impliedGapPct != null ? r2(cues.impliedGapPct * beta) : null;
  const expOpen = gap != null ? r2(last.close * (1 + gap / 100)) : null;
  const events = ((risk && risk.events) || []).map((e) => ({ title: e.title, date: e.eventDate, daysAway: e.daysAway, category: e.category }));
  const notes = [];
  if (risk && (risk.level === 'today' || risk.level === 'high')) notes.push('Event within a day – expect a large move; consider skipping or halving size.');
  if (piv && piv.cprWidthPct != null && piv.cprWidthPct < 0.25) notes.push('Narrow CPR → trending day more likely.');
  else if (piv && piv.cprWidthPct > 0.75) notes.push('Wide CPR → range-bound day more likely.');
  if (gap != null && Math.abs(gap) >= 0.5) notes.push(`Global cues point to a ${gap > 0 ? 'gap-up' : 'gap-down'} open (~${gap > 0 ? '+' : ''}${gap}%); wait 5–15 min for the open to settle before chasing.`);
  return {
    symbol: inst.tradingsymbol, exchange: inst.exchange, instrument_token: inst.instrument_token, close: last.close, bias, net: r2(net), confidence: setup ? setup.confidence : null, technical: tech.verdict,
    atr: r2(atr), atrPct: r2((atr / last.close) * 100), range: { low: r2(last.close - atr), high: r2(last.close + atr) }, pivots: piv,
    support: piv ? [piv.S1, piv.S2] : [], resistance: piv ? [piv.R1, piv.R2] : [], expectedGapPct: gap, expectedOpen: expOpen,
    events, eventRisk: risk ? risk.level : 'unknown', notes,
    plan: setup && setup.actionable && setup.planInput ? { ...setup.planInput, note: `Tomorrow plan from setup (${setup.direction}, confidence ${setup.confidence})` } : null,
    setup: setup ? { direction: setup.direction, entry: setup.entry, entryType: setup.entryType, stop: setup.stop, targets: setup.targets, qty: setup.qty, rr: setup.rr, actionable: !!setup.actionable, reasons: (setup.reasons || []).slice(0, 4), warnings: setup.warnings || [] } : null,
  };
}
function build({ rows, cues, at, session }) {
  const ok = rows.filter((r) => !r.skip);
  const order = { Bullish: 0, Bearish: 1, Neutral: 2 };
  ok.sort((a, b) => order[a.bias] - order[b.bias] || Math.abs(b.net || 0) - Math.abs(a.net || 0));
  const calendar = []; for (const r of ok) for (const e of r.events) calendar.push({ symbol: r.symbol, ...e });
  calendar.sort((a, b) => (a.daysAway ?? 9) - (b.daysAway ?? 9));
  return { at, session, cues, rows: ok, skipped: rows.filter((r) => r.skip).map((r) => ({ symbol: r.symbol, reason: r.reason })), calendar, counts: { bullish: ok.filter((r) => r.bias === 'Bullish').length, bearish: ok.filter((r) => r.bias === 'Bearish').length, neutral: ok.filter((r) => r.bias === 'Neutral').length, plans: ok.filter((r) => r.plan).length }, label: 'Ideas, not investment advice.' };
}
function volumeCandidate(inst, candles, session) {
  if (!['NSE', 'BSE'].includes(inst.exchange) || (inst.instrument_type && inst.instrument_type !== 'EQ')) return null;
  const market = require('./market');
  const dated = candles.filter((bar) => Number.isFinite(bar?.time) && Number.isFinite(new Date(bar.time * 1000).getTime()))
    .map((bar) => ({ bar, date: market.ist(bar.time * 1000).date }))
    .filter(({ date }) => date <= session)
    .sort((a, b) => a.date.localeCompare(b.date)).slice(-21);
  if (new Set(dated.map(({ date }) => date)).size !== dated.length) return null;
  const bars = dated.map(({ bar }) => bar);
  const last = bars.at(-1);
  if (bars.length !== 21 || market.ist(last.time * 1000).date !== session ||
      !bars.every((bar) => Number.isFinite(bar.close) && bar.close > 0 && Number.isFinite(bar.volume) && bar.volume > 0)) return null;
  const average = bars.slice(0, -1).reduce((sum, bar) => sum + bar.volume, 0) / 20;
  const recentAverage = bars.slice(-11, -1).reduce((sum, bar) => sum + bar.volume, 0) / 10;
  if (last.close <= bars.at(-2).close || last.volume <= Math.max(average, recentAverage)) return null;
  return { symbol: inst.tradingsymbol, exchange: inst.exchange, close: last.close, relativeVolume: last.volume / average, recentVolume: last.volume / recentAverage, changePct: 100 * (last.close / bars.at(-2).close - 1) };
}
module.exports = { volumeCandidate, globalCues, row, build, sideOf };
