'use strict';
/**
 * Deterministic parser for trading chat commands (English + common Hinglish). Pure; no AI.
 *
 * parse(text) → { intent, ... }
 *   ideas        { scope: 'today'|'tomorrow'|'smallcap'|'midcap'|'watchlist', side? }
 *   ask_symbol   { symbol, candidates, side }                  "should I buy TATAPOWER?"
 *   order        { fields:{side,qty,symbol,candidates,exchange,priceType,price,sl,targets,product,when}, errors, strong }
 *   place_ideas  { which: 'all' | [1,2] }                       "place idea 2", "execute these"
 *   cancel_order { orderId | all:true }                        "cancel order 2410…", "cancel all orders"
 *   exit_all     {}  · exit_symbol { symbol, candidates }      "exit all positions", "square off INFY"
 *   modify_sl    { symbol?, price }                            "modify SL to 400", "move stop loss of INFY to 1420"
 *   confirm      { ticketId? } · reject { ticketId? }          whole-message "confirm" / "yes" / "haan" / "no"
 *   help · none
 * Orders are only recognised in a single short line (no pasted pages) – a defence against instructions hidden
 * in copied news / web text. Confirmation words only count when they are the WHOLE message.
 */
const MAX_ORDER_TEXT = 160;
const BUY_W = ['buy', 'kharido', 'khareedo', 'kharid', 'kharidna', 'kharidlo', 'lelo', 'long'];
const SELL_W = ['sell', 'becho', 'bech', 'bechdo', 'bechna', 'short'];
const CONFIRM_RE = /^(confirm(ed)?|yes|y|yes confirm|ok confirm|confirm it|confirm order|haan|haa|ha|han|haan ji|ji haan|kar do|kardo|go ahead|place it)(\s+(t-?[a-z0-9]{3,12}))?\s*[.!]*$/i;
const CONFIRM_ID_RE = /^(?:confirm|yes)\s+(t-?[a-z0-9]{3,12})\s*[.!]*$/i;
const REJECT_RE = /^(no|n|nahi|nahin|mat karo|don'?t|dont|cancel|cancel it|cancel ticket|cancel this|reject|stop|abort|rehne do)(\s+(t-?[a-z0-9]{3,12}))?\s*[.!]*$/i;
const NUM = '(\\d{1,7}(?:\\.\\d{1,2})?)';
const CUR = '(?:rs\\.?|inr|₹)?\\s*';
const STOP_KW = new Set(['buy', 'sell', 'kharido', 'khareedo', 'kharid', 'kharidna', 'kharidlo', 'lelo', 'long', 'becho', 'bech', 'bechdo', 'bechna', 'short', 'shares', 'share', 'qty', 'quantity', 'nos', 'stocks', 'stock', 'of', 'at', '@', 'pe', 'par', 'price', 'rs', 'inr', 'market', 'mkt', 'limit', 'below', 'above', 'under', 'over', 'sl', 'stoploss', 'stop', 'loss', 'target', 'targets', 'tgt', 'tp', 'with', 'and', 'tomorrow', 'kal', 'amo', 'premarket', 'pre-market', 'preopen', 'pre-open', 'open', 'intraday', 'mis', 'delivery', 'cnc', 'carry', 'positional', 'swing', 'on', 'nse', 'bse', 'for', 'the', 'a', 'an', 'me', 'please', 'pls', 'plz', 'karo', 'kar', 'do', 'dena', 'de', 'ka', 'ke', 'ki', 'today', 'aaj', 'now', 'abhi', 'lots', 'upar', 'uppar', 'neeche', 'niche', 'se', 'mein', 'order', 'place', 'i', 'want', 'to', 'jiv', 'bhai', 'ji', 'next', 'day', 'morning', 'before', 'then', 'also', 'mujhe', 'hai', 'chahiye', 'lena', 'lo', 'le', 'in', 'my', 'trigger', 'entry', 'sltp', 'only', 'just', 'paper', 'live', 'x', 'sar', 'sir']);
const SYM_RE = /^[a-z0-9&][a-z0-9&_.-]{0,39}$/i;
const TRADE_HINT = /\b(stocks?|shares?|nse|bse|nifty|sensex|smallcap|small cap|midcap|mid cap|intraday|delivery|swing|trade|trading|invest|sl|stop\s*-?\s*loss|stoploss|target|zerodha|kite|kharid|becho|portfolio|positions?|holdings?)\b/i;

const n = (s) => (s == null ? null : Number(String(s).replace(/,/g, '')));
const has = (words, toks) => toks.some((t) => words.includes(t));

function clean(text) {
  return String(text == null ? '' : text).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/(\d),(?=\d{2,3}\b)/g, '$1').trim();
}

function symbolCandidates(rest) {
  const toks = rest.split(/[\s,;:!?()]+/).map((t) => t.replace(/^[.'"]+|[.'"]+$/g, '')).filter((t) => t && !STOP_KW.has(t.toLowerCase()) && !/^\d+(\.\d+)?$/.test(t) && SYM_RE.test(t) && !/^t[12]$/i.test(t));
  if (!toks.length) return [];
  const up = toks.map((t) => t.toUpperCase()); const out = [];
  if (up.length > 1 && up.length <= 3) out.push(up.join('')); // "tata power" → TATAPOWER
  for (const u of up) if (!out.includes(u)) out.push(u);
  return out.slice(0, 4);
}

function parseScope(low) {
  if (/\b(small\s*-?\s*cap|smallcap)/.test(low)) return 'smallcap';
  if (/\b(mid\s*-?\s*cap|midcap)/.test(low)) return 'midcap';
  if (/\b(tomorrow|kal|next (day|session)|pre-?open|pre-?market)\b/.test(low)) return 'tomorrow';
  if (/\bwatch\s*list\b/.test(low)) return 'watchlist';
  return 'today';
}

function parseOrder(t) {
  const low = t.toLowerCase(); const errors = []; let rest = ' ' + low + ' ';
  const toks = low.split(/[\s,]+/).filter(Boolean);
  const buy = has(BUY_W, toks); const sell = has(SELL_W, toks);
  const f = { side: null, qty: null, symbol: null, candidates: [], exchange: /\bbse\b/.test(low) ? 'BSE' : 'NSE', priceType: 'limit', price: null, sl: null, targets: [], product: null, when: 'now' };
  if (buy && sell) errors.push('I see both BUY and SELL – send one order per message.');
  f.side = buy && !sell ? 'BUY' : sell && !buy ? 'SELL' : null;
  const cut = (re) => { const m = rest.match(re); if (m) rest = rest.replace(m[0], ' '); return m; };
  // stop-loss / target first so their numbers are not taken as the price or quantity
  let m = cut(new RegExp(`\\b(?:sl|stop\\s*-?\\s*loss|stoploss|stop)\\s*(?:at|of|@|pe|par|=|:|-)?\\s*${NUM}\\s*(?:%|percent|pct)`));
  if (m) f.slPct = n(m[1]);
  m = cut(new RegExp(`\\b(?:targets?|tgt|tp|t1)\\s*(?:at|of|@|pe|par|=|:|-)?\\s*${NUM}\\s*(?:%|percent|pct)`));
  if (m) f.targetPct = n(m[1]);
  m = f.slPct != null ? null : cut(new RegExp(`\\b(?:sl|stop\\s*-?\\s*loss|stoploss|stop)\\s*(?:at|of|@|pe|par|=|:|-)?\\s*${CUR}${NUM}`));
  if (m) f.sl = n(m[1]);
  m = f.targetPct != null ? null : cut(new RegExp(`\\b(?:targets?|tgt|tp|t1)\\s*(?:at|of|@|pe|par|=|:|-)?\\s*${CUR}${NUM}(?:\\s*(?:,|/|and|&|t2)\\s*${CUR}${NUM})?`));
  if (m) { f.targets.push(n(m[1])); if (m[2]) f.targets.push(n(m[2])); }
  if (cut(/\b(?:at\s+|@\s*)?(?:market|mkt)(?:\s+price)?(?:\s+(?:pe|par))?\b/)) f.priceType = 'market';
  m = cut(new RegExp(`\\b(below|under|neeche|niche|above|over|upar|uppar)\\s*${CUR}${NUM}`)) || cut(new RegExp(`${NUM}\\s*(?:ke|se)?\\s*(neeche|niche|upar|uppar)\\b`));
  if (m) { const word = /^\d/.test(m[1]) ? m[2] : m[1]; const val = /^\d/.test(m[1]) ? m[1] : m[2]; const up = /above|over|upar|uppar/.test(word); f.price = n(val); f.priceType = (f.side === 'SELL' ? !up : up) ? 'stop' : 'limit'; } // buy below / sell above = LIMIT; buy above / sell below = stop-entry (SL)
  if (f.price == null) { m = cut(new RegExp(`(?:\\bat\\b|@|\\bpe\\b|\\bpar\\b|\\bprice\\b|\\blimit\\b)\\s*${CUR}${NUM}`)) || cut(new RegExp(`${NUM}\\s*(?:pe|par)\\b`)); if (m) { f.price = n(m[1]); if (f.priceType === 'market') errors.push('Both "market" and a price were given – pick one.'); } }
  if (f.price == null && f.priceType !== 'market' && /\b(?:at|on)\s+(?:the\s+)?open(?:ing)?\b/.test(low)) f.priceType = 'market'; // "buy 5 TCS tomorrow at open"
  if (/\b(intraday|mis)\b/.test(low)) f.product = 'MIS'; else if (/\b(delivery|cnc|carry|positional|swing)\b/.test(low)) f.product = 'CNC';
  if (/\b(tomorrow|kal|amo|pre-?market|pre-?open|before (the )?open|at (the )?open|next (day|session)|kal subah)\b/.test(low)) f.when = 'tomorrow';
  if (/\b(intraday|mis)\b/.test(low) && /\b(delivery|cnc)\b/.test(low)) errors.push('Both intraday and delivery were mentioned – pick one.');
  // quantity: "10 shares", "qty 10", or the remaining whole number
  m = cut(/\b(?:qty|quantity)\s*[:=]?\s*(\d{1,7})\b/) || cut(/\b(\d{1,7})\s*(?:shares?|qty|nos|stocks?)\b/);
  if (m) f.qty = n(m[1]);
  const nums = (rest.match(/(?:^|\s)(\d{1,7}(?:\.\d+)?)(?=\s|$)/g) || []).map((x) => n(x.trim()));
  if (f.qty == null && nums.length === 1) f.qty = nums[0];
  else if (f.qty == null && nums.length > 1) {
    if (f.price == null && f.priceType !== 'market' && nums.length === 2) { f.qty = nums[0]; f.price = nums[1]; } // "buy 10 infy 1450"
    else errors.push(`I could not tell which number is the quantity (${nums.join(', ')}).`);
  } else if (nums.length && f.qty != null) errors.push(`Extra number(s) I did not understand: ${nums.join(', ')}.`);
  for (const x of nums) rest = rest.replace(new RegExp(`(^|\\s)${String(x).replace('.', '\\.')}(?=\\s|$)`), ' ');
  const words = rest.split(/[\s,;:!?()]+/).filter((w) => w && !STOP_KW.has(w) && SYM_RE.test(w) && !/^\d/.test(w));
  f.candidates = symbolCandidates(rest); f.symbol = f.candidates[0] || null;
  if (words.length > 3) { errors.push(`I could not tell which stock you mean (${words.slice(0, 5).map((w) => w.toUpperCase()).join(', ')}). Use just the NSE symbol.`); f.symbol = null; }
  if (/\b(confirm|yes|haan)\b/.test(low)) errors.push('"confirm" inside an order message is ignored – review the ticket first, then confirm it separately.');
  if (f.qty != null && !Number.isInteger(f.qty)) errors.push('Quantity must be a whole number.');
  if (!f.side) { if (!errors.length) errors.push('Say BUY or SELL.'); }
  if (!f.symbol && words.length <= 3) errors.push('Which stock? e.g. "buy 10 TATAPOWER at 412".');
  if (f.priceType !== 'market' && f.price == null) errors.push('At what price? Add "at <price>" or say "at market".');
  const strong = TRADE_HINT.test(low) || f.sl != null || f.targets.length > 0 || f.priceType === 'market' || f.when === 'tomorrow';
  return { intent: 'order', fields: f, errors, strong };
}

function parse(text) {
  const t = clean(text); const low = t.toLowerCase();
  if (!t) return { intent: 'none' };
  let m = t.match(CONFIRM_ID_RE); if (m) return { intent: 'confirm', ticketId: m[1].toUpperCase().replace(/^T(?!-)/, 'T-') };
  if (CONFIRM_RE.test(t)) return { intent: 'confirm' };
  m = t.match(REJECT_RE); if (m) return { intent: 'reject', ticketId: m[3] ? m[3].toUpperCase() : undefined };
  const oneLine = !/[\r\n]/.test(t) && t.length <= MAX_ORDER_TEXT;
  if (/^(help|\?|trading help|what can you do( in trading)?|commands)\s*\??$/i.test(t)) return { intent: 'help' };
  const nav = low.match(/^(?:open|go to)\s+(dashboard|chart|orders|positions|holdings|stock study|plan tomorrow|planner|daily goal|scanner|trade settings)[.!]?$/);
  if (oneLine && nav) {
    const view = { dashboard: 'dash', chart: 'chart', 'stock study': 'study', 'plan tomorrow': 'tomorrow',
      'daily goal': 'goal', 'trade settings': 'settings' }[nav[1]] || nav[1];
    return { intent: 'navigate', view, label: nav[1] };
  }
  if (oneLine) {
    const goal = low.match(/^(?:please\s+)?(?:i (?:want|need)\s+|aim for\s+|plan for\s+|target\s+)?(?:a\s+)?(?:(?:net\s+)?profit(?:\s+goal|\s+target)?(?:\s+of)?\s+)?(?:₹|rs\.?|inr)?\s*(\d{1,7}(?:\.\d{1,2})?)\s*(?:rupees?|inr)?\s*(?:in\s+)?(?:net\s+)?(?:profit\s*)?(today|tomorrow|next session)(?:\s+(?:for|on)\s+((?:nse:|bse:)?[a-z][a-z0-9&_.-]{0,39}))?(?:[,;]?\s+with\s+(?:a\s+)?(?:max(?:imum)?\s+loss|risk(?:\s+budget)?)(?:\s+of)?\s*(?:₹|rs\.?|inr)?\s*(\d{1,7}(?:\.\d{1,2})?))?\s*[.!?]*$/);
    if (goal && /\b(profit|target|aim|plan)\b/.test(low))
      return { intent: 'profit_goal', profit: n(goal[1]), when: goal[2], symbol: goal[3]?.toUpperCase(), risk: n(goal[4]) };
    const news = t.match(/^(?:show\s+(?:me\s+)?|check\s+)?(?:latest\s+)?(?:news|filings)\s+(?:for|on)\s+((?:NSE:|BSE:)?[A-Z][A-Z0-9&_.-]{0,39})[.!?]*$/i);
    if (news) {
      const [exchange, symbol] = (news[1].includes(':') ? news[1] : 'NSE:' + news[1]).toUpperCase().split(':');
      return { intent: 'stock_news', exchange, symbol };
    }
    if (/^(?:show (?:me )?|list (?:my )?|what are my )?(?:open orders|positions|holdings)[.!?]*$/.test(low))
      return { intent: 'account_view', view: low.match(/(open orders|positions|holdings)/)[1] };
  }
  // place / execute ideas shown earlier
  m = low.match(/\b(?:place|execute|exec|take|buy|sell|lagao|laga do|go with|book|do)\b.*?\bideas?\s*(?:no\.?|number|#)?\s*(\d{1,2}(?:\s*(?:,|and|&|\+)\s*\d{1,2})*)/) || low.match(/^ideas?\s*#?\s*(\d{1,2}(?:\s*(?:,|and|&)\s*\d{1,2})*)\s*(?:lagao|laga do|kar do|karo|place|execute|le lo|lelo)\b/);
  if (m && oneLine) return { intent: 'place_ideas', which: [...new Set(m[1].split(/\s*(?:,|and|&|\+)\s*/).map(Number))].filter((x) => x >= 1 && x <= 20) };
  if (oneLine && /^(?:please\s+)?(?:place|execute|exec|take|do|buy|lagao|kar do|book)\s+(?:these|them|all|all (?:of )?(?:these|them|the ideas)|these ideas|all ideas|both|sab|sabhi)(?:\s+(?:ideas|orders|trades))?\s*(?:please|pls|now)?\s*[.!]*$/i.test(low)) return { intent: 'place_ideas', which: 'all' };
  if (oneLine && /^(?:sab|sabhi|saare|ye sab|yeh sab)\s+(?:lagao|laga do|kar do|place karo|execute karo)\s*[.!]*$/i.test(low)) return { intent: 'place_ideas', which: 'all' };
  // cancel / exit / modify
  if (oneLine && /\bcancel\b/.test(low)) {
    if (/\b(all|sab|saare|every)\b.*\borders?\b|\borders?\b.*\b(all|sab)\b/.test(low)) return { intent: 'cancel_order', all: true };
    m = t.match(/\bcancel\s+(?:the\s+)?(?:order\s*(?:id|no\.?|#)?\s*)?([A-Za-z0-9_-]{4,40})\b/i);
    if (m && !/^(order|ticket|this|that|it|plan)$/i.test(m[1])) return { intent: 'cancel_order', orderId: m[1] };
    if (/\border\b/.test(low)) return { intent: 'cancel_order', orderId: null, errors: ['Which order? Say "cancel order <order id>" or "cancel all orders".'] };
  }
  if (oneLine && /\b(exit|close|square\s*-?\s*off|squareoff|sell)\s+(?:all|everything|sab|saare|sabhi)(?:\s+(?:my\s+)?(?:positions?|trades?|stocks?))?\b/.test(low)) return { intent: 'exit_all' };
  if (oneLine && /^(?:exit|close|square\s*-?\s*off)\s+(?:my\s+)?(?:position\s+(?:in\s+)?)?([a-z0-9&_.-]{2,40})(?:\s+position)?\s*[.!]*$/i.test(low)) { const c = symbolCandidates(low.replace(/^(exit|close|square\s*-?\s*off)\s+/, '')); if (c.length) return { intent: 'exit_symbol', symbol: c[0], candidates: c }; }
  if (oneLine && /\b(?:sl|stop\s*-?\s*loss|stoploss|stop)\b/.test(low) && (/\b(modify|change|move|update|shift|trail|set|badlo|badal|kar do|karo)\b/.test(low) || /^(?:new\s+)?(?:sl|stop\s*-?\s*loss|stoploss)\s+(?:to\s+)?\d/.test(low)) && !has(BUY_W.concat(SELL_W), low.split(/\s+/))) {
    m = low.match(new RegExp(`\\b(?:to|=|pe|par|at)\\s*${CUR}${NUM}`)) || low.match(new RegExp(`${CUR}${NUM}(?!.*\\d)`));
    const sym = symbolCandidates(low.replace(/\b(modify|change|move|update|shift|trail|set|badlo|badal|my|of|for|in|the|sl|stop\s*-?\s*loss|stoploss|stop|to|kar|karo|do)\b/g, ' ').replace(/\d+(\.\d+)?/g, ' '));
    return { intent: 'modify_sl', price: m ? n(m[1]) : null, symbol: sym[0] || null, candidates: sym, errors: m ? [] : ['To what price? e.g. "modify SL to 400".'] };
  }
  // "should I buy X?" / "X lena chahiye?"
  m = low.match(/\b(?:should|shall|can)\s+i\s+(buy|sell|short|hold|exit)\s+(?:some\s+)?([a-z0-9&_.\- ]{2,40}?)\s*(?:now|today|tomorrow|kal|or not|\?|$)/) || low.match(/^([a-z0-9&_.\- ]{2,40}?)\s+(?:kharid(?:u|oon|na)?|lena|le lu|lu)\s*(?:chahiye|kya|\?|$)/) || low.match(/\b(?:is|are)\s+([a-z0-9&_.-]{2,40})\s+(?:a\s+)?(?:good\s+)?(buy|sell)\b/);
  if (m && oneLine) {
    let side = 'BUY'; let what = m[2] != null ? m[2] : m[1];
    if (m[2] != null && /^(buy|sell|short|hold|exit)$/.test(m[1])) { side = /sell|short|exit/.test(m[1]) ? 'SELL' : 'BUY'; what = m[2]; } else if (m[2] && /^(buy|sell)$/.test(m[2])) { side = m[2].toUpperCase(); what = m[1]; }
    const c = symbolCandidates(what); if (c.length && !/^(it|this|that|now|today|stocks?|shares?|something|anything)$/i.test(c[0])) return { intent: 'ask_symbol', symbol: c[0], candidates: c, side };
  }
  // orders
  const toks = low.split(/[\s,]+/);
  if (has(BUY_W.concat(SELL_W), toks) && (/\d/.test(low) || /\b(market|mkt)\b/.test(low)) && !/\b(what|which|kya|kaun|kaunsa|should|suggest|recommend)\b/.test(low)) {
    if (!oneLine) return { intent: 'none', reason: 'Order commands must be a single short line typed by you (pasted text is never treated as an order).' };
    return parseOrder(t);
  }
  // ideas
  const ask = /\b(what|which|kya|kaun|kaunsa|kaunse|suggest|suggestion|ideas?|recommend|tips?|picks?|best|top|opportunit(y|ies)|setups?)\b/.test(low);
  const tradey = /\b(buy|sell|kharid\w*|bech\w*|stocks?|shares?|trades?|trading|smallcap|small cap|midcap|mid cap|intraday|nifty|invest\w*)\b/.test(low);
  if (ask && tradey) return { intent: 'ideas', scope: parseScope(low), side: /\b(sell|short|bech\w*)\b/.test(low) && !/\bbuy\b/.test(low) ? 'SELL' : undefined };
  return { intent: 'none' };
}

/** Strict validation of order fields (also used for AI-extracted fields, which must have exactly these keys). */
const FIELD_KEYS = ['side', 'qty', 'symbol', 'exchange', 'priceType', 'price', 'sl', 'targets', 'product', 'when'];
function validateFields(f, { maxQty = 100000, ltp = null, strictKeys = false } = {}) {
  const errors = []; const warnings = [];
  if (!f || typeof f !== 'object' || Array.isArray(f)) return { ok: false, errors: ['No order fields.'] };
  if (strictKeys) { const extra = Object.keys(f).filter((k) => !FIELD_KEYS.includes(k)); if (extra.length) errors.push('Unexpected fields: ' + extra.join(', ')); }
  const o = { side: String(f.side || '').toUpperCase(), qty: Number(f.qty), symbol: String(f.symbol || '').toUpperCase().trim(), exchange: String(f.exchange || 'NSE').toUpperCase(), priceType: f.priceType || 'limit', price: f.price == null || f.price === '' ? null : Number(f.price), sl: f.sl == null || f.sl === '' ? null : Number(f.sl), targets: (Array.isArray(f.targets) ? f.targets : f.targets != null ? [f.targets] : []).map(Number).filter((x) => x > 0).slice(0, 2), product: f.product ? String(f.product).toUpperCase() : null, when: f.when === 'tomorrow' ? 'tomorrow' : 'now' };
  if (!['BUY', 'SELL'].includes(o.side)) errors.push('Side must be BUY or SELL.');
  if (!/^[A-Z0-9&][A-Z0-9&_.-]{0,39}$/.test(o.symbol)) errors.push('Symbol looks wrong.');
  if (!['NSE', 'BSE'].includes(o.exchange)) errors.push('Only NSE/BSE equity orders are supported in chat.');
  if (!Number.isInteger(o.qty) || o.qty < 1) errors.push('Quantity must be a whole number ≥ 1.');
  else if (o.qty > maxQty) errors.push(`Quantity ${o.qty} is above the hard cap of ${maxQty}.`);
  if (!['market', 'limit', 'stop'].includes(o.priceType)) errors.push('Price type must be market, limit or stop.');
  if (o.priceType !== 'market' && !(o.price > 0 && Number.isFinite(o.price))) errors.push('Price must be a positive number.');
  if (o.priceType === 'market' && o.price != null) errors.push('Market orders take no price.');
  if (o.product && !['CNC', 'MIS'].includes(o.product)) errors.push('Product must be CNC (delivery) or MIS (intraday).');
  const ref = o.priceType === 'market' ? Number(ltp) || null : o.price;
  const tick05 = (x) => Math.round(x * 20) / 20; const dir = o.side === 'SELL' ? -1 : 1;
  if (!strictKeys && f.slPct != null) { const p = Number(f.slPct); if (!(p >= 0.25 && p <= 20)) errors.push('Stop-loss % must be between 0.25% and 20%.'); else if (!ref) errors.push('Need an entry price (or a live price) to work out a % stop-loss.'); else o.sl = tick05(ref * (1 - dir * p / 100)); }
  if (!strictKeys && f.targetPct != null) { const p = Number(f.targetPct); if (!(p > 0 && p <= 50)) errors.push('Target % must be between 0% and 50%.'); else if (!ref) errors.push('Need an entry price (or a live price) to work out a % target.'); else o.targets = [tick05(ref * (1 + dir * p / 100))]; }
  if (o.sl != null && !(o.sl > 0 && Number.isFinite(o.sl))) errors.push('Stop-loss must be a positive number.');
  if (ref && o.sl > 0) {
    if (o.side === 'BUY' && o.sl >= ref) errors.push(`For a BUY the stop-loss (₹${o.sl}) must be below the entry (₹${ref}).`);
    if (o.side === 'SELL' && o.sl <= ref) errors.push(`For a SELL the stop-loss (₹${o.sl}) must be above the entry (₹${ref}).`);
    if (Math.abs(ref - o.sl) / ref > 0.25) errors.push(`Stop-loss ₹${o.sl} is more than 25% away from the entry ₹${ref} – is that a typo? Use a price, or a % like "sl 2%".`);
  }
  if (ref) for (const tg of o.targets) {
    if (o.side === 'BUY' && tg <= ref) errors.push(`For a BUY the target (₹${tg}) must be above the entry (₹${ref}).`);
    if (o.side === 'SELL' && tg >= ref) errors.push(`For a SELL the target (₹${tg}) must be below the entry (₹${ref}).`);
  }
  if (ltp && o.price && Math.abs(o.price - ltp) / ltp > 0.2) warnings.push(`Price ₹${o.price} is ${(((o.price - ltp) / ltp) * 100).toFixed(1)}% away from the last price ₹${ltp} – check for a typo.`);
  if (o.sl == null) warnings.push('No stop-loss – your loss is not capped.');
  return { ok: !errors.length, errors, warnings, order: o };
}

module.exports = { parse, validateFields, symbolCandidates, FIELD_KEYS, MAX_ORDER_TEXT, CONFIRM_RE };
