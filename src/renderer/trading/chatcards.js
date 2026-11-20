'use strict';
/* Jiv chat-trading cards (ideas / order ticket / result), shared by the main-window chat dock and the Trading
   window's "Ask Jiv" tab. Pure DOM via textContent (no innerHTML). The Confirm button only acts on a real
   (isTrusted) click; main re-checks that a real input event happened on this window and binds the ticket nonce. */
(function () {
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
    for (const k of kids.flat(Infinity)) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  }
  const ok = (x) => x != null && x !== '' && Number.isFinite(Number(x));
  // same format as src/shared/trading/fmt.js rupee() – "₹1,599.10", "−₹12.50" (this file also runs in the main window, without window.J)
  const inr = (x, d = 2) => { if (!ok(x)) return '–'; const s2 = Number(x).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }); return s2.startsWith('-') ? '−₹' + s2.slice(1) : '₹' + s2; };
  const money = (x) => (!ok(x) ? '–' : (x >= 0 ? '+' : '−') + inr(Math.abs(x)));
  const pc = (x) => (!ok(x) ? '' : ` (${x >= 0 ? '+' : ''}${Number(x).toFixed(2)}%)`);
  const sideB = (s) => h('span', { class: 'jc-side ' + (s === 'SELL' ? 'sell' : 'buy') }, s);
  const modeB = (m) => h('span', { class: 'jc-mode ' + (m === 'live' ? 'live' : 'paper') }, m === 'live' ? 'LIVE · real money' : 'PAPER');

  function ideaCard(i, ctx) {
    const e = i.econ || {}; const t1 = (e.targets || [])[0]; const tl = (e.targets || [])[(e.targets || []).length - 1];
    return h('div', { class: 'jc-idea' + (i.actionable ? '' : ' na') },
      h('div', { class: 'jc-ih' }, h('b', {}, `${i.n}.`), sideB(i.side), h('b', {}, i.symbol), window.J && window.J.riskTag ? window.J.riskTag({ exchange: i.exchange || 'NSE', tradingsymbol: i.symbol }) : null, i.demo ? h('span', { class: 'jc-tag' }, 'demo') : null, h('span', { class: 'jc-conf', title: 'Confidence of the heuristic setup' }, `${i.confidence}/100`)),
      h('div', { class: 'jc-grid' },
        h('div', {}, h('span', {}, i.entryType === 'SL' ? 'Buy above' : 'Entry'), h('b', {}, inr(i.entryType === 'SL' ? i.trigger : i.entry))),
        h('div', {}, h('span', {}, 'Stop-loss'), h('b', { class: 'dn' }, inr(i.stop))),
        h('div', {}, h('span', {}, 'Targets'), h('b', { class: 'up' }, (i.targets || []).map((x) => inr(x)).join(' / '))),
        h('div', {}, h('span', {}, 'Qty · capital'), h('b', {}, `${i.qty} · ${inr(e.capital, 0)}`))),
      h('div', { class: 'jc-pl' },
        t1 ? h('span', { class: 'up' }, `At T1: ${money(t1.net)}${pc(t1.pct)}`) : null,
        tl && tl !== t1 ? h('span', { class: 'up' }, `At T2: ${money(tl.net)}`) : null,
        e.loss ? h('span', { class: 'dn' }, `At SL: ${money(e.loss.net)}${pc(e.loss.pct)}`) : null,
        h('span', {}, `R:R ${ok(e.rr) ? Number(e.rr).toFixed(2) : '–'}`), h('span', { class: 'jc-muted' }, 'after charges')),
      (i.reasons || []).length ? h('div', { class: 'jc-why' }, i.reasons.join(' · ')) : null,
      (i.tips || []).length ? h('ul', { class: 'jc-tips' }, i.tips.map((x) => h('li', {}, x))) : null,
      i.actionable && ctx.send ? h('button', { class: 'jc-btn', onclick: (ev) => { if (ev.isTrusted) ctx.send(`place idea ${i.n}`); } }, `Place idea ${i.n}…`) : h('div', { class: 'jc-muted' }, 'Not actionable now – watch only.'));
  }
  function ideasCard(tr, ctx) {
    const list = tr.ideas || [];
    return h('div', { class: 'jc-card' },
      tr.head ? h('div', { class: 'jc-head' }, tr.head) : null,
      list.map((i) => ideaCard(i, ctx)),
      list.filter((i) => i.actionable).length > 1 && ctx.send ? h('button', { class: 'jc-btn pri', onclick: (ev) => { if (ev.isTrusted) ctx.send('execute these'); } }, 'Make one ticket for all…') : null,
      h('div', { class: 'jc-label' }, tr.label || 'Idea, not investment advice.'));
  }
  function orderRow(o, kind) {
    if (kind === 'cancel') return h('tr', {}, h('td', {}, 'Cancel'), h('td', {}, sideB(o.side), ' ', o.symbol), h('td', { class: 'n' }, o.qty), h('td', { class: 'n' }, o.price ? inr(o.price) : o.orderType), h('td', { colspan: 3 }, o.orderId));
    if (kind === 'modify_sl') return h('tr', {}, h('td', {}, 'Move SL'), h('td', {}, o.symbol), h('td', { class: 'n' }, o.qty), h('td', { class: 'n' }, `${inr(o.from)} → ${inr(o.to)}`), h('td', { colspan: 3 }, o.econ && o.econ.loss ? `at SL ${money(o.econ.loss.net)}` : ''));
    const e = o.econ || {}; const tl = (e.targets || [])[(e.targets || []).length - 1];
    const px = o.orderType === 'MARKET' ? 'Market' : o.orderType === 'SL' ? `≥${inr(o.trigger)}` : inr(o.price);
    return h('tr', {}, h('td', {}, sideB(o.side)), h('td', {}, h('b', {}, o.symbol), o.demo ? h('span', { class: 'jc-tag' }, 'demo') : null, h('div', { class: 'jc-muted' }, `${o.product === 'MIS' ? 'Intraday MIS' : 'Delivery CNC'}${o.when === 'tomorrow' ? ' · tomorrow' : ''}`)),
      h('td', { class: 'n' }, o.qty, o.qtyAuto ? h('div', { class: 'jc-muted' }, 'auto') : null), h('td', { class: 'n' }, px),
      h('td', { class: 'n dn' }, o.sl ? inr(o.sl) : '–'), h('td', { class: 'n up' }, o.target ? inr(o.target) : '–'),
      h('td', { class: 'n' }, kind === 'exit' ? (ok(o.approxPnl) ? money(o.approxPnl) : '') : h('span', {}, h('span', { class: 'dn' }, e.loss ? money(e.loss.net) : '–'), ' / ', h('span', { class: 'up' }, tl ? money(tl.net) : '–'), h('div', { class: 'jc-muted' }, `chg ~${inr((e.entryCharges || 0) + ((tl && tl.charges) || 0))}`))));
  }
  function ticketCard(tr, ctx) {
    const t = tr.ticket; const live = t.mode === 'live';
    const cd = h('span', { class: 'jc-cd' }); const status = h('div', { class: 'jc-status' });
    const confirm = h('button', { class: 'jc-btn ' + (live ? 'danger' : 'pri') }, live ? 'Confirm LIVE order' : 'Confirm');
    const cancel = h('button', { class: 'jc-btn' }, 'Cancel');
    const done = (msg, c) => { confirm.disabled = true; cancel.disabled = true; clearInterval(timer); status.textContent = msg; status.className = 'jc-status ' + (c || ''); };
    const clock = ctx.now || Date.now; const deadline = clock() + (typeof t.leftMs === 'number' ? t.leftMs : t.expiresAt - t.createdAt); // main may run on a different (simulated) clock
    const tick = () => { const left = Math.max(0, Math.round((deadline - clock()) / 1000)); cd.textContent = left ? `expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'expired'; if (!left) done('Expired – nothing was sent. Ask again for a fresh ticket.', 'dn'); };
    const timer = setInterval(tick, 1000);
    confirm.addEventListener('click', async (ev) => {
      if (!ev.isTrusted) return; confirm.disabled = true; cancel.disabled = true; status.textContent = 'Sending…';
      try { const r = await ctx.confirm({ id: t.id, nonce: t.nonce, isTrusted: ev.isTrusted }); done(r && r.trade && r.trade.kind === 'result' ? 'Confirmed by you.' : (r && r.text) || 'Not sent.', r && r.trade && r.trade.kind === 'result' ? 'up' : 'dn'); if (ctx.onReply) ctx.onReply(r); }
      catch (e) { done(String((e && e.message) || e), 'dn'); }
    });
    cancel.addEventListener('click', async (ev) => { if (!ev.isTrusted) return; try { await ctx.cancel({ id: t.id }); } catch { /* ignore */ } done('Cancelled – nothing was sent.'); });
    const heads = t.kind === 'cancel' ? ['', 'Order', 'Qty', 'Price', 'Id'] : t.kind === 'modify_sl' ? ['', 'Symbol', 'Qty', 'Stop-loss', ''] : ['Side', 'Symbol', 'Qty', 'Price', 'SL', 'Target', t.kind === 'exit' ? '≈P&L' : 'Loss / profit'];
    const card = h('div', { class: 'jc-card jc-ticket' + (live ? ' live' : '') },
      h('div', { class: 'jc-th' }, h('b', {}, `Order ticket ${t.id}`), modeB(t.mode), cd),
      h('div', { class: 'jc-sum' }, t.summary),
      h('table', { class: 'jc-tbl' }, h('thead', {}, h('tr', {}, heads.map((x) => h('th', {}, x)))), h('tbody', {}, t.orders.map((o) => orderRow(o, t.kind)))),
      t.totals ? h('div', { class: 'jc-tot' }, t.totals.text) : null,
      t.orders.map((o) => (o.how ? h('div', { class: 'jc-muted' }, `${o.symbol}: ${o.how}`) : null)),
      (t.warnings || []).map((w) => h('div', { class: 'jc-warn' }, '⚠ ' + w)),
      t.meta && t.meta.viaAi ? h('div', { class: 'jc-warn' }, '⚠ Understood with AI help – check every field before confirming.') : null,
      h('div', { class: 'jc-acts' }, confirm, cancel),
      status,
      h('div', { class: 'jc-label' }, live ? 'LIVE: a final system dialog will ask once more. Real money – prices and fills are not guaranteed.' : 'Paper trading – simulated, no real money. Or type "confirm" / "no".'));
    tick(); return card;
  }
  function resultCard(tr) {
    return h('div', { class: 'jc-card' }, h('div', { class: 'jc-th' }, h('b', {}, `Ticket ${tr.ticketId}`), modeB(tr.mode)), (tr.results || []).map((x) => h('div', { class: 'jc-res ' + (x.ok ? 'up' : 'dn') }, `${x.ok ? '✅' : '❌'} ${x.label} – ${x.detail}`)), tr.mode === 'paper' ? h('div', { class: 'jc-label' }, 'Paper mode – simulated, no real money.') : null);
  }
  /** @returns {HTMLElement|null} */
  function render(tr, ctx = {}) {
    if (!tr) return null;
    if (tr.kind === 'ideas' && (tr.ideas || []).length) return ideasCard(tr, ctx);
    if (tr.kind === 'ticket' && tr.ticket) return ticketCard(tr, ctx);
    if (tr.kind === 'result') return resultCard(tr);
    return null;
  }
  window.JivChatCards = { render };
})();
