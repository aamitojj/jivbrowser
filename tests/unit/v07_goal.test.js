'use strict';
// v0.7.0 Daily Goal mode: feasibility, sizing, approval binding, goal/loss lock state machine, no-extra-trades,
// 14:30 / 15:15 timing, practice streak, backtest (fixtures, no look-ahead) and the main-process wiring with mocks.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const G = require('../../src/shared/trading/dailyGoal');
const { Executor } = require('../../src/main/trading/executor');
const { RiskGuard } = require('../../src/shared/trading/riskGuard');
const { PaperBroker } = require('../../src/shared/trading/paperBroker');
const { Planner } = require('../../src/shared/trading/planner');
const { createPro } = require('../../src/main/trading/pro');
const { createGoal, legOfTag } = require('../../src/main/trading/goal');
const FIX = require(path.join(__dirname, '../fixtures/v07/daily_candles.json'));
const at = (s) => Date.parse(s + '+05:30');
const T0 = at('2026-10-14T11:00:00');
const cand = (o = {}) => ({ symbol: 'AAA', exchange: 'NSE', side: 'BUY', entryType: 'LIMIT', entry: 1500, stop: 1485, targets: [1515, 1530], confidence: 70, reasons: ['test'], ...o });

// ---------- feasibility ----------
test('feasibility: % of capital, breakeven win rate from R:R + charges, warns above 0.5%/day and when max loss is too small', () => {
  const f = G.feasibility({ target: 1000, maxLoss: 500, capital: 100000, maxTrades: 3 }, { rr: 1.5 });
  assert.equal(f.pctOfCapital, 1);
  assert.ok(f.warns.some((w) => /0\.5%\/day/.test(w)), 'aggressive warning');
  assert.ok(f.warns.some((w) => /needs ~₹667/.test(w)), 'risk budget too small for target at 1.5R');
  assert.equal(f.breakevenWinRate, 40);
  assert.ok(f.lines.join(' ').includes('1.00% of ₹1,00,000'));
  const g = G.feasibility({ target: 300, maxLoss: 300, capital: 200000, maxTrades: 2 }, { rr: 2 });
  assert.equal(g.pctOfCapital, 0.15); assert.ok(!g.warns.some((w) => /0\.5%\/day/.test(w)));
  assert.ok(Math.abs(g.breakevenWinRate - 33.33) < 0.01);
});
test('normalise: defaults, max loss must be ≤ target, sane ranges', () => {
  const d = G.normalise({}); assert.equal(d.errs.length, 0); assert.equal(d.settings.target, 1000); assert.equal(d.settings.maxLoss, 500); assert.equal(d.settings.maxTrades, 3); assert.equal(d.settings.product, 'MIS');
  assert.ok(G.normalise({ target: 400, maxLoss: 600 }).errs.length);
  assert.ok(G.normalise({ maxTrades: 0 }).errs.length); assert.ok(G.normalise({ maxTrades: 11 }).errs.length);
  assert.ok(G.normalise({ capital: 10 }).errs.length);
  assert.equal(G.normalise({ universe: 'midcap150', product: 'CNC' }).settings.universe, 'midcap150');
});

// ---------- sizing ----------
test('sizePlan: Σ stop ≤ max loss (hard), Σ target ≈ goal when feasible, net after charges, T1/T2 halves', () => {
  const r = G.sizePlan([cand(), cand({ symbol: 'BBB', entry: 800, stop: 792, targets: [808, 816], confidence: 60 })], { target: 400, maxLoss: 400, capital: 500000, maxTrades: 2 }, { maxOrderValue: 1e7 });
  assert.ok(r.ok && r.feasible, r.messages.join(' '));
  assert.equal(r.trades.length, 2);
  assert.ok(r.totals.stop <= 400 + 1e-9, 'Σ stop ≤ max loss');
  assert.ok(r.totals.target >= 400 && r.totals.target < 400 * 1.25, `≈ goal (${r.totals.target})`);
  for (const t of r.trades) {
    assert.equal(t.legA + t.legB, t.qty); assert.ok(t.netAtStop < 0 && t.netAtTarget > 0);
    const e = G.tradeEcon({ side: t.side, entry: t.entry, stop: t.stop, targets: [t.t1, t.t2] }, t.qty, 'MIS');
    assert.equal(e.netAtTarget, t.netAtTarget, 'charges included');
    const gross = t.legA * (t.t1 - t.entry) + t.legB * (t.t2 - t.entry); assert.ok(t.netAtTarget < gross, 'net is below gross (charges)');
  }
});
test('sizePlan: impossible goal → says so and sizes DOWN to the risk budget; screens out event-day / high-risk / illiquid / CNC shorts', () => {
  const C = [cand(), cand({ symbol: 'EVT', eventToday: true, confidence: 99 }), cand({ symbol: 'RSK', riskLevel: 'high', confidence: 98 }), cand({ symbol: 'THIN', illiquid: true, confidence: 97 }), cand({ symbol: 'SHT', side: 'SELL', stop: 1515, targets: [1485, 1470], confidence: 96 })];
  const r = G.sizePlan(C, { target: 5000, maxLoss: 300, capital: 100000, maxTrades: 3, product: 'CNC' }, { maxOrderValue: 1e7 });
  assert.ok(r.ok); assert.equal(r.feasible, false);
  assert.deepEqual(r.trades.map((t) => t.symbol), ['AAA']);
  assert.ok(r.messages.some((m) => /Not possible within your limits/.test(m)));
  assert.ok(r.totals.stop <= 300);
  const why = Object.fromEntries(r.skipped.map((s) => [s.symbol, s.why]));
  assert.match(why.EVT, /event|result/i); assert.match(why.RSK, /risk/i); assert.match(why.THIN, /liquid/i); assert.match(why.SHT, /MIS|short/i);
});
test('sizePlan: respects RiskGuard max order value and per-stock liquidity cap (maxQty)', () => {
  const r = G.sizePlan([cand({ maxQty: 6 })], { target: 1000, maxLoss: 500, capital: 1e6, maxTrades: 1 }, { maxOrderValue: 1e7 });
  assert.equal(r.trades[0].qty, 6);
  const r2 = G.sizePlan([cand()], { target: 1000, maxLoss: 500, capital: 1e6, maxTrades: 1 }, { maxOrderValue: 15000 });
  assert.equal(r2.trades[0].qty, 10);
});

// ---------- approval binding ----------
function plan0(over = {}) {
  const s = G.sizePlan([cand()], { target: 300, maxLoss: 300, capital: 500000, maxTrades: 1 }, { maxOrderValue: 1e7 });
  const p = { id: 'goalX', date: '2026-10-14', mode: 'paper', builtAt: T0, nonce: 'n1', settings: s.settings, trades: s.trades.map((t) => ({ ...t, planLtp: 1500 })), totals: s.totals, ...over };
  p.hash = G.planHash(p); return p;
}
const req = (p, o = {}) => ({ planId: p.id, hash: p.hash, nonce: p.nonce, origin: 'user', userInput: true, isTrusted: true, ...o });
test('approval: only a real user input; AI/agent/untrusted refused; stale, expired, used, mode, day and drift refused', () => {
  const p = plan0(); const opt = { now: T0 + 60e3, mode: 'paper', ltpOf: () => 1501 };
  assert.ok(G.checkApproval(p, req(p), opt).ok);
  assert.equal(G.checkApproval(p, req(p, { origin: 'ai' }), opt).code, 'not_user');
  assert.equal(G.checkApproval(p, req(p, { origin: 'agent' }), opt).code, 'not_user');
  assert.equal(G.checkApproval(p, req(p, { isTrusted: false }), opt).code, 'not_user');
  assert.equal(G.checkApproval(p, req(p, { userInput: false }), opt).code, 'no_input');
  assert.equal(G.checkApproval(p, req(p, { hash: 'deadbeef' }), opt).code, 'stale');
  const changed = { ...p, trades: p.trades.map((t) => ({ ...t, qty: t.qty + 5 })) };
  assert.equal(G.checkApproval(changed, req(p), opt).code, 'stale', 'plan edited after viewing → stale');
  assert.equal(G.checkApproval(p, req(p, { nonce: 'x' }), opt).code, 'nonce');
  assert.equal(G.checkApproval(p, req(p), { ...opt, now: T0 + G.APPROVAL_TTL + 1 }).code, 'expired');
  assert.equal(G.checkApproval({ ...p, approvedAt: T0 }, req(p), opt).code, 'used');
  assert.equal(G.checkApproval(p, req(p), { ...opt, mode: 'live' }).code, 'mode');
  assert.equal(G.checkApproval(p, req(p), { ...opt, now: at('2026-10-15T09:20:00'), ttlMs: 1e9 }).code, 'day');
  assert.equal(G.checkApproval(p, req(p), { ...opt, ltpOf: () => 1540 }).code, 'drift');
});
test('live gate: extra typed phrase while < 20 paper days or negative paper net (not a hard block)', () => {
  assert.equal(G.liveGate({ days: 5, net: 900 }).need, true);
  assert.equal(G.liveGate({ days: 25, net: -10 }).need, true);
  assert.equal(G.liveGate({ days: 25, net: 10 }).need, false);
  assert.equal(G.liveGate({ days: 3, net: 1 }, 'i accept daily goal risk').ok, true);
  assert.equal(G.liveGate({ days: 3, net: 1 }, 'yes').ok, false);
});

// ---------- state machine ----------
test('GoalRun: goal lock → exitAll + end; loss lock → exitAll + lock + end; nothing after the end', () => {
  const p = plan0(); const r = new G.GoalRun(p, { now: () => T0 });
  assert.deepEqual(r.evaluate({ net: 120 }), []);
  const a = r.evaluate({ net: 301 }); assert.deepEqual(a.map((x) => x.op), ['exitAll', 'end']); assert.equal(r.state, 'goal_hit');
  assert.deepEqual(r.evaluate({ net: -900 }), [], 'ended runs do nothing');
  const r2 = new G.GoalRun(p, { now: () => T0 }); const b = r2.evaluate({ net: -300 });
  assert.deepEqual(b.map((x) => x.op), ['exitAll', 'lock', 'end']); assert.equal(r2.state, 'loss_hit');
  const r3 = new G.GoalRun({ ...p, settings: { ...p.settings, lockLoss: false } }, { now: () => T0 });
  assert.deepEqual(r3.evaluate({ net: -301 }).map((x) => x.op), ['exitAll', 'end']);
  const r4 = new G.GoalRun(p, { now: () => T0 }); assert.deepEqual(r4.evaluate({ net: 10, allDone: true }).map((x) => x.op), ['end']); assert.equal(r4.state, 'done');
});
test('GoalRun: no extra trades – only approved legs, once each, right side/qty; a new setup needs a new approval', () => {
  const p = plan0(); const r = new G.GoalRun(p, { now: () => T0 }); const t = p.trades[0];
  const o = (leg, q, ex = {}) => ({ tradingsymbol: 'AAA', transaction_type: 'BUY', quantity: q, legKey: leg, ...ex });
  assert.ok(r.allowEntry(o('1A', t.legA)).ok);
  r.markEntered('1A'); assert.equal(r.allowEntry(o('1A', t.legA)).code, 'goal_not_in_plan', 'each leg once');
  assert.ok(r.allowEntry(o('1B', t.legB)).ok);
  assert.equal(r.allowEntry(o('1B', t.legB + 50)).code, 'goal_not_in_plan', 'bigger qty refused');
  assert.equal(r.allowEntry(o('1B', t.legB, { tradingsymbol: 'ZZZ' })).code, 'goal_not_in_plan', 'other stock refused');
  assert.equal(r.allowEntry(o('1B', t.legB, { transaction_type: 'SELL' })).code, 'goal_not_in_plan', 'other side refused');
  assert.equal(r.allowEntry(o('2A', 1)).code, 'goal_not_in_plan');
  r.stop(); assert.equal(r.allowEntry(o('1B', t.legB)).code, 'goal_state');
  assert.equal(legOfTag('jivgoal1A'), '1A'); assert.equal(legOfTag('jivgoal12B'), '12B'); assert.equal(legOfTag('jivplan'), null); assert.equal(legOfTag('jivgoalx'), null);
});
test('GoalRun timing: no new entries from 14:30 (cutoff once), MIS square-off at 15:15, CNC not squared off', () => {
  let t = at('2026-10-14T14:29:00'); const p = plan0(); const r = new G.GoalRun(p, { now: () => t }); const leg = p.trades[0];
  assert.ok(r.allowEntry({ tradingsymbol: 'AAA', transaction_type: 'BUY', quantity: leg.legA, legKey: '1A' }).ok);
  assert.deepEqual(r.evaluate({ net: 0 }), []);
  t = at('2026-10-14T14:30:00');
  assert.equal(r.allowEntry({ tradingsymbol: 'AAA', transaction_type: 'BUY', quantity: leg.legA, legKey: '1A' }).code, 'goal_cutoff');
  assert.deepEqual(r.evaluate({ net: 0 }).map((x) => x.op), ['cutoff']); assert.deepEqual(r.evaluate({ net: 0 }), [], 'cutoff only once');
  t = at('2026-10-14T15:14:59'); assert.deepEqual(r.evaluate({ net: 0 }), []);
  t = at('2026-10-14T15:15:00'); assert.deepEqual(r.evaluate({ net: 0 }).map((x) => x.op), ['squareoff', 'end']); assert.equal(r.state, 'squared_off');
  const c = new G.GoalRun({ ...p, settings: { ...p.settings, product: 'CNC' } }, { now: () => at('2026-10-14T15:20:00') });
  assert.ok(!c.evaluate({ net: 0 }).some((x) => x.op === 'squareoff'));
});
test('morningDue: 09:08–09:14 on trading days, once per day', () => {
  assert.equal(G.morningDue(at('2026-10-14T09:10:00')), true);
  assert.equal(G.morningDue(at('2026-10-14T09:10:00'), { builtDate: '2026-10-14' }), false);
  assert.equal(G.morningDue(at('2026-10-14T09:05:00')), false); assert.equal(G.morningDue(at('2026-10-14T09:20:00')), false);
  assert.equal(G.morningDue(at('2026-10-17T09:10:00')), false, 'Saturday');
});
test('pnl: realised + MTM after charges', () => {
  const legs = [{ symbol: 'AAA', side: 'BUY', product: 'MIS', qty: 10, entry: 100, exitQty: 10, exitPrice: 110 }, { symbol: 'AAA', side: 'BUY', product: 'MIS', qty: 10, entry: 100 }];
  const r = G.pnl(legs, () => 105); assert.ok(r.realised < 100 && r.realised > 90); assert.ok(r.mtm < 50 && r.mtm > 40); assert.equal(r.net, +(r.realised + r.mtm).toFixed(2));
});

// ---------- streak ----------
test('streak: days, target/loss days, net, win rate, slippage, expectancy, 20-day banner', () => {
  const recs = [];
  for (let i = 0; i < 21; i++) recs.push({ date: `2026-09-${String(i + 1).padStart(2, '0')}`, mode: 'paper', outcome: i % 3 === 0 ? 'loss' : i % 3 === 1 ? 'goal' : 'none', net: i % 3 === 0 ? -200 : i % 3 === 1 ? 400 : 50, trades: [{ net: i % 3 === 0 ? -200 : 120, slipPct: 0.04 }] });
  recs.push({ date: '2026-09-30', mode: 'live', outcome: 'goal', net: 999, trades: [{ net: 999 }] });
  const s = G.streak(recs, { mode: 'paper' });
  assert.equal(s.days, 21); assert.equal(s.goalDays, 7); assert.equal(s.lossDays, 7); assert.equal(s.otherDays, 7);
  assert.equal(s.net, 7 * -200 + 7 * 400 + 7 * 50); assert.ok(Math.abs(s.winRate - 66.67) < 0.01);
  assert.ok(Math.abs(s.avgSlippagePct - 0.04) < 1e-9); assert.ok(Math.abs(s.expectancy - (14 * 120 - 7 * 200) / 21) < 0.01);
  assert.equal(s.ready, true); assert.match(s.banner, /meet the practice bar/);
  const t = G.streak(recs.slice(0, 5)); assert.equal(t.ready, false); assert.match(t.banner, /at least 20 PAPER days/);
});

// ---------- backtest ----------
test('backtest (fixture): counts add up, equity curve, max drawdown, caveats; no look-ahead', () => {
  const r = G.backtest(FIX.series, { target: 600, maxLoss: 400, capital: 200000, maxTrades: 2 }, { days: 40, maxOrderValue: 1e6 });
  assert.ok(r.ok, (r.errs || []).join(' '));
  assert.equal(r.days, 40); assert.equal(r.goalDays + r.lossDays + r.neitherDays, r.days);
  assert.equal(r.curve.length, r.days); assert.equal(r.curve[r.curve.length - 1].equity, r.net);
  let peak = 0; let dd = 0; for (const c of r.curve) { peak = Math.max(peak, c.equity); dd = Math.max(dd, peak - c.equity); } assert.ok(Math.abs(dd - r.maxDrawdown) < 0.02);
  assert.ok(r.caveats.some((c) => /look-ahead/i.test(c)) && r.caveats.some((c) => /slippage/i.test(c)));
  for (const row of r.rows) for (const t of row.trades.filter((x) => x.filled)) assert.ok(Math.abs(t.net) < 2000);
  // no look-ahead: corrupting every candle AFTER a test day cannot change that day's result
  const k = 20; const cutDate = r.rows[k].date; const cut = {};
  for (const [sym, arr] of Object.entries(FIX.series)) cut[sym] = arr.map((c) => (new Date(c.time * 1000 + 19800e3).toISOString().slice(0, 10) > cutDate ? { ...c, open: c.open * 3, high: c.high * 3, low: c.low * 3, close: c.close * 3 } : c));
  const r2 = G.backtest(cut, { target: 600, maxLoss: 400, capital: 200000, maxTrades: 2 }, { days: 40, maxOrderValue: 1e6 });
  assert.deepEqual(r2.rows.slice(0, k + 1), r.rows.slice(0, k + 1));
});
test('backtest: pessimistic intrabar order – a bar touching both stop and target counts as a stop', () => {
  const mk = (n) => { const out = []; let t = Date.parse('2026-01-01T03:45:00Z') / 1000; let p = 100; for (let i = 0; i < n; i++) { p *= 1.004; out.push({ time: t, open: p, high: p * 1.006, low: p * 0.996, close: p * 1.003, volume: 1e6 }); t += 86400; } return out; };
  const s = mk(70); const last = s[s.length - 1]; last.high = last.open * 1.2; last.low = last.open * 0.8;
  const r = G.backtest({ UP: s }, { target: 200, maxLoss: 200, capital: 1e6, maxTrades: 1 }, { days: 1, warmup: 60, maxOrderValue: 1e7 });
  const tr = r.rows[0].trades.find((x) => x.filled);
  if (tr) { assert.equal(tr.how, 'stop'); assert.ok(tr.net < 0); }
});

// ---------- main-process wiring (mocks) ----------
const INST = { instrument_token: 1234567, exchange: 'NSE', tradingsymbol: 'AAA', tick_size: 0.05 };
const depth = (p) => ({ buy: [{ price: p - 0.05, quantity: 5000, orders: 1 }], sell: [{ price: p, quantity: 5000, orders: 1 }] });
function rig(over = {}) {
  let t = over.t || T0; let wall = Date.now(); const now = () => t + (Date.now() - wall);
  const guard = new RiskGuard({ maxOrderValue: 1e7, maxQty: 10000 }, { now }); const paper = new PaperBroker({ now }); const audits = []; const notes = [];
  const S = { mode: 'paper', watchlists: [{ items: [] }], journal: [], marketProtection: 3, capital: 500000, ...(over.S || {}) };
  const planner = new Planner({ now, marketProtection: 3 }); const lastTick = new Map(); let input = true;
  let doActions = null;
  const exec = new Executor({ guard, paper, now, audit: (e) => audits.push(e), mode: () => S.mode, onUpdate: (u) => { if (pro && !u.gtt) pro.onOrderUpdate(u); if (goal && !u.gtt) goal.onOrderUpdate(u); q.push(planner.onOrderUpdate(u)); } });
  const q = []; // order updates arrive synchronously inside exec.place → process them afterwards (like the event loop)
  doActions = async (acts) => {
    for (const a of acts || []) {
      const p = a.plan && planner.get(a.plan);
      if (a.op === 'place') { const lt = lastTick.get(Number(p.instrument_token)); const res = await exec.place(a.order, { variety: a.variety, source: 'plan', exit: a.role !== 'entry', ltp: lt && lt.last_price, meta: { planId: a.plan, role: a.role } }); await doActions(res.ok ? planner.onPlaced(a.plan, a.role, res.order_id) : planner.onPlaceFailed(a.plan, a.role, res.reason, res.code)); }
      else if (a.op === 'cancel') await exec.cancel(a.orderId);
    }
    while (q.length) await doActions(q.shift());
  };
  const findSym = (ex, s) => (s === 'AAA' ? INST : null);
  const ctxPro = { S, save: () => {}, now, SMOKE: true, guard, paper, exec, audit: (e) => audits.push(e), notify: (a, b) => notes.push([a, b]), push: () => {}, findSym, symOf: (i) => `${i.exchange}:${i.tradingsymbol}`, lastTick, tokenMap: new Map(), history: async () => [], nse: { get: async () => { throw new Error('offline'); } },
    store: { readJson: (f, d) => d, writeJson: () => {} }, userData: '/tmp', electron: {}, getKite: () => null, getTwin: () => null, trackInput: () => {}, recentInput: () => input, confirmLive: async () => true, kill: () => {}, pushState: () => {}, secrets: () => ({}), setSecrets: () => {},
    newsFor: async () => ({ items: [] }), nseSymbol: async () => null, aiAsk: async () => ({ text: '' }), instruments: () => [], appMetrics: () => [], tickerInfo: () => ({ connected: false, instruments: 0 }), setLowRam: () => {}, disarm: () => {} };
  const pro = createPro(ctxPro);
  const setup = { direction: 'BUY', entryType: 'LIMIT', entry: 1500, trigger: null, stop: 1485, targets: [1515, 1530], confidence: 70, reasons: ['Uptrend (test)'], warnings: [], eventRisk: 'none', actionable: true, ...(over.setup || {}) };
  const goal = createGoal({ S, save: () => {}, now, SMOKE: true, guard, planner, exec, audit: (e) => audits.push(e), notify: (a, b) => notes.push([a, b]), push: () => {}, findSym, lastTick, history: async () => [], setupOf: async () => setup,
    eodScan: async () => { throw new Error('offline'); }, preopenScan: async () => ({}), watchlist: async () => [INST],
    planCreate: async (input) => planner.create({ ...input, instrument_token: INST.instrument_token }, { ltp: (lastTick.get(INST.instrument_token) || {}).last_price }),
    planArm: async (id) => { const p = planner.get(id); const g = guard.check(p.prebuilt.entry, { ltp: p.entry.price, allowAfterHours: true }); if (!g.ok) throw new Error(g.reason); await doActions(planner.arm(id, { ltp: 1500 })); return p; },
    doActions, recentInput: () => input, confirmLive: async () => (over.confirm ? over.confirm() : true), getKite: () => null, pro: () => pro });
  async function tick(px) {
    t += 1100; // real time passes between ticks (the ≤3 orders/s limiter needs it)
    const tk = { instrument_token: INST.instrument_token, last_price: px, depth: depth(px), recv_ts: t }; lastTick.set(INST.instrument_token, tk);
    exec.onPaperTick('NSE:AAA', tk); await doActions([]); await doActions(planner.onTick(tk)); await pro.onTick('NSE:AAA', tk); await doActions([]); await goal.loop(); await doActions([]);
  }
  const pos = () => paper.positions().filter((p) => p.tradingsymbol === 'AAA').reduce((a, p) => a + Number(p.quantity), 0);
  return { goal, pro, planner, guard, paper, exec, S, audits, notes, tick, pos, setInput: (v) => { input = v; }, setT: (v) => { t = v; wall = Date.now(); }, now };
}
async function approved(r, settings = { target: 300, maxLoss: 300, capital: 500000, maxTrades: 1 }) {
  r.goal.H.goalSave(settings); await r.tick(1501); const v = await r.goal.H.goalBuild();
  assert.equal(v.plan.trades.length, 1, (v.plan.messages || []).join(' '));
  return r.goal.H.goalApprove({ planId: v.plan.id, hash: v.plan.hash, nonce: v.plan.nonce, isTrusted: true });
}

test('wiring: approve → entries fire, broker SL placed at once, T1 books half and trails the rest, goal lock exits & stops', async () => {
  const r = rig(); const v = await approved(r);
  assert.equal(v.run.state, 'running'); assert.equal(v.plan.approvedAt > 0, true);
  await r.tick(1500); // LIMIT 1500 entry A fills → SL-M + target placed immediately (3 orders = the 1-second limit)
  await r.tick(1500); // entry B waited for the ≤3 orders/s limiter, fires on the next tick
  const gp = r.planner.list().filter((p) => p.goal); assert.equal(gp.length, 2);
  for (const p of gp) { assert.ok(p.orders.sl, 'broker SL placed'); assert.ok(['protected', 'protecting'].includes(p.state)); }
  assert.equal(r.pos(), v.plan.trades[0].qty);
  await r.tick(1516); // T1 → leg A target fills; trail added for leg B
  const A = gp.find((p) => p.goal.key === '1A'); assert.equal(A.state, 'done'); assert.equal(A.outcome, 'target');
  await r.tick(1518); assert.ok(r.pro.tm.list().some((x) => x.active), 'trailing SL on the remaining half');
  await r.tick(1531); // T2 / goal
  const st = r.goal.H.goalState();
  assert.equal(st.run.state, 'goal_hit', JSON.stringify(st.run.events.slice(-3)));
  assert.equal(r.pos(), 0, 'flat after goal lock');
  assert.equal(st.history.length, 1); assert.equal(st.history[0].outcome, 'goal'); assert.equal(st.history[0].mode, 'paper');
  assert.ok(r.audits.some((a) => a.kind === 'goal' && a.action === 'approved' && a.origin === 'user'));
});
test('wiring: gap through the stop → loss lock exits, sets the Discipline Lock, refuses a new approval', async () => {
  const r = rig(); await approved(r);
  await r.tick(1500); await r.tick(1450);
  const st = r.goal.H.goalState(); assert.equal(st.run.state, 'loss_hit', JSON.stringify(st.run.pnl));
  assert.ok(r.pro.disc.lock, 'Discipline Lock ON'); assert.equal(r.pos(), 0);
  assert.equal(st.history[0].outcome, 'loss');
  assert.ok(st.run.pnl.net <= -300);
});
test('wiring: no extra trades – a jivgoal order that is not in the plan is refused by RiskGuard; manual orders untouched', async () => {
  const r = rig(); await approved(r);
  const bad = { exchange: 'NSE', tradingsymbol: 'AAA', transaction_type: 'BUY', quantity: 1, order_type: 'LIMIT', price: 1500, product: 'MIS', validity: 'DAY', tag: 'jivgoal2A' };
  const g = r.guard.check(bad, { ltp: 1500 }); assert.equal(g.ok, false); assert.match(g.reason, /not in the approved plan/);
  const res = await r.exec.place(bad, { ltp: 1500 }); assert.equal(res.ok, false);
  await r.tick(1500); // legs entered
  const again = await r.exec.place({ ...bad, tag: 'jivgoal1A' }, { ltp: 1500 }); assert.equal(again.ok, false, 'a leg cannot be entered twice');
  r.setT(r.now() + 5000);
  const manual = r.guard.check({ ...bad, tag: 'jivmanual' }, { ltp: 1500 }); assert.equal(manual.ok, true, manual.reason + ' – ' + 'your own manual orders are not blocked by Daily Goal');
});
test('wiring: approval needs a trusted click + recent input; the same plan cannot be approved twice; a stale hash is refused', async () => {
  const r = rig(); r.goal.H.goalSave({ target: 300, maxLoss: 300, capital: 500000, maxTrades: 1 }); await r.tick(1501);
  const v = await r.goal.H.goalBuild(); const ok = { planId: v.plan.id, hash: v.plan.hash, nonce: v.plan.nonce };
  await assert.rejects(r.goal.H.goalApprove({ ...ok, isTrusted: false }), /Only you can approve/);
  r.setInput(false); await assert.rejects(r.goal.H.goalApprove({ ...ok, isTrusted: true }), /No recent real click/); r.setInput(true);
  await assert.rejects(r.goal.H.goalApprove({ ...ok, hash: '00000000', isTrusted: true }), /changed/);
  await r.goal.H.goalApprove({ ...ok, isTrusted: true });
  await assert.rejects(r.goal.H.goalApprove({ ...ok, isTrusted: true }), /already approved/);
  assert.equal(r.planner.list().filter((p) => p.goal).length, 2, 'no extra legs from a second approval');
  assert.ok(r.audits.some((a) => a.action === 'approve_refused' && a.code === 'not_user'));
});
test('wiring: stale (expired) plan refused; LIVE needs the extra typed phrase and the live confirm', async () => {
  const r = rig(); r.goal.H.goalSave({ target: 300, maxLoss: 300, capital: 500000, maxTrades: 1 }); await r.tick(1501);
  const v = await r.goal.H.goalBuild(); r.setT(v.plan.builtAt + G.APPROVAL_TTL + 1000);
  await assert.rejects(r.goal.H.goalApprove({ planId: v.plan.id, hash: v.plan.hash, nonce: v.plan.nonce, isTrusted: true }), /older than/);
  let asked = 0; const L = rig({ S: { mode: 'live' }, confirm: () => { asked++; return false; } });
  L.goal.H.goalSave({ target: 300, maxLoss: 300, capital: 500000, maxTrades: 1 }); await L.tick(1501);
  const w = await L.goal.H.goalBuild(); const o = { planId: w.plan.id, hash: w.plan.hash, nonce: w.plan.nonce, isTrusted: true };
  await assert.rejects(L.goal.H.goalApprove(o), /I ACCEPT DAILY GOAL RISK/); assert.equal(asked, 0);
  await assert.rejects(L.goal.H.goalApprove({ ...o, typed: 'I ACCEPT DAILY GOAL RISK' }), /Cancelled/); assert.equal(asked, 1, 'live confirm dialog shown');
  assert.equal(L.planner.list().filter((p) => p.goal).length, 0);
});
test('wiring: 14:30 cancels unfilled entries; 15:15 squares off MIS goal positions', async () => {
  const r = rig({ setup: { entryType: 'SL', trigger: 1510, entry: 1513, stop: 1498, targets: [1528, 1543] } }); await approved(r);
  r.setT(at('2026-10-14T14:31:00')); await r.tick(1505);
  assert.ok(r.planner.list().filter((p) => p.goal).every((p) => p.state === 'cancelled'), 'unfilled entries cancelled at 14:30');
  await r.tick(1520); assert.equal(r.pos(), 0, 'trigger after 14:30 places nothing');
  const r2 = rig(); await approved(r2); await r2.tick(1500); assert.ok(r2.pos() > 0);
  r2.setT(at('2026-10-14T15:15:30')); await r2.tick(1505);
  assert.equal(r2.goal.H.goalState().run.state, 'squared_off'); assert.equal(r2.pos(), 0);
});
test('wiring: kill switch stops the run; stop needs a real click; settings locked while running', async () => {
  const r = rig(); await approved(r);
  assert.throws(() => r.goal.H.goalSave({ target: 500 }), /running/);
  await assert.rejects(r.goal.H.goalStop({ isTrusted: false }), /real click/);
  r.guard.kill('test'); await r.tick(1500);
  assert.equal(r.goal.H.goalState().run.state, 'stopped');
});
test('wiring: DEMO backtest is labelled DEMO and deterministic (smoke-only synthetic data)', async (t) => {
  const SIM = require('../../src/shared/trading/sim'); SIM.setEnabled(true); t.after(() => SIM.setEnabled(false));
  const r = rig(); r.goal.H.goalSave({ universe: 'watchlist' });
  const a = await r.goal.H.goalBacktest({ days: 30 }); const b = await r.goal.H.goalBacktest({ days: 30 });
  assert.equal(a.demo, true); assert.match(a.source, /^DEMO/); assert.ok(a.caveats[0].startsWith('DEMO'));
  assert.equal(a.days, 30); assert.equal(a.net, b.net);
});

// ---------- planner fixes found while wiring Daily Goal ----------
test('planner: an instant fill that arrives before place() returns is replayed (not lost)', () => {
  const pl = new Planner({ now: () => T0 }); const p = pl.create({ exchange: 'NSE', tradingsymbol: 'AAA', instrument_token: 1, side: 'BUY', qty: 5, product: 'MIS', entry: { type: 'LIMIT', price: 100 }, stop: { type: 'SL-M', trigger: 98 }, target: { price: 104 }, mode: 'local' }, { ltp: 100 });
  pl.arm(p.id, { ltp: 100 }); const a = pl.onTick({ instrument_token: 1, last_price: 100 }); assert.equal(a[0].role, 'entry');
  assert.deepEqual(pl.onOrderUpdate({ order_id: 'X1', status: 'COMPLETE', filled_quantity: 5, average_price: 100 }), []);
  const acts = pl.onPlaced(p.id, 'entry', 'X1'); assert.deepEqual(acts.map((x) => x.role), ['sl', 'target']); assert.equal(pl.get(p.id).state, 'protecting');
});
test('planner: rate-limited entry re-arms; rate-limited stop-loss is retried first on the next tick', () => {
  const pl = new Planner({ now: () => T0 }); const p = pl.create({ exchange: 'NSE', tradingsymbol: 'AAA', instrument_token: 1, side: 'BUY', qty: 5, product: 'MIS', entry: { type: 'LIMIT', price: 100 }, stop: { type: 'SL-M', trigger: 98 }, target: { price: 104 }, mode: 'local' }, { ltp: 100 });
  pl.arm(p.id, { ltp: 100 }); pl.onTick({ instrument_token: 1, last_price: 100 });
  pl.onPlaceFailed(p.id, 'entry', 'Rate limit', 'rate'); assert.equal(pl.get(p.id).state, 'armed');
  pl.onTick({ instrument_token: 1, last_price: 100 }); pl.onPlaced(p.id, 'entry', 'E1');
  pl.onOrderUpdate({ order_id: 'E1', status: 'COMPLETE', filled_quantity: 5, average_price: 100 });
  pl.onPlaceFailed(p.id, 'sl', 'Rate limit', 'rate'); assert.equal(pl.get(p.id).state, 'protecting');
  const r = pl.onTick({ instrument_token: 1, last_price: 100.5 }); assert.equal(r[0].role, 'sl'); assert.equal(r[0].order.trigger_price, 98);
  assert.equal(pl.onPlaceFailed(p.id, 'sl', 'broker down')[0].level, 'critical', 'a real failure still alerts');
});

test('v0.8.2 no demo: backtest without Kite refuses honestly instead of using synthetic prices', async () => {
  const SIM = require('../../src/shared/trading/sim'); assert.equal(SIM.enabled(), false); assert.deepEqual(SIM.DEMO, []);
  const r = rig(); r.goal.H.goalSave({ universe: 'watchlist' });
  await assert.rejects(() => r.goal.H.goalBacktest({ days: 30 }), /connect Zerodha Kite/i);
});
