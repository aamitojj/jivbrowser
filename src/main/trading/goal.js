'use strict';
/**
 * Jiv Trade – "Daily Goal" mode (main process only).
 * Setup (target / max loss / capital / max trades / universe / product) → morning plan (pre-open analyser + setup
 * generator + risk badge + event radar + liquidity) sized so Σ target ≈ goal and Σ stop ≤ max loss → ONE approval
 * by a real click (never by the AI) → Jiv runs ONLY the approved trades: entry on trigger, broker SL at once,
 * partial at T1 then trailing stop on the rest, exit at T2, goal lock / loss lock, no entries after 14:30,
 * MIS square-off 15:15. Paper by default; every order still goes through RiskGuard, rate limits, kill switch, audit.
 */
const crypto = require('crypto');
const G = require('../../shared/trading/dailyGoal');
const market = require('../../shared/trading/market');
const universe = require('../../shared/trading/universe');
const { nextTradingDay } = require('../../shared/trading/discipline');
const sim = require('../../shared/trading/sim');

const FINAL = new Set(['done', 'cancelled', 'rejected', 'error']);
const LIVE_LEG = new Set(['protecting', 'protected', 'unprotected']);
const TAG = 'jivgoal';
const legOfTag = (tag) => { const m = /^jivgoal(\d{1,2}[AB])$/.exec(String(tag || '')); return m ? m[1] : null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createGoal(ctx) {
  const { S, save, now, SMOKE, guard, planner, exec, audit, notify, push, findSym, lastTick } = ctx;
  const pro = () => ctx.pro();
  S.goal = { settings: { ...G.DEFAULTS }, plan: null, run: null, history: [], exits: {}, ...(S.goal || {}) };
  S.goal.settings = { ...G.DEFAULTS, ...S.goal.settings };
  let run = null; let busy = false; let timer = null; let building = null; let approving = false;

  // restore: a run that was going when Jiv closed is NOT resumed silently (armed plans need re-approval)
  if (S.goal.run && S.goal.plan && S.goal.run.state === 'running') {
    run = new G.GoalRun(S.goal.plan, { now, saved: S.goal.run });
    run.stop('Jiv was closed/restarted – Daily Goal stopped. Open trades keep their broker stop-loss; approve a new plan to continue.');
    S.goal.run = run.toJSON();
  } else if (S.goal.run && S.goal.plan) run = new G.GoalRun(S.goal.plan, { now, saved: S.goal.run });

  const today = () => market.ist(now()).date;
  const ltpOfSym = (exchange, sym) => { const i = findSym(exchange || 'NSE', sym); const t = i && lastTick.get(Number(i.instrument_token)); return t ? t.last_price : null; };
  const goalPlans = () => (S.goal.plan && S.goal.plan.legPlans ? S.goal.plan.legPlans.map((x) => ({ ...x, p: planner.get(x.planId) })).filter((x) => x.p) : []);
  const maxOrderValue = () => (guard.limits && guard.limits.maxOrderValue) || 25000;
  const maxQty = () => (guard.limits && guard.limits.maxQty) || 1e9;
  const persist = () => { S.goal.run = run ? run.toJSON() : null; save(); };
  const pushGoal = () => { try { push('trd:goal', { at: now() }); } catch { /* ignore */ } };

  // ---------- RiskGuard hook: a Daily Goal order must belong to the approved plan ----------
  const prevPre = guard.pre;
  guard.pre = (o, opts = {}) => {
    const key = legOfTag(o && o.tag);
    if (key && !opts.exit) {
      if (!run) return { ok: false, code: 'goal_none', reason: 'Daily Goal: no approved plan.' };
      const g = run.allowEntry({ ...o, legKey: key }); if (!g.ok) return g;
      // one stock = one trade for the Discipline trade counter (its two halves are entered together)
      if (/B$/.test(key) && pro() && pro().disc) { const d = pro().disc; const t = d.trades; d.trades = Math.max(0, t - 1); try { return prevPre ? prevPre(o, opts) : { ok: true }; } finally { d.trades = t; } }
    }
    return prevPre ? prevPre(o, opts) : { ok: true };
  };
  const place1 = exec.place.bind(exec);
  exec.place = async (order, opts = {}) => {
    const r = await place1(order, opts); const key = legOfTag(order && order.tag);
    if (r.ok && key && !opts.exit && run) { run.markEntered(key); if (/B$/.test(key) && pro() && pro().disc && pro().disc.trades > 0) pro().disc.trades--; persist(); }
    return r;
  };

  // ---------- state ----------
  function streakOf(mode = 'paper') { return G.streak(S.goal.history, { mode }); }
  function legsForPnl() {
    return goalPlans().filter((x) => x.p.filledQty > 0).map(({ key, p }) => {
      const ex = S.goal.exits[key]; let exitQty = 0; let exitPrice = null;
      if (p.state === 'done' && p.exitPrice) { exitQty = p.filledQty; exitPrice = p.exitPrice; } else if (ex && ex.price) { exitQty = ex.qty; exitPrice = ex.price; }
      return { key, symbol: p.tradingsymbol, exchange: p.exchange, side: p.side, product: p.product, qty: p.filledQty, entry: p.fillPrice, exitQty, exitPrice };
    });
  }
  function pnlNow() { const legs = legsForPnl(); return { ...G.pnl(legs, (sym, l) => ltpOfSym(l.exchange, sym)), legs }; }
  function legView() {
    return goalPlans().map(({ key, p }) => ({ key, symbol: p.tradingsymbol, side: p.side, qty: p.qty, filled: p.filledQty || 0, fill: p.fillPrice || null, stop: p.stop && p.stop.trigger, target: p.target && p.target.price, state: p.state, outcome: p.outcome || (S.goal.exits[key] ? 'goal exit' : null), exitPrice: p.exitPrice || (S.goal.exits[key] || {}).price || null, ltp: ltpOfSym(p.exchange, p.tradingsymbol), trailing: !!(S.goal.trails || {})[key] }));
  }
  function view() {
    const s = S.goal.settings; const st = streakOf('paper');
    const plan = S.goal.plan ? { ...S.goal.plan, nonce: S.goal.plan.approvedAt ? undefined : S.goal.plan.nonce, legPlans: undefined } : null;
    return {
      settings: s, universes: G.UNIVERSES, mode: S.mode, now: now(), today: today(), market: market.status(now(), 'NSE'),
      feasibility: G.feasibility(s, { maxOrderValue: maxOrderValue(), rr: S.goal.plan && S.goal.plan.totals && S.goal.plan.totals.stop > 0 ? +(S.goal.plan.totals.target / S.goal.plan.totals.stop).toFixed(2) : 1.5 }),
      plan, run: run ? { ...run.toJSON(), pnl: pnlNow(), legs: legView() } : null,
      streak: st, liveStreak: streakOf('live'), liveGate: { need: G.liveGate(st).need, phrase: G.LIVE_EXTRA_PHRASE, livePhrase: 'type it to approve a LIVE plan' },
      history: S.goal.history.slice(-30).reverse(), backtest: S.goal.lastBacktest || null,
      rules: ['Only the trades in the approved plan are placed – a new setup needs a new approval.', 'Entry on trigger → broker stop-loss placed immediately → half booked at T1, stop on the rest trails from cost → rest exits at T2.', `Goal lock: net (realised + open, after charges) ≥ target → exit all Daily Goal trades and stop for the day.`, `Loss lock: net ≤ −max loss → exit all${s.lockLoss ? ' + Discipline Lock until the next session' : ''}.`, 'No new entries after 14:30; MIS squared off at 15:15.', 'Kill switch, RiskGuard limits, ≤3 orders/s and the audit log apply to every order. The AI can never approve a plan.'],
    };
  }

  // ---------- setup ----------
  function saveSettings(patch = {}) {
    if (run && run.state === 'running') throw new Error('Daily Goal is running – stop it before changing the setup.');
    const s = G.normalise({ ...S.goal.settings, ...patch }); if (s.errs.length) throw new Error(s.errs.join(' '));
    S.goal.settings = s.settings; if (S.goal.plan && !S.goal.plan.approvedAt) S.goal.plan = null; // settings changed → old draft plan is void
    audit({ kind: 'goal', action: 'settings', settings: { ...s.settings } }); save(); pushGoal(); return view();
  }

  // ---------- morning plan ----------
  async function candidates(s) {
    const notes = []; let insts = [];
    if (s.universe === 'watchlist') insts = await ctx.watchlist();
    else {
      try {
        const r = await ctx.eodScan({ universe: s.universe, top: 12 });
        const rows = [...(r.buys || []), ...(s.product === 'MIS' ? r.sells || [] : [])];
        insts = rows.map((x) => findSym('NSE', x.symbol)).filter(Boolean);
        if (!insts.length) throw new Error('no ideas from the scan');
      } catch (e) { notes.push(`${G.UNIVERSES[s.universe] || s.universe} scan unavailable (${String(e.message || e).slice(0, 80)}) – used your watchlist instead.`); insts = await ctx.watchlist(); }
    }
    const seen = new Set(); insts = insts.filter((i) => { const k = i.exchange + ':' + i.tradingsymbol; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 15);
    if (S.mode === 'live') insts = insts.filter((i) => Number(i.instrument_token) < 9000000);
    let badges = {}; try { badges = pro() ? await pro().H.riskBadges({ list: insts.map((i) => ({ exchange: i.exchange, tradingsymbol: i.tradingsymbol })) }) : {}; } catch { /* optional */ }
    let events = []; try { events = pro() ? (pro().H.radar({ cats: ['results', 'board_meeting'] }).items || []) : []; } catch { /* optional */ }
    const d = today(); const out = [];
    for (const inst of insts) {
      let st; try { st = await ctx.setupOf(inst, { intraday: s.product === 'MIS', allowShort: s.product === 'MIS' }); } catch (e) { out.push({ symbol: inst.tradingsymbol, reject: 'no data: ' + String(e.message || e).slice(0, 60) }); continue; }
      const bare = inst.tradingsymbol.replace(/^DEMO-/, '');
      const ev = events.find((x) => (x.symbol === inst.tradingsymbol || x.symbol === bare) && x.eventDate && String(x.eventDate).slice(0, 10) === d);
      const b = badges[`${inst.exchange}:${inst.tradingsymbol}`] || badges[`${inst.exchange}:${bare}`] || {};
      let maxQ = null; try { const c = await ctx.history(inst.instrument_token, 'day', 25); const adv = c.length ? c.slice(-20).reduce((a, x) => a + (x.volume || 0), 0) / Math.min(20, c.length) : 0; if (adv > 0) maxQ = universe.thinCap({ qty: 1e9, price: st.entry || 1, avgDailyVolume: adv, maxPctAdv: (S.thin && S.thin.maxPctAdv) || 0.5 }).qty; } catch { /* none */ }
      const t = st.targets || [];
      out.push({
        symbol: inst.tradingsymbol, exchange: inst.exchange, instrument_token: inst.instrument_token, demo: Number(inst.instrument_token) >= 9000000,
        side: st.direction === 'BUY' || st.direction === 'SELL' ? st.direction : null, entryType: st.entryType, trigger: st.trigger, entry: st.entry, stop: st.stop, targets: [t[0], t[1] || t[0]], t1: t[0], t2: t[1] || t[0],
        confidence: st.confidence, reasons: (st.reasons || []).slice(0, 4), warnings: (st.warnings || []).slice(0, 3), eventRisk: st.eventRisk, eventToday: !!ev, eventTitle: ev && ev.title,
        riskLevel: b.level, riskTop: b.top, actionable: st.actionable !== false && (st.direction === 'BUY' || st.direction === 'SELL'), maxQty: maxQ, preopen: st.preopen || null,
      });
    }
    return { cands: out, notes };
  }
  async function build({ auto = false } = {}) {
    if (run && run.state === 'running') throw new Error('Daily Goal is already running today – stop it first to build a new plan.');
    if (building) return building;
    building = (async () => {
      const s = S.goal.settings; const { cands, notes } = await candidates(s);
      const sized = G.sizePlan(cands.filter((c) => !c.reject), s, { maxOrderValue: maxOrderValue(), maxQty: maxQty() });
      const plan = {
        id: 'goal' + now().toString(36), date: today(), mode: S.mode, builtAt: now(), auto, nonce: crypto.randomBytes(12).toString('hex'),
        settings: { ...s }, trades: sized.trades.map((t) => ({ ...t, planLtp: ltpOfSym(t.exchange, t.symbol) })), totals: sized.totals, feasible: sized.feasible, ok: sized.ok,
        messages: [...notes, ...sized.messages], skipped: [...cands.filter((c) => c.reject).map((c) => ({ symbol: c.symbol, why: c.reject })), ...sized.skipped],
        demo: sized.trades.some((t) => t.demo || Number(t.instrument_token) >= 9000000), session: market.status(now(), 'NSE').session,
      };
      plan.hash = G.planHash(plan); S.goal.plan = plan; S.goal.exits = {}; S.goal.trails = {};
      if (run && run.state !== 'running') run = null;
      audit({ kind: 'goal', action: 'plan_built', id: plan.id, trades: plan.trades.map((t) => `${t.side} ${t.qty} ${t.symbol}`), target: plan.totals.target, stop: plan.totals.stop, auto });
      save(); pushGoal(); return view();
    })();
    try { return await building; } finally { building = null; }
  }

  // ---------- one approval ----------
  async function approve({ planId, hash, nonce, isTrusted, typed } = {}) {
    const plan = S.goal.plan;
    const chk = G.checkApproval(plan, { planId, hash, nonce, origin: 'user', userInput: ctx.recentInput('trading'), isTrusted }, { now: now(), mode: S.mode, ltpOf: (t) => ltpOfSym(t.exchange, t.symbol) });
    if (!chk.ok) { audit({ kind: 'goal', action: 'approve_refused', code: chk.code, reason: chk.reason }); throw new Error(chk.reason); }
    if (guard.killed) throw new Error('Kill switch is ON – resume trading first.');
    if (pro() && pro().disc && pro().disc.lock) throw new Error(`Discipline Lock is ON until ${pro().disc.lock.until} – no new plan today.`);
    if (!plan.trades.length) throw new Error('This plan has no trades to approve.');
    if (S.mode === 'live') {
      const gate = G.liveGate(streakOf('paper'), typed); if (!gate.ok) throw new Error(`LIVE Daily Goal with fewer than ${G.MIN_PAPER_DAYS} paper days or negative paper net: type exactly "${gate.phrase}" to approve.`);
      const ok = await ctx.confirmLive('Approve Daily Goal plan – LIVE (real money)?', `${plan.trades.length} trade(s): ${plan.trades.map((t) => `${t.side} ${t.qty} ${t.symbol} entry ₹${t.entry} SL ₹${t.stop}`).join('; ')}.\nAt target ≈ ₹${plan.totals.target}, at stop ≈ −₹${Math.abs(plan.totals.stop)} after charges. Jiv will place, trail and exit these orders by itself until 15:15.`);
      if (!ok) throw new Error('Cancelled.');
    }
    plan.usedNonce = plan.nonce; plan.nonce = null; plan.approvedAt = now(); plan.approvedMode = S.mode;
    S.goal.exits = {}; S.goal.trails = {}; S.goal.recorded = null;
    run = new G.GoalRun(plan, { now }); run.log(`Plan approved by you (${S.mode.toUpperCase()}).`);
    const s = plan.settings; const msgs = [];
    if (s.lockLoss && pro() && pro().disc) {
      const cur = Number(pro().disc.limits.maxLoss) || 0;
      if (!cur || cur > s.maxLoss) { try { const r = pro().disc.setLimits({ maxLoss: s.maxLoss }); if (r && r.refused && r.refused.length) msgs.push(r.refused[0].reason); else msgs.push(`Discipline Lock max daily loss set to ₹${s.maxLoss}.`); } catch (e) { msgs.push('Discipline limit not changed: ' + e.message); } }
    }
    plan.legPlans = []; approving = true;
    try {
      const open = Date.parse(today() + 'T09:15:00+05:30');
      for (const t of plan.trades) {
        for (const [leg, qty, tgt] of [['A', t.legA, t.t1], ['B', t.legB, t.t2]]) {
          if (!(qty > 0)) continue; const key = `${t.n}${leg}`;
          const sl = t.entryType === 'SL'; // momentum setups: Jiv watches the trigger, then sends a LIMIT at the entry price
          const input = {
            mode: 'local', exchange: t.exchange, tradingsymbol: t.symbol, side: t.side, qty, product: t.product,
            entry: { type: 'LIMIT', price: t.entry }, when: sl ? { type: t.side === 'BUY' ? 'ltp_above' : 'ltp_below', level: t.trigger } : { type: 'open' },
            stop: { type: 'SL-M', trigger: t.stop }, target: { price: tgt }, notBefore: open, note: `Daily Goal ${plan.id} leg ${key}`,
          };
          try {
            const p = await ctx.planCreate(input); p.goal = { planId: plan.id, key }; p.prebuilt.entry = { ...p.prebuilt.entry, tag: TAG + key };
            plan.legPlans.push({ key, planId: p.id });
            await ctx.planArm(p.id, { confirmed: true });
          } catch (e) { msgs.push(`${t.symbol} leg ${key}: ${e.message}`); run.log(`leg ${key} not armed: ${e.message}`); }
        }
      }
    } finally { approving = false; }
    if (!plan.legPlans.length) { run.end('stopped', 'No leg could be armed: ' + msgs.join(' ')); }
    audit({ kind: 'goal', action: 'approved', id: plan.id, mode: S.mode, legs: plan.legPlans.map((x) => x.key), target: plan.totals.target, stop: plan.totals.stop, origin: 'user', notes: msgs });
    notify('Daily Goal running', `${plan.trades.length} approved trade(s), target ₹${plan.settings.target}, max loss ₹${plan.settings.maxLoss}. ${S.mode === 'live' ? 'LIVE – real money.' : 'PAPER.'}`);
    persist(); pushGoal(); return { ...view(), notes: msgs };
  }

  // ---------- run loop ----------
  const pendingExits = new Map();
  async function placeExit(key, p, why) {
    const qty = Number(p.filledQty) || 0; if (!qty) return;
    const lt = ltpOfSym(p.exchange, p.tradingsymbol);
    const o = { exchange: p.exchange, tradingsymbol: p.tradingsymbol, transaction_type: p.side === 'BUY' ? 'SELL' : 'BUY', quantity: qty, product: p.product, order_type: 'MARKET', validity: 'DAY', tag: 'jivgoalx', market_protection: S.marketProtection };
    let r = null; for (let i = 0; i < 4; i++) { r = await exec.place(o, { variety: 'regular', source: 'goal', exit: true, ltp: lt, meta: { protective: true, goal: key } }); if (r.ok || r.code !== 'rate') break; await sleep(350); }
    if (r && r.ok) { S.goal.exits[key] = { qty, price: lt, orderId: String(r.order_id), why, at: now() }; pendingExits.delete(key); }
    else if (r && r.code === 'rate') pendingExits.set(key, { p, why }); // ≤3 orders/s: retried on the next loop tick
    else notify(`Daily Goal exit failed: ${p.tradingsymbol}`, (r && r.reason) || 'unknown', true);
  }
  async function exitGoal(why) {
    for (const { key, p } of goalPlans()) {
      if (FINAL.has(p.state) && !(p.state === 'cancelled' && p.filledQty && !S.goal.exits[key] && p.cancelling)) continue;
      const wasLive = LIVE_LEG.has(p.state);
      await ctx.doActions(planner.cancel(p.id, { exits: true }));
      const tr = (S.goal.trails || {})[key]; if (tr && pro()) { try { pro().tm.remove(tr); } catch { /* ignore */ } }
      if (wasLive) await placeExit(key, p, why);
    }
    audit({ kind: 'goal', action: 'exit_all', why });
  }
  async function cancelEntries() { for (const { p } of goalPlans()) if (['draft', 'armed', 'entry_pending', 'entry_open'].includes(p.state)) await ctx.doActions(planner.cancel(p.id)); }
  function trailAfterT1() {
    if (!pro() || !pro().tm) return; S.goal.trails = S.goal.trails || {};
    const byN = {}; for (const x of goalPlans()) (byN[x.key.slice(0, -1)] = byN[x.key.slice(0, -1)] || {})[x.key.slice(-1)] = x;
    for (const n of Object.keys(byN)) {
      const A = byN[n].A; const B = byN[n].B; if (!A || !B || S.goal.trails[B.key]) continue;
      if (!(A.p.state === 'done' && A.p.outcome === 'target' && B.p.state === 'protected' && B.p.orders.sl)) continue;
      const R = Math.abs(Number(B.p.fillPrice) - Number(B.p.stop.trigger)); const inst = findSym(B.p.exchange, B.p.tradingsymbol);
      const it = pro().tm.add({ orderId: String(B.p.orders.sl), sym: `${B.p.exchange}:${B.p.tradingsymbol}`, side: B.p.side === 'BUY' ? 'long' : 'short', qty: B.p.filledQty, stop: Number(B.p.stop.trigger), mode: 'points', value: +R.toFixed(2), tick: (inst && inst.tick_size) || 0.05, variety: 'regular', orderType: 'SL-M' });
      S.goal.trails[B.key] = it.id; run.log(`T1 hit on ${B.p.tradingsymbol} – half booked; stop on the rest now trails ${R.toFixed(2)} pts behind the best price (≥ cost).`);
      audit({ kind: 'goal', action: 'trail', leg: B.key, points: R });
    }
  }
  function record() {
    if (!run || run.state === 'running' || !S.goal.plan || S.goal.recorded === S.goal.plan.id || !S.goal.plan.approvedAt) return;
    const { net, legs } = pnlNow(); const plan = S.goal.plan;
    const trades = plan.trades.map((t) => {
      const L = legs.filter((l) => l.key.slice(0, -1) === String(t.n)); if (!L.length) return null;
      const one = G.pnl(L, (sym, l) => ltpOfSym(l.exchange, sym)); const fill = L[0].entry; const sg = t.side === 'BUY' ? 1 : -1;
      return { symbol: t.symbol, net: one.net, slipPct: fill && t.entry ? +((sg * (fill - t.entry)) / t.entry * 100).toFixed(3) : null };
    }).filter(Boolean);
    const outcome = run.state === 'goal_hit' ? 'goal' : run.state === 'loss_hit' ? 'loss' : 'none';
    S.goal.history.push({ date: plan.date, mode: plan.approvedMode || plan.mode, outcome, net, trades, state: run.state, demo: !!plan.demo, planId: plan.id });
    if (S.goal.history.length > 400) S.goal.history.shift();
    S.goal.recorded = plan.id; audit({ kind: 'goal', action: 'day_recorded', outcome, net, mode: plan.approvedMode || plan.mode });
  }
  async function loop() {
    if (busy) return; busy = true;
    try {
      for (const [k, v] of [...pendingExits]) { pendingExits.delete(k); if (!S.goal.exits[k]) await placeExit(k, v.p, v.why); }
      const s = S.goal.settings;
      if (!run || run.state !== 'running') {
        if (s.autoBuild && !SMOKE && G.morningDue(now(), { builtDate: S.goal.plan && S.goal.plan.date })) {
          try { await build({ auto: true }); notify('Daily Goal: morning plan ready', 'Open Jiv Trade ▸ Daily Goal to review and approve it (nothing is placed until you click Approve).'); } catch (e) { audit({ kind: 'goal', action: 'auto_build', error: e.message }); }
        }
        return;
      }
      if (guard.killed) { run.stop('Kill switch – Daily Goal stopped (protective stop-losses kept).'); record(); persist(); pushGoal(); return; }
      if (run.plan.date !== today()) { run.end('done', 'Day over.'); record(); persist(); pushGoal(); return; }
      trailAfterT1();
      const { net } = pnlNow(); const gp = goalPlans();
      const allDone = gp.length > 0 && gp.every((x) => FINAL.has(x.p.state)) && gp.every((x) => !(x.p.filledQty && !(x.p.state === 'done' || S.goal.exits[x.key])));
      const acts = run.evaluate({ net, allDone });
      for (const a of acts) {
        if (a.op === 'exitAll') await exitGoal(a.reason === 'goal' ? 'goal reached' : 'loss limit');
        else if (a.op === 'cutoff') await cancelEntries();
        else if (a.op === 'squareoff') await exitGoal('15:15 MIS square-off');
        else if (a.op === 'lock' && pro() && pro().disc) {
          const d = pro().disc; if (!d.lock) { d.lock = { reason: `Daily Goal loss limit ₹${s.maxLoss} hit`, at: now(), pnl: net, until: nextTradingDay(d.day || today()) }; try { await pro().lockdown({ op: 'lock', reason: d.lock.reason, pnl: net, until: d.lock.until }); } catch (e) { audit({ kind: 'goal', action: 'lock', error: e.message }); } }
        }
        if (a.op === 'end' || a.op === 'exitAll') { notify(run.state === 'goal_hit' ? 'Daily Goal reached 🎯' : run.state === 'loss_hit' ? 'Daily Goal: loss limit hit' : 'Daily Goal finished', run.reason || '', run.state === 'loss_hit'); }
      }
      if (acts.length) { record(); persist(); pushGoal(); }
    } catch (e) { audit({ kind: 'goal', action: 'loop', error: e.message }); } finally { busy = false; }
  }
  function onOrderUpdate(u) {
    for (const [key, ex] of Object.entries(S.goal.exits || {})) if (ex.orderId === String(u.order_id) && u.status === 'COMPLETE' && u.average_price) { ex.price = Number(u.average_price); ex.qty = Number(u.filled_quantity) || ex.qty; S.goal.exits[key] = ex; save(); }
  }
  async function stopRun({ isTrusted, exit = true } = {}) {
    if (!isTrusted || !ctx.recentInput('trading')) throw new Error('Stopping Daily Goal needs a real click.');
    if (!run || run.state !== 'running') return view();
    await cancelEntries(); if (exit) await exitGoal('stopped by you');
    run.stop(exit ? 'Stopped by you – Daily Goal trades exited.' : 'Stopped by you – pending entries cancelled; open trades keep their stop-loss/target.');
    audit({ kind: 'goal', action: 'stopped', exit }); record(); persist(); pushGoal(); return view();
  }

  // ---------- test on past data ----------
  async function backtestH({ days = 60 } = {}) {
    const d = Math.max(10, Math.min(250, Math.floor(Number(days) || 60))); const s = S.goal.settings;
    const series = {}; let source = ''; let demo = false;
    const kiteOk = !!ctx.getKite();
    if (kiteOk) {
      let insts = []; try { const { cands } = await candidates(s); insts = cands.filter((c) => !c.demo && c.instrument_token).map((c) => findSym(c.exchange, c.symbol)).filter(Boolean); } catch { /* fall back */ }
      if (!insts.length) insts = (await ctx.watchlist()).filter((i) => Number(i.instrument_token) < 9000000);
      for (const i of insts.slice(0, 15)) { try { const c = await ctx.history(i.instrument_token, 'day', Math.ceil((d + 70) * 1.5)); if (c.length > 70) series[i.tradingsymbol] = c; } catch { /* skip */ } }
      source = `Kite historical daily candles (${Object.keys(series).length} stocks from your ${G.UNIVERSES[s.universe] || s.universe} picks)`;
    }
    if (!Object.keys(series).length && !sim.enabled()) throw new Error(kiteOk ? 'No historical candles were available from Kite for your picks. Try again later.' : 'Backtest needs market history: connect Zerodha Kite (Trade → Connect) first.');
    if (!Object.keys(series).length) {
      demo = true; const f = new sim.DemoFeed({ seed: 20261014 }); const end = now();
      for (const x of sim.DEMO) series[x.tradingsymbol] = f.candles(x, Math.ceil((d + 70) * 1.45), 86400, end).filter((c) => { const t = market.ist(c.time * 1000); return t.dow > 0 && t.dow < 6; });
      source = 'DEMO – synthetic random-walk candles for the 5 demo stocks (no Kite login). Numbers show how the engine behaves, NOT real market results.';
    }
    const r = G.backtest(series, s, { days: d, maxOrderValue: maxOrderValue() });
    const out = { ...r, source, demo, at: now(), settings: { ...s }, rows: (r.rows || []).slice(-120) };
    if (demo) out.caveats = ['DEMO data: synthetic prices, not real stocks.', ...(r.caveats || [])];
    S.goal.lastBacktest = { ...out, rows: out.rows.slice(-40) }; audit({ kind: 'goal', action: 'backtest', days: d, demo, net: r.net }); save(); return out;
  }

  const H = {
    goalState: () => view(),
    goalSave: (patch) => saveSettings(patch || {}),
    goalBuild: () => build({}),
    goalApprove: (o) => approve(o || {}),
    goalStop: (o) => stopRun(o || {}),
    goalBacktest: (o) => backtestH(o || {}),
    goalDiscard: () => { if (run && run.state === 'running') throw new Error('Stop the running plan first.'); S.goal.plan = null; run = null; persist(); pushGoal(); return view(); },
  };
  function start() { if (timer) return; timer = setInterval(() => { loop(); }, 1000); if (timer.unref) timer.unref(); }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  return { H, start, stop, loop, onOrderUpdate, view, build, approve, backtest: backtestH, run: () => run, isApproving: () => approving, legOfTag };
}
module.exports = { createGoal, legOfTag, TAG };
