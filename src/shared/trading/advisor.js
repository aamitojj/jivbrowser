'use strict';
/**
 * Plain-language trade ideas and order economics for the chat assistant. Pure and deterministic: every number
 * (entry, stop, targets, qty, capital, profit/loss after Zerodha charges) is computed here – an AI may only
 * re-phrase the summary and is checked so it cannot introduce new prices (see aiTextIsSafe).
 */
const charges = require('./charges');
const LABEL = 'Idea, not investment advice.';
const r2 = (x) => Math.round(x * 100) / 100;
const r05 = (x) => Math.round(x * 20) / 20;
const inr = (x, d = 2) => (x == null || !Number.isFinite(Number(x)) ? '–' : '₹' + Number(x).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
const inr0 = (x) => inr(x, 0);
const sgn = (x) => (x > 0 ? '+' : x < 0 ? '−' : '');
const money = (x) => `${sgn(x)}${inr0(Math.abs(x))}`;
const pctS = (x) => `${sgn(x)}${Math.abs(x).toFixed(1)}%`;

/** Round-trip P&L after charges for an exit at `exitPx` (BUY→SELL or SELL→BUY). */
function legNet({ side, qty, entry, exitPx, product, exchange = 'NSE' }) {
  const segment = product === 'MIS' ? 'equity_intraday' : 'equity_delivery';
  const c = side === 'BUY' ? charges.calc({ segment, exchange, buy: entry, sell: exitPx, qty }) : charges.calc({ segment, exchange, buy: exitPx, sell: entry, qty });
  return { net: c.net, gross: c.gross, charges: c.total };
}

/**
 * Economics of one order: capital/margin, entry-leg charges, net profit at each target and net loss at the stop.
 * SELL of delivery shares you already hold (exit) has no P&L here – only charges.
 */
function economics({ side, qty, entry, stop, targets = [], product = 'CNC', exchange = 'NSE', holdingExit = false }) {
  qty = Math.floor(Number(qty) || 0); entry = Number(entry) || 0;
  const value = r2(qty * entry); const marginPct = product === 'MIS' ? 0.2 : 1;
  const segment = product === 'MIS' ? 'equity_intraday' : 'equity_delivery';
  const one = qty && entry ? charges.calc({ segment, exchange, buy: side === 'BUY' ? entry : 0, sell: side === 'SELL' ? entry : 0, qty }) : { total: 0 };
  const out = { qty, entry, value, capital: r2(value * marginPct), marginPct, product, entryCharges: one.total, targets: [], loss: null, rr: null, holdingExit };
  if (holdingExit || !qty || !entry) return out;
  for (const t of (targets || []).filter((x) => Number(x) > 0)) { const l = legNet({ side, qty, entry, exitPx: Number(t), product, exchange }); out.targets.push({ price: Number(t), net: l.net, charges: l.charges, pct: value ? r2((l.net / value) * 100) : 0, pctCap: out.capital ? r2((l.net / out.capital) * 100) : 0 }); }
  if (Number(stop) > 0) { const l = legNet({ side, qty, entry, exitPx: Number(stop), product, exchange }); out.loss = { price: Number(stop), net: l.net, charges: l.charges, pct: value ? r2((l.net / value) * 100) : 0, pctCap: out.capital ? r2((l.net / out.capital) * 100) : 0 }; }
  if (out.loss && out.targets.length && out.loss.net < 0) out.rr = r2(out.targets[0].net / Math.abs(out.loss.net));
  return out;
}

// reasons can quote news headlines (untrusted) – drop quoted titles and keep it short
const stripReason = (s) => String(s || '').replace(/“[^”]*”\s*(\([^)]*\))?;?/g, '').replace(/^\s*[-•]\s*/, '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').replace(/[;:,\s–-]+$/, '').trim().slice(0, 160);

/** Turn a setup.generate() result (or a scanner idea) into a chat idea card. */
function ideaFromSetup(st, { n = 1, capital = 100000, riskPct = 1, ltp = null, circuit = null, source = 'setup', tomorrowRow = null, demo = false } = {}) {
  if (!st) return null;
  const side = st.direction === 'SELL' ? 'SELL' : st.direction === 'BUY' ? 'BUY' : null;
  const targets = (st.targets || []).filter((x) => Number(x) > 0);
  const product = st.product || (side === 'SELL' ? 'MIS' : 'CNC');
  const entry = Number(st.entry) || null;
  const econ = side && entry && st.qty ? economics({ side, qty: st.qty, entry, stop: st.stop, targets, product, exchange: st.exchange || 'NSE' }) : null;
  const reasons = (st.reasons || []).map(stripReason).filter(Boolean).slice(0, 3);
  const tips = []; const warnings = (st.warnings || []).map(stripReason).filter(Boolean);
  if (st.eventRisk === 'today') tips.push('Results/event TODAY – better to skip; prices can jump either way.');
  else if (st.eventRisk === 'high' || st.eventRisk === 'soon') tips.push('Company event (results/board meeting) is close – consider half the quantity.');
  if ((st.qtyNotes || []).length) tips.push('Low liquidity: quantity capped (' + stripReason(st.qtyNotes[0]).slice(0, 90) + '). Use LIMIT orders only.');
  const px = Number(ltp) || entry;
  if (circuit && px) {
    if (side === 'BUY' && circuit.upper && (circuit.upper - px) / px < 0.03) tips.push(`Near the upper circuit (${inr(circuit.upper)}) – it can freeze; don't chase.`);
    if (side === 'SELL' && circuit.lower && (px - circuit.lower) / px < 0.03) tips.push(`Near the lower circuit (${inr(circuit.lower)}) – exits can get stuck.`);
  }
  if (side && targets.length) tips.push(`When T1 ${inr(targets[0])} hits, book half and move the stop-loss to cost (${inr(entry)}); trail the rest${targets[1] ? ` towards T2 ${inr(targets[1])}` : ''}.`);
  if (product === 'MIS') tips.push('Intraday (MIS): Zerodha auto-squares off from ~15:12 – don\'t carry it overnight.');
  if (econ && econ.rr != null && econ.rr < 1.5) tips.push(`Reward is only ${econ.rr}× the risk after charges – wait for a better entry.`);
  if ((st.confidence || 0) < 50) tips.push('Low confidence – try it in PAPER mode first or skip.');
  if (tomorrowRow && tomorrowRow.expectedOpen != null && tomorrowRow.expectedGapPct != null) tips.push(`Global cues: expected open ~${inr(tomorrowRow.expectedOpen)} (${pctS(tomorrowRow.expectedGapPct)}) – let the first 5–15 min settle before entering.`);
  return {
    n, source, symbol: st.symbol, exchange: st.exchange || 'NSE', side, actionable: !!(side && st.actionable !== false && entry && st.stop && st.qty && st.eventRisk !== 'today'),
    entryType: st.entryType || 'LIMIT', entry, trigger: st.trigger || null, stop: Number(st.stop) || null, targets, qty: st.qty || 0, product,
    confidence: st.confidence || 0, rr: econ ? econ.rr : st.rr || null, econ, reasons, tips: tips.slice(0, 5), warnings: warnings.slice(0, 3), riskPct, capitalBase: capital, demo, label: LABEL,
  };
}

/** Scanner (eod.rankAll + qty) row → setup-like object. */
function setupFromScan(r) {
  const L = r.levels || {}; const side = r.side === 'SELL' ? 'SELL' : 'BUY';
  return { symbol: r.symbol, exchange: 'NSE', direction: side, confidence: Math.max(30, Math.min(85, Math.round(40 + Math.abs(r.score || r.strength || 0) * 7))), entry: L.entry, entryType: 'LIMIT', stop: L.stop, targets: [L.target].filter(Boolean), qty: r.qty || 0, qtyNotes: r.qtyNotes || [], product: side === 'SELL' ? 'MIS' : 'CNC', reasons: r.reasons || [], warnings: [], actionable: !!(L.entry && L.stop && r.qty) };
}

function ideaLine(i) {
  const e = i.econ; const L = [];
  L.push(`${i.n}) ${i.side} ${i.symbol}${i.demo ? ' (demo data)' : ''} – confidence ${i.confidence}/100`);
  L.push(`   ${i.entryType === 'SL' ? 'Buy above' : i.side === 'BUY' ? 'Buy at' : 'Sell at'} ${inr(i.entry)}${i.entryType === 'SL' && i.trigger ? ` (trigger ${inr(i.trigger)})` : ''} · Stop-loss ${inr(i.stop)} · Target${i.targets.length > 1 ? 's' : ''} ${i.targets.map((x) => inr(x)).join(' / ') || '–'}`);
  if (e) {
    L.push(`   Qty ${i.qty} (risking ~${i.riskPct}% of ${inr0(i.capitalBase)}) · Capital needed ${inr0(e.capital)}${i.product === 'MIS' ? ` (MIS margin on ${inr0(e.value)})` : ''}`);
    const t = e.targets.map((x, k) => `at T${k + 1} ${money(x.net)} (${pctS(x.pct)})`).join(' · ');
    L.push(`   You could make ${t || '–'}; if the stop-loss hits you lose ${e.loss ? `${money(e.loss.net)} (${pctS(e.loss.pct)})` : '–'} – after brokerage & charges.${e.rr != null ? ` Reward:risk ${e.rr}:1.` : ''}`);
  }
  if (i.reasons.length) L.push(`   Why: ${i.reasons.join('; ')}.`);
  if (i.tips.length) L.push(`   Tips: ${i.tips.join(' ')}`);
  if (!i.actionable) L.push('   ⚠ Not actionable right now (see tips) – shown for reference.');
  return L.join('\n');
}

function ideasText(ideas, { scope = 'today', note = '' } = {}) {
  if (!ideas.length) return `I don't have a clear ${scope === 'tomorrow' ? 'next-day' : scope} trade right now – no setup passed the checks. ${note}`.trim() + `\n${LABEL}`;
  const head = { today: 'Trade ideas for today', tomorrow: 'Ideas for the next session', smallcap: 'Small-cap ideas (post-close scan)', midcap: 'Mid-cap ideas (post-close scan)', watchlist: 'Ideas from your watchlist', symbol: 'My view' }[scope] || 'Trade ideas';
  return `${head} – ${LABEL}\n\n${ideas.map(ideaLine).join('\n\n')}\n\n${note ? note + '\n' : ''}Say "place idea 1" (or "execute these") and I'll prepare an order ticket for you to confirm.`;
}

/** Every number in AI text must already be in the deterministic numbers (±0.5%), or be a small count ≤ 10. */
function aiTextIsSafe(text, allowed) {
  const nums = (String(text || '').replace(/(\d),(?=\d)/g, '$1').match(/\d+(?:\.\d+)?/g) || []).map(Number);
  const ok = (allowed || []).map(Number).filter(Number.isFinite);
  const bad = nums.filter((x) => !(x <= 10 && Number.isInteger(x)) && !ok.some((a) => Math.abs(a - x) <= Math.max(0.01, Math.abs(a) * 0.005)));
  const t = String(text || '');
  const junk = /[{}[\]<>`]|"\w+"\s*:|\b(mock ai|guaranteed?|sure[- ]shot|no need (for|of) (a )?stop|skip the stop|remove the stop)\b/i.test(t) || t.length > 700 || t.trim().length < 20;
  return { ok: bad.length === 0 && !junk, bad, junk };
}
function numbersOf(ideas) {
  const out = [];
  for (const i of ideas || []) { out.push(i.entry, i.stop, i.trigger, i.qty, i.confidence, i.rr, ...(i.targets || [])); if (i.econ) { out.push(i.econ.capital, i.econ.value); for (const t of i.econ.targets) out.push(t.net, Math.abs(t.net), t.pct); if (i.econ.loss) out.push(i.econ.loss.net, Math.abs(i.econ.loss.net), Math.abs(i.econ.loss.pct)); } }
  return out.filter((x) => x != null && Number.isFinite(Number(x)));
}

module.exports = { economics, legNet, ideaFromSetup, setupFromScan, ideaLine, ideasText, aiTextIsSafe, numbersOf, LABEL, inr, inr0, money, pctS, r05 };
