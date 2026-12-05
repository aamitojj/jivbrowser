'use strict';
/* Jiv Trade v0.7 – Daily Goal mode: setup + feasibility, the morning plan, ONE approval (a real click; LIVE adds the
   live confirm), the running day (goal lock / loss lock / 14:30 / 15:15), the practice streak and "Test on past data".
   Talks to main only via window.trd; the plan's nonce/hash are echoed back so main can bind the approval to exactly
   what is on screen. Chat/AI can never approve. */
(function () {
  const J = window.J; const { T, h, card, table, num, sel, kv, toast, call, inr, cls, tm, S, V, errText } = J;
  const render = () => J.render();
  const rs = (x, d = 0) => (x == null ? '–' : (x < 0 ? '−₹' : '₹') + inr(Math.abs(x), d));
  const note = (t, c = 'mut') => h('div', { class: c, style: 'font-size:11px;margin-top:6px' }, t);
  const STATE = { running: ['RUNNING', 'up'], goal_hit: ['🎯 GOAL HIT – stopped for the day', 'up'], loss_hit: ['🛑 LOSS LIMIT HIT – stopped, Discipline Lock ON', 'dn'], squared_off: ['MIS squared off at 15:15', ''], done: ['All trades finished', ''], stopped: ['Stopped', 'warn'] };
  const LEG = { armed: 'waiting for trigger', entry_pending: 'sending entry', entry_open: 'entry open', protecting: 'placing SL', protected: 'in trade (SL live)', unprotected: '⚠ SL NOT placed', done: 'closed', cancelled: 'cancelled', rejected: 'rejected', error: 'error', draft: 'draft' };
  let chart = null;
  const dropChart = () => { if (chart) { try { chart.remove(); } catch { /* ignore */ } chart = null; } };

  T.on('trd:goal', () => { if (S.tab === 'goal' && !document.activeElement.matches('input,select')) render(); });

  function setupCard(g) {
    const s = g.settings; const running = g.run && g.run.state === 'running'; const f = {};
    f.target = num(s.target, 90); f.maxLoss = num(s.maxLoss, 90); f.capital = num(s.capital, 110); f.maxTrades = num(s.maxTrades, 50);
    f.universe = sel(Object.entries(g.universes), s.universe); f.product = sel([['MIS', 'MIS (intraday)'], ['CNC', 'CNC (delivery)']], s.product);
    const lock = h('input', { type: 'checkbox', checked: s.lockLoss }); const auto = h('input', { type: 'checkbox', checked: s.autoBuild });
    for (const x of Object.values(f)) if (running) x.disabled = true;
    const F = g.feasibility;
    return card(['Setup', h('span', { class: 'mut', style: 'font-weight:400;margin-left:8px' }, 'your rules for today')],
      h('div', { class: 'row' }, h('label', {}, 'Daily target ₹', f.target), h('label', {}, 'Max daily loss ₹', f.maxLoss), h('label', {}, 'Capital ₹', f.capital), h('label', {}, 'Max trades', f.maxTrades)),
      h('div', { class: 'row' }, h('label', {}, 'Stocks from', f.universe), h('label', {}, 'Product', f.product)),
      h('div', { class: 'row' }, h('label', {}, lock, 'Loss limit also switches on the Discipline Lock (no new entries until the next session)')),
      h('div', { class: 'row' }, h('label', {}, auto, 'Build the plan automatically at ~09:08–09:14 (you still approve it)')),
      h('div', { class: 'row' }, h('button', { class: 'pri', id: 'goalSave', disabled: running, onclick: async () => { const p = {}; for (const k of ['target', 'maxLoss', 'capital', 'maxTrades']) p[k] = Number(f[k].value); p.universe = f.universe.value; p.product = f.product.value; p.lockLoss = lock.checked; p.autoBuild = auto.checked; await call('goalSave', p, 'Daily Goal setup saved.'); render(); } }, 'Save setup'),
        running ? h('span', { class: 'mut' }, 'Locked while the plan is running.') : h('span', { class: 'mut' }, 'Max loss must be ≤ target.')),
      h('h4', {}, 'Is this realistic?'),
      h('div', { class: 'goal-feas' }, (F.lines || []).map((l) => h('div', {}, l))),
      (F.warns || []).map((w) => h('div', { class: 'warn', style: 'margin-top:6px' }, '⚠ ' + w)),
      kv([['Target as % of capital', (F.pctOfCapital ?? '–') + '%/day', F.pctOfCapital > 0.5 ? 'dn' : ''], ['Win rate needed to break even', (F.breakevenWinRate ?? '–') + '%'], ['Reward : risk assumed', '1 : ' + F.rr], ['Est. charges per trade', rs(F.estCharges, 2)]]),
      note(F.label || 'Plain maths, not advice.'));
  }

  function planCard(g) {
    const p = g.plan; const running = g.run && g.run.state === 'running';
    const build = h('button', { id: 'goalBuild', class: p && !p.approvedAt ? '' : 'pri', disabled: running, onclick: async (e) => { if (!e.isTrusted) return; e.target.disabled = true; try { await call('goalBuild'); } finally { render(); } } }, p && !p.approvedAt ? '↻ Rebuild plan' : "Build today's plan");
    if (!p) return card("Today's plan", h('p', {}, 'Jiv scans the pre-open, setups, risk badges, Event Radar (skips stocks with results today) and liquidity, then proposes at most your max trades.'), h('div', { class: 'row' }, build), note('Nothing is placed until you click Approve.'));
    const rows = p.trades.map((t) => h('tr', {},
      h('td', {}, h('span', { class: 'strong' }, t.symbol), t.riskLevel ? h('span', { class: 'mut' }, ' · risk ' + t.riskLevel) : null),
      h('td', { class: t.side === 'BUY' ? 'up' : 'dn' }, t.side),
      h('td', { class: 'n' }, t.entryType === 'SL' ? `above ${inr(t.trigger)} → ${inr(t.entry)}` : inr(t.entry)),
      h('td', { class: 'n dn' }, inr(t.stop)), h('td', { class: 'n up' }, inr(t.t1)), h('td', { class: 'n up' }, inr(t.t2)),
      h('td', { class: 'n' }, `${t.qty}`, h('div', { class: 'mut', style: 'font-size:10px' }, `${t.legA} @T1 + ${t.legB} @T2`)),
      h('td', { class: 'n' }, rs(t.capital)), h('td', { class: 'n up' }, rs(t.netAtTarget)), h('td', { class: 'n dn' }, rs(t.netAtStop)),
      h('td', { class: 'goal-why' }, (t.reasons || []).join(' · '), (t.warnings || []).length ? h('div', { class: 'warn' }, t.warnings.join(' · ')) : null)));
    const approved = !!p.approvedAt; const live = g.mode === 'live';
    const typed = h('input', { id: 'goalTyped', placeholder: g.liveGate.phrase, style: 'width:240px' });
    const approve = h('button', { id: 'goalApprove', class: 'pri big', disabled: approved || !p.trades.length, onclick: async (e) => {
      const btn = e.currentTarget; btn.disabled = true;
      try { await T.invoke('goalApprove', { planId: p.id, hash: p.hash, nonce: p.nonce, isTrusted: e.isTrusted, typed: typed.value }); toast(live ? 'LIVE plan approved – Jiv is running it.' : 'Plan approved – running in PAPER.'); } catch (err) { toast(errText(err), 'err'); } finally { render(); }
    } }, approved ? `Approved ${tm(p.approvedAt)}` : live ? `Approve LIVE plan (${p.trades.length} trade${p.trades.length > 1 ? 's' : ''})` : `Approve plan (${p.trades.length} trade${p.trades.length > 1 ? 's' : ''}) – PAPER`);
    return card(["Today's plan", h('span', { class: 'mut', style: 'font-weight:400;margin-left:8px' }, `${p.date} · built ${tm(p.builtAt)}${p.auto ? ' (auto)' : ''} · ${p.mode.toUpperCase()}${p.demo ? ' · DEMO stocks' : ''}`)],
      (p.messages || []).map((m) => h('div', { class: /Not possible|error/i.test(m) ? 'warn' : 'mut', style: 'margin-bottom:6px' }, m)),
      table(['Stock', 'Side', 'Entry ₹', 'Stop ₹', 'T1 ₹', 'T2 ₹', 'Qty', 'Capital ₹', '₹ at target', '₹ at stop', 'Why'], rows, 'No trade today.'),
      p.trades.length ? h('div', { class: 'row goal-tot' }, h('span', {}, 'All targets: ', h('b', { class: 'up' }, rs(p.totals.target))), h('span', {}, 'All stops: ', h('b', { class: 'dn' }, rs(-p.totals.stop))), h('span', {}, 'Capital/margin used: ', h('b', {}, rs(p.totals.capital))), h('span', { class: 'mut' }, 'after brokerage, STT, exchange, GST, stamp')) : null,
      (p.skipped || []).length ? h('details', {}, h('summary', { class: 'mut' }, `Skipped ${p.skipped.length} stock(s)`), h('ul', {}, p.skipped.slice(0, 15).map((x) => h('li', {}, `${x.symbol}: ${x.why}`)))) : null,
      h('div', { class: 'row', style: 'margin-top:10px' }, approved ? null : build, live && !approved && g.liveGate.need ? h('label', { class: 'warn' }, `Type "${g.liveGate.phrase}"`, typed) : null, h('span', { class: 'grow' }),
        !approved ? h('button', { onclick: async (e) => { if (e.isTrusted) { await call('goalDiscard'); render(); } } }, 'Discard') : null, approve),
      note(approved ? 'This plan is used. A new setup needs a new plan and a new approval.' : `One click approves exactly these ${p.trades.length} trade(s) for today – nothing else. ${live ? 'LIVE: real money; the live confirmation dialog follows.' : 'PAPER: simulated fills, no real orders.'} The AI/chat can never approve.`));
  }

  function runCard(g) {
    const r = g.run; if (!r) return null; const s = g.plan ? g.plan.settings : g.settings; const [lab, c] = STATE[r.state] || [r.state, ''];
    const net = r.pnl.net; const pctT = Math.max(0, Math.min(100, (net / s.target) * 100)); const pctL = Math.max(0, Math.min(100, (-net / s.maxLoss) * 100));
    const legs = (r.legs || []).map((l) => h('tr', {}, h('td', {}, l.key), h('td', { class: 'strong' }, l.symbol), h('td', { class: l.side === 'BUY' ? 'up' : 'dn' }, l.side), h('td', { class: 'n' }, `${l.filled}/${l.qty}`), h('td', { class: 'n' }, l.fill ? inr(l.fill) : '–'), h('td', { class: 'n dn' }, l.stop ? inr(l.stop) : '–'), h('td', { class: 'n up' }, l.target ? inr(l.target) : '–'), h('td', { class: 'n' }, l.ltp ? inr(l.ltp) : '–'), h('td', {}, LEG[l.state] || l.state, l.outcome ? ` · ${l.outcome}${l.exitPrice ? ' @ ' + inr(l.exitPrice) : ''}` : '', l.trailing ? ' · trailing SL' : '')));
    const stopNow = async (e, exit) => { if (!e.isTrusted) return; J.closeModal(); await call('goalStop', { isTrusted: true, exit }, exit ? 'Daily Goal stopped and its positions exited.' : 'Daily Goal stopped – open positions keep their stop-loss.'); render(); };
    const stop = r.state === 'running' ? h('button', { id: 'goalStop', class: 'danger', onclick: (e) => { if (!e.isTrusted) return; J.openModal(h('div', { class: 'modal', style: 'width:440px' }, h('h3', {}, 'Stop Daily Goal for today?'), h('p', {}, 'Unfilled entries are cancelled and no new Daily Goal trade is placed today.'), h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { id: 'goalStopKeep', onclick: (ev) => stopNow(ev, false) }, 'Stop, keep positions (SL stays)'), h('button', { id: 'goalStopExit', class: 'danger', onclick: (ev) => stopNow(ev, true) }, 'Stop and exit at market')))); } }, 'Stop for today') : null;
    return card(['Running day', h('span', { class: 'pill ' + (c === 'up' ? 'ok' : c === 'dn' ? 'bad' : '') , style: 'margin-left:8px' }, lab)],
      h('div', { class: 'grid g4' },
        h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Net today (after charges)'), h('div', { class: 'v ' + cls(net) }, rs(net, 2)), h('div', { class: 's mut' }, `booked ${rs(r.pnl.realised, 2)} · open ${rs(r.pnl.mtm, 2)}`)),
        h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'To goal'), h('div', { class: 'v' }, rs(s.target)), h('div', { class: 'goalbar' }, h('i', { class: 'up', style: `width:${pctT}%` }))),
        h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Loss limit'), h('div', { class: 'v' }, rs(-s.maxLoss)), h('div', { class: 'goalbar' }, h('i', { class: 'dn', style: `width:${pctL}%` }))),
        h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Clock'), h('div', { class: 'v', style: 'font-size:16px' }, 'no entries after 14:30'), h('div', { class: 's mut' }, s.product === 'MIS' ? 'MIS squared off 15:15' : 'CNC: held overnight'))),
      table(['Leg', 'Stock', 'Side', 'Qty', 'Fill ₹', 'Stop ₹', 'Target ₹', 'LTP ₹', 'Status'], legs),
      h('div', { class: 'row', style: 'margin-top:8px' }, h('span', { class: 'grow' }), stop),
      h('details', { open: r.state !== 'running' }, h('summary', { class: 'mut' }, 'Event log'), h('div', { class: 'goal-log' }, (r.events || []).slice(-14).reverse().map((x) => h('div', {}, h('span', { class: 'mut' }, tm(x.t) + ' '), x.msg)))));
  }

  function streakCard(g) {
    const st = g.streak;
    return card('Practice streak (PAPER)', h('div', { class: st.ready ? 'goal-ok' : 'goal-banner' }, st.banner),
      kv([['Paper days', st.days], ['Target days', st.goalDays, 'up'], ['Loss-limit days', st.lossDays, 'dn'], ['Net', rs(st.net, 0), cls(st.net)], ['Win rate (trades)', st.winRate == null ? '–' : st.winRate + '%'], ['Avg slippage', st.avgSlippagePct == null ? '–' : st.avgSlippagePct + '%'], ['Expectancy / trade', rs(st.expectancy, 0), cls(st.expectancy)]]),
      g.liveStreak && g.liveStreak.days ? note(`LIVE so far: ${g.liveStreak.days} day(s), net ${rs(g.liveStreak.net)}`) : null,
      table(['Date', 'Mode', 'Outcome', 'Net ₹', 'Trades'], (g.history || []).slice(0, 10).map((d) => h('tr', {}, h('td', {}, d.date), h('td', {}, d.mode.toUpperCase()), h('td', { class: d.outcome === 'goal' ? 'up' : d.outcome === 'loss' ? 'dn' : '' }, d.outcome === 'goal' ? 'target hit' : d.outcome === 'loss' ? 'loss limit' : d.state || 'neither'), h('td', { class: 'n ' + cls(d.net) }, inr(d.net)), h('td', { class: 'n' }, (d.trades || []).length))), 'No Daily Goal days yet – approve a plan in PAPER to start the streak.'));
  }

  function backtestCard(g) {
    const b = g.backtest; const days = num((b && b.days) || 60, 70);
    const run = h('button', { id: 'goalBt', onclick: async (e) => { if (!e.isTrusted) return; e.target.disabled = true; e.target.textContent = 'Testing…'; try { await call('goalBacktest', { days: Number(days.value) || 60 }); } finally { render(); } } }, 'Test on past data');
    const body = [h('div', { class: 'row' }, h('label', {}, 'Last', days, 'trading days'), run, h('span', { class: 'mut' }, 'same rules, same sizing, your current setup'))];
    if (b && b.ok) {
      const chartEl = h('div', { class: 'goal-eq' });
      body.push(b.demo ? h('div', { class: 'goal-banner' }, 'DEMO RESULT – synthetic prices, not real stocks') : null,
        note(b.source),
        kv([['Days tested', b.days], ['Hit target', b.goalDays, 'up'], ['Hit loss limit', b.lossDays, 'dn'], ['Neither', b.neitherDays], ['No trade', b.noTradeDays], ['Net', rs(b.net, 0), cls(b.net)], ['Max drawdown', rs(-b.maxDrawdown, 0), 'dn'], ['Trades / win rate', `${b.trades} / ${b.winRate == null ? '–' : b.winRate + '%'}`]]),
        chartEl, h('ul', { class: 'goal-cav' }, (b.caveats || []).map((c) => h('li', {}, c))));
      setTimeout(() => {
        dropChart(); if (!window.LightweightCharts || !chartEl.isConnected) return; const LC = window.LightweightCharts; const css = getComputedStyle(document.body);
        chart = LC.createChart(chartEl, { autoSize: true, layout: { background: { color: 'transparent' }, textColor: css.getPropertyValue('--mut') }, grid: { vertLines: { visible: false }, horzLines: { color: css.getPropertyValue('--line') } }, timeScale: { borderVisible: false }, rightPriceScale: { borderVisible: false } });
        const pts = b.curve.map((c) => ({ time: c.date, value: c.equity }));
        chart.addSeries(LC.BaselineSeries || LC.LineSeries, LC.BaselineSeries ? { baseValue: { type: 'price', price: 0 }, lineWidth: 2 } : { lineWidth: 2, color: '#3d7bf7' }).setData(pts);
        chart.timeScale().fitContent();
      }, 0);
    } else if (b && !b.ok) body.push(h('div', { class: 'warn' }, (b.errs || []).join(' ')));
    return card('Test on past data', ...body);
  }

  V.goal = async (root) => {
    dropChart(); const g = await call('goalState');
    root.append(h('div', { class: 'row', style: 'margin:0 0 12px' }, h('span', { class: 'strong', style: 'font-size:18px' }, '🎯 Daily Goal'), J.modeBadge(), h('span', { class: 'grow' }), h('span', { class: 'advice' }, 'A target is a discipline tool, not a promise – most days will not hit it exactly.')),
      g.mode === 'paper' ? null : h('div', { class: 'lockbanner' }, 'LIVE mode – an approved plan places REAL orders with real money.'),
      !g.streak.ready ? h('div', { class: 'goal-banner' }, g.streak.banner) : null,
      runCard(g),
      h('div', { class: 'grid g2' }, setupCard(g), streakCard(g)),
      planCard(g),
      backtestCard(g),
      card('Rules Jiv follows', h('ul', {}, (g.rules || []).map((x) => h('li', {}, x)))));
  };
})();
