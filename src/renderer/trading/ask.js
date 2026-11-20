'use strict';
/* Jiv Trade – "Ask Jiv" tab: plain-language trade ideas and orders by chat command. Every order becomes a ticket
   that YOU confirm (click Confirm, or type "confirm"); main re-checks real input, nonce, expiry, mode and price drift. */
(function () {
  const J = window.J; const { T, h, card, toast, errText } = J;
  let box = null; let input = null;
  function bubble(role, text, node) {
    const b = h('div', { class: 'ask-msg ' + role }, text ? h('div', { class: 'ask-txt' }, text) : null, node || null);
    box.append(b); box.scrollTop = 1e9; return b;
  }
  const ctx = {
    send: (t) => send(t),
    confirm: (o) => T.invoke('chatConfirm', o),
    cancel: (o) => T.invoke('chatCancel', o),
    onReply: (r) => show(r),
  };
  function show(r) {
    if (!r) return;
    const node = r.trade && window.JivChatCards ? window.JivChatCards.render(r.trade, ctx) : null;
    if (!node) return bubble('bot' + (r.trade && r.trade.kind === 'error' ? ' err' : ''), r.text || '');
    const lead = r.trade.kind === 'ideas' ? (/^In short:/.test(r.text || '') ? String(r.text).split('\n\n')[0] : r.trade.head ? '' : 'Here are some ideas in simple words:') : r.trade.kind === 'ticket' ? 'Order ticket – check it, then Confirm (nothing is sent until you do):' : '';
    return bubble('bot', lead, node);
  }
  async function send(text) {
    text = String(text || '').trim(); if (!text) return; bubble('me', text); if (input) input.value = '';
    if (/^(approve|ok|yes|go)\b.*\b(plan|goal)\b/i.test(text)) return bubble('bot', 'A Daily Goal plan can only be approved by YOU clicking "Approve plan" on the Daily Goal tab – chat (and the AI) can never approve it.', h('button', { class: 'pri', onclick: (e) => { if (e.isTrusted) J.go('goal'); } }, '🎯 Open Daily Goal'));
    if (/daily goal|goal mode|daily target|(earn|make)\s*(₹|rs\.?\s*)?\d[\d,]*\s*(a|per|every)\s*day/i.test(text)) return goalCard();
    const wait = bubble('bot', '…');
    try { const r = await T.invoke('chat', { text }); wait.remove(); show(r || { text: 'I didn\'t get that – try "help".' }); } catch (e) { wait.remove(); bubble('bot err', errText(e)); }
  }
  async function goalCard() {
    let g = null; try { g = await T.invoke('goalState'); } catch { /* ignore */ }
    const s = (g && g.settings) || {}; const p = g && g.plan; const r = g && g.run;
    const line = r && r.state === 'running' ? `Daily Goal is RUNNING (${g.mode.toUpperCase()}): net ${J.rupee(r.pnl.net, 0)} of ${J.rupee(s.target, 0)} target, max loss ${J.rupee(s.maxLoss, 0)}.`
      : p && !p.approvedAt ? `Today's plan is ready: ${p.trades.length} trade(s), ~${J.rupee(p.totals.target, 0)} at targets, ${J.rupee(p.totals.stop, 0)} at stops (after charges). Review it and click Approve on the Daily Goal tab.`
        : `Daily Goal: set a target (now ${J.rupee(s.target || 1000, 0)}) and a max loss (${J.rupee(s.maxLoss || 500, 0)}); Jiv builds a small plan from the scanners and, after ONE approval click from you, runs it in ${g && g.mode === 'live' ? 'LIVE' : 'PAPER'} with stop-losses, a goal lock and a loss lock.`;
    return bubble('bot', line, h('div', { class: 'row' }, h('button', { class: 'pri', onclick: (e) => { if (e.isTrusted) J.go('goal'); } }, '🎯 Open Daily Goal'), h('span', { class: 'mut' }, 'No fixed daily income is guaranteed – most days will not hit the target exactly.')));
  }
  const CHIPS = ['What should I buy today?', '🎯 Daily Goal', 'Ideas for tomorrow', 'Smallcap ideas', 'Midcap ideas', 'Should I buy INFY?', 'Exit all positions', 'help'];
  J.V.ask = async (root) => {
    if (!box) {
      box = h('div', { class: 'ask-log' });
      bubble('bot', 'Namaste! Ask me what to buy or sell, or tell me an order like "buy 10 TATAPOWER at 412 sl 405 target 430". I show the price, stop-loss, targets, quantity and how much you can make or lose after charges – and nothing is sent until you confirm the ticket. Ideas, not investment advice.');
    }
    input = h('input', { class: 'ask-in', placeholder: 'e.g. what should I buy today?  ·  buy 5 INFY below 1450 sl 1420 tomorrow  ·  place idea 1', maxlength: 300, onkeydown: (e) => { if (e.key === 'Enter' && e.isTrusted) { e.preventDefault(); send(input.value); } } });
    root.append(card(['💬 Ask Jiv ', h('span', { class: 'muted' }, '– ideas & orders in plain words (you confirm every order)')],
      box,
      h('div', { class: 'ask-chips' }, CHIPS.map((c) => h('button', { onclick: (e) => { if (e.isTrusted) send(c); } }, c))),
      h('div', { class: 'ask-row' }, input, h('button', { class: 'pri', onclick: (e) => { if (e.isTrusted) send(input.value); } }, 'Send'))));
    setTimeout(() => { box.scrollTop = 1e9; input.focus(); }, 0);
  };
  J.askSend = send; void toast;
})();
