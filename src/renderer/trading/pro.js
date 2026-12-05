'use strict';
/* Jiv Trade v0.6 – pro trader views: Discipline Lock, Exits & trailing SL, Event Radar, OI Pro, Ledger & tax,
   Market Pulse & bar replay, Tip check, Workspace (pop-outs / layouts / RAM). Also the risk badges, Exit All,
   the revenge-trade prompt and the ?pop= mode. Loaded before trading.js; talks to main only via window.trd. */
(function () {
  const J = window.J; const { T, h, card, table, num, sel, kv, toast, call, safe, inr, pct, cls, tm, S, V, openModal, closeModal, showModal, errText } = J;
  const render = () => J.render(); const refresh = () => J.refresh(); const go = (t) => J.go(t);
  const put = (el, ...k) => el.replaceChildren(...k.flat(9).filter((x) => x != null && x !== false));
  const head = (title, ...extra) => h('div', { class: 'row', style: 'margin:0 0 12px' }, h('span', { class: 'strong', style: 'font-size:18px' }, title), J.modeBadge(), h('span', { class: 'grow' }), ...extra);
  const note = (t) => h('div', { class: 'mut', style: 'font-size:11px;margin-top:6px' }, t);
  const rs = (x) => (x == null ? '–' : J.rupee(x));
  J.PRO_TABS = [['discipline', '🛡 Discipline Lock'], ['exits', '⏏ Exits & trailing SL'], ['radar', '📡 Event Radar'], ['oipro', 'OI Pro'], ['ledger', 'Ledger & tax P&L'], ['pulse', 'Market Pulse & replay'], ['tipcheck', 'Tip check'], ['workspace', 'Workspace & screens']];

  // ---------- ?pop= mode (pop-out windows share the one tick feed from main) ----------
  const POP = new URLSearchParams(location.search).get('pop');
  J.POP = POP ? ({ chart: 'chart', options: 'options', positions: 'positions', depth: 'depth', oipro: 'oipro', radar: 'radar', pulse: 'pulse' }[POP] || null) : null;
  if (J.POP) { document.body.classList.add('pop'); S.tab = J.POP; document.title = 'Jiv Trade – ' + POP; }

  // ---------- header: discipline pill + Exit All ----------
  let DS = null; let exitNoConfirm = false;
  const pill = h('span', { id: 'discPill', class: 'pill', title: 'Discipline Lock (inside Jiv only)', onclick: () => go('discipline'), style: 'cursor:pointer' }, '🛡 –');
  const exitBtn = h('button', { id: 'exitAllBtn', class: 'danger', title: 'Exit All (Shift+X): cancel every open order and square off every position at MARKET with protection' }, 'EXIT ALL');
  const right = document.querySelector('#top .right'); if (right) right.insertBefore(h('span', { style: 'display:contents' }, pill, exitBtn), document.querySelector('#killBtn'));
  function drawPill() {
    if (!DS) return; const L = DS.limits || {}; const lock = DS.lock; pill.className = 'pill ' + (lock ? 'bad lockon' : DS.coolUntil ? 'warnp' : L.maxLoss || L.maxTrades || L.maxProfit ? 'ok' : '');
    const full = lock ? `Locked until ${lock.until}` : `Net today ${J.rupee(DS.net, 0)}${L.maxLoss ? ' · max loss ₹' + inr(L.maxLoss, 0) : ''}${L.maxProfit ? ' · profit target ₹' + inr(L.maxProfit, 0) : ''}${L.maxTrades ? ` · trades ${DS.trades}/${L.maxTrades}` : ''}`;
    pill.title = 'Discipline Lock (inside Jiv only) – ' + full;
    pill.textContent = lock ? '🔒 LOCKED' : DS.coolUntil ? `⏸ ${Math.ceil((DS.coolUntil - Date.now()) / 60000)}m` : L.maxLoss || L.maxTrades || L.maxProfit ? `🛡 ${DS.net >= 0 ? '+' : '−'}${J.rupee(Math.abs(DS.net), 0)}${L.maxTrades ? ` · ${DS.trades}/${L.maxTrades}` : ''}` : '🛡 off';
  }
  J.setDisc = (d) => { DS = d; drawPill(); };
  async function exitAll(isTrusted, fromHotkey) {
    const go2 = async (trusted) => { const c0 = performance.now(); try { const r = await T.invoke('exitAll', { isTrusted: trusted }); toast(`Exit All in ${Math.round(performance.now() - c0)} ms: cancelled ${r.cancelled.length} order(s), ${r.exits.filter((x) => x.ok).length}/${r.exits.length} exit(s) sent${r.exits.some((x) => !x.ok) ? ' – SOME FAILED, check Positions' : ''}.`, 'urgent'); for (const w of r.warn || []) toast(w, 'urgent'); for (const x of r.exits) { const b = J.blotter && J.blotter.add({ side: x.side, qty: x.qty, sym: x.symbol, type: 'EXIT ALL', live: J.isLive() }); if (b) { if (x.ok) b.placed(x.order_id, x.ms); else b.fail(x.plain || x.reason); } } refresh(); render(); } catch (e) { const m = errText(e); if (!/^Cancelled\.?$/.test(m)) toast(m, 'err'); } };
    if (exitNoConfirm && !fromHotkey && isTrusted) return go2(true); // no extra positions read before a no-confirm Exit All
    const pos = await safe(T.invoke('positions')); const open = ((pos && pos.net) || []).filter((p) => p.quantity);
    const btn = h('button', { class: 'kill', onclick: (e) => { closeModal(); go2(e.isTrusted); } }, 'EXIT ALL NOW');
    openModal(h('div', { class: 'modal', style: 'width:460px' }, h('h3', {}, fromHotkey ? 'Exit All (global hotkey)' : 'Exit All'), h('p', {}, `Cancel every open order and square off ${open.length} open position(s) at MARKET with market protection${J.isLive() ? ' – LIVE, real money' : ' (paper)'}.`),
      h('ul', {}, open.slice(0, 12).map((p) => h('li', {}, `${p.quantity > 0 ? 'SELL' : 'BUY'} ${Math.abs(p.quantity)} ${p.tradingsymbol} (${p.product}) · P&L ${rs(p.pnl)}`))), h('div', { class: 'mut' }, 'Cancels and exits go out in parallel (≤8 orders/second, under the Kite/SEBI limit of 10). Press Enter or click.'),
      h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Cancel'), btn)));
    setTimeout(() => btn.focus(), 0);
  }
  J.exitAll = exitAll;
  exitBtn.addEventListener('click', (e) => exitAll(e.isTrusted));
  document.addEventListener('keydown', (e) => { if (e.key === 'X' && e.shiftKey && !e.ctrlKey && !e.altKey && !(window.J.hotkeyOK ? !window.J.hotkeyOK(e) : ((window.J.isTypingTarget && window.J.isTypingTarget(e.target)) || (e.target.matches && e.target.matches('input,select,textarea'))))) { e.preventDefault(); exitAll(e.isTrusted); } });
  T.on('trd:hotkey', (x) => { if (x && x.action === 'exitAll') exitAll(false, true); });
  T.on('trd:discipline', (d) => { J.setDisc(d); if (S.tab === 'discipline' && !document.activeElement.matches('input,select')) render(); });
  T.on('trd:exits', () => { if (S.tab === 'exits' && !document.activeElement.matches('input,select')) render(); });
  T.on('trd:radar', () => { if (S.tab === 'radar' && !document.activeElement.matches('input,select')) render(); });
  T.on('trd:state', (s) => { if (s && s.pro) { J.setDisc(s.pro.discipline); exitNoConfirm = !!s.pro.exitNoConfirm; } });
  setTimeout(async () => { const s = await safe(T.invoke('state')); if (s && s.pro) { J.setDisc(s.pro.discipline); exitNoConfirm = !!s.pro.exitNoConfirm; } }, 300);
  setInterval(async () => { const d = await safe(T.invoke('discipline')); if (d) J.setDisc(d); }, 5000);

  // ---------- risk badges (watchlist rows, order window, detail drawer, Ask Jiv) ----------
  const BADGES = new Map(); const want = new Set(); let bTimer = null;
  const bKey = (i) => `${i.exchange || 'NSE'}:${i.tradingsymbol}`;
  function paintBadge(el, b) { if (!b) return; el.className = 'rb ' + b.level; el.textContent = b.level === 'low' ? '' : (b.level === 'extreme' ? '⛔ ' : '⚠ ') + b.score; el.title = `Risk ${b.score}/100 (${b.level}) – ${b.top || 'no major flags'} · Data flags, not advice`; }
  function flush() { bTimer = null; const list = [...want].map((k) => { const [exchange, tradingsymbol] = k.split(':'); return { exchange, tradingsymbol }; }); want.clear(); if (!list.length) return;
    T.invoke('riskBadges', { list }).then((m) => { for (const [k, b] of Object.entries(m || {})) { BADGES.set(k, b); for (const el of document.querySelectorAll(`.rb[data-k="${CSS.escape(k)}"]`)) paintBadge(el, b); } }).catch(() => {}); }
  J.riskTag = (i) => { if (!i || !i.tradingsymbol) return null; const k = bKey(i); const el = h('span', { class: 'rb', 'data-k': k }); const b = BADGES.get(k); if (b) paintBadge(el, b); else { want.add(k); if (!bTimer) bTimer = setTimeout(flush, 250); } return el; };
  function riskCard(inst, compact) {
    const box = h('div', { class: 'riskcard' }, h('span', { class: 'mut' }, 'Checking risk flags…'));
    T.invoke('riskBadge', { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol }).then((b) => {
      BADGES.set(bKey(inst), { score: b.score, level: b.level, top: (b.flags[0] || {}).text || '' });
      put(box, h('div', { class: 'row', style: 'margin:0' }, h('span', { class: 'rb big ' + b.level }, `Risk ${b.score}/100 · ${b.level.toUpperCase()}`), b.demo ? h('span', { class: 'tag' }, 'demo inputs') : null, h('span', { class: 'advice' }, b.label)),
        compact ? (b.flags[0] ? h('div', { class: 'mut', style: 'font-size:12px' }, b.flags.slice(0, 2).map((f) => f.text).join(' · ')) : null) : h('ul', { style: 'margin:6px 0' }, b.flags.length ? b.flags.map((f) => h('li', {}, f.text)) : h('li', { class: 'mut' }, 'No major data flags found.')),
        !compact && b.missing.length ? note('Not available: ' + b.missing.join(', ') + ' (public data could not be read – not counted).') : null);
    }).catch((e) => put(box, h('span', { class: 'mut' }, 'Risk flags unavailable: ' + errText(e))));
    return box;
  }
  J.riskCard = riskCard;
  /** order window: risk flags + discipline warnings inline */
  J.proOrderHook = (ow, inst) => { const bd = ow.querySelector('.bd'); if (bd) bd.prepend(h('div', { class: 'ow-risk' }, riskCard(inst, true))); };
  /** before an entry: averaging-down / revenge-trade prompt (tag it to continue). Resolves true to proceed. */
  J.proPreOrder = async (order, ow) => {
    const w = (await safe(T.invoke('disciplineWarn', { order }))) || []; if (!w.length) return true;
    const host = (ow && ow.querySelector('.bd')) || null;
    return new Promise((resolve) => {
      const needsTag = w.some((x) => x.needsTag); let box = null;
      const fin = (v, tag) => { if (box) box.remove(); if (tag) safe(T.invoke('tradeTag', { symbol: order.tradingsymbol, tag })); if (tag === 'revenge') toast('Order cancelled – take a short break.', 'urgent'); resolve(v); };
      box = h('div', { class: 'discwarn' }, h('b', {}, '🛡 Discipline check'), w.map((x) => h('div', { class: 'warn' }, x.text)),
        needsTag ? h('div', { class: 'row' }, h('span', {}, 'Tag this trade:'), ['planned', 'revenge', 'FOMO', 'tip'].map((t) => h('button', { onclick: () => fin(t !== 'revenge', t) }, t))) : null,
        h('div', { class: 'row' }, h('button', { onclick: () => fin(false) }, 'Cancel order'), needsTag ? null : h('button', { class: 'pri', onclick: () => fin(true) }, 'Place anyway')), needsTag ? note('"revenge" cancels the order.') : null);
      if (host) host.prepend(box); else { openModal(h('div', { class: 'modal', style: 'width:460px' }, box), () => resolve(false)); }
    });
  };

  // ---------- 1. Discipline Lock ----------
  V.discipline = async (root) => {
    const d = await call('discipline'); J.setDisc(d); const L = d.limits; const f = {};
    const fld = (k, lab, w = 100) => { f[k] = num(L[k], w); return h('label', { title: d.frozen ? 'After 09:15 a limit can only be tightened' : '' }, lab, f[k]); };
    const sq = h('input', { type: 'checkbox', checked: d.squareOffOnLock });
    const lock = d.lock;
    root.append(head('Discipline Lock', h('span', { class: 'advice' }, 'Rules you set before the bell, enforced automatically')),
      lock ? h('div', { class: 'lockbanner' }, `🔒 LOCKED until the next session (${lock.until}) – ${lock.reason}. New entries are blocked in Jiv; exits are allowed.`) : null,
      h('div', { class: 'grid g4' },
        h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Net MTM today (after est. charges)'), h('div', { class: 'v ' + cls(d.net) }, rs(d.net)), h('div', { class: 's mut' }, d.mode === 'live' ? 'Kite positions' : 'paper account')),
        h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Trades today'), h('div', { class: 'v' }, `${d.trades}${L.maxTrades ? ' / ' + L.maxTrades : ''}`), h('div', { class: 's mut' }, `losing streak ${d.streak}`)),
        h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Profit lock'), h('div', { class: 'v' }, d.floor != null ? `floor ${rs(d.floor)}` : 'not active'), h('div', { class: 's mut' }, `peak ${rs(d.peak)}`)),
        h('div', { class: 'card stat' }, h('div', { class: 'k' }, 'Status'), h('div', { class: 'v ' + (lock ? 'dn' : d.coolUntil ? 'warn' : 'up') }, lock ? 'LOCKED' : d.coolUntil ? 'Cool-down' : 'Trading allowed'), h('div', { class: 's mut' }, d.frozen ? 'limits frozen (tighten only) since 09:15' : 'pre-open: limits can be changed'))),
      h('div', { class: 'grid g2' },
        card('Limits for today', h('div', { class: 'row' }, fld('maxLoss', 'Max daily loss ₹'), fld('maxProfit', 'Daily profit target ₹'), fld('maxTrades', 'Max trades/day', 70)),
          h('div', { class: 'row' }, fld('coolLosses', 'Cool-down after N losses', 60), fld('coolMin', 'for minutes', 60), fld('revengeMin', 'Revenge-trade window (min)', 60)),
          h('div', { class: 'row' }, fld('trailActivate', 'Profit lock starts at ₹'), fld('trailGivebackPct', 'and allows giveback %', 60)),
          h('div', { class: 'row' }, h('label', {}, sq, 'On lock: cancel open orders AND square off positions at market (protected)')),
          h('div', { class: 'row' }, h('button', { class: 'pri', onclick: async () => { const p = {}; for (const k of Object.keys(f)) p[k] = Number(f[k].value) || 0; const r = await call('disciplineSet', p); await call('disciplinePrefs', { squareOffOnLock: sq.checked }); if (r.refused.length) toast(r.refused.map((x) => x.reason).join(' '), 'err'); else toast('Discipline limits saved.'); render(); } }, 'Save limits'), h('span', { class: 'mut' }, '0 = off')),
          note('From 09:15 IST until the next session limits can only be lowered (tightened), never raised or switched off. A limit counts only after net MTM stays past it for 5 seconds.')),
        card('How the lock works', h('ul', {}, h('li', {}, 'Watches net MTM after estimated charges every second (live: Kite positions every ~4 s).'), h('li', {}, 'On a breach: disarms rules/plans, cancels open orders, squares off positions at MARKET with market protection (in parallel, ≤8 orders/s) and blocks new entries in Jiv until the next session.'), h('li', {}, 'Averaging-down warning and a revenge-trade prompt (tag the trade) after a recent loss.'), h('li', {}, 'Cool-down after N losing trades in a row.')),
          h('p', { class: 'warn' }, 'Jiv cannot switch on Zerodha\'s account kill switch – Kite Connect has no API for it. The lock works inside Jiv only; trades placed in Kite web/app are not blocked. For a broker-side lock use Kite ▸ Console ▸ Account ▸ Segment / Kill switch.'),
          (d.history || []).length ? table(['Locked', 'Reason', 'P&L'], d.history.slice(-5).reverse().map((x) => h('tr', {}, h('td', {}, tm(x.at)), h('td', {}, x.reason), h('td', { class: 'n ' + cls(x.pnl) }, inr(x.pnl))))) : null)));
  };

  // ---------- 2. Exits & trailing SL ----------
  V.exits = async (root) => {
    const [ex, sls] = await Promise.all([call('exits'), call('slOrders')]); exitNoConfirm = ex.exitNoConfirm;
    const nc = h('input', { type: 'checkbox', checked: ex.exitNoConfirm }); const sg = h('input', { type: 'checkbox', checked: ex.slGuard.on }); const sgs = num(ex.slGuard.afterSec, 50);
    const trailRow = (o) => { const mode = sel([['pct', '%'], ['points', 'points'], ['atr', 'ATR ×']]); const v = num(1, 60); return h('tr', {}, h('td', {}, o.symbol), h('td', {}, o.side), h('td', { class: 'n' }, o.qty), h('td', {}, o.type), h('td', { class: 'n' }, inr(o.trigger)), h('td', { class: 'n' }, o.mods), h('td', {}, o.trailing ? h('span', { class: 'tag pos' }, 'trailing') : [mode, v, h('button', { class: 'pri', onclick: async () => { await call('trailAdd', { orderId: o.id, mode: mode.value, value: Number(v.value) }, 'Trailing started – Jiv modifies the broker SL as price moves.'); render(); } }, 'Trail')])); };
    root.append(head('Exits & trailing SL', h('button', { class: 'kill', onclick: (e) => exitAll(e.isTrusted) }, 'EXIT ALL (Shift+X)')),
      h('div', { class: 'grid g2' },
        card('Exit All', h('p', {}, 'One key cancels every open order and squares off every open position at MARKET with market protection – in parallel, ≤8 orders/s (Kite/SEBI limit is 10).'), h('label', {}, nc, 'Skip my confirm dialog (Shift+X / button fires immediately). LIVE mode still asks the system confirm.'), h('div', {}, h('button', { onclick: async () => { const r = await call('exitPrefs', { exitNoConfirm: nc.checked }, 'Saved'); exitNoConfirm = r.exitNoConfirm; } }, 'Save'))),
        card('SL-limit not-filled guard', h('p', {}, 'If price gaps through an SL-limit order and it is still open after N seconds, Jiv converts it to MARKET (protected) so you are not left unprotected.'), h('div', { class: 'row' }, h('label', {}, sg, 'On'), h('label', {}, 'after', sgs, 'seconds'), h('button', { onclick: () => call('exitPrefs', { slGuard: { on: sg.checked, afterSec: Number(sgs.value) } }, 'Saved') }, 'Save')), note(`Watching ${ex.slGuard.watching.length} SL order(s).`))),
      card('Trailing stop-loss (local engine → real broker SL)', table(['Symbol', 'Side', 'Qty', 'Type', 'Trigger', 'Mods', 'Trail by'], sls.map(trailRow), 'No open SL / SL-M orders placed through Jiv. Place a stop-loss order (or a plan) first.'),
        ex.trails.length ? table(['Order', 'Symbol', 'Mode', 'Value', 'Stop now', 'Mods', ''], ex.trails.map((t) => h('tr', {}, h('td', { class: 'mut' }, t.orderId), h('td', {}, t.sym), h('td', {}, t.mode), h('td', { class: 'n' }, t.value), h('td', { class: 'n' }, inr(t.stop)), h('td', { class: 'n' }, `${t.mods || 0}/25`), h('td', {}, t.active ? h('button', { onclick: async () => { await call('trailRemove', { id: t.id }); render(); } }, 'Stop trailing') : h('span', { class: 'mut' }, t.doneReason || 'done'))))) : null,
        h('p', { class: 'warn' }, ex.note + ' Kite allows about 25 modifications per order; Jiv modifies only when the stop moves by at least one tick.')),
      card(['GTT triggered but REJECTED', h('span', { class: 'grow' }), !J.isLive() && S.ST && S.ST.demoData ? h('button', { class: 'link', onclick: async () => { await call('gttDemoReject'); render(); } }, 'Simulate a rejection (paper)') : null],
        table(['When', 'Symbol', 'Reason', 'Retry order', 'State', ''], ex.gttRejects.map((r) => h('tr', {}, h('td', { class: 'mut' }, tm(r.at)), h('td', {}, r.symbol), h('td', { class: 'dn' }, r.reason), h('td', {}, r.retry ? `${r.retry.transaction_type} ${r.retry.quantity} @ MARKET` : '–'), h('td', {}, h('span', { class: 'tag ' + (r.state === 'new' ? 'hi' : '') }, r.state)),
          h('td', {}, r.state === 'new' ? [h('button', { class: 'sell', onclick: async (e) => { await call('gttRetry', { key: r.key, isTrusted: e.isTrusted }, 'Retry sent.'); render(); } }, 'Retry at market'), h('button', { onclick: async () => { await call('gttDismiss', { key: r.key }); render(); } }, 'Dismiss')] : r.retryOrderId ? h('span', { class: 'mut' }, r.retryOrderId) : null))), 'No rejected GTTs. Jiv checks your GTTs every minute in LIVE mode and alerts you (Windows notification + Telegram if set) when one triggers but its order is rejected.')));
  };

  // ---------- 3. Event Radar ----------
  let radarCats = null; let radarQ = '';
  V.radar = async (root) => {
    const r = await call('radar', { cats: radarCats, q: radarQ }); radarCats = radarCats || r.cats;
    const boxes = r.categories.map((c) => h('label', { class: 'chip' + (radarCats.includes(c.id) ? ' on' : '') }, h('input', { type: 'checkbox', checked: radarCats.includes(c.id), onchange: (e) => { radarCats = e.target.checked ? [...radarCats, c.id] : radarCats.filter((x) => x !== c.id); render(); } }), `${c.label} (${r.counts[c.id] || 0})`));
    const q = h('input', { placeholder: 'Filter text / symbol', value: radarQ, onchange: () => { radarQ = q.value; render(); } });
    const aiOn = h('input', { type: 'checkbox', checked: r.prefs.ai }); const ntf = h('input', { type: 'checkbox', checked: r.prefs.notify });
    const item = (it) => { const ai = h('div', { class: 'mut' }); return h('div', { class: 'ritem' + (it.important ? ' imp' : '') }, h('div', { class: 'row', style: 'margin:0' }, h('span', { class: 'tag ' + (it.important ? 'hi' : '') }, it.catLabel), h('b', {}, it.symbol), h('span', { class: 'mut' }, tm(it.ts)), h('span', { class: 'grow' }), h('span', { class: 'mut' }, it.source), it.url ? h('a', { title: it.url, onclick: () => { navigator.clipboard && navigator.clipboard.writeText(it.url); toast('Source link copied: ' + it.url); } }, 'source ↗') : null,
      r.prefs.ai ? h('button', { class: 'link', onclick: async () => { ai.textContent = 'Sending only this public filing to your AI provider…'; try { const x = await T.invoke('radarAi', { id: it.id }); put(ai, h('div', {}, x.text), h('div', {}, `${x.provider} · source: ${x.url || x.source}`)); } catch (e) { ai.textContent = errText(e); } } }, 'AI summary') : null),
      h('div', {}, it.title), it.detail ? h('div', { class: 'mut', style: 'font-size:12px' }, String(it.detail).slice(0, 260)) : null, ai); };
    root.append(head('Event Radar', h('span', { class: 'mut' }, `updated ${tm(r.at)}`), h('button', { onclick: async (e) => { e.currentTarget.disabled = true; await call('radarRefresh'); render(); } }, '↻ Refresh')),
      h('div', { class: 'row' }, boxes, q),
      h('div', { class: 'grid g2r' }, card(`Watchlist & holdings filings (${r.items.length})`, r.items.length ? r.items.map(item) : h('div', { class: 'empty' }, 'No filings in these categories yet.'), (r.errors || []).length ? note('Some sources failed: ' + r.errors.slice(0, 4).join(' · ')) : null),
        h('div', {}, card('Alerts', h('label', {}, ntf, 'Windows notification for important new filings'), h('br'), h('label', {}, aiOn, 'Optional AI summary button (sends only the public filing text, with its source link)'), h('div', {}, h('button', { onclick: async () => { await call('radarPrefs', { cats: radarCats, notify: ntf.checked, ai: aiOn.checked }, 'Saved'); render(); } }, 'Save')), note(r.note)), telegramCard(r.telegram))));
  };
  function telegramCard(t) {
    const tok = h('input', { type: 'password', placeholder: t.hasToken ? `saved ${t.tokenHint} – blank keeps it` : 'Bot token from @BotFather', style: 'width:260px', autocomplete: 'off' }); const chat = h('input', { value: t.chatId || '', placeholder: 'Your chat id', style: 'width:140px' }); const on = h('input', { type: 'checkbox', checked: t.on });
    const ev = Object.entries(t.events).map(([k, v]) => h('label', {}, h('input', { type: 'checkbox', checked: v, 'data-k': k }), { lock: 'Discipline lock', radar: 'Event Radar', gtt: 'GTT rejected', sl: 'SL guard', oi: 'OI spikes' }[k] || k));
    return card('Telegram alerts (optional, outbound only)', h('div', { class: 'row' }, tok, chat), h('div', { class: 'row' }, h('label', {}, on, 'On'), ev),
      h('div', { class: 'row' }, h('button', { class: 'pri', onclick: async () => { const events = {}; for (const l of ev) { const c = l.querySelector('input'); events[c.dataset.k] = c.checked; } await call('telegramSave', { token: tok.value || '__keep__', chatId: chat.value, on: on.checked, events }, 'Telegram saved (token encrypted).'); tok.value = ''; render(); } }, 'Save'), h('button', { onclick: async () => { const r = await call('telegramTest'); toast(r.ok ? 'Test alert sent.' : 'Test failed: ' + (r.error || 'not set up'), r.ok ? '' : 'err'); } }, 'Send test'), t.hasToken ? h('button', { class: 'danger', onclick: async () => { await call('telegramClear', {}, 'Token removed.'); render(); } }, 'Remove token') : null),
      note(`Uses YOUR bot token (stored encrypted with ${(S.ST && S.ST.secretStore && S.ST.secretStore.label) || 'the OS key store'}, never logged, never shown again, never sent to any AI). ` + t.note));
  }

  // ---------- 4. Workspace ----------
  V.workspace = async (root) => {
    const m = await call('metrics'); const lr = h('input', { type: 'checkbox', checked: m.lowRam }); const hk = h('input', { type: 'checkbox', checked: m.hotkeysOn });
    root.append(head('Workspace & screens'),
      h('div', { class: 'grid g4' }, [['RAM (all Jiv processes)', `${m.memMB} MB`], ['CPU', `${m.cpuPct}%`], ['Windows', `${m.windows} (${m.pops.join(', ') || 'no pop-outs'})`], ['Displays', String(m.displays)]].map(([k, v]) => h('div', { class: 'card stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v)))),
      h('div', { class: 'grid g2' },
        card('Pop-out windows (drag to any monitor)', h('div', { class: 'row' }, [['chart', 'Chart'], ['options', 'Option chain'], ['positions', 'Positions'], ['depth', 'Depth'], ['oipro', 'OI Pro'], ['radar', 'Radar'], ['pulse', 'Pulse']].map(([v, l]) => h('button', { onclick: () => call('popOut', { view: v }) }, '⧉ ' + l))),
          h('div', { class: 'row' }, h('button', { class: 'pri', onclick: async () => { const r = await call('layoutSave', {}); toast(`Layout saved for this screen setup (${r.windows.length} window(s)).`); render(); } }, 'Save layout for these screens'), h('button', { onclick: async () => { const r = await call('layoutRestore'); toast(r.restored ? `Restored ${r.restored} window(s)${r.exact ? '' : ' (closest screen setup)'}` : r.reason); } }, 'Restore layout')),
          table(['Layout', 'Windows', 'Saved', ''], m.layouts.map((l) => h('tr', {}, h('td', {}, l.name, l.key === m.signature ? h('span', { class: 'tag pos' }, 'this setup') : null), h('td', { class: 'n' }, l.windows), h('td', {}, tm(l.savedAt)), h('td', {}, h('button', { class: 'link', onclick: async () => { await call('layoutDelete', { key: l.key }); render(); } }, 'Delete')))), 'No saved layouts yet.'),
          note('Layouts are saved per monitor arrangement and restored automatically when Jiv Trade opens with the same screens.')),
        card('Performance', h('label', {}, lr, 'Low-RAM mode (1 UI update/s instead of 5, fewer chart redraws)'), h('div', {}, h('button', { onclick: async () => { await call('workspacePrefs', { lowRam: lr.checked, hotkeys: hk.checked }, 'Saved'); render(); } }, 'Save')),
          kv([['Tick feed', `${m.feed.connections}/${m.feed.maxConnections} WebSocket · ${m.feed.instruments} instruments (max ${m.feed.maxPerConnection.toLocaleString('en-IN')} each)`]]), note(m.feed.note),
          h('h4', {}, 'Global hotkeys'), h('label', {}, hk, 'Enable system-wide hotkeys'), table(['Keys', 'Action'], m.hotkeys.map((x) => h('tr', {}, h('td', {}, h('span', { class: 'tag' }, x.keys)), h('td', {}, x.action === 'exitAll' ? 'Exit All (asks to confirm)' : x.action === 'kill' ? 'Kill switch' : x.action === 'main' ? 'Show Jiv Trade' : 'Pop out ' + x.action)))))));
  };

  // ---------- 5. Tip check ----------
  V.tipcheck = async (root) => {
    const ta = h('textarea', { rows: 6, style: 'width:100%', placeholder: 'Paste a WhatsApp / Telegram / X stock tip here, e.g. "🚀 BUY XYZ @ 42 target 80 in 2 weeks, operator news, 100% sure"' }); const out = h('div');
    const run = async () => { if (!ta.value.trim()) return; put(out, h('div', { class: 'mut' }, 'Checking…')); try { const r = await T.invoke('tipCheck', { text: ta.value }); put(out,
      h('div', { class: 'row' }, h('span', { class: 'rb big ' + (r.worst >= 60 ? 'extreme' : r.worst >= 35 ? 'high' : r.worst >= 15 ? 'medium' : 'low') }, r.verdict), h('span', { class: 'tag' }, `tip text score ${r.tipScore}`), h('span', { class: 'advice' }, r.label)),
      r.claims.length ? card('Red-flag phrases in the tip', h('ul', {}, r.claims.map((c) => h('li', { class: 'warn' }, c.text || c)))) : null,
      card('Stocks mentioned', table(['Symbol', 'LTP', 'Tip buy vs LTP', 'Risk', 'Top flags'], r.stocks.map((s) => h('tr', {}, h('td', {}, s.symbol), h('td', { class: 'n' }, inr(s.ltp)), h('td', { class: 'n' }, s.vsBuy != null ? pct(s.vsBuy) : '–'), h('td', {}, s.badge ? h('span', { class: 'rb ' + s.badge.level }, `${s.badge.score} ${s.badge.level}`) : s.unknown ? 'unknown symbol' : '–'), h('td', { class: 'mut' }, s.badge ? s.badge.flags.slice(0, 3).map((f) => f.text).join(' · ') : ''))), 'No listed symbol recognised in the text.')),
      h('div', { class: 'sebi' }, r.warning)); } catch (e) { put(out, h('div', { class: 'dn' }, errText(e))); } };
    root.append(head('Tip check', h('span', { class: 'advice' }, 'Data flags, not advice')), card('Is this tip a pump-and-dump?', ta, h('div', { class: 'row' }, h('button', { class: 'pri', onclick: run }, 'Check tip')), note('Runs locally on your PC – the tip text is not sent anywhere.')), out);
    S.tipcheckSet = (t) => { ta.value = t; run(); };
  };

  // ---------- 6. OI Pro ----------
  let oiSym = 'NIFTY';
  V.oipro = async (root) => {
    const symS = sel(['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY'], oiSym); symS.addEventListener('change', () => { oiSym = symS.value; render(); });
    let d; try { d = await T.invoke('oiPro', { symbol: oiSym }); } catch (e) { root.append(head('OI Pro', symS), card(null, h('div', { class: 'dn' }, errText(e)), note('NSE option-chain data could not be read right now.'))); return; }
    const part = await safe(T.invoke('participantOi'));
    const mx = Math.max(1, ...d.rows.map((r) => Math.max(Math.abs(r.ce.chg), Math.abs(r.pe.chg))));
    const bar = (v, w, c) => h('div', { class: 'oib ' + c, style: `width:${Math.round(Math.abs(w) * 100)}%` });
    const rows = d.rows.map((r) => h('tr', { class: r.atm ? 'atm' : '' }, h('td', { class: 'n' }, r.ce.oi.toLocaleString('en-IN')), h('td', { class: 'n ' + cls(r.ce.chg) }, (r.ce.chg > 0 ? '+' : '') + r.ce.chg.toLocaleString('en-IN')), h('td', { style: 'width:22%' }, h('div', { class: 'oiw rtl' }, bar(r.ce.oi, r.ceW, 'ce'), bar(0, r.ce.chg / mx * 0.9, 'chg'))), h('td', { class: 'strike' }, String(r.strike)), h('td', { style: 'width:22%' }, h('div', { class: 'oiw' }, bar(r.pe.oi, r.peW, 'pe'), bar(0, r.pe.chg / mx * 0.9, 'chg'))), h('td', { class: 'n ' + cls(r.pe.chg) }, (r.pe.chg > 0 ? '+' : '') + r.pe.chg.toLocaleString('en-IN')), h('td', { class: 'n' }, r.pe.oi.toLocaleString('en-IN'))));
    const chartEl = h('div', { class: 'oichart' });
    root.append(head('OI Pro', symS, h('span', { class: 'mut' }, d.source), h('button', { onclick: render }, '↻')),
      h('div', { class: 'grid g4' }, [['Spot', inr(d.spot)], ['PCR (OI)', d.totals.pcr], ['PCR of OI change', d.totals.pcrChg], ['Support / Resistance (max OI)', `${d.support || '–'} / ${d.resistance || '–'}`]].map(([k, v]) => h('div', { class: 'card stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v == null ? '–' : String(v))))),
      h('div', { class: 'grid g2r' }, card(`OI profile & per-strike change · ${d.expiry}`, h('table', { class: 'oit' }, h('thead', {}, h('tr', {}, ['CE OI', 'CE chg', 'Calls', 'Strike', 'Puts', 'PE chg', 'PE OI'].map((x) => h('th', { class: 'n' }, x)))), h('tbody', {}, rows)), note('Bars: total OI (red calls / green puts) with the change overlay. ATM row highlighted.')),
        h('div', {}, card('Intraday OI change & PCR trend', chartEl), card('OI spikes', table(['Strike', 'Side', 'Change', '%'], d.spikes.map((s) => h('tr', {}, h('td', {}, s.strike), h('td', {}, s.side), h('td', { class: 'n ' + cls(s.delta) }, s.delta.toLocaleString('en-IN')), h('td', { class: 'n' }, s.pct + '%'))), 'No spikes since the last snapshot.'), note(`Alert when a strike's OI moves ≥${d.alerts.pct}% and ≥${d.alerts.minAbs.toLocaleString('en-IN')} contracts.`)),
          part ? card(`Participant-wise OI (${part.date || ''})`, table(['Who', 'Index fut (net)', 'Index calls (net)', 'Index puts (net)', 'Long/short fut'], Object.entries(part.net).map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', { class: 'n ' + cls(v.indexFut) }, v.indexFut.toLocaleString('en-IN')), h('td', { class: 'n ' + cls(v.indexCall) }, v.indexCall.toLocaleString('en-IN')), h('td', { class: 'n ' + cls(v.indexPut) }, v.indexPut.toLocaleString('en-IN')), h('td', { class: 'n' }, v.longShortRatio != null ? v.longShortRatio : '–')))), note(part.source + '. Published by NSE after ~19:00.')) : null)),
      h('div', { class: 'advice' }, d.label));
    drawSeries(chartEl, d.series);
  };
  let ownCharts = [];
  function dropOwn() { for (const c of ownCharts) { try { c.remove(); } catch { /* ignore */ } } ownCharts = []; }
  function drawSeries(el, series) {
    const LC = window.LightweightCharts; if (!LC || !series || series.length < 2) { el.textContent = 'Collecting snapshots…'; return; } dropOwn();
    const c = LC.createChart(el, { autoSize: true, layout: { background: { color: 'transparent' }, textColor: getComputedStyle(document.body).getPropertyValue('--mut') }, grid: { vertLines: { visible: false }, horzLines: { color: getComputedStyle(document.body).getPropertyValue('--line') } }, timeScale: { timeVisible: true } }); ownCharts.push(c);
    const tt = (s) => Math.floor(s.t / 1000) + 19800; const seen = new Set(); const ss = series.filter((s) => { const k = tt(s); if (seen.has(k)) return false; seen.add(k); return true; });
    c.addSeries(LC.LineSeries, { color: '#e5484d', lineWidth: 2, title: 'CE OI chg' }).setData(ss.map((s) => ({ time: tt(s), value: s.ceChg })));
    c.addSeries(LC.LineSeries, { color: '#14a06b', lineWidth: 2, title: 'PE OI chg' }).setData(ss.map((s) => ({ time: tt(s), value: s.peChg })));
    const p = c.addSeries(LC.LineSeries, { color: '#3d7bf7', lineWidth: 1, priceScaleId: 'left', title: 'PCR' }); p.setData(ss.filter((s) => s.pcr != null).map((s) => ({ time: tt(s), value: s.pcr }))); c.priceScale('left').applyOptions({ visible: true }); c.timeScale().fitContent();
  }

  // ---------- 7. Ledger & tax ----------
  let fySel = null;
  V.ledger = async (root) => {
    const d = await call('ledger', { fy: fySel }); fySel = d.fy; const R = d.report;
    const fy = sel(d.fys, d.fy); fy.addEventListener('change', () => { fySel = fy.value; render(); });
    const file = h('input', { type: 'file', accept: '.csv,text/csv', multiple: true, style: 'display:none', onchange: async () => { for (const f of file.files) { const text = await f.text(); try { const r = await T.invoke('ledgerImport', { name: f.name, text }); toast(`${f.name}: ${r.kind}, ${r.added} new row(s)${r.warnings.length ? ' · ' + r.warnings[0] : ''}`); } catch (e) { toast(`${f.name}: ${errText(e)}`, 'err'); } } render(); } });
    const sec = (k, x, extra) => h('div', { class: 'card stat' }, h('div', { class: 'k' }, k), h('div', { class: 'v ' + cls(x.net) }, rs(x.net)), h('div', { class: 's mut' }, `${x.trades} trade(s) · gross ${rs(x.gross)}${extra || ''}`));
    const hm = d.heatmap; const hmMax = Math.max(1, ...hm.grid.flat().map((c) => Math.abs(c.pnl)));
    root.append(head('Ledger & tax P&L', fy, h('button', { class: 'pri', onclick: () => file.click() }, 'Import Zerodha Console CSV'), file, !J.isLive() && S.ST && S.ST.demoData ? h('button', { onclick: async () => { await call('ledgerDemo', {}, 'Demo tradebook loaded.'); render(); } }, 'Load demo') : null, h('button', { onclick: async () => { const r = await call('ledgerExport', { fy: d.fy }); if (r && r.path) toast('Saved ' + r.path); } }, 'Export CSV'), h('button', { class: 'danger', onclick: async () => { if (confirm('Clear all imported ledger data?')) { await call('ledgerClear'); render(); } } }, 'Clear')),
      h('div', { class: 'disclaimer', style: 'margin:0 0 12px;padding:8px 12px' }, `${d.label} Imported: ${d.counts.trades} trades, ${d.counts.pnl} P&L rows, ${d.counts.ledgerRows} ledger rows. Console ▸ Reports ▸ Tradebook (Equity + F&O) gives the best results.`),
      h('div', { class: 'grid g4' }, sec('Intraday equity (speculative)', R.speculative, ' · slab rate'), sec('F&O (non-speculative business)', R.fno, ` · turnover ${rs(R.fno.turnover)}`), sec('STCG (equity < 12 m)', R.stcg, ` · STT ${rs(R.stcg.sttNotDeductible)} not deductible`), sec('LTCG (equity ≥ 12 m)', R.ltcg, ` · exemption ${rs(R.ltcgExemption)}`)),
      h('div', { class: 'grid g2' },
        card(`Tax estimate FY ${R.fy}`, kv([['STCG taxable', rs(R.stcgTaxable)], ['Est. STCG tax', rs(R.taxEstimate.stcg)], ['LTCG taxable (after exemption)', rs(R.ltcgTaxable)], ['Est. LTCG tax', rs(R.taxEstimate.ltcg)], ['Dividends', rs(R.dividends)], ['Carry-forward LTCL', rs(R.carryForward.ltcl)], ['Speculative loss c/f', rs(R.carryForward.speculativeLoss)], ['F&O loss c/f', rs(R.carryForward.fnoLoss)]]), note(R.taxEstimate.note + ' Grandfathering (pre-2018 FMV) is not applied.')),
        card('Tax-loss harvesting ideas', table(['Symbol', 'Qty', 'Buy', 'LTP', 'Loss', 'Kind', 'Est. tax saved'], d.harvest.map((x) => h('tr', { title: x.note }, h('td', {}, x.symbol), h('td', { class: 'n' }, x.qty), h('td', { class: 'n' }, inr(x.buy)), h('td', { class: 'n' }, inr(x.ltp)), h('td', { class: 'n dn' }, inr(x.loss)), h('td', {}, x.kind), h('td', { class: 'n up' }, rs(x.estTaxSaved)))), 'No open lots below cost (needs live prices for your holdings).'), note('Ideas only. Check wash-sale-like rules do not apply in India but intent matters – speak to a CA.'))),
      h('div', { class: 'grid g2' },
        card('When do you lose money? (weekday × time, IST)', h('table', { class: 'heat' }, h('thead', {}, h('tr', {}, h('th', {}, ''), hm.slots.map((s) => h('th', {}, s)))), h('tbody', {}, hm.days.map((dn, i) => h('tr', {}, h('th', {}, dn), hm.grid[i].map((c) => h('td', { title: `${c.n} trade(s) · ${J.rupee(c.pnl)}`, style: c.n ? `background:${c.pnl >= 0 ? 'rgba(20,160,107,' : 'rgba(229,72,77,'}${(0.15 + 0.75 * Math.abs(c.pnl) / hmMax).toFixed(2)})` : '' }, c.n ? inr(c.pnl, 0) : '')))))), note('Intraday + F&O round trips by entry slot, plus Jiv journal trades.')),
        card('Slippage (expected vs fill, Jiv orders)', kv([['Total cost', rs(d.slippage.totalCost)], ['Average', d.slippage.avgBps != null ? d.slippage.avgBps + ' bps' : '–']]), table(['Symbol', 'Side', 'Expected', 'Fill', 'Cost'], d.slippage.worst.map((x) => h('tr', {}, h('td', {}, x.symbol), h('td', {}, x.side), h('td', { class: 'n' }, inr(x.expected)), h('td', { class: 'n' }, inr(x.fill)), h('td', { class: 'n ' + cls(-x.cost) }, inr(x.cost)))), 'No filled Jiv orders with an expected price yet.'))),
      card('Per-stock timeline & intent tags', table(['Symbol', 'Events', 'Intent', ''], d.symbols.map((s) => { const tg = sel(d.tags.map((t) => [t, t || '—']), s.tag); tg.addEventListener('change', () => call('ledgerTag', { symbol: s.symbol, tag: tg.value }, 'Tagged')); return h('tr', {}, h('td', {}, s.symbol), h('td', { class: 'n' }, s.events), h('td', {}, tg), h('td', {}, h('button', { class: 'link', onclick: () => timeline(s.symbol) }, 'Timeline'))); }), 'Import a Console tradebook CSV to build your ledger.')),
      card(`Closed trades FY ${R.fy} (${R.pieces.length})`, table(['Symbol', 'Class', 'Buy date', 'Sell date', 'Qty', 'Buy', 'Sell', 'Gross', 'Charges'], R.pieces.slice(0, 80).map((p) => h('tr', {}, h('td', {}, p.symbol), h('td', {}, h('span', { class: 'tag' }, p.cls)), h('td', {}, p.buyDate || ''), h('td', {}, p.sellDate || p.closeDate || ''), h('td', { class: 'n' }, p.qty), h('td', { class: 'n' }, inr(p.buy)), h('td', { class: 'n' }, inr(p.sell)), h('td', { class: 'n ' + cls(p.gross) }, inr(p.gross)), h('td', { class: 'n' }, inr(p.charges)))), 'No closed trades in this FY.')));
  };
  async function timeline(symbol) { const t = await call('ledgerTimeline', { symbol }); showModal(`${symbol} – timeline`, h('div', {}, table(['Date', 'Event', 'Qty', 'Price', 'Note'], t.events.map((e) => h('tr', {}, h('td', {}, e.date), h('td', {}, e.type || e.side), h('td', { class: 'n' }, e.qty != null ? e.qty : ''), h('td', { class: 'n' }, e.price != null ? inr(e.price) : ''), h('td', { class: 'mut' }, e.note || ''))), 'No events.'), note('Bonus / split adjustments come from the corporate-action rows in your imported files.'))); }

  // ---------- 8. Market Pulse & bar replay ----------
  V.pulse = async (root) => {
    dropOwn(); const p = await call('pulse', {}); const rp = await safe(T.invoke('replayState'));
    const qCol = { leading: 'pos', improving: 'acc', weakening: 'hi', lagging: 'neg', unknown: '' };
    const heat = h('div', { class: 'heatgrid' }, p.sectors.map((s) => h('div', { class: 'hcell', title: `${s.index}: 1D ${pct(s.d1)} · 1W ${pct(s.w1)} · 1M ${pct(s.m1)} · ${s.quadrant}`, style: `background:${(s.d1 || 0) >= 0 ? 'rgba(20,160,107,' : 'rgba(229,72,77,'}${Math.min(0.9, 0.18 + Math.abs(s.d1 || 0) / 3).toFixed(2)})` }, h('b', {}, s.name), h('span', {}, pct(s.d1)))));
    const quad = h('div', { class: 'quad' }, ['leading', 'improving', 'weakening', 'lagging'].map((q) => h('div', { class: 'q ' + q }, h('div', { class: 'mut' }, q.toUpperCase()), p.sectors.filter((s) => s.quadrant === q).map((s) => h('span', { class: 'tag ' + qCol[q] }, s.name)))));
    const rpBox = h('div'); const chartEl = h('div', { class: 'replaychart' });
    root.append(head('Market Pulse', h('span', { class: 'mut' }, p.source), h('button', { onclick: async () => { await call('pulse', { refresh: true }); render(); } }, '↻')),
      h('div', { class: 'grid g2' }, card(['Sector heatmap (1 day)', p.nifty ? h('span', { class: 'mut' }, ` NIFTY ${pct(p.nifty.d1)}`) : null], heat), card('Sector rotation (vs NIFTY: 1M strength × 1W momentum)', quad)),
      h('div', { class: 'grid g2' }, card('FII / DII flows', h('div', { class: 'strong', style: 'font-size:15px;margin-bottom:8px' }, p.flows.text), p.flows.fii ? kv([['FII buy', `${J.rupee(p.flows.fii.buy, 0)} Cr`], ['FII sell', `${J.rupee(p.flows.fii.sell, 0)} Cr`], ['DII buy', p.flows.dii ? `${J.rupee(p.flows.dii.buy, 0)} Cr` : '–'], ['DII sell', p.flows.dii ? `${J.rupee(p.flows.dii.sell, 0)} Cr` : '–']]) : null, note('Provisional cash-market figures (NSE).')),
        card('Why is it moving? (watchlist)', table(['Symbol', 'Chg', 'Likely reason'], p.why.map((w) => h('tr', {}, h('td', {}, w.symbol), h('td', { class: 'n ' + cls(w.chgPct) }, pct(w.chgPct)), h('td', {}, w.line))), 'Waiting for ticks…'))),
      card(['Bar replay (paper practice)', h('span', { class: 'grow' }), h('span', { class: 'advice' }, 'Nothing is sent to any broker')], rpBox, chartEl),
      h('div', { class: 'advice' }, p.label));
    drawReplay(rpBox, chartEl, rp);
  };
  function drawReplay(box, chartEl, st) {
    const symIn = h('input', { value: (st && st.symbol) || (S.selected && S.selected.tradingsymbol) || '', placeholder: 'Symbol, e.g. RELIANCE', style: 'width:160px' }); const iv = sel([['5minute', '5m'], ['15minute', '15m'], ['day', '1D']], (st && st.interval) || 'day'); const qty = num(10, 60);
    const upd = (s) => { drawReplay(box, chartEl, s); };
    const ctl = h('div', { class: 'row' }, symIn, iv, h('button', { class: 'pri', onclick: async () => upd(await call('replayStart', { exchange: 'NSE', tradingsymbol: symIn.value.trim().toUpperCase(), interval: iv.value, start: 60 })) }, st ? 'Restart' : 'Start replay'),
      st ? [h('button', { onclick: async () => upd(await call('replayStep', { n: 1 })) }, '▶ 1 bar'), h('button', { onclick: async () => upd(await call('replayStep', { n: 10 })) }, '⏩ 10'), h('label', {}, 'Qty', qty), h('button', { class: 'buy', onclick: async () => upd(await call('replayOrder', { side: 'BUY', qty: Number(qty.value), type: 'MARKET' })) }, 'Buy'), h('button', { class: 'sell', onclick: async () => upd(await call('replayOrder', { side: 'SELL', qty: Number(qty.value), type: 'MARKET' })) }, 'Sell')] : null);
    put(box, ctl, st ? kv([['Bar', `${st.i + 1} / ${st.total}`], ['Position', `${st.pos} @ ${inr(st.avg)}`], ['Realised', rs(st.realised), cls(st.realised)], ['Unrealised', rs(st.unrealised), cls(st.unrealised)], ['Trades', String((st.trades || []).length)]]) : note('Replays past candles one by one: practise entries and exits without seeing the future. Orders fill on the next bar.'), st ? note(st.note) : null);
    const LC = window.LightweightCharts; if (!st || !LC) { chartEl.replaceChildren(); return; }
    dropOwn(); chartEl.replaceChildren(); const c = LC.createChart(chartEl, { autoSize: true, layout: { background: { color: 'transparent' }, textColor: getComputedStyle(document.body).getPropertyValue('--mut') }, grid: { vertLines: { visible: false }, horzLines: { color: getComputedStyle(document.body).getPropertyValue('--line') } }, timeScale: { timeVisible: st.interval !== 'day' } }); ownCharts.push(c);
    const s = c.addSeries(LC.CandlestickSeries, { upColor: '#14a06b', downColor: '#e5484d', borderVisible: false, wickUpColor: '#14a06b', wickDownColor: '#e5484d' }); s.setData(st.candles); c.timeScale().fitContent();
    if (st.pos && st.avg) s.createPriceLine({ price: st.avg, color: '#3d7bf7', title: 'avg', lineStyle: 2 });
  }

  // ---------- Settings additions: RAM/CPU, low-RAM, Telegram ----------
  const baseSettings = V.settings;
  V.settings = async (root) => {
    await baseSettings(root);
    const m = await safe(T.invoke('metrics')); const t = await safe(T.invoke('telegram'));
    const lr = h('input', { type: 'checkbox', checked: m && m.lowRam });
    root.append(h('div', { class: 'grid g2' }, m ? card('Performance (v0.6)', kv([['RAM', `${m.memMB} MB`], ['CPU', `${m.cpuPct}%`], ['Windows', String(m.windows)], ['Tick feed', `${m.feed.instruments} instruments on ${m.feed.connections} WebSocket`]]), h('label', {}, lr, 'Low-RAM mode'), h('button', { onclick: () => call('workspacePrefs', { lowRam: lr.checked }, 'Saved') }, 'Save'), h('button', { class: 'link', onclick: () => go('workspace') }, 'Workspace & screens →')) : null, t ? telegramCard(t) : null));
  };
})();
