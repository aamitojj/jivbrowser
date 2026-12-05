'use strict';
/* Jiv Trade – main shell: top bar, watchlist (virtualised, rAF-batched ticks), order window, stock detail,
   Dashboard / Chart / Depth / Orders / Positions / Holdings / Tomorrow. Talks to main only via window.trd. */
(function () {
  const J = window.J; const { T, $, h, card, table, num, sel, kv, toast, call, safe, inr, pct, cls, tm, crore, compact, S, V, onFrame, flash, openModal, closeModal, hasModal, showModal, drawChart, destroyCharts, depthPanel, newsItem, setupView, errText, isTypingTarget, orderTime } = J;

  // v0.12 cleaner header: the everyday tabs up top (Kite-like); the rest under More ▾ (every view is still one click away)
  const MAIN = [['dash', 'Dashboard'], ['orders', 'Orders'], ['positions', 'Positions'], ['holdings', 'Holdings'], ['chart', 'Chart'], ['tomorrow', 'Plan tomorrow'], ['scalp', '⚡ Quick scalp'], ['planner', 'Planner'], ['goal', 'Daily Goal'], ['scanner', 'Scanner']];
  const MORE = [['study', 'Stock Study'], ['depth', 'Depth'], ['rules', 'Rules'], ['journal', 'Journal'], ['tools', 'Tools'], ['intel', 'Intelligence & Setup'], ['proposals', 'AI Proposals'], ['options', 'Option chain'], ['alerts', 'Alerts'], ['audit', 'Audit log'], ['settings', 'Settings'], ['about', 'About / Disclaimer']];
  const isLive = J.isLive;
  const put = (el, ...k) => el.replaceChildren(...k.flat(9).filter((x) => x != null && x !== false));
  let viewTimer = null; let cuesCache = null; let tomorrow = null; let pendingProposals = 0;

  // ---------- tabs ----------
  // narrow windows (most laptops: 1366–1536 px): fold the last main tabs into More so Pro/More stay visible
  const FOLD = ['rules', 'scanner', 'tomorrow', 'journal', 'tools'];
  // if the header is still too wide (long active Pro label, Connect Zerodha pill, 125% scaling) fold these too, in this order
  const FOLD2 = ['planner', 'holdings', 'depth', 'positions'];
  let tabsKey = '';
  // v0.12 QA (#7): the badge always takes its width (hidden at 0) so the tab row never shifts when the count arrives
  const tabBadge = (n) => h('span', { class: 'badgeN' + (Number(n) > 0 ? '' : ' zero'), 'aria-hidden': Number(n) > 0 ? null : 'true', title: Number(n) > 0 ? `${n} ready trade plan(s)` : null }, String(Number(n) > 0 ? n : 0));
  function renderTabs(force) {
    // v0.11 QA: only rebuild when something that changes the tabs changed – rebuilding the buttons between mousedown and
    // mouseup drops the click, and the fold loop below forces a layout per try.
    const right = $('#top .right'); const key = [S.tab, window.innerWidth, right ? Math.round(right.getBoundingClientRect().width) : 0, tomorrow && tomorrow.counts ? tomorrow.counts.plans : 0, pendingProposals, (J.PRO_TABS || []).length].join('|');
    if (!force && key === tabsKey) return; tabsKey = key;
    // wide windows start with nothing folded but still fold (same order) if the pills make the header overflow
    const ORDER = [...FOLD, ...FOLD2];
    for (let n = window.innerWidth < 1600 ? FOLD.length : 0; n <= ORDER.length; n++) {
      const fold = ORDER.slice(0, n); renderTabsWith(fold); J.foldedTabs = fold.slice();
      const t = $('#tabs'); if (!t.clientWidth || t.scrollWidth <= t.clientWidth + 1) break;
    }
  }
  function renderTabsWith(fold) {
    const MAINV = MAIN.filter(([id]) => !fold.includes(id)); const MOREV = [...MAIN.filter(([id]) => fold.includes(id)), ...MORE];
    const inMore = MOREV.some(([id]) => id === S.tab); const moreLab = inMore ? MOREV.find(([id]) => id === S.tab)[1] + ' ▾' : 'More ▾';
    const PRO = J.PRO_TABS || []; const inPro = PRO.some(([id]) => id === S.tab); const proLab = inPro ? PRO.find(([id]) => id === S.tab)[1] + ' ▾' : 'Pro ▾';
    put($('#tabs'), ...MAINV.map(([id, lab]) => h('button', { class: S.tab === id ? 'on' : '', 'data-tab': id, onclick: () => go(id) }, h('span', { class: 'tl', 'data-t': lab }, lab), id === 'tomorrow' ? tabBadge(tomorrow && tomorrow.counts ? tomorrow.counts.plans : 0) : null)),
      PRO.length ? h('button', { class: inPro ? 'on' : '', 'data-tab': 'pro', onclick: (e) => openMenu(e.currentTarget, PRO.map(([id, lab]) => [lab, () => go(id)])) }, h('span', { class: 'tl', 'data-t': proLab }, proLab)) : null,
      h('button', { class: inMore ? 'on' : '', 'data-tab': 'more', onclick: (e) => openMenu(e.currentTarget, MOREV.map(([id, lab]) => [lab + (id === 'proposals' && pendingProposals ? ` (${pendingProposals})` : ''), () => go(id)])) }, h('span', { class: 'tl', 'data-t': moreLab }, moreLab)));
  }
  function openMenu(anchor, items) {
    const r = anchor.getBoundingClientRect(); const m = h('div', { class: 'menu', style: `top:${r.bottom + 2}px;left:${Math.min(r.left, innerWidth - 220)}px` }, items.map(([lab, fn]) => h('div', { onclick: () => { m.remove(); fn(); } }, lab)));
    const off = (e) => { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('mousedown', off, true); } };
    document.addEventListener('mousedown', off, true); document.body.append(m);
  }
  function go(t) { if (t === 'ask') { J.askToggle(true); return; } S.tab = t; renderTabs(); render(); }

  // ---------- header ----------
  // write to the DOM only when the value changed (the header is refreshed every second)
  const setT = (el, v) => { if (el && el.textContent !== v) el.textContent = v; };
  const setC = (el, v) => { if (el && el.className !== v) el.className = v; };
  function syncBanner(session) {
    if (S.tab !== 'dash') return; const view = $('#view'); const cur = view.querySelector('#kiteBanner');
    const state = (session && session.state) || 'none';
    if (state === 'connected') { if (cur) cur.remove(); return; }
    if (cur && cur.dataset.state === state) return;
    const nb = J.kiteBanner(session); if (!nb) return; if (cur) cur.replaceWith(nb); else if (view.firstChild && view.dataset.view === 'dash') view.prepend(nb);
  }
  function renderHeader() {
    if (!S.ST) return; const live = isLive(); const ST = S.ST;
    const mp = $('#modePill'); setT(mp, live ? 'LIVE · real money' : 'PAPER'); setC(mp, 'badge ' + (live ? 'live' : 'paper')); document.body.classList.toggle('live', live);
    { const mk = $('#mockPill'); const on = !!(ST.fast && ST.fast.mock); if (mk && mk.hidden === on) mk.hidden = !on; } // from the first state read, not after the first order
    const m = ST.market.nse; setT($('#mkt'), 'NSE ' + m.label); setC($('#mkt'), 'pill ' + (m.session === 'open' ? 'ok' : ''));
    syncBanner(ST.session);
    const s = ST.session; $('#sess').textContent = s.loggedIn ? `Kite: ${s.userName || s.userId || 'logged in'}` : s.hasKeys ? 'Kite: login needed' : 'Not connected'; $('#sess').title = s.loggedIn ? 'Token expires ' + tm(s.expiresAt) : 'No market data until you connect Zerodha Kite (Connect). Jiv Trade has no demo or sample prices.'; $('#sess').className = 'pill ' + (s.loggedIn ? 'ok' : s.hasKeys ? 'bad' : '');
    { const kp = J.kitePill(s); const kb = $('#kiteBtn'); if (kb.textContent !== kp.text) kb.textContent = kp.text; kb.className = 'pill ' + kp.cls; kb.dataset.state = s.state || 'none'; kb.title = s.text || ''; }
    setT($('#tick'), 'ticker ' + (ST.ticker.state || 'off')); setC($('#tick'), 'pill ' + (ST.ticker.state === 'connected' ? 'ok' : ''));
    const k = $('#killBtn'); setT(k, ST.guard.killed ? 'KILLED · resume' : 'KILL SWITCH'); k.classList.toggle('on', !!ST.guard.killed);
    const l = ST.latency; if (l) setT($('#lat'), l.count ? `p50 ${l.p50} ms · p95 ${l.p95} ms` : 'latency –');
  }
  function renderCues() {
    const c = cuesCache; const el = $('#cues'); const kids = [];
    if (c && c.nifty && c.nifty.close) kids.push(h('span', { title: 'NIFTY 50 last close (NSE public market status)' }, h('b', {}, 'NIFTY 50'), h('span', { class: 'v' }, inr(c.nifty.close)), h('span', { class: cls(c.nifty.pct) }, pct(c.nifty.pct))));
    if (c && c.gift && c.gift.last) kids.push(h('span', { title: `GIFT Nifty (NSE IX near-month future) ${c.gift.time || ''} – an overnight cue, includes futures basis` }, h('b', {}, 'GIFT NIFTY'), h('span', { class: 'v' }, inr(c.gift.last)), h('span', { class: cls(c.gift.pct) }, pct(c.gift.pct))));
    // source unavailable (offline / NSE blocked): hide the strip instead of showing an error line; the reason stays in the tooltip
    el.hidden = !kids.length; el.title = kids.length ? 'Index cues from the public NSE market status (unofficial, may be delayed)' : 'Index cues hidden: ' + ((c && c.notes && c.notes.join(' ')) || 'NSE market status not reachable');
    put(el, ...kids);
  }
  async function loadCues() { const first = !(cuesCache && cuesCache.nifty); cuesCache = await safe(T.invoke('cues')); renderCues(); if (first && cuesCache && cuesCache.nifty && S.tab === 'dash' && !hasModal()) render(); } // Market overview card was drawn before the cues arrived
  $('#kiteBtn').addEventListener('click', () => J.openConnect());
  // v0.7.2 '🤖 AI' pill: active AI name or 'Connect AI'; click opens the Connect AI card in the main window
  async function refreshAi() {
    const a = await T.invoke('aiStatus').catch(() => null); const b = $('#aiBtn'); if (!b || !a) return;
    const nm = a.connected ? a.name.replace(/^Google /, '').replace(/ \(this PC\)$/, '') : '';
    const bk = a.backup && a.backup.total > 1 ? a.backup : null; // v0.7.3 AI backup list
    const recent = a.lastSwitch && Date.now() - a.lastSwitch.at < 10 * 60e3;
    const t = a.connected ? `${recent ? '🔁' : '🤖'} AI: ${nm.length > 14 ? nm.slice(0, 13) + '…' : nm}${bk ? ` +${bk.total - 1}` : ''}` : '🤖 Connect AI';
    if (b.textContent !== t) { b.textContent = t; renderTabs(); } b.className = 'pill ' + (a.connected ? 'ok' : 'warn'); b.dataset.state = a.connected ? 'on' : 'none';
    b.title = a.connected ? `Assistant uses ${a.name}${a.model ? ' · ' + a.model : ''} (${a.local ? 'runs on this PC' : 'cloud'}).`
      + (bk ? `\nBackup list (Jiv switches by itself when one reaches its limit):\n${bk.rows.map((r, i) => `${i + 1}. ${r.name}: ${r.text}${r.active ? '  ← in use' : ''}`).join('\n')}` : '')
      + (a.lastSwitch ? `\nLast switch: ${a.lastSwitch.text}` : '') + '\nClick to manage your AIs.' : 'No AI connected: click to add an API key or install a free local AI';
  }
  J.refreshAi = refreshAi;
  // re-fold the tabs whenever the right-hand pills change width (Zerodha / AI status text, mode, market)
  { let rf = 0; let lastW = 0; const ro = new ResizeObserver((es) => { const w = Math.round(es[0].contentRect.width); if (w === lastW) return; lastW = w; cancelAnimationFrame(rf); rf = requestAnimationFrame(() => renderTabs()); }); ro.observe($('#top .right')); }
  $('#aiBtn').addEventListener('click', async () => { await T.invoke('openConnectAI').catch(() => {}); toast('Opened Connect AI in the main Jiv window'); });
  window.addEventListener('focus', () => { refreshAi(); });
  setInterval(refreshAi, 15000); refreshAi();
  $('#killBtn').addEventListener('click', async () => {
    if (S.ST && S.ST.guard.killed) { if (confirm('Resume trading? Rules and plans stay disarmed until you arm them again.')) { await call('resume', {}, 'Resumed. Re-arm rules/plans manually.'); refresh(); } return; }
    const r = await call('kill', {}); toast(`KILL SWITCH ON – cancelled ${r && r.cancelled != null ? r.cancelled : ''} entry order(s); rules & plans disarmed. Protective exits kept.`, 'urgent'); refresh();
  });
  function applyTheme(t) { document.body.classList.toggle('dark', t === 'dark' || t === 'hud'); document.body.classList.toggle('hud', t === 'hud'); }
  const THEME_NEXT = { hud: 'light', light: 'dark', dark: 'hud' }; // ◐ cycles HUD → light → dark
  $('#themeBtn').addEventListener('click', async () => { const t = THEME_NEXT[document.body.classList.contains('hud') ? 'hud' : document.body.classList.contains('dark') ? 'dark' : 'light']; applyTheme(t); if (S.ST) S.ST.theme = t; await safe(T.invoke('setTheme', { theme: t })); render(); });

  // ---------- small text prompt (window.prompt is not available in Electron) ----------
  function askText(title, value = '') {
    return new Promise((resolve) => { const inp = h('input', { value, style: 'width:100%' }); const done = (v) => { closeModal(); resolve(v); };
      openModal(h('div', { class: 'modal', style: 'width:380px' }, h('h3', {}, title), inp, h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:10px' }, h('button', { onclick: () => done(null) }, 'Cancel'), h('button', { class: 'pri', onclick: () => done(inp.value.trim() || null) }, 'OK'))), () => resolve(null));
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(inp.value.trim() || null); }); setTimeout(() => inp.focus(), 0); });
  }

  // ---------- watchlist (virtualised) ----------
  const ROW = 44; const list = $('#wlList'); const spacer = $('#wlSpacer'); const rowEls = new Map(); const watchQuotes = new Map(); let wlIdx = 0; let wlSel = -1;
  const wls = () => (S.ST && S.ST.watchlists) || [];
  const wlItems = () => (wls()[wlIdx] || { items: [] }).items;
  const saveWl = () => call('saveWatchlists', wls());
  function renderWlTabs() {
    const L = wls(); $('#wlName').textContent = (L[wlIdx] || {}).name || 'Watchlist'; $('#wlCount').textContent = `${wlItems().length} / 100`;
    put($('#wlTabs'), ...[...L.slice(0, 9).map((w, i) => h('button', { class: i === wlIdx ? 'on' : '', title: w.name + ' (double-click to rename)', onclick: () => { wlIdx = i; wlSel = -1; renderWlTabs(); drawWl(); }, ondblclick: async () => { const n = await askText('Rename watchlist', w.name); if (n) { w.name = n; await saveWl(); renderWlTabs(); } } }, String(i + 1))),
      L.length < 9 ? h('button', { title: 'New watchlist', onclick: async () => { const n = await askText('New watchlist name', `Watchlist ${L.length + 1}`); if (n) { L.push({ name: n, items: [] }); wlIdx = L.length - 1; await saveWl(); renderWlTabs(); drawWl(); } } }, '+') : null,
      L.length > 1 ? h('button', { title: 'Delete this watchlist', onclick: async () => { if (confirm(`Delete watchlist "${L[wlIdx].name}"?`)) { L.splice(wlIdx, 1); wlIdx = 0; await saveWl(); renderWlTabs(); drawWl(); } } }, '🗑') : null].filter(Boolean));
  }
  function watchPrice(token) {
    const stream = S.ticks.get(token);
    const snapshot = watchQuotes.get(token);
    if (navigator.onLine && S.ST?.ticker.state === 'connected' && stream && (!snapshot || stream.recv_ts >= snapshot.fetchedAt)) return stream;
    return snapshot || stream;
  }
  function priceTitle(t) {
    if (!t) return '';
    if (t.fetchedAt) return `Kite quote · Exchange time ${t.timestamp || 'unavailable'} · Fetched ${tm(t.fetchedAt)}`;
    return `Latest tick received ${tm(t.recv_ts)}`;
  }
  function rowEl(it, i) {
    const t = watchPrice(it.instrument_token); const ltp = h('span', { class: 'ltp ' + cls(t && t.change_pct), title: priceTitle(t) }, t ? inr(t.last_price) : '–'); const chg = h('span', { class: 'chg ' + cls(t && t.change_pct) }, t ? pct(t.change_pct) : '');
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    const el = h('div', { class: 'wr' + (i === wlSel ? ' sel' : ''), style: `top:${i * ROW}px`, onclick: () => selectRow(i), ondblclick: () => openDetail(it) },
      h('span', { class: 'sym' }, it.tradingsymbol, h('small', {}, it.exchange)), J.riskTag ? J.riskTag(it) : null, chg, ltp,
      h('span', { class: 'acts' }, h('button', { class: 'b', title: 'Buy (B)', onclick: stop(() => openOrder(it, 'BUY')) }, 'B'), h('button', { class: 's', title: 'Sell (S)', onclick: stop(() => openOrder(it, 'SELL')) }, 'S'), h('button', { title: 'Market depth', onclick: stop(() => { S.selected = it; go('depth'); }) }, '≣'), h('button', { title: 'Chart', onclick: stop(() => { S.selected = it; go('chart'); }) }, '📈'), h('button', { title: 'Details (Enter)', onclick: stop(() => openDetail(it)) }, 'i'), h('button', { title: 'Remove', onclick: stop(async () => { const L = wlItems(); L.splice(L.indexOf(it), 1); await saveWl(); renderWlTabs(); drawWl(); }) }, '×')));
    rowEls.set(it.instrument_token, { ltp, chg, last: t ? t.last_price : null });
    return el;
  }
  function drawWl() {
    const items = wlItems(); rowEls.clear(); spacer.style.height = Math.max(items.length * ROW, 1) + 'px';
    if (!items.length) { put(spacer, h('div', { class: 'empty' }, (S.ST && S.ST.session && S.ST.session.loggedIn) ? 'Empty watchlist. Search above to add symbols.' : 'Empty watchlist. Connect Zerodha Kite to search symbols and see live prices – no sample data is shown.')); return; }
    const top = list.scrollTop; const hh = list.clientHeight || 700; const a = Math.max(0, Math.floor(top / ROW) - 4); const b = Math.min(items.length, Math.ceil((top + hh) / ROW) + 4);
    const out = []; for (let i = a; i < b; i++) out.push(rowEl(items[i], i)); put(spacer, ...out);
  }
  list.addEventListener('scroll', () => onFrame('wl', drawWl), { passive: true }); window.addEventListener('resize', () => onFrame('wl', drawWl));
  function selectRow(i, scroll) { const items = wlItems(); if (!items.length) return; wlSel = Math.max(0, Math.min(items.length - 1, i)); S.selected = items[wlSel]; if (scroll) { const y = wlSel * ROW; if (y < list.scrollTop) list.scrollTop = y; else if (y + ROW > list.scrollTop + list.clientHeight) list.scrollTop = y + ROW - list.clientHeight; } drawWl(); if (V[S.tab] && V[S.tab].onSelect) V[S.tab].onSelect(S.selected); }
  function updateWlTicks(dirty) { for (const tok of dirty) { const r = rowEls.get(tok); const t = watchPrice(tok); if (!r || !t) continue; if (r.last != null && t.last_price !== r.last) flash(r.ltp, t.last_price > r.last); r.last = t.last_price; r.ltp.textContent = inr(t.last_price); r.ltp.title = priceTitle(t); r.ltp.className = 'ltp ' + cls(t.change_pct); r.chg.textContent = pct(t.change_pct); r.chg.className = 'chg ' + cls(t.change_pct); } }
  // search & add
  const sInp = $('#wlSearch'); const sRes = $('#wlResults'); let sTimer = null; let sItems = []; let sIdx = 0;
  function drawResults() { put(sRes, ...sItems.map((i, k) => h('div', { class: 'it' + (k === sIdx ? ' on' : ''), onmousedown: (e) => { e.preventDefault(); addSym(i); } }, h('span', {}, h('b', {}, i.tradingsymbol), ' ', h('small', { class: 'mut' }, i.exchange)), h('span', { class: 'mut' }, (i.name || '').slice(0, 26), ' ', h('span', { class: 'tag' }, '+ add'))))); sRes.style.display = sItems.length ? 'block' : 'none'; }
  async function addSym(i) { const L = wlItems(); if (!L.find((x) => x.instrument_token === i.instrument_token)) { if (L.length >= 100) return toast('A watchlist holds up to 100 symbols.', 'err'); L.push({ exchange: i.exchange, tradingsymbol: i.tradingsymbol, instrument_token: i.instrument_token }); await saveWl(); toast(`${i.tradingsymbol} added to ${wls()[wlIdx].name}`); } sInp.value = ''; sItems = []; drawResults(); renderWlTabs();
    // v0.11 QA: select the added row and give focus back to the list, so B / S / X act on it instead of typing into the search
    const k = wlItems().findIndex((x) => x.instrument_token === i.instrument_token); if (k >= 0) { wlSel = k; S.selected = wlItems()[k]; }
    drawWl(); if (document.activeElement === sInp) { sInp.blur(); list.focus({ preventScroll: true }); } }
  sInp.addEventListener('input', () => { clearTimeout(sTimer); sTimer = setTimeout(async () => { const q = sInp.value.trim(); sItems = q ? ((await safe(T.invoke('search', { q }))) || []).slice(0, 12) : []; sIdx = 0; drawResults(); }, 100); });
  sInp.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { sIdx = Math.min(sItems.length - 1, sIdx + 1); drawResults(); e.preventDefault(); } else if (e.key === 'ArrowUp') { sIdx = Math.max(0, sIdx - 1); drawResults(); e.preventDefault(); } else if (e.key === 'Enter' && sItems[sIdx]) addSym(sItems[sIdx]); else if (e.key === 'Escape') { sInp.value = ''; sItems = []; drawResults(); sInp.blur(); } });
  sInp.addEventListener('blur', () => setTimeout(() => { sRes.style.display = 'none'; }, 150));

  // ---------- order window ----------
  function openOrder(inst, side = 'BUY', preset = {}) {
    if (!inst) return toast('Select a symbol first.', 'err');
    const t = S.ticks.get(inst.instrument_token) || {}; let sd = side; const ltp = t.last_price;
    let lastProd = null; try { lastProd = localStorage.getItem('jiv.trade.lastProduct'); } catch { lastProd = null; }
    const st = { product: preset.product || (['MIS', 'CNC'].includes(lastProd) ? lastProd : 'CNC'), type: preset.type || 'LIMIT' }; // v0.12 QA (#5): remembers the last product
    const qty = num(preset.qty || 1); qty.min = 1; const pxTick = Number(inst.tick_size) || 0.05; const price = J.priceInput(preset.price ?? (ltp != null ? ltp : ''), pxTick); const trig = J.priceInput(preset.trigger ?? '', pxTick);
    const useSl = h('input', { type: 'checkbox', checked: !!preset.stop }); const slT = J.priceInput(preset.stop ?? '', pxTick); const useTg = h('input', { type: 'checkbox', checked: !!preset.target }); const tgP = J.priceInput(preset.target ?? '', pxTick);
    const marginEl = h('div', { class: 'm' }, 'Margin required –'); const amoEl = h('div', { class: 'note' }); const ltpEl = h('span', { class: 'ex' });
    const radio = (name, opts, key) => h('div', { class: 'radios' }, opts.map(([v, lab, tip]) => h('label', { title: tip || '' }, h('input', { type: 'radio', name, value: v, checked: st[key] === v, onchange: () => { st[key] = v; if (key === 'product') { try { localStorage.setItem('jiv.trade.lastProduct', v); } catch { /* ignore */ } } sync(); } }), lab)));
    const sw = h('div', { class: 'switch' + (sd === 'SELL' ? ' on' : ''), title: 'Toggle Buy / Sell', onclick: () => { sd = sd === 'BUY' ? 'SELL' : 'BUY'; sync(); } });
    const submit = h('button', { class: 'buy', onclick: (e) => place(e.isTrusted) });
    // v0.11 quick qty presets (lots for F&O) + tick/lot hint; "Queue for 09:15" when the market is not open
    const lot = Number(inst.lot_size) > 1 ? Number(inst.lot_size) : 1; const tick = Number(inst.tick_size) > 0 ? Number(inst.tick_size) : null;
    const presets = (lot > 1 ? [1, 2, 5, 10].map((k) => [k * lot, `${k} lot${k > 1 ? 's' : ''}`]) : [1, 5, 10, 25, 50, 100].map((n) => [n, String(n)]));
    const qp = h('div', { class: 'qp', title: 'Quick quantity' }, presets.map(([n, lab]) => h('button', { type: 'button', tabindex: '-1', onclick: () => { qty.value = n; sync(); } }, lab)), h('span', { class: 'mut' }, `${lot > 1 ? 'Lot ' + lot + ' · ' : ''}${tick ? 'tick ₹' + tick : ''}`));
    const queueBtn = h('button', { class: 'queue', title: 'Hold this order in Jiv and send it at 09:15:00.000 IST (clock checked against internet time). Jiv must be running.', onclick: (e) => queueForOpen(e.isTrusted) }, '⏰ Queue for 09:15');
    const title = h('span', { class: 't' });
    // v0.12 Profit calculator: type the profit you want → qty, stop-loss (yours, else ATR) and target (≥ R:R) fill in at once
    const pcProfit = h('input', { type: 'number', step: 'any', min: '0', placeholder: 'e.g. 1000', style: 'width:96px', title: 'Profit you want from this trade, after charges' });
    const pcRR = h('input', { type: 'number', step: '0.5', min: '1', value: '2', style: 'width:56px', title: 'Minimum reward : risk' });
    const pcRow = h('div', { class: 'row pc' }, h('label', { title: 'Profit calculator' }, '🎯 Profit ₹', pcProfit), h('label', {}, 'R:R 1 :', pcRR));
    const pcOut = h('div', { class: 'note pc-out' }); let pcSeq = 0; let pcT = 0; let pcLock = false;
    const runPc = async () => {
      const want = Number(pcProfit.value); if (!(want > 0)) { pcOut.textContent = ''; return; }
      pcKey = pcKeyOf(); const seq = ++pcSeq; const px = Number(price.value) || (S.ticks.get(inst.instrument_token) || t).last_price;
      const r = await safe(T.invoke('profitCalc', { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, side: sd, entry: px, stop: useSl.checked ? Number(slT.value) : undefined, profit: want, rr: Number(pcRR.value) || 2, product: st.product }));
      if (seq !== pcSeq || !ow.isConnected || !r) return;
      if (r.err) { pcOut.textContent = r.err; return; }
      pcLock = true; if (r.qty > 0) qty.value = r.qty; useSl.checked = true; slT.value = r.stop; useTg.checked = true; tgP.value = r.target; pcLock = false;
      put(pcOut, h('div', {}, h('b', { class: r.meetsGoal ? 'up' : 'warn' }, r.meetsGoal ? '✓ ' : '⚠ '), r.text), h('div', { class: 'mut' }, `Stop from ${r.basis} · R:R 1:${r.rr} · not guaranteed`), r.why ? h('details', {}, h('summary', {}, 'why?'), r.why) : null);
      sync();
    };
    const pcKeyOf = () => `${sd}|${st.product}`; let pcKey = '';
    const pcKick = () => { clearTimeout(pcT); pcT = setTimeout(runPc, 90); };
    pcProfit.addEventListener('input', pcKick); pcRR.addEventListener('input', pcKick);
    const ow = h('div', { class: 'ow BUY', id: 'orderWindow' },
      h('div', { class: 'hd' }, h('div', {}, title, h('div', {}, h('span', { class: 'ex' }, `${inst.exchange} · `), ltpEl)), h('span', { class: 'grow' }), h('span', { class: 'badge' }, isLive() ? 'LIVE' : 'PAPER'), sw),
      h('div', { class: 'bd' },
        radio('prod', [['MIS', 'Intraday MIS', 'Square off same day; Zerodha gives up to 5× leverage on equity'], ['CNC', 'Longterm CNC', 'Delivery – full value required']], 'product'),
        h('div', { class: 'fields' }, h('label', {}, 'Qty', qty), h('label', {}, 'Price', price), h('label', {}, 'Trigger price', trig)), qp,
        radio('otype', [['MARKET', 'Market'], ['LIMIT', 'Limit'], ['SL', 'SL'], ['SL-M', 'SL-M']], 'type'),
        h('div', { class: 'extra' }, h('div', { class: 'row' }, h('label', {}, useSl, 'Stop-loss'), slT, h('label', {}, useTg, 'Target'), tgP),
          pcRow, pcOut,
          h('div', { class: 'note' }, 'With a stop-loss/target Jiv creates and arms a Planner plan: the entry goes first, then an OCO exit (GTT at Zerodha for CNC, local OCO for MIS – Jiv must be running).')),
        amoEl),
      h('div', { class: 'ft' }, marginEl, queueBtn, submit, h('button', { onclick: closeModal }, 'Cancel')));
    function order() { const o = { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, transaction_type: sd, quantity: Math.floor(Number(qty.value)), order_type: st.type, product: st.product }; if (['LIMIT', 'SL'].includes(st.type)) o.price = Number(price.value); if (['SL', 'SL-M'].includes(st.type)) o.trigger_price = Number(trig.value); return o; }
    let mTimer = null; let mSeq = 0;
    function sync() {
      if (Number(pcProfit.value) > 0 && pcKeyOf() !== pcKey) { pcKey = pcKeyOf(); pcKick(); } // side / product changed → recalculate
      ow.className = 'ow ' + sd; sw.className = 'switch' + (sd === 'SELL' ? ' on' : ''); title.textContent = `${sd === 'BUY' ? 'Buy' : 'Sell'} ${inst.tradingsymbol} × ${qty.value || 0}`;
      price.disabled = !['LIMIT', 'SL'].includes(st.type); trig.disabled = !['SL', 'SL-M'].includes(st.type); slT.disabled = !useSl.checked; tgP.disabled = !useTg.checked;
      submit.className = sd === 'BUY' ? 'buy' : 'sell'; submit.textContent = `${sd === 'BUY' ? 'Buy' : 'Sell'}${isLive() ? ' (LIVE)' : ' (paper)'}`;
      const m = S.ST.market.nse; queueBtn.hidden = m.session === 'open' || !!(useSl.checked || useTg.checked); amoEl.textContent = m.session === 'open' ? '' : `Market ${m.label}. Outside market hours Jiv places this as an AMO when the AMO window is open; otherwise it is blocked by the market-hours limit.`;
      // v0.11 QA (#3): an instant local estimate on every change (qty / price / trigger / type / product / side), then the
      // main-process figure; a slower, older reply can never overwrite a newer one.
      const o0 = order(); const seq = ++mSeq; const est = J.marginEstimate(o0, (S.ticks.get(inst.instrument_token) || t).last_price);
      put(marginEl, 'Margin required ', h('b', {}, est ? J.rupee(est.required) : '–'), h('div', { class: 'mut' }, est ? `Order value ${J.rupee(est.value)} · estimating…` : 'enter qty and price'));
      clearTimeout(mTimer); mTimer = setTimeout(async () => { const r = await safe(T.invoke('margin', { order: o0 })); if (seq !== mSeq || !ow.isConnected) return; if (!r) { if (est) put(marginEl, 'Margin required ', h('b', {}, J.rupee(est.required)), h('div', { class: 'mut' }, `Order value ${J.rupee(est.value)} · local estimate`)); return; } put(marginEl, 'Margin required ', h('b', {}, J.rupee(r.required)), r.charges != null ? ` + charges ≈ ${J.rupee(r.charges)}` : '', r.leverage && r.leverage > 1 ? ` · ${r.leverage}× leverage` : '', h('div', { class: 'mut' }, `Order value ${J.rupee(r.value)} · ${r.source}${r.available != null ? ' · available ₹' + inr(r.available) : ''}`)); }, 200);
    }
    for (const el of [qty, price, trig]) { el.addEventListener('input', sync); el.addEventListener('change', sync); } useSl.addEventListener('change', sync); useTg.addEventListener('change', sync);
    price.addEventListener('input', () => { if (!pcLock && Number(pcProfit.value) > 0) pcKick(); }); slT.addEventListener('input', () => { if (!pcLock && Number(pcProfit.value) > 0) pcKick(); });
    if (J.proOrderHook) J.proOrderHook(ow, inst);
    ow.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); place(e.isTrusted); } });
    let busy = false;
    async function queueForOpen(isTrusted) {
      const o = order(); if (!(o.quantity > 0)) return toast('Quantity must be at least 1.', 'err');
      try { const l = await T.invoke('queueAdd', { order: o, isTrusted }); const it = l[l.length - 1]; toast(`⏰ Queued ${o.transaction_type} ${o.quantity} ${o.tradingsymbol} – fires at ${it ? new Date(it.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : '09:15:00'} IST${isLive() ? ' (LIVE)' : ' (paper)'}. See Orders ▸ Open queue.`); closeModal(); } catch (e) { if (!/Cancelled/.test(errText(e))) toast(errText(e), 'err'); }
    }
    async function place(isTrusted) {
      if (busy) return; const o = order(); if (!(o.quantity > 0)) return toast('Quantity must be at least 1.', 'err');
      if (J.proPreOrder) { busy = true; const okGo = await J.proPreOrder({ ...o, exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, transaction_type: sd }, ow); busy = false; if (!okGo) return; }
      busy = true; submit.disabled = true;
      try {
        if (useSl.checked || useTg.checked) {
          if (!useSl.checked || !(Number(slT.value) > 0)) throw new Error('Set a stop-loss trigger to use the bracket (stop-loss + target).');
          if (st.type === 'SL-M') throw new Error('Use Market, Limit or SL entry with a stop-loss/target.');
          const plan = await call('planCreate', { mode: st.product === 'MIS' ? 'local' : 'server', exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, instrument_token: inst.instrument_token, side: sd, qty: o.quantity, product: st.product, entry: { type: st.type, price: o.price, trigger: o.trigger_price }, stop: { trigger: Number(slT.value), type: 'SL-M' }, target: { price: useTg.checked ? Number(tgP.value) || undefined : undefined } });
          await call('planArm', { id: plan.id }); toast(`Plan armed: ${sd} ${o.quantity} ${inst.tradingsymbol} with stop ${slT.value}${useTg.checked ? ' / target ' + tgP.value : ''}. Track it in Planner.`); closeModal();
        } else {
          // v0.11 optimistic: the blotter row appears at once and updates with the ack latency, then fill / rejection
          const c0 = performance.now(); const row = J.blotter ? J.blotter.add({ side: sd, qty: o.quantity, sym: inst.tradingsymbol, type: o.order_type, live: isLive() }) : null;
          let r; try { r = await T.invoke('placeOrder', { order: o, isTrusted }); } catch (e2) { const m = errText(e2); if (row) row.fail(m); if (!/^Cancelled\.?$/.test(m)) toast(m, 'err'); return; }
          const ms = Math.round(performance.now() - c0);
          if (r && r.ok === false) { if (row) row.fail(r.plain || r.reason); toast('Not sent: ' + (r.plain || r.reason), 'err'); } else { if (row) row.placed(r.order_id, ms); toast(`${sd} ${o.quantity} ${inst.tradingsymbol} ${isLive() ? 'sent to Zerodha' : '(paper) placed'} in ${ms} ms · ${(r && (r.order_id || r.id)) || ''}`); closeModal(); }
        }
        setTimeout(() => { if (['holdings', 'dash', 'planner'].includes(S.tab)) render(); }, 400); // Orders/Positions update from order events (no re-fetch delay)
      } catch (e) { if (!/Error invoking/.test(String(e.message))) toast(errText(e), 'err'); } finally { busy = false; submit.disabled = false; }
    }
    openModal(ow); sync(); ltpEl.textContent = ltp != null ? `LTP ${J.rupee(ltp)} (${pct(t.change_pct)})` : 'LTP –';
    setTimeout(() => { qty.focus(); qty.select(); }, 0);
  }
  J.openOrder = openOrder;

  // ---------- stock detail drawer ----------
  const drawer = $('#drawer'); let detailTok = null; let detailDepth = null;
  function closeDrawer() { if (drawer.hidden) return false; drawer.hidden = true; detailTok = null; detailDepth = null; return true; }
  async function openDetailBySymbol(sym) { const l = (await safe(T.invoke('search', { q: sym }))) || []; const i = l.find((x) => x.tradingsymbol === sym) || l[0]; if (i) openDetail(i); else toast('Symbol not found: ' + sym, 'err'); }
  J.openDetailBySymbol = openDetailBySymbol;
  function rangeBar(lo, hi, v, labL, labR) { if (!(hi > lo) || v == null) return h('div', { class: 'mut' }, '–'); const p = Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100)); return h('div', {}, h('div', { class: 'rangebar' }, h('i', { style: `left:calc(${p}% - 1px)` })), h('div', { class: 'rangelab' }, h('span', {}, `${labL} ${J.rupee(lo)}`), h('span', {}, `${labR} ${J.rupee(hi)}`))); }
  async function openDetail(inst) {
    S.selected = inst; detailTok = inst.instrument_token; drawer.hidden = false; drawer.scrollTop = 0;
    put(drawer, h('div', { class: 'dh' }, h('div', { class: 'row' }, h('span', { class: 'big' }, inst.tradingsymbol), h('span', { class: 'tag' }, inst.exchange), h('span', { class: 'grow' }), h('button', { onclick: closeDrawer, title: 'Close (Esc)' }, '✕'))), h('div', { class: 'sec mut' }, 'Loading price, circuits, 52-week range, delivery, fundamentals, technicals and events…'));
    let d; try { d = await T.invoke('stock', { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol }); } catch (e) { drawer.append(h('div', { class: 'sec dn' }, errText(e))); return; }
    if (detailTok !== inst.instrument_token) return;
    const f = d.fundamentals; const te = d.technical || {}; const pv = d.pivots;
    const ltpEl = h('span', { class: 'big ' + cls(d.change) }, inr(d.ltp)); const chgEl = h('span', { class: cls(d.change) }, `${d.change != null ? (d.change > 0 ? '+' : '') + inr(d.change) : ''} (${pct(d.changePct)})`);
    detailDepth = h('div', {}, depthPanel(S.ticks.get(inst.instrument_token) || (d.depth ? { depth: d.depth, a: d.depthA, total_buy_quantity: d.buyQty, total_sell_quantity: d.sellQty } : null)));
    const setupEl = h('div', { class: 'mut' }, 'Building trade setup…');
    const verdictCls = /bull/i.test(te.verdict || '') ? 'pos' : /bear/i.test(te.verdict || '') ? 'neg' : '';
    put(drawer, 
      h('div', { class: 'dh' }, h('div', { class: 'row' }, h('span', { class: 'strong', style: 'font-size:18px' }, d.tradingsymbol), h('span', { class: 'tag' }, d.exchange), J.modeBadge(), d.demo ? h('span', { class: 'tag hi' }, 'DEMO data') : null, h('span', { class: 'grow' }), h('button', { onclick: closeDrawer, title: 'Close (Esc)' }, '✕')),
        h('div', { class: 'mut' }, d.name || ''), h('div', { class: 'row' }, ltpEl, chgEl, h('span', { class: 'grow' }), h('button', { class: 'buy', onclick: () => openOrder(inst, 'BUY') }, 'Buy'), h('button', { class: 'sell', onclick: () => openOrder(inst, 'SELL') }, 'Sell'), h('button', { onclick: () => { closeDrawer(); go('chart'); } }, 'Chart'), h('button', { onclick: () => { closeDrawer(); go('intel'); } }, 'Setup →'))),
      h('div', { class: 'sec' }, h('h4', {}, 'Overview'), kv([['Open', inr(d.open)], ['High', inr(d.high)], ['Low', inr(d.low)], ['Prev. close', inr(d.prevClose)], ['Avg. price (VWAP)', inr(d.vwap)], ['Volume', compact(d.volume)], ['Avg vol (20d)', compact(d.avgVol20)], ['Volume vs avg', d.volRatio != null ? d.volRatio + '×' : '–', d.volRatio > 1.5 ? 'up' : ''], ['Delivery %', d.deliveryPct != null ? d.deliveryPct.toFixed(2) + '%' : '–'], ['Upper circuit', inr(d.upperCircuit), 'up'], ['Lower circuit', inr(d.lowerCircuit), 'dn'], ['From 52W high', pct(d.from52wHighPct)]]),
        h('div', { style: 'margin-top:12px' }, rangeBar(d.low, d.high, d.ltp, 'Day low', 'Day high')), h('div', { style: 'margin-top:8px' }, rangeBar(d.yearLow, d.yearHigh, d.ltp, '52W low', '52W high')),
        d.lowerCircuit && d.upperCircuit ? h('div', { style: 'margin-top:8px' }, rangeBar(d.lowerCircuit, d.upperCircuit, d.ltp, 'Lower circuit', 'Upper circuit')) : null),
      h('div', { class: 'sec' }, h('h4', {}, 'Market depth'), detailDepth),
      h('div', { class: 'sec' }, h('h4', {}, 'Fundamentals'), f ? h('div', {}, kv([['Market cap', crore(f.marketCap)], ['Free-float cap', crore(f.freeFloatCap)], ['P/E', f.pe != null ? Number(f.pe).toFixed(2) : '–'], ['Sector P/E', f.sectorPe != null ? Number(f.sectorPe).toFixed(2) : '–'], ['Sector', f.sector || '–'], ['Industry', f.industry || '–'], ['Index', f.index || f.sectorIndex || '–'], ['Face value', f.faceValue != null ? J.rupee(f.faceValue) : '–'], ['VaR margin %', f.marginPct != null ? f.marginPct + '%' : '–']]), h('div', { class: 'mut', style: 'font-size:11px;margin-top:6px' }, `Source: ${f.source}${f.listingDate ? ' · listed ' + f.listingDate : ''}`)) : h('div', { class: 'mut' }, 'Fundamentals not available for this symbol (public NSE data could not be read) – skipped.')),
      h('div', { class: 'sec' }, h('h4', {}, 'Technical summary (daily)'), h('div', { class: 'row' }, h('span', { class: 'tag ' + verdictCls }, te.verdict || '–'), te.score != null ? h('span', { class: 'tag' }, `score ${te.score}`) : null, te.supertrend ? h('span', { class: 'tag ' + (te.supertrend === 'up' ? 'pos' : 'neg') }, 'Supertrend ' + te.supertrend) : null),
        kv([['RSI 14', te.rsi], ['EMA 20', inr(te.ema20)], ['EMA 50', inr(te.ema50)], ['EMA 200', inr(te.ema200)], ['ATR 14', te.atr != null ? `${inr(te.atr)} (${te.atrPct}%)` : '–']]),
        h('ul', {}, (te.points || []).map((p) => h('li', { class: p.s > 0 ? 'up' : p.s < 0 ? 'dn' : '' }, p.text)))),
      pv ? h('div', { class: 'sec' }, h('h4', {}, 'Key levels (classic pivots from the last session)'), kv([['R3', inr(pv.R3), 'up'], ['R2', inr(pv.R2), 'up'], ['R1', inr(pv.R1), 'up'], ['Pivot', inr(pv.P)], ['CPR', `${inr(pv.cprBottom)} – ${inr(pv.cprTop)} (${pv.cprWidthPct}%)`], ['', ''], ['S1', inr(pv.S1), 'dn'], ['S2', inr(pv.S2), 'dn'], ['S3', inr(pv.S3), 'dn']])) : null,
      h('div', { class: 'sec' }, h('h4', {}, 'Corporate events & news'), d.demo ? h('div', { class: 'mut' }, 'Demo symbol – no real news or filings.') : h('div', {}, h('div', { class: 'row' }, d.sentiment ? h('span', { class: 'tag ' + (d.sentiment.label === 'positive' ? 'pos' : d.sentiment.label === 'negative' ? 'neg' : '') }, `Sentiment ${d.sentiment.label} (${d.sentiment.score})`) : null, d.eventRisk ? h('span', { class: 'tag ' + (['today', 'high'].includes(d.eventRisk) ? 'hi' : '') }, 'Event risk ' + d.eventRisk) : null),
        (d.events || []).length ? table(['Event', 'Date', 'In'], d.events.map((e) => h('tr', {}, h('td', {}, e.title), h('td', {}, e.eventDate || ''), h('td', {}, e.daysAway != null ? e.daysAway + ' d' : '')))) : h('div', { class: 'mut' }, 'No upcoming board meetings / results / dividends found.'), (d.newsTop || []).map(newsItem))),
      J.riskCard ? h('div', { class: 'sec' }, h('h4', {}, 'Smallcap risk badge'), J.riskCard(inst)) : null,
      h('div', { class: 'sec' }, h('h4', {}, 'Suggested trade setup'), setupEl),
      (d.warn || []).length ? h('div', { class: 'sec warn', style: 'font-size:12px' }, d.warn.join(' · ')) : null,
      h('div', { class: 'sec advice' }, d.label + ' Data: ' + (d.fundSource || 'Kite / chart history') + '. Public NSE pages are unofficial and may be delayed.'));
    J.S.detailLtp = { el: ltpEl, chg: chgEl, prev: d.prevClose };
    const st = await safe(T.invoke('setup', { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol })); if (detailTok === inst.instrument_token) put(setupEl, st ? setupView(st) : h('div', { class: 'mut' }, 'Could not build a setup.'));
  }
  J.openDetail = openDetail;
  function updateDetail() { if (!detailTok || drawer.hidden) return; const t = S.ticks.get(detailTok); if (!t) return; if (detailDepth) put(detailDepth, depthPanel(t)); const L = S.detailLtp; if (L) { L.el.textContent = inr(t.last_price); L.el.className = 'big ' + cls(t.change_pct); L.chg.textContent = `(${pct(t.change_pct)})`; L.chg.className = cls(t.change_pct); } }

  // ---------- views ----------
  const selName = () => (S.selected ? S.selected.tradingsymbol : '–');
  function symHeader(extra) {
    const i = S.selected; const t = i && S.ticks.get(i.instrument_token); const lt = h('span', { class: 'big ' + cls(t && t.change_pct), id: 'hdrLtp' }, t ? inr(t.last_price) : '–'); const ch = h('span', { class: cls(t && t.change_pct), id: 'hdrChg' }, t ? pct(t.change_pct) : '');
    V.__hdr = { lt, ch };
    return h('div', { class: 'row', style: 'margin:0 0 12px' }, h('span', { class: 'strong', style: 'font-size:18px' }, selName()), i ? h('span', { class: 'tag' }, i.exchange) : null, lt, ch, h('span', { class: 'grow' }), extra, i ? [h('button', { class: 'buy', onclick: () => openOrder(i, 'BUY') }, 'Buy'), h('button', { class: 'sell', onclick: () => openOrder(i, 'SELL') }, 'Sell'), h('button', { onclick: () => openDetail(i) }, 'Details')] : null);
  }
  function updHdr() { const i = S.selected; const H = V.__hdr; if (!i || !H || !H.lt.isConnected) return; const t = S.ticks.get(i.instrument_token); if (!t) return; H.lt.textContent = inr(t.last_price); H.lt.className = 'big ' + cls(t.change_pct); H.ch.textContent = pct(t.change_pct); H.ch.className = cls(t.change_pct); }
  const stat = (k, v, s, c) => h('div', { class: 'card stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v ' + (c || '') }, v), s ? h('div', { class: 's mut' }, s) : null);

  // Live LTP/P&L for a position from the tick stream (shared by Dashboard and Positions).
  const posLive = (p) => { if (isLive() && (!navigator.onLine || S.ST?.ticker.state !== 'connected')) return p; const t = p.instrument_token && S.ticks.get(Number(p.instrument_token)); if (!t || !p.quantity || t.last_price == null) return p; const un = p.quantity * (t.last_price - p.average_price) * (Number(p.multiplier) || 1); const oldUn = Number(p.unrealised ?? p.m2m ?? 0) || 0; return { ...p, last_price: t.last_price, unrealised: un, pnl: (Number(p.pnl) || 0) - oldUn + un, live: true }; };
  J.posLive = posLive;
  V.dash = async (root) => {
    const [pos, mg, st] = await Promise.all([safe(T.invoke('positions')), safe(T.invoke('margins')), call('state')]);
    const loadingPos = !!(st.ready && (st.ready.seedPending || !st.ready.instruments)); // v0.12 QA (#9): no '0 open positions' while still loading
    const net = (pos && pos.net) || []; const pnl = net.reduce((s, p) => s + (Number(p.pnl) || 0), 0); const open = net.filter((p) => p.quantity);
    const items = wlItems(); const movers = items.map((i) => ({ i, t: watchPrice(i.instrument_token) })).filter((x) => x.t && x.t.change_pct != null);
    movers.sort((a, b) => b.t.change_pct - a.t.change_pct);
    const armedRules = st.rules.filter((r) => r.enabled).length; const livePlans = st.plans.filter((p) => !['done', 'cancelled', 'failed', 'draft'].includes(p.state)).length;
    const greet = h('div', { class: 'row', style: 'margin:0 0 14px' }, h('span', { style: 'font-size:20px;color:var(--strong)' }, 'Hi, trader 👋'), h('span', { class: 'grow' }), J.modeBadge(), h('span', { class: 'pill' }, 'NSE ' + st.market.nse.label), h('span', { class: 'advice' }, 'Ideas, not investment advice'));
    const chartEl = h('div', { class: 'chart-sm' });
    const dRefs = []; const dRow = (p0) => { const p = posLive(p0); const r = { base: p0, ltp: h('td', { class: 'n' }, inr(p.last_price)), pnl: h('td', { class: 'n ' + cls(p.pnl) }, inr(p.pnl)) }; dRefs.push(r); return h('tr', {}, h('td', {}, p.tradingsymbol), h('td', {}, p.product), h('td', { class: 'n' }, p.quantity), h('td', { class: 'n' }, inr(p.average_price)), r.ltp, r.pnl); };
    const mvRow = (x) => h('tr', { onclick: () => { S.selected = x.i; openDetail(x.i); }, style: 'cursor:pointer' }, h('td', {}, x.i.tradingsymbol), h('td', { class: 'n' }, inr(x.t.last_price)), h('td', { class: 'n ' + cls(x.t.change_pct) }, pct(x.t.change_pct)));
    const c = cuesCache;
    root.append(J.kiteBanner(st.session) || '', greet,
      h('div', { class: 'grid g4' }, stat(isLive() ? 'Equity margin available' : 'Paper account', mg && mg.equity ? J.rupee(mg.equity.net) : isLive() ? '–' : 'Simulated', isLive() ? 'From Kite /margins' : 'No real money moves in paper mode'), stat("Today's P&L", pos ? J.rupee(pnl) : '–', loadingPos ? 'loading positions…' : pos ? `${open.length} open position(s)` : 'Positions unavailable', cls(pnl)), stat('Orders today', `${st.guard.ordersToday} / ${st.guard.limits.maxOrdersPerDay}`, st.guard.killed ? 'KILL SWITCH ON' : st.guard.halted ? 'HALTED – daily loss limit' : 'Within safety limits'), stat('Automation', `${armedRules} rule(s) · ${livePlans} plan(s)`, 'armed and watching ticks')),
      h('div', { class: 'grid g2' },
        card(['Market overview', h('span', { class: 'grow' }), h('button', { class: 'link', onclick: loadCues }, '↻')], kv([['NIFTY 50 (close)', c && c.nifty ? inr(c.nifty.close) : '–'], ['Change', c && c.nifty ? pct(c.nifty.pct) : '–', c && c.nifty ? cls(c.nifty.pct) : ''], ['GIFT NIFTY', c && c.gift ? inr(c.gift.last) : '–'], ['GIFT change', c && c.gift ? pct(c.gift.pct) : '–', c && c.gift ? cls(c.gift.pct) : ''], ['Implied Nifty gap', c && c.impliedGapPct != null ? pct(c.impliedGapPct) : '–', c ? cls(c.impliedGapPct) : ''], ['NSE session', st.market.nse.label], ['AMO window', st.market.amo.open ? 'OPEN' : 'closed'], ['Next open in', st.market.msToOpen > 0 ? `${Math.floor(st.market.msToOpen / 3600e3)}h ${Math.floor((st.market.msToOpen % 3600e3) / 60e3)}m` : '–']]), h('div', { class: 'mut', style: 'font-size:11px;margin-top:8px' }, (c && c.notes ? c.notes.join(' ') : '') + ' Source: NSE public market status (unofficial).')),
        card([`${selName()} · daily`, h('span', { class: 'grow' }), S.selected ? h('button', { class: 'link', onclick: () => go('chart') }, 'Full chart →') : null], chartEl)),
      h('div', { class: 'grid g3' },
        card('Top gainers (watchlist)', table(['Symbol', 'LTP', 'Chg %'], movers.slice(0, 5).filter((x) => x.t.change_pct >= 0).map(mvRow), 'Waiting for ticks…')),
        card('Top losers (watchlist)', table(['Symbol', 'LTP', 'Chg %'], movers.slice().reverse().slice(0, 5).filter((x) => x.t.change_pct < 0).map(mvRow), 'No losers right now.')),
        card(['Plan tomorrow', h('span', { class: 'grow' }), h('button', { class: 'link', onclick: () => go('tomorrow') }, 'Open →')], tomorrow ? h('div', {}, h('div', { class: 'row' }, h('span', { class: 'bias Bullish' }, `${tomorrow.counts.bullish} bullish`), h('span', { class: 'bias Bearish' }, `${tomorrow.counts.bearish} bearish`), h('span', { class: 'bias Neutral' }, `${tomorrow.counts.neutral} neutral`)), h('div', { class: 'mut' }, `For ${tomorrow.forDate || 'next session'} · built ${tm(tomorrow.at)} · ${tomorrow.counts.plans} ready plan(s)`)) : h('div', { class: 'mut' }, 'Auto-built after 15:45 IST on trading days, or build it now in the Tomorrow tab.'))),
      card(['Open positions', h('span', { class: 'grow' }), h('button', { class: 'link', title: 'Exit, select and manage positions', onclick: () => go('positions') }, 'Positions →')], loadingPos ? h('div', { class: 'skel-view', style: 'opacity:1;animation:none', title: 'Loading positions…' }, h('div', { class: 'sk w80' }), h('div', { class: 'sk w60' }), h('div', { class: 'sk w80' })) : table(['Symbol', 'Product', 'Qty', 'Avg', 'LTP', 'P&L'], open.map(dRow), pos ? 'No open positions. Hover a watchlist row and press B / S to trade.' : 'Could not refresh positions.')));
    // v0.11 QA polish: the Dashboard's open positions + Today's P&L follow the tick stream like the Positions page
    const pnlV = [...root.querySelectorAll('.card.stat')].find((c) => c.querySelector('.k') && c.querySelector('.k').textContent === "Today's P&L"); const pnlEl = pnlV && pnlV.querySelector('.v');
    const dashTicks = () => { let tot = 0; for (const p of net) if (!p.quantity) tot += Number(p.pnl) || 0; for (const r of dRefs) { const n = posLive(r.base); setT(r.ltp, inr(n.last_price)); setT(r.pnl, inr(n.pnl)); setC(r.pnl, 'n ' + cls(n.pnl)); tot += Number(n.pnl) || 0; } if (pnlEl && pos) { setT(pnlEl, J.rupee(tot)); setC(pnlEl, 'v ' + cls(tot)); } };
    V.dash.onTicks = dashTicks;
    if (S.selected) { const ch = await drawChart(chartEl, null, S.selected, 'day', { ema20: true }); V.dash.onTicks = () => { dashTicks(); if (ch && S.selected) ch.update(S.ticks.get(S.selected.instrument_token)); }; } else put(chartEl, h('div', { class: 'empty' }, 'Select a watchlist symbol.'));
    V.dash.onSelect = () => render();
  };

  const IND = { ema20: true, ema50: true, st: true, osc: 'rsi', interval: 'day' };
  V.chart = async (root) => {
    const i = S.selected; if (!i) { root.append(h('div', { class: 'empty' }, 'Select a symbol in the watchlist.')); return; }
    const chartEl = h('div', { id: 'chart' }); const rsiEl = h('div', { id: 'rsiPane' }); let ch = null;
    const redraw = async () => { destroyCharts(); ch = await drawChart(chartEl, rsiEl, i, IND.interval, { ...IND, levels: IND.pivots && V.chart.levels ? V.chart.levels : [] }); };
    const iv = sel([['day', '1D'], ['60minute', '1h'], ['15minute', '15m'], ['5minute', '5m'], ['minute', '1m']], IND.interval); iv.addEventListener('change', () => { IND.interval = iv.value; redraw(); });
    const box = (k, l) => h('label', {}, h('input', { type: 'checkbox', checked: !!IND[k], onchange: async (e) => { IND[k] = e.target.checked; if (k === 'pivots' && IND.pivots && !V.chart.levels) { const d = await safe(T.invoke('stock', { exchange: i.exchange, tradingsymbol: i.tradingsymbol })); const p = d && d.pivots; V.chart.levels = p ? [['R2', p.R2, '#14a06b'], ['R1', p.R1, '#14a06b'], ['P', p.P, '#868e96'], ['S1', p.S1, '#e5484d'], ['S2', p.S2, '#e5484d']].map(([title, price, color]) => ({ title, price, color })) : []; } redraw(); } }), l);
    const osc = sel([['rsi', 'RSI 14'], ['macd', 'MACD']], IND.osc); osc.addEventListener('change', () => { IND.osc = osc.value; redraw(); });
    V.chart.levels = null;
    root.append(symHeader([h('button', { onclick: () => analyseAI(i) }, 'Market brief'), h('button', { onclick: () => go('intel') }, 'Trade setup →')]),
      card(null, h('div', { class: 'row', style: 'margin-top:0' }, iv, box('ema20', 'EMA 20'), box('ema50', 'EMA 50'), box('sma20', 'SMA 20'), box('sma50', 'SMA 50'), box('bb', 'Bollinger'), box('vwap', 'VWAP'), box('st', 'Supertrend'), box('pivots', 'Pivot levels'), osc), chartEl, rsiEl));
    await redraw();
    V.chart.onTicks = () => { updHdr(); if (ch) ch.update(S.ticks.get(i.instrument_token)); };
    V.chart.onSelect = () => render();
  };
  async function analyseAI(i) {
    const body = h('div', {}, 'Loading market snapshot…');
    showModal(`Market brief – ${i.tradingsymbol}`, body);
    const token = i.instrument_token;
    const time = (ts) => ts == null ? 'Unavailable' : new Date(ts).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }) + ' IST';
    const money = (n) => n == null ? 'Unavailable' : inr(n);
    const status = h('p', { class: 'mut', role: 'status' });
    const commentary = h('div', { role: 'status' });
    const renderSnapshot = ({ data, historyAt, snapshotId }, waitingForHistory) => {
      const { quote, daily, intraday } = data;
      const explain = snapshotId ? h('button', { disabled: waitingForHistory, onclick: async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        commentary.textContent = 'Preparing AI explanation…';
        try {
          const { text, provider, note } = await T.invoke('analyse', { token, snapshotId });
          put(commentary, text ? card('AI explanation', h('p', {}, text), h('div', { class: 'mut' }, provider)) : h('p', {}, note));
        } catch (e) { commentary.textContent = errText(e); }
        finally { button.disabled = false; }
      } }, 'Explain with AI') : null;
      put(body,
        h('p', { class: 'mut' }, `${data.exchange} · ${data.session} · ${data.source} · Snapshot ${time(data.at)}`),
        card('Latest quote', quote
          ? h('div', {}, h('b', {}, money(quote.price)), ` · ${quote.status}`,
            h('div', {}, `Exchange time ${time(quote.timestamp)} · Last trade ${time(quote.lastTrade)}`))
          : h('div', {}, 'No quote available.')),
        card('Daily chart', daily
          ? h('div', {}, `Latest candle ${daily.date} · Close ${money(daily.close)} · SMA 20 ${money(daily.sma20)}`,
            h('div', {}, `Range across ${daily.count} daily candles ${money(daily.rangeLow)} to ${money(daily.rangeHigh)}`))
          : h('div', {}, waitingForHistory ? 'Loading daily history…' : 'No daily history available.')),
        card('Five-minute chart', intraday
          ? h('div', {}, `${intraday.count} completed bars · ${time(intraday.firstBar)} to ${time(intraday.through)}`,
            h('div', {}, `RSI 14 ${intraday.rsi14 ?? 'Unavailable'} · VWAP for the available bars ${money(intraday.vwap)}`))
          : h('div', {}, waitingForHistory ? 'Loading intraday history…' : 'No completed intraday bars available.')),
        status, explain, commentary);
      status.textContent = waitingForHistory ? 'Refreshing chart data…' : historyAt && (daily || intraday) ? 'Chart history checked ' + time(historyAt) : '';
    };

    try {
      const initial = await T.invoke('analyse', { token });
      renderSnapshot(initial, initial.needsHistory);
      if (!initial.needsHistory) return;
      try {
        const fresh = await T.invoke('analyse', { token, refresh: true });
        renderSnapshot(fresh, false);
      } catch (e) {
        renderSnapshot(initial, false);
        status.textContent = errText(e);
      }
    } catch (e) { body.textContent = errText(e); }
  }

  V.depth = async (root) => {
    const i = S.selected; const big = h('div'); const flowBody = h('tbody');
    const flowRow = (it) => { const t = S.ticks.get(it.instrument_token); const a = (t && t.a) || {}; const f = (x) => (x === Infinity ? '∞' : x == null ? '–' : Number(x).toFixed(2)); return h('tr', { style: 'cursor:pointer', onclick: () => { S.selected = it; render(); } }, h('td', {}, it.tradingsymbol), h('td', { class: 'n' }, t ? inr(t.last_price) : '–'), h('td', { class: 'n ' + cls(t && t.change_pct) }, t ? pct(t.change_pct) : ''), h('td', { class: 'n ' + (a.buySellRatio > 1.3 ? 'up' : a.buySellRatio < 0.77 ? 'dn' : '') }, f(a.buySellRatio)), h('td', { class: 'n ' + (a.imbalance5 > 1.5 ? 'up' : a.imbalance5 < 0.67 ? 'dn' : '') }, f(a.imbalance5)), h('td', { class: 'n' }, a.spreadPct != null ? a.spreadPct.toFixed(3) + '%' : '–'), h('td', { class: 'mut' }, (a.walls || []).map((w) => `${w.side} ${compact(w.quantity)}@${w.price}`).join(', '))); };
    const drawFlow = () => put(flowBody, ...wlItems().map(flowRow));
    root.append(symHeader(h('button', { onclick: () => go('rules') }, 'Create depth rule →')),
      h('div', { class: 'grid g2' }, card('Market depth – 5 levels (live)', big, h('div', { class: 'mut', style: 'font-size:11px;margin-top:6px' }, 'Kite streams 5 levels per side. Ratios > 1.3 lean to buyers, < 0.77 to sellers; walls are price levels with ≥3× the average size. Rules can use these (AND/OR) to buy or sell automatically.')),
        card('Order-flow across the watchlist', h('table', {}, h('thead', {}, h('tr', {}, ['Symbol', 'LTP', 'Chg %', 'Buy/Sell', 'Top-5 imb.', 'Spread', 'Walls'].map((x, k) => h('th', { class: k && k < 6 ? 'n' : '' }, x)))), flowBody))));
    const upd = () => { put(big, i ? depthPanel(S.ticks.get(i.instrument_token), true) : h('div', { class: 'empty' }, 'Select a symbol.')); drawFlow(); updHdr(); };
    upd(); V.depth.onTicks = upd; V.depth.onSelect = () => render();
  };

  const OPEN_ST = ['OPEN', 'TRIGGER PENDING', 'AMO REQ RECEIVED', 'open', 'PENDING'];
  V.orders = async (root) => {
    const [ord, gtts, pl] = await Promise.all([safe(T.invoke('orders')), safe(T.invoke('gtts')), safe(T.invoke('pendingLegs'))]);
    const all = (ord || []).slice().reverse(); const pend = all.filter((o) => OPEN_ST.includes(o.status)); const done = all.filter((o) => !OPEN_ST.includes(o.status));
    // v0.12 QA round 2 (#6): Price = the order's limit / trigger; Avg. price only once something is filled
    const orderPx = (o) => { const lim = Number(o.price) > 0 ? J.rupee(o.price) : null; const trg = Number(o.trigger_price) > 0 ? 'trg ' + J.rupee(o.trigger_price) : null; return o.order_type === 'MARKET' ? 'MKT' : o.order_type === 'SL-M' ? (trg || '–') : [lim, trg].filter(Boolean).join(' · ') || '–'; };
    const oRow = (o, canCancel) => h('tr', {}, h('td', { class: 'mut' }, orderTime(o)), h('td', {}, h('span', { class: 'tag ' + (o.transaction_type === 'BUY' ? 'off' : 'hi') }, o.transaction_type)), h('td', {}, o.tradingsymbol, h('small', { class: 'mut' }, ' ' + (o.exchange || ''))), h('td', {}, o.product), h('td', { class: 'n' }, `${o.filled_quantity || 0} / ${o.quantity}`), h('td', { title: /^SL/.test(o.order_type) ? J.entryText(o, o.transaction_type) : null }, o.order_type + (o.variety === 'amo' ? ' · AMO' : ''), o.order_type === 'SL' ? h('div', { class: 'mut sm otx' }, J.entryText(o, o.transaction_type) + (o.variety === 'amo' ? ' · AMO: Zerodha sends it at 09:15' : '')) : null), h('td', { class: 'n' }, orderPx(o)), h('td', { class: 'n' }, Number(o.filled_quantity) > 0 && Number(o.average_price) > 0 ? J.rupee(o.average_price) : '–'), h('td', {}, h('span', { class: 'tag ost ' + (o.status === 'COMPLETE' ? 'pos' : o.status === 'REJECTED' || o.status === 'CANCELLED' ? 'neg' : ''), 'data-oid': o.order_id }, o.status), o.status_message ? h('div', { class: 'mut', style: 'font-size:11px' }, o.status_message) : null), h('td', { class: 'mut' }, o.tag || ''), h('td', { class: 'acts' }, canCancel ? [h('button', { title: 'Change price / trigger / qty', onclick: () => J.modifyOrder(o) }, 'Modify'), h('button', { onclick: async (e) => { const b = e.currentTarget; const st = b.closest('tr').querySelector('.tag.ost'); b.disabled = true; if (st) st.textContent = 'cancelling…'; const c0 = performance.now(); try { await T.invoke('cancelOrder', { id: o.order_id, variety: o.variety }); if (st) { st.textContent = `CANCELLED · ${Math.round(performance.now() - c0)} ms`; st.className = 'tag ost neg'; } } catch (er) { b.disabled = false; if (st) st.textContent = o.status; toast(errText(er), 'err'); } } }, 'Cancel')] : null));
    root.append(h('button', { onclick: async () => {
      const body = h('div', { role: 'status' }, 'Loading executions…');
      showModal('End-of-day execution review', body);
      const status = h('p', { role: 'status' });
      const draw = async () => {
        try {
          const review = await T.invoke('journal', { executionReview: true });
          const fmt = (value) => value == null ? 'Unavailable' : inr(value);
          const lines = review.rows.map((x) => h('p', {}, h('b', {}, x.symbol + ' · ' + x.side),
            ` · Filled ${x.qty}/${x.requested} · Reference ${fmt(x.expected)} · Average fill ${fmt(x.actual)} · Slippage ${fmt(x.slip)} · Estimated charges ${fmt(x.fees)}`));
          const refresh = h('button', { onclick: async () => {
            refresh.disabled = true;
            if (explain) explain.disabled = true;
            status.textContent = 'Refreshing orders…';
            await draw();
            refresh.disabled = false;
            if (explain) explain.disabled = false;
          } }, 'Refresh orders');
          const explain = lines.length ? h('button', { onclick: async () => {
            explain.disabled = true;
            refresh.disabled = true;
            status.textContent = 'Preparing AI explanation…';
            try {
              const result = await T.invoke('journal', { executionReview: true, explain: true, snapshotId: review.snapshotId });
              status.textContent = result.note;
            } catch (e) { status.textContent = errText(e); }
            finally { explain.disabled = false; refresh.disabled = false; }
          } }, 'Explain execution quality with AI') : null;
          status.textContent = '';
          put(body, h('b', {}, review.mode.toUpperCase() + ' · ' + review.date + ' IST'),
            h('p', {}, 'Reference is the recorded limit, trigger or placement quote. Positive slippage is an extra cost. Charges are equity estimates.'),
            ...lines, !lines.length ? h('p', {}, 'No filled orders for this session.') : null,
            h('div', { class: 'row' }, refresh, explain), status);
        } catch (e) {
          if (status.isConnected) status.textContent = errText(e);
          else body.textContent = errText(e);
        }
      };
      await draw();
    } }, 'End-of-day execution review'));
    const heads = ['Time', 'Type', 'Instrument', 'Product', 'Qty', 'Order', 'Price', 'Avg. price', 'Status', 'Tag', ''];
    // v0.12 QA (#6): a plan's SL / target legs sit under their entry as pending child rows until the entry fills
    const legRows = (b) => b.legs.map((l) => h('tr', { class: 'child' }, h('td', { class: 'mut' }, '└'), h('td', {}, h('span', { class: 'tag ' + (l.transaction_type === 'BUY' ? 'off' : 'hi') }, l.transaction_type)), h('td', {}, l.label, h('small', { class: 'mut' }, ' ' + b.tradingsymbol)), h('td', {}, b.product), h('td', { class: 'n' }, `0 / ${l.quantity}`), h('td', {}, l.order_type), h('td', { class: 'n' }, l.role === 'sl' ? 'trg ' + J.rupee(l.trigger_price) : J.rupee(l.price)), h('td', { class: 'n' }, '–'), h('td', {}, h('span', { class: 'tag ost wait' }, b.status)), h('td', { class: 'mut' }, 'plan'), h('td', {})));
    const brk = (pl || []); const byEntry = new Map(brk.filter((b) => b.entryOrderId).map((b) => [b.entryOrderId, b]));
    const queued = brk.filter((b) => !b.entryOrderId || !pend.some((o) => String(o.order_id) === b.entryOrderId));
    const pendRows = pend.flatMap((o) => { const b = byEntry.get(String(o.order_id)); return b ? [oRow(o, true), ...legRows(b)] : [oRow(o, true)]; });
    const qRows = queued.flatMap((b) => [h('tr', { class: 'parent' }, h('td', { class: 'mut' }, b.notBefore ? 'queued' : '–'), h('td', {}, h('span', { class: 'tag ' + (b.side === 'BUY' ? 'off' : 'hi') }, b.side)), h('td', {}, b.tradingsymbol, h('small', { class: 'mut' }, ' ' + (b.exchange || ''))), h('td', {}, b.product), h('td', { class: 'n' }, `0 / ${b.qty}`), h('td', { title: J.entryText(b.entry, b.side) }, (b.entry && b.entry.order_type) || 'MARKET', h('div', { class: 'mut sm otx' }, J.entryText(b.entry, b.side))), h('td', { class: 'n' }, b.entry && b.entry.price ? J.rupee(b.entry.price) : '–'), h('td', { class: 'n' }, '–'), h('td', {}, h('span', { class: 'tag ost wait' }, b.state === 'armed' ? 'waits for 09:15' : 'sending…')), h('td', { class: 'mut' }, 'plan'), h('td', {})), ...legRows(b)]);
    const qCard = await J.queueCard();
    root.append(h('div', { class: 'row', style: 'margin:0 0 12px' }, h('span', { class: 'strong', style: 'font-size:18px' }, 'Orders'), J.modeBadge(), h('span', { class: 'grow' }), h('span', { class: 'mut' }, `${S.ST.guard.ordersToday}/${S.ST.guard.limits.maxOrdersPerDay} orders today`), pend.length ? h('button', { class: 'danger', title: 'Cancel every open and trigger-pending order (parallel, ≤8/s)', onclick: (e) => J.cancelAll(e.isTrusted) }, `Cancel all (${pend.length})`) : null),
      card(ord ? `Open orders (${pend.length})` : 'Open orders unavailable', table(heads, [...pendRows, ...qRows], ord ? 'No open orders.' : 'Reconnecting to Kite…')), qCard,
      card(ord ? `Executed / closed (${done.length})` : 'Executed orders unavailable', table(heads, done.map((o) => oRow(o, false)), ord ? 'No executed orders yet.' : 'Reconnecting to Kite…')),
      card('GTT (good till triggered)', table(['ID', 'Symbol', 'Type', 'Triggers', 'Status', ''], (gtts || []).map((g) => h('tr', {}, h('td', {}, g.id), h('td', {}, (g.condition && g.condition.tradingsymbol) || g.tradingsymbol), h('td', {}, g.type || 'two-leg'), h('td', {}, ((g.condition && g.condition.trigger_values) || [g.stop, g.target]).join(' / ')), h('td', {}, g.status), h('td', {}, g.status === 'active' ? h('button', { onclick: async () => { await call('deleteGtt', { id: g.id }); render(); } }, 'Delete') : null))), 'No GTTs. CNC plans create a GTT OCO after the entry fills.')));
    // order events update status cells in place (no re-fetch); the 3 s poll only catches orders placed elsewhere (Kite web/app)
    V.orders.onOrder = (u) => { // → 'none' (updated in place) | 'move' (open → closed: re-render shortly) | 'new' (not listed: re-render now)
      const el = root.querySelector(`.tag.ost[data-oid="${CSS.escape(String(u.order_id || ''))}"]`); if (!el) return u.order_id ? 'new' : 'none';
      el.textContent = u.status; el.className = 'tag ost ' + (u.status === 'COMPLETE' ? 'pos' : u.status === 'REJECTED' || u.status === 'CANCELLED' ? 'neg' : '');
      return !OPEN_ST.includes(u.status) && pend.some((o) => String(o.order_id) === String(u.order_id)) ? 'move' : 'none';
    };
    V.orders.onClock = () => { if (qCard.tick) qCard.tick(); };
    const orderSignature = (rows) => JSON.stringify(rows.map((o) => [o.order_id, o.status, o.status_message, o.quantity, o.filled_quantity, o.average_price, o.price, o.trigger_price]));
    const orderSig = ord && orderSignature(ord);
    let readingOrders = false;
    viewTimer = setInterval(async () => {
      if (readingOrders || document.hidden || !navigator.onLine || S.tab !== 'orders' || hasModal() || isTypingTarget(document.activeElement)) return;
      readingOrders = true;
      try {
        const o2 = await safe(T.invoke('orders'));
        if (o2 && orderSignature(o2) !== orderSig) whenIdle(() => { if (root.isConnected && S.tab === 'orders' && !hasModal() && !isTypingTarget(document.activeElement)) render(); });
      } finally { readingOrders = false; }
    }, 3000);
  };

  V.positions = async (root) => {
    // v0.11: one-click Exit per row, tick-box selection (X exits selected / hovered), Exit all + Cancel all,
    // live LTP & P&L from the tick stream, REST refresh every 5 s and right after each order event.
    const initial = await safe(T.invoke('positions')); let net = initial?.net || []; const body = h('tbody'); const total = h('span', { class: 'big' });
    const refs = new Map(); const key = J.posKey; const sel = S.posSel;
    const withTick = posLive;
    const selBtn = h('button', { title: 'Exit the ticked positions (X)', onclick: (e) => J.exitSelected(e.isTrusted) }, 'Exit selected (X)');
    let hiddenPnl = 0; // realised P&L of collapsed closed rows still counts in Total P&L
    const sumUp = () => { let pnl = hiddenPnl; for (const r of refs.values()) pnl += Number(r.cur.pnl) || 0; total.textContent = J.rupee(pnl); total.className = 'big ' + cls(pnl); selBtn.disabled = !sel.size; selBtn.textContent = sel.size ? `Exit selected (${sel.size}) · X` : 'Exit selected (X)'; };
    const paint = (r) => { const p = r.cur; r.ltp.textContent = inr(p.last_price); r.un.textContent = inr(p.unrealised ?? p.m2m); r.un.className = 'n ' + cls(p.unrealised ?? p.m2m); r.pnl.textContent = inr(p.pnl); r.pnl.className = 'n strong ' + cls(p.pnl); r.ltp.title = p.live ? 'live tick' : 'from Kite positions'; };
    // v0.11 QA (#7): rows are kept and only their LTP/P&L cells repainted on refresh; a row is rebuilt only when its
    // quantity/avg/realised/product changed – replacing rows every 5 s (and on every order event) swallowed clicks.
    const rowCache = new Map(); // key → { tr, r, sig }
    // v0.12: the position's open stop-loss / target orders with −/+ one-tick nudges and "SL → cost"
    let legs = (await safe(T.invoke('exitLegs'))) || {};
    const legKey = (p) => `${p.exchange || 'NSE'}:${p.tradingsymbol}:${p.product}:${p.quantity > 0 ? 'SELL' : 'BUY'}`;
    const adj = async (e, p, o) => { const b = e.currentTarget; b.disabled = true; try { const r = await T.invoke('adjustExit', { exchange: p.exchange || 'NSE', tradingsymbol: p.tradingsymbol, product: p.product, isTrusted: e.isTrusted, ...o }); toast(r.text || `${p.tradingsymbol}: ${r.leg === 'sl' ? 'stop-loss' : 'target'} ${J.rupee(r.from)} → ${J.rupee(r.to)}`); legs = (await safe(T.invoke('exitLegs'))) || legs; draw(net); } catch (x) { if (!/Cancelled/.test(errText(x))) toast(errText(x), 'err'); } finally { b.disabled = false; } };
    const paintLegs = (r, p) => {
      if (!r.legs) return; const l = p.quantity ? legs[legKey(p)] || {} : {}; const sig = `${p.quantity}|${l.sl}|${l.target}|${l.slCount}|${l.targetCount}`; if (r.legsSig === sig) return; r.legsSig = sig;
      if (!p.quantity) { r.legs.replaceChildren(); return; }
      const add = async (e, leg) => { const b = e.currentTarget; b.disabled = true; try { const r = await T.invoke('addExit', { exchange: p.exchange || 'NSE', tradingsymbol: p.tradingsymbol, product: p.product, leg, isTrusted: e.isTrusted }); toast(`${p.tradingsymbol}: ${leg === 'sl' ? 'stop-loss' : 'target'} added at ${J.rupee(r.price)}${r.linked ? ' – linked with the other leg (one fills → the other is cancelled)' : ''}`); legs = (await safe(T.invoke('exitLegs'))) || legs; draw(net); } catch (x) { if (!/Cancelled/.test(errText(x))) toast(errText(x), 'err'); } finally { b.disabled = false; } };
      const nud = (leg, val, label) => h('span', { class: 'leg' }, h('span', { class: 'mut' }, label + ' '), Number.isFinite(Number(val)) && val != null ? [h('button', { class: 'tk', title: 'One tick lower', onclick: (e) => adj(e, p, { leg, ticks: -1 }) }, '−'), h('b', { class: 'n' }, J.rupee(val)), h('button', { class: 'tk', title: 'One tick higher', onclick: (e) => adj(e, p, { leg, ticks: 1 }) }, '+')] : h('button', { class: 'tk wide', title: leg === 'sl' ? 'Place a stop-loss (SL-M) 1.2× ATR away (1% if no ATR); then use −/+' : 'Place a LIMIT target at your reward:risk (ATR-based); then use −/+', onclick: (e) => add(e, leg) }, leg === 'sl' ? '+ Add SL' : '+ Add target'));
      // v0.12 QA round 2 (#2): several stop-loss / target orders for one position → say so (−/+ moves the newest, shown here)
      const many = (n, all, what) => (n > 1 ? h('span', { class: 'tag warn legmany', title: `${n} open ${what} orders: ${all.map((x) => `${J.rupee(x.price)} × ${x.qty} (${x.id})`).join(', ')}. −/+ moves the newest (shown). Cancel the extra one(s) in Orders.` }, `${n} ${what}s!`) : null);
      put(r.legs, nud('sl', l.sl, 'SL'), many(l.slCount, l.slAll || [], 'SL'), nud('target', l.target, 'T'), many(l.targetCount, l.targetAll || [], 'target'), l.sl != null ? h('button', { class: 'tk wide', title: 'Move the stop-loss to your average price (break-even) – only when the price is already beyond it', onclick: (e) => adj(e, p, { toCost: true }) }, 'SL → cost') : null);
    };
    const sigOf = (p) => [p.quantity, p.average_price, p.realised, p.product, p.instrument_token].join('|');
    const countEl = h('span', { class: 'strong', style: 'font-size:18px' }); const closedBtn = h('span', { class: 'link pos-closed-toggle', onclick: () => { S.hideClosedPos = !S.hideClosedPos; draw(net); } });
    const draw = (all) => {
      // v0.11 QA polish: open positions first, closed (squared-off today) below – dimmed and collapsible
      const openL = all.filter((p) => p.quantity); const closedL = all.filter((p) => !p.quantity);
      countEl.textContent = `Positions (${openL.length} open${closedL.length ? ` · ${closedL.length} closed` : ''})`;
      closedBtn.hidden = !closedL.length; closedBtn.textContent = S.hideClosedPos ? `Show ${closedL.length} closed ▸` : 'Hide closed ▾';
      const list = S.hideClosedPos ? openL : openL.concat(closedL); hiddenPnl = S.hideClosedPos ? closedL.reduce((s, p) => s + (Number(p.pnl) || 0), 0) : 0;
      refs.clear(); for (const k of [...sel]) if (!list.some((p) => key(p) === k && p.quantity)) sel.delete(k);
      const keep = new Set();
      const trs = list.map((p0) => {
        const k0 = key(p0); keep.add(k0); const c = rowCache.get(k0);
        if (c && c.sig === sigOf(p0)) { c.r.base = p0; c.r.cur = withTick(p0); refs.set(k0, c.r); paint(c.r); paintLegs(c.r, p0); const cb0 = c.tr.querySelector('input[type=checkbox]'); if (cb0) cb0.checked = sel.has(k0); return c.tr; }
        const p = withTick(p0); const k = key(p); const inst = { exchange: p.exchange || 'NSE', tradingsymbol: p.tradingsymbol, instrument_token: p.instrument_token };
        const cb = p.quantity ? h('input', { type: 'checkbox', checked: sel.has(k), title: 'Select for Exit selected (X)', onchange: () => { if (cb.checked) sel.add(k); else sel.delete(k); sumUp(); } }) : null;
        const r = { cur: p, base: p0, ltp: h('td', { class: 'n' }), un: h('td', { class: 'n' }), pnl: h('td', { class: 'n strong' }), legs: h('td', { class: 'legs' }) }; refs.set(k, r); paint(r); paintLegs(r, p0);
        const tr = h('tr', { class: p.quantity ? 'openpos' : 'closedpos', onmouseenter: () => { S.posHover = k; }, onmouseleave: () => { if (S.posHover === k) S.posHover = null; } },
          h('td', {}, cb), h('td', {}, p.product), h('td', {}, p.tradingsymbol, h('small', { class: 'mut' }, ' ' + (p.exchange || ''))), h('td', { class: 'n ' + (p.quantity > 0 ? 'up' : p.quantity < 0 ? 'dn' : 'mut') }, p.quantity), h('td', { class: 'n' }, inr(p.average_price)), r.ltp, r.un, h('td', { class: 'n ' + cls(p.realised) }, inr(p.realised)), r.pnl,
          r.legs, h('td', { class: 'acts' }, p.quantity ? [h('button', { class: (p.quantity > 0 ? 'sell' : 'buy') + ' exit1', title: `${J.fastOn() ? 'One-click: ' : ''}cancel ${p.tradingsymbol}'s open orders (SL) and square off ${S.ST && S.ST.fast && S.ST.fast.exitHow === 'limit' ? 'with a LIMIT through the LTP' : 'at MARKET with protection'}`, onclick: (e) => J.exitPositions([p], e.isTrusted) }, 'Exit'),
            h('button', { title: 'Open the order window to exit part of it', onclick: async () => { const l = (await safe(T.invoke('search', { q: p.tradingsymbol }))) || []; const i = l.find((x) => x.tradingsymbol === p.tradingsymbol) || inst; openOrder(i, p.quantity > 0 ? 'SELL' : 'BUY', { qty: Math.abs(p.quantity), product: p.product, type: 'MARKET' }); } }, 'Partial'),
            h('button', { onclick: async () => { const l = (await safe(T.invoke('search', { q: p.tradingsymbol }))) || []; const i = l.find((x) => x.tradingsymbol === p.tradingsymbol) || inst; openOrder(i, p.quantity > 0 ? 'BUY' : 'SELL', { product: p.product }); } }, 'Add')] : h('span', { class: 'mut' }, 'closed')));
        rowCache.set(k, { tr, r, sig: sigOf(p0) }); return tr;
      });
      for (const k of [...rowCache.keys()]) if (!keep.has(k)) rowCache.delete(k);
      const same = trs.length === body.children.length && trs.every((tr, i) => body.children[i] === tr);
      if (!same) put(body, ...trs);
      sumUp();
    };
    const openN = () => net.filter((p) => p.quantity).length;
    root.append(h('div', { class: 'row', style: 'margin:0 0 12px' }, countEl, closedBtn, J.modeBadge(), J.fastOn() ? h('span', { class: 'badge live', title: 'One-click trading is on' }, '⚡ one-click') : null, h('span', { class: 'grow' }),
      openN() ? [selBtn, h('button', { class: 'danger', title: 'Cancel every open order and square off every position (Shift+X)', onclick: (e) => J.exitAll(e.isTrusted) }, 'Exit all (Shift+X)')] : null,
      h('button', { title: 'Cancel every open order (positions stay)', onclick: (e) => J.cancelAll(e.isTrusted) }, 'Cancel all orders'), h('span', { class: 'mut' }, 'Total P&L'), total),
      net.length ? card(null, h('table', {}, h('thead', {}, h('tr', {}, ['', 'Product', 'Instrument', 'Qty', 'Avg.', 'LTP', 'Unrealised', 'Realised', 'P&L', 'Stop / Target', ''].map((x, k) => h('th', { class: k >= 3 && k <= 8 ? 'n' : '' }, x)))), body), h('div', { class: 'mut', style: 'font-size:11px;margin-top:6px' }, 'LTP and P&L move with live ticks. P&L includes estimated charges (STT, exchange, GST, stamp, DP). Exit cancels that symbol\'s open orders (stop-losses) first, then squares off. MIS positions are squared off by the broker near 15:20 IST.')) : card(null, h('div', { class: 'empty' }, "You don't have any positions yet. Hover a watchlist row and press B / S.")),
      !isLive() && net.length ? h('button', { onclick: async () => { if (confirm('Reset the paper account (orders, trades and positions)?')) { await call('resetPaper'); render(); } } }, 'Reset paper account') : null);
    draw(net);
    if (!initial) { countEl.textContent = 'Positions unavailable'; total.textContent = '–'; }
    let busy = false; const reload = async () => { if (busy || !navigator.onLine || S.tab !== 'positions') return; busy = true; try { const [p2, l2] = await Promise.all([safe(T.invoke('positions')), safe(T.invoke('exitLegs'))]); if (l2) legs = l2; if (p2) { const before = openN(); net = p2.net || []; if ((openN() > 0) !== (before > 0)) whenIdle(() => { if (S.tab === 'positions') render(); }); else draw(net); } } finally { busy = false; } };
    V.positions.refresh = reload; V.positions.current = () => net;
    V.positions.onTicks = () => { let any = false; for (const r of refs.values()) { const n = withTick(r.base); if (n.live && n.last_price !== r.cur.last_price) { r.cur = n; paint(r); any = true; } } if (any) sumUp(); };
    viewTimer = setInterval(reload, 5000);
  };

  V.holdings = async (root) => {
    let hold = await safe(T.invoke('holdings')); let note = null;
    if (!hold && S.ST.session.loggedIn) {
      root.append(card('Holdings', h('div', { class: 'empty' }, 'Kite holdings are unavailable. Jiv will try again automatically.')));
      return;
    }
    if (!S.ST.session.loggedIn) { const pos = await safe(T.invoke('positions')); hold = ((pos && pos.net) || []).filter((p) => p.product === 'CNC' && p.quantity > 0).map((p) => ({ ...p, close_price: null })); note = 'Paper mode: delivery (CNC) paper positions are shown as holdings. Log in to Kite to see your real demat holdings.'; }
    hold ||= [];
    const inv = hold.reduce((s, x) => s + x.quantity * x.average_price, 0); const cur = hold.reduce((s, x) => s + x.quantity * (x.last_price || x.average_price), 0); const pnl = cur - inv;
    const dayCh = hold.reduce((s, x) => s + (x.day_change != null ? x.day_change * x.quantity : 0), 0);
    root.append(h('div', { class: 'row', style: 'margin:0 0 12px' }, h('span', { class: 'strong', style: 'font-size:18px' }, `Holdings (${hold.length})`), J.modeBadge()),
      h('div', { class: 'grid g4' }, stat('Total investment', J.rupee(inv)), stat('Current value', J.rupee(cur)), stat('Total P&L', J.rupee(pnl), inv ? pct((pnl / inv) * 100) : '', cls(pnl)), stat("Day's P&L", S.ST.session.loggedIn ? J.rupee(dayCh) : '–', S.ST.session.loggedIn ? '' : 'needs Kite login', cls(dayCh))),
      card(null, table(['Instrument', 'Qty', 'Avg. cost', 'LTP', 'Cur. value', 'P&L', 'Net chg', ''], hold.map((x) => { const cv = x.quantity * (x.last_price || x.average_price); const pl = cv - x.quantity * x.average_price; return h('tr', {}, h('td', {}, x.tradingsymbol), h('td', { class: 'n' }, x.quantity), h('td', { class: 'n' }, inr(x.average_price)), h('td', { class: 'n' }, inr(x.last_price)), h('td', { class: 'n' }, inr(cv)), h('td', { class: 'n ' + cls(pl) }, inr(pl)), h('td', { class: 'n ' + cls(pl) }, x.average_price ? pct((pl / (x.quantity * x.average_price)) * 100) : '–'), h('td', {}, h('button', { class: 'link', onclick: () => openDetailBySymbol(x.tradingsymbol) }, 'Details'))); }), 'No holdings.'), note ? h('div', { class: 'mut', style: 'font-size:11px;margin-top:6px' }, note) : null));
  };

  V.scalp = async (root) => J.scalpView(root);
  V.tomorrow = async (root) => {
    // v0.12 QA round 2 (#1): never wait for the analysis here – show what is cached; the build runs in the background and
    // reports progress in the Plan tomorrow card
    if (!tomorrow) { const pk = await safe(T.invoke('tomorrow', { peek: true })); if (pk && pk.cache && pk.cache.rows) tomorrow = pk.cache; }
    const incl = h('input', { type: 'checkbox' }); const uni = sel([['smallcap250', 'Smallcap 250'], ['midcap150', 'Midcap 150']]); const status = h('span', { class: 'mut' });
    const rebuild = h('button', { class: 'pri', onclick: async () => { rebuild.disabled = true; try { await T.invoke('tomorrowBuild', { includeEod: incl.checked, universe: uni.value }); } catch (e) { status.textContent = errText(e); } finally { setTimeout(() => { rebuild.disabled = false; }, 1500); } } }, tomorrow ? 'Rebuild now' : 'Build next-day list');
    root.append(h('div', { class: 'row', style: 'margin:0 0 12px' }, h('span', { class: 'strong', style: 'font-size:18px' }, 'Plan tomorrow'), tomorrow ? h('span', { class: 'tag' }, `for ${tomorrow.forDate || 'next session'}`) : null, tomorrow ? h('span', { class: 'mut' }, `built ${tm(tomorrow.at)}`) : null, h('span', { class: 'grow' }), h('label', {}, incl, 'add top post-close scanner ideas'), uni, h('button', { onclick: () => go('study') }, 'Stock Study'), rebuild), status);
    if (J.profitPlanCard) root.append(await J.profitPlanCard());
    if (!tomorrow || !tomorrow.rows) { root.append(card(null, h('div', { class: 'empty' }, 'The next-day list is built automatically after 15:45 IST on trading days from your watchlists, holdings and positions. Click "Build next-day list" to build it now.'))); return; }
    const pick = tomorrow.nextStock;
    if (pick && pick.forDate >= new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })) {
      const stock = pick.candidate;
      root.append(card('Stock selected for ' + pick.forDate, stock
        ? stock.exchange + ' · ' + stock.symbol + ' · close ' + inr(stock.close) + ' · volume ' + stock.relativeVolume.toFixed(2) + '× its 20-session average' + (Number.isFinite(stock.recentVolume) ? ' · ' + stock.recentVolume.toFixed(2) + '× its 10-session average · close up ' + stock.changePct.toFixed(2) + '%' : '')
        : 'No stock qualified on ' + pick.session + '.'));
    }
    const c = tomorrow.cues || {};
    root.append(h('div', { class: 'grid g4' },
      stat('GIFT NIFTY', c.gift ? inr(c.gift.last) : '–', c.gift ? `${pct(c.gift.pct)} · ${c.gift.time || ''}` : 'not available', c.gift ? cls(c.gift.pct) : ''),
      stat('Expected Nifty open', c.impliedGapPct != null ? pct(c.impliedGapPct) : '–', c.nifty && c.nifty.close ? `vs close ${inr(c.nifty.close)} · premium ${pct(c.premiumPct)}` : '', cls(c.impliedGapPct)),
      stat('Bias split', `${tomorrow.counts.bullish} ▲ · ${tomorrow.counts.bearish} ▼ · ${tomorrow.counts.neutral} ●`, `${tomorrow.rows.length} symbols analysed`),
      stat('Ready trade plans', String(tomorrow.counts.plans), 'send to the pre-market planner')),
      (c.notes || []).length ? h('div', { class: 'mut', style: 'margin:-4px 0 12px;font-size:12px' }, c.notes.join(' '), ' GIFT Nifty is a futures contract – its premium includes basis.') : null);
    const lv = (a) => (a || []).filter((x) => x != null).map((x) => inr(x)).join(' / ');
    const rows = tomorrow.rows.map((r) => h('tr', {},
      h('td', {}, h('a', { onclick: () => openDetailBySymbol(r.symbol) }, h('b', {}, r.symbol)), h('div', { class: 'mut', style: 'font-size:11px' }, r.from || '')),
      h('td', {}, h('span', { class: 'bias ' + r.bias }, r.bias), r.confidence != null ? h('div', { class: 'mut', style: 'font-size:11px' }, `conf ${r.confidence}`) : null),
      h('td', { class: 'n' }, inr(r.close)), h('td', { class: 'n ' + cls(r.expectedGapPct) }, r.expectedOpen != null ? inr(r.expectedOpen) : '–', h('div', { style: 'font-size:11px' }, r.expectedGapPct != null ? pct(r.expectedGapPct) : '')),
      h('td', { class: 'n' }, `${inr(r.range.low)} – ${inr(r.range.high)}`, h('div', { class: 'mut', style: 'font-size:11px' }, `ATR ${inr(r.atr)} (${r.atrPct}%)`)),
      h('td', { class: 'n' }, r.pivots ? inr(r.pivots.P) : '–', r.pivots ? h('div', { class: 'mut', style: 'font-size:11px' }, `CPR ${r.pivots.cprWidthPct}%`) : null),
      h('td', { class: 'dn' }, lv(r.support)), h('td', { class: 'up' }, lv(r.resistance)),
      h('td', {}, r.setup && r.setup.entry ? h('div', {}, h('span', { class: r.setup.direction === 'BUY' ? 'up' : 'dn' }, `${r.setup.direction} ${r.setup.entryType} ${J.rupee(r.setup.entry)}`), h('div', { class: 'mut', style: 'font-size:11px' }, `SL ${J.rupee(r.setup.stop)} · T ${J.rupee((r.setup.targets || [])[0])} · R:R ${r.setup.rr}`)) : h('span', { class: 'mut' }, 'No actionable setup', h('div', { style: 'font-size:11px' }, 'Daily technicals: ' + (r.technical || '–')))),
      h('td', { style: 'max-width:240px;font-size:12px' }, r.eventRisk && !['none', 'unknown', 'low'].includes(r.eventRisk) ? h('span', { class: 'tag hi' }, 'event ' + r.eventRisk) : null, (r.notes || []).map((n) => h('div', { class: 'mut' }, n))),
      h('td', { style: 'white-space:nowrap' }, h('button', { class: 'pri', disabled: !r.plan, title: r.plan ? 'Create a draft plan in the Pre-market Planner' : 'No actionable setup', onclick: async (e) => { const b = e.currentTarget; await call('planCreate', { ...r.plan, source: 'Tomorrow ' + (tomorrow.forDate || '') }, `Draft plan created for ${r.symbol} – review & arm it in Planner.`); b.textContent = '✓ In Planner'; b.disabled = true; } }, '→ Planner'), h('button', { onclick: async () => { const l = (await safe(T.invoke('search', { q: r.symbol }))) || []; S.selected = l.find((x) => x.tradingsymbol === r.symbol) || S.selected; go('chart'); } }, 'Chart'))));
    root.append(card(['Next-day watchlist', h('span', { class: 'grow' }), h('span', { class: 'advice' }, tomorrow.label + ' A bias is a probability tilt, not a forecast.')], h('table', {}, h('thead', {}, h('tr', {}, ['Symbol', 'Bias', 'Close', 'Exp. open', 'Exp. range (±1 ATR)', 'Pivot', 'Support S1/S2', 'Resistance R1/R2', 'Trade plan', 'Notes', ''].map((x, k) => h('th', { class: k >= 2 && k <= 5 ? 'n' : '' }, x)))), h('tbody', {}, rows))),
      h('div', { class: 'grid g2' }, card('Event calendar (results, board meetings, dividends…)', table(['Symbol', 'Event', 'Date', 'In'], (tomorrow.calendar || []).map((e) => h('tr', {}, h('td', {}, e.symbol), h('td', {}, e.title), h('td', {}, e.date || ''), h('td', {}, e.daysAway != null ? e.daysAway + ' d' : ''))), 'No corporate events found for these symbols (demo symbols have none).')),
        card('How to use it', h('ul', {}, h('li', {}, 'After 15:45 IST the list is rebuilt automatically; GIFT Nifty is re-read for the overnight cue.'), h('li', {}, 'Send a plan to the Planner, run Pre-check, then Arm it before 09:00 (AMO) or let it fire on the first tick (local).'), h('li', {}, 'Narrow CPR suggests a trending day; wide CPR a range day. Wait 5–15 min after a big gap.'), h('li', { class: 'warn' }, 'A fill is NOT guaranteed and nothing is ordered until you arm a plan. All safety limits apply.')), (tomorrow.skipped || []).length ? h('div', { class: 'mut' }, 'Skipped: ' + tomorrow.skipped.map((s) => `${s.symbol} (${s.reason})`).join(', ')) : null, (tomorrow.warn || []).length ? h('div', { class: 'warn' }, tomorrow.warn.join(' · ')) : null)));
  };

  // ---------- render loop ----------
  let rendering = null; let renderAgain = false;
  /** One render at a time: a render requested while one is running is coalesced into one more pass afterwards. */
  // v0.12 QA round 2 (#1): a slow view never blocks another tab. Re-renders of the SAME tab still coalesce; switching tabs
  // starts the new view at once and the old one finishes into a detached container (its output is dropped).
  let renderingTab = null; let renderSeq = 0;
  function render() {
    if (rendering && renderingTab === S.tab) { renderAgain = true; return rendering; }
    const myTab = S.tab; renderingTab = myTab;
    const run = (async () => { try { do { renderAgain = false; await render1(); } while (renderAgain && S.tab === myTab); } finally { if (rendering === run) { rendering = null; renderingTab = null; } } })();
    rendering = run; return run;
  }
  let lastView = null; let enterT = 0;
  const skeleton = () => h('div', { class: 'skel-view', 'aria-hidden': 'true' }, h('div', { class: 'sk h' }), h('div', { class: 'row3' }, [1, 2, 3, 4].map(() => h('div', { class: 'sk skc' }))), h('div', { class: 'sk w80' }), h('div', { class: 'sk w60' }), h('div', { class: 'sk w80' }), h('div', { class: 'sk w60' }));
  async function render1() {
    const seq = ++renderSeq; const tab = S.tab; const view = $('#view'); view.dataset.view = tab; clearInterval(viewTimer); viewTimer = null; destroyCharts();
    for (const k of Object.keys(V)) if (V[k] && typeof V[k] === 'function') { V[k].onTicks = null; V[k].onClock = null; V[k].onSelect = null; V[k].onOrder = null; V[k].onPlan = null; V[k].refresh = null; V[k].current = null; }
    // v0.12: a skeleton instead of a blank flash (only visible if the view takes >120 ms) and a short fade on tab change
    const entering = lastView !== S.tab; lastView = S.tab;
    // v0.13 QA round 2: Quick scalp keeps its form for the whole session. A background re-render while a field of it is focused must not
    // detach it (a detached field loses focus → keys fall to <body>): reuse the mounted host instead of swapping in a fresh one.
    const focusSnap = window.JGuard.captureFocus(view, document);
    const keepRoot = tab === 'scalp' && !entering && focusSnap ? view.querySelector(':scope > .vhost') : null;
    const root = keepRoot || h('div', { class: 'vhost' }); if (!keepRoot) { const ap = root.append.bind(root); root.append = (...k) => { if (seq === renderSeq) { const sk = view.querySelector(':scope > .skel-view'); if (sk) sk.remove(); } ap(...k); }; }
    if (!keepRoot) { put(view, skeleton(), root); view.scrollTop = 0; }
    if (entering) { view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter'); clearTimeout(enterT); enterT = setTimeout(() => view.classList.remove('enter'), 260); }
    if (S.ST && !S.ST.disclaimerAccepted && S.tab !== 'about') { root.append(h('div', { class: 'disclaimer' }, S.ST.disclaimer), h('button', { class: 'pri', onclick: async () => { await call('acceptDisclaimer'); await refresh(); render(); } }, 'I understand and accept')); return; }
    try { await V[tab](root); } catch (e) { root.append(h('div', { class: 'dn' }, errText(e))); }
    if (seq !== renderSeq) { if (S.tab === tab) render(); return; } // stale: the user moved on (its handlers may be stale → re-render if back here)
    { const sk = view.querySelector(':scope > .skel-view'); if (sk) sk.remove(); }
    window.JGuard.restoreFocus(focusSnap, document); // belt and braces: same field, still mounted, focus fell to <body>
    markInteractive();
  }
  // v0.12 QA round 2 (#1): time-to-interactive after login = login seen → the next view fully rendered and painted (logged in QA builds)
  let loginT0 = null; let wasLoggedIn = null;
  function noteSession(sess) { const li = !!(sess && sess.loggedIn); if (wasLoggedIn === false && li) { loginT0 = performance.now(); whenIdle(() => render()); } wasLoggedIn = li; }
  function markInteractive() { if (loginT0 == null) return; const t0 = loginT0; loginT0 = null; requestAnimationFrame(() => setTimeout(() => { const ms = performance.now() - t0; J.lastTti = Math.round(ms); T.invoke('qaMark', { name: 'time-to-interactive after login', ms }).catch(() => {}); }, 0)); }
  async function refresh() { S.ST = await T.invoke('state'); renderHeader(); noteSession(S.ST.session); return S.ST; }
  Object.assign(J, { render, refresh, go });

  // ---------- events from main (ticks are already coalesced to ≤5/s in main; DOM work batched per frame) ----------
  const dirty = new Set();
  T.on('trd:ticks', (arr) => { for (const t of arr) { S.ticks.set(t.instrument_token, t); dirty.add(t.instrument_token); } onFrame('ticks', () => { updateWlTicks(dirty); dirty.clear(); const v = V[S.tab]; if (v && v.onTicks) v.onTicks(); updateDetail(); }); });
  // v0.12 QA (#9): redraw the watchlist whenever its content changes (e.g. instruments / QA seed arriving after connect) –
  // it used to redraw only the first time, so new rows showed up only on the next unrelated redraw (1–2 min).
  const wlSig = (st) => JSON.stringify(((st && st.watchlists) || []).map((w) => [w.name, (w.items || []).map((i) => i.instrument_token)]));
  T.on('trd:state', (s) => { const before = wlSig(S.ST); const wasReady = S.ST && S.ST.ready; S.ST = s; renderHeader(); noteSession(s.session); if (wlSig(s) !== before) { renderWlTabs(); drawWl(); if (!S.selected) S.selected = wlItems()[0] || null; }
    if (wasReady && s.ready && wasReady.seedPending && !s.ready.seedPending && ['dash', 'positions'].includes(S.tab)) whenIdle(() => render()); });
  T.on('trd:clock', (c) => { if (!S.ST) return; Object.assign(S.ST, { market: c.market, guard: c.guard, session: c.session, latency: c.latency, clock: c.clock || S.ST.clock }); renderHeader(); noteSession(c.session); const v = V[S.tab]; if (v && v.onClock) v.onClock(c); });
  const aiWorkText = h('span');
  const aiWorkLine = h('progress', { 'aria-label': 'AI work in progress', style: 'width:68px' });
  const aiWork = h('span', { class: 'pill', role: 'status', hidden: true }, aiWorkText, ' ', aiWorkLine);
  $('#status').prepend(aiWork);
  T.on('trd:aiActivity', (tasks) => {
    const trade = tasks.filter((task) => task.feature === 'trade');
    aiWork.hidden = !trade.length;
    aiWorkText.textContent = trade.length ? `AI · ${[...new Set(trade.map((task) => task.provider || 'Choosing provider'))].join(', ')} (${trade.length})` : '';
  });
  T.on('trd:aiSwitch', (n) => { if (n && n.text) toast('🔁 ' + n.text); refreshAi(); });
  T.on('trd:ticker', (s) => {
    if (!S.ST) return;
    const wasConnected = S.ST.ticker.state === 'connected';
    S.ST.ticker = s; renderHeader();
    if (s.state === 'connected' && !wasConnected) syncMarket(true);
  });
  T.on('trd:latency', (l) => { if (l && l.total != null) $('#lat').textContent = `last tick→order ${l.total} ms`; });
  T.on('trd:alert', (a) => toast(`${a.title}: ${a.body}`, a.urgent ? 'urgent' : ''));
  T.on('trd:notice', (n) => toast(n.text || n.message || JSON.stringify(n), n.level === 'error' ? 'err' : ''));
  T.on('trd:proposal', (p) => { pendingProposals++; renderTabs(); toast(`New trade proposal: ${p.side} ${p.qty} ${p.tradingsymbol} – review in More ▸ AI Proposals.`); });
  T.on('trd:news', (n) => toast(`${n.symbol}: ${n.item.title}`));
  T.on('trd:tomorrow', (t) => { const first = !tomorrow; tomorrow = t; renderTabs(); if (first) toast(`Tomorrow's list is ready (${t.rows.length} symbols, ${t.counts.plans} plans).`); if (S.tab === 'tomorrow' && !isTypingTarget(document.activeElement)) render(); });
  for (const ch of ['trd:rule', 'trd:plan']) T.on(ch, (data) => { if (ch === 'trd:plan' && S.tab === 'planner' && V.planner.onPlan) { V.planner.onPlan(data); return; } if (['rules', 'planner'].includes(S.tab) && !hasModal() && !isTypingTarget(document.activeElement)) render(); });
  // v0.11 QA (#7): background re-renders wait until the pointer is idle – a view rebuilt between mousedown and mouseup
  // swallows that click (e.g. the second Cancel right after the first).
  let ptrDown = false; let ptrAt = 0;
  document.addEventListener('pointerdown', () => { ptrDown = true; ptrAt = performance.now(); }, true);
  document.addEventListener('pointerup', () => { ptrDown = false; ptrAt = performance.now(); }, true);
  function whenIdle(fn, gap = 350) { const tryRun = () => { const wait = ptrDown ? gap : ptrAt + gap - performance.now(); if (wait > 0) setTimeout(tryRun, Math.min(wait, gap)); else fn(); }; tryRun(); }
  J.whenIdle = whenIdle;
  { let rt = 0; T.on('trd:order', (u) => {
    if (S.tab === 'positions' && V.positions.refresh) { clearTimeout(rt); rt = setTimeout(() => V.positions.refresh(), 60); return; }
    if (S.tab === 'dash') { clearTimeout(rt); rt = setTimeout(() => whenIdle(() => { if (S.tab === 'dash' && !hasModal() && !isTypingTarget(document.activeElement)) render(); }), 300); return; } // qty/avg changed → redraw dashboard
    if (S.tab !== 'orders' || hasModal() || document.activeElement.matches('input,select')) return;
    const what = V.orders.onOrder ? V.orders.onOrder(u || {}) : 'new'; if (what !== 'none') { clearTimeout(rt); rt = setTimeout(() => whenIdle(() => { if (S.tab === 'orders') render(); }), what === 'move' ? 250 : 0); }
  }); }

  // ---------- keyboard ----------
  // v0.13 QA round 2: one gate for every hotkey (J.hotkeyOK). It looks at the key target AND document.activeElement, ignores IME
  // composition, and stays shut for 1.5 s after the last keystroke typed into a field with no click since – a field that lost focus
  // mid-typing (view rebuilt) would otherwise let the next 'S' / 'B' of a symbol open a ticket.
  const hotGuard = window.JGuard.createHotkeyGuard();
  J.hotkeyOK = (e) => hotGuard.allow(e, document.activeElement);
  document.addEventListener('keydown', (e) => hotGuard.note(e), true);
  document.addEventListener('pointerdown', () => hotGuard.pointer(), true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (closeModal() || closeDrawer()) e.preventDefault(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || hasModal() || e.target.closest?.('.ask-panel, .ask-launch') || !J.hotkeyOK(e)) return;
    const k = e.key.toLowerCase();
    if (k === 'b' || k === 's') { const it = S.selected || wlItems()[Math.max(0, wlSel)]; if (it) { e.preventDefault(); openOrder(it, k === 'b' ? 'BUY' : 'SELL'); } }
    else if (e.key === 'x' && !e.shiftKey && S.tab === 'positions') { e.preventDefault(); J.exitSelected(e.isTrusted); }
    else if (e.key === 'x' && !e.shiftKey && S.tab === 'scalp') { e.preventDefault(); J.scalpExit(e.isTrusted); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); selectRow((wlSel < 0 ? -1 : wlSel) + (e.key === 'ArrowDown' ? 1 : -1), true); }
    else if (e.key === 'Enter' && S.selected) openDetail(S.selected);
    else if (e.key === '/') { e.preventDefault(); sInp.focus(); }
    else if (/^[1-9]$/.test(e.key) && wls()[Number(e.key) - 1]) { wlIdx = Number(e.key) - 1; wlSel = -1; renderWlTabs(); drawWl(); }
  });

  // ---------- boot ----------
  { const v = $('#view'); const ap = v.append.bind(v); v.append = (...k) => { const sk = v.querySelector(':scope > .skel-view'); if (sk) sk.remove(); ap(...k.flat(9).filter((x) => x != null && x !== false)); }; }
  { let rt = 0; let wasNarrow = window.innerWidth < 1600; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { const n = window.innerWidth < 1600; if (n !== wasNarrow) { wasNarrow = n; renderTabs(); } }, 150); }); }
  renderTabs(); $('#tabs').addEventListener('wheel', (e) => { if (e.deltaY) { e.currentTarget.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
  refresh().then(async (st) => {
    applyTheme(st.theme); renderWlTabs(); drawWl(); if (!S.selected) S.selected = wlItems()[0] || null; wlSel = S.selected ? wlItems().indexOf(S.selected) : -1; drawWl();
    if (st.tomorrowAt) tomorrow = await safe(T.invoke('tomorrow', {})); renderTabs(); render(); syncMarket(true);
  });
  // Reuse the current view reads while keeping network requests and redraws outside active input.
  const syncLabel = h('span', { class: 'pill', role: 'status', hidden: true });
  $('#tick').after(syncLabel);
  let syncInFlight = false; let syncAgain = false; let lastSync = 0;
  const setSync = (label) => { syncLabel.hidden = !label; setT(syncLabel, label); };
  async function syncMarket(reconnect = false) {
    if (!S.ST) return;
    if (!navigator.onLine) { setSync('Offline · saved data'); return; }
    if (syncInFlight) { syncAgain ||= reconnect; return; }
    if (!reconnect && (document.hidden || Date.now() - lastSync < 55000)) return;
    syncInFlight = true; lastSync = Date.now();
    try {
      const result = await T.invoke('marketRefresh').catch(() => ({ status: 'unavailable', quotes: [] }));
      if (!navigator.onLine) return;
      const editing = () => hasModal() || !drawer.hidden || isTypingTarget(document.activeElement) || document.activeElement.matches('select');
      if (result.status === 'login' || result.status === 'idle') setSync('');
      else if (result.status === 'updated') setSync('Quotes ' + tm(result.quotes.at(-1).fetchedAt));
      else if (result.status === 'partial') setSync('Some quotes delayed');
      else setSync('Quotes unavailable');
      const watchTokens = new Set(wls().flatMap((w) => w.items.map((i) => i.instrument_token)));
      for (const token of watchQuotes.keys()) if (!watchTokens.has(token)) watchQuotes.delete(token);
      for (const quote of result.quotes) if (watchTokens.has(quote.instrument_token)) watchQuotes.set(quote.instrument_token, quote);
      updateWlTicks(watchTokens);
      if (reconnect) loadCues();
      if (S.tab === 'positions' && V.positions.refresh) { V.positions.refresh(); return; }
      const redraw = ['dash', 'holdings'].includes(S.tab) || (reconnect && ['orders', 'chart'].includes(S.tab));
      if (redraw && !editing()) {
        const tab = S.tab;
        whenIdle(() => { if (S.tab === tab && !editing() && navigator.onLine) render(); });
      }
    } finally {
      syncInFlight = false;
      if (syncAgain) { syncAgain = false; syncMarket(true); }
    }
  }
  window.addEventListener('online', () => syncMarket(true));
  window.addEventListener('offline', () => setSync('Offline · saved data'));
  window.addEventListener('focus', () => syncMarket());
  setInterval(syncMarket, 60000);
  setInterval(() => { if (navigator.onLine) loadCues(); }, 3 * 60e3);
})();
