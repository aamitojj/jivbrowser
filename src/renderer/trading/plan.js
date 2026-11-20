'use strict';
/* Jiv Trade v0.12 – "Plan tomorrow for a profit target" card (Tomorrow tab). Numbers come from the main process
   (src/shared/trading/profitPlan.js); the AI, when on, only orders and explains them. Ideas, not investment advice. */
(function () {
  const J = window.J; const { T, h, card, sel, toast, safe, inr, errText } = J;
  const n = (v, w, tip) => h('input', { type: 'number', step: 'any', min: '0', value: v, style: `width:${w || 100}px`, title: tip || '' });
  let last = null; // last plan shown (kept across re-renders of the Tomorrow tab)

  J.profitPlanCard = async function profitPlanCard() {
    const pr = (await safe(T.invoke('profitPrefs'))) || {};
    const profit = n(pr.profit, 96, 'Profit you want, after charges'); const capital = n(pr.capital, 110, 'Money you can use for these trades');
    const rTrade = n(pr.maxRiskTrade, 90, 'Most you accept to lose on ONE trade if the stop-loss hits'); const rDay = n(pr.maxRiskDay, 90, 'Most you accept to lose in the whole day');
    const rr = n(pr.minRR, 56, 'Minimum reward : risk (2 = target is twice as far as the stop)'); const prod = sel([['MIS', 'Intraday (MIS)'], ['CNC', 'Delivery (CNC)']], pr.product);
    const syms = h('input', { type: 'text', value: pr.symbols || '', placeholder: 'optional: INFY, SBIN …', style: 'width:180px', title: 'Leave empty for your watchlist, holdings and positions' });
    const scan = h('input', { type: 'checkbox', checked: pr.includeScanner !== false }); const uni = sel([['smallcap250', 'Smallcap 250'], ['midcap150', 'Midcap 150']], pr.universe);
    const status = h('div', { class: 'mut pp-status' }); const out = h('div', { class: 'pp-out' });
    const go = h('button', { class: 'pri', onclick: () => run(false) }, 'Plan');
    async function run(rebuild) {
      go.disabled = true; out.classList.add('busy'); status.replaceChildren(h('span', { class: 'spin' }), ' Reading daily prices, ATR, swing levels, gaps, volume and news…');
      try {
        last = await T.invoke('profitPlan', { profit: Number(profit.value), capital: Number(capital.value), maxRiskTrade: Number(rTrade.value), maxRiskDay: Number(rDay.value), minRR: Number(rr.value), product: prod.value, symbols: syms.value, includeScanner: scan.checked, universe: uni.value, rebuild });
        status.textContent = ''; draw();
      } catch (e) { status.textContent = errText(e); } finally { go.disabled = false; out.classList.remove('busy'); }
    }
    async function place(e, symbols, all, queue) {
      const b = e.currentTarget; b.disabled = true;
      try {
        const r = await T.invoke('profitPlace', { symbols, all, queue, isTrusted: e.isTrusted });
        const ok = r.filter((x) => x.ok); const bad = r.filter((x) => !x.ok);
        if (ok.length) toast(`${queue ? '⏰ Queued' : 'Placed'} ${ok.map((x) => x.symbol).join(', ')} as bracket plan(s) – track them in Planner.`);
        for (const x of bad) toast(`${x.symbol}: ${x.error}`, 'err');
        if (ok.length) b.textContent = '✓ Sent'; else b.disabled = false;
      } catch (x) { if (!/Cancelled/.test(errText(x))) toast(errText(x), 'err'); b.disabled = false; }
    }
    function draw() {
      const p = last; if (!p) { out.replaceChildren(); return; }
      if (p.ok === false) { out.replaceChildren(h('div', { class: 'dn' }, (p.errs || []).join(' '))); return; }
      const closed = !p.marketOpen; const live = p.mode === 'live';
      const head = h('div', { class: 'row pp-meta' },
        h('span', { class: 'tag' }, p.ranking === 'ai' ? `ranked by AI${p.aiProvider ? ' · ' + p.aiProvider : ''}` : 'rule-based ranking'),
        p.forDate ? h('span', { class: 'mut' }, `for ${p.forDate}`) : null, h('span', { class: 'grow' }),
        p.day.picked.length ? [h('span', { class: 'mut' }, `Day plan: ${p.day.picked.length} trade(s), loss at all stops ≈ ₹${inr(p.day.riskUsed)}`),
          h('button', { class: 'pri', title: 'Place every ✓ trade as entry + stop-loss + target', onclick: (e) => place(e, null, true, closed) }, closed ? '⏰ Queue day plan for 09:15' : `Place day plan${live ? ' (LIVE)' : ' (paper)'}`)] : null);
      const notes = [...(p.notes || []), p.aiError || null].filter(Boolean);
      const rows = p.candidates.map((c, i) => h('tr', { class: (c.inDayPlan ? 'pick' : '') + (c.qty > 0 ? '' : ' off') },
        h('td', { class: 'mut n' }, String(i + 1)),
        h('td', {}, h('b', {}, c.symbol), c.inDayPlan ? h('span', { class: 'tag ok', title: 'Fits your daily risk' }, '✓') : null),
        h('td', {}, h('span', { class: 'side ' + c.side }, c.side)),
        h('td', { class: 'n' }, inr(c.entry)), h('td', { class: 'n dn' }, inr(c.stop)), h('td', { class: 'n up' }, inr(c.target)),
        h('td', { class: 'n strong' }, c.qty || '–', c.qty && c.qty < c.needQty ? h('div', { class: 'mut sm' }, `need ${c.needQty}`) : null),
        h('td', { class: 'n up' }, c.qty ? '₹' + inr(c.profitAtTarget) : '–'), h('td', { class: 'n dn' }, c.qty ? '₹' + inr(c.lossAtStop) : '–'),
        h('td', { class: 'n' }, `1:${c.rr}`), h('td', { class: 'n' }, c.qty ? '₹' + inr(c.margin) : '–'),
        h('td', { class: 'n' }, h('span', { class: 'conf', style: `--c:${c.confidence}` }, String(c.confidence))),
        h('td', { class: 'why' }, h('div', { class: c.meetsGoal ? '' : 'warn' }, c.sizing), c.sizingWhy ? h('details', { class: 'sm' }, h('summary', {}, 'why?'), c.sizingWhy) : null, c.aiNote ? h('div', { class: 'ai' }, '🤖 ' + c.aiNote) : null, h('div', { class: 'mut sm' }, [...c.why, ...c.warns].join(' · '))),
        h('td', { class: 'acts' }, h('button', { class: c.side === 'BUY' ? 'buy' : 'sell', disabled: !(c.qty > 0), title: closed ? 'Hold the entry until 09:15, then stop-loss + target as OCO' : 'Entry now, then stop-loss + target as OCO', onclick: (e) => place(e, [c.symbol], false, closed) }, closed ? '⏰ Queue' : 'Place'),
          h('button', { title: 'Open the order window with these numbers to edit them', disabled: !(c.qty > 0), onclick: () => editInOrder(c) }, 'Edit'))));
      out.replaceChildren(head, notes.length ? h('div', { class: 'pp-notes' }, notes.map((x) => h('div', {}, x))) : null, p.aiSummary ? h('div', { class: 'ai pp-ai' }, '🤖 ' + p.aiSummary) : null,
        p.candidates.length ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'pp' }, h('thead', {}, h('tr', {}, ['#', 'Symbol', 'Side', 'Entry', 'Stop-loss', 'Target', 'Qty', 'Profit @ target', 'Loss @ SL', 'R:R', 'Margin', 'Conf.', 'Why', ''].map((x, k) => h('th', { class: k >= 3 && k <= 11 ? 'n' : '' }, x)))), h('tbody', {}, rows)))
          : h('div', { class: 'empty' }, 'No symbol has a clear direction right now.'),
        (p.skipped || []).length ? h('details', { class: 'mut sm' }, h('summary', {}, `${p.skipped.length} skipped`), p.skipped.map((x) => h('div', {}, `${x.symbol}: ${x.reason}`))) : null,
        h('div', { class: 'advice pp-disc' }, p.disclaimer + ' MIS plans: Jiv places the stop-loss and target after the entry fills and cancels the other when one fills (keep Jiv running). CNC plans: a GTT OCO at Zerodha after the fill. PAPER stays the default; LIVE asks first; all limits, the kill switch and Discipline Lock apply.'));
    }
    async function editInOrder(c) {
      const l = (await safe(T.invoke('search', { q: c.symbol }))) || []; const inst = l.find((x) => x.tradingsymbol === c.symbol && x.exchange === c.exchange) || { exchange: c.exchange, tradingsymbol: c.symbol, instrument_token: c.instrument_token };
      J.openOrder(inst, c.side, { qty: c.qty, price: c.entry, stop: c.stop, target: c.target, product: c.product, type: 'LIMIT' });
    }
    draw();
    const riskWarn = h('div', { class: 'warn sm pp-riskwarn' });
    const checkRisk = () => { const a = Number(rTrade.value); const b = Number(rDay.value); riskWarn.textContent = a > 0 && b > 0 && a > b ? `Max risk per trade (₹${inr(a, 0)}) is above max risk per day (₹${inr(b, 0)}) – each trade will be capped at ₹${inr(b, 0)}.` : ''; };
    rTrade.addEventListener('input', checkRisk); rDay.addEventListener('input', checkRisk); checkRisk();
    return card(['🎯 Plan tomorrow', h('span', { class: 'grow' }), h('span', { class: 'advice' }, 'Not guaranteed · not investment advice')],
      h('div', { class: 'row pp-in' }, h('label', {}, 'Profit ₹', profit), h('label', {}, 'Capital ₹', capital), h('label', {}, 'Max risk/trade ₹', rTrade), h('label', {}, 'Max risk/day ₹', rDay), h('label', {}, 'Min R:R 1 :', rr), prod),
      riskWarn,
      h('div', { class: 'row pp-in' }, h('label', {}, 'Stocks', syms), h('label', { title: 'Also scan the post-close ideas of this index (watchlist + holdings + positions are always included)' }, scan, 'add', uni, 'ideas'), h('span', { class: 'grow' }), h('button', { class: 'link', title: 'Re-read prices and rebuild the next-day list', onclick: () => run(true) }, '↻ fresh data'), go),
      status, out);
  };
})();
