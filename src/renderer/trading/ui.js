'use strict';
/* Jiv Trade – shared renderer helpers. The renderer only talks to the main process through window.trd
   (no Kite calls, no secrets here). All text goes in via textContent – never innerHTML. */
(function () {
  const T = window.trd; const $ = (s, r = document) => r.querySelector(s);
  /* v0.12 QA null guard */ // null / undefined / false children never render as the words "null" / "undefined" (append, prepend,
  // replaceChildren, before, after, replaceWith all drop them and flatten arrays) – one guard for the whole Trade UI.
  for (const proto of [Element.prototype, DocumentFragment.prototype]) {
    for (const m of ['append', 'prepend', 'replaceChildren', 'before', 'after', 'replaceWith']) {
      const orig = proto[m]; if (typeof orig !== 'function' || orig.__jivSafe) continue;
      const safeFn = function (...k) { return orig.apply(this, k.flat(9).filter((x) => x != null && x !== false)); }; safeFn.__jivSafe = true; proto[m] = safeFn;
    }
  } /* end null guard */
  const ok = (x) => x != null && x !== '' && Number.isFinite(Number(x));
  const inr = (x, d = 2) => (!ok(x) ? '–' : Number(x).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
  // v0.12 QA round 2 (#5): the one price format – identical to src/shared/trading/fmt.js rupee() (a test keeps them equal)
  // v0.12 final QA (#3): say in words what a stop-limit / limit entry does (Orders, Open queue, plan rows)
  const entryText = (e, side) => {
    if (!e) return '–'; const t = e.order_type || e.type; const sell = side === 'SELL'; const trg = e.trigger_price ?? e.trigger; const px = e.price;
    if (t === 'SL') return `Stop-limit: ${sell ? 'sells only if the price falls' : 'buys only if the price rises'} to ${rupee(trg)} (limit ${rupee(px)})`;
    if (t === 'SL-M') return `Stop-market: ${sell ? 'sells if the price falls' : 'buys if the price rises'} to ${rupee(trg)}`;
    if (t === 'LIMIT') return `Limit ${rupee(px)}${e.auto ? ` – becomes a stop-limit if the price is ${sell ? 'above' : 'below'} it when sent` : ''}`;
    return t === 'MARKET' ? 'Market' : String(t || '–');
  };
  const rupee = (x, d = 2) => { const s2 = inr(x, d); if (s2 === '–') return s2; return s2.startsWith('-') ? '−₹' + s2.slice(1) : '₹' + s2; };
  const pct = (x, d = 2) => (!ok(x) ? '–' : (x > 0 ? '+' : '') + Number(x).toFixed(d) + '%');
  const cls = (x) => (x > 0 ? 'up' : x < 0 ? 'dn' : '');
  const tm = (ms) => orderTime(ms);
  // same rules as src/shared/trading/fmt.js orderTime (renderer cannot require)
  function orderTime(o) {
    const raw = o && typeof o === 'object' && !(o instanceof Date) ? (o.order_timestamp || o.exchange_update_timestamp || o.exchange_timestamp || o.placed_at || o.filled_at || o.ts) : o;
    if (raw == null || raw === '') return '–';
    if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : '–';
    if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? new Date(raw).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : '–';
    const t = String(raw).trim(); if (!t) return '–';
    const hasZone = /[zZ]$/.test(t) || /[+-]\d\d:?\d\d$/.test(t) || /T.*[+-]/.test(t);
    const iso = t.includes('T') ? t : t.replace(' ', 'T');
    const ms = Date.parse(hasZone ? iso : iso + '+05:30');
    return Number.isFinite(ms) ? new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : t;
  }
  /** True when keyboard focus is in a field the user is typing into – Trade hotkeys must not fire (logic lives in guard.js). */
  const isTypingTarget = (el) => window.JGuard.isTypingTarget(el);
  /** Themed, keyboard-accessible autocomplete (replaces the native <datalist>, whose popup is always white). */
  function acInput({ className, value, placeholder, title, getItems, onInput, ariaLabel } = {}) {
    const inp = h('input', { class: className || 'qs-in', type: 'text', value: value || '', placeholder: placeholder || '', spellcheck: 'false', title: title || '', autocomplete: 'off', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-label': ariaLabel || placeholder || 'symbol' });
    const list = h('ul', { class: 'ac-list', role: 'listbox', hidden: true });
    const wrap = h('div', { class: 'ac' }, inp, list);
    let idx = -1; let items = []; let picking = false;
    const token = () => { const p = String(inp.value || '').split(/[\s,]+/); return (p[p.length - 1] || '').trim(); };
    const hide = () => { list.hidden = true; inp.setAttribute('aria-expanded', 'false'); idx = -1; };
    const paint = () => { list.replaceChildren(...items.map((s, i) => h('li', { class: 'ac-it' + (i === idx ? ' on' : ''), role: 'option', id: 'ac-opt-' + i, 'aria-selected': String(i === idx), onmousedown: (e) => { e.preventDefault(); pick(s); } }, s))); list.hidden = !items.length; inp.setAttribute('aria-expanded', String(!!items.length)); if (idx >= 0 && items[idx]) inp.setAttribute('aria-activedescendant', 'ac-opt-' + idx); else inp.removeAttribute('aria-activedescendant'); };
    const show = () => {
      const q = token().toUpperCase(); const all = (typeof getItems === 'function' ? getItems() : []) || [];
      const seen = new Set(); items = [];
      for (const x of all) { const s = String(x || '').trim(); const u = s.toUpperCase(); if (!s || seen.has(u)) continue; if (!q || u.startsWith(q) || u.includes(q)) { seen.add(u); items.push(s); } }
      items = items.slice(0, 12); idx = items.length ? 0 : -1; paint();
    };
    const pick = (s) => {
      const raw = String(inp.value || ''); const parts = raw.split(/([\s,]+)/);
      if (parts.length && !parts[parts.length - 1].trim()) { /* trailing sep – append */ inp.value = raw.replace(/\s*$/, '') + (raw.trim() ? ', ' : '') + s; }
      else if (parts.length) { parts[parts.length - 1] = s; inp.value = parts.join('').replace(/,\s*$/, ''); }
      else inp.value = s;
      // v0.13 QA round 2: the synthetic input event must not re-open the list (it then covered the Qty field, and the next click on
      // "Qty" landed on the suggestion → pick() again → focus back in Symbol: digits typed as 'SAIL100'). No async focus either:
      // the mousedown is preventDefault()ed, so focus never left the field; only reclaim it if it fell to <body>.
      hide(); picking = true; try { inp.dispatchEvent(new Event('input', { bubbles: true })); } finally { picking = false; }
      const a = document.activeElement; if (a !== inp && (!a || a === document.body)) inp.focus({ preventScroll: true });
    };
    inp.addEventListener('input', () => { if (!picking) show(); if (onInput) onInput(); });
    inp.addEventListener('focus', () => { if (!picking) show(); });
    inp.addEventListener('blur', hide); // immediately: suggestions are picked on mousedown (preventDefault keeps focus), so nothing waits on this
    inp.addEventListener('keydown', (e) => {
      if (list.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { show(); e.preventDefault(); return; }
      if (list.hidden) return;
      if (e.key === 'ArrowDown') { idx = Math.min(items.length - 1, idx + 1); paint(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { idx = Math.max(0, idx - 1); paint(); e.preventDefault(); }
      else if (e.key === 'Enter' && idx >= 0 && items[idx]) { pick(items[idx]); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'Escape') { hide(); e.preventDefault(); e.stopPropagation(); }
    });
    wrap.input = inp; return wrap;
  }
  const crore = (x) => (!ok(x) ? '–' : rupee(Number(x) / 1e7, 0) + ' Cr');
  const compact = (x) => { if (!ok(x)) return '–'; const n = Number(x); if (n >= 1e7) return (n / 1e7).toFixed(2) + ' Cr'; if (n >= 1e5) return (n / 1e5).toFixed(2) + ' L'; if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'; return String(Math.round(n)); };
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'value') e.value = v; else if (k === 'checked') e.checked = !!v; else e.setAttribute(k, v === true ? '' : v); }
    for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  }
  const card = (title, ...kids) => h('div', { class: 'card' }, title ? h('h3', {}, ...(Array.isArray(title) ? title : [title])) : null, ...kids);
  const NUMH = /^[₹#%]|qty|price|ltp|p&l|chg|value|score|avg|close|open|cur\.|net|day|margin|atr|pivot|conf|exp/i;
  const table = (heads, rows, empty = 'Nothing here yet.') => (rows && rows.length ? h('table', {}, h('thead', {}, h('tr', {}, heads.map((x) => h('th', { class: NUMH.test(x) ? 'n' : '' }, x)))), h('tbody', {}, rows)) : h('div', { class: 'empty' }, empty));
  const num = (v, w) => h('input', { type: 'number', step: 'any', value: v, style: w ? `width:${w}px` : null });
  // v0.12 QA (#8): price inputs show 2 decimals on the instrument tick (same as the header) and snap to the tick on blur
  const fmtPx = (v, tick = 0.05) => { if (v === '' || v == null || !Number.isFinite(Number(v))) return ''; const t = Number(tick) > 0 ? Number(tick) : 0.05; return (Math.round(Number(v) / t) * t).toFixed(2); };
  const priceInput = (v, tick = 0.05, w) => { const el = h('input', { type: 'number', step: String(Number(tick) > 0 ? tick : 0.05), min: '0', inputmode: 'decimal', class: 'px', value: fmtPx(v, tick), style: w ? `width:${w}px` : null }); el.addEventListener('blur', () => { if (el.value !== '') el.value = fmtPx(el.value, tick); }); return el; };
  const sel = (opts, v) => h('select', {}, opts.map((o) => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return h('option', { value: val, selected: String(val) === String(v) }, lab); }));
  const kv = (pairs) => h('div', { class: 'kv' }, pairs.filter(Boolean).map(([k, v, c]) => h('div', {}, h('div', { class: 'k' }, k), h('div', { class: 'v ' + (c || '') }, v == null ? '–' : v))));
  function toast(msg, kind = '') { const t = h('div', { class: 'toast ' + kind }, msg); $('#toasts').append(t); setTimeout(() => t.remove(), kind === 'urgent' ? 15000 : 5000); }
  const errText = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  async function call(name, arg, okMsg) { try { const r = await T.invoke(name, arg); if (okMsg) toast(okMsg); return r; } catch (e) { toast(errText(e), 'err'); throw e; } }
  const safe = (p) => p.catch(() => null);

  // shared app state
  const S = { ST: null, ticks: new Map(), selected: null, tab: ((/[#&]tab=(dash|scalp|positions|orders)\b/.exec(location.hash) || [])[1]) || 'dash' }; // v0.13: jiv trading deep link (#tab=scalp)
  const isLive = () => !!(S.ST && S.ST.mode === 'live');
  const modeBadge = () => h('span', { class: 'badge ' + (isLive() ? 'live' : 'paper') }, isLive() ? 'LIVE' : 'PAPER');

  // ---------- frame scheduler: coalesce all tick-driven DOM work into one rAF per frame ----------
  const jobs = new Map(); let rafId = 0;
  function onFrame(key, fn) { jobs.set(key, fn); if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; const list = [...jobs.values()]; jobs.clear(); for (const f of list) { try { f(); } catch (e) { console.warn(e); } } }); }
  function flash(el, up) { if (!el.animate) return; el.animate([{ backgroundColor: up ? 'rgba(20,160,107,.12)' : 'rgba(229,72,77,.12)' }, { backgroundColor: 'transparent' }], { duration: 450, easing: 'ease-out' }); /* v0.12 QA (#8): subtle tint fade */ }

  // ---------- modal ----------
  let modalClose = null;
  function openModal(node, onClose) { closeModal(); const bd = h('div', { class: 'backdrop', onmousedown: (e) => { if (e.target === bd) closeModal(); } }, node); $('#modalRoot').append(bd); modalClose = () => { bd.remove(); if (onClose) onClose(); }; return bd; }
  function closeModal() { if (modalClose) { const f = modalClose; modalClose = null; f(); return true; } return false; }
  const hasModal = () => !!modalClose;
  function showModal(title, body) { return openModal(h('div', { class: 'modal' }, h('h3', { class: 'row' }, title, h('span', { class: 'grow' }), h('button', { onclick: closeModal }, 'Close')), body)); }

  // ---------- symbol search ----------
  function symbolPicker(onPick, placeholder = 'Search symbol (e.g. RELIANCE)', initial) {
    const inp = h('input', { placeholder, style: 'width:220px', value: initial ? initial.tradingsymbol : '' }); const list = h('div', { class: 'dropdown', style: 'top:34px;left:0;right:auto;width:320px' });
    let tmr = null;
    inp.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(async () => { const q = inp.value.trim(); if (!q) { list.style.display = 'none'; return; } const r = await safe(T.invoke('search', { q })); list.replaceChildren(...(r || []).map((i) => h('div', { class: 'it', onclick: () => { list.style.display = 'none'; inp.value = i.tradingsymbol; onPick(i); } }, h('span', {}, `${i.tradingsymbol} `, h('small', { class: 'mut' }, i.exchange)), h('span', { class: 'mut' }, (i.name || '').slice(0, 24))))); list.style.display = r && r.length ? 'block' : 'none'; }, 120); });
    inp.addEventListener('blur', () => setTimeout(() => { list.style.display = 'none'; }, 200));
    if (initial) setTimeout(() => onPick(initial), 0);
    return h('span', { style: 'position:relative;display:inline-block' }, inp, list);
  }

  // ---------- charts (TradingView Lightweight Charts, bundled) ----------
  function chartTheme() { const cs = getComputedStyle(document.body); const v = (k) => cs.getPropertyValue(k).trim(); return { layout: { background: { color: v('--panel') }, textColor: v('--mut'), fontFamily: 'Segoe UI, system-ui, sans-serif' }, grid: { vertLines: { color: v('--line') }, horzLines: { color: v('--line') } }, rightPriceScale: { borderColor: v('--line') }, timeScale: { borderColor: v('--line') }, crosshair: { mode: 0 } }; }
  const UP = '#14a06b'; const DN = '#e5484d';
  const charts = new Set();
  function destroyCharts() { for (const c of charts) { try { c.remove(); } catch { /* ignore */ } } charts.clear(); }
  /** Draws candles + volume + chosen overlays. Returns { series, update(tick) } so live ticks can move the last candle. */
  function savedHistoryLabel(at, source) {
    return at ? h('div', { class: 'tag warn' }, (source === 'CSV' ? 'Imported CSV · ' : 'Saved history · ') + new Date(at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST') : null;
  }
  async function drawChart(el, rsiEl, inst, interval = 'day', ind = {}) {
    if (!window.LightweightCharts) { el.textContent = 'Chart library missing.'; return null; }
    const LC = window.LightweightCharts; el.replaceChildren(); if (rsiEl) rsiEl.replaceChildren();
    const d = await safe(T.invoke('chart', { token: inst.instrument_token, interval })); if (!d || !d.candles || !d.candles.length) { el.replaceChildren(h('div', { class: 'empty' }, 'No history available for this chart. Connect Kite or open a previously saved chart.')); return null; }
    const th = chartTheme(); const chart = LC.createChart(el, { ...th, timeScale: { ...th.timeScale, timeVisible: interval !== 'day' }, autoSize: true }); charts.add(chart);
    const cs = chart.addSeries(LC.CandlestickSeries, { upColor: UP, downColor: DN, borderVisible: false, wickUpColor: UP, wickDownColor: DN });
    const data = d.candles.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })); cs.setData(data);
    const vol = chart.addSeries(LC.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false }); chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    vol.setData(d.candles.map((c) => ({ time: c.time, value: c.volume || 0, color: c.close >= c.open ? UP + '55' : DN + '55' })));
    const ov = (key, color, w = 1) => { if (ind[key] && d[key] && d[key].length) chart.addSeries(LC.LineSeries, { color, lineWidth: w, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }).setData(d[key]); };
    ov('ema20', '#f59f00'); ov('ema50', '#9c36b5'); ov('sma20', '#1c7ed6'); ov('sma50', '#37b24d'); if (ind.bb) { ind.bbU = ind.bbL = true; ov('bbU', '#868e96'); ov('bbL', '#868e96'); } ov('vwap', '#e8590c'); ov('st', '#d6336c', 2);
    for (const lv of ind.levels || []) cs.createPriceLine({ price: lv.price, color: lv.color || '#868e96', lineStyle: 2, lineWidth: 1, axisLabelVisible: true, title: lv.title || '' });
    chart.timeScale().fitContent();
    if (rsiEl) {
      const rc = LC.createChart(rsiEl, { ...th, timeScale: { visible: false }, autoSize: true }); charts.add(rc);
      if ((ind.osc || 'rsi') === 'rsi') { const r = rc.addSeries(LC.LineSeries, { color: '#3d7bf7', lineWidth: 1 }); r.setData(d.rsi || []); r.createPriceLine({ price: 70, color: DN, lineStyle: 2 }); r.createPriceLine({ price: 30, color: UP, lineStyle: 2 }); }
      else { rc.addSeries(LC.HistogramSeries, {}).setData((d.hist || []).map((x) => ({ ...x, color: x.value >= 0 ? UP : DN }))); rc.addSeries(LC.LineSeries, { color: '#3d7bf7', lineWidth: 1 }).setData(d.macd || []); rc.addSeries(LC.LineSeries, { color: '#f59f00', lineWidth: 1 }).setData(d.signal || []); }
      rc.timeScale().fitContent();
      chart.timeScale().subscribeVisibleLogicalRangeChange((r) => { if (r) rc.timeScale().setVisibleLogicalRange(r); });
    }
    if (d.savedAt) {
      el.style.position = 'relative';
      const label = savedHistoryLabel(d.savedAt, d.source);
      label.style.cssText = 'position:absolute;top:8px;left:8px;z-index:2;pointer-events:none';
      el.append(label);
    }
    const last = { ...data[data.length - 1] };
    return { chart, series: cs, update: (t) => { if (d.savedAt || !t || !Number.isFinite(t.last_price) || interval !== 'day') return; last.close = t.last_price; last.high = Math.max(last.high, t.last_price); last.low = Math.min(last.low, t.last_price); cs.update({ ...last }); } };
  }

  // ---------- depth ----------
  function depthPanel(t, big) {
    if (!t || !t.depth) return h('div', { class: 'mut' }, 'Market depth needs FULL-mode ticks from a connected Kite session. Kite gives 5 levels per side.');
    const a = t.a || {}; const mx = Math.max(1, ...t.depth.buy.map((x) => x.quantity || 0), ...t.depth.sell.map((x) => x.quantity || 0));
    const rows = []; for (let i = 0; i < 5; i++) { const b = t.depth.buy[i] || {}; const s = t.depth.sell[i] || {}; rows.push(h('tr', {}, h('td', { class: 'n up' }, inr(b.price)), h('td', { class: 'n mut' }, b.orders || ''), h('td', { class: 'n' }, b.quantity || '', h('div', { class: 'bar', style: `width:${((b.quantity || 0) / mx) * 100}%;margin-left:auto` })), h('td', { class: 'n dn' }, inr(s.price)), h('td', { class: 'n mut' }, s.orders || ''), h('td', { class: 'n' }, s.quantity || '', h('div', { class: 'bar ask', style: `width:${((s.quantity || 0) / mx) * 100}%` })))); }
    const tb = t.total_buy_quantity; const ts = t.total_sell_quantity;
    rows.push(h('tr', {}, h('td', { class: 'strong' }, 'Total'), h('td', {}), h('td', { class: 'n strong up' }, compact(tb)), h('td', { class: 'strong' }, 'Total'), h('td', {}), h('td', { class: 'n strong dn' }, compact(ts))));
    const f = (x) => (x === Infinity ? '∞' : x == null ? '–' : Number(x).toFixed(2));
    const buyShare = tb + ts > 0 ? (tb / (tb + ts)) * 100 : 50;
    return h('div', {}, h('table', { class: 'depth' + (big ? ' depth-big' : '') }, h('thead', {}, h('tr', {}, ['Bid', 'Orders', 'Qty', 'Offer', 'Orders', 'Qty'].map((x) => h('th', { class: 'n' }, x)))), h('tbody', {}, rows)),
      h('div', { style: 'display:flex;height:6px;border-radius:3px;overflow:hidden;margin:8px 0' }, h('div', { style: `width:${buyShare}%;background:var(--buy)` }), h('div', { style: `flex:1;background:var(--sell)` })),
      h('div', { class: 'row' }, h('span', { class: 'tag' }, 'Spread ' + (a.spread == null ? '–' : `${a.spread} (${(a.spreadPct || 0).toFixed(3)}%)`)), h('span', { class: 'tag ' + (a.imbalance5 > 1.5 ? 'pos' : a.imbalance5 < 0.67 ? 'neg' : '') }, 'Top-5 bid/ask ' + f(a.imbalance5)), h('span', { class: 'tag ' + (a.buySellRatio > 1.3 ? 'pos' : a.buySellRatio < 0.77 ? 'neg' : '') }, 'Total buy/sell ' + f(a.buySellRatio)), h('span', { class: 'tag' }, 'Microprice ' + inr(a.microprice))),
      (a.walls || []).length ? h('div', { class: 'warn' }, 'Walls: ' + a.walls.map((w) => `${w.side} ${w.quantity}@${w.price}`).join(', ')) : null,
      t.flow ? h('div', { class: 'mut' }, `Volume spike ×${f(t.flow.spike)} · buy-sell delta ${t.flow.delta ?? '–'}`) : null);
  }

  // ---------- news ----------
  function newsList(n, max = 30) {
    if (!n) return h('div', { class: 'mut' }, 'No news loaded.');
    const errs = (n.errors || []).length ? h('div', { class: 'mut', style: 'font-size:11px' }, 'Unavailable: ' + n.errors.map((e) => `${e.source} (${e.error})`).join('; ')) : null;
    const s = n.sentiment; const r = n.risk;
    return h('div', {},
      h('div', { class: 'row' }, s ? h('span', { class: 'tag ' + (s.label === 'positive' ? 'pos' : s.label === 'negative' ? 'neg' : '') }, `Sentiment ${s.label} (${s.score}) · ${s.positive}+ / ${s.negative}− of ${s.n}`) : null, r ? h('span', { class: 'tag ' + (r.level === 'today' || r.level === 'high' ? 'hi' : '') }, `Event risk: ${r.level}${r.sizeMult < 1 ? ` (size ×${r.sizeMult})` : ''}`) : null, n.cached ? h('span', { class: 'tag' }, 'cached') : null),
      r && r.notes && r.notes.length ? h('div', { class: 'warn' }, r.notes.join(' · ')) : null,
      (n.items || []).length ? null : h('div', { class: 'mut' }, 'No recent headlines.'),
      (n.items || []).slice(0, max).map(newsItem), errs, h('div', { class: 'mut', style: 'font-size:11px' }, 'Sources: NSE/BSE filings (official), Google News & optional media RSS. May be delayed or incomplete. Sentiment is a keyword heuristic.'));
  }
  const newsItem = (it) => h('div', { class: 'news-item' }, h('div', {}, h('span', { class: 'tag' + (it.official ? ' off' : '') }, it.source), it.category ? h('span', { class: 'tag' }, it.category) : null, it.url ? h('a', { title: it.url, onclick: () => { navigator.clipboard.writeText(it.url); toast('Link copied – paste it in a Jiv tab to open.'); } }, it.title) : it.title), h('div', { class: 'mut', style: 'font-size:11px' }, tm(it.ts), it.eventDate ? ` · event ${it.eventDate}` : '', it.publisher ? ` · ${it.publisher}` : '', it.alsoIn && it.alsoIn.length ? ` · also in ${it.alsoIn.join(', ')}` : ''));

  // ---------- trade setup ----------
  function setupView(st) {
    const dirCls = st.direction === 'BUY' ? 'up' : st.direction === 'SELL' ? 'dn' : 'mut';
    const meter = (v) => h('div', { class: 'meter', style: 'height:6px;background:var(--panel2);border-radius:3px;overflow:hidden' }, h('div', { style: `height:100%;width:${Math.round(Math.abs(v) * 100)}%;background:${v >= 0 ? 'var(--up)' : 'var(--dn)'}` }));
    const btn = (kind, label) => h('button', { disabled: !st.actionable || (kind === 'gtt' && !st.gttInput), onclick: async () => { const r = await call('setupCreate', { setup: st, kind }); toast(r && r.note ? r.note : kind === 'gtt' ? `GTT created: ${r && r.id}` : 'Done'); } }, label);
    return h('div', {},
      h('div', { class: 'row' }, h('span', { class: 'big ' + dirCls }, st.direction === 'NONE' ? 'NO TRADE' : st.direction), h('span', { class: 'tag' }, `Confidence ${st.confidence}/100`), h('span', { class: 'tag' }, `Signal agreement ${Math.round((st.agreement || 0) * 100)}%`), h('span', { class: 'tag ' + (st.eventRisk === 'today' || st.eventRisk === 'high' ? 'hi' : '') }, `Event risk: ${st.eventRisk}`)),
      st.entry ? table(['Entry', 'Trigger', 'Stop (1.5 ATR)', 'Target 1', 'Target 2', 'R:R', 'Qty', 'Value ₹', 'Risk ₹', 'Est. charges ₹'], [h('tr', {}, h('td', {}, `${st.entryType} ${rupee(st.entry)}`), h('td', {}, st.trigger ? rupee(st.trigger) : '–'), h('td', { class: 'dn' }, rupee(st.stop)), h('td', { class: 'up' }, rupee(st.targets[0])), h('td', { class: 'up' }, rupee(st.targets[1])), h('td', { class: 'n' }, st.rr), h('td', { class: 'n' }, st.qty), h('td', { class: 'n' }, inr(st.value, 0)), h('td', { class: 'n' }, inr(st.riskAmount, 0)), h('td', { class: 'n' }, inr(st.estCharges)))]) : null,
      st.qtyNotes && st.qtyNotes.length ? h('div', { class: 'mut' }, 'Qty: ' + st.qtyNotes.join('; ')) : null,
      h('h4', {}, 'Why'), h('ul', {}, st.reasons.map((r) => h('li', {}, r))),
      st.warnings.length ? h('div', {}, h('h4', { class: 'warn' }, 'Warnings'), h('ul', {}, st.warnings.map((r) => h('li', { class: 'warn' }, r)))) : null,
      h('h4', {}, 'Components'), table(['Input', 'Score', '', 'Weight'], st.components.map((c) => h('tr', {}, h('td', {}, c.name), h('td', { class: 'n ' + cls(c.score) }, c.score.toFixed(2)), h('td', { style: 'width:120px' }, meter(c.score)), h('td', { class: 'n' }, c.weight)))),
      h('div', { class: 'row', style: 'margin-top:8px' }, btn('paper_rule', 'Create rule (disarmed)'), btn('plan', 'Create pre-market plan (draft)'), btn('gtt', 'Create GTT OCO (asks to confirm)')),
      h('div', { class: 'mut' }, `${st.label} Nothing is ordered until you arm a rule/plan or confirm. Paper mode by default; all limits and the kill switch apply. ATR ${st.atr} (${st.atrPct}%).`));
  }

  // ---------- rule condition editor ----------
  const COND_TYPES = [['price', 'LTP'], ['change_pct', '% change'], ['rsi', 'RSI'], ['cross', 'MA cross'], ['supertrend', 'Supertrend'], ['buy_sell_ratio', 'Total buy/sell ratio'], ['depth_imbalance', 'Top-5 imbalance'], ['spread', 'Spread'], ['volume_spike', 'Volume spike ×'], ['wall', 'Order wall']];
  function condEditor(c) {
    const box = h('div', { class: 'cond' }); const type = sel(COND_TYPES, c.type || 'price');
    const draw = () => {
      const t = type.value; const op = sel(['>=', '<=', '>', '<'], c.op || '>='); const val = num(c.value ?? '', 90);
      let extra = [op, val];
      if (t === 'cross') { const f = sel(['ema', 'sma'], (c.fast || {}).kind || 'ema'); const fn = num((c.fast || {}).n || 9, 50); const s = sel(['ema', 'sma'], (c.slow || {}).kind || 'ema'); const sn = num((c.slow || {}).n || 21, 50); const d = sel(['above', 'below'], c.dir || 'above'); extra = [f, fn, 'crosses', d, s, sn]; box.get = () => ({ type: t, fast: { kind: f.value, n: Number(fn.value) }, slow: { kind: s.value, n: Number(sn.value) }, dir: d.value }); }
      else if (t === 'supertrend') { const d = sel(['up', 'down'], c.dir || 'up'); extra = ['direction', d]; box.get = () => ({ type: t, dir: d.value }); }
      else if (t === 'wall') { const sd = sel([['bid', 'bid (support)'], ['ask', 'ask (resistance)']], c.side || 'bid'); const mq = num(c.minQty || 10000, 90); const pr = num(c.price ?? '', 90); const ev = sel(['present', 'appear', 'disappear'], c.event || 'present'); extra = [sd, 'qty ≥', mq, '@ price', pr, ev]; box.get = () => ({ type: t, side: sd.value, minQty: Number(mq.value), price: pr.value === '' ? null : Number(pr.value), event: ev.value }); }
      else if (t === 'spread') { const u = sel([['abs', '₹'], ['pct', '%']], c.unit || 'abs'); extra = [op, val, u]; box.get = () => ({ type: t, op: op.value, value: Number(val.value), unit: u.value }); }
      else box.get = () => ({ type: t, op: op.value, value: Number(val.value) });
      box.replaceChildren(type, ...extra, h('button', { class: 'link', onclick: () => box.remove() }, '×'));
    };
    type.addEventListener('change', draw); draw(); return box;
  }

  /** Instant margin estimate for the order window (main refines it): CNC needs the full value, MIS ≈ 20 % (5×). */
  function marginEstimate(o, ltp) {
    const q = Math.floor(Number(o && o.quantity)) || 0; const px = Number(o && o.price) || Number(o && o.trigger_price) || Number(ltp) || 0;
    if (!(q > 0) || !(px > 0)) return null; const value = Math.round(q * px * 100) / 100; const pct = o.product === 'MIS' ? 0.2 : 1;
    return { value, required: Math.round(value * pct * 100) / 100, leverage: 1 / pct };
  }
  window.J = { entryText, rupee, fmtPx, priceInput, marginEstimate, orderTime, isTypingTarget, acInput, T, $, inr, pct, cls, tm, crore, compact, h, card, table, num, sel, kv, toast, call, safe, errText, S, isLive, modeBadge, onFrame, flash, openModal, closeModal, hasModal, showModal, symbolPicker, savedHistoryLabel, drawChart, destroyCharts, depthPanel, newsList, newsItem, setupView, condEditor, V: {} };
})();
