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
    const wait = bubble('bot', '…');
    try { const r = await T.invoke('chat', { text }); wait.remove(); show(r || { text: 'I didn\'t get that – try "help".' }); } catch (e) { wait.remove(); bubble('bot err', errText(e)); }
  }
  const CHIPS = ['What should I buy today?', 'Ideas for tomorrow', 'Smallcap ideas', 'Midcap ideas', 'Should I buy INFY?', 'Exit all positions', 'help'];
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
