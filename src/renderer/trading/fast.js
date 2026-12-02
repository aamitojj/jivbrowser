'use strict';
/* Jiv Trade v0.11 – fast trading: order blotter (optimistic pending → placed in N ms → filled / rejected),
   one-click Exit for selected positions, Cancel All, the Fast-trading settings card and the warm-socket pill.
   Loaded after pro.js, before trading.js. Talks to main only via window.trd; every order still goes through
   main's RiskGuard; one-click is opt-in per session and LIVE confirms in main unless it is on. */
(function () {
  const J = window.J; const { T, h, card, toast, call, safe, S, V, openModal, closeModal, errText } = J;
  const isLive = () => J.isLive();
  const fastOn = () => !!(S.ST && S.ST.fast && S.ST.fast.oneClick);

  // ---------- blotter ----------
  const box = h('div', { id: 'blotter', class: 'blotter', hidden: true, 'aria-live': 'polite' });
  document.body.append(box);
  const rows = []; const byId = new Map();
  const fmt = (n) => (n == null ? '' : `${Math.round(n)} ms`);
  function prune() { while (rows.length > 6) { const r = rows.shift(); r.el.remove(); if (r.id) byId.delete(r.id); } box.hidden = !rows.length; }
  function add({ side, qty, sym, type = '', live = false }) {
    const st = h('span', { class: 'st pend' }, 'sending…'); const msg = h('div', { class: 'msg' });
    const el = h('div', { class: 'brow ' + (side === 'SELL' ? 'sell' : 'buy') }, h('div', { class: 'l1' }, h('b', {}, side), ` ${qty} ${sym}`, h('span', { class: 'mut' }, ` ${type}${live ? ' · LIVE' : ' · paper'}`), st), msg,
      h('button', { class: 'x', title: 'Dismiss', onclick: () => drop(r) }, '×'));
    const r = { el, st, msg, id: null, t0: performance.now(), done: false };
    const fin = (cls, text, sub) => { st.className = 'st ' + cls; st.textContent = text; if (sub != null) msg.textContent = sub; if (['ok', 'bad', 'cx'].includes(cls)) { r.done = true; setTimeout(() => drop(r), cls === 'bad' ? 30000 : 15000); } };
    r.placed = (id, ms) => { r.id = id ? String(id) : null; if (r.id) byId.set(r.id, r); if (!r.done) fin('sent', `placed in ${fmt(ms)}`); const early = r.id && pendingUpd.get(r.id); if (early) { pendingUpd.delete(r.id); upd(early); } };
    r.fail = (why) => fin('bad', 'not sent', why);
    r.update = (u) => {
      if (u.status === 'COMPLETE') fin('ok', `filled${u.average_price ? ' @ ' + J.rupee(u.average_price) : ''}`, `${fmt(performance.now() - r.t0)} from click`);
      else if (u.status === 'REJECTED') fin('bad', 'rejected', u.plain || u.status_message || '');
      else if (u.status === 'CANCELLED') fin('cx', 'cancelled');
      else if (!r.done) fin('sent', String(u.status || '').toLowerCase().replace(/_/g, ' ') || 'open');
    };
    rows.push(r); box.append(el); prune(); return r;
  }
  function drop(r) { const i = rows.indexOf(r); if (i >= 0) rows.splice(i, 1); r.el.remove(); if (r.id) byId.delete(r.id); box.hidden = !rows.length; }
  const pendingUpd = new Map(); // updates that arrive before the ack (fast fills)
  function upd(u) { const r = byId.get(String(u.order_id)); if (r) r.update(u); else { pendingUpd.set(String(u.order_id), u); if (pendingUpd.size > 50) pendingUpd.delete(pendingUpd.keys().next().value); } }
  T.on('trd:order', (u) => { if (u && u.order_id) upd(u); });
  J.blotter = { add, rows };

  // ---------- exits ----------
  const posKey = (p) => `${p.exchange || 'NSE'}:${p.tradingsymbol}:${p.product}`;
  S.posSel = S.posSel || new Set();
  async function exitPositions(list, isTrusted) {
    list = (list || []).filter((p) => Number(p.quantity)); if (!list.length) { toast('Tick a position (or hover its row) first, then press X.', 'err'); return; }
    const go = async (trusted) => {
      const c0 = performance.now(); const brs = new Map(list.map((p) => [p.tradingsymbol, add({ side: p.quantity > 0 ? 'SELL' : 'BUY', qty: Math.abs(p.quantity), sym: p.tradingsymbol, type: 'EXIT', live: isLive() })]));
      try {
        const r = await T.invoke('exitPositions', { list: list.map((p) => ({ exchange: p.exchange || 'NSE', tradingsymbol: p.tradingsymbol, product: p.product })), isTrusted: trusted });
        const ms = Math.round(performance.now() - c0); const ok = r.exits.filter((x) => x.ok).length;
        for (const x of r.exits) { const b = brs.get(x.symbol); if (b) { if (x.ok) b.placed(x.order_id, x.ms); else b.fail(x.plain || x.reason); brs.delete(x.symbol); } }
        for (const b of brs.values()) b.fail(r.note || 'No open position.');
        toast(`Exit: ${ok}/${r.exits.length} sent in ${ms} ms${r.cancelled.length ? ` · ${r.cancelled.filter((c) => c.ok).length} open order(s) cancelled first` : ''}${r.exits.some((x) => !x.ok) ? ' – SOME FAILED, check Positions' : ''}`, r.exits.some((x) => !x.ok) ? 'urgent' : '');
        for (const w of r.warn || []) toast(w, 'urgent');
        for (const p of list) S.posSel.delete(posKey(p)); if (V.positions.refresh) V.positions.refresh();
      } catch (e) { const m = errText(e); for (const b of brs.values()) b.fail(m); if (!/^Cancelled\.?$/.test(m)) toast(m, 'err'); }
    };
    if (fastOn() || isLive()) return go(isTrusted); // LIVE: main shows the native confirmation unless one-click is on
    const how = S.ST && S.ST.fast && S.ST.fast.exitHow === 'limit' ? `with a LIMIT ${S.ST.fast.exitLimitPct}% through the last price` : 'at MARKET (market protection on)';
    const btn = h('button', { class: 'kill', onclick: (e) => { closeModal(); go(e.isTrusted); } }, list.length === 1 ? `Exit ${list[0].tradingsymbol}` : `Exit ${list.length} positions`);
    openModal(h('div', { class: 'modal', style: 'width:460px' }, h('h3', {}, 'Exit (paper)'),
      h('ul', {}, list.slice(0, 12).map((p) => h('li', {}, `${p.quantity > 0 ? 'SELL' : 'BUY'} ${Math.abs(p.quantity)} ${p.tradingsymbol} (${p.product}) ${how}`))),
      h('div', { class: 'mut' }, 'Open orders on these symbols (e.g. stop-losses) are cancelled first so they cannot fire after the exit. Enter = Exit. Turn on one-click trading in Settings ▸ Fast trading to skip this window.'),
      h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Cancel'), btn)));
    setTimeout(() => btn.focus(), 0);
  }
  J.exitPositions = exitPositions;
  J.exitSelected = (isTrusted) => { const list = (V.positions.current ? V.positions.current() : []).filter((p) => S.posSel.has(posKey(p)) || (!S.posSel.size && S.posHover === posKey(p))); return exitPositions(list, isTrusted); };
  J.posKey = posKey;

  async function cancelAll(isTrusted) {
    const go = async (trusted) => { const c0 = performance.now(); try { const r = await T.invoke('cancelAll', { isTrusted: trusted }); const ms = Math.round(performance.now() - c0); const ok = r.cancelled.filter((c) => c.ok).length; toast(`Cancel All: ${ok}/${r.cancelled.length} cancelled in ${ms} ms${r.cancelled.some((c) => !c.ok) ? ' – some failed (already filled?)' : ''}`, r.cancelled.some((c) => !c.ok) ? 'urgent' : ''); J.render(); } catch (e) { const m = errText(e); if (!/^Cancelled\.?$/.test(m)) toast(m, 'err'); } };
    if (fastOn() || isLive()) return go(isTrusted);
    const btn = h('button', { class: 'kill', onclick: (e) => { closeModal(); go(e.isTrusted); } }, 'Cancel all orders');
    openModal(h('div', { class: 'modal', style: 'width:420px' }, h('h3', {}, 'Cancel all open orders (paper)?'), h('p', {}, 'Every open and trigger-pending order, including stop-losses, is cancelled. Positions stay open.'), h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Keep'), btn)));
    setTimeout(() => btn.focus(), 0);
  }
  J.cancelAll = cancelAll;

  /** inline modify: price / trigger / qty */
  function modifyOrder(o) {
    const n = (v) => h('input', { type: 'number', step: 'any', value: v == null ? '' : v, style: 'width:110px' });
    const tk = Number(o.tick_size) || 0.05; const px = J.priceInput(o.price || '', tk, 110); const tg = J.priceInput(o.trigger_price || '', tk, 110); const q = n(o.quantity); const isSl = ['SL', 'SL-M'].includes(o.order_type); const hasPx = ['LIMIT', 'SL'].includes(o.order_type);
    const save = async (e) => {
      const patch = {}; if (hasPx && px.value !== '' && Number(px.value) !== Number(o.price)) patch.price = Number(px.value); if (isSl && tg.value !== '' && Number(tg.value) !== Number(o.trigger_price)) patch.trigger_price = Number(tg.value); if (Number(q.value) !== Number(o.quantity)) patch.quantity = Number(q.value);
      if (!Object.keys(patch).length) { closeModal(); return; }
      const c0 = performance.now(); try { await T.invoke('modifyOrder', { id: o.order_id, variety: o.variety, patch, isTrusted: e.isTrusted }); closeModal(); toast(`Modified ${o.tradingsymbol} in ${Math.round(performance.now() - c0)} ms`); J.render(); } catch (er) { const m = errText(er); if (!/^Cancelled\.?$/.test(m)) toast(m, 'err'); }
    };
    const btn = h('button', { class: 'pri', onclick: save }, 'Modify');
    const m = h('div', { class: 'modal', style: 'width:420px' }, h('h3', {}, `Modify ${o.transaction_type} ${o.tradingsymbol} (${o.order_type})`),
      h('div', { class: 'row' }, hasPx ? h('label', {}, 'Price', px) : null, isSl ? h('label', {}, 'Trigger', tg) : null, h('label', {}, 'Qty', q)),
      h('div', { class: 'mut' }, 'Kite allows 25 modifications per order. Enter = Modify.'), h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Cancel'), btn));
    m.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); save(e); } });
    openModal(m); setTimeout(() => { (hasPx ? px : isSl ? tg : q).focus(); }, 0);
  }
  J.modifyOrder = modifyOrder;

  // ---------- open queue card (Orders tab) ----------
  // v0.11 QA (#5): the card redraws itself from every trd:queue push (add / remove / fire) – table when there are rows,
  // the empty note when there are none (no orphan header row) – and there is ONE listener for the whole session.
  let qLive = null;
  T.on('trd:queue', (l) => { if (qLive && document.body.contains(qLive.c)) qLive.set(l); });
  // queued plans change on order / plan events → refresh the panel's plan rows (one listener)
  T.on('trd:order', async () => { if (!qLive || !document.body.contains(qLive.c)) return; const q2 = await safe(T.invoke('queueList')); if (q2 && qLive) qLive.set(q2); });
  J.queueCard = async () => {
    const q = (await safe(T.invoke('queueList'))) || { list: [] }; const holder = h('div', { class: 'qbody' });
    const cd = (at) => { const ms = at - (Date.now() + (q.clockOffset || 0)); if (ms <= 0) return 'now'; const s = Math.floor(ms / 1000); const hh = Math.floor(s / 3600); const mm = Math.floor((s % 3600) / 60); return `${hh ? hh + 'h ' : ''}${mm}m ${s % 60}s`; };
    const row = (x) => h('tr', { 'data-qid': x.id }, h('td', {}, new Date(x.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })), h('td', {}, x.label), h('td', {}, x.order.order_type + (x.order.price ? ' @ ₹' + x.order.price : '')), h('td', {}, h('span', { class: 'tag ' + (x.mode === 'live' ? 'hi' : 'off') }, x.mode.toUpperCase())),
      h('td', {}, h('span', { class: 'tag ' + (x.outcome ? (x.outcome.kind === 'pos' ? 'pos' : x.outcome.kind === 'neg' ? 'neg' : '') : x.state === 'sent' ? 'pos' : ['failed', 'expired'].includes(x.state) ? 'neg' : '') }, x.outcome ? x.outcome.text : x.state), x.outcome && x.ackMs != null ? h('span', { class: 'mut' }, ` sent +${x.ackMs} ms after open`) : null, !x.outcome && x.ackMs != null ? h('span', { class: 'mut' }, ` +${x.ackMs} ms after open`) : null, x.log && x.log.length ? h('div', { class: 'mut', style: 'font-size:11px' }, x.log[x.log.length - 1]) : null, x.result && x.result.plain ? h('div', { class: 'mut', style: 'font-size:11px' }, x.result.plain) : null),
      h('td', { class: 'n cd', 'data-at': x.at }, ['queued', 'retrying'].includes(x.state) ? cd(x.at) : ''),
      h('td', {}, ['queued', 'retrying'].includes(x.state) ? h('button', { onclick: async (e) => { e.currentTarget.disabled = true; try { set(await T.invoke('queueRemove', { id: x.id })); } catch (er) { e.currentTarget.disabled = false; toast(errText(er), 'err'); } } }, 'Remove') : null));
    // v0.12 final QA (#1): queued bracket plans (Jiv's 09:15 queue and AMO entries) are listed here too – never "Nothing queued" while one waits
    const planRow = (x) => h('tr', { class: 'qplan', 'data-plan': x.id }, h('td', {}, x.at ? new Date(x.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) : '–'),
      h('td', {}, `Plan · ${x.side} ${x.qty} ${x.symbol} ${x.product}`, h('div', { class: 'mut', style: 'font-size:11px' }, `SL ${J.rupee(x.stop)} · target ${J.rupee(x.target)} – placed after the entry fills`)),
      h('td', {}, J.entryText(x.entry, x.side)), h('td', {}, h('span', { class: 'tag ' + (S.ST && S.ST.mode === 'live' ? 'hi' : 'off') }, x.kind === 'amo' ? 'AMO' : 'JIV')),
      h('td', {}, h('span', { class: 'tag ost wait' }, x.state), h('div', { class: 'mut', style: 'font-size:11px' }, x.how)), h('td', { class: 'n cd', 'data-at': x.at || '' }, x.at ? cd(x.at) : ''),
      h('td', {}, h('button', { title: 'Cancel this plan (and its AMO entry, if any)', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await T.invoke('planCancel', { id: x.id }); q.plans = q.plans.filter((y) => y.id !== x.id); set(q.list); J.render(); } catch (er) { b.disabled = false; toast(errText(er), 'err'); } } }, 'Cancel')));
    function set(list) {
      if (list && !Array.isArray(list) && Array.isArray(list.plans)) q.plans = list.plans;
      q.list = Array.isArray(list) ? list : (list && list.list) || []; const plans = q.plans || []; const n = q.list.length + plans.length;
      holder.replaceChildren(n ? h('table', {}, h('thead', {}, h('tr', {}, ['Fires at', 'Order', 'Type', 'Mode', 'State', 'In', ''].map((x) => h('th', {}, x)))), h('tbody', {}, [...plans.map(planRow), ...q.list.map(row)]))
        : h('div', { class: 'empty' }, 'Nothing queued. Outside market hours the order window shows "⏰ Queue for 09:15"; Plan tomorrow rows have "⏰ Queue for 09:15".'));
      if (c.badge) c.badge.textContent = n ? ` (${n})` : '';
    }
    const off = q.clockOffset == null ? 'clock not checked yet' : `PC clock ${q.clockOffset >= 0 ? 'behind' : 'ahead'} internet time by ${Math.abs(q.clockOffset)} ms (${q.clockSource}) – corrected`;
    const badge = h('span', { class: 'qn' });
    const c = card(['Open queue', badge, ' – fires at 09:15:00.000 IST', h('span', { class: 'mut', style: 'font-weight:400;font-size:12px;margin-left:8px' }, off)], holder,
      h('div', { class: 'mut', style: 'font-size:11px;margin-top:6px' }, 'Jiv must be running (PC awake). A queued order fires only in the mode it was queued in. Retries (max 3) happen only when Zerodha clearly did not take the order (rate limit / market not open yet); after a timeout Jiv first looks the order up by its tag, so it is never sent twice.'));
    c.badge = badge; c.id = 'openQueue'; set(q.list);
    c.tick = () => { for (const el of c.querySelectorAll('.cd[data-at]')) if (el.textContent) el.textContent = cd(Number(el.dataset.at)); };
    qLive = { c, set };
    return c;
  };

  // ---------- footer: warm sockets + one-click badge ----------
  const warmPill = h('span', { id: 'warm', class: 'pill', title: 'Connection to Zerodha kept open (TLS keep-alive) so an order does not pay the handshake' }, '');
  const ocBadge = h('span', { id: 'oneClickBadge', class: 'badge live', hidden: true, title: 'One-click trading is ON for this session (no confirmation dialogs). Turn off in Settings ▸ Fast trading.' }, '⚡ ONE-CLICK');
  const foot = document.querySelector('#status'); if (foot) { const lat = document.querySelector('#lat'); foot.insertBefore(warmPill, lat ? lat.nextSibling : null); }
  const top = document.querySelector('#modePill'); if (top && top.parentNode) top.parentNode.insertBefore(ocBadge, top.nextSibling);
  T.on('trd:warm', (w) => { if (w && w.ms != null) { warmPill.textContent = `⚡ warm ${w.sockets || 0} · ${Math.round(w.ms)} ms`; warmPill.className = 'pill ok'; } });
  T.on('trd:state', (s) => { ocBadge.hidden = !(s && s.fast && s.fast.oneClick); });

  // ---------- Settings ▸ Fast trading ----------
  const prevSettings = V.settings;
  V.settings = async (root) => {
    await prevSettings(root);
    const f = await safe(T.invoke('fastStatus')); if (!f) return;
    const oc = h('input', { type: 'checkbox', checked: f.oneClick });
    oc.addEventListener('change', async (e) => { try { await T.invoke('fastPrefs', { oneClick: oc.checked, isTrusted: e.isTrusted }); toast(oc.checked ? '⚡ One-click trading ON for this session' : 'One-click trading OFF – confirmations are back'); J.refresh(); } catch (er) { oc.checked = !oc.checked; const m = errText(er); if (!/^Cancelled\.?$/.test(m)) toast(m, 'err'); } });
    const how = h('select', {}, h('option', { value: 'market', selected: f.exitHow === 'market' }, 'MARKET with market protection'), h('option', { value: 'limit', selected: f.exitHow === 'limit' }, 'LIMIT through the last price'));
    const lp = h('input', { type: 'number', step: '0.05', min: '0.05', max: '5', value: f.exitLimitPct, style: 'width:70px' });
    const xo = h('input', { type: 'number', step: '1', min: '1', max: String(f.hardOps), value: f.exitMaxOps, style: 'width:60px' });
    const d = f.desk || {};
    const grid = root.querySelector('.grid') || root;
    grid.prepend(card('⚡ Fast trading',
      h('label', { class: 'row' }, oc, h('b', {}, 'One-click trading'), h('span', { class: 'mut' }, '(off by default · this session only · B/S + Enter, X, Shift+X and Exit buttons act without a confirmation dialog)')),
      h('div', { class: 'row' }, h('label', {}, 'Exit as ', how), h('label', {}, 'limit % ', lp), h('label', { title: 'Exits and cancels are protective, so they may go faster than new entries (max orders/sec). Hard cap 8/s, under Kite/SEBI 10/s.' }, 'Exit/cancel speed ', xo, ' orders/sec'),
        h('button', { class: 'pri', onclick: async () => { await call('fastPrefs', { exitHow: how.value, exitLimitPct: Number(lp.value), exitMaxOps: Number(xo.value) }, 'Saved'); } }, 'Save')),
      h('div', { class: 'mut' }, `Connection: ${f.loggedIn ? `${d.warmSockets || 0} warm socket(s) to Zerodha, ${d.connects || 0} TLS connection(s) opened so far` : 'not logged in to Kite'}${f.mock ? ' · MOCK Kite (local test server)' : ''} · order gate ${d.gate ? `${d.gate.lastSec}/${d.gate.perSec} in the last second` : '–'} · clock ${f.clockOffset == null ? 'not checked' : `offset ${f.clockOffset} ms (${f.clockSource})`}`),
      h('div', { class: 'mut', style: 'margin-top:6px' }, 'Keys: B buy · S sell · Enter send · X exit selected/hovered position · Shift+X exit all · Esc close. Every order still passes your safety limits, the kill switch and Discipline Lock.'),
      h('ul', { class: 'mut', style: 'font-size:11px;margin:6px 0 0 16px;padding:0' }, (f.compliance || []).map((t) => h('li', {}, t)))));
  };
  J.fastOn = fastOn;
})();
