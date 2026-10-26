'use strict';
/* Jiv Trading window. Renderer only talks to the main process via window.trd (no Kite calls, no secrets here). */
(function () {
  const T = window.trd; const $ = (s, r = document) => r.querySelector(s);
  const inr = (x, d = 2) => (x == null || !Number.isFinite(Number(x)) ? '–' : Number(x).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const pct = (x) => (x == null || !Number.isFinite(Number(x)) ? '–' : (x > 0 ? '+' : '') + Number(x).toFixed(2) + '%');
  const cls = (x) => (x > 0 ? 'up' : x < 0 ? 'dn' : '');
  const tm = (ms) => (ms ? new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : '–');
  /** DOM builder. Strings are always set with textContent (never innerHTML) */
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'value') e.value = v; else if (k === 'checked') e.checked = !!v; else e.setAttribute(k, v === true ? '' : v); }
    for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  }
  const card = (title, ...kids) => h('div', { class: 'card' }, h('h3', {}, ...(Array.isArray(title) ? title : [title])), ...kids);
  const table = (heads, rows) => h('table', {}, h('thead', {}, h('tr', {}, heads.map((x) => h('th', { class: /^[₹#%]|qty|price|ltp|p&l|chg|value|score/i.test(x) ? 'n' : '' }, x)))), h('tbody', {}, rows));
  const num = (v, w) => h('input', { type: 'number', step: 'any', value: v, style: w ? `width:${w}px` : null });
  const sel = (opts, v) => h('select', {}, opts.map((o) => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return h('option', { value: val, selected: String(val) === String(v) }, lab); }));
  function toast(msg, kind = '') { const t = h('div', { class: 'toast ' + kind }, msg); $('#toasts').append(t); setTimeout(() => t.remove(), kind === 'urgent' ? 15000 : 6000); }
  async function call(name, arg, okMsg) { try { const r = await T.invoke(name, arg); if (okMsg) toast(okMsg); return r; } catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); throw e; } }
  const safe = (p) => p.catch(() => null);

  let ST = null; const ticks = new Map(); let selected = null; let tab = 'dash';
  const TABS = [['dash', 'Dashboard'], ['intel', 'Intelligence & Setup'], ['rules', 'Rules'], ['planner', 'Pre-market Planner'], ['preopen', 'Pre-open'], ['eod', 'Post-close Ideas'], ['proposals', 'Proposals'], ['orders', 'Orders & P&L'], ['options', 'Option chain'], ['tools', 'Calculators & Backtest'], ['journal', 'Journal'], ['alerts', 'Alerts'], ['audit', 'Audit log'], ['settings', 'Settings'], ['about', 'About / Disclaimer']];
  function renderTabs() { const n = $('#tabs'); n.replaceChildren(...TABS.map(([id, lab]) => h('button', { class: tab === id ? 'on' : '', onclick: () => { tab = id; renderTabs(); render(); } }, lab))); }

  // ---------- header ----------
  function renderHeader() {
    if (!ST) return; const live = ST.mode === 'live';
    const mp = $('#modePill'); mp.textContent = live ? 'LIVE – real money' : 'PAPER'; mp.className = 'pill ' + (live ? 'live' : 'paper');
    const m = ST.market.nse; $('#mkt').textContent = 'NSE: ' + m.label; $('#mkt').className = 'pill ' + (m.session === 'open' ? 'ok' : '');
    const s = ST.session; $('#sess').textContent = s.loggedIn ? `Kite: ${s.userName || s.userId || 'logged in'} · expires ${tm(s.expiresAt)}` : s.hasKeys ? 'Kite: login needed (daily)' : 'Kite: no API key (paper/demo)'; $('#sess').className = 'pill ' + (s.loggedIn ? 'ok' : s.hasKeys ? 'bad' : '');
    $('#tick').textContent = 'ticker ' + (ST.ticker.state || 'off'); $('#tick').className = 'pill ' + (ST.ticker.state === 'open' ? 'ok' : '');
    const k = $('#killBtn'); k.textContent = ST.guard.killed ? 'KILLED – click to resume' : 'KILL SWITCH'; k.classList.toggle('on', !!ST.guard.killed);
    renderLatency(ST.latency);
  }
  function renderLatency(l) { if (!l) return; $('#lat').textContent = l.count ? `tick→order p50 ${l.p50} ms · p95 ${l.p95} ms` : 'latency –'; }
  $('#killBtn').addEventListener('click', async () => {
    if (ST && ST.guard.killed) { if (confirm('Resume trading? Rules and plans stay disarmed until you arm them again.')) { await call('resume', {}, 'Resumed. Re-arm rules/plans manually.'); refresh(); } return; }
    const r = await call('kill', {}); toast(`KILL SWITCH ON – cancelled ${r && r.cancelled != null ? r.cancelled : ''} entry order(s); rules & plans disarmed. Protective exits kept.`, 'urgent'); refresh();
  });

  // ---------- symbol search ----------
  function symbolPicker(onPick, placeholder = 'Search symbol (e.g. RELIANCE)') {
    const inp = h('input', { placeholder, style: 'width:220px' }); const list = h('div', { class: 'card', style: 'position:absolute;z-index:5;display:none;max-height:260px;overflow:auto;width:320px;padding:4px' });
    let tmr = null;
    inp.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(async () => { const q = inp.value.trim(); if (q.length < 1) { list.style.display = 'none'; return; } const r = await safe(T.invoke('search', { q })); list.replaceChildren(...(r || []).map((i) => h('div', { class: 'wl-item', onclick: () => { list.style.display = 'none'; inp.value = i.tradingsymbol; onPick(i); } }, h('span', {}, `${i.exchange}:${i.tradingsymbol}`), h('span', { class: 'mut' }, (i.name || '').slice(0, 24))))); list.style.display = r && r.length ? 'block' : 'none'; }, 150); });
    return h('span', { style: 'position:relative;display:inline-block' }, inp, list);
  }

  // ---------- chart ----------
  let chart = null; let rsiChart = null;
  async function drawChart(el, rsiEl, inst, interval) {
    if (!window.LightweightCharts) { el.textContent = 'Chart library missing.'; return; }
    const LC = window.LightweightCharts; if (chart) { chart.remove(); chart = null; } if (rsiChart) { rsiChart.remove(); rsiChart = null; }
    const d = await safe(T.invoke('chart', { token: inst.instrument_token, interval })); if (!d) { el.textContent = 'No history (Kite Connect historical data needs the paid plan; demo symbols always work).'; return; }
    const opts = { layout: { background: { color: '#161d26' }, textColor: '#c9d4df' }, grid: { vertLines: { color: '#1f2a37' }, horzLines: { color: '#1f2a37' } }, timeScale: { timeVisible: interval !== 'day' }, autoSize: true };
    chart = LC.createChart(el, opts);
    const cs = chart.addSeries(LC.CandlestickSeries, { upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350' });
    cs.setData(d.candles.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
    const vol = chart.addSeries(LC.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol' }); chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    vol.setData(d.candles.map((c) => ({ time: c.time, value: c.volume || 0, color: c.close >= c.open ? '#26a69a55' : '#ef535055' })));
    const ov = (key, color, w = 1) => { if (d[key] && d[key].length && $('#ind-' + key) && $('#ind-' + key).checked) chart.addSeries(LC.LineSeries, { color, lineWidth: w, priceLineVisible: false, lastValueVisible: false }).setData(d[key]); };
    ov('ema20', '#ffb74d'); ov('ema50', '#ba68c8'); ov('sma20', '#4fc3f7'); ov('sma50', '#81c784'); ov('bbU', '#607d8b'); ov('bbL', '#607d8b'); ov('vwap', '#fff176'); ov('st', '#ff8a65', 2);
    chart.timeScale().fitContent();
    if (rsiEl) {
      rsiChart = LC.createChart(rsiEl, { ...opts, timeScale: { visible: false } });
      const mode = ($('#ind-osc') || {}).value || 'rsi';
      if (mode === 'rsi') { const r = rsiChart.addSeries(LC.LineSeries, { color: '#4ea1ff', lineWidth: 1 }); r.setData(d.rsi); r.createPriceLine({ price: 70, color: '#ef5350', lineStyle: 2 }); r.createPriceLine({ price: 30, color: '#26a69a', lineStyle: 2 }); }
      else { rsiChart.addSeries(LC.HistogramSeries, {}).setData(d.hist.map((x) => ({ ...x, color: x.value >= 0 ? '#26a69a' : '#ef5350' }))); rsiChart.addSeries(LC.LineSeries, { color: '#4ea1ff', lineWidth: 1 }).setData(d.macd); rsiChart.addSeries(LC.LineSeries, { color: '#ffb74d', lineWidth: 1 }).setData(d.signal); }
      rsiChart.timeScale().fitContent();
    }
    window.__candleSeries = cs;
  }

  // ---------- depth panel ----------
  function depthPanel(t) {
    if (!t || !t.depth) return h('div', { class: 'mut' }, 'Market depth needs FULL mode ticks (live Kite) or the demo feed. Kite gives only 5 levels per side.');
    const a = t.a || {}; const mx = Math.max(1, ...t.depth.buy.map((x) => x.quantity), ...t.depth.sell.map((x) => x.quantity));
    const rows = []; for (let i = 0; i < 5; i++) { const b = t.depth.buy[i] || {}; const s = t.depth.sell[i] || {}; rows.push(h('tr', {}, h('td', { class: 'n mut' }, b.orders || ''), h('td', { class: 'n' }, b.quantity || '', h('div', { class: 'bar', style: `width:${((b.quantity || 0) / mx) * 100}%` })), h('td', { class: 'n up' }, inr(b.price)), h('td', { class: 'n dn' }, inr(s.price)), h('td', { class: 'n' }, s.quantity || '', h('div', { class: 'bar ask', style: `width:${((s.quantity || 0) / mx) * 100}%` })), h('td', { class: 'n mut' }, s.orders || ''))); }
    const f = (x) => (x === Infinity ? '∞' : x == null ? '–' : Number(x).toFixed(2));
    return h('div', {}, h('table', { class: 'depth' }, h('thead', {}, h('tr', {}, ['Ord', 'Bid qty', 'Bid', 'Ask', 'Ask qty', 'Ord'].map((x) => h('th', { class: 'n' }, x)))), h('tbody', {}, rows)),
      h('div', { class: 'row' }, h('span', { class: 'tag' }, 'Spread ' + (a.spread == null ? '–' : `${a.spread} (${(a.spreadPct || 0).toFixed(3)}%)`)), h('span', { class: 'tag ' + (a.imbalance5 > 1.5 ? 'pos' : a.imbalance5 < 0.67 ? 'neg' : '') }, 'Top-5 bid/ask ' + f(a.imbalance5)), h('span', { class: 'tag ' + (a.buySellRatio > 1.3 ? 'pos' : a.buySellRatio < 0.77 ? 'neg' : '') }, 'Total buy/sell ' + f(a.buySellRatio)), h('span', { class: 'tag' }, 'Microprice ' + inr(a.microprice))),
      (a.walls || []).length ? h('div', { class: 'warn' }, 'Walls: ' + a.walls.map((w) => `${w.side} ${w.quantity}@${w.price}`).join(', ')) : null,
      t.flow ? h('div', { class: 'mut' }, `Volume spike ×${f(t.flow.spike)} · buy-sell delta ${t.flow.delta ?? '–'}`) : null);
  }

  // ---------- news panel ----------
  function newsList(n, max = 30) {
    if (!n) return h('div', { class: 'mut' }, 'Pick a symbol to load news.');
    const errs = (n.errors || []).length ? h('div', { class: 'mut', style: 'font-size:11px' }, 'Unavailable: ' + n.errors.map((e) => `${e.source} (${e.error})`).join('; ')) : null;
    const s = n.sentiment; const r = n.risk;
    return h('div', {},
      h('div', { class: 'row' }, s ? h('span', { class: 'tag ' + (s.label === 'positive' ? 'pos' : s.label === 'negative' ? 'neg' : '') }, `Sentiment ${s.label} (${s.score}) · ${s.positive}+ / ${s.negative}− of ${s.n}`) : null, r ? h('span', { class: 'tag ' + (r.level === 'today' || r.level === 'high' ? 'hi' : '') }, `Event risk: ${r.level}${r.sizeMult < 1 ? ` (size ×${r.sizeMult})` : ''}`) : null, n.cached ? h('span', { class: 'tag' }, 'cached') : null),
      r && r.notes && r.notes.length ? h('div', { class: 'warn' }, r.notes.join(' · ')) : null,
      (n.items || []).slice(0, max).map((it) => h('div', { class: 'news-item' }, h('div', {}, h('span', { class: 'tag' + (it.official ? ' off' : '') }, it.source), h('span', { class: 'tag' }, it.category), it.url ? h('a', { title: it.url, onclick: () => { navigator.clipboard.writeText(it.url); toast('Link copied – paste it in a Jiv tab to open.'); } }, it.title) : it.title), h('div', { class: 'mut', style: 'font-size:11px' }, tm(it.ts), it.eventDate ? ` · event ${it.eventDate}` : '', it.publisher ? ` · ${it.publisher}` : '', it.alsoIn && it.alsoIn.length ? ` · also in ${it.alsoIn.join(', ')}` : ''))),
      errs, h('div', { class: 'mut', style: 'font-size:11px' }, 'Sources: NSE/BSE filings (official), Google News & optional media RSS. May be delayed or incomplete.'));
  }

  // ---------- views ----------
  const V = {};
  V.dash = async (root) => {
    const wl = ST.watchlists; let wi = 0;
    const listEl = h('div'); const chartEl = h('div', { id: 'chart' }); const rsiEl = h('div', { id: 'rsiPane' }); const depthEl = h('div'); const newsEl = h('div', {}, h('div', { class: 'mut' }, 'Pick a symbol.'));
    const quick = h('div');
    const intervalSel = sel([['day', 'Day'], ['60minute', '1h'], ['15minute', '15m'], ['5minute', '5m'], ['minute', '1m']], 'day');
    const indBoxes = h('div', { class: 'row' }, [['ema20', 'EMA20', true], ['ema50', 'EMA50', true], ['sma20', 'SMA20'], ['sma50', 'SMA50'], ['bbU', 'Bollinger'], ['vwap', 'VWAP'], ['st', 'Supertrend', true]].map(([k, l, on]) => h('label', {}, h('input', { type: 'checkbox', id: 'ind-' + k, checked: !!on, onchange: () => { if (k === 'bbU') { const b = $('#ind-bbL'); if (b) b.checked = $('#ind-bbU').checked; } if (selected) drawChart(chartEl, rsiEl, selected, intervalSel.value); } }), l)), h('input', { type: 'checkbox', id: 'ind-bbL', style: 'display:none' }), h('select', { id: 'ind-osc', onchange: () => selected && drawChart(chartEl, rsiEl, selected, intervalSel.value) }, h('option', { value: 'rsi' }, 'RSI 14'), h('option', { value: 'macd' }, 'MACD')));
    intervalSel.addEventListener('change', () => selected && drawChart(chartEl, rsiEl, selected, intervalSel.value));
    function drawList() {
      const w = wl[wi] || { items: [] };
      listEl.replaceChildren(h('div', { class: 'row' }, sel(wl.map((x, i) => [i, x.name]), wi), h('button', { onclick: async () => { const n = prompt('New watchlist name'); if (n) { wl.push({ name: n, items: [] }); wi = wl.length - 1; await call('saveWatchlists', wl); drawList(); } } }, '+ list')),
        symbolPicker(async (i) => { if (!w.items.find((x) => x.instrument_token === i.instrument_token)) { w.items.push(i); await call('saveWatchlists', wl); drawList(); } }, 'Add symbol…'),
        ...w.items.map((i) => { const t = ticks.get(i.instrument_token); return h('div', { class: 'wl-item' + (selected && selected.instrument_token === i.instrument_token ? ' sel' : ''), 'data-tok': i.instrument_token, onclick: () => pick(i) }, h('span', {}, i.tradingsymbol), h('span', { class: cls(t && t.change_pct) }, t ? `${inr(t.last_price)} ${pct(t.change_pct)}` : '–'), h('span', { class: 'mut', title: 'remove', onclick: async (e) => { e.stopPropagation(); w.items = w.items.filter((x) => x !== i); await call('saveWatchlists', wl); drawList(); } }, '×')); }));
      listEl.querySelector('select').addEventListener('change', (e) => { wi = Number(e.target.value); drawList(); });
    }
    async function pick(i) {
      selected = i; drawList(); drawChart(chartEl, rsiEl, i, intervalSel.value); depthEl.replaceChildren(depthPanel(ticks.get(i.instrument_token)));
      quick.replaceChildren(quickOrder(i));
      newsEl.replaceChildren(h('div', { class: 'mut' }, 'Loading news…')); const n = await safe(T.invoke('news', { exchange: i.exchange, tradingsymbol: i.tradingsymbol })); newsEl.replaceChildren(newsList(n, 15));
    }
    drawList();
    root.append(h('div', { class: 'grid dash' },
      card('Watchlist', listEl),
      h('div', { class: 'grid' }, card(['Chart', h('span', { class: 'grow' }), intervalSel, h('button', { onclick: () => selected && analyseAI(selected) }, 'AI: Analyse this stock'), h('button', { onclick: () => { if (selected) { tab = 'intel'; renderTabs(); render(); } } }, 'Trade setup →')], indBoxes, chartEl, rsiEl), card('Quick order (goes through all safety limits)', quick)),
      h('div', { class: 'grid' }, card('Market depth (5 levels)', depthEl), card(['News & events', h('span', { class: 'grow' }), h('button', { onclick: async () => { if (!selected) return; const n = await safe(T.invoke('news', { exchange: selected.exchange, tradingsymbol: selected.tradingsymbol, force: true })); newsEl.replaceChildren(newsList(n, 15)); } }, '↻')], newsEl))));
    V.dash.onTicks = () => { for (const el of listEl.querySelectorAll('[data-tok]')) { const t = ticks.get(Number(el.dataset.tok)); if (t) { const s = el.children[1]; s.textContent = `${inr(t.last_price)} ${pct(t.change_pct)}`; s.className = cls(t.change_pct); } } if (selected) { depthEl.replaceChildren(depthPanel(ticks.get(selected.instrument_token))); const t = ticks.get(selected.instrument_token); if (t && window.__candleSeries && $('#chart')) { /* live candle update is approximate for daily */ } } };
    const first = (wl[0] || { items: [] }).items[0]; if (selected) pick(selected); else if (first) pick(first);
  };
  function quickOrder(i) {
    const side = sel(['BUY', 'SELL']); const qty = num(1, 70); const type = sel(['LIMIT', 'MARKET', 'SL', 'SL-M']); const price = num(((ticks.get(i.instrument_token) || {}).last_price) || ''); const trig = num(''); const prod = sel(['CNC', 'MIS', 'NRML']);
    return h('div', {}, h('div', { class: 'row' }, h('b', {}, `${i.exchange}:${i.tradingsymbol}`), side, h('label', {}, 'Qty', qty), type, h('label', {}, 'Price', price), h('label', {}, 'Trigger', trig), prod,
      h('button', { class: 'pri', onclick: async () => { const o = { exchange: i.exchange, tradingsymbol: i.tradingsymbol, transaction_type: side.value, quantity: Number(qty.value), order_type: type.value, product: prod.value }; if (['LIMIT', 'SL'].includes(type.value)) o.price = Number(price.value); if (['SL', 'SL-M'].includes(type.value)) o.trigger_price = Number(trig.value); const r = await call('placeOrder', { order: o }); toast(r && r.ok === false ? 'Blocked: ' + r.reason : `Order ${ST.mode === 'live' ? 'sent' : '(paper) placed'}: ${r && (r.order_id || r.id) || ''}`, r && r.ok === false ? 'err' : ''); } }, ST.mode === 'live' ? 'Place LIVE order' : 'Place paper order')),
    h('div', { class: 'mut' }, 'Live orders ask for confirmation. Max order value, qty, orders/day, daily-loss halt, allowed symbols, market hours, duplicate guard and rate limit always apply.'));
  }
  async function analyseAI(i) {
    const d = h('pre', {}, 'Asking your AI provider (market data only – no keys, no account data)…'); showModal(`AI analysis – ${i.tradingsymbol}`, d);
    try { const r = await T.invoke('analyse', { token: i.instrument_token }); d.textContent = `${r.text}\n\n(${r.provider}) Ideas, not investment advice.`; } catch (e) { d.textContent = String(e.message || e); }
  }
  function showModal(title, body) { const m = h('div', { style: 'position:fixed;inset:40px 15%;z-index:20;overflow:auto', class: 'card' }, h('h3', {}, title, h('span', { class: 'grow' }), h('button', { onclick: () => m.remove() }, 'Close')), body); document.body.append(m); return m; }

  V.intel = async (root) => {
    const out = h('div'); const newsEl = h('div'); const intraday = h('input', { type: 'checkbox' }); const aiEl = h('div');
    let inst = selected;
    const run = async () => {
      if (!inst) { out.replaceChildren(h('div', { class: 'mut' }, 'Pick a symbol.')); return; }
      out.replaceChildren(h('div', { class: 'mut' }, `Building setup for ${inst.tradingsymbol} (technicals, depth, pre-open, post-close score, news, event risk)…`)); newsEl.replaceChildren(h('div', { class: 'mut' }, 'Loading news…'));
      const [st, n] = await Promise.all([safe(T.invoke('setup', { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, intraday: intraday.checked, allowShort: intraday.checked })), safe(T.invoke('news', { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol }))]);
      newsEl.replaceChildren(newsList(n, 40)); out.replaceChildren(st ? setupView(st) : h('div', { class: 'dn' }, 'Could not build a setup.'));
    };
    root.append(h('div', { class: 'row' }, symbolPicker((i) => { inst = i; selected = i; run(); }), h('label', {}, intraday, 'Intraday / allow short (MIS)'), h('button', { class: 'pri', onclick: run }, 'Generate setup'),
      h('button', { onclick: async () => { if (!inst) return; aiEl.replaceChildren(h('div', { class: 'mut' }, 'Sending ONLY headlines + public metadata to your AI provider…')); try { const r = await T.invoke('newsAi', { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol }); aiEl.replaceChildren(h('div', {}, r.parsed ? h('div', {}, h('b', {}, `AI sentiment: ${r.parsed.label} (${r.parsed.score})`), h('p', {}, r.parsed.summary || ''), r.parsed.key_risks ? h('ul', {}, r.parsed.key_risks.map((k) => h('li', {}, k))) : null) : h('pre', {}, r.text), h('div', { class: 'mut' }, `Offline score ${r.offline.score} (${r.offline.label}) · ${r.provider} · Not investment advice.`))); } catch (e) { aiEl.replaceChildren(h('div', { class: 'dn' }, String(e.message || e))); } } }, 'AI news summary (optional)'),
      h('span', { class: 'advice' }, 'Ideas, not investment advice.')));
    root.append(h('div', { class: 'grid g2' }, card('Trade setup', out), h('div', { class: 'grid' }, card('AI summary', aiEl), card('News, filings & events', newsEl))));
    if (inst) run(); else out.replaceChildren(h('div', { class: 'mut' }, 'Pick a symbol to analyse its chart, order book, scans and news.'));
  };
  function setupView(st) {
    const dirCls = st.direction === 'BUY' ? 'up' : st.direction === 'SELL' ? 'dn' : 'mut';
    const meter = (v) => h('div', { class: 'meter' }, h('div', { style: `width:${Math.round(Math.abs(v) * 100)}%;background:${v >= 0 ? 'var(--up)' : 'var(--dn)'}` }));
    const btn = (kind, label) => h('button', { disabled: !st.actionable || (kind === 'gtt' && !st.gttInput), onclick: async () => { const r = await call('setupCreate', { setup: st, kind }); toast(r && r.note ? r.note : kind === 'gtt' ? `GTT created: ${r && r.id}` : 'Done'); } }, label);
    return h('div', {},
      h('div', { class: 'row' }, h('span', { class: 'big ' + dirCls }, st.direction === 'NONE' ? 'NO TRADE' : st.direction), h('span', { class: 'tag' }, `Confidence ${st.confidence}/100`), h('span', { class: 'tag' }, `Signal agreement ${Math.round((st.agreement || 0) * 100)}%`), h('span', { class: 'tag ' + (st.eventRisk === 'today' || st.eventRisk === 'high' ? 'hi' : '') }, `Event risk: ${st.eventRisk}`)),
      st.entry ? table(['Entry', 'Trigger', 'Stop (1.5 ATR)', 'Target 1', 'Target 2', 'R:R', 'Qty', 'Value ₹', 'Risk ₹', 'Est. charges ₹'], [h('tr', {}, h('td', {}, `${st.entryType} ₹${st.entry}`), h('td', {}, st.trigger ? '₹' + st.trigger : '–'), h('td', { class: 'dn' }, '₹' + st.stop), h('td', { class: 'up' }, '₹' + st.targets[0]), h('td', { class: 'up' }, '₹' + st.targets[1]), h('td', { class: 'n' }, st.rr), h('td', { class: 'n' }, st.qty), h('td', { class: 'n' }, inr(st.value, 0)), h('td', { class: 'n' }, inr(st.riskAmount, 0)), h('td', { class: 'n' }, inr(st.estCharges)))]) : null,
      st.qtyNotes && st.qtyNotes.length ? h('div', { class: 'mut' }, 'Qty: ' + st.qtyNotes.join('; ')) : null,
      h('h4', {}, 'Why'), h('ul', {}, st.reasons.map((r) => h('li', {}, r))),
      st.warnings.length ? h('div', {}, h('h4', { class: 'warn' }, 'Warnings'), h('ul', {}, st.warnings.map((r) => h('li', { class: 'warn' }, r)))) : null,
      h('h4', {}, 'Components'), table(['Input', 'Score', '', 'Weight'], st.components.map((c) => h('tr', {}, h('td', {}, c.name), h('td', { class: 'n ' + cls(c.score) }, c.score.toFixed(2)), h('td', { style: 'width:120px' }, meter(c.score)), h('td', { class: 'n' }, c.weight)))),
      h('div', { class: 'row', style: 'margin-top:8px' }, btn('paper_rule', 'Create rule (disarmed)'), btn('plan', 'Create pre-market plan (draft)'), btn('gtt', 'Create GTT OCO (asks to confirm)')),
      h('div', { class: 'mut' }, `${st.label} Nothing is ordered until you arm a rule/plan or confirm. Paper mode by default; all limits and the kill switch apply. ATR ${st.atr} (${st.atrPct}%).`));
  }

  const COND_TYPES = [['price', 'LTP'], ['change_pct', '% change'], ['rsi', 'RSI'], ['cross', 'MA cross'], ['supertrend', 'Supertrend'], ['buy_sell_ratio', 'Total buy/sell ratio'], ['depth_imbalance', 'Top-5 imbalance'], ['spread', 'Spread'], ['volume_spike', 'Volume spike ×'], ['wall', 'Order wall']];
  function condEditor(c) {
    const box = h('div', { class: 'cond' }); const type = sel(COND_TYPES, c.type || 'price');
    const draw = () => {
      const t = type.value; const op = sel(['>=', '<=', '>', '<'], c.op || '>='); const val = num(c.value ?? '');
      let extra = [op, val];
      if (t === 'cross') { const f = sel(['ema', 'sma'], (c.fast || {}).kind || 'ema'); const fn = num((c.fast || {}).n || 9, 50); const s = sel(['ema', 'sma'], (c.slow || {}).kind || 'ema'); const sn = num((c.slow || {}).n || 21, 50); const d = sel(['above', 'below'], c.dir || 'above'); extra = [f, fn, 'crosses', d, s, sn]; box.get = () => ({ type: t, fast: { kind: f.value, n: Number(fn.value) }, slow: { kind: s.value, n: Number(sn.value) }, dir: d.value }); }
      else if (t === 'supertrend') { const d = sel(['up', 'down'], c.dir || 'up'); extra = ['direction', d]; box.get = () => ({ type: t, dir: d.value }); }
      else if (t === 'wall') { const sd = sel([['bid', 'bid (support)'], ['ask', 'ask (resistance)']], c.side || 'bid'); const mq = num(c.minQty || 10000); const pr = num(c.price ?? ''); const ev = sel(['present', 'appear', 'disappear'], c.event || 'present'); extra = [sd, 'qty ≥', mq, '@ price', pr, ev]; box.get = () => ({ type: t, side: sd.value, minQty: Number(mq.value), price: pr.value === '' ? null : Number(pr.value), event: ev.value }); }
      else if (t === 'spread') { const u = sel([['abs', '₹'], ['pct', '%']], c.unit || 'abs'); extra = [op, val, u]; box.get = () => ({ type: t, op: op.value, value: Number(val.value), unit: u.value }); }
      else box.get = () => ({ type: t, op: op.value, value: Number(val.value) });
      box.replaceChildren(type, ...extra, h('button', { onclick: () => box.remove() }, '×'));
    };
    type.addEventListener('change', draw); draw(); return box;
  }
  V.rules = async (root) => {
    const rules = await call('state').then((s) => s.rules);
    let inst = null; const name = h('input', { placeholder: 'Rule name' }); const side = sel(['BUY', 'SELL']); const qty = num(1, 70); const prod = sel(['MIS', 'CNC', 'NRML']); const ot = sel(['LIMIT', 'MARKET', 'SL']); const lp = num(''); const tp = num(''); const logic = sel(['AND', 'OR']);
    const conds = h('div', {}, condEditor({ type: 'price' })); const exitMode = sel([['none', 'No auto exit'], ['local', 'Local OCO (Jiv must run)'], ['gtt', 'GTT OCO at Zerodha (CNC/NRML)']], 'local'); const stopPct = num(1, 60); const tgtPct = num(2, 60);
    const form = card('New rule (saved DISARMED – arm it below)', h('div', { class: 'row' }, symbolPicker((i) => { inst = i; }), name, side, h('label', {}, 'Qty', qty), prod, ot, h('label', {}, 'Limit', lp), h('label', {}, 'Trigger', tp)),
      h('div', { class: 'row' }, 'When', logic, 'of:', h('button', { onclick: () => conds.append(condEditor({ type: 'price' })) }, '+ condition')), conds,
      h('div', { class: 'row' }, 'Exit', exitMode, h('label', {}, 'Stop %', stopPct), h('label', {}, 'Target %', tgtPct)),
      h('button', { class: 'pri', onclick: async () => { if (!inst) return toast('Pick a symbol', 'err'); const r = { name: name.value || `${side.value} ${inst.tradingsymbol}`, exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, instrument_token: inst.instrument_token, side: side.value, qty: Number(qty.value), product: prod.value, orderType: ot.value, limitPrice: Number(lp.value) || undefined, triggerPrice: Number(tp.value) || undefined, logic: logic.value, conditions: [...conds.children].map((c) => c.get()), exit: exitMode.value === 'none' ? null : { mode: exitMode.value, stopPct: Number(stopPct.value), targetPct: Number(tgtPct.value) } }; await call('saveRule', r, 'Rule saved (disarmed).'); render(); } }, 'Save rule'));
    root.append(form, card('Rules (evaluated in the main process on every tick)', table(['Name', 'Symbol', 'Side/qty', 'Type', 'Conditions', 'Exit', 'State', ''], rules.map((r) => h('tr', {}, h('td', {}, r.name), h('td', {}, r.tradingsymbol), h('td', { class: r.side === 'BUY' ? 'up' : 'dn' }, `${r.side} ${r.qty} ${r.product}`), h('td', {}, r.orderType + (r.limitPrice ? ' ₹' + r.limitPrice : '')), h('td', {}, `${r.logic}: ` + r.conditions.map((c) => c.type + (c.op ? ` ${c.op} ${c.value}` : '')).join(', ')), h('td', {}, r.exit ? `${r.exit.mode} ${r.exit.stop || (r.exit.stopPct ? r.exit.stopPct + '%' : '')}/${r.exit.target || (r.exit.targetPct ? r.exit.targetPct + '%' : '')}` : '–'), h('td', {}, `${r.enabled ? 'ARMED' : 'disarmed'} · ${r.state || 'idle'}${r.lastError ? ' · ' + r.lastError : ''}`),
      h('td', {}, h('button', { onclick: async () => { await call('enableRule', { id: r.id, on: !r.enabled }); render(); } }, r.enabled ? 'Disarm' : 'Arm'), h('button', { onclick: async () => { const bt = await call('backtest', { rule: r, interval: 'day', days: 365 }); showModal('Backtest ' + r.name, h('pre', {}, JSON.stringify(bt.summary, null, 2))); } }, 'Backtest'), h('button', { class: 'danger', onclick: async () => { if (confirm('Delete rule?')) { await call('removeRule', { id: r.id }); render(); } } }, 'Delete')))))));
  };

  V.planner = async (root) => {
    const s = await call('state'); const plans = s.plans; const amo = s.market.amo;
    const cd = h('span', { class: 'big' }); const upd = () => { const ms = ST.market.msToOpen; cd.textContent = ms > 0 ? `${Math.floor(ms / 3600e3)}h ${Math.floor((ms % 3600e3) / 60e3)}m ${Math.floor((ms % 60e3) / 1000)}s to 09:15` : 'Market open / closed'; }; upd(); V.planner.onClock = upd;
    let inst = null; const mode = sel([['server', 'Server (AMO → GTT OCO after fill)'], ['local', 'Local (armed rule fires on first tick)']]); const side = sel(['BUY', 'SELL']); const qty = num(1, 70); const prod = sel(['CNC', 'MIS', 'NRML']); const et = sel(['LIMIT', 'MARKET', 'SL']); const ep = num(''); const etr = num(''); const sl = num(''); const tg = num(''); const upfront = h('input', { type: 'checkbox' });
    root.append(h('div', { class: 'grid g2' },
      card('Countdown & clock', cd, h('div', {}, `AMO window: ${amo.open ? 'OPEN' : 'closed'} – ${amo.label || ''}`), h('div', { class: 'mut' }, `Clock offset vs NTP: ${s.timeSync ? s.timeSync.offset + ' ms (' + s.timeSync.source + ')' : 'not measured'}`), h('button', { onclick: async () => { const t = await call('timeSync'); toast(`Clock offset ${t.offset} ms, delay ${t.delay} ms`); } }, 'Re-measure clock'),
        h('p', { class: 'warn' }, 'A fill is NOT guaranteed: AMO/pre-open orders follow the auction and price-time priority. Being early only gets you in the queue at 09:00/09:15. All safety limits apply.')),
      card('New plan', h('div', { class: 'row' }, symbolPicker((i) => { inst = i; }), mode, side, h('label', {}, 'Qty', qty), prod), h('div', { class: 'row' }, 'Entry', et, h('label', {}, 'Price', ep), h('label', {}, 'Trigger', etr)), h('div', { class: 'row' }, h('label', {}, 'Stop trigger', sl), h('label', {}, 'Target', tg), h('label', {}, upfront, 'Upfront GTT (needs holdings)')),
        h('button', { class: 'pri', onclick: async () => { if (!inst) return toast('Pick a symbol', 'err'); await call('planCreate', { mode: mode.value, exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, instrument_token: inst.instrument_token, side: side.value, qty: Number(qty.value), product: prod.value, entry: { type: et.value, price: Number(ep.value) || undefined, trigger: Number(etr.value) || undefined }, stop: { trigger: Number(sl.value), type: 'SL-M' }, target: { price: Number(tg.value) || undefined }, upfrontGtt: upfront.checked }, 'Plan created (draft).'); render(); } }, 'Create plan (draft)'))),
    card('Plans', table(['Symbol', 'Mode', 'Side/qty', 'Entry', 'Stop', 'Target', 'State', 'Log', ''], plans.map((p) => h('tr', {}, h('td', {}, p.tradingsymbol), h('td', {}, p.mode), h('td', { class: p.side === 'BUY' ? 'up' : 'dn' }, `${p.side} ${p.qty} ${p.product}`), h('td', {}, `${p.entry.type} ${p.entry.price || ''} ${p.entry.trigger ? 'trg ' + p.entry.trigger : ''}`), h('td', {}, p.stop.trigger), h('td', {}, p.target.price || '–'), h('td', {}, p.state + (p.warns && p.warns.length ? ' ⚠' : '')), h('td', { class: 'mut', style: 'max-width:280px' }, (p.log || []).slice(-3).map((l) => h('div', {}, `${tm(l.t).slice(-8)} ${l.msg}`))),
      h('td', {}, h('button', { onclick: async () => { const r = await call('planPrecheck', { id: p.id }); showModal('Pre-check ' + p.tradingsymbol, table(['Check', 'OK', 'Detail'], r.checks.map((c) => h('tr', {}, h('td', {}, c.name), h('td', { class: c.ok ? 'up' : 'dn' }, c.ok ? '✓' : '✗'), h('td', {}, c.detail))))); } }, 'Pre-check'), p.state === 'draft' ? h('button', { class: 'pri', onclick: async () => { await call('planArm', { id: p.id }, 'Plan armed.'); render(); } }, 'Arm') : null, !['done', 'cancelled', 'failed', 'draft'].includes(p.state) ? h('button', { onclick: async () => { await call('planCancel', { id: p.id, exits: confirm('Also cancel protective exits (stop/target)?') }); render(); } }, 'Cancel') : null, h('button', { class: 'danger', onclick: async () => { await call('planRemove', { id: p.id }); render(); } }, 'Remove')))))));
  };

  const ideaTable = (rows, kind) => table(['Symbol', 'Score', kind === 'pre' ? 'Gap %' : 'Chg %', kind === 'pre' ? 'Imbalance' : 'Vol ×', 'Entry / Stop / Target', 'Qty', 'Reasons', ''], (rows || []).map((r) => h('tr', {}, h('td', {}, r.symbol, r.thin ? h('span', { class: 'tag hi' }, 'thin') : null), h('td', { class: 'n' }, (r.score ?? r.strength ?? 0).toFixed ? (r.score ?? r.strength).toFixed(2) : r.score), h('td', { class: 'n ' + cls(r.gapPct ?? r.changePct) }, pct(r.gapPct ?? r.changePct)), h('td', { class: 'n' }, kind === 'pre' ? (r.imbalance === Infinity ? '∞' : r.imbalance) : r.volRatio), h('td', {}, r.levels ? `${r.levels.entry} / ${r.levels.stop} / ${r.levels.target}` : '–'), h('td', { class: 'n' }, r.qty ?? '–'), h('td', { class: 'mut', style: 'max-width:360px' }, (r.reasons || []).join('; ')),
    h('td', {}, r.levels ? [h('button', { onclick: async () => { await call('ideaToRule', { idea: r, qty: r.qty }, 'Paper rule saved (disarmed) – see Rules.'); } }, '→ Rule'), h('button', { onclick: async () => { await call('ideaToPlan', { idea: r, qty: r.qty, mode: r.side === 'SELL' ? 'local' : 'server' }, 'Plan created (draft) – see Planner.'); } }, '→ Plan')] : null, h('button', { onclick: () => { const i = { exchange: 'NSE', tradingsymbol: r.symbol }; T.invoke('search', { q: r.symbol }).then((l) => { selected = (l || []).find((x) => x.tradingsymbol === r.symbol) || i; tab = 'intel'; renderTabs(); render(); }); } }, 'Setup')))));
  const uniSel = () => sel([['smallcap250', 'NIFTY Smallcap 250'], ['midcap150', 'NIFTY Midcap 150']]);
  V.preopen = async (root) => {
    const u = uniSel(); const out = h('div'); const minGap = num(1, 60); const brief = h('div');
    root.append(h('div', { class: 'row' }, u, h('label', {}, 'Min gap %', minGap), h('button', { class: 'pri', onclick: async () => { out.replaceChildren('Scanning…'); const r = await call('preopenScan', { universe: u.value, minGapPct: Number(minGap.value) }); out.replaceChildren(h('div', { class: 'mut' }, `${r.source} · ${r.session.label} · ${r.considered} considered · ${tm(r.at)} ${r.warn || ''}`), card('Gap-ups', ideaTable(r.gapUps, 'pre')), card('Gap-downs', ideaTable(r.gapDowns, 'pre'))); V.preopen.last = r; } }, 'Scan pre-open'), h('button', { onclick: async () => { if (!V.preopen.last) return; brief.textContent = 'Asking AI (ranked data only)…'; const r = await call('brief', { kind: 'pre', data: V.preopen.last }); brief.replaceChildren(h('pre', {}, r.text)); } }, 'AI brief (optional)'), h('span', { class: 'advice' }, 'Ideas, not investment advice')),
      h('div', { class: 'mut' }, 'Best between 09:00 and 09:08 IST. IEP = indicative equilibrium price. Thin IEP volume is filtered out.'), brief, out);
  };
  V.eod = async (root) => {
    const u = uniSel(); const out = h('div'); const top = num(20, 60); const brief = h('div');
    root.append(h('div', { class: 'row' }, u, h('label', {}, 'Top', top), h('button', { class: 'pri', onclick: async () => { out.replaceChildren('Scanning… (can take a few minutes; requests are rate-limited)'); const r = await call('eodScan', { universe: u.value, top: Number(top.value) }); out.replaceChildren(h('div', { class: 'mut' }, `${r.source} · ${r.scanned} scanned · ${r.rejected} filtered out · ${tm(r.at)} · ${r.label}`), card('Next-day long ideas', ideaTable(r.buys, 'eod')), card('Weak / short ideas (intraday only)', ideaTable(r.sells, 'eod'))); V.eod.last = r; } }, 'Run post-close scan'), h('button', { onclick: async () => { if (!V.eod.last) return; brief.textContent = 'Asking AI (ranked data only)…'; const r = await call('brief', { kind: 'eod', data: V.eod.last }); brief.replaceChildren(h('pre', {}, r.text)); } }, 'AI brief (optional)'), h('span', { class: 'advice' }, 'Ideas, not investment advice')),
      h('div', { class: 'mut' }, 'Best after 18:00 IST when the bhavcopy (with delivery %) is published. ATR-based entry/stop/target; quantity capped for thin stocks.'), brief, out);
  };
  V.proposals = async (root) => {
    const ps = await call('proposals');
    root.append(card('Trade proposals from the AI agent / chatbot (it can only PROPOSE – you decide)', table(['Time', 'Source', 'Trade', 'Stop/Target', 'Reason', 'Status', ''], ps.map((p) => h('tr', {}, h('td', {}, tm(p.ts)), h('td', {}, p.source), h('td', { class: p.side === 'BUY' ? 'up' : 'dn' }, `${p.side} ${p.qty} ${p.exchange}:${p.tradingsymbol} ${p.order_type}${p.price ? ' ₹' + p.price : ''}`), h('td', {}, `${p.stop || '–'} / ${p.target || '–'}`), h('td', { class: 'mut' }, p.reason || ''), h('td', {}, p.status + (p.result ? ' ' + p.result : '')),
      h('td', {}, p.status === 'pending' ? [h('button', { class: 'pri', onclick: async () => { await call('approve', { id: p.id }, 'Approved – order sent through all safety limits.'); render(); } }, 'Approve & place'), h('button', { onclick: async () => { await call('reject', { id: p.id }); render(); } }, 'Reject')] : null))))));
  };
  V.orders = async (root) => {
    const [ord, pos, hold, gtts, mg] = await Promise.all([safe(T.invoke('orders')), safe(T.invoke('positions')), safe(T.invoke('holdings')), safe(T.invoke('gtts')), safe(T.invoke('margins'))]);
    const net = (pos && pos.net) || []; const pnl = net.reduce((s, p) => s + (Number(p.pnl) || 0), 0);
    root.append(h('div', { class: 'grid g3' }, card('Day P&L', h('div', { class: 'big ' + cls(pnl) }, '₹' + inr(pnl))), card('Funds', mg && mg.equity ? h('div', {}, `Available ₹${inr(mg.equity.net)}`) : h('div', { class: 'mut' }, ST.mode === 'live' ? '–' : 'Paper account')), card('Limits used', h('div', {}, `${ST.guard.ordersToday}/${ST.guard.limits.maxOrdersPerDay} orders today${ST.guard.halted ? ' · HALTED (daily loss)' : ''}`), ST.mode !== 'live' ? h('button', { onclick: async () => { if (confirm('Reset paper account?')) { await call('resetPaper'); render(); } } }, 'Reset paper') : null)),
      card('Positions', table(['Symbol', 'Product', 'Qty', 'Avg', 'LTP', 'P&L'], net.map((p) => h('tr', {}, h('td', {}, p.tradingsymbol), h('td', {}, p.product), h('td', { class: 'n' }, p.quantity), h('td', { class: 'n' }, inr(p.average_price)), h('td', { class: 'n' }, inr(p.last_price)), h('td', { class: 'n ' + cls(p.pnl) }, inr(p.pnl)))))),
      card('Orders', table(['Time', 'Symbol', 'Side', 'Qty', 'Type', 'Price', 'Status', 'Tag', ''], (ord || []).slice().reverse().map((o) => h('tr', {}, h('td', {}, o.order_timestamp || tm(o.ts)), h('td', {}, o.tradingsymbol), h('td', { class: o.transaction_type === 'BUY' ? 'up' : 'dn' }, o.transaction_type), h('td', { class: 'n' }, `${o.filled_quantity || 0}/${o.quantity}`), h('td', {}, o.order_type + (o.variety === 'amo' ? ' AMO' : '')), h('td', { class: 'n' }, inr(o.average_price || o.price)), h('td', {}, o.status, o.status_message ? h('div', { class: 'mut' }, o.status_message) : null), h('td', { class: 'mut' }, o.tag || ''), h('td', {}, ['OPEN', 'TRIGGER PENDING', 'AMO REQ RECEIVED', 'open'].includes(o.status) ? h('button', { onclick: async () => { await call('cancelOrder', { id: o.order_id }); render(); } }, 'Cancel') : null))))),
      card('Holdings', table(['Symbol', 'Qty', 'Avg', 'LTP', 'P&L'], (hold || []).map((x) => h('tr', {}, h('td', {}, x.tradingsymbol), h('td', { class: 'n' }, x.quantity), h('td', { class: 'n' }, inr(x.average_price)), h('td', { class: 'n' }, inr(x.last_price)), h('td', { class: 'n ' + cls(x.pnl) }, inr(x.pnl)))))),
      card('GTTs', table(['ID', 'Symbol', 'Type', 'Triggers', 'Status', ''], (gtts || []).map((g) => h('tr', {}, h('td', {}, g.id), h('td', {}, (g.condition && g.condition.tradingsymbol) || g.tradingsymbol), h('td', {}, g.type || 'two-leg'), h('td', {}, ((g.condition && g.condition.trigger_values) || [g.stop, g.target]).join(' / ')), h('td', {}, g.status), h('td', {}, g.status === 'active' ? h('button', { onclick: async () => { await call('deleteGtt', { id: g.id }); render(); } }, 'Delete') : null))))));
  };
  V.options = async (root) => {
    const name = h('input', { value: 'NIFTY', style: 'width:120px' }); const exp = h('input', { placeholder: 'expiry YYYY-MM-DD (blank = nearest)', style: 'width:220px' }); const out = h('div');
    root.append(h('div', { class: 'row' }, name, exp, h('button', { class: 'pri', onclick: async () => { const r = await call('optionChain', { name: name.value, expiry: exp.value || undefined }); out.replaceChildren(h('div', { class: 'row' }, h('span', { class: 'tag' }, `PCR ${r.pcr}`), h('span', { class: 'tag' }, `Max pain ${r.maxPain}`), h('span', { class: 'tag' }, `ATM ${r.atm}`), h('span', { class: 'tag' }, `Spot ${inr(r.spot)}`), h('span', { class: 'tag' }, `Expiry ${r.expiry}`)), table(['CE OI', 'CE vol', 'CE LTP', 'Strike', 'PE LTP', 'PE vol', 'PE OI'], r.rows.map((x) => h('tr', { style: x.strike === r.atm ? 'background:#1f2a37' : '' }, h('td', { class: 'n' }, x.CE ? x.CE.oi : ''), h('td', { class: 'n' }, x.CE ? x.CE.volume : ''), h('td', { class: 'n' }, x.CE ? inr(x.CE.ltp) : ''), h('td', { class: 'n' }, h('b', {}, x.strike)), h('td', { class: 'n' }, x.PE ? inr(x.PE.ltp) : ''), h('td', { class: 'n' }, x.PE ? x.PE.volume : ''), h('td', { class: 'n' }, x.PE ? x.PE.oi : ''))))); } }, 'Load chain')), h('div', { class: 'mut' }, 'Needs a Kite login (instrument list + quotes).'), out);
  };
  V.tools = async (root) => {
    const seg = sel([['equity_intraday', 'Equity intraday'], ['equity_delivery', 'Equity delivery'], ['equity_futures', 'Equity futures'], ['equity_options', 'Equity options'], ['commodity_futures', 'Commodity futures'], ['currency_futures', 'Currency futures']]); const ex = sel(['NSE', 'BSE', 'MCX']); const buy = num(1000); const sellp = num(1010); const q = num(100); const co = h('pre');
    const cap = num(ST.capital || 100000, 110); const rp = num(1, 60); const en = num(1000); const sp = num(980); const ps = h('pre');
    const sym = { v: null }; const btOut = h('pre'); const conds = h('div', {}, condEditor({ type: 'cross', fast: { kind: 'ema', n: 9 }, slow: { kind: 'ema', n: 21 } })); const stp = num(2, 60); const tgp = num(4, 60); const slip = num(0.05, 60);
    root.append(h('div', { class: 'grid g3' },
      card('Charges (Zerodha schedule)', h('div', { class: 'row' }, seg, ex), h('div', { class: 'row' }, h('label', {}, 'Buy', buy), h('label', {}, 'Sell', sellp), h('label', {}, 'Qty', q)), h('button', { class: 'pri', onclick: async () => { const r = await call('charges', { segment: seg.value, exchange: ex.value, buy: Number(buy.value), sell: Number(sellp.value), qty: Number(q.value) }); co.textContent = JSON.stringify(r, null, 2); } }, 'Calculate'), co),
      card('Position size', h('div', { class: 'row' }, h('label', {}, 'Capital ₹', cap), h('label', {}, 'Risk %', rp)), h('div', { class: 'row' }, h('label', {}, 'Entry', en), h('label', {}, 'Stop', sp)), h('button', { class: 'pri', onclick: async () => { const r = await call('positionSize', { capital: Number(cap.value), riskPct: Number(rp.value), entry: Number(en.value), stop: Number(sp.value) }); ps.textContent = JSON.stringify(r, null, 2); } }, 'Calculate'), ps),
      card('Backtest (daily or intraday candles)', h('div', { class: 'row' }, symbolPicker((i) => { sym.v = i; })), conds, h('button', { onclick: () => conds.append(condEditor({ type: 'rsi', op: '<=', value: 30 })) }, '+ condition'), h('div', { class: 'row' }, h('label', {}, 'Stop %', stp), h('label', {}, 'Target %', tgp), h('label', {}, 'Slippage %', slip)),
        h('button', { class: 'pri', onclick: async () => { if (!sym.v) return toast('Pick a symbol', 'err'); const rule = { exchange: sym.v.exchange, tradingsymbol: sym.v.tradingsymbol, side: 'BUY', qty: 1, product: 'CNC', orderType: 'MARKET', logic: 'AND', conditions: [...conds.children].filter((c) => c.get).map((c) => c.get()), exit: { mode: 'local', stopPct: Number(stp.value), targetPct: Number(tgp.value) } }; const r = await call('backtest', { rule, interval: 'day', days: 730, slippagePct: Number(slip.value) }); btOut.textContent = JSON.stringify(r.summary, null, 2) + `\n\nLast trades:\n` + r.trades.slice(-10).map((t) => JSON.stringify(t)).join('\n'); } }, 'Run backtest'), btOut)));
  };
  V.journal = async (root) => {
    const j = await call('journal'); const note = h('input', { placeholder: 'Note / lesson', style: 'width:420px' });
    root.append(card(['Journal', h('span', { class: 'grow' }), h('button', { onclick: async () => { const r = await call('journalExport'); if (r && r.file) toast('Saved ' + r.file); } }, 'Export CSV')], h('div', { class: 'row' }, ...Object.entries(j.stats).map(([k, v]) => h('span', { class: 'tag' }, `${k}: ${v}`))), h('div', { class: 'row' }, note, h('button', { onclick: async () => { await call('journalAdd', { note: note.value }); render(); } }, 'Add note')),
      table(['Time', 'Mode', 'Symbol', 'Side', 'Qty', 'Price', 'P&L', 'Source', 'Note'], j.entries.slice().reverse().map((e) => h('tr', {}, h('td', {}, tm(e.ts)), h('td', {}, e.mode), h('td', {}, e.tradingsymbol || ''), h('td', {}, e.side || ''), h('td', { class: 'n' }, e.qty ?? ''), h('td', { class: 'n' }, e.price ?? ''), h('td', { class: 'n ' + cls(e.pnl) }, e.pnl != null ? inr(e.pnl) : ''), h('td', {}, e.source || ''), h('td', {}, e.note || ''))))));
  };
  V.alerts = async (root) => {
    const s = await call('state'); const alerts = s.alerts; let inst = null; const op = sel([['>=', 'LTP ≥'], ['<=', 'LTP ≤'], ['chg>=', '% chg ≥'], ['chg<=', '% chg ≤']]); const pr = num('');
    const na = h('input', { type: 'checkbox', checked: s.newsAlerts, onchange: () => call('newsPrefs', { alerts: na.checked }, 'Saved') });
    root.append(card('Price alerts (Windows notifications)', h('div', { class: 'row' }, symbolPicker((i) => { inst = i; }), op, pr, h('button', { class: 'pri', onclick: async () => { if (!inst) return; alerts.push({ instrument_token: inst.instrument_token, tradingsymbol: inst.tradingsymbol, op: op.value, price: Number(pr.value) }); await call('saveAlerts', alerts, 'Alert saved'); render(); } }, 'Add alert')),
      table(['Symbol', 'Condition', 'Fired', ''], alerts.map((a, i) => h('tr', {}, h('td', {}, a.tradingsymbol), h('td', {}, `${a.op} ${a.price}`), h('td', {}, a.fired ? tm(a.fired) : '–'), h('td', {}, h('button', { onclick: async () => { alerts.splice(i, 1); await call('saveAlerts', alerts); render(); } }, 'Delete')))))),
    card('News alerts', h('label', {}, na, 'Notify me about new NSE filings for watchlist & holdings symbols (checked about every 10 minutes, 07:00–21:00 IST)')));
  };
  V.audit = async (root) => { const a = await call('audit'); root.append(card('Audit log (orders, rules, kill switch, keys, AI calls – no secrets)', table(['Time', 'Event'], a.map((e) => h('tr', {}, h('td', {}, tm(e.ts || e.time)), h('td', { class: 'mut' }, JSON.stringify(e).slice(0, 400))))))); };
  V.settings = async (root) => {
    const s = await call('state'); const ss = s.session;
    const key = h('input', { placeholder: ss.apiKeyHint || 'API key', style: 'width:220px' }); const secret = h('input', { type: 'password', placeholder: ss.hasKeys ? '•••••• (saved – leave blank to keep)' : 'API secret', style: 'width:260px' }); const redir = h('input', { value: s.redirectUrl, style: 'width:300px' });
    const L = s.guard.limits; const f = {}; const lim = (k, label) => { f[k] = num(L[k], 110); return h('label', {}, label, f[k]); };
    const allowed = h('input', { value: (L.allowedSymbols || []).join(','), placeholder: 'blank = all', style: 'width:300px' }); const mh = h('input', { type: 'checkbox', checked: L.marketHoursOnly });
    const phrase = h('input', { placeholder: s.livePhrase, style: 'width:260px' }); const mp = num(s.marketProtection, 70); const capital = num(s.capital, 120); const riskPct = num(s.riskPct || 1, 60);
    const srcBoxes = Object.entries(s.newsSources).map(([k, v]) => { const c = h('input', { type: 'checkbox', checked: v, 'data-k': k }); return h('label', {}, c, { nse: 'NSE filings', bse: 'BSE filings', google: 'Google News', moneycontrol: 'Moneycontrol RSS', et: 'ET Markets RSS', deals: 'Bulk/block deals' }[k] || k); });
    root.append(h('div', { class: 'grid g2' },
      card('Zerodha Kite Connect', h('p', { class: 'mut' }, 'Create an app at developers.kite.trade (Kite Connect plan, ₹500/month for live data/WebSocket). Set its redirect URL to the one below. Your API secret and access token are encrypted with Windows DPAPI (Electron safeStorage), never logged and never sent to any AI. All Kite calls happen in the main process.'),
        h('div', { class: 'row' }, key, secret), h('div', { class: 'row' }, h('label', {}, 'Redirect URL', redir)), h('div', { class: 'row' }, h('button', { class: 'pri', onclick: async () => { await call('saveKeys', { apiKey: key.value || undefined, apiSecret: secret.value || '__keep__', redirectUrl: redir.value }, 'Keys saved (encrypted).'); render(); } }, 'Save keys'), h('button', { onclick: async () => { await call('login', {}); refresh(); render(); } }, ss.loggedIn ? 'Re-login' : 'Login to Kite'), ss.loggedIn ? h('button', { onclick: async () => { await call('logout', {}); refresh(); render(); } }, 'Logout') : null, h('button', { class: 'danger', onclick: async () => { if (confirm('Delete API key, secret and token from this PC?')) { await call('clearKeys', {}); render(); } } }, 'Clear keys')),
        h('div', { class: 'mut' }, ss.loggedIn ? `Logged in as ${ss.userName || ss.userId}. Token expires ${tm(ss.expiresAt)} (daily at 06:00 IST – SEBI requires a daily login).` : 'Not logged in.'), h('div', { class: 'mut' }, `Instruments cached: ${s.instruments}`), h('button', { onclick: () => call('refreshInstruments', {}, 'Instruments refreshed') }, 'Refresh instruments'),
        h('p', { class: 'warn' }, 'SEBI retail-algo rules (from 1 Apr 2026): API orders must come from a registered static IP, stay under 10 orders/second, and you must log in daily. Jiv never exceeds 8 orders/sec.')),
      card('Mode', h('div', { class: 'big ' + (s.mode === 'live' ? 'dn' : 'up') }, s.mode === 'live' ? 'LIVE' : 'PAPER'), s.mode === 'live' ? h('button', { onclick: async () => { await call('setPaper', {}, 'Back to paper mode.'); refresh(); render(); } }, 'Switch to PAPER') : h('div', {}, h('p', {}, 'To enable LIVE trading type the phrase exactly, then confirm the dialog:'), h('div', { class: 'row' }, phrase, h('button', { class: 'danger', onclick: async () => { await call('setLive', { phrase: phrase.value }, 'LIVE mode ON.'); refresh(); render(); } }, 'Enable LIVE'))), h('div', { class: 'row' }, h('label', {}, 'Market protection % (-1 = auto)', mp), h('label', {}, 'Capital ₹', capital), h('label', {}, 'Risk per trade %', riskPct), h('button', { onclick: async () => { await call('setPrefs', { marketProtection: Number(mp.value), capital: Number(capital.value) }); await call('newsPrefs', { riskPct: Number(riskPct.value) }, 'Saved'); } }, 'Save'))),
      card('Safety limits (always on)', h('div', { class: 'row' }, lim('maxOrderValue', 'Max order value ₹'), lim('maxQty', 'Max qty'), lim('maxOrdersPerDay', 'Max orders/day'), lim('maxDailyLoss', 'Daily loss halt ₹'), lim('maxOps', 'Max orders/sec'), lim('maxPerMin', 'Max orders/min'), lim('dupWindowMs', 'Duplicate guard ms')), h('div', { class: 'row' }, h('label', {}, 'Allowed symbols', allowed), h('label', {}, mh, 'Market hours only')),
        h('button', { class: 'pri', onclick: async () => { const o = {}; for (const k of Object.keys(f)) o[k] = Number(f[k].value); o.allowedSymbols = allowed.value.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean); o.marketHoursOnly = mh.checked; await call('setLimits', o, 'Limits saved'); refresh(); } }, 'Save limits'), h('div', { class: 'mut' }, `Hard caps regardless of settings: ${s.hard.maxOps}/sec, ${s.hard.maxPerMin}/min, ${s.hard.maxPerDay}/day.`)),
      card('News sources (Stock Intelligence)', h('div', { class: 'row' }, srcBoxes), h('button', { onclick: async () => { const src = {}; for (const l of srcBoxes) { const c = l.querySelector('input'); src[c.dataset.k] = c.checked; } await call('newsPrefs', { sources: src }, 'Saved'); } }, 'Save sources'), h('div', { class: 'mut' }, 'Only the public symbol/company name is sent to these sites. NSE/BSE endpoints are public but unofficial and may block or change.'))));
  };
  V.about = async (root) => {
    const s = await call('state');
    root.append(h('div', { class: 'disclaimer' }, s.disclaimer), s.disclaimerAccepted ? h('div', { class: 'up' }, '✓ Accepted') : h('button', { class: 'pri', onclick: async () => { await call('acceptDisclaimer'); refresh(); render(); } }, 'I understand and accept'),
      card('Market holidays 2026 (NSE)', table(['Date', 'Holiday'], Object.entries(s.holidays).map(([d, n]) => h('tr', {}, h('td', {}, d), h('td', {}, n))))),
      card('Third-party', h('div', {}, 'Charts: TradingView Lightweight Charts™ 5.2.1 (Apache-2.0), bundled locally. Data: Zerodha Kite Connect, NSE/BSE public pages, Google News RSS.')));
  };

  async function render() {
    const root = $('#view'); root.replaceChildren(); V.dash.onTicks = null; V.planner.onClock = null;
    if (ST && !ST.disclaimerAccepted && tab !== 'about') { root.append(h('div', { class: 'disclaimer' }, ST.disclaimer), h('button', { class: 'pri', onclick: async () => { await call('acceptDisclaimer'); await refresh(); render(); } }, 'I understand and accept')); return; }
    try { await V[tab](root); } catch (e) { root.append(h('div', { class: 'dn' }, String(e.message || e))); }
  }
  async function refresh() { ST = await T.invoke('state'); renderHeader(); return ST; }

  T.on('trd:state', (s) => { ST = s; renderHeader(); });
  T.on('trd:clock', (c) => { if (!ST) return; ST.market = c.market; ST.guard = c.guard; ST.session = c.session; ST.latency = c.latency; renderHeader(); if (V.planner.onClock) V.planner.onClock(); });
  T.on('trd:ticks', (arr) => { for (const t of arr) ticks.set(t.instrument_token, t); if (V.dash.onTicks) V.dash.onTicks(); });
  T.on('trd:ticker', (s) => { if (ST) { ST.ticker = s; renderHeader(); } });
  T.on('trd:latency', (l) => { if (l && l.total != null) $('#lat').textContent = `last tick→order ${l.total} ms`; });
  T.on('trd:alert', (a) => toast(`${a.title}: ${a.body}`, a.urgent ? 'urgent' : ''));
  T.on('trd:notice', (n) => toast(n.text || n.message || JSON.stringify(n), n.level === 'error' ? 'err' : ''));
  T.on('trd:proposal', (p) => toast(`New trade proposal: ${p.side} ${p.qty} ${p.tradingsymbol} – review in Proposals.`));
  T.on('trd:news', (n) => toast(`${n.symbol}: ${n.item.title}`));
  for (const ch of ['trd:rule', 'trd:plan', 'trd:order']) T.on(ch, () => { if (['rules', 'planner', 'orders'].includes(tab) && !document.activeElement.matches('input,select')) render(); });

  renderTabs(); refresh().then(render);
})();
