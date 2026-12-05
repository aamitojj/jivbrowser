'use strict';
/* Jiv Trade – secondary views (ported from v0.5.0 and restyled). Uses helpers from ui.js (window.J). */
(function () {
  const { T, h, card, table, num, sel, toast, call, safe, inr, pct, cls, tm, S, symbolPicker, newsList, setupView, condEditor, showModal } = window.J; const V = window.J.V;
  const render = () => window.J.render(); const refresh = () => window.J.refresh(); const go = (t) => window.J.go(t);

  V.intel = async (root) => {
    const out = h('div'); const newsEl = h('div'); const intraday = h('input', { type: 'checkbox' }); const aiEl = h('div', { class: 'mut' }, 'Optional: summarise headlines with your AI provider. Only headlines and public metadata are sent – never keys, account or profile data.');
    let inst = S.selected;
    const run = async () => {
      if (!inst) { out.replaceChildren(h('div', { class: 'mut' }, 'Pick a symbol.')); return; }
      out.replaceChildren(h('div', { class: 'mut' }, `Building setup for ${inst.tradingsymbol} (technicals, depth, pre-open, post-close score, news, event risk)…`)); newsEl.replaceChildren(h('div', { class: 'mut' }, 'Loading news…'));
      const [st, n] = await Promise.all([safe(T.invoke('setup', { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, intraday: intraday.checked, allowShort: intraday.checked })), safe(T.invoke('news', { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol }))]);
      newsEl.replaceChildren(newsList(n, 40)); out.replaceChildren(st ? setupView(st) : h('div', { class: 'dn' }, 'Could not build a setup.'));
    };
    root.append(h('div', { class: 'row' }, symbolPicker((i) => { inst = i; S.selected = i; run(); }), h('label', {}, intraday, 'Intraday / allow short (MIS)'), h('button', { class: 'pri', onclick: run }, 'Generate setup'),
      h('button', { onclick: async () => { if (!inst) return; aiEl.replaceChildren(h('div', { class: 'mut' }, 'Sending ONLY headlines + public metadata to your AI provider…')); try { const r = await T.invoke('newsAi', { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol }); aiEl.replaceChildren(h('div', {}, r.parsed ? h('div', {}, h('b', {}, `AI sentiment: ${r.parsed.label} (${r.parsed.score})`), h('p', {}, r.parsed.summary || ''), r.parsed.key_risks ? h('ul', {}, r.parsed.key_risks.map((k) => h('li', {}, k))) : null) : h('pre', {}, r.text), h('div', { class: 'mut' }, `Offline score ${r.offline.score} (${r.offline.label}) · ${r.provider} · Not investment advice.`))); } catch (e) { aiEl.replaceChildren(h('div', { class: 'dn' }, window.J.errText(e))); } } }, 'AI news summary (optional)'),
      h('span', { class: 'advice' }, 'Ideas, not investment advice.')));
    root.append(h('div', { class: 'grid g2' }, card(['Trade setup', inst ? h('span', { class: 'mut' }, inst.tradingsymbol) : null], out), h('div', {}, card('AI summary', aiEl), card('News, filings & events', newsEl))));
    if (inst) run(); else out.replaceChildren(h('div', { class: 'mut' }, 'Pick a symbol to analyse its chart, order book, scans and news.'));
  };

  V.study = async (root) => {
    let chosen = null;
    let loading = false;
    const message = h('div', { class: 'mut', role: 'status' });
    const body = h('div');
    const progress = h('div', { class: 'mut', role: 'status' });
    const shortlist = h('div', { class: 'mut' });
    const watch = h('input', { type: 'checkbox', onchange: () => edit({ watchlists: watch.checked }) });
    const alerts = h('input', { type: 'checkbox', onchange: () => edit({ alerts: alerts.checked }) });
    const learn = h('input', { type: 'checkbox', onchange: () => edit({ learn: learn.checked }) });
    const rank = h('input', { type: 'checkbox', onchange: () => load() });
    const add = h('button', { class: 'pri', disabled: true, onclick: () => edit({ symbol: chosen }) }, 'Add to Study');
    const scan = h('button', { onclick: async () => {
      try { draw(await T.invoke('studyRefresh')); message.textContent = ''; }
      catch (e) { message.textContent = window.J.errText(e); }
    } }, 'Refresh studies');

    const importCsv = h('button', { onclick: async () => {
      importCsv.disabled = true;
      try {
        const result = await T.invoke('studyImport');
        if (result.canceled) return;
        draw(result.state, true);
        message.textContent = 'Imported ' + result.candles + ' daily candles for ' + result.symbols + ' stocks.'
          + (result.ignored ? ' Skipped ' + result.ignored + ' rows that were invalid, incomplete or outside your study universe.' : '');
      } catch (e) { message.textContent = window.J.errText(e); }
      finally { importCsv.disabled = false; }
    } }, 'Import daily CSV');

    async function edit(options) {
      try { draw(await T.invoke('studyEdit', options)); message.textContent = ''; }
      catch (e) { message.textContent = window.J.errText(e); await load(); }
    }
    const number = (x, dp = 2) => Number.isFinite(x) ? x.toFixed(dp) : '–';
    const ratio = (x) => Number.isFinite(x) ? number(x) + '×' : '–';
    function timeline(item, rows) {
      showModal(item.tradingsymbol + ' study history', table(['Session', 'Close', 'High', 'Low', 'Volume', 'Volume vs 20 days', 'ATR', 'RSI'],
        rows.map((s) => h('tr', {}, ...[s.session, inr(s.close), inr(s.high), inr(s.low), compactVolume(s.volume), ratio(s.relativeVolume), number(s.atr), number(s.rsi, 1)].map((text) => h('td', {}, text)))),
        'History appears after completed sessions are studied.'));
    }
    const netR = (r) => Number.isFinite(r) ? (r > 0 ? '+' : '') + number(r) + ' R' : '–';
    const cells = (values) => h('tr', {}, values.map((v) => h('td', {}, String(v))));
    function research(item) {
      const pane = h('div', { role: 'status' });
      let generation = 0;
      async function read(options) {
        const request = ++generation;
        pane.textContent = options.explain ? 'Asking the selected AI provider…' : 'Loading research…';
        try {
          const { report, evidence, error, ai } = await T.invoke('studyResearch', { symbol: item, ...options });
          if (request !== generation) return;
          pane.replaceChildren(h('p', {}, 'Saved ' + tm(report.at)), h('p', {}, [error, ...report.errors].filter(Boolean).join(' · ')),
            ...report.headlines.map((row) => h('p', {}, [row.date, row.source, row.title].filter(Boolean).join(' · '))),
            table(['Research at signal', 'Resolved simulations', 'Average net R'], evidence.map((group) => cells([group.context, group.count, netR(group.avgR)]))),
            ...(ai ? [h('p', {}, ai.text)] : []));
        } catch (e) { if (request === generation) pane.textContent = window.J.errText(e); }
      }
      showModal(item.tradingsymbol + ' research', h('div', {}, h('div', { class: 'row' },
        h('button', { onclick: () => read({}) }, 'Refresh online'),
        h('button', { onclick: () => read({ explain: true }) }, 'Share report and simulated results with AI')), pane));
      read({ saved: true });
    }
    async function results(item) {
      try {
        const { rows, groups, minSample } = await T.invoke('studyResults', { symbol: item });
        const labels = { pending: 'Awaiting session data', target: 'Target', stop: 'Stop', timeout: 'Time exit',
          ambiguous: 'Target and stop in same bar', 'no-entry': 'No entry', missing: 'Missing candles' };
        showModal(item.tradingsymbol + ' signal outcomes', h('div', {},
          h('p', { class: 'mut' }, 'Simulated equity intraday outcomes. Each signal uses the next full 5-minute bar, ₹25,000 reference position value, estimated fees and 0.05% slippage per fill. The stop distance uses ¼ of daily ATR with a 0.35% floor. The target is twice that distance. The simulation stops at the first hit, 60 minutes, or the session close. R is the initial estimated risk.'),
          h('p', { class: 'mut' }, `Average net R is shown after ${minSample} resolved signals in a group. Unresolved signals stay in the log and are excluded from averages.`),
          table(['Direction', 'Time of day', 'Resolved', 'Net wins', 'Unresolved', 'Average net R'],
            groups.map((g) => cells([g.side, g.band, g.count, g.wins, g.unresolved, netR(g.avgR)])), 'No outcomes recorded yet.'),
          table(['Signal', 'Direction', 'Volume pace', 'Entry', 'Exit', 'Result', 'Minutes', 'Net P&L', 'Net R'],
            rows.map((s) => cells([s.session + ' · ' + tm(s.at), s.side, ratio(s.volumePace), inr(s.entry), inr(s.exit),
              labels[s.status] || s.status, s.exitAt && s.entryAt ? String((s.exitAt - s.entryAt) / 60000) : '–', inr(s.net), netR(s.netR)])), 'Signals appear when Jiv sees price outside the prior range on live Kite data.')));
      } catch (e) { message.textContent = window.J.errText(e); }
    }
    const compactVolume = (x) => Number.isFinite(x) ? window.J.compact(x) : '–';
    function draw(state, force = false) {
      const { rows, expectedSession, omitted, limit, available, progress: p } = state;
      watch.checked = state.watchlists;
      alerts.checked = state.alerts;
      learn.checked = state.learn;
      scan.disabled = !available || !!p?.running || !rows.length;
      const update = p?.running ? `Studying ${p.symbol || 'stocks'} · ${p.done}/${p.total}` : p?.error ? p.error :
        p ? `Saved ${p.saved}/${p.total} studies for ${p.session}.` : '';
      progress.textContent = [update, !available ? 'Connect Kite for fresh charts and live observations.' : '', omitted ? `${omitted} watchlist symbols are outside the ${limit}-stock limit.` : ''].filter(Boolean).join(' ');
      if (!force && body.contains(document.activeElement)) return;
      const sorted = rank.checked ? rows.slice().sort((a, b) =>
        (b.evidence.avgR ?? -Infinity) - (a.evidence.avgR ?? -Infinity) || b.evidence.count - a.evidence.count) : rows;
      const candidates = rows.filter((r) => expectedSession && r.snapshot?.session === expectedSession && r.snapshot.relativeVolume > 1)
        .sort((a, b) => b.snapshot.relativeVolume - a.snapshot.relativeVolume).slice(0, 5);
      shortlist.textContent = candidates.length
        ? 'Next-session volume watch · ' + candidates.map(({ item, snapshot }) => item.tradingsymbol + ' ' + ratio(snapshot.relativeVolume)).join(' · ')
        : '';
      body.replaceChildren(table(['Stock', 'Study date', 'Close / SMA20', 'High / Low', 'ATR / RSI', 'Daily volume', 'Live read', 'Signal outcomes', 'Review'],
        sorted.map(({ item, manual, snapshot: s, history, live, evidence }) => h('tr', {},
          h('td', {}, h('b', {}, item.tradingsymbol), h('div', { class: 'mut' }, item.exchange + (manual ? ' · Study list' : ' · Watchlist'))),
          h('td', {}, s ? s.session : 'Awaiting study', s?.source === 'CSV' ? h('div', { class: 'mut' }, 'Imported CSV · ' + tm(s.updatedAt)) : null, s && s.session !== expectedSession ? h('div', { class: 'warn' }, 'Older session') : null),
          h('td', {}, s ? inr(s.close) + ' / ' + inr(s.sma20) : '–'),
          h('td', {}, s ? inr(s.high) + ' / ' + inr(s.low) : '–'),
          h('td', {}, s ? number(s.atr) + ' / ' + number(s.rsi, 1) : '–'),
          h('td', {}, s ? compactVolume(s.volume) + ' · ' + ratio(s.relativeVolume) : '–'),
          h('td', {}, live ? h('div', {}, inr(live.price) + ' · ' + live.range, h('div', { class: 'mut' },
            (live.volumePace == null ? 'Volume pace unavailable' : ratio(live.volumePace) + ' usual pace') + ' · ' + tm(live.at))) : '–'),
          h('td', {}, h('button', { onclick: () => research(item) }, 'Research'), h('button', { onclick: () => results(item) }, 'Outcomes'),
            h('div', { class: 'mut' }, evidence.count + ' resolved · ' + (evidence.avgR == null ? 'Need ' + state.minSample + ' to rank' : netR(evidence.avgR)))),
          h('td', {}, h('button', { onclick: () => { S.selected = item; go('chart'); } }, 'Chart'),
            h('button', { onclick: () => { S.selected = item; go('intel'); } }, 'Setup'),
            h('button', { disabled: !history.length, onclick: () => timeline(item, history) }, 'History'),
            manual ? h('button', { title: 'Remove from Study list', onclick: () => edit({ symbol: item, remove: true }) }, 'Remove') : null))),
        'Add a stock or include your watchlists to start studying.'));
    }
    async function load() {
      if (loading || S.tab !== 'study') return;
      loading = true;
      try {
        const result = await T.invoke('studyStatus');
        if (root.isConnected && S.tab === 'study') draw(result);
      } catch (e) { message.textContent = window.J.errText(e); }
      finally { loading = false; }
    }
    root.append(card('Stock Study',
      h('div', { class: 'row' }, symbolPicker((item) => { chosen = item; add.disabled = !item; }, 'Search NSE or BSE equity'), add, scan, importCsv),
      h('div', { class: 'row' }, h('label', {}, watch, ' Include watchlists'), h('label', {}, alerts, ' Alert on prior high or low breaks'), h('label', {}, learn, ' Track signal outcomes'), h('label', {}, rank, ' Rank by observed results')),
      h('p', { class: 'mut' }, 'Import a Jugaad equity CSV, an NSE cash bhavcopy CSV, or a file with Symbol, Date, Open, High, Low, Close and Volume columns. Include Exchange for BSE. Jiv matches files to this study list and included watchlists. Daily history and indicators work offline. Connect Kite for live volume pace and signal reviews.'),
      message, progress, shortlist, body));
    await load();
    const timer = setInterval(() => {
      if (!root.isConnected || S.tab !== 'study') clearInterval(timer);
      else if (!document.hidden) load();
    }, 5000);
  };

  V.rules = async (root) => {
    const rules = (await call('state')).rules;
    let inst = S.selected; const name = h('input', { placeholder: 'Rule name' }); const side = sel(['BUY', 'SELL']); const qty = num(1, 70); const prod = sel(['MIS', 'CNC', 'NRML']); const ot = sel(['LIMIT', 'MARKET', 'SL']); const lp = num('', 90); const tp = num('', 90); const logic = sel(['AND', 'OR']);
    const conds = h('div', {}, condEditor({ type: 'price' })); const exitMode = sel([['none', 'No auto exit'], ['local', 'Local OCO (Jiv must run)'], ['gtt', 'GTT OCO at Zerodha (CNC/NRML)']], 'local'); const stopPct = num(1, 60); const tgtPct = num(2, 60);
    const form = card('New rule – saved DISARMED, arm it in the list', h('div', { class: 'row' }, symbolPicker((i) => { inst = i; }, 'Symbol', inst), name, side, h('label', {}, 'Qty', qty), prod, ot, h('label', {}, 'Limit', lp), h('label', {}, 'Trigger', tp)),
      h('div', { class: 'row' }, 'When', logic, 'of these are true (quotes, indicators and 5-level depth):', h('button', { onclick: () => conds.append(condEditor({ type: 'price' })) }, '+ condition')), conds,
      h('div', { class: 'row' }, 'Exit', exitMode, h('label', {}, 'Stop %', stopPct), h('label', {}, 'Target %', tgtPct)),
      h('button', { class: 'pri', onclick: async () => { if (!inst) return toast('Pick a symbol', 'err'); const r = { name: name.value || `${side.value} ${inst.tradingsymbol}`, exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, instrument_token: inst.instrument_token, side: side.value, qty: Number(qty.value), product: prod.value, orderType: ot.value, limitPrice: Number(lp.value) || undefined, triggerPrice: Number(tp.value) || undefined, logic: logic.value, conditions: [...conds.children].map((c) => c.get()), exit: exitMode.value === 'none' ? null : { mode: exitMode.value, stopPct: Number(stopPct.value), targetPct: Number(tgtPct.value) } }; await call('saveRule', r, 'Rule saved (disarmed).'); render(); } }, 'Save rule'));
    root.append(form, card(['Rules', h('span', { class: 'mut' }, 'evaluated in the main process on every tick')], table(['Name', 'Symbol', 'Side/qty', 'Type', 'Conditions', 'Exit', 'State', ''], rules.map((r) => h('tr', {}, h('td', {}, r.name), h('td', {}, r.tradingsymbol), h('td', { class: r.side === 'BUY' ? 'up' : 'dn' }, `${r.side} ${r.qty} ${r.product}`), h('td', {}, r.orderType + (r.limitPrice ? ' ' + window.J.rupee(r.limitPrice) : '')), h('td', {}, `${r.logic}: ` + r.conditions.map((c) => c.type + (c.op ? ` ${c.op} ${c.value}` : '')).join(', ')), h('td', {}, r.exit ? `${r.exit.mode} ${r.exit.stop || (r.exit.stopPct ? r.exit.stopPct + '%' : '')}/${r.exit.target || (r.exit.targetPct ? r.exit.targetPct + '%' : '')}` : '–'), h('td', {}, h('span', { class: 'tag ' + (r.enabled ? 'pos' : '') }, r.enabled ? 'ARMED' : 'disarmed'), ` ${r.state || 'idle'}${r.lastError ? ' · ' + r.lastError : ''}`),
      h('td', {}, h('button', { onclick: async () => { await call('enableRule', { id: r.id, on: !r.enabled }); render(); } }, r.enabled ? 'Disarm' : 'Arm'), h('button', { onclick: async () => { const bt = await call('backtest', { rule: r, interval: 'day', days: 365 }); showModal('Backtest ' + r.name, h('div', {}, window.J.savedHistoryLabel(bt.savedAt), h('pre', {}, JSON.stringify(bt.summary, null, 2)))); } }, 'Backtest'), h('button', { class: 'danger', onclick: async () => { if (confirm('Delete rule?')) { await call('removeRule', { id: r.id }); render(); } } }, 'Delete')))), 'No rules yet. Create one above, or send an idea from Scanner / Tomorrow / Stock detail.')));
  };

  V.planner = async (root) => {
    const s = await call('state'); const plans = s.plans; const amo = s.market.amo;
    const tracked = new Map(plans.map((p) => [p.id, p]));
    const armed = h('div');
    const ms = (value) => Number.isFinite(value) ? Math.max(0, value) + ' ms' : '–';
    const labels = { armed: 'Waiting', entry_pending: 'Submitting', entry_open: 'Submitted', entry_unknown: 'Checking broker',
      protecting: 'Placing protection', protected: 'Protected', unprotected: 'Unprotected', cancelled: 'Cancelled',
      rejected: 'Rejected', done: 'Closed', error: 'Error' };
    function drawArmed() {
      const list = [...tracked.values()].filter((p) => p.state !== 'draft')
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 15);
      armed.replaceChildren(table(['Trade', 'Trigger / entry', 'Status', 'Fill', 'Tick → send', 'Send → ack', 'Fill seen → stop sent'], list.map((p) => {
        const w = p.when || {};
        const trigger = w.type === 'ltp_above' ? 'Price ≥ ' + inr(w.level) : w.type === 'ltp_below' ? 'Price ≤ ' + inr(w.level) :
          p.notBefore ? tm(p.notBefore) : p.mode === 'local' ? 'First tick in session' : 'Broker order';
        return h('tr', {}, h('td', {}, p.exchange + ':' + p.tradingsymbol, h('div', { class: 'mut' }, p.side + ' ' + p.qty + (p.fastEntry ? ' · Fast IOC' : ''))),
          h('td', {}, trigger, h('div', { class: 'mut' }, p.entry.type + (p.entry.price ? ' ' + inr(p.entry.price) : '') +
            (p.fastEntry ? ' · spread ≤ ' + p.fastEntry.maxSpreadPct + '%' : '')),
            h('div', { class: 'mut' }, 'Stop ' + inr(p.stop.trigger) + (p.target.price ? ' · Target ' + inr(p.target.price) : ''))),
          h('td', {}, p.skipped ? 'Skipped' : p.state === 'entry_open' && p.filledQty > 0 ? 'Partially filled' : labels[p.state] || p.state,
            p.error ? h('div', { class: 'mut' }, p.error) : null),
          h('td', {}, (p.filledQty || 0) + ' / ' + p.qty), h('td', {}, ms(p.timings?.tickToSend)),
          h('td', {}, ms(p.timings?.sendToAck)), h('td', {}, ms(p.timings?.fillToStopSend)));
      }), 'Arm a plan to track its execution here.'));
    }
    V.planner.onPlan = (p) => { if (p?.id) { tracked.set(p.id, p); drawArmed(); } };
    drawArmed();
    root.append(card('Armed trades', armed));
    const cd = h('span', { class: 'big' }); const upd = () => { const ms = S.ST.market.msToOpen; cd.textContent = ms > 0 ? `${Math.floor(ms / 3600e3)}h ${Math.floor((ms % 3600e3) / 60e3)}m ${Math.floor((ms % 60e3) / 1000)}s to 09:15` : 'Market open / closed'; }; upd(); V.planner.onClock = upd;
    let inst = S.selected; const mode = sel([['server', 'Server (AMO → GTT OCO after fill)'], ['local', 'Local (armed rule fires on first tick)'], ['fast', 'Fast entry (local IOC limit)']]); const side = sel(['BUY', 'SELL']); const qty = num(1, 70); const prod = sel(['CNC', 'MIS', 'NRML']); const et = sel(['LIMIT', 'MARKET', 'SL']); const ep = num('', 90); const etr = num('', 90); const sl = num('', 90); const tg = num('', 90); const upfront = h('input', { type: 'checkbox' }); const spread = num(0.35, 70);
    root.append(h('div', { class: 'grid g2' },
      card('Countdown & clock', cd, h('div', {}, `AMO window: ${amo.open ? 'OPEN' : 'closed'} – ${amo.label || ''}`), h('div', { class: 'mut' }, `Clock offset vs NTP: ${s.timeSync ? s.timeSync.offset + ' ms (' + s.timeSync.source + ')' : 'not measured'}`), h('button', { onclick: async () => { const t = await call('timeSync'); toast(`Clock offset ${t.offset} ms, delay ${t.delay} ms`); } }, 'Re-measure clock'),
        h('p', { class: 'warn' }, 'A fill is NOT guaranteed: AMO/pre-open orders follow the auction and price-time priority. Being early only gets you in the queue at 09:00/09:15. All safety limits apply.')),
      card('New plan (buy/sell with stop-loss before the open)', h('div', { class: 'row' }, symbolPicker((i) => { inst = i; }, 'Symbol', inst), mode, side, h('label', {}, 'Qty', qty), prod), h('div', { class: 'row' }, 'Entry', et, h('label', {}, 'Price', ep), h('label', {}, 'Trigger (optional for Fast)', etr)), h('div', { class: 'row' }, h('label', {}, 'Stop trigger', sl), h('label', {}, 'Target', tg), h('label', {}, upfront, 'Upfront GTT (needs holdings)'), h('label', {}, 'Fast spread cap %', spread)),
        h('button', { class: 'pri', onclick: async () => { if (!inst) return toast('Pick a symbol', 'err'); await call('planCreate', { mode: mode.value === 'fast' ? 'local' : mode.value, ...(mode.value === 'fast' ? { fastEntry: { maxSpreadPct: Number(spread.value) }, when: Number(etr.value) > 0 ? { type: side.value === 'BUY' ? 'ltp_above' : 'ltp_below', level: Number(etr.value) } : { type: 'open' } } : {}), exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, instrument_token: inst.instrument_token, side: side.value, qty: Number(qty.value), product: prod.value, entry: { type: mode.value === 'fast' ? 'LIMIT' : et.value, price: Number(ep.value) || undefined, trigger: Number(etr.value) || undefined }, stop: { trigger: Number(sl.value), type: 'SL-M' }, target: { price: Number(tg.value) || undefined }, upfrontGtt: upfront.checked }, 'Plan created (draft).'); render(); } }, 'Create plan (draft)'), h('div', { class: 'mut' }, 'Tip: the Tomorrow tab builds ready plans you can send here with one click.'))),
    card('Plans', table(['Symbol', 'Mode', 'Side/qty', 'Entry', 'Stop', 'Target', 'State', 'Log', ''], plans.map((p) => h('tr', {}, h('td', {}, p.tradingsymbol, p.source ? h('div', { class: 'mut', style: 'font-size:11px' }, p.source) : null), h('td', {}, p.mode), h('td', { class: p.side === 'BUY' ? 'up' : 'dn' }, `${p.side} ${p.qty} ${p.product}`), h('td', {}, `${p.entry.type} ${p.entry.price || ''} ${p.entry.trigger ? 'trg ' + p.entry.trigger : ''}`), h('td', {}, p.stop.trigger), h('td', {}, p.target.price || '–'), h('td', {}, h('span', { class: 'tag ' + (p.state === 'draft' ? '' : ['done'].includes(p.state) ? 'pos' : ['failed', 'cancelled'].includes(p.state) ? 'neg' : 'off') }, p.state), p.warns && p.warns.length ? ' ⚠' : ''), h('td', { class: 'mut', style: 'max-width:280px;font-size:11px' }, (p.log || []).slice(-3).map((l) => h('div', {}, `${tm(l.t).slice(-8)} ${l.msg}`))),
      h('td', {}, h('button', { onclick: async () => { const r = await call('planPrecheck', { id: p.id }); showModal('Pre-check ' + p.tradingsymbol, table(['Check', 'OK', 'Detail'], r.checks.map((c) => h('tr', {}, h('td', {}, c.name), h('td', { class: c.ok ? 'up' : 'dn' }, c.ok ? '✓' : '✗'), h('td', {}, c.detail))))); } }, 'Pre-check'), p.state === 'draft' ? h('button', { class: 'pri', onclick: async () => { await call('planArm', { id: p.id }, 'Plan armed.'); render(); } }, 'Arm') : null, !['done', 'cancelled', 'failed', 'draft'].includes(p.state) ? h('button', { onclick: async () => { await call('planCancel', { id: p.id, exits: confirm('Also cancel protective exits (stop/target)?') }); render(); } }, 'Cancel') : null, h('button', { class: 'danger', onclick: async () => { await call('planRemove', { id: p.id }); render(); } }, 'Remove')))), 'No plans yet.')));
  };

  const ideaTable = (rows, kind) => table(['Symbol', 'Score', kind === 'pre' ? 'Gap %' : 'Chg %', kind === 'pre' ? 'Imbalance' : 'Vol ×', 'Entry / Stop / Target', 'Qty', 'Reasons', ''], (rows || []).map((r) => h('tr', {}, h('td', {}, h('a', { onclick: () => window.J.openDetailBySymbol(r.symbol) }, r.symbol), r.thin ? h('span', { class: 'tag hi' }, 'thin') : null), h('td', { class: 'n' }, Number(r.score ?? r.strength ?? 0).toFixed(2)), h('td', { class: 'n ' + cls(r.gapPct ?? r.changePct) }, pct(r.gapPct ?? r.changePct)), h('td', { class: 'n' }, kind === 'pre' ? (r.imbalance === Infinity ? '∞' : r.imbalance) : r.volRatio), h('td', {}, r.levels ? `${r.levels.entry} / ${r.levels.stop} / ${r.levels.target}` : '–'), h('td', { class: 'n' }, r.qty ?? '–'), h('td', { class: 'mut', style: 'max-width:360px' }, (r.reasons || []).join('; ')),
    h('td', {}, r.levels ? [h('button', { onclick: async () => { await call('ideaToRule', { idea: r, qty: r.qty }, 'Paper rule saved (disarmed) – see Rules.'); } }, '→ Rule'), h('button', { onclick: async () => { await call('ideaToPlan', { idea: r, qty: r.qty, mode: r.side === 'SELL' ? 'local' : 'server' }, 'Plan created (draft) – see Planner.'); } }, '→ Plan')] : null, h('button', { onclick: () => { T.invoke('search', { q: r.symbol }).then((l) => { S.selected = (l || []).find((x) => x.tradingsymbol === r.symbol) || { exchange: 'NSE', tradingsymbol: r.symbol }; go('intel'); }); } }, 'Setup')))), 'Run a scan to see ideas.');
  const uniSel = () => sel([['smallcap250', 'NIFTY Smallcap 250'], ['midcap150', 'NIFTY Midcap 150']]);
  V.scanner = async (root) => {
    const sub = V.scanner.sub || 'pre'; const body = h('div');
    root.append(h('div', { class: 'sub-tabs' }, [['pre', 'Pre-open (09:00–09:08)'], ['eod', 'Post-close ideas']].map(([k, l]) => h('button', { class: sub === k ? 'on' : '', onclick: () => { V.scanner.sub = k; render(); } }, l)), h('span', { class: 'grow' }), h('span', { class: 'advice' }, 'Ideas, not investment advice. Specialised for NIFTY Smallcap 250 / Midcap 150.')), body);
    if (sub === 'pre') {
      const u = uniSel(); const out = h('div', {}, V.scanner.pre ? preOut(V.scanner.pre) : h('div', { class: 'empty' }, 'Scan the pre-open auction for gap-ups / gap-downs with order imbalance.')); const minGap = num(1, 60); const brief = h('div');
      body.append(card(null, h('div', { class: 'row' }, u, h('label', {}, 'Min gap %', minGap), h('button', { class: 'pri', onclick: async () => { out.replaceChildren(h('div', { class: 'mut' }, 'Scanning…')); try { const r = await call('preopenScan', { universe: u.value, minGapPct: Number(minGap.value) }); V.scanner.pre = r; out.replaceChildren(preOut(r)); } catch (e) { out.replaceChildren(h('div', { class: 'dn' }, window.J.errText(e))); } } }, 'Scan pre-open'), h('button', { onclick: async () => { if (!V.scanner.pre) return; brief.textContent = 'Asking AI (ranked data only)…'; const r = await call('brief', { kind: 'pre', data: V.scanner.pre }); brief.replaceChildren(h('pre', {}, r.text)); } }, 'AI brief (optional)')),
        h('div', { class: 'mut' }, 'Best between 09:00 and 09:08 IST. IEP = indicative equilibrium price. Thin IEP volume is filtered out.'), brief), out);
    } else {
      const u = uniSel(); const out = h('div', {}, V.scanner.eod ? eodOut(V.scanner.eod) : h('div', { class: 'empty' }, 'Run after 18:00 IST when the bhavcopy (with delivery %) is published.')); const top = num(20, 60); const brief = h('div');
      body.append(card(null, h('div', { class: 'row' }, u, h('label', {}, 'Top', top), h('button', { class: 'pri', onclick: async () => { out.replaceChildren(h('div', { class: 'mut' }, 'Scanning… (can take a few minutes; requests are rate-limited)')); try { const r = await call('eodScan', { universe: u.value, top: Number(top.value) }); V.scanner.eod = r; out.replaceChildren(eodOut(r)); } catch (e) { out.replaceChildren(h('div', { class: 'dn' }, window.J.errText(e))); } } }, 'Run post-close scan'), h('button', { onclick: async () => { if (!V.scanner.eod) return; brief.textContent = 'Asking AI (ranked data only)…'; const r = await call('brief', { kind: 'eod', data: V.scanner.eod }); brief.replaceChildren(h('pre', {}, r.text)); } }, 'AI brief (optional)'), h('button', { onclick: () => go('tomorrow') }, 'Open Tomorrow →')),
        h('div', { class: 'mut' }, 'ATR-based entry/stop/target; quantity capped for thin stocks. The Tomorrow tab can include the top results.'), brief), out);
    }
  };
  const preOut = (r) => h('div', {}, h('div', { class: 'mut' }, `${r.source} · ${r.session.label} · ${r.considered} considered · ${tm(r.at)} ${r.warn || ''}`), card('Gap-ups', ideaTable(r.gapUps, 'pre')), card('Gap-downs', ideaTable(r.gapDowns, 'pre')));
  const eodOut = (r) => h('div', {}, h('div', { class: 'mut' }, `${r.source} · ${r.scanned} scanned · ${r.rejected} filtered out · ${tm(r.at)} · ${r.label}`), card('Next-day long ideas', ideaTable(r.buys, 'eod')), card('Weak / short ideas (intraday only)', ideaTable(r.sells, 'eod')));

  V.proposals = async (root) => {
    const ps = await call('proposals');
    root.append(card('Trade proposals from the AI agent / chatbot – it can only PROPOSE, you decide', table(['Time', 'Source', 'Trade', 'Stop/Target', 'Reason', 'Status', ''], ps.map((p) => h('tr', {}, h('td', {}, tm(p.ts)), h('td', {}, p.source), h('td', { class: p.side === 'BUY' ? 'up' : 'dn' }, `${p.side} ${p.qty} ${p.exchange}:${p.tradingsymbol} ${p.order_type}${p.price ? ' ' + window.J.rupee(p.price) : ''}`), h('td', {}, `${p.stop || '–'} / ${p.target || '–'}`), h('td', { class: 'mut' }, p.reason || ''), h('td', {}, p.status + (p.result ? ' ' + p.result : '')),
      h('td', {}, p.status === 'pending' ? [h('button', { class: 'pri', onclick: async () => { await call('approve', { id: p.id }, 'Approved – order sent through all safety limits.'); render(); } }, 'Approve & place'), h('button', { onclick: async () => { await call('reject', { id: p.id }); render(); } }, 'Reject')] : null))), 'No proposals. Ask the Jiv AI agent for a trade idea – it appears here for your approval.')));
  };
  V.options = async (root) => {
    const name = h('input', { value: 'NIFTY', style: 'width:120px' }); const exp = h('input', { placeholder: 'expiry YYYY-MM-DD (blank = nearest)', style: 'width:220px' }); const out = h('div');
    root.append(card('Option chain', h('div', { class: 'row' }, name, exp, h('button', { class: 'pri', onclick: async () => { const r = await call('optionChain', { name: name.value, expiry: exp.value || undefined }); out.replaceChildren(h('div', { class: 'row' }, h('span', { class: 'tag' }, `PCR ${r.pcr}`), h('span', { class: 'tag' }, `Max pain ${r.maxPain}`), h('span', { class: 'tag' }, `ATM ${r.atm}`), h('span', { class: 'tag' }, `Spot ${inr(r.spot)}`), h('span', { class: 'tag' }, `Expiry ${r.expiry}`)), table(['CE OI', 'CE vol', 'CE LTP', 'Strike', 'PE LTP', 'PE vol', 'PE OI'], r.rows.map((x) => h('tr', { style: x.strike === r.atm ? 'background:var(--sel)' : '' }, h('td', { class: 'n' }, x.CE ? x.CE.oi : ''), h('td', { class: 'n' }, x.CE ? x.CE.volume : ''), h('td', { class: 'n' }, x.CE ? inr(x.CE.ltp) : ''), h('td', { class: 'n' }, h('b', {}, x.strike)), h('td', { class: 'n' }, x.PE ? inr(x.PE.ltp) : ''), h('td', { class: 'n' }, x.PE ? x.PE.volume : ''), h('td', { class: 'n' }, x.PE ? x.PE.oi : ''))))); } }, 'Load chain')), h('div', { class: 'mut' }, 'Needs a Kite login (instrument list + quotes).'), out));
  };
  V.tools = async (root) => {
    const seg = sel([['equity_intraday', 'Equity intraday'], ['equity_delivery', 'Equity delivery'], ['equity_futures', 'Equity futures'], ['equity_options', 'Equity options'], ['commodity_futures', 'Commodity futures'], ['currency_futures', 'Currency futures']]); const ex = sel(['NSE', 'BSE', 'MCX']); const buy = num(1000, 90); const sellp = num(1010, 90); const q = num(100, 80); const co = h('div');
    const cap = num(S.ST.capital || 100000, 110); const rp = num(1, 60); const en = num(1000, 90); const sp = num(980, 90); const ps = h('div');
    const sym = { v: S.selected }; const btOut = h('div'); const conds = h('div', {}, condEditor({ type: 'cross', fast: { kind: 'ema', n: 9 }, slow: { kind: 'ema', n: 21 } })); const stp = num(2, 60); const tgp = num(4, 60); const slip = num(0.05, 60);
    const kvObj = (o) => window.J.kv(Object.entries(o).filter(([, v]) => typeof v !== 'object').map(([k, v]) => [k, typeof v === 'number' ? inr(v) : String(v)]));
    root.append(h('div', { class: 'grid g2' },
      card('Brokerage & charges calculator (Zerodha schedule)', h('div', { class: 'row' }, seg, ex), h('div', { class: 'row' }, h('label', {}, 'Buy', buy), h('label', {}, 'Sell', sellp), h('label', {}, 'Qty', q), h('button', { class: 'pri', onclick: async () => { const r = await call('charges', { segment: seg.value, exchange: ex.value, buy: Number(buy.value), sell: Number(sellp.value), qty: Number(q.value) }); co.replaceChildren(kvObj(r)); } }, 'Calculate')), co),
      card('Position size (risk-based)', h('div', { class: 'row' }, h('label', {}, 'Capital ₹', cap), h('label', {}, 'Risk %', rp), h('label', {}, 'Entry', en), h('label', {}, 'Stop', sp), h('button', { class: 'pri', onclick: async () => { const r = await call('positionSize', { capital: Number(cap.value), riskPct: Number(rp.value), entry: Number(en.value), stop: Number(sp.value) }); ps.replaceChildren(kvObj(r)); } }, 'Calculate')), ps)),
      card('Backtest (daily candles)', h('div', { class: 'row' }, symbolPicker((i) => { sym.v = i; }, 'Symbol', S.selected)), conds, h('div', { class: 'row' }, h('button', { onclick: () => conds.append(condEditor({ type: 'rsi', op: '<=', value: 30 })) }, '+ condition'), h('label', {}, 'Stop %', stp), h('label', {}, 'Target %', tgp), h('label', {}, 'Slippage %', slip),
        h('button', { class: 'pri', onclick: async () => { if (!sym.v) return toast('Pick a symbol', 'err'); const rule = { exchange: sym.v.exchange, tradingsymbol: sym.v.tradingsymbol, side: 'BUY', qty: 1, product: 'CNC', orderType: 'MARKET', logic: 'AND', conditions: [...conds.children].filter((c) => c.get).map((c) => c.get()), exit: { mode: 'local', stopPct: Number(stp.value), targetPct: Number(tgp.value) } }; const r = await call('backtest', { rule, interval: 'day', days: 730, slippagePct: Number(slip.value) }); btOut.replaceChildren(window.J.savedHistoryLabel(r.savedAt) || '', kvObj(r.summary), h('h4', {}, 'Last trades'), table(['Entry', 'Exit', 'Net P&L', 'Reason'], r.trades.slice(-10).reverse().map((t) => h('tr', {}, h('td', {}, `${t.entryTime ? tm(t.entryTime * 1000) : ''} ${window.J.rupee(t.entry)}`), h('td', {}, `${t.exitTime ? tm(t.exitTime * 1000) : ''} ${window.J.rupee(t.exit)}`), h('td', { class: 'n ' + cls(t.net) }, inr(t.net)), h('td', {}, t.reason || ''))), 'No trades.')); } }, 'Run backtest')), btOut));
  };
  V.journal = async (root) => {
    const j = await call('journal'); const note = h('input', { placeholder: 'Note / lesson', style: 'width:420px' });
    root.append(card(['Trade journal', h('span', { class: 'grow' }), h('button', { onclick: async () => { const r = await call('journalExport'); if (r && r.file) toast('Saved ' + r.file); } }, 'Export CSV')], h('div', { class: 'row' }, ...Object.entries(j.stats).map(([k, v]) => h('span', { class: 'tag' }, `${k}: ${v}`))), h('div', { class: 'row' }, note, h('button', { onclick: async () => { await call('journalAdd', { note: note.value }); render(); } }, 'Add note')),
      table(['Time', 'Mode', 'Symbol', 'Side', 'Qty', 'Price', 'P&L', 'Source', 'Note'], j.entries.slice().reverse().map((e) => h('tr', {}, h('td', {}, tm(e.ts)), h('td', {}, e.mode), h('td', {}, e.tradingsymbol || ''), h('td', { class: e.side === 'BUY' ? 'up' : e.side === 'SELL' ? 'dn' : '' }, e.side || ''), h('td', { class: 'n' }, e.qty ?? ''), h('td', { class: 'n' }, e.price ?? ''), h('td', { class: 'n ' + cls(e.pnl) }, e.pnl != null ? inr(e.pnl) : ''), h('td', {}, e.source || ''), h('td', {}, e.note || ''))), 'Trades and notes appear here automatically.')));
  };
  V.alerts = async (root) => {
    const s = await call('state'); const alerts = s.alerts; let inst = S.selected; const op = sel([['>=', 'LTP ≥'], ['<=', 'LTP ≤'], ['chg>=', '% chg ≥'], ['chg<=', '% chg ≤']]); const pr = num('', 90);
    const na = h('input', { type: 'checkbox', checked: s.newsAlerts, onchange: () => call('newsPrefs', { alerts: na.checked }, 'Saved') });
    root.append(card('Price alerts (Windows notifications)', h('div', { class: 'row' }, symbolPicker((i) => { inst = i; }, 'Symbol', inst), op, pr, h('button', { class: 'pri', onclick: async () => { if (!inst) return; alerts.push({ instrument_token: inst.instrument_token, tradingsymbol: inst.tradingsymbol, op: op.value, price: Number(pr.value) }); await call('saveAlerts', alerts, 'Alert saved'); render(); } }, 'Add alert')),
      table(['Symbol', 'Condition', 'Fired', ''], alerts.map((a, i) => h('tr', {}, h('td', {}, a.tradingsymbol), h('td', {}, `${a.op} ${a.price}`), h('td', {}, a.fired ? tm(a.fired) : '–'), h('td', {}, h('button', { onclick: async () => { alerts.splice(i, 1); await call('saveAlerts', alerts); render(); } }, 'Delete')))), 'No alerts.')),
    card('News alerts', h('label', {}, na, 'Notify me about new NSE filings for watchlist & holdings symbols (checked about every 10 minutes, 07:00–21:00 IST)')));
  };
  V.audit = async (root) => { const a = await call('audit'); root.append(card('Audit log (orders, rules, kill switch, keys, AI calls – no secrets)', table(['Time', 'Event'], a.map((e) => h('tr', {}, h('td', { style: 'white-space:nowrap' }, tm(e.ts || e.time)), h('td', { class: 'mut', style: 'font-family:Consolas,monospace;font-size:11px' }, JSON.stringify(e).slice(0, 400))))))); };
  V.settings = async (root) => {
    const [s, ai] = await Promise.all([call('state'), safe(T.invoke('aiStatus'))]);
    const L = s.guard.limits; const f = {}; const lim = (k, label) => { f[k] = num(L[k], 110); return h('label', {}, label, f[k]); };
    const allowed = h('input', { value: (L.allowedSymbols || []).join(','), placeholder: 'blank = all', style: 'width:300px' }); const mh = h('input', { type: 'checkbox', checked: L.marketHoursOnly });
    const phrase = h('input', { placeholder: s.livePhrase, style: 'width:260px' }); const mp = num(s.marketProtection, 70); const capital = num(s.capital, 120); const riskPct = num(s.riskPct || 1, 60);
    const srcBoxes = Object.entries(s.newsSources).map(([k, v]) => { const c = h('input', { type: 'checkbox', checked: v, 'data-k': k }); return h('label', {}, c, { nse: 'NSE filings', bse: 'BSE filings', google: 'Google News', moneycontrol: 'Moneycontrol RSS', et: 'ET Markets RSS', deals: 'Bulk/block deals' }[k] || k); });
    root.append(h('div', { class: 'grid g2' },
      h('div', {}, window.J.connectCard({ id: 'kiteSettingsCard', onChange: () => refresh() }),
        card('Kite data', h('div', { class: 'mut' }, `Instruments cached: ${s.instruments}`), h('div', { class: 'row' }, h('button', { onclick: () => call('refreshInstruments', {}, 'Instruments refreshed') }, 'Refresh instruments')),
          h('p', { class: 'warn' }, 'SEBI retail-algo rules (from 1 Apr 2026): API orders must come from a registered static IP, stay under 10 orders/second, and you must log in daily. Jiv never exceeds 8 orders/sec.'))),
      card('Mode', h('div', { class: 'row' }, window.J.modeBadge(), h('span', { class: 'big ' + (s.mode === 'live' ? 'dn' : 'up') }, s.mode === 'live' ? 'LIVE – real money' : 'PAPER – simulated')), s.mode === 'live' ? h('button', { onclick: async () => { await call('setPaper', {}, 'Back to paper mode.'); refresh(); render(); } }, 'Switch to PAPER') : h('div', {}, h('p', {}, 'To enable LIVE trading type the phrase exactly, then confirm the dialog:'), h('div', { class: 'row' }, phrase, h('button', { class: 'danger', onclick: async () => { await call('setLive', { phrase: phrase.value }, 'LIVE mode ON.'); refresh(); render(); } }, 'Enable LIVE'))), h('div', { class: 'row' }, h('label', {}, 'Market protection % (-1 = auto)', mp), h('label', {}, 'Capital ₹', capital), h('label', {}, 'Risk per trade %', riskPct), h('button', { onclick: async () => { await call('setPrefs', { marketProtection: Number(mp.value), capital: Number(capital.value) }); await call('newsPrefs', { riskPct: Number(riskPct.value) }, 'Saved'); } }, 'Save'))),
      card('Safety limits (always on)', h('div', { class: 'row' }, lim('maxOrderValue', 'Max order value ₹'), lim('maxQty', 'Max qty'), lim('maxOrdersPerDay', 'Max orders/day'), lim('maxDailyLoss', 'Daily loss halt ₹'), lim('maxOps', 'Max orders/sec'), lim('maxPerMin', 'Max orders/min'), lim('dupWindowMs', 'Duplicate guard ms')), h('div', { class: 'row' }, h('label', {}, 'Allowed symbols', allowed), h('label', {}, mh, 'Market hours only')),
        h('button', { class: 'pri', onclick: async () => { const o = {}; for (const k of Object.keys(f)) o[k] = Number(f[k].value); o.allowedSymbols = allowed.value.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean); o.marketHoursOnly = mh.checked; await call('setLimits', o, 'Limits saved'); refresh(); } }, 'Save limits'), h('div', { class: 'mut' }, `Hard caps regardless of settings: ${s.hard.maxOps}/sec, ${s.hard.maxPerMin}/min, ${s.hard.maxPerDay}/day.`)),
      card('AI providers', h('button', { class: 'pri', onclick: async () => {
        try { await T.invoke('openConnectAI'); } catch (e) { toast(window.J.errText(e), 'err'); }
      } }, 'Manage AI settings'),
        (ai?.backup?.rows || []).map((row) => h('p', { class: 'mut' },
          row.name + ' · ' + row.text + ' · ' + (row.tokens?.reported || 0).toLocaleString() + ' reported + ' +
          (row.tokens?.estimated || 0).toLocaleString() + ' estimated tokens today (UTC)'))),
      card('News sources (Stock Intelligence)', h('div', { class: 'row' }, srcBoxes), h('button', { onclick: async () => { const src = {}; for (const l of srcBoxes) { const c = l.querySelector('input'); src[c.dataset.k] = c.checked; } await call('newsPrefs', { sources: src }, 'Saved'); } }, 'Save sources'), h('div', { class: 'mut' }, 'Only the public symbol/company name is sent to these sites. NSE/BSE endpoints are public but unofficial and may block or change.')),
      card('Keyboard shortcuts', table(['Key', 'Action'], [['B', 'Buy the selected watchlist symbol'], ['S', 'Sell the selected watchlist symbol'], ['↑ / ↓', 'Move in the watchlist'], ['Enter', 'Open stock details'], ['/', 'Search & add a symbol'], ['1–9', 'Switch watchlist'], ['Esc', 'Close order window / details']].map(([k, a]) => h('tr', {}, h('td', {}, h('span', { class: 'tag' }, k)), h('td', {}, a)))))));
  };
  V.about = async (root) => {
    const s = await call('state');
    root.append(h('div', { class: 'disclaimer' }, s.disclaimer), s.disclaimerAccepted ? h('div', { class: 'up' }, '✓ Accepted') : h('button', { class: 'pri', onclick: async () => { await call('acceptDisclaimer'); refresh(); render(); } }, 'I understand and accept'),
      card('Market holidays 2026 (NSE)', table(['Date', 'Holiday'], Object.entries(s.holidays).map(([d, n]) => h('tr', {}, h('td', {}, d), h('td', {}, n))))),
      card('Third-party & data', h('div', {}, 'Charts: TradingView Lightweight Charts™ 5.2.1 (Apache-2.0), bundled locally. Data: Zerodha Kite Connect, NSE/BSE public pages (unofficial endpoints, may change), Google News RSS. Jiv Trade is an independent tool and is not affiliated with or endorsed by Zerodha, NSE or BSE.')));
  };
})();
