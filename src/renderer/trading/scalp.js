'use strict';
/* Jiv Trade v0.12/v0.13 – ⚡ Quick scalp (opening scalp) panel + v0.13 backup trades, pre-open board, closing ranking, AI level. One big, minimal panel (Kite-mobile style):
   symbol · ₹ per share · stop-loss · qty → Arm for 09:15 / Start now → live status line.
   All numbers (charges, break-even, net) come from main (src/shared/trading/scalp.js); every order goes through
   main's RiskGuard (kill switch, limits, Discipline Lock, ≤8 orders/s). PAPER by default; LIVE confirms in main. */
(function () {
  const J = window.J; const { T, h, toast, safe, errText, S, V } = J;
  let form = null; let last = null; let mathTimer = null; let live = null; // live = { status, math, list } nodes of the shown panel
  const fmt = (x) => J.rupee(x);
  const signed = (x) => (x >= 0 ? '+' : '−') + fmt(Math.abs(x)).replace('−', '');
  const STEPS = [['queued', 'Queued'], ['entered', 'Entered'], ['exits', 'Target + SL placed'], ['booked', 'Booked']];
  // v0.13.0 QA round 2: the chips follow the slot's REAL state. A card that is finished (booked, stopped out, repeat done, stopped,
  // failed) shows its last round's outcome on the last chip – it no longer falls back to "Queued … Booked" or a stale "Sending…".
  const stepOf = (s) => {
    if (s.state === 'inTrade') return s.cur && s.cur.latency ? 2 : 1;
    if (s.state === 'stopping') return s.cur && s.cur.fill ? (s.cur.latency ? 2 : 1) : 0;
    if (['queued', 'waitingBias', 'waitingTick', 'entering'].includes(s.state)) return 0;
    return (s.rounds || []).length ? 3 : -1; // between / done / stopped / failed / idle with a booked round
  };
  function statusLine(s) {
    const k = stepOf(s); const r = s.rounds[s.rounds.length - 1]; const c = s.cur || {};
    const txt = (i) => i === 0 ? (k > 0 ? 'Sent' : s.state === 'queued' ? `Queued ${new Date(s.queueAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}` : s.state === 'waitingBias' ? 'Reading direction…' : s.state === 'waitingTick' ? 'Waiting for a price…' : 'Sending…')
      : i === 1 ? (c.fill || (r && r.fill) ? `Entered @ ${fmt(c.fill || r.fill)}` : 'Entered') : i === 2 ? (c.target ? `Target ${fmt(c.target.price)} · SL ${c.stop ? fmt(c.stop.trigger) : '–'}${c.latency ? ` · ${c.latency.fillToSentMs} ms` : ''}` : 'Target + SL placed')
        : r ? (r.how === 'target' ? `Booked ${signed(r.net)} net` : r.how === 'flatten' ? `Exited ${signed(r.net)} net` : `Stopped out ${signed(r.net)} net`) : 'Booked';
    const steps = STEPS.map(([, lab], i) => h('span', { class: 'qs-step' + (i < k || (i === k && i === 3) ? ' done' : i === k ? ' now' : '') + (i === 3 && r && r.net < 0 ? ' neg' : '') }, i <= k ? txt(i) : lab));
    const bad = ['failed', 'stopped'].includes(s.state);
    return h('div', { class: 'qs-run' + (bad ? ' bad' : ''), 'data-scalp': s.id },
      h('div', { class: 'qs-run-h' }, h('b', {}, s.tradingsymbol), h('span', { class: 'tag ' + (s.mode === 'live' ? 'hi' : 'off') }, s.mode.toUpperCase()), h('span', { class: 'mut' }, ` ${s.side === 'AUTO' ? 'Auto' : s.side} ${s.qty} · +${fmt(s.profit)} / −${fmt(s.sl)}${s.repeat ? ` · repeat ${s.rounds.length ? Math.max(0, s.rounds.length - 1) : 0}/${s.repeat}` : ''}`),
        h('span', { class: 'qs-net ' + (s.net >= 0 ? 'pos' : 'neg') }, s.rounds.length ? `${signed(s.net)} net` : ''),
        ['queued', 'waitingBias', 'waitingTick', 'entering', 'inTrade', 'between'].includes(s.state) ? h('button', { class: 'sm', title: 'No new entries; cancels an unfilled entry. An open trade keeps its target and SL (press X to exit it now).', onclick: () => act('scalpStop', { id: s.id }) }, 'Stop')
          : h('button', { class: 'sm ghost', onclick: () => act('scalpRemove', { id: s.id }) }, 'Clear')),
      h('div', { class: 'qs-steps' }, steps), h('div', { class: 'mut qs-msg' }, s.status),
      s.aiReason ? h('div', { class: 'qs-ai-why' }, h('span', { class: 'tag ai' }, 'AI'), ' ', s.aiReason) : null,
      (s.switches || []).length ? h('div', { class: 'qs-sw' }, s.switches.map((x) => h('div', {}, h('span', { class: 'qs-sw-k' }, '⤳'), ` ${x.from} → ${x.to}`, h('span', { class: 'mut' }, ` · ${x.reason}${x.qty ? ` · ${x.qty} sh` : ''}${x.switchMs != null ? ` · switched in ${x.switchMs} ms` : ''}`)))) : null,
      ['queued', 'entering', 'waitingBias'].includes(s.state) ? backupsBox(s) : null);
  }
  /** Armed card: the ranked backups (your list + order, or the auto ranking), what each one will do, and what was left out and why. */
  function backupsBox(s) {
    const left = Math.max(0, (s.fo ? s.fo.maxAttempts : 3) - (s.attempts || 1)); const tried = s.tried || [];
    const rest = (s.backups || []).filter((b) => !tried.includes(b.tradingsymbol)); const dropped = s.bkDropped || [];
    if (!rest.length && !dropped.length) return null;
    const src = s.bkSource === 'yours' ? 'your list' : s.bkSource === 'auto' ? 'auto-ranked' : '';
    return h('div', { class: 'mut qs-bk' },
      rest.length ? [`Backups${src ? ' (' + src + ')' : ''} · ${left} switch${left === 1 ? '' : 'es'} left, budget ₹${(s.budgetLeft ?? 0).toFixed(2)}: `, ...rest.flatMap((b, k) => [k ? ' › ' : '', h('span', { class: b.warn ? 'qs-bk-warn' : '', title: b.warn || b.why || '' }, b.warn ? b.tradingsymbol + ' ⚠' : b.tradingsymbol)])] : 'No usable backup.',
      rest.some((b) => b.warn) ? h('div', { class: 'qs-bk-why' }, rest.filter((b) => b.warn).map((b) => `${b.tradingsymbol}: ${b.warn}`).join(' · ')) : null,
      dropped.length ? h('div', { class: 'qs-bk-why' }, 'Not added: ' + dropped.map((d) => `${d.symbol} (${d.why})`).join(' · ')) : null);
  }
  async function act(name, args) { try { paintList(await T.invoke(name, args)); } catch (e) { toast(errText(e), 'err'); } }
  function paintList(st) {
    if (st) last = st; if (!live || !live.list.isConnected || !last) return;
    const xs = last.list.slice().reverse();
    live.list.replaceChildren(...(xs.length ? xs.map(statusLine) : [h('div', { class: 'mut qs-empty' }, 'Nothing running. Arm for 09:15 before the open, or Start now while the market is open.')]));
    const L = last.latency; live.lat.textContent = L && L.count ? `Fill → target + SL sent: median ${L.sentP50} ms (max ${L.sentMax} ms), acknowledged median ${L.ackP50} ms · ${L.count} fill${L.count > 1 ? 's' : ''}` : '';
  }
  T.on('trd:scalp', (list) => { if (last) { last.list = list; paintList(); } });
  T.on('trd:preopen', (b) => { if (last) { last.preopen = b; paintPre(); } });
  T.on('trd:closing', (c) => { if (last) { last.closing = c; paintClosing(); } });
  const pct = (x) => (x == null ? '–' : `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(2)}%`);
  const PHASE = { 'order-entry': 'Order entry 09:00–09:08', discovery: 'Price discovery 09:08–09:12', buffer: 'Buffer 09:12–09:15', open: 'Market open' };
  let clockTimer = null;
  function mmss(ms) { const n = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; }
  function wallOpen(c) { return c.openAtClock || (c.openAt ? new Date(c.openAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : ''); }
  /** Keep the virtual 09:00–09:15 clock and the wall-clock open time in sync, even if last.clock was captured earlier. */
  function syncClock() {
    const c = { ...(last && last.clock || {}) }; if (!c.sim || !c.openAt) return c;
    const now = Date.now(); const p2 = (x) => String(x).padStart(2, '0');
    if (now >= c.openAt) { c.phase = 'open'; c.msToOpen = 0; c.vclock = '09:15:00'; }
    else if (c.startAt) {
      const span = Math.max(1, c.openAt - c.startAt); const f = Math.max(0, Math.min(1, (now - c.startAt) / span)); const vsec = 9 * 3600 + f * 15 * 60;
      c.vclock = `${p2(Math.floor(vsec / 3600))}:${p2(Math.floor((vsec % 3600) / 60))}:${p2(Math.floor(vsec % 60))}`;
      c.msToOpen = c.openAt - now; const vmin = vsec / 60;
      c.phase = vmin < 9 * 60 + 8 ? 'order-entry' : vmin < 9 * 60 + 12 ? 'discovery' : 'buffer';
    }
    c.openAtClock = wallOpen(c); if (last) last.clock = Object.assign(last.clock || {}, c); return c;
  }
  function isMarketOpen() {
    const c = syncClock(); if (c.sim) return c.phase === 'open' || (c.openAt && Date.now() >= c.openAt);
    const m = (last && last.market) || (S.ST && S.ST.market) || {}; return m.session === 'open';
  }
  function paintBtns() {
    if (!live || !live.nowB || !live.nowB.isConnected) return;
    const open = isMarketOpen(); live.nowB.disabled = !open; live.nowB.title = open ? 'Enter right now' : 'Market is not open';
    if (live.armB) live.armB.title = open ? 'Queues for the next 09:15 IST open (this session has already opened)' : 'Fires at 09:15:00.000 IST (or the simulated open in QA)';
  }
  function paintClock() {
    if (!live || !live.clock) return;
    if (!live.clock.isConnected) return; // panel detached (tab switch) – timer keeps running so buttons/clock refresh the moment it is re-attached
    if (!last) return;
    const c = syncClock(); paintBtns();
    const wall = wallOpen(c);
    live.clock.replaceChildren(...(c.sim ? [h('span', { class: 'tag hi' }, 'QA SIMULATED OPEN'), ' ',
      (c.phase === 'open' || (c.openAt && Date.now() >= c.openAt))
        ? `virtual 09:15:00 (market open) · opened at ${wall} IST`
        : `virtual ${c.vclock || ''} (${PHASE[c.phase] || c.phase}) · real open ${wall} IST in ${mmss(c.msToOpen)}`]
      : c.phase && c.phase !== 'open' ? [h('span', { class: 'tag' }, 'PRE-OPEN'), ` ${PHASE[c.phase] || c.phase}`] : []));
  }
  function bindLive() {
    V.scalp.onTicks = () => { if (!mathTimer) mathTimer = setTimeout(() => { mathTimer = null; if (live && live.paintMath) live.paintMath(); }, 1000); };
    V.scalp.onClock = (c) => { if (!last) return; if (c && c.clock) last.clock = c.clock; if (c && c.market) last.market = c.market; else if (S.ST && S.ST.market) last.market = S.ST.market; paintBtns(); paintClock(); };
    if (!clockTimer) clockTimer = setInterval(paintClock, 250);
  }
  function aiBox(st) {
    const a = st.tradeAi || { level: 'off', want: 'off', why: '' };
    const seg = h('div', { class: 'qs-seg qs-ai', role: 'radiogroup', 'aria-label': 'AI in trades' }, (a.levels || ['off', 'suggest', 'assist']).map((v) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(a.want === v), class: 'qs-sb' + (a.want === v ? ' on' : ''), title: (a.labels || {})[v] || v,
      onclick: async (e) => { try { const r = await T.invoke('setTradeAi', { level: v, isTrusted: e.isTrusted }); last.tradeAi = r; const n = aiBox(last); live.ai.replaceWith(n); live.ai = n; } catch (err) { toast(errText(err), 'err'); } } }, v === 'off' ? 'Off' : v === 'suggest' ? 'Suggest' : 'Assist')));
    return h('div', { class: 'qs-aibox' }, h('span', { class: 'qs-lab' }, 'AI in trades'), seg,
      h('span', { class: 'mut' }, a.level === a.want ? ` ${a.why}` : ` ${a.why}`), a.want === 'assist' ? h('div', { class: 'mut qs-auto' }, 'Assist = automation: during pre-open discovery (≈09:08–09:14) the AI may flip an Auto direction, skip, or swap to a ranked backup – never prices, quantity or risk. Every change is logged. The 09:15 orders are sent by the rule engine (no AI wait).') : null);
  }
  function paintPre() {
    if (!live || !live.pre || !live.pre.isConnected || !last) return;
    const b = last.preopen; const box = live.pre;
    if (!b) { box.replaceChildren(h('div', { class: 'mut' }, 'Pre-open board fills from 09:00 (NSE pre-open: IEP gap vs yesterday, buyers vs sellers). In QA it runs on the simulated clock.')); return; }
    const head = h('div', { class: 'qs-pre-h' }, h('b', {}, 'Pre-open board'), h('span', { class: 'mut' }, ` ${PHASE[b.phase] || 'outside pre-open'}${b.clock ? ' · ' + b.clock : ''}${b.sim ? ' (simulated)' : ''}${b.cues && b.cues.impliedGapPct != null ? ` · GIFT Nifty ${pct(b.cues.impliedGapPct)}` : ''}`));
    const rows = h('table', { class: 'qs-pre-t' }, h('thead', {}, h('tr', {}, ['Symbol', 'IEP', 'Gap', 'Buy:Sell', 'Read'].map((x) => h('th', {}, x)))),
      h('tbody', {}, (b.rows || []).slice(0, 10).map((r) => h('tr', { class: r.gapOk ? '' : 'bad' }, h('td', {}, h('b', {}, r.symbol)), h('td', {}, r.iep != null ? fmt(r.iep) : '–'), h('td', { class: r.gapPct > 0 ? 'pos' : r.gapPct < 0 ? 'neg' : '' }, (r.gapPct > 0 ? '▲ ' : r.gapPct < 0 ? '▼ ' : '') + pct(r.gapPct)), h('td', {}, r.imbalance != null ? `${r.imbalance.toFixed(2)}×` : '–'), h('td', { title: (r.why || []).join(' · ') }, r.side ? h('span', { class: 'tag ' + (r.side === 'BUY' ? 'buy' : 'sell') }, r.side) : h('span', { class: 'mut' }, r.gapOk ? 'unclear' : 'gap too big'))))));
    const ai = b.ai || {}; const dec = new Map(((ai.decisions) || []).map((d) => [d.id, d]));
    const acts = (b.actions || []).map((a) => { const d = dec.get(a.id); const use = d || a; const label = use.action === 'swap' ? `swap to ${(use.backups || [])[0] || 'next backup'}` : use.action === 'side' ? `trade ${use.side}` : use.action === 'skip' ? 'skip' : 'keep';
      return h('div', { class: 'qs-act' }, h('b', {}, a.symbol), ` → ${label}`, h('span', { class: 'mut' }, ` (${d ? 'AI' : 'rules'}: ${d && d.reason ? d.reason : (a.why || []).join(', ')})`), d && d.overridden ? h('span', { class: 'mut' }, ` · ${d.overridden}`) : null,
        use.action !== 'keep' ? h('button', { class: 'sm', onclick: async (e) => { try { paintList(await T.invoke('preopenApply', { id: a.id, isTrusted: e.isTrusted })); toast('Applied', 'ok'); } catch (err) { toast(errText(err), 'err'); } } }, 'Apply') : null); });
    box.replaceChildren(head, rows, acts.length ? h('div', { class: 'qs-acts' }, h('div', { class: 'mut' }, ai.level === 'assist' ? 'AI Assist applies these automatically in the 09:08–09:14 window (logged).' : 'Rules apply gap swaps automatically in 09:08–09:14; other suggestions wait for your Apply.'), ...acts) : null,
      ai.error ? h('div', { class: 'mut' }, ai.error) : null, (ai.dropped || []).length ? h('details', { class: 'sm' }, h('summary', {}, `AI output checked: ${ai.dropped.length} item(s) ignored`), h('ul', {}, ai.dropped.map((x) => h('li', {}, x)))) : null, h('div', { class: 'mut' }, b.label || ''));
  }
  function paintClosing() {
    if (!live || !live.closing || !live.closing.isConnected || !last) return;
    const c = last.closing; const box = live.closing;
    if (!c) { box.replaceChildren(h('div', { class: 'mut' }, 'Closing analysis runs 15:00–15:30 and after the close (OHLC, VWAP, close location, last-30-min volume and trend, gap risk) and ranks tomorrow\'s primaries and backups.')); return; }
    box.replaceChildren(h('div', { class: 'qs-pre-h' }, h('b', {}, 'Closing ranking'), h('span', { class: 'mut' }, ` ${new Date(c.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })} IST · ${c.reason || ''}${c.ai && c.ai.ok ? ' · AI re-ranked' : ''}`)),
      h('div', {}, 'Primaries: ', h('b', {}, (c.primaries || []).join(', ') || '–'), h('span', { class: 'mut' }, ' · backups: '), (c.backups || []).join(' › ') || '–'),
      h('table', { class: 'qs-pre-t' }, h('thead', {}, h('tr', {}, ['#', 'Symbol', 'Close', 'Score', 'Side', 'Gap risk'].map((x) => h('th', {}, x)))), h('tbody', {}, (c.rows || []).slice(0, 8).map((r) => h('tr', { title: [...(r.why || []), r.aiNote ? 'AI: ' + r.aiNote : null].filter(Boolean).join(' · ') }, h('td', {}, String(r.rank)), h('td', {}, h('b', {}, r.symbol)), h('td', {}, fmt(r.close)), h('td', { class: r.score > 0 ? 'pos' : r.score < 0 ? 'neg' : '' }, (r.score > 0 ? '+' : '') + r.score), h('td', {}, r.side || '–'), h('td', { class: r.gapRisk === 'high' ? 'neg' : '' }, r.gapRisk))))),
      h('div', { class: 'qs-wlrow' }, h('button', { class: 'sm ghost', onclick: () => live.useClosing && live.useClosing(c) }, 'Use as symbols + backups'), h('button', { class: 'sm ghost', onclick: async () => { const r = await safe(T.invoke('closing', { rebuild: true })); if (r) { last.closing = r; paintClosing(); } } }, 'Rebuild now'), h('span', { class: 'mut' }, ' Ideas, not investment advice.')));
  }

  J.scalpView = async function scalpView(root) {
    const st = await safe(T.invoke('scalpState')); if (!st) { root.append(h('div', { class: 'dn' }, 'Quick scalp is not available.')); return; }
    last = Object.assign(last || {}, st);
    if (live && live.host) { // never rebuild the form (ticks / tab switch / theme) – focused inputs would drop or double characters
      if (live.host.parentElement !== root) root.append(live.host);
      bindLive(); paintBtns(); paintClock(); paintList(); paintPre(); paintClosing();
      if (live.paintMath && !(J.isTypingTarget && J.isTypingTarget(document.activeElement) && live.host.contains(document.activeElement))) live.paintMath();
      return;
    }
    const p = { ...st.prefs, ...(form || {}) };
    if (!p.symbols) p.symbols = (S.selected && S.selected.tradingsymbol) || st.watchlist[0] || '';
    const big = (v, step, min, max, tip) => h('input', { class: 'qs-in', type: 'number', inputmode: 'decimal', step, min, max, value: v, title: tip });
    const sug = () => [...new Set([...(st.watchlist || []), ...((last && last.autoBackups) || st.autoBackups || [])])];
    const symAc = J.acInput({ className: 'qs-in qs-sym', value: p.symbols, placeholder: 'SAIL', title: 'One symbol, or up to 5 separated by commas', ariaLabel: 'Symbol', getItems: () => st.watchlist || [] });
    const sym = symAc.input;
    const profit = big(p.profit, '0.05', '0.05', '5', 'Profit per share in ₹ (0.05 – 5, whole ticks)');
    const sl = big(p.sl, '0.05', '0.05', '50', 'Stop-loss per share in ₹');
    const qty = big(p.qty || '', '1', '1', null, 'Shares per symbol'); qty.placeholder = 'Qty';
    const cap = big(p.capital || '', '100', '0', null, 'Or capital in ₹ (split across the symbols)'); cap.placeholder = '₹ capital';
    let side = p.side || 'BUY';
    const seg = h('div', { class: 'qs-seg', role: 'radiogroup' }, [['BUY', 'Buy'], ['SELL', 'Sell'], ['AUTO', 'Auto']].map(([v, lab]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(side === v), class: 'qs-sb' + (side === v ? ' on ' + v.toLowerCase() : ''), title: v === 'AUTO' ? 'Direction from the pre-open (gap of the open vs yesterday, buyers vs sellers) and the first ticks; no clear direction in 3 s → no trade' : '', onclick: () => { side = v; for (const b of seg.children) { const on = b.textContent === lab; b.className = 'qs-sb' + (on ? ' on ' + v.toLowerCase() : ''); b.setAttribute('aria-checked', String(on)); } keep(); } }, lab)));
    const how = J.sel([['market', 'Market (with market protection) – default'], ['limit', 'Limit at the first live price (falls back to market after 1.5 s)']], p.entryHow === 'limit' ? 'limit' : 'market');
    const pre = h('input', { type: 'checkbox', checked: !!p.preTarget });
    const rep = h('input', { type: 'number', min: '0', max: String(st.max.maxRepeat), step: '1', value: p.repeat || 0, style: 'width:60px' });
    const dTarget = h('input', { type: 'number', min: '0', step: '50', value: p.dailyTarget || '', placeholder: '₹', style: 'width:84px' });
    const mLoss = h('input', { type: 'number', min: '0', step: '50', value: p.maxLoss || '', placeholder: '₹', style: 'width:84px' });
    const ack = h('input', { type: 'checkbox' });
    const eto = h('input', { type: 'number', min: '0', max: '60', step: '1', value: p.entryTimeoutS ?? 5, style: 'width:56px' });
    const fo0 = { ...(st.foDefaults || {}), ...(p.failover || {}) }; const foL = st.foLimits || { maxAttempts: 5, runTicks: [2, 50], earlySlMaxS: 600, gapMaxPctMax: 10 };
    const bkAc = J.acInput({ className: 'qs-in qs-bkin', value: p.backups || '', placeholder: 'e.g. SBIN, HDFCBANK  (empty = auto-rank, viable only)', title: 'Ranked backups (comma-separated). Empty = automatic: pre-open board, then closing ranking, then watchlist.', ariaLabel: 'Backup symbols', getItems: () => sug().filter((x) => !String(sym.value || '').toUpperCase().split(/[\s,]+/).includes(x)) });
    const bk = bkAc.input;
    const foOn = h('input', { type: 'checkbox', checked: fo0.enabled !== false });
    const autoBk = h('input', { type: 'checkbox', checked: p.autoBackups !== false });
    const foMax = h('input', { type: 'number', min: '1', max: String(foL.maxAttempts), step: '1', value: fo0.maxAttempts, style: 'width:52px' });
    const foRun = h('input', { type: 'number', min: String((foL.runTicks || [2])[0]), max: String((foL.runTicks || [0, 50])[1]), step: '1', value: fo0.runTicks, style: 'width:56px' });
    const foSl = h('input', { type: 'number', min: '0', max: String(foL.earlySlMaxS), step: '5', value: fo0.earlySlS, style: 'width:60px' });
    const foGap = h('input', { type: 'number', min: '0.1', max: String(foL.gapMaxPctMax), step: '0.1', value: fo0.gapMaxPct, style: 'width:60px' });
    const foMin = h('input', { type: 'number', min: '0', max: String(foL.minQtyMax || 10000), step: '1', value: fo0.minQty || 0, style: 'width:56px', title: 'Skip a backup smaller than this (0 = skip anything below the break-even quantity after charges).' });
    const foCush = h('input', { type: 'number', min: '0', max: String(foL.slCushionMax || 20), step: '1', value: fo0.slCushionTicks || 0, style: 'width:52px', title: 'Place the stop-loss this many ticks further from the fill than your rupee stop (0 = tight, as before). Widens risk.' });
    const foGrace = h('input', { type: 'number', min: '0', max: String(foL.slGraceMaxMs || 5000), step: '50', value: fo0.slGraceMs || 0, style: 'width:72px', title: 'Wait this many ms after the fill before sending the SL-M (0 = immediately). The position is unprotected for that moment.' });
    const mathBox = h('div', { class: 'qs-math', 'aria-live': 'polite' }); const lat = h('div', { class: 'mut qs-lat' }); const list = h('div', { class: 'qs-list' });
    const vals = () => ({ symbols: sym.value, profit: Number(profit.value), sl: Number(sl.value), qty: Number(qty.value) || 0, capital: Number(cap.value) || 0, side, entryHow: how.value, preTarget: pre.checked, repeat: Math.min(st.max.maxRepeat, Math.max(0, Math.floor(Number(rep.value) || 0))), dailyTarget: Number(dTarget.value) || 0, maxLoss: Number(mLoss.value) || 0, backups: bk.value, autoBackups: autoBk.checked, failover: { enabled: foOn.checked, maxAttempts: Number(foMax.value) || 3, runTicks: Number(foRun.value) || 6, earlySlS: Number(foSl.value) || 0, gapMaxPct: Number(foGap.value) || 1.5, minQty: Number(foMin.value) || 0, slCushionTicks: Number(foCush.value) || 0, slGraceMs: Number(foGrace.value) || 0 }, entryTimeoutS: Math.max(0, Math.min(60, Number(eto.value) || 0)), algoAck: ack.checked });
    function keep() { form = vals(); delete form.algoAck; clearTimeout(mathTimer); mathTimer = setTimeout(paintMath, 150); }
    for (const el of [sym, profit, sl, qty, cap, how, pre, rep, dTarget, mLoss, eto, bk, foOn, autoBk, foMax, foRun, foSl, foGap, foMin, foCush, foGrace]) { el.addEventListener('input', keep); el.addEventListener('change', keep); }
    for (const el of [profit, sl]) el.addEventListener('blur', () => { const v = Number(el.value); if (v > 0) el.value = v.toFixed(2); });
    async function paintMath() {
      const m = await safe(T.invoke('scalpMath', vals())); if (!m || !mathBox.isConnected) return;
      const rows = m.rows.map((r) => {
        if (!r.ok && !r.price) return h('div', { class: 'qs-row' }, h('b', {}, r.symbol), ' ', h('span', { class: 'neg' }, (r.warns || []).join(' ')));
        const b = r.breakdown || {};
        return h('div', { class: 'qs-row' },
          h('div', { class: 'qs-line' }, h('b', {}, r.symbol), h('span', { class: 'qs-ltp' }, fmt(r.price)), r.spread != null ? h('span', { class: 'mut' }, ` spread ${fmt(r.spread)}`) : null, h('span', { class: 'mut' }, ` · tick ₹${r.tick}`)),
          r.qty > 0 ? h('div', { class: 'qs-big' }, h('span', {}, `Target ${r.qty} × +${fmt(r.profit)} = ${fmt(r.gross)} → `), h('b', { class: r.net > 0 ? 'pos' : 'neg' }, `${signed(r.net)} net`), h('span', { class: 'mut' }, ` after ${fmt(r.charges)} charges`)) : h('div', { class: 'mut' }, 'Enter a quantity (or capital).'),
          r.qty > 0 ? h('div', { class: 'qs-sub' }, `Stop-loss −${fmt(r.sl)} → `, h('b', { class: 'neg' }, `−${fmt(r.lossAtSl)} net`), r.winRateNeeded != null ? h('span', { class: 'mut' }, ` · to break even over many rounds you must win ${r.winRateNeeded}% of them`) : null) : null,
          h('div', { class: 'qs-sub mut' }, r.breakEvenQty == null ? `₹${r.profit.toFixed(2)}/share can never beat the charges at this price.` : `Break-even: ${r.breakEvenQty} share${r.breakEvenQty > 1 ? 's' : ''} for ₹${r.profit.toFixed(2)} to be profitable${r.qtyFor100 ? ` · ₹100 net needs ${r.qtyFor100} shares` : ''}${r.minProfit && r.qty > 0 ? ` · at ${r.qty} shares the smallest profitable target is ₹${r.minProfit.toFixed(2)}` : ''}`),
          (r.warns || []).length ? h('ul', { class: 'qs-warn' }, r.warns.map((w) => h('li', {}, w))) : null,
          r.qty > 0 ? h('details', { class: 'sm' }, h('summary', {}, 'Charges'), h('div', { class: 'mut' }, `Brokerage ${fmt(b.brokerage)} · STT ${fmt(b.stt)} · exchange ${fmt(b.txn)} · SEBI ${fmt(b.sebi)} · stamp ${fmt(b.stamp)} · GST ${fmt(b.gst)} = ${fmt(b.total)} (Zerodha intraday: ₹20 or 0.03% per order, STT 0.025% on the sell, GST 18%)`)) : null);
      });
      const e = m.example; mathBox.replaceChildren(...rows, h('div', { class: 'mut qs-ex' }, `Example: ${e.symbol} ${e.qty} shares @ ${fmt(e.price)}, +₹0.50 → ${fmt(e.gross)} gross − ${fmt(e.charges)} charges = ${fmt(e.net)} net; −₹0.50 stop → −${fmt(e.lossAtSl)} net.`));
    }
    async function go(when, ev) {
      const xs = String(sym.value || '').toUpperCase().split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
      if (!xs.length) { toast('Enter a symbol (or up to 5, comma-separated).', 'err'); sym.focus(); return; }
      const btns = [armB, nowB]; btns.forEach((b) => { b.disabled = true; });
      try { const r = await T.invoke('scalpGo', { ...vals(), when, isTrusted: ev.isTrusted }); paintList(r); toast(when === 'now' ? 'Quick scalp started' : 'Armed for 09:15:00 IST – keep Jiv running', 'ok'); } catch (e) { toast(errText(e), 'err'); } finally { paintBtns(); }
    }
    const open = st.market && st.market.session === 'open';
    const armB = h('button', { class: 'pri qs-go', title: 'Fires at 09:15:00.000 IST by the internet-corrected clock (v0.11 open queue)', onclick: (e) => go('open', e) }, '⏰ Arm for 09:15');
    const nowB = h('button', { class: 'buy qs-go', disabled: !open, title: open ? 'Enter right now' : 'Market is not open', onclick: (e) => go('now', e) }, '▶ Start now');
    const isLive = st.mode === 'live';
    // LIVE Quick scalp is beta: off unless ticked here (a real click; the host refuses LIVE scalps otherwise)
    const beta = h('input', { type: 'checkbox', checked: !!st.liveBeta, onchange: async (e) => { try { const r = await T.invoke('setScalpLiveBeta', { on: e.target.checked, isTrusted: e.isTrusted }); st.liveBeta = r.liveBeta; toast(r.liveBeta ? 'LIVE Quick scalp (beta) enabled' : 'LIVE Quick scalp disabled', 'ok'); } catch (err) { e.target.checked = !!st.liveBeta; toast(errText(err), 'err'); } } });
    const panel = h('div', { class: 'card qs-panel' },
      h('div', { class: 'qs-head' }, h('h3', {}, '⚡ Quick scalp'), h('span', { class: 'tag ' + (isLive ? 'hi' : 'off') }, isLive ? 'LIVE' : 'PAPER'), h('span', { class: 'tag warn', title: 'New order-safety logic; LIVE is off until you enable it below' }, 'beta'), h('span', { class: 'mut' }, ' book a small profit per share right after the open')),
      h('div', { class: 'qs-grid' },
        h('label', {}, h('span', {}, 'Symbol'), symAc),
        h('label', {}, h('span', {}, '₹ per share'), profit),
        h('label', {}, h('span', {}, 'Stop-loss ₹'), sl),
        h('label', {}, h('span', {}, 'Quantity'), h('div', { class: 'qs-qty' }, qty, cap)),
        h('label', { class: 'qs-dir' }, h('span', {}, 'Direction'), seg)),
      h('div', { class: 'qs-wlrow mut' }, h('button', { class: 'sm ghost', type: 'button', onclick: () => { sym.value = st.watchlist.slice(0, st.max.maxList).join(', '); keep(); } }, 'Use watchlist (max 5)'), ' MIS · target LIMIT at fill ± ₹ and SL-M at fill ∓ SL, one cancels the other'),
      mathBox,
      h('div', { class: 'qs-bkrow' }, h('label', { class: 'qs-lab' }, foOn, ' Backup trades'), bkAc, h('label', { class: 'mut' }, autoBk, ' auto-rank when empty'),
        h('div', { class: 'mut qs-bkhelp' }, `If the entry is rejected (margin / circuit / freeze), not filled in ${p.entryTimeoutS ?? 5} s, the price runs ${fo0.runTicks} ticks away, an early stop-loss hits, or the pre-open gap breaks the plan → leftovers are cancelled and the next backup fires at once; each backup risks at most the primary's stop and all trades together stay inside one stop (or your stop-at-loss). One position per slot.`)),
      h('div', { class: 'qs-actions' }, armB, nowB),
      h('details', { class: 'sm qs-more' }, h('summary', {}, 'More: entry type, pre-placed target, auto-repeat'),
        h('div', { class: 'qs-opt' }, h('label', {}, 'Entry ', how), ' · cancel it if not filled in ', eto, ' s (0 = keep it open)'),
        h('div', { class: 'qs-opt' }, h('b', {}, 'Backups: '), 'max attempts ', foMax, ' · price ran ', foRun, ' ticks · early stop within ', foSl, ' s (0 = off) · gap limit ', foGap, ' % · min qty ', foMin, h('div', { class: 'mut' }, 'A backup below the break-even quantity for your target after charges (or this minimum) is skipped with a logged reason, never fired as a 1-share trade. Early-stop backups need "stop at loss ₹" above one stop\'s loss.')),
        h('div', { class: 'qs-opt' }, h('b', {}, 'Stop-loss: '), 'place ', foCush, ' ticks wider than the ₹ stop · wait ', foGrace, ' ms after the fill before sending the SL-M', h('div', { class: 'mut' }, 'Default 0 / 0 keeps the tight, immediate SL-M. A few ticks or a short grace (e.g. 400 ms) avoids a stop sitting inside the spread right after the fill; both increase risk for that moment.')),
        h('div', { class: 'qs-opt' }, h('label', {}, pre, ' Also pre-place the target with the entry'), h('div', { class: 'mut' }, 'Saves one round trip after the fill. If the entry is rejected or cancelled the target is cancelled at once. Until the entry fills, a pre-placed SELL target is an open order Zerodha can fill on its own.')),
        h('div', { class: 'qs-opt' }, h('label', {}, 'Auto-repeat ', rep, ` times (max ${st.max.maxRepeat}; 0 = off)`), ' · stop at daily profit ', dTarget, ' or loss ', mLoss),
        h('div', { class: 'qs-algo' }, h('b', {}, 'Automation / SEBI: '), st.algoNote, h('label', { class: 'qs-ack' }, ack, ' I understand auto-repeat, backup trades and AI Assist are automated trading', isLive ? ' (required in LIVE)' : ''))),
      h('div', { class: 'qs-foot mut' }, h('span', {}, h('kbd', {}, 'X'), ' exit this scalp now · ', h('kbd', {}, 'Shift+X'), ' exit everything'), h('span', {}, ` · limits: max ${st.limits.maxQty} shares, ${fmt(st.limits.maxOrderValue)} per order, ${st.limits.maxOrdersPerDay} orders/day (Settings ▸ Limits) · each round = 3 orders`),
        h('label', { class: 'qs-beta' }, beta, ' Enable LIVE Quick scalp (beta) – real orders; PAPER works without this'),
        isLive ? h('div', { class: 'qs-ip' }, 'LIVE: Zerodha accepts API orders only from your whitelisted static IP (from 1 Apr 2026).') : null),
      lat, list);
    const clockEl = h('div', { class: 'qs-clock', 'aria-live': 'off' }); const aiEl = aiBox(st);
    const preEl = h('div', { class: 'card qs-pre' }); const closeEl = h('div', { class: 'card qs-pre' });
    const revOut = h('div', { class: 'qs-rev' });
    const revB = h('button', { class: 'sm ghost', onclick: async () => {
      revB.disabled = true; revOut.replaceChildren(h('div', { class: 'qs-rev-load' }, 'Reviewing today’s scalps…'));
      try {
        const r = await T.invoke('scalpReview'); const rules = (r && r.rules && r.rules.lines) || [];
        const n = r && r.rules ? (r.rules.wins + r.rules.losses + r.rules.switches) : 0; const empty = !n;
        const kids = [h('b', {}, 'Review today')];
        if (empty) kids.push(h('p', { class: 'mut' }, 'Nothing to review yet. Arm or start a quick scalp first, then come back after it has run.'));
        if (rules.length) kids.push(h('ul', {}, rules.map((x) => h('li', {}, x))));
        if (r && r.ai && r.ai.lines && r.ai.lines.length) kids.push(h('div', {}, h('span', { class: 'tag ai' }, 'AI'), h('ul', {}, r.ai.lines.map((x) => h('li', {}, x))), r.ai.hidden ? h('div', { class: 'mut' }, `${r.ai.hidden} AI line(s) hidden: numbers not in the data.`) : null));
        else if (r && r.ai && r.ai.error) kids.push(h('div', { class: 'neg' }, r.ai.error));
        else kids.push(h('p', { class: 'mut' }, (r && r.aiLevel && (r.aiLevel.want === 'off' || r.aiLevel.level === 'off' || !r.aiLevel.ok)) ? 'Connect an AI and set AI in trades to Suggest or Assist for a written review. The rule summary above is always shown.' : 'No AI review this time (connect an AI, or there was nothing for it to add).'));
        revOut.replaceChildren(...kids); revOut.scrollIntoView({ block: 'nearest' }); toast(empty ? 'Nothing to review yet' : 'Review ready', empty ? 'info' : 'ok');
      } catch (e) { revOut.replaceChildren(h('div', { class: 'neg' }, errText(e))); toast(errText(e), 'err'); }
      finally { revB.disabled = false; }
    } }, 'Review today');
    const preB = h('button', { class: 'sm ghost', onclick: async () => { const r = await safe(T.invoke('preopen')); if (r) { last.preopen = r; paintPre(); } } }, 'Refresh pre-open');
    panel.prepend(clockEl); panel.insertBefore(aiEl, panel.children[2] || null);
    const qsSide = h('div', { class: 'qs-side' }, h('div', { class: 'qs-wlrow' }, preB, revB), preEl, closeEl, revOut);
    const host = h('div', { class: 'qs-host' }, panel, qsSide); root.append(host);
    live = { host, list, lat, math: mathBox, clock: clockEl, ai: aiEl, pre: preEl, closing: closeEl, nowB, armB, paintMath, useClosing: (c) => { sym.value = (c.primaries || []).slice(0, st.max.maxList).join(', '); bk.value = (c.backups || []).join(', '); keep(); paintMath(); } };
    paintPre(); paintClosing(); paintBtns(); paintClock(); paintList(); paintMath(); bindLive();
  };
  /** X on the Quick scalp tab: exit the positions of the scalps shown (cancels their target/SL first). */
  J.scalpExit = (isTrusted) => {
    const syms = [...new Set(((last && last.list) || []).filter((s) => !['idle'].includes(s.state)).map((s) => s.tradingsymbol))];
    if (!syms.length) { toast('No quick-scalp position to exit.', 'info'); return; }
    if (J.exitPositions) J.exitPositions(syms.map((x) => ({ exchange: 'NSE', tradingsymbol: x, product: 'MIS' })), isTrusted);
  };
})();
