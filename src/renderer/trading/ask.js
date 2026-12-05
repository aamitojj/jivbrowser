'use strict';
/* Floating assistant shared by all Trading views. Tickets use the renderer’s existing confirmation cards. */
(function () {
  const J = window.J;
  const { T, h, errText } = J;
  const views = new Set(['dash', 'chart', 'study', 'tomorrow', 'planner', 'goal', 'scanner', 'orders', 'positions', 'holdings', 'settings']);
  let panel, log, input, launcher, sendButton, busy = false;
  let returnFocus;

  function bubble(role, text, node) {
    const b = h('div', { class: 'ask-msg ' + role }, text ? h('div', { class: 'ask-txt' }, text) : null, node || null);
    log.append(b);
    log.scrollTop = log.scrollHeight;
    return b;
  }
  const ctx = {
    send: (text) => send(text),
    confirm: (order) => T.invoke('chatConfirm', order),
    cancel: (order) => T.invoke('chatCancel', order),
    onReply: (reply) => show(reply),
  };
  function show(reply) {
    if (!reply) return;
    const data = reply.trade;
    if (views.has(data?.view)) J.go(data.view);
    const node = data && window.JivChatCards?.render(data, ctx);
    const text = node && data.kind === 'ticket' ? 'Review this ticket before confirming.' : node && data.kind === 'ideas' ? 'Trade ideas' : node ? '' : reply.text;
    const response = bubble('bot' + (data?.kind === 'error' ? ' err' : ''), text, node);
    if (reply.provider) response.append(h('small', { class: 'mut' }, reply.provider));
  }
  function toggle(open = panel?.hidden !== false) {
    if (!panel) mount();
    if (open && panel.hidden) returnFocus = document.activeElement;
    panel.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    if (open) {
      input.focus();
      log.scrollTop = log.scrollHeight;
    } else if (returnFocus?.isConnected && !panel.contains(returnFocus)) returnFocus.focus();
    else launcher.focus();
  }
  async function send(raw) {
    const text = String(raw || '').trim();
    if (!text || busy) return;
    if (!panel || panel.hidden) toggle(true);
    bubble('me', text);
    input.value = '';
    busy = true;
    sendButton.disabled = true;
    const wait = bubble('bot mut', 'Thinking…');
    try {
      if (/^(approve|ok|yes|go)\b.*\b(plan|goal)\b/i.test(text)) {
        J.go('goal');
        bubble('bot', 'Review and approve the Daily Goal plan on its screen.');
      } else if (/^daily goal(?: status)?[.!?]*$/i.test(text)) {
        await goalCard();
      } else {
        const selected = J.S.selected;
        const reply = await T.invoke('chat', { text, context: { tab: J.S.tab, symbol: selected?.tradingsymbol, exchange: selected?.exchange } });
        show(reply || { text: 'Try asking a question or typing “help”.' });
      }
    } catch (e) {
      bubble('bot err', errText(e));
    } finally {
      wait.remove();
      busy = false;
      sendButton.disabled = false;
      log.scrollTop = log.scrollHeight;
    }
  }
  async function goalCard() {
    let g = null; try { g = await T.invoke('goalState'); } catch { /* ignore */ }
    const s = (g && g.settings) || {}; const p = g && g.plan; const r = g && g.run;
    const line = r && r.state === 'running' ? `Daily Goal is RUNNING (${g.mode.toUpperCase()}): net ${J.rupee(r.pnl.net, 0)} of ${J.rupee(s.target, 0)} target, max loss ${J.rupee(s.maxLoss, 0)}.`
      : p && !p.approvedAt ? `Today's plan is ready: ${p.trades.length} trade(s), ~${J.rupee(p.totals.target, 0)} at targets, ${J.rupee(p.totals.stop, 0)} at stops (after charges). Review it and click Approve on the Daily Goal tab.`
        : `Daily Goal: set a target (now ${J.rupee(s.target || 1000, 0)}) and a max loss (${J.rupee(s.maxLoss || 500, 0)}); Jiv builds a small plan from the scanners and, after ONE approval click from you, runs it in ${g && g.mode === 'live' ? 'LIVE' : 'PAPER'} with stop-losses, a goal lock and a loss lock.`;
    return bubble('bot', line, h('div', { class: 'row' }, h('button', { class: 'pri', onclick: (e) => { if (e.isTrusted) J.go('goal'); } }, '🎯 Open Daily Goal'), h('span', { class: 'mut' }, 'No fixed daily income is guaranteed – most days will not hit the target exactly.')));
  }

  function mount() {
    launcher = h('button', { class: 'ask-launch pri', 'data-local-hotkeys': '', 'aria-expanded': 'false', 'aria-controls': 'ask-panel',
      onclick: () => toggle() }, 'Ask Jiv');
    log = h('div', { class: 'ask-log', role: 'log', 'aria-label': 'Conversation', 'aria-live': 'polite' });
    input = h('textarea', { class: 'ask-in', rows: 2, maxlength: 2000, placeholder: 'Ask a question or enter a trade command',
      'aria-label': 'Message Ask Jiv', onkeydown: (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.isTrusted) {
          e.preventDefault();
          send(input.value);
        }
      } });
    sendButton = h('button', { class: 'pri', onclick: (e) => { if (e.isTrusted) send(input.value); } }, 'Send');
    panel = h('section', { id: 'ask-panel', class: 'ask-panel', 'data-local-hotkeys': '', hidden: true, 'aria-labelledby': 'ask-title',
      onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); toggle(false); } } },
    h('header', { class: 'ask-head' }, h('strong', { id: 'ask-title' }, 'Ask Jiv'),
      h('button', { class: 'ask-close', 'aria-label': 'Close Ask Jiv', onclick: () => toggle(false) }, '×')),
    log,
    h('div', { class: 'ask-compose' },
      h('div', { class: 'ask-chips' }, [['Profit plan', 'I want ₹2,000 profit today'], ['Open orders', 'Show open orders'], ['Daily Goal', 'Daily Goal']].map(([label, prompt]) =>
        h('button', { onclick: (e) => { if (e.isTrusted) { input.value = prompt; input.focus(); } } }, label))),
      h('div', { class: 'ask-row' }, input, sendButton),
      h('div', { class: 'mut ask-note' }, 'General questions use your connected AI. Orders need your confirmation.')));
    document.body.append(panel, launcher);
    bubble('bot', 'Ask about trading, how Jiv works, or what’s in your plan.');
  }
  J.V.ask = () => toggle(true);
  J.askToggle = toggle;
  J.askSend = send;
  mount();
})();
