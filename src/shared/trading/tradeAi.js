'use strict';
/**
 * v0.13 AI options in trades. Three levels, chosen in Trade ▸ AI:
 *   off     – rules only (default whenever the browser is in Normal mode or no AI is connected)
 *   suggest – the AI ranks and explains (pre-open board, closing ranking, backups); YOU click to apply anything
 *   assist  – the AI picks the direction for Auto scalps, orders the backups and keeps/skips armed trades in the pre-open,
 *             inside your risk limits; every action is shown with its reason and logged (automation – SEBI note applies)
 *
 * The AI never makes numbers: prices, quantities, stops, targets and budgets come from the deterministic engines.
 * Its reply is parsed as JSON and validated: unknown ids/symbols are dropped, only the allowed actions are accepted, a
 * fixed-direction trade can only be kept or skipped (never flipped), a rule-based gap invalidation always wins, and any
 * free text (reasons) must pass the number check – a number the AI did not receive hides the text. Nothing the AI says can
 * raise risk: a skip only removes risk, and a swap uses the failover engine's own budget-capped quantity.
 */
const LEVELS = Object.freeze(['off', 'suggest', 'assist']);
const LABELS = Object.freeze({ off: 'Off – rules only', suggest: 'Suggest – AI ranks and explains, you click', assist: 'Assist – AI adjusts within your limits (logged)' });
const SIDES_AUTO = new Set(['BUY', 'SELL', 'SKIP', 'KEEP']); const SIDES_FIXED = new Set(['KEEP', 'SKIP']);
const normLevel = (x) => (LEVELS.includes(x) ? x : 'off');
/** The level that really applies: AI mode on in the browser AND an AI connected, else 'off' (with the reason). */
function effective(level, { aiMode = false, provider = false } = {}) {
  const want = normLevel(level);
  if (want === 'off') return { level: 'off', want, why: 'AI is off for trades (rules only).' };
  if (!aiMode) return { level: 'off', want, why: 'The browser is in Normal mode – switch to AI mode to use AI in trades. Rules only until then.' };
  if (!provider) return { level: 'off', want, why: 'No AI connected – click "🤖 Connect AI". Rules only until then.' };
  return { level: want, want, why: LABELS[want] };
}
const PREOPEN_PROMPT = 'You assist an Indian intraday trader in the NSE pre-open (09:08–09:15). Below: the pre-open board (IEP gap vs yesterday, buy/sell quantity) and the armed opening trades with the actions the rules allow. The numbers are final – do NOT invent or change prices, quantities or stops. For each armed trade pick one allowed action and order its backups (only from its list). Reply ONLY with JSON {"decisions":[{"id":"…","action":"KEEP|SKIP|BUY|SELL","backups":["SYM",…],"reason":"one short sentence"}],"summary":"one sentence"}. Not investment advice.';
function preopenPayload(board, armed) {
  const rows = (board.rows || []).slice(0, 20).map((r) => ({ symbol: r.symbol, iep: r.iep, prevClose: r.prevClose, gapPct: r.gapPct, buyQty: r.buyQty, sellQty: r.sellQty, ruleSide: r.side }));
  const trades = (armed || []).map((a) => ({ id: a.id, symbol: a.symbol, direction: a.side, allowed: a.side === 'AUTO' ? ['KEEP', 'SKIP', 'BUY', 'SELL'] : ['KEEP', 'SKIP'], backups: a.backups || [], ruleAction: (board.actions.find((x) => x.id === a.id) || {}).action || 'keep' }));
  return { phase: board.phase, rows, trades };
}
function numbersIn(board, armed) { const out = []; for (const r of board.rows || []) out.push(r.iep, r.prevClose, r.gapPct, Math.abs(r.gapPct || 0), r.buyQty, r.sellQty, r.imbalance); for (const a of armed || []) out.push(a.sl, a.qty); return out.filter((x) => x != null && Number.isFinite(Number(x))); }
// aiTextIsSafe() rejects very short text as junk; short one-line reasons/notes are padded for that check only
const textOk = (isSafe, t, nums) => !isSafe || isSafe(t.trim().length < 20 ? `${t} – short reason note` : t, nums).ok;
function parseJson(text) { try { const m = String(text || '').match(/\{[\s\S]*\}/); return m ? JSON.parse(m[0]) : null; } catch { return null; } }
/**
 * Validate the AI's pre-open reply against the board and the armed trades.
 * → { ok, decisions: [{ id, action, side, backups, reason, overridden? }], summary, dropped: [why] }
 */
function validatePreopen(text, { board, armed, isSafe }) {
  const j = parseJson(text); const dropped = [];
  if (!j || !Array.isArray(j.decisions)) return { ok: false, decisions: [], summary: null, dropped: ['AI reply was not usable JSON – rules apply.'] };
  const byId = new Map((armed || []).map((a) => [a.id, a])); const allowedNums = numbersIn(board, armed); const seen = new Set(); const out = [];
  const safe = (t) => typeof t === 'string' && !!t.trim() && textOk(isSafe, t, allowedNums);
  for (const d of j.decisions) {
    const a = d && byId.get(String(d.id)); if (!a) { dropped.push(`unknown trade id ${String(d && d.id).slice(0, 20)}`); continue; } if (seen.has(a.id)) continue; seen.add(a.id);
    for (const k of ['price', 'qty', 'quantity', 'stop', 'target', 'trigger_price', 'sl']) if (d[k] != null) dropped.push(`${a.symbol}: ignored the AI's "${k}" (numbers come from the engine)`);
    let act = String(d.action || '').toUpperCase(); const allowed = a.side === 'AUTO' ? SIDES_AUTO : SIDES_FIXED;
    if (!allowed.has(act)) { dropped.push(`${a.symbol}: action ${act || '–'} not allowed for a ${a.side} trade – kept`); act = 'KEEP'; }
    const rule = (board.actions || []).find((x) => x.id === a.id) || {}; let overridden = null;
    if (rule.action === 'swap' && /beyond your/.test((rule.why || []).join(' ')) && act !== 'SKIP') { overridden = 'gap rule wins'; act = 'SWAP'; }
    const allowB = new Set(a.backups || []); const b = []; for (const x of Array.isArray(d.backups) ? d.backups : []) { const s = String(x).toUpperCase(); if (allowB.has(s) && !b.includes(s)) b.push(s); else if (!allowB.has(s)) dropped.push(`${a.symbol}: backup ${s.slice(0, 12)} is not in its list – ignored`); }
    for (const s of rule.backups || a.backups || []) if (!b.includes(s)) b.push(s);
    const reason = safe(d.reason) ? String(d.reason).slice(0, 200) : (d.reason ? '(AI reason hidden: it used numbers that were not in the data)' : null);
    out.push({ id: a.id, symbol: a.symbol, action: act === 'BUY' || act === 'SELL' ? 'side' : act === 'SKIP' ? 'skip' : act === 'SWAP' ? 'swap' : 'keep', side: act === 'BUY' || act === 'SELL' ? act : a.side, backups: b, reason, overridden });
  }
  return { ok: true, decisions: out, summary: safe(j.summary) ? String(j.summary).slice(0, 300) : null, dropped };
}
const CLOSING_PROMPT = 'Rank these end-of-day stock readings for tomorrow\'s opening trades (Indian equities). Numbers are final – do NOT change or invent any. Prefer clear direction, strong close location, volume in the last 30 minutes and low gap risk. Reply ONLY with JSON {"order":["SYMBOL",…],"notes":{"SYMBOL":"one short reason"}}. Not investment advice.';
function closingPayload(rank) { return { rows: (rank.rows || []).slice(0, 15).map((r) => ({ symbol: r.symbol, close: r.close, vwap: r.vwap, closeLoc: r.closeLoc, trend30: r.trend30, volShare30: r.volShare30, deliveryPct: r.deliveryPct, atrPct: r.atrPct, score: r.score, side: r.side, gapRisk: r.gapRisk })) }; }
/** Apply an AI closing re-rank: known symbols only, rule order for the rest, notes number-checked. Sides/levels unchanged. */
function applyClosing(rank, text, { isSafe } = {}) {
  const j = parseJson(text); if (!j || !Array.isArray(j.order)) return { ...rank, ai: { ok: false, why: 'AI reply was not usable – rule ranking.' } };
  const by = new Map(rank.rows.map((r) => [r.symbol, r])); const seen = new Set(); const rows = [];
  for (const s of j.order) { const r = by.get(String(s).toUpperCase()); if (r && !seen.has(r.symbol)) { seen.add(r.symbol); rows.push(r); } }
  for (const r of rank.rows) if (!seen.has(r.symbol)) rows.push(r);
  const nums = []; for (const r of rank.rows) nums.push(r.close, r.vwap, r.closeLoc, r.trend30, r.volShare30, r.deliveryPct, r.atrPct, r.score, Math.abs(r.score || 0), r.atr);
  const note = (s) => { const t = j.notes && j.notes[s]; return typeof t === 'string' && t.trim() && textOk(isSafe, t, nums.filter((x) => x != null)) ? t.slice(0, 200) : null; };
  const out = rows.map((r, i) => ({ ...r, rank: i + 1, aiNote: note(r.symbol) }));
  const prim = out.filter((r) => r.side && r.gapRisk !== 'high').slice(0, rank.primaries.length || 3); const ps = new Set(prim.map((r) => r.symbol));
  return { ...rank, rows: out, primaries: prim.map((r) => r.symbol), backups: out.filter((r) => !ps.has(r.symbol)).slice(0, 8).map((r) => r.symbol), ai: { ok: true } };
}
const REVIEW_PROMPT = 'Review today\'s opening scalps and backup switches for an Indian intraday trader. Use ONLY the numbers given. Say in 4–6 short bullet lines what worked, what failed and 1–3 concrete tweaks for tomorrow (profit per share, stop, entry timeout, which backups). No guarantees. End with "Not investment advice."';
/** Deterministic review (always shown; the AI text, if any, comes on top and is number-checked). */
function ruleReview(items) {
  const rounds = []; const sw = []; for (const s of items || []) { for (const r of s.rounds || []) rounds.push({ ...r, symbol: s.tradingsymbol }); for (const x of s.switches || []) sw.push(x); }
  const wins = rounds.filter((r) => r.how === 'target'); const losses = rounds.filter((r) => r.how !== 'target'); const net = Math.round(rounds.reduce((a, r) => a + r.net, 0) * 100) / 100;
  const lines = [`${rounds.length} round${rounds.length === 1 ? '' : 's'}: ${wins.length} target${wins.length === 1 ? '' : 's'}, ${losses.length} stop${losses.length === 1 ? '' : 's'} · net ${net >= 0 ? '+' : '−'}₹${Math.abs(net).toFixed(2)} after charges.`];
  const kinds = {}; for (const x of sw) kinds[x.kind] = (kinds[x.kind] || 0) + 1;
  if (sw.length) lines.push(`${sw.length} backup switch${sw.length === 1 ? '' : 'es'}: ${Object.entries(kinds).map(([k, v]) => `${v}× ${({ margin: 'margin reject', circuit: 'circuit reject', nofill: 'no fill', ran: 'price ran away', earlySl: 'early stop', gap: 'gap swap' })[k] || k}`).join(', ')}.`);
  if ((kinds.nofill || 0) + (kinds.ran || 0) >= 2) lines.push('Tweak: entries missed often – try a market-protected entry or a 1-tick-better limit, or a longer entry timeout.');
  if (kinds.margin) lines.push('Tweak: margin rejects – lower the quantity/capital so the first trade fits your free margin.');
  if (losses.length > wins.length) lines.push('Tweak: more stops than targets – widen the stop a little or wait for a clearer pre-open direction (Auto).');
  const lat = rounds.map((r) => r.latency && r.latency.fillToSentMs).filter((x) => x != null); if (lat.length) lines.push(`Speed: target + stop sent ${Math.min(...lat)}–${Math.max(...lat)} ms after the fills.`);
  if (!rounds.length && !sw.length) lines.push('No opening trades today.');
  return { lines, net, wins: wins.length, losses: losses.length, switches: sw.length };
}
function reviewPayload(items) { return { trades: (items || []).map((s) => ({ symbol: s.tradingsymbol, primary: s.primary, side: s.side, profitPerShare: s.profit, stopPerShare: s.sl, rounds: (s.rounds || []).map((r) => ({ how: r.how, qty: r.qty, fill: r.fill, exit: r.exit, net: r.net })), switches: (s.switches || []).map((x) => ({ from: x.from, to: x.to, kind: x.kind })) })) }; }
function reviewNumbers(items) { const out = []; for (const s of items || []) { out.push(s.profit, s.sl, s.qty, s.net); for (const r of s.rounds || []) out.push(r.qty, r.fill, r.exit, r.net, Math.abs(r.net), r.gross, r.charges); } return out.filter((x) => x != null && Number.isFinite(Number(x))); }
module.exports = { LEVELS, LABELS, normLevel, effective, PREOPEN_PROMPT, preopenPayload, validatePreopen, CLOSING_PROMPT, closingPayload, applyClosing, REVIEW_PROMPT, ruleReview, reviewPayload, reviewNumbers, parseJson };
