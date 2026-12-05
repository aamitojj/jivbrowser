'use strict';
/* Jiv Trade v0.12 – "Plan tomorrow for a profit target" card (Tomorrow tab). Numbers come from the main process
   (src/shared/trading/profitPlan.js); Jiv ranks them locally. Ideas, not investment advice. */
(function () {
  const J = window.J; const { T, h, card, sel, toast, safe, errText } = J;
  const n = (v, w, tip) => h('input', { type: 'number', step: 'any', min: '0', value: v, style: `width:${w || 100}px`, title: tip || '' });
  let last = null; // last plan shown (kept across re-renders of the Tomorrow tab)
  // v0.12 QA round 2: the form (#4), the sent/queued state of each row (#3) and the build progress (#1) survive tab switches
  let form = null; let sentMap = {}; let curStatus = null; let progress = null; let running = false;
  const progText = (g) => (!g ? '' : g.phase === 'done' ? '' : g.phase === 'error' ? `Next-day analysis failed: ${g.error}` : g.phase === 'symbols' ? `Analysing ${g.done}/${g.total} symbols${g.current ? ' · ' + g.current : ''}… (the rest of Jiv stays usable)` : g.phase === 'scanner' ? 'Scanning post-close ideas…' : 'Collecting watchlist, holdings and positions…');
  const paintProgress = () => { if (!curStatus || !curStatus.isConnected) return; const t = progText(progress); if (t) curStatus.replaceChildren(h('span', { class: 'spin' }), ' ', t, progress && progress.total ? h('progress', { class: 'pp-prog', max: progress.total, value: progress.done || 0 }) : null); else if (!running) curStatus.textContent = ''; };
  T.on('trd:tomorrowProgress', (g) => { progress = g; paintProgress(); });
  const sentOf = (c) => (c.key && sentMap[c.key]) || c.sent || null;

  J.profitPlanCard = async function profitPlanCard() {
    const [pr0, sm, peek] = await Promise.all([safe(T.invoke('profitPrefs')), safe(T.invoke('profitSent')), safe(T.invoke('tomorrow', { peek: true }))]);
    if (sm) sentMap = sm; if (peek && peek.building) progress = peek.progress; else if (peek && !peek.building && progress && progress.phase !== 'error') progress = null;
    const pr = { ...(pr0 || {}), ...(form || {}) };
    const profit = n(pr.profit, 96, 'Profit you want, after charges'); const capital = n(pr.capital, 110, 'Money you can use for these trades');
    const rTrade = n(pr.maxRiskTrade, 90, 'Most you accept to lose on ONE trade if the stop-loss hits'); const rDay = n(pr.maxRiskDay, 90, 'Most you accept to lose in the whole day');
    const rr = n(pr.minRR, 56, 'Minimum reward : risk (2 = target is twice as far as the stop)'); const prod = sel([['MIS', 'Intraday (MIS)'], ['CNC', 'Delivery (CNC)']], pr.product);
    const syms = h('input', { type: 'text', value: pr.symbols || '', placeholder: 'optional: INFY, SBIN …', style: 'width:180px', title: 'Leave empty for your watchlist, holdings and positions' });
    const suggestion = peek?.cache?.nextStock;
    const usePick = h('button', { disabled: !suggestion?.candidate || suggestion.forDate !== peek?.cache?.forDate, onclick: () => {
      syms.value = suggestion.candidate.exchange + ':' + suggestion.candidate.symbol;
      keep(); run(false);
    } }, 'Plan suggested stock');
    const scan = h('input', { type: 'checkbox', checked: pr.includeScanner !== false }); const uni = sel([['smallcap250', 'Smallcap 250'], ['midcap150', 'Midcap 150']], pr.universe);
    const fastEntry = h('input', { type: 'checkbox' });
    const status = h('div', { class: 'mut pp-status' }); const out = h('div', { class: 'pp-out' }); curStatus = status;
    const keep = () => { form = { profit: profit.value, capital: capital.value, maxRiskTrade: rTrade.value, maxRiskDay: rDay.value, minRR: rr.value, product: prod.value, symbols: syms.value, includeScanner: scan.checked, universe: uni.value }; };
    for (const el of [profit, capital, rTrade, rDay, rr, prod, syms, scan, uni]) { el.addEventListener('input', keep); el.addEventListener('change', keep); }
    const go = h('button', { class: 'pri', onclick: () => run(false) }, 'Plan');
    async function run(rebuild) {
      go.disabled = true; running = true; out.classList.add('busy'); status.replaceChildren(h('span', { class: 'spin' }), ' Reading daily prices, ATR, swing levels, gaps, volume and news…'); paintProgress();
      try {
        last = await T.invoke('profitPlan', { profit: Number(profit.value), capital: Number(capital.value), maxRiskTrade: Number(rTrade.value), maxRiskDay: Number(rDay.value), minRR: Number(rr.value), product: prod.value, symbols: syms.value, includeScanner: scan.checked, universe: uni.value, rebuild, reviewNews: true });
        status.textContent = ''; draw();
      } catch (e) { status.textContent = errText(e); } finally { running = false; go.disabled = false; out.classList.remove('busy'); }
    }
    async function place(e, symbols, all, queue, replace = false) {
      const b = e.currentTarget; b.disabled = true;
      try {
        const r = await T.invoke('profitPlace', { symbols, all, queue, replace, reviewId: last?.reviewId, isTrusted: e.isTrusted, ...(fastEntry.checked ? { fastEntry: true } : {}) });
        const ok = r.filter((x) => x.ok); const dup = r.filter((x) => x.dup); const bad = r.filter((x) => !x.ok && !x.dup);
        for (const x of [...ok, ...dup]) if (x.key && x.sent) sentMap[x.key] = x.sent;
        if (ok.length) toast(`${queue ? '⏰ Queued for 09:15' : 'Placed'}: ${ok.map((x) => x.symbol).join(', ')} as bracket plan(s) – track them in Orders / Planner.`);
        if (dup.length) toast(`${dup.map((x) => x.symbol).join(', ')}: already ${dup[0].sent && dup[0].sent.queued ? 'queued' : 'sent'} – not sent again. Use "Place again" on the row if you really want a second plan.`, 'err');
        for (const x of bad) toast(`${x.symbol}: ${x.error}`, 'err');
        draw();
      } catch (x) { if (!/Cancelled/.test(errText(x))) toast(errText(x), 'err'); b.disabled = false; }
    }
    // v0.12 QA round 2 (#3, #8): a sent / queued row says so (kept across tab switches) and "Place again" needs a second click;
    // "⏰ Queue for 09:15" is always offered (outside hours it is the only way to send).
    function rowActs(c, closed) {
      const sent = sentOf(c); const off = !(c.qty > 0);
      if (sent) return [h('span', { class: 'tag ok sent', title: `Plan ${sent.planId} · ${sent.planState}` }, sent.queued ? '⏰ Queued' : '✓ Sent'), h('button', { class: 'link', title: 'You already sent this plan – this places a SECOND one', onclick: (e) => place(e, [last?.reviewId ? c.key : c.symbol], false, sent.queued, true) }, 'Place again')];
      return [closed ? null : h('button', { class: c.side === 'BUY' ? 'buy' : 'sell', disabled: off, title: 'Entry now, then stop-loss + target as OCO', onclick: (e) => place(e, [last?.reviewId ? c.key : c.symbol], false, false) }, 'Place'),
        h('button', { class: closed ? (c.side === 'BUY' ? 'buy' : 'sell') : '', disabled: off, title: 'Recheck news before submitting at 09:15. Keep Jiv running.', onclick: (e) => place(e, [last?.reviewId ? c.key : c.symbol], false, true) }, '⏰ Queue for 09:15')];
    }
    function draw() {
      const p = last; if (!p) { out.replaceChildren(); return; }
      if (p.ok === false) { out.replaceChildren(h('div', { class: 'dn' }, (p.errs || []).join(' '))); return; }
      const closed = !p.marketOpen; const live = p.mode === 'live';
      const head = h('div', { class: 'row pp-meta' },
        h('span', { class: 'tag' }, 'Calculated on this PC'),
        p.forDate ? h('span', { class: 'mut' }, `for ${p.forDate}`) : null, h('span', { class: 'grow' }),
        p.day.picked.length ? [h('span', { class: 'mut' }, `Day plan: ${p.day.picked.length} trade(s), loss at all stops ≈ ${J.rupee(p.day.riskUsed)}`),
          closed ? null : h('button', { class: 'pri', title: 'Place every ✓ trade now as entry + stop-loss + target', onclick: (e) => place(e, null, true, false) }, `Place day plan${live ? ' (LIVE)' : ' (paper)'}`),
          h('button', { class: closed ? 'pri' : '', title: `Hold every ✓ entry until 09:15 on ${p.nextOpen || 'the next trading day'}, then stop-loss + target as OCO`, onclick: (e) => place(e, null, true, true) }, '⏰ Queue day plan for 09:15')] : null);
      const notes = p.notes || [];
      const rows = p.candidates.map((c, i) => h('tr', { class: (c.inDayPlan ? 'pick' : '') + (c.qty > 0 ? '' : ' off') },
        h('td', { class: 'mut n' }, String(i + 1)),
        h('td', {}, h('b', {}, c.symbol), c.inDayPlan ? h('span', { class: 'tag ok', title: 'Fits your daily risk' }, '✓') : null, c.belowMinRR ? h('span', { class: 'tag warn', title: 'Even with a wider target this trade cannot reach your min R:R after charges – left out of the day plan' }, 'below your min R:R') : null),
        h('td', {}, h('span', { class: 'side ' + c.side }, c.side)),
        h('td', { class: 'n', title: `Entry ${J.rupee(c.entry)}: if the price is ${c.side === 'BUY' ? 'below' : 'above'} it when the entry is sent, Jiv uses a stop-limit (${c.side === 'BUY' ? 'buys only if the price rises' : 'sells only if the price falls'} to ${J.rupee(c.entry)}); otherwise a limit order that waits` }, J.rupee(c.entry)), h('td', { class: 'n dn' }, J.rupee(c.stop)), h('td', { class: 'n up' }, J.rupee(c.target)),
        h('td', { class: 'n strong' }, c.qty || '–', c.qty && c.qty < c.needQty ? h('div', { class: 'mut sm' }, `need ${c.needQty}`) : null),
        h('td', { class: 'n up' }, c.qty ? J.rupee(c.profitAtTarget) : '–'), h('td', { class: 'n dn' }, c.qty ? J.rupee(c.lossAtStop) : '–'),
        h('td', { class: 'n', title: `Price R:R 1:${c.rr} (before charges)` }, c.qty && c.rrNet != null ? `1:${Number(c.rrNet).toFixed(1)} net` : `1:${c.rr}`), h('td', { class: 'n' }, c.qty ? J.rupee(c.margin) : '–'),
        h('td', { class: 'n' }, h('span', { class: 'conf', style: `--c:${c.confidence}` }, String(c.confidence))),
        h('td', { class: 'why' }, h('div', { class: c.meetsGoal ? '' : 'warn' }, c.sizing), c.sizingWhy ? h('details', { class: 'sm' }, h('summary', {}, 'why?'), c.sizingWhy) : null, h('div', { class: 'mut sm' }, [...c.why, ...c.warns].join(' · '))),
        h('td', { class: 'acts' }, rowActs(c, closed),
          h('button', { title: 'Open the order window with these numbers to edit them', disabled: !(c.qty > 0), onclick: () => editInOrder(c) }, 'Edit'))));
      out.replaceChildren(head, notes.length ? h('div', { class: 'pp-notes' }, notes.map((x) => h('div', {}, x))) : null,
        ...(p.newsReview || []).map((review) => h('details', {}, h('summary', {}, review.exchange + ':' + review.symbol + ' · ' + (review.hold || 'News checked')),
          ...review.headlines.map((item) => h('p', {}, [item.date, item.source, item.title].filter(Boolean).join(' · '))))),
        p.candidates.length ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'pp' }, h('thead', {}, h('tr', {}, ['#', 'Symbol', 'Side', 'Entry', 'Stop-loss', 'Target', 'Qty', 'Profit @ target', 'Loss @ SL', 'R:R', 'Margin', 'Conf.', 'Why', ''].map((x, k) => h('th', { class: k >= 3 && k <= 11 ? 'n' : '' }, x)))), h('tbody', {}, rows)))
          : h('div', { class: 'empty' }, 'No symbol has a clear direction right now.'),
        (p.skipped || []).length ? h('details', { class: 'mut sm' }, h('summary', {}, `${p.skipped.length} skipped`), p.skipped.map((x) => h('div', {}, `${x.symbol}: ${x.reason}`))) : null,
        h('div', { class: 'advice pp-disc' }, p.disclaimer + ' Queued orders recheck news in the last two minutes before the open. Keep Jiv running for submission and local stop-loss and target management. A CNC plan sent directly uses a GTT OCO at Zerodha after the fill. PAPER stays the default; LIVE asks first; all limits, the kill switch and Discipline Lock apply.'));
    }
    async function editInOrder(c) {
      const l = (await safe(T.invoke('search', { q: c.symbol }))) || []; const inst = l.find((x) => x.tradingsymbol === c.symbol && x.exchange === c.exchange) || { exchange: c.exchange, tradingsymbol: c.symbol, instrument_token: c.instrument_token };
      J.openOrder(inst, c.side, { qty: c.qty, price: c.entry, stop: c.stop, target: c.target, product: c.product, type: 'LIMIT' });
    }
    draw(); paintProgress();
    const riskWarn = h('div', { class: 'warn sm pp-riskwarn' });
    const checkRisk = () => { const a = Number(rTrade.value); const b = Number(rDay.value); riskWarn.textContent = a > 0 && b > 0 && a > b ? `Max risk per trade (${J.rupee(a)}) is above max risk per day (${J.rupee(b)}) – each trade will be capped at ${J.rupee(b)}.` : ''; };
    rTrade.addEventListener('input', checkRisk); rDay.addEventListener('input', checkRisk); checkRisk();
    return card(['🎯 Plan tomorrow', h('span', { class: 'grow' }), h('span', { class: 'advice' }, 'Not guaranteed · not investment advice')],
      h('div', { class: 'row pp-in' }, h('label', {}, 'Profit ₹', profit), h('label', {}, 'Capital ₹', capital), h('label', {}, 'Max risk/trade ₹', rTrade), h('label', {}, 'Max risk/day ₹', rDay), h('label', {}, 'Min R:R 1 :', rr), prod),
      riskWarn,
      h('label', {}, fastEntry, ' Fast IOC limit entry · 0.35% spread cap · unmatched shares cancel'),
      h('div', { class: 'row pp-in' }, h('label', {}, 'Stocks', syms), usePick, h('label', { title: 'Also scan the post-close ideas of this index (watchlist + holdings + positions are always included)' }, scan, 'add', uni, 'ideas'), h('span', { class: 'grow' }), h('button', { class: 'link', title: 'Re-read prices and rebuild the next-day list', onclick: () => run(true) }, '↻ fresh data'), go),
      status, out);
  };
})();
