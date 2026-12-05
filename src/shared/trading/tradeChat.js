'use strict';
/**
 * Trading chat: plain-language trade ideas + orders by chat command, for the main-window chat dock and the Trading
 * window's "Ask Jiv" tab. Runs in the MAIN process; everything is deterministic (chatParse + advisor + TicketBook);
 * an AI may only re-phrase idea text (number-checked) or, as a fallback, extract order fields (strictly validated).
 *
 * Safety model
 *  - nothing is sent from handle(): orders become a TICKET the user must confirm (click on the card, or typing
 *    "confirm"/"yes" as the next message on the same surface); confirm() requires origin === 'user' + a real input event
 *  - tickets expire after 2 min, are single-use, refuse if paper/live mode changed, and re-quote on price drift
 *  - execution goes through deps.execute → host → Planner / Executor, i.e. RiskGuard limits, kill switch, rate
 *    limits, market-hours/AMO checks and the audit log all apply; LIVE also shows the native confirmation dialog
 */
const P = require('./chatParse');
const A = require('./advisor');
const { TicketBook } = require('./tickets');

const r05 = (x) => Math.round(x * 20) / 20;
const IDEAS_TTL = 30 * 60e3;
const DOCK_IDEAS_RE = /^(?:so\s+)?(?:what|which)\s+(?:should|to|can|do)\s+i\s+(?:buy|sell|trade)(?:\s+(?:today|tomorrow|now|kal|aaj|this week))?\s*\??$/i;
const TRADE_HINT = /\b(stocks?|shares?|nse|bse|nifty|sensex|smallcap|small cap|midcap|mid cap|intraday|delivery|swing|trade|trading|invest\w*|zerodha|kite|portfolio|positions?|holdings?|stop\s*-?\s*loss|stoploss)\b/i;
const ORDERISH = /\b(buy|sell|get|purchase|kharid\w*|bech\w*|short|order|lelo|le lo)\b/i;
const HARD_REFUSAL = /confirm" inside|both BUY and SELL|could not tell which stock/;

const HELP = [
  'I can suggest trades in simple words and place orders when you tell me to (you always confirm first).',
  '• Ideas: "what should I buy today?", "ideas for tomorrow", "smallcap ideas", "should I buy TATAPOWER?"',
  '• Goal plan: "I want ₹2,000 profit today" or "Plan for ₹3,000 profit tomorrow for NSE:INFY with max loss ₹500".',
  '• Account: "show open orders", "show positions", "show holdings", "check news for INFY".',
  '• Orders: "buy 10 TATAPOWER at 412 sl 405 target 430", "sell 50 IRFC at market", "buy 5 infy below 1450 with stoploss 1420 tomorrow"',
  '• After ideas: "place idea 2" or "execute these" (one combined ticket)',
  '• Manage: "cancel order 2410…", "cancel all orders", "exit all positions", "square off INFY", "modify SL to 400"',
  'Every order shows a ticket first – click Confirm (or type "confirm") within 2 minutes. Ideas, not investment advice.',
].join('\n');

class TradeChat {
  constructor(deps) {
    this.d = deps; this.now = deps.now || (() => Date.now());
    this.book = new TicketBook({ now: this.now, ttlMs: deps.ttlMs || 120000, driftPct: deps.driftPct || 1, rand: deps.rand });
    this.sessions = new Map();
  }
  sess(surface) { if (!this.sessions.has(surface)) this.sessions.set(surface, { ideas: [], ideasAt: 0, scope: null }); return this.sessions.get(surface); }
  audit(e) { try { if (this.d.audit) this.d.audit({ kind: 'chat', ...e }); } catch { /* ignore */ } }
  mode() { return this.d.mode() === 'live' ? 'live' : 'paper'; }

  /**
   * One user chat message. Returns null when the dock should handle it as normal (non-trading) chat.
   * @param {{text:string, surface:'dock'|'trading', origin:'user'|'ai'|'page', userInput:boolean}} m
   */
  async handle({ text, surface = 'dock', origin = 'user', userInput = false, context } = {}) {
    if (origin !== 'user') return { text: 'Only messages you type can start trading actions.', trade: { kind: 'error' } };
    let p = P.parse(text);
    if (p.intent === 'none' && !p.reason && this.d.aiExtract && String(text).length <= P.MAX_ORDER_TEXT && ORDERISH.test(text) && !/^(?:what|why|how|explain|define|tell me about|can you explain)\b/i.test(String(text).trim())) {
      const words = String(text).toUpperCase().match(/[A-Z][A-Z0-9&]{1,19}/g) || [];
      p = { intent: 'order', fields: { candidates: words.filter((w) => w.length >= 3).slice(0, 12) }, errors: ['unclear wording'], strong: false, aiCandidate: true };
    }
    if (p.intent !== 'confirm' && p.intent !== 'reject') this.book.noteMessage(surface);
    const dock = surface === 'dock';
    if (dock && !(await this.relevantForDock(p, text))) return null;
    if (!dock && p.intent === 'navigate') return { text: 'Opened ' + p.label + '.', trade: { kind: 'info', view: p.view } };
    if (!dock && p.intent === 'none' && !p.reason && this.d.answer) {
      const session = this.sess(surface);
      const question = String(text || '').trim();
      if (!question) return null;
      const history = session.answers || [];
      try {
        const reply = await this.d.answer(question, history, context);
        session.answers = [...history, { question, answer: reply.text.slice(0, 2000) }].slice(-4);
        return { text: reply.text, provider: reply.provider, trade: { kind: 'info' } };
      } catch (e) {
        return { text: e.message + '\n\n' + HELP, trade: { kind: 'info' } };
      }
    }
    if (this.d.ready) { try { this.d.ready(); } catch { /* ignore */ } }
    if (!this.d.disclaimerAccepted()) return { text: 'Open 💹 Trading once and accept the risk disclaimer first – then I can suggest trades and prepare orders here.', trade: { kind: 'info', openTrading: true } };
    try {
      switch (p.intent) {
        case 'confirm': return await this.confirm({ id: p.ticketId, via: 'text', surface, origin, userInput });
        case 'reject': { const t = p.ticketId ? this.book.get(p.ticketId) : this.book.latestFor(surface); if (t && this.book.cancel(t.id)) { this.audit({ action: 'ticket_cancel', id: t.id }); return { text: `OK – ticket ${t.id} cancelled. Nothing was sent.`, trade: { kind: 'info', ticketId: t.id, status: 'cancelled' } }; } return { text: 'There is no open ticket to cancel.', trade: { kind: 'info' } }; }
        case 'help': return { text: HELP, trade: { kind: 'info' } };
        case 'profit_goal': return this.profitGoal(p, surface);
        case 'stock_news': {
          const inst = await this.resolve([p.symbol], p.exchange);
          if (!inst) return { text: 'Stock not found. Use its exchange and symbol, such as NSE:INFY.', trade: { kind: 'info' } };
          const review = await this.d.newsReview(inst);
          const lines = review.headlines.map((h) => [h.date, h.source, h.title].filter(Boolean).join(' · '));
          return { text: [inst.exchange + ':' + inst.tradingsymbol, review.hold, ...lines,
            lines.length ? '' : 'No headlines returned by the configured feeds.'].filter(Boolean).join('\n'), trade: { kind: 'info' } };
        }
        case 'account_view': return this.accountView(p.view);
        case 'ideas': return await this.ideas(p.scope, p.side, surface);
        case 'ask_symbol': return await this.askSymbol(p, surface);
        case 'order': return await this.orderFromText(p, text, surface);
        case 'place_ideas': return await this.placeIdeas(p.which, surface);
        case 'cancel_order': return await this.cancelTicket(p, surface);
        case 'exit_all': return await this.exitTicket(null, surface);
        case 'exit_symbol': return await this.exitTicket(p, surface);
        case 'modify_sl': return await this.modifyTicket(p, surface);
        default: return { text: (p.reason ? p.reason + '\n\n' : "I didn't get that as a trading command.\n\n") + HELP, trade: { kind: 'info' } };
      }
    } catch (e) { this.audit({ action: 'error', intent: p.intent, error: String(e.message).slice(0, 200) }); return { text: 'Sorry – ' + e.message, trade: { kind: 'error' } }; }
  }

  async relevantForDock(p, text) {
    switch (p.intent) {
      case 'none': case 'help': return false;
      case 'confirm': case 'reject': return !!this.book.latestFor('dock');
      case 'ideas': return TRADE_HINT.test(text) || DOCK_IDEAS_RE.test(String(text).trim());
      case 'ask_symbol': return !!(await this.resolve(p.candidates));
      case 'order': if (p.aiCandidate) return !!(await this.resolve(p.fields.candidates)); return p.strong || !!(p.fields.candidates.length && (await this.resolve(p.fields.candidates, p.fields.exchange)));
      case 'place_ideas': return this.sess('dock').ideas.length > 0;
      case 'cancel_order': if (p.all) return true; return !!(await this.findOrders(p.orderId)).length;
      default: return true; // exit_all / exit_symbol / modify_sl
    }
  }

  async accountView(view) {
    const rows = await (view === 'open orders' ? this.findOrders() : view === 'positions' ? this.d.positions() : this.d.holdings());
    const lines = (rows || []).slice(0, 15).map((o) =>
      [o.exchange, o.tradingsymbol, o.transaction_type, o.quantity != null ? 'qty ' + o.quantity : null, o.status, o.order_id].filter(Boolean).join(' · '));
    return { text: this.mode().toUpperCase() + ' · ' + view + '\n' + (lines.join('\n') || 'No entries.'), trade: { kind: 'info' } };
  }

  async profitGoal(goal, surface) {
    const p = await this.d.profitGoal(goal);
    const c = p.candidate;
    if (!c) return { text: p.message, trade: { kind: 'info' } };
    const warnings = [
      'Session ' + p.forDate + ' · ' + (p.queue ? 'queue for 09:15 IST' : 'submit during this session') + ' · ' + c.exchange,
      'Goal ' + A.inr0(goal.profit) + ' · planned session risk ' + A.inr0(p.inputs.maxRiskDay),
      'Estimated net profit at target ' + A.inr(c.profitAtTarget) + ' · estimated loss at stop ' + A.inr(c.lossAtStop) + ' · estimated margin ' + A.inr0(c.margin),
      ...(c.meetsGoal ? [] : ['This trade does not reach your full profit goal at the calculated size.']),
      ...(c.why || []), ...(c.warns || []), ...p.headlines,
      'Fills and the actual loss are uncertain. Review this ticket before confirming.',
    ];
    return this.ticketReply('profit_goal', [{ side: c.side, qty: c.qty, symbol: c.symbol, exchange: c.exchange, product: c.product,
      orderType: 'LIMIT', price: c.entry, sl: c.stop, target: c.target }],
    surface, { request: { key: c.key, reviewId: p.reviewId, queue: p.queue }, warnings });
  }

  async resolve(candidates, exchange = 'NSE') {
    for (const c of candidates || []) { const r = await this.d.resolve(c, exchange); if (r) return r; }
    return null;
  }

  // ---------------- ideas ----------------
  settings() { const s = this.d.settings() || {}; return { capital: Number(s.capital) || 100000, riskPct: Number(s.riskPct) || 1, limits: s.limits || {} }; }
  async ideaFor(inst, st, n, extra = {}) {
    const s = this.settings(); let circuit = null; try { circuit = this.d.circuit ? await this.d.circuit(inst) : null; } catch { circuit = null; }
    return A.ideaFromSetup(st, { n, capital: s.capital, riskPct: s.riskPct, ltp: await this.d.ltp(inst), circuit, demo: !!inst.demo, ...extra });
  }
  async ideas(scope = 'today', side, surface) {
    const S = this.sess(surface); let list = []; let note = '';
    const wantShort = side === 'SELL';
    if (scope === 'smallcap' || scope === 'midcap') {
      let r = null; try { r = await this.d.scan(scope === 'smallcap' ? 'smallcap250' : 'midcap150'); } catch (e) { note = `The ${scope} scan needs NSE data (${String(e.message).slice(0, 80)}) – showing your watchlist instead.`; }
      if (r) {
        const rows = (wantShort ? r.sells : r.buys) || [];
        for (const row of rows.slice(0, 5)) { const st = A.setupFromScan(row); const inst = (await this.d.resolve(row.symbol, 'NSE')) || { exchange: 'NSE', tradingsymbol: row.symbol }; list.push(await this.ideaFor(inst, st, list.length + 1, { source: scope })); }
        if (!rows.length) note = `No ${scope} stock passed the post-close scan filters today.`;
        else note = 'From the post-close scan (yesterday\'s data) – check the chart before acting.';
      }
      if (!r) list = await this.watchIdeas(wantShort);
    } else if (scope === 'tomorrow') {
      let t = null; try { t = await this.d.tomorrow(); } catch (e) { note = 'Next-day analysis failed: ' + e.message; }
      const rows = ((t && t.rows) || []).filter((r) => r.setup && r.setup.direction !== 'NONE' && (wantShort ? r.setup.direction === 'SELL' : r.setup.direction === 'BUY'));
      for (const row of rows.slice(0, 5)) { const inst = await this.d.resolve(row.symbol, row.exchange || 'NSE'); if (!inst) continue; const st = await this.d.setup(inst, { allowShort: wantShort, intraday: wantShort }); if (!st || st.direction === 'NONE') continue; list.push(await this.ideaFor(inst, st, list.length + 1, { source: 'tomorrow', tomorrowRow: row })); }
      if (t && t.forDate) note = `For the session on ${t.forDate}. Orders you place now go as AMO (15:45–08:57) or start at 09:15.`;
    } else list = await this.watchIdeas(wantShort);
    list = list.filter(Boolean).sort((a, b) => Number(b.actionable) - Number(a.actionable) || b.confidence - a.confidence).slice(0, 5).map((x, i) => ({ ...x, n: i + 1 }));
    const mk = this.d.marketInfo ? this.d.marketInfo() : null;
    if (scope === 'today' && mk && mk.session && mk.session !== 'open') note = (note ? note + ' ' : '') + 'Market is closed now – levels are for the next session.';
    S.ideas = list; S.ideasAt = this.now(); S.scope = scope;
    let text = A.ideasText(list, { scope, note });
    if (list.length && this.d.aiPhrase) {
      try {
        const slim = list.map((i) => ({ n: i.n, side: i.side, symbol: i.symbol, entry: i.entry, stop: i.stop, targets: i.targets, qty: i.qty, capital: i.econ && i.econ.capital, profitAtT1: i.econ && i.econ.targets[0] && i.econ.targets[0].net, lossAtSL: i.econ && i.econ.loss && i.econ.loss.net, confidence: i.confidence, actionable: i.actionable }));
        const ai = await this.d.aiPhrase(slim);
        const chk = A.aiTextIsSafe(ai, A.numbersOf(list));
        if (ai && chk.ok) text = `In short: ${String(ai).replace(/\s+/g, ' ').trim().slice(0, 500)}\n\n${text}`; else if (ai) this.audit({ action: 'ai_phrase_rejected', bad: chk.bad.slice(0, 5) });
      } catch { /* offline/template only */ }
    }
    this.audit({ action: 'ideas', scope, n: list.length });
    return { text, trade: { kind: 'ideas', scope, ideas: list, label: A.LABEL } };
  }
  async watchIdeas(wantShort) {
    const out = []; const seen = new Set();
    for (const inst of (await this.d.watchlist()).slice(0, 10)) {
      if (seen.has(inst.tradingsymbol)) continue; seen.add(inst.tradingsymbol);
      let st; try { st = await this.d.setup(inst, { allowShort: wantShort, intraday: wantShort }); } catch { continue; }
      if (!st || st.direction === 'NONE' || (wantShort ? st.direction !== 'SELL' : st.direction !== 'BUY') || !st.entry) continue;
      out.push(await this.ideaFor(inst, st, out.length + 1));
    }
    return out;
  }
  async askSymbol(p, surface) {
    const inst = await this.resolve(p.candidates); if (!inst) return { text: `I couldn't find "${p.symbol}" in the instrument list${this.d.loggedIn && !this.d.loggedIn() ? ' (log in to Kite so the full NSE/BSE list loads; demo symbols work offline)' : ''}.`, trade: { kind: 'error' } };
    const short = p.side === 'SELL';
    const st = await this.d.setup(inst, { allowShort: short, intraday: short }); const ltp = await this.d.ltp(inst);
    const sym = inst.tradingsymbol; const conf = st.confidence || 0; let head;
    if (st.eventRisk === 'today') head = `Skip for now – ${sym} has results/an event today, so the price can jump either way.`;
    else if (st.direction === 'NONE') head = `Not now – the signals for ${sym} are mixed (confidence ${conf}/100). Wait for a clearer setup.`;
    else if (st.direction === p.side) head = `${st.actionable ? 'Yes' : 'Maybe'} – ${sym} looks like a ${p.side} idea right now (confidence ${conf}/100).`;
    else head = p.side === 'BUY' ? `No – ${sym} looks weak (signals lean SELL, confidence ${conf}/100). Avoid fresh buying; if you hold it, keep a stop-loss.` : `No – ${sym} looks strong (signals lean BUY). Shorting it is risky now.`;
    let body = ''; let ideas = [];
    if (st.direction !== 'NONE' && st.entry && (st.direction === 'BUY' || short)) { const idea = await this.ideaFor(inst, st, 1); ideas = [idea]; body = '\n\n' + A.ideaLine(idea) + '\n\nSay "place idea 1" to get an order ticket.'; const S = this.sess(surface); S.ideas = ideas; S.ideasAt = this.now(); S.scope = 'symbol'; }
    else body = `\n\nLast price ${A.inr(ltp)}. ${(st.reasons || []).slice(0, 2).map((r) => String(r).replace(/“[^”]*”/g, '').slice(0, 140)).join(' ')}`;
    return { text: `${head}${body}\n${A.LABEL}`, trade: { kind: 'ideas', scope: 'symbol', ideas, head, label: A.LABEL } };
  }

  // ---------------- orders ----------------
  async orderFromText(p, text, surface) {
    let fields = p.fields; let errors = p.errors || []; let viaAi = false;
    if (errors.length && this.d.aiExtract && !errors.some((e) => HARD_REFUSAL.test(e))) {
      try {
        const ai = await this.d.aiExtract(String(text).slice(0, P.MAX_ORDER_TEXT));
        const v = ai && P.validateFields(ai, { strictKeys: true, maxQty: this.settings().limits.maxQty || 100000 });
        if (v && v.ok) { fields = { ...v.order, candidates: [v.order.symbol] }; errors = []; viaAi = true; } else if (ai) this.audit({ action: 'ai_extract_rejected', errors: (v && v.errors) || ['invalid'] });
      } catch { /* no AI */ }
    }
    if (errors.length) return { text: `I couldn't make an order from that:\n• ${errors.join('\n• ')}\n\nExample: "buy 10 TATAPOWER at 412 sl 405 target 430".`, trade: { kind: 'error' } };
    const b = await this.buildOrder(fields, { viaAi });
    if (b.errors.length) return { text: `Can't prepare that order:\n• ${b.errors.join('\n• ')}`, trade: { kind: 'error' } };
    return this.ticketReply('orders', [b.order], surface, { request: [fields], warnings: b.warnings, viaAi });
  }
  async placeIdeas(which, surface) {
    const S = this.sess(surface);
    if (!S.ideas.length) return { text: 'Ask for ideas first (e.g. "what should I buy today?"), then say "place idea 1".', trade: { kind: 'error' } };
    if (this.now() - S.ideasAt > IDEAS_TTL) return { text: 'Those ideas are more than 30 minutes old – ask again for fresh ones.', trade: { kind: 'error' } };
    const pick = which === 'all' ? S.ideas.filter((i) => i.actionable) : which.map((k) => S.ideas.find((i) => i.n === k)).filter(Boolean);
    const skipped = which === 'all' ? S.ideas.filter((i) => !i.actionable).map((i) => `idea ${i.n} (${i.symbol}) is not actionable`) : which.filter((k) => !S.ideas.some((i) => i.n === k)).map((k) => `there is no idea ${k}`);
    const orders = []; const warnings = []; const reqs = [];
    for (const i of pick) {
      if (!i.actionable) { skipped.push(`idea ${i.n} (${i.symbol}) is not actionable`); continue; }
      const f = { side: i.side, qty: i.qty, symbol: i.symbol, candidates: [i.symbol], exchange: i.exchange, priceType: i.entryType === 'SL' ? 'stop' : 'limit', price: i.entryType === 'SL' ? i.trigger : i.entry, limitPrice: i.entryType === 'SL' ? i.entry : undefined, sl: i.stop, targets: i.targets.slice(-1), product: i.product, when: S.scope === 'tomorrow' ? 'tomorrow' : 'now', fromIdea: i.n };
      const b = await this.buildOrder(f, {}); if (b.errors.length) { skipped.push(`idea ${i.n} (${i.symbol}): ${b.errors[0]}`); continue; }
      orders.push(b.order); reqs.push(f); warnings.push(...b.warnings.map((w) => `${i.symbol}: ${w}`));
    }
    if (!orders.length) return { text: `Nothing to place${skipped.length ? ': ' + skipped.join('; ') : ''}.`, trade: { kind: 'error' } };
    if (skipped.length) warnings.unshift('Skipped – ' + skipped.join('; '));
    return this.ticketReply('orders', orders, surface, { request: reqs, warnings });
  }

  /** Normalise parsed/idea fields into an executable, displayable order (no side effects). */
  async buildOrder(f0, { viaAi = false } = {}) {
    const errors = []; const warnings = []; const s = this.settings();
    const inst = await this.resolve(f0.candidates && f0.candidates.length ? f0.candidates : [f0.symbol], f0.exchange || 'NSE');
    if (!inst) return { errors: [`I couldn't find "${f0.symbol || (f0.candidates || [])[0]}" on ${f0.exchange || 'NSE'}${this.d.loggedIn && !this.d.loggedIn() ? ' – log in to Kite so the instrument list loads (demo symbols like RELIANCE, INFY, TCS, HDFCBANK, SBIN work offline)' : ''}.`], warnings };
    const ltp = Number(await this.d.ltp(inst)) || null;
    const f = { ...f0, symbol: inst.tradingsymbol };
    const side = f.side;
    // product + holdings
    let holdingExit = false;
    if (side === 'SELL' && f.product !== 'MIS') {
      const held = await this.heldQty(inst);
      if (held > 0) { holdingExit = true; f.product = 'CNC'; if (f.qty == null) f.qty = held; if (f.qty > held) errors.push(`You hold only ${held} ${inst.tradingsymbol} – can't sell ${f.qty} for delivery.`); if (f.sl != null || (f.targets || []).length) warnings.push('Selling shares you hold – stop-loss/target are ignored for this exit.'); f.sl = null; f.targets = []; }
      else if (f.product === 'CNC') errors.push(`You don't hold ${inst.tradingsymbol} – a delivery (CNC) SELL needs shares in your demat. Say "intraday" for a short.`);
      else { f.product = 'MIS'; warnings.push(`You don't hold ${inst.tradingsymbol}, so this is an intraday SHORT (MIS) – it must be squared off the same day (Zerodha auto-squares from ~15:12).`); }
    }
    if (!f.product) f.product = 'CNC';
    const entryRef = f.priceType === 'market' ? ltp : Number(f.price);
    // "sl 2%" / "target 3%" → prices from the entry (or live price for market orders)
    const t05 = (x) => Math.round(x * 20) / 20; const dirn = side === 'SELL' ? -1 : 1;
    if (f.slPct != null) { const p = Number(f.slPct); if (!(p >= 0.25 && p <= 20)) errors.push('Stop-loss % must be between 0.25% and 20%.'); else if (!(entryRef > 0)) errors.push('I need a price to work out a % stop-loss – no live price yet.'); else f.sl = t05(entryRef * (1 - dirn * p / 100)); }
    if (f.targetPct != null) { const p = Number(f.targetPct); if (!(p > 0 && p <= 50)) errors.push('Target % must be between 0% and 50%.'); else if (entryRef > 0) f.targets = [t05(entryRef * (1 + dirn * p / 100))]; }
    // quantity
    let qtyAuto = false;
    if (f.qty == null) {
      if (f.sl > 0 && entryRef > 0) {
        let q = Math.floor((s.capital * s.riskPct / 100) / Math.abs(entryRef - f.sl));
        if (s.limits.maxQty) q = Math.min(q, s.limits.maxQty); if (s.limits.maxOrderValue) q = Math.min(q, Math.floor(s.limits.maxOrderValue / entryRef));
        if (q < 1) errors.push('With your capital/risk settings the suggested quantity is 0 – give a quantity.'); else { f.qty = q; qtyAuto = true; warnings.push(`Quantity ${q} suggested from your risk setting (${s.riskPct}% of ${A.inr0(s.capital)} at risk, capped by your limits).`); }
      } else errors.push('How many shares? e.g. "buy 10 …" – or add a stop-loss and I will size it from your risk setting.');
    }
    if (errors.length) return { errors, warnings };
    const v = P.validateFields({ side, qty: f.qty, symbol: inst.tradingsymbol, exchange: inst.exchange, priceType: f.priceType, price: f.priceType === 'market' ? null : f.price, sl: f.sl, targets: f.targets, product: f.product, when: f.when }, { maxQty: s.limits.maxQty || 100000, ltp });
    if (!v.ok) return { errors: v.errors, warnings };
    warnings.push(...v.warnings.filter((w) => !(holdingExit && /No stop-loss/.test(w))));
    const o = v.order;
    const orderType = o.priceType === 'market' ? 'MARKET' : o.priceType === 'stop' ? 'SL' : 'LIMIT';
    const trigger = orderType === 'SL' ? o.price : null;
    const price = orderType === 'SL' ? (Number(f.limitPrice) || r05(side === 'BUY' ? trigger * 1.005 : trigger * 0.995)) : orderType === 'LIMIT' ? o.price : null;
    const target = o.targets.length ? o.targets[o.targets.length - 1] : null;
    // routing
    const w = this.d.window(inst.exchange, orderType); const amoNow = w.variety === 'amo';
    let route; let planMode = null; let variety = null; let notBefore = null; let how;
    const ref = price || trigger || ltp;
    const serverOk = o.side === 'BUY' && o.product === 'CNC' && target && ref && Math.abs(ref - o.sl) / ref >= 0.0025;
    if (o.sl && !holdingExit) {
      route = 'plan';
      if (o.when === 'tomorrow') {
        if (amoNow && serverOk) { planMode = 'server'; how = `Sent now as an AMO; executes at the 09:15 open. After it fills, a GTT (stop-loss ₹${o.sl} + target ₹${target}) is placed on Zerodha.`; }
        else { planMode = 'local'; notBefore = this.d.nextOpenTs ? this.d.nextOpenTs() : null; how = `Scheduled for the next open (09:15) – Jiv sends the entry then; after the fill it places the stop-loss ₹${o.sl}${target ? ` and target ₹${target}` : ''}. Keep Jiv running.`; }
      } else if (serverOk && w.variety) { planMode = 'server'; how = `${amoNow ? 'Market is closed – sent as an AMO for 09:15' : 'Sent now'}; after the fill a GTT (stop-loss ₹${o.sl} + target ₹${target}) is placed on Zerodha.`; }
      else { planMode = 'local'; const open = this.d.marketInfo && this.d.marketInfo().session === 'open'; how = `${open ? 'Sent now' : 'Market is closed – sent at the 09:15 open'}; after the fill Jiv places the stop-loss ₹${o.sl}${target ? ` and target ₹${target}` : ''} (keep Jiv running).`; }
      if (!target) warnings.push('No target – only the stop-loss will protect this trade; book profit yourself.');
    } else {
      route = 'order';
      if (o.when === 'tomorrow' && !amoNow) return { errors: [`After-market orders (AMO) can be placed 15:45–08:57 IST only. Add a stop-loss and I'll schedule it for tomorrow's 09:15 open, or ask again after 15:45.`], warnings };
      if (!w.variety) return { errors: [w.reason || 'Orders cannot be placed right now (outside market & AMO hours).'], warnings };
      variety = w.variety; how = variety === 'amo' ? 'Sent now as an AMO – executes at the 09:15 open.' : 'Sent now as a regular order.';
    }
    const econ = A.economics({ side: o.side, qty: o.qty, entry: ref || 0, stop: o.sl, targets: o.targets, product: o.product, exchange: inst.exchange, holdingExit });
    const kiteOrder = { exchange: inst.exchange, tradingsymbol: inst.tradingsymbol, transaction_type: o.side, quantity: o.qty, product: o.product, order_type: orderType, validity: 'DAY' };
    if (price) kiteOrder.price = price; if (trigger) kiteOrder.trigger_price = trigger;
    const g = this.d.guardCheck(kiteOrder, { ltp: ref, exit: holdingExit });
    if (!g.ok) return { errors: [`Blocked by your risk limits: ${g.reason}`], warnings };
    return { errors: [], warnings, order: { side: o.side, symbol: inst.tradingsymbol, exchange: inst.exchange, token: inst.instrument_token, demo: !!inst.demo, qty: o.qty, qtyAuto, product: o.product, orderType, price, trigger, sl: o.sl, target, targets: o.targets, when: o.when, route, planMode, variety, notBefore, how, refLtp: ltp, econ, holdingExit, viaAi, fromIdea: f0.fromIdea || null } };
  }
  async heldQty(inst) {
    let q = 0;
    try { for (const h of (await this.d.holdings()) || []) if (h.tradingsymbol === inst.tradingsymbol) q += Number(h.quantity || 0) + Number(h.t1_quantity || 0); } catch { /* ignore */ }
    try { for (const p of (await this.d.positions()) || []) if (p.tradingsymbol === inst.tradingsymbol && p.product === 'CNC' && Number(p.quantity) > 0) q += Number(p.quantity); } catch { /* ignore */ }
    return q;
  }

  // ---------------- cancel / exit / modify ----------------
  async findOrders(id) {
    const open = ((await this.d.openOrders()) || []).filter((o) => /OPEN|TRIGGER PENDING|AMO REQ RECEIVED|PENDING|VALIDATION/i.test(String(o.status || '')) && !/COMPLETE|CANCEL|REJECT/i.test(String(o.status || '')));
    if (id == null) return open;
    const s = String(id).toUpperCase(); return open.filter((o) => String(o.order_id).toUpperCase() === s || (s.length >= 4 && String(o.order_id).toUpperCase().endsWith(s)));
  }
  async cancelTicket(p, surface) {
    if (p.errors && p.errors.length) return { text: p.errors.join(' '), trade: { kind: 'error' } };
    const list = await this.findOrders(p.all ? null : p.orderId);
    if (!list.length) return { text: p.all ? 'You have no open orders.' : `No open order matching "${p.orderId}".`, trade: { kind: 'info' } };
    if (!p.all && list.length > 1) return { text: `"${p.orderId}" matches ${list.length} orders – give the full order id.`, trade: { kind: 'error' } };
    const orders = list.slice(0, 20).map((o) => ({ action: 'cancel', orderId: String(o.order_id), side: o.transaction_type, symbol: o.tradingsymbol, qty: o.quantity, price: o.price || null, orderType: o.order_type, status: o.status }));
    return this.ticketReply('cancel', orders, surface, { request: null });
  }
  async exitTicket(p, surface) {
    let pos = ((await this.d.positions()) || []).filter((x) => Number(x.quantity) !== 0);
    if (p) { const inst = await this.resolve(p.candidates); const sym = inst ? inst.tradingsymbol : p.symbol; pos = pos.filter((x) => x.tradingsymbol === sym); if (!pos.length) return { text: `You have no open position in ${sym}.`, trade: { kind: 'info' } }; }
    if (!pos.length) return { text: 'You have no open positions to exit.', trade: { kind: 'info' } };
    const orders = []; const warnings = [];
    for (const x of pos.slice(0, 20)) {
      const qty = Math.abs(Number(x.quantity)); const side = Number(x.quantity) > 0 ? 'SELL' : 'BUY';
      const w = this.d.window(x.exchange || 'NSE', 'MARKET'); if (!w.variety) { warnings.push(`${x.tradingsymbol}: ${w.reason || 'market closed'}`); continue; }
      const inst = (await this.d.resolve(x.tradingsymbol, x.exchange || 'NSE')) || { tradingsymbol: x.tradingsymbol, exchange: x.exchange || 'NSE', instrument_token: x.instrument_token };
      const ltp = Number(await this.d.ltp(inst)) || Number(x.last_price) || null;
      const avg = Number(x.average_price) || null; const pnl = avg && ltp ? Math.round((side === 'SELL' ? ltp - avg : avg - ltp) * qty) : null;
      orders.push({ side, symbol: x.tradingsymbol, exchange: x.exchange || 'NSE', token: inst.instrument_token, qty, product: x.product || 'MIS', orderType: 'MARKET', price: null, trigger: null, route: 'exit', variety: w.variety, refLtp: ltp, exit: true, how: `Exit at market (${w.variety.toUpperCase()}); Jiv's stop-loss/target orders for it are cancelled first.`, approxPnl: pnl });
    }
    if (!orders.length) return { text: 'Cannot exit right now:\n• ' + warnings.join('\n• '), trade: { kind: 'error' } };
    return this.ticketReply('exit', orders, surface, { request: null, warnings });
  }
  async modifyTicket(p, surface) {
    if (p.errors && p.errors.length) return { text: p.errors.join(' '), trade: { kind: 'error' } };
    let plans = ((await this.d.plans()) || []).filter((x) => ['draft', 'armed', 'entry_pending', 'entry_open', 'protecting', 'protected', 'unprotected'].includes(x.state));
    if (p.symbol) { const inst = await this.resolve(p.candidates); const sym = inst ? inst.tradingsymbol : p.symbol; plans = plans.filter((x) => x.tradingsymbol === sym); }
    if (!plans.length) return { text: `I can only move stop-losses that Jiv manages (Planner/chat orders)${p.symbol ? ` – none found for ${p.symbol}` : ' – none are active'}.`, trade: { kind: 'info' } };
    if (plans.length > 1) return { text: `You have ${plans.length} active plans (${plans.map((x) => x.tradingsymbol).join(', ')}). Say which: e.g. "modify SL of ${plans[0].tradingsymbol} to ${p.price}".`, trade: { kind: 'error' } };
    const pl = plans[0]; const inst = (await this.d.resolve(pl.tradingsymbol, pl.exchange)) || { tradingsymbol: pl.tradingsymbol, exchange: pl.exchange, instrument_token: pl.instrument_token }; const ltp = Number(await this.d.ltp(inst)) || null;
    const ref = ltp || pl.fillPrice || Number(pl.entry && (pl.entry.price || pl.entry.trigger));
    if (ref && pl.side === 'BUY' && p.price >= ref) return { text: `For a BUY the stop-loss must be below the current price (₹${ref}).`, trade: { kind: 'error' } };
    if (ref && pl.side === 'SELL' && p.price <= ref) return { text: `For a SELL the stop-loss must be above the current price (₹${ref}).`, trade: { kind: 'error' } };
    if (pl.mode === 'server' && (pl.gttId || ['protecting', 'protected', 'unprotected'].includes(pl.state))) return { text: `${pl.tradingsymbol}'s stop-loss is a GTT on Zerodha – change it in Kite → GTT (chat can't edit GTTs yet).`, trade: { kind: 'error' } };
    const qty = pl.filledQty || pl.qty; const entry = pl.fillPrice || ref;
    const econ = A.economics({ side: pl.side, qty, entry, stop: p.price, targets: pl.target && pl.target.price ? [pl.target.price] : [], product: pl.product, exchange: pl.exchange });
    const orders = [{ action: 'modify_sl', planId: pl.id, side: pl.side, symbol: pl.tradingsymbol, exchange: pl.exchange, token: pl.instrument_token, qty, from: pl.stop && pl.stop.trigger, to: p.price, refLtp: ltp, econ, how: ['protected', 'protecting', 'unprotected'].includes(pl.state) ? 'The old stop-loss order is cancelled and a new one placed.' : 'The plan\'s stop is updated before its entry is sent.' }];
    return this.ticketReply('modify_sl', orders, surface, { request: null });
  }

  // ---------------- tickets ----------------
  ticketReply(kind, orders, surface, { request, warnings = [], viaAi = false } = {}) {
    const mode = this.mode();
    const summary = this.summaryLine(kind, orders, mode);
    const t = this.book.create({ kind, orders, mode, surface, summary, meta: { request, warnings, viaAi } });
    this.audit({ action: 'ticket', id: t.id, kind, mode, n: orders.length, symbols: orders.map((o) => o.symbol).slice(0, 10), viaAi });
    const tot = this.totals(orders);
    const lines = [`Order ticket ${t.id} · ${mode.toUpperCase()}${viaAi ? ' · understood with AI – check every field' : ''}`, summary];
    if (tot) lines.push(tot.text);
    for (const w of warnings) lines.push('⚠ ' + w);
    lines.push(`Click Confirm on the ticket, or type "confirm" as your next message (expires in ${Math.round(this.book.ttlMs / 60000)} min). Type "no" to cancel.`);
    return { text: lines.join('\n'), trade: { kind: 'ticket', ticket: { ...this.book.view(t), nonce: t.nonce, totals: tot, warnings } } };
  }
  totals(orders) {
    const ok = orders.filter((o) => o.econ && !o.econ.holdingExit);
    if (!ok.length) return null;
    const cap = ok.reduce((s, o) => s + (o.econ.capital || 0), 0); const loss = ok.reduce((s, o) => s + (o.econ.loss ? o.econ.loss.net : 0), 0);
    const prof = ok.reduce((s, o) => s + (o.econ.targets.length ? o.econ.targets[o.econ.targets.length - 1].net : 0), 0);
    const chg = ok.reduce((s, o) => s + (o.econ.entryCharges || 0), 0);
    return { capital: Math.round(cap), maxLoss: Math.round(loss * 100) / 100, maxProfit: Math.round(prof * 100) / 100, entryCharges: Math.round(chg * 100) / 100, text: `Capital needed ~${A.inr0(cap)} · if targets hit ${A.money(prof)} · if stop-losses hit ${A.money(loss)} (after charges; entry charges ~${A.inr(chg)})` };
  }
  summaryLine(kind, orders, mode) {
    const live = mode === 'live' ? '⚠ LIVE – REAL MONEY: ' : 'PAPER: ';
    if (kind === 'cancel') return `${live}cancel ${orders.length} order(s): ${orders.map((o) => `${o.side} ${o.qty} ${o.symbol} (${o.orderId})`).join(', ')}`;
    if (kind === 'modify_sl') return `${live}move ${orders[0].symbol} stop-loss ₹${orders[0].from} → ₹${orders[0].to}`;
    if (kind === 'exit') return `${live}exit ${orders.length} position(s) at market: ${orders.map((o) => `${o.side} ${o.qty} ${o.symbol}`).join(', ')}`;
    return live + orders.map((o) => `${o.side} ${o.qty} ${o.symbol} ${o.orderType === 'MARKET' ? 'at market' : o.orderType === 'SL' ? `above/below trigger ₹${o.trigger} (limit ₹${o.price})` : `@ ₹${o.price}`} (${o.product === 'MIS' ? 'intraday' : 'delivery'})${o.sl ? ` SL ₹${o.sl}` : ''}${o.target ? ` target ₹${o.target}` : ''}${o.when === 'tomorrow' ? ' – tomorrow' : ''}`).join('; ');
  }

  /** Confirm a ticket. Must be called only from a real user input path (click on the card or the user's typed reply). */
  async confirm({ id, nonce, via, surface = 'dock', origin, userInput } = {}) {
    if (this.d.killed && this.d.killed()) return { text: `Kill switch is ON (${this.d.killed()}) – nothing was sent. Resume in Trading first.`, trade: { kind: 'error' } };
    const r = this.book.confirm({ id, nonce, via, origin, userInput, surface, mode: this.mode() });
    if (!r.ok) { this.audit({ action: 'confirm_refused', id: id || null, code: r.code, via, origin }); return { text: r.reason, trade: { kind: 'error', code: r.code, ticketId: r.ticket && r.ticket.id } }; }
    return this.execute(r.ticket, surface);
  }
  async execute(t, surface) {
    // drift check with fresh prices (after the binding checks above, before anything is sent)
    const drift = [];
    for (const o of t.orders) { if (!(o.refLtp > 0)) continue; const q = Number(await this.d.ltp({ tradingsymbol: o.symbol, exchange: o.exchange, instrument_token: o.token })); if (q > 0 && Math.abs(((q - o.refLtp) / o.refLtp) * 100) > this.book.driftPct) drift.push({ symbol: o.symbol, was: o.refLtp, now: q }); }
    if (drift.length) {
      t.status = 'requote'; this.audit({ action: 'requote', id: t.id, drift });
      const msg = `Price moved more than ${this.book.driftPct}% since the quote (${drift.map((x) => `${x.symbol} ₹${x.was} → ₹${x.now}`).join(', ')}) – nothing was sent.`;
      if (t.kind === 'orders' && t.meta.request) {
        const orders = []; const warnings = [];
        for (const f of t.meta.request) { const b = await this.buildOrder(f, { viaAi: t.meta.viaAi }); if (b.errors.length) warnings.push(`${f.symbol}: ${b.errors[0]}`); else orders.push(b.order); }
        if (orders.length) { const re = this.ticketReply('orders', orders, surface, { request: t.meta.request, warnings }); return { text: `${msg} Here is a fresh ticket:\n\n${re.text}`, trade: re.trade }; }
      }
      return { text: msg + ' Ask again for a fresh ticket.', trade: { kind: 'error', code: 'drift' } };
    }
    this.audit({ action: 'confirm', id: t.id, kind: t.kind, mode: t.mode, via: t.confirmedVia });
    let results;
    try { results = await this.d.execute(t); } catch (e) { results = [{ ok: false, label: t.summary, detail: e.message }]; }
    this.book.finish(t.id, results);
    this.audit({ action: 'executed', id: t.id, ok: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length });
    const text = [`Ticket ${t.id} (${t.mode.toUpperCase()}):`].concat(results.map((x) => `${x.ok ? '✅' : '❌'} ${x.label} – ${x.detail}`)).join('\n') + (t.mode === 'paper' ? '\nPaper mode – simulated, no real money.' : '');
    return { text, trade: { kind: 'result', ticketId: t.id, mode: t.mode, results } };
  }
  cancelTicket_(id) { const ok = this.book.cancel(id); if (ok) this.audit({ action: 'ticket_cancel', id }); return ok; }
}

module.exports = { TradeChat, HELP };
