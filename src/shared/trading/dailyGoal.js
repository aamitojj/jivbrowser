'use strict';
/**
 * Daily Goal mode – pure maths + state machines (no I/O). The main process (src/main/trading/goal.js) feeds
 * setups, ticks, clock and plan states in and executes the returned actions through the normal planner,
 * RiskGuard, rate limits, kill switch and audit log.
 *
 *  feasibility()  – plain-language check of the goal vs capital, R:R and charges (breakeven win rate etc.)
 *  sizePlan()     – pick ≤ N setups and size them so Σ target-profit (after charges) ≈ goal while
 *                   Σ stop-loss (after charges) ≤ max daily loss. Never exceeds risk – sizes down and says so.
 *  checkApproval()– binds ONE user approval to one exact plan (id + hash + nonce + mode + TTL + price drift).
 *  GoalRun        – the day's state machine: entries only from the approved plan, 14:30 no-new-entry cut-off,
 *                   15:15 MIS square-off, goal lock (net ≥ target) and loss lock (net ≤ −max loss).
 *  streak()       – Practice-streak statistics from day records.
 *  backtest()     – replay the same strategy on daily candles (no look-ahead, pessimistic intrabar order).
 */
const { legNet } = require('./advisor');
const setupLib = require('./setup');
const market = require('./market');

const r2 = (x) => Math.round(x * 100) / 100;
const r05 = (x) => Math.round(x * 20) / 20;
const n0 = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const inr0 = (x) => '₹' + Math.round(Number(x) || 0).toLocaleString('en-IN');
const UNIVERSES = { smallcap250: 'Nifty Smallcap 250', midcap150: 'Nifty Midcap 150', watchlist: 'My watchlist' };
const DEFAULTS = { target: 1000, maxLoss: 500, capital: 100000, maxTrades: 3, universe: 'smallcap250', product: 'MIS', lockLoss: true, autoBuild: true };
const CUTOFF_MIN = 14 * 60 + 30; // no new entries after 14:30 IST
const SQUARE_MIN = 15 * 60 + 15; // Jiv squares MIS off at 15:15 (Zerodha's own auto square-off starts ~15:12–15:25)
const OPEN_MIN = 9 * 60 + 15;
const MORNING = [9 * 60 + 8, 9 * 60 + 14]; // build the morning plan after the pre-open order match (09:08)
const APPROVAL_TTL = 15 * 60e3;
const DRIFT_PCT = 1.5;
const LIVE_EXTRA_PHRASE = 'I ACCEPT DAILY GOAL RISK';
const MIN_PAPER_DAYS = 20;
const marginPct = (product) => (product === 'MIS' ? 0.2 : 1);

/** Validate + normalise the setup card. Returns {settings, errs, warns}. */
function normalise(inp = {}) {
  const s = { ...DEFAULTS, ...inp };
  s.target = r2(n0(s.target)); s.maxLoss = r2(n0(s.maxLoss)); s.capital = r2(n0(s.capital)); s.maxTrades = Math.floor(n0(s.maxTrades));
  s.product = s.product === 'CNC' ? 'CNC' : 'MIS'; if (!UNIVERSES[s.universe]) s.universe = 'smallcap250'; s.lockLoss = s.lockLoss !== false; s.autoBuild = s.autoBuild !== false;
  const errs = [];
  if (!(s.target > 0)) errs.push('Set a daily target above ₹0.');
  if (!(s.maxLoss > 0)) errs.push('Set a max daily loss above ₹0.');
  if (s.maxLoss > s.target) errs.push('Max daily loss must be less than or equal to the daily target.');
  if (!(s.capital >= 1000)) errs.push('Capital to use must be at least ₹1,000.');
  if (!(s.maxTrades >= 1 && s.maxTrades <= 10)) errs.push('Max trades must be between 1 and 10.');
  return { settings: s, errs };
}

/**
 * Plain-language feasibility. rr = reward:risk of a winning trade after charges (plan: ½ at T1 = 1R, ½ at T2 = 2R → 1.5).
 * W = net ₹ per winning trade, L = net ₹ per losing trade. Breakeven win rate = L / (W + L).
 * Win rate to AVERAGE the target every day = (target/N + L) / (W + L).
 */
function feasibility(inp = {}, { rr = 1.5, historyWinRate = null, maxOrderValue = 25000 } = {}) {
  const { settings: s, errs } = normalise(inp);
  const n = Math.max(1, s.maxTrades); const pct = s.capital > 0 ? (s.target / s.capital) * 100 : Infinity;
  const value = Math.min(s.capital / n / marginPct(s.product), maxOrderValue || Infinity); // per-trade position value
  const W = s.target / n; // each trade is sized to bring ~target/N at its targets
  const L = W / Math.max(0.1, rr); // ...and loses ~W/rr at its stop
  const riskNeeded = s.target / Math.max(0.1, rr); const reachable = Math.min(s.target, s.maxLoss * rr);
  const seg = s.product === 'MIS' ? 'equity_intraday' : 'equity_delivery';
  const ch = value > 0 ? require('./charges').calc({ segment: seg, buy: value, sell: value * (1 + (W / value || 0)), qty: 1 }).total : 0;
  const movePct = value > 0 ? ((W + ch) / value) * 100 : null; // favourable move each trade needs (gross)
  const breakeven = r2((L / (W + L)) * 100);
  const needAvg = r2(((s.target / n + L) / (W + L)) * 100);
  const pAll = (p) => r2(Math.pow(p, n) * 100);
  const lines = []; const warns = [];
  lines.push(`Your goal is ${inr0(s.target)} a day = ${pct.toFixed(2)}% of ${inr0(s.capital)} per day (about ${(pct * 21).toFixed(1)}% a month if it worked every day).`);
  lines.push(`With ${n} trade${n > 1 ? 's' : ''}, each trade must net ~${inr0(W)} after charges (~${movePct != null ? movePct.toFixed(2) : '–'}% move on ~${inr0(value)} of stock) and risks ~${inr0(L)} at its stop-loss.`);
  lines.push(`Breakeven win rate (after charges) at this reward:risk ≈ ${breakeven}%. To AVERAGE ${inr0(s.target)} every day you would need ${needAvg >= 100 ? 'every single trade to win (100%) – not realistic' : needAvg + '% of trades to win'}.`);
  lines.push(`Even at a good 50% win rate, all ${n} trades hit target on only ~${pAll(0.5)}% of days; at 40% on ~${pAll(0.4)}%. Treat ${inr0(s.target)} as a ceiling, not a promise.`);
  if (historyWinRate != null) lines.push(`Your practice win rate so far: ${r2(historyWinRate)}%${historyWinRate < breakeven ? ' – below breakeven, keep practising in PAPER.' : '.'}`);
  if (pct > 0.5) warns.push(`Target is ${pct.toFixed(2)}% of capital per day – above 0.5%/day is very aggressive (that is >100%/year). Expect many loss days; consider a smaller target or more capital.`);
  if (riskNeeded > s.maxLoss + 0.5) warns.push(`At reward:risk ${rr} the ${inr0(s.target)} target needs ~${inr0(riskNeeded)} of total stop-loss risk, but your max loss is ${inr0(s.maxLoss)} – Jiv will size to your risk and aim ~${inr0(reachable)} instead.`);
  if (s.maxLoss > s.target * 0.75) warns.push(`Max loss ${inr0(s.maxLoss)} is close to the target – one bad day can wipe out more than one good day.`);
  if (movePct != null && movePct > 3) warns.push(`Each trade needs a ${movePct.toFixed(1)}% move – large for one day; position sizes are capped by your risk limits.`);
  return { ok: !errs.length, errs, warns, lines, pctOfCapital: r2(pct), perTradeNet: r2(W), perTradeRisk: r2(L), perTradeValue: r2(value), estCharges: r2(ch), movePct: movePct != null ? r2(movePct) : null, breakevenWinRate: breakeven, winRateToAverageTarget: Math.min(100, needAvg), rr, riskNeeded: r2(riskNeeded), reachable: r2(reachable), settings: s, label: 'Plain maths, not advice. Past results do not guarantee future returns.' };
}

/** Net ₹ of the two legs at their targets and the full quantity at the stop (after Zerodha charges). */
function tradeEcon(t, qty, product) {
  const a = qty >= 2 ? Math.floor(qty / 2) : qty; const b = qty - a; const [t1, t2] = t.targets;
  const side = t.side; const entry = t.entry;
  const atT1 = a ? legNet({ side, qty: a, entry, exitPx: t1, product }).net : 0;
  const atT2 = b ? legNet({ side, qty: b, entry, exitPx: t2 || t1, product }).net : 0;
  const stop = legNet({ side, qty, entry, exitPx: t.stop, product });
  const value = r2(qty * entry);
  return { qty, legA: a, legB: b, netAtT1: r2(atT1), netAtTarget: r2(atT1 + atT2), netAtStop: r2(stop.net), chargesAtStop: stop.charges, value, capital: r2(value * marginPct(product)) };
}

/** Candidate filters (event radar, risk badge, liquidity, actionable). Returns {ok, why}. */
function screen(c, { product }) {
  if (!c || !['BUY', 'SELL'].includes(c.side)) return { ok: false, why: 'no clear direction' };
  if (c.side === 'SELL' && product !== 'MIS') return { ok: false, why: 'short selling needs MIS (intraday)' };
  if (c.eventToday || c.eventRisk === 'today') return { ok: false, why: 'results/board event today (event radar)' };
  if (c.riskLevel === 'extreme' || c.riskLevel === 'high') return { ok: false, why: `risk badge ${c.riskLevel}` };
  if (c.illiquid || c.filtered) return { ok: false, why: 'fails liquidity/ASM filters' };
  if (!(c.entry > 0 && c.stop > 0 && (c.targets || []).length)) return { ok: false, why: 'incomplete levels' };
  if (c.actionable === false) return { ok: false, why: 'setup not actionable' };
  return { ok: true };
}

/**
 * Size the plan. candidates: [{symbol, exchange, side, entry, entryType, trigger, stop, targets:[t1,t2], confidence, reasons,...}]
 * Σ netAtStop ≤ maxLoss is a HARD constraint; Σ netAtTarget ≈ target is the aim (never sized above what risk allows).
 */
function sizePlan(candidates, inp = {}, { maxOrderValue = 25000, maxQty = 0 } = {}) {
  const { settings: s, errs } = normalise(inp); if (errs.length) return { ok: false, errs, trades: [], skipped: [], messages: errs, settings: s };
  const skipped = []; const pool = [];
  for (const c of candidates || []) { const k = screen(c, s); if (k.ok) pool.push(c); else skipped.push({ symbol: c && c.symbol, why: k.why }); }
  pool.sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
  const seen = new Set(); const picked = [];
  for (const c of pool) { if (seen.has(c.symbol)) continue; seen.add(c.symbol); picked.push(c); if (picked.length >= s.maxTrades) break; }
  const messages = [];
  if (!picked.length) return { ok: false, errs: [], trades: [], skipped, messages: ['No setup passed the filters today – no trade is also a position. Try the watchlist universe or wait for tomorrow.'], settings: s, totals: { target: 0, stop: 0, capital: 0 } };
  const n = picked.length; const budget = s.maxLoss / n; const capEach = s.capital / n;
  // per-trade max quantity: risk budget (net of charges), capital share, RiskGuard max order value / qty
  const qmax = picked.map((c) => {
    const per = Math.abs(c.entry - c.stop); if (!(per > 0)) return 0;
    let q = Math.floor(budget / per);
    const capQ = Math.floor(Math.min(capEach / marginPct(s.product), maxOrderValue || Infinity) / c.entry); q = Math.min(q, capQ); if (maxQty) q = Math.min(q, maxQty); if (c.maxQty > 0) q = Math.min(q, Math.floor(c.maxQty));
    while (q > 0 && Math.abs(tradeEcon(c, q, s.product).netAtStop) > budget) q--;
    return Math.max(0, q);
  });
  const build = (f) => picked.map((c, i) => (qmax[i] ? Math.max(1, Math.floor(qmax[i] * f)) : 0));
  const total = (qs) => qs.reduce((a, q, i) => a + (q ? tradeEcon(picked[i], q, s.product).netAtTarget : 0), 0);
  let qs = build(1); const best = total(qs); let feasible = best >= s.target;
  if (feasible) { let lo = 0; let hi = 1; for (let k = 0; k < 30; k++) { const mid = (lo + hi) / 2; if (total(build(mid)) >= s.target) hi = mid; else lo = mid; } qs = build(hi); }
  const trades = []; let tT = 0; let tS = 0; let tC = 0;
  picked.forEach((c, i) => {
    const q = qs[i]; if (!q) { skipped.push({ symbol: c.symbol, why: 'quantity is 0 within your risk/capital limits' }); return; }
    const e = tradeEcon(c, q, s.product); tT += e.netAtTarget; tS += Math.abs(e.netAtStop); tC += e.capital;
    trades.push({ n: trades.length + 1, symbol: c.symbol, exchange: c.exchange || 'NSE', instrument_token: c.instrument_token, side: c.side, product: s.product, entryType: c.entryType || 'LIMIT', trigger: c.trigger || null, entry: c.entry, stop: c.stop, t1: c.targets[0], t2: c.targets[1] || c.targets[0], confidence: c.confidence || 0, reasons: (c.reasons || []).slice(0, 3), warnings: (c.warnings || []).slice(0, 2), riskLevel: c.riskLevel || null, ...e });
  });
  // safety: integer rounding can never push Σ stop above max loss (each trade ≤ budget) – assert anyway
  if (tS > s.maxLoss + 0.01) { trades.length = 0; messages.push('Sizing error: risk would exceed the max loss – nothing planned.'); }
  if (!trades.length) return { ok: false, errs: [], trades, skipped, messages: messages.length ? messages : ['Every setup sized to 0 within your limits.'], settings: s, totals: { target: 0, stop: 0, capital: 0 } };
  if (!feasible) messages.push(`Not possible within your limits: at max loss ${inr0(s.maxLoss)} (and capital/order-value caps) these ${trades.length} setup${trades.length > 1 ? 's' : ''} can make at most ~${inr0(tT)} at their targets – below your ${inr0(s.target)} goal. Jiv sized to your RISK, not to the goal. Raise capital or accept a smaller target; never widen the loss limit to chase it.`);
  else messages.push(`Sized so the targets add up to ~${inr0(tT)} after charges while all stop-losses together risk ${inr0(tS)} (limit ${inr0(s.maxLoss)}).`);
  if (trades.length < s.maxTrades) messages.push(`Only ${trades.length} of ${s.maxTrades} slots filled – the rest of the candidates failed the filters.`);
  return { ok: true, feasible, trades, skipped, messages, settings: s, totals: { target: r2(tT), stop: r2(tS), capital: r2(tC), trades: trades.length } };
}

/** Stable hash of exactly what the user approves. */
function planHash(plan) {
  const core = JSON.stringify({ id: plan.id, date: plan.date, mode: plan.mode, s: plan.settings && [plan.settings.target, plan.settings.maxLoss, plan.settings.product], t: (plan.trades || []).map((t) => [t.symbol, t.side, t.qty, t.entry, t.trigger, t.stop, t.t1, t.t2]) });
  let h = 2166136261; for (let i = 0; i < core.length; i++) { h ^= core.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/**
 * One approval → one plan. req = {planId, hash, nonce, origin, userInput, isTrusted, mode}. Codes:
 * not_user (AI/agent/untrusted), no_input (no recent real input), no_plan, stale (plan changed / replaced),
 * nonce, expired, used, mode, day, drift (prices moved > DRIFT_PCT since the plan was built).
 */
function checkApproval(plan, req = {}, { now, mode, ttlMs = APPROVAL_TTL, ltpOf = null, driftPct = DRIFT_PCT } = {}) {
  const no = (code, reason) => ({ ok: false, code, reason });
  if (req.origin !== 'user' || req.isTrusted !== true) return no('not_user', 'Only you can approve the plan – with a real click. The AI can only propose.');
  if (!req.userInput) return no('no_input', 'No recent real click/key press was seen in the Trading window.');
  if (!plan || !plan.trades || !plan.trades.length) return no('no_plan', 'There is no plan to approve – build one first.');
  if (req.planId !== plan.id || req.hash !== planHash(plan)) return no('stale', 'This plan changed after you looked at it – review the new plan and approve again.');
  if (plan.approvedAt) return no('used', 'This plan was already approved – a new setup needs a new plan and a new approval.');
  if (!plan.nonce || req.nonce !== plan.nonce) return no('nonce', 'Approval token mismatch – rebuild the plan.');
  if (now - plan.builtAt > ttlMs) return no('expired', `This plan is older than ${Math.round(ttlMs / 60000)} min – rebuild it so prices are fresh.`);
  if ((mode || plan.mode) !== plan.mode) return no('mode', 'Trading mode changed since the plan was built – rebuild it.');
  if (market.ist(now).date !== plan.date) return no('day', 'This plan was for another day – rebuild it.');
  if (ltpOf) for (const t of plan.trades) { const l = Number(ltpOf(t)); const ref = Number(t.trigger || t.entry); if (l > 0 && ref > 0 && (Math.abs(l - ref) / ref) * 100 > driftPct + (t.planLtp ? (Math.abs(t.planLtp - ref) / ref) * 100 : 0)) return no('drift', `${t.symbol} moved too far from the planned entry (₹${l} vs ₹${ref}) – rebuild the plan.`); }
  return { ok: true };
}

/** Net P&L of goal legs after charges. leg = {side, product, qty(filled), entry(fill), exit?:{qty, price}}; ltp(sym) for open qty. */
function pnl(legs, ltp = () => null) {
  let realised = 0; let mtm = 0;
  for (const g of legs || []) {
    const q = n0(g.qty); if (!q || !(g.entry > 0)) continue;
    const xq = Math.min(q, n0(g.exitQty)); if (xq) realised += legNet({ side: g.side, qty: xq, entry: g.entry, exitPx: g.exitPrice, product: g.product }).net;
    const oq = q - xq; const l = Number(ltp(g.symbol, g)); if (oq && l > 0) mtm += legNet({ side: g.side, qty: oq, entry: g.entry, exitPx: l, product: g.product }).net;
  }
  return { realised: r2(realised), mtm: r2(mtm), net: r2(realised + mtm) };
}

/**
 * The day's state machine. States: running → goal_hit | loss_hit | squared_off | done | stopped.
 * Entries are only allowed for approved legs, once each, before 14:30, while running.
 */
class GoalRun {
  constructor(plan, { now = () => Date.now(), saved = null } = {}) {
    this.now = now; this.plan = plan;
    const legs = []; for (const t of plan.trades) { if (t.legA) legs.push({ key: `${t.n}A`, n: t.n, symbol: t.symbol, side: t.side, qty: t.legA, target: t.t1, role: 'T1' }); if (t.legB) legs.push({ key: `${t.n}B`, n: t.n, symbol: t.symbol, side: t.side, qty: t.legB, target: t.t2, role: 'T2' }); }
    Object.assign(this, { state: 'running', legs, entered: {}, flags: {}, reason: null, endedAt: null, peak: 0, trough: 0, events: [] }, saved || {});
    if (saved && saved.legs) this.legs = saved.legs;
  }
  log(msg) { this.events.push({ t: this.now(), msg }); if (this.events.length > 200) this.events.shift(); }
  /** RiskGuard pre-hook: may this NEW (non-exit) order go out? */
  allowEntry(o) {
    const sym = o.tradingsymbol; const side = o.transaction_type; const q = n0(o.quantity);
    if (this.state !== 'running') return { ok: false, code: 'goal_state', reason: `Daily Goal is ${this.state.replace('_', ' ')} – no new entries today.` };
    const m = market.ist(this.now()).min; if (m >= CUTOFF_MIN) return { ok: false, code: 'goal_cutoff', reason: 'Daily Goal: no new entries after 14:30.' };
    const leg = this.legs.find((l) => l.symbol === sym && l.side === side && !this.entered[l.key] && l.qty >= q && (o.legKey ? l.key === o.legKey : true));
    if (!leg) return { ok: false, code: 'goal_not_in_plan', reason: `Daily Goal: ${side} ${q} ${sym} is not in the approved plan – a new setup needs a new approval.` };
    return { ok: true, leg: leg.key };
  }
  /** Called only after the broker/paper accepted the entry – each leg can be entered once. */
  markEntered(key) { if (key && !this.entered[key]) { this.entered[key] = this.now(); this.log(`entry sent for leg ${key}`); } }
  /**
   * Evaluate once per tick/second. ctx = {net, openCount, pendingCount, allDone}. Returns actions:
   * {op:'cutoff'} cancel unfilled entries · {op:'squareoff'} exit MIS · {op:'exitAll', reason} · {op:'lock', reason} · {op:'end', state}
   */
  evaluate({ net = 0, allDone = false } = {}) {
    if (this.state !== 'running') return [];
    const out = []; const p = this.plan; const s = p.settings; const m = market.ist(this.now()).min;
    this.peak = Math.max(this.peak, net); this.trough = Math.min(this.trough, net);
    if (net >= s.target) { this.end('goal_hit', `Goal reached: net ${inr0(net)} ≥ ${inr0(s.target)} after charges – exited and stopped for today.`); out.push({ op: 'exitAll', reason: 'goal' }, { op: 'end', state: this.state }); return out; }
    if (net <= -s.maxLoss) { this.end('loss_hit', `Loss limit hit: net ${inr0(net)} ≤ −${inr0(s.maxLoss)} – exited${s.lockLoss ? ' and Discipline Lock ON until the next session' : ''}.`); out.push({ op: 'exitAll', reason: 'loss' }); if (s.lockLoss) out.push({ op: 'lock', reason: `Daily Goal loss limit ₹${s.maxLoss} hit (net ₹${r2(net)})` }); out.push({ op: 'end', state: this.state }); return out; }
    if (m >= CUTOFF_MIN && !this.flags.cutoff) { this.flags.cutoff = this.now(); this.log('14:30 – no new entries; unfilled entry orders cancelled.'); out.push({ op: 'cutoff' }); }
    if (s.product === 'MIS' && m >= SQUARE_MIN && !this.flags.square) { this.flags.square = this.now(); this.end('squared_off', `15:15 – intraday (MIS) positions squared off. Day net ${inr0(net)}.`); out.push({ op: 'squareoff' }, { op: 'end', state: this.state }); return out; }
    if (allDone && m >= OPEN_MIN) { this.end('done', `All planned trades finished. Day net ${inr0(net)}.`); out.push({ op: 'end', state: this.state }); }
    return out;
  }
  stop(why = 'Stopped by you.') { if (this.state === 'running') this.end('stopped', why); }
  end(state, reason) { this.state = state; this.reason = reason; this.endedAt = this.now(); this.log(reason); }
  toJSON() { return { state: this.state, legs: this.legs, entered: this.entered, flags: this.flags, reason: this.reason, endedAt: this.endedAt, peak: this.peak, trough: this.trough, events: this.events }; }
}

/** When to build the morning plan automatically (after the 09:08 pre-open match). */
function morningDue(now, { builtDate } = {}) { const x = market.ist(now); return x.dow > 0 && x.dow < 6 && !market.isHoliday(x.date) && x.min >= MORNING[0] && x.min <= MORNING[1] && builtDate !== x.date; }

/** Day record → Practice streak. rec = {date, mode, outcome:'goal'|'loss'|'none', net, trades:[{net, slipPct}]} */
function streak(records = [], { mode = 'paper' } = {}) {
  const R = records.filter((r) => r && r.mode === mode);
  const trades = R.flatMap((r) => r.trades || []);
  const wins = trades.filter((t) => t.net > 0); const losses = trades.filter((t) => t.net <= 0);
  const slips = trades.map((t) => t.slipPct).filter((x) => Number.isFinite(x));
  const net = r2(R.reduce((a, r) => a + n0(r.net), 0));
  const avgW = wins.length ? wins.reduce((a, t) => a + t.net, 0) / wins.length : 0; const avgL = losses.length ? losses.reduce((a, t) => a + t.net, 0) / losses.length : 0;
  const wr = trades.length ? (wins.length / trades.length) * 100 : null;
  let cur = 0; for (let i = R.length - 1; i >= 0 && R[i].outcome === 'goal'; i--) cur++;
  const out = { mode, days: R.length, goalDays: R.filter((r) => r.outcome === 'goal').length, lossDays: R.filter((r) => r.outcome === 'loss').length, otherDays: R.filter((r) => r.outcome !== 'goal' && r.outcome !== 'loss').length, net, trades: trades.length, winRate: wr == null ? null : r2(wr), avgSlippagePct: slips.length ? r2(slips.reduce((a, b) => a + b, 0) / slips.length * 100) / 100 : null, expectancy: trades.length ? r2(trades.reduce((a, t) => a + n0(t.net), 0) / trades.length) : null, avgWin: r2(avgW), avgLoss: r2(avgL), currentGoalStreak: cur };
  out.ready = out.days >= MIN_PAPER_DAYS && out.net > 0;
  out.banner = out.ready ? `${out.days} paper days with ${inr0(out.net)} net – you meet the practice bar. Live trading is still real risk.` : `Practice first: run at least ${MIN_PAPER_DAYS} PAPER days with positive net before going live (so far ${out.days} day${out.days === 1 ? '' : 's'}, net ${inr0(out.net)}).`;
  return out;
}
/** LIVE needs an extra typed phrase while the paper record is thin or negative (never a hard block). */
function liveGate(st, typed) { const need = !(st && st.days >= MIN_PAPER_DAYS && st.net > 0); return { need, ok: !need || String(typed || '').trim().toUpperCase() === LIVE_EXTRA_PHRASE, phrase: LIVE_EXTRA_PHRASE }; }

/**
 * Backtest the same strategy over daily candles. series = {SYMBOL: [{time, open, high, low, close, volume}]} (ascending).
 * For each test day D the setup is generated from candles BEFORE D only (no look-ahead), sized with sizePlan, then
 * simulated on D's bar with a pessimistic intrabar order: if the stop is inside the bar it is assumed hit first.
 * After T1 the rest's stop sits at cost. Unfinished trades exit at the close (15:15 square-off ≈ close).
 */
function backtest(series, inp = {}, { days = 60, slipPct = 0.05, maxOrderValue = 25000, warmup = 60 } = {}) {
  const { settings: s, errs } = normalise(inp); if (errs.length) return { ok: false, errs };
  const syms = Object.keys(series || {}).filter((k) => (series[k] || []).length > warmup + 2);
  if (!syms.length) return { ok: false, errs: ['Not enough candles to test (need > ' + (warmup + 2) + ' daily bars).'] };
  const dayKey = (c) => market.ist(c.time * 1000).date;
  const all = [...new Set(syms.flatMap((k) => series[k].map(dayKey)))].sort();
  const testDays = all.slice(-days); const slip = slipPct / 100; const out = []; let eq = 0; let peak = 0; let maxDD = 0; const curve = [];
  let nTrades = 0; let nWins = 0;
  for (const D of testDays) {
    const cands = [];
    for (const k of syms) {
      const arr = series[k]; const i = arr.findIndex((c) => dayKey(c) === D); if (i < warmup) continue;
      const hist = arr.slice(0, i); // strictly before D
      const st = setupLib.generate({ symbol: k, exchange: 'NSE', candles: hist, capital: s.capital, riskPct: 1, limits: { maxOrderValue }, intraday: s.product === 'MIS', allowShort: s.product === 'MIS' });
      if (!st || !['BUY', 'SELL'].includes(st.direction)) continue;
      cands.push({ symbol: k, side: st.direction, entry: st.entry, entryType: st.entryType, trigger: st.trigger, stop: st.stop, targets: st.targets, confidence: st.confidence, actionable: true, bar: arr[i] });
    }
    const plan = sizePlan(cands, s, { maxOrderValue });
    let dayNet = 0; const trades = [];
    for (const t of plan.trades || []) {
      const c = cands.find((x) => x.symbol === t.symbol); const b = c.bar; const long = t.side === 'BUY';
      const sgn = long ? 1 : -1; const trig = t.trigger || t.entry;
      let fill = null;
      if (t.entryType === 'SL') { const hit = long ? b.high >= trig : b.low <= trig; const gapPast = long ? b.open > t.entry : b.open < t.entry; if (hit && !gapPast) fill = long ? Math.max(b.open, trig) : Math.min(b.open, trig); }
      else { const hit = long ? b.low <= t.entry : b.high >= t.entry; if (hit) fill = long ? Math.min(b.open, t.entry) : Math.max(b.open, t.entry); }
      if (fill == null) { trades.push({ symbol: t.symbol, side: t.side, filled: false }); continue; }
      fill = r05(fill * (1 + sgn * slip));
      const exitL = (px) => r05(px * (1 - sgn * slip)); const leg = (q, px) => (q ? legNet({ side: t.side, qty: q, entry: fill, exitPx: px, product: s.product }).net : 0);
      const stopHit = long ? b.low <= t.stop : b.high >= t.stop; const t1Hit = long ? b.high >= t.t1 : b.low <= t.t1; const t2Hit = long ? b.high >= t.t2 : b.low <= t.t2;
      let net; let how;
      if (stopHit) { const px = long ? Math.min(t.stop, b.open < t.stop ? b.open : t.stop) : Math.max(t.stop, b.open > t.stop ? b.open : t.stop); net = leg(t.qty, exitL(px)); how = 'stop'; }
      else if (t2Hit) { net = leg(t.legA, t.t1) + leg(t.legB, t.t2); how = 'T1+T2'; }
      else if (t1Hit) { const back = long ? b.close < fill : b.close > fill; net = leg(t.legA, t.t1) + leg(t.legB, back ? exitL(fill) : exitL(b.close)); how = back ? 'T1, rest at cost' : 'T1, rest at close'; }
      else { net = leg(t.qty, exitL(b.close)); how = 'close'; }
      net = r2(net); dayNet += net; nTrades++; if (net > 0) nWins++;
      trades.push({ symbol: t.symbol, side: t.side, qty: t.qty, filled: true, fill, net, how });
    }
    dayNet = r2(dayNet); const outcome = dayNet >= s.target ? 'goal' : dayNet <= -s.maxLoss ? 'loss' : 'none';
    eq = r2(eq + dayNet); peak = Math.max(peak, eq); maxDD = Math.max(maxDD, peak - eq); curve.push({ date: D, equity: eq, net: dayNet });
    out.push({ date: D, outcome, net: dayNet, planned: (plan.trades || []).length, trades });
  }
  const sum = (o) => out.filter((d) => d.outcome === o).length;
  return { ok: true, days: out.length, goalDays: sum('goal'), lossDays: sum('loss'), neitherDays: sum('none'), noTradeDays: out.filter((d) => !d.trades.some((t) => t.filled)).length, net: eq, maxDrawdown: r2(maxDD), trades: nTrades, winRate: nTrades ? r2((nWins / nTrades) * 100) : null, curve, rows: out, settings: s, symbols: syms.length,
    caveats: [`Setups for each day use only candles before that day (no look-ahead).`, `Daily bars: when the stop and a target are both inside a day's range the STOP is assumed first (pessimistic).`, `Slippage ${slipPct}% per side on entries/stops/closes; Zerodha charges included. Targets fill at the limit price.`, 'Event/news filters and the live pre-open data cannot be replayed historically – real days can be worse.', 'Past results do not guarantee future returns.'] };
}

module.exports = { DEFAULTS, UNIVERSES, CUTOFF_MIN, SQUARE_MIN, MORNING, APPROVAL_TTL, DRIFT_PCT, LIVE_EXTRA_PHRASE, MIN_PAPER_DAYS, normalise, feasibility, tradeEcon, screen, sizePlan, planHash, checkApproval, pnl, GoalRun, morningDue, streak, liveGate, backtest };
