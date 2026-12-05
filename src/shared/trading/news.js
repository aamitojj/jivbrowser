'use strict';
/**
 * News & corporate events: parsers for NSE (announcements, board meetings, corporate actions, event calendar,
 * bulk/block deals), BSE announcements and RSS (Google News / Moneycontrol / ET Markets), plus normalise, dedupe,
 * event classification and event-risk. Pure – the host does the (polite, cached) fetching.
 * Item: { id, source, kind:'announcement'|'board_meeting'|'corp_action'|'event'|'deal'|'news', symbol, title, detail,
 *         url, ts (ms), eventDate? (YYYY-MM-DD), category, official:boolean }
 */
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const IST = 5.5 * 3600e3;
const NSE = (sym) => `https://www.nseindia.com/api/%s?index=equities&symbol=${encodeURIComponent(sym)}`;
const URLS = {
  announcements: (s) => NSE(s).replace('%s', 'corporate-announcements'),
  boardMeetings: (s) => NSE(s).replace('%s', 'corporate-board-meetings'),
  corpActions: (s) => NSE(s).replace('%s', 'corporates-corporateActions'),
  eventCalendar: (s) => NSE(s).replace('%s', 'event-calendar'),
  largeDeals: 'https://www.nseindia.com/api/snapshot-capital-market-largedeal',
  bse: (scrip, fromYmd, toYmd) => `https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno=1&strCat=-1&strPrevDate=${fromYmd}&strScrip=${encodeURIComponent(scrip)}&strSearch=P&strToDate=${toYmd}&strType=C&subcategory=-1`,
  googleNews: (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`,
  moneycontrol: 'https://www.moneycontrol.com/rss/marketreports.xml',
  etMarkets: 'https://economictimes.indiatimes.com/markets/stocks/news/rssfeeds/2146842.cms',
};

/** Parse NSE/BSE/RSS date strings into epoch ms (IST assumed when no zone). */
function parseDate(s) {
  if (s == null || s === '' || s === '-') return null;
  if (typeof s === 'number') return s;
  const str = String(s).trim();
  let m = str.match(/^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/](\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/); // 06-Aug-2026 22:04:15
  if (m && MON[m[2].toLowerCase()] != null) return Date.UTC(+m[3], MON[m[2].toLowerCase()], +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - IST;
  m = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/); // 25-10-2026 10:00
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - IST;
  m = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/); // ISO (BSE uses no zone = IST)
  if (m) { const base = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)); if (!m[7]) return base - IST; const t = Date.parse(str); return Number.isNaN(t) ? base - IST : t; }
  const t = Date.parse(str); return Number.isNaN(t) ? null : t; // RFC 822 (RSS)
}
const ymd = (ms) => (ms == null ? null : new Date(ms + IST).toISOString().slice(0, 10));
const clean = (s) => String(s == null ? '' : s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/\s+/g, ' ').trim();
const arr = (j) => (Array.isArray(j) ? j : j && Array.isArray(j.data) ? j.data : j && Array.isArray(j.Table) ? j.Table : []);

/** Event categories (used for event risk + sentiment context). Order matters: first match wins. */
const CATS = [
  ['results', /\b(financial results?|quarterly results?|q[1-4] ?(fy)?\d{0,4} results?|audited results|unaudited|earnings)\b/i],
  ['board_meeting', /\bboard meeting\b/i],
  ['dividend', /\bdividend\b/i], ['bonus', /\bbonus\b/i], ['split', /\b(split|sub-?division)\b/i], ['buyback', /\bbuy-?back\b/i], ['rights', /\brights issue|\brights\b/i],
  ['fund_raising', /\b(fund raising|qip|preferential|allotment|ncd|warrants|alteration of capital)\b/i],
  ['merger', /\b(merger|amalgamation|demerger|acquisition|scheme of arrangement)\b/i],
  ['order_win', /\b(order|contract|bags|wins|awarded|letter of award|loa)\b/i],
  ['credit_rating', /\bcredit rating|rating\b/i], ['pledge', /\bpledge|encumbrance\b/i],
  ['management', /\b(resign|appointment|cessation|ceo|cfo|managing director|key managerial)\b/i],
  ['regulatory', /\b(sebi|show cause|penalty|order passed|litigation|tax demand|raid|search|gst|ed |enforcement|nclt|insolvency)\b/i],
  ['agm', /\b(agm|egm|general meeting|postal ballot|e-?voting)\b/i],
  ['investor_meet', /\b(analyst|investor|institutional) (meet|call)|earnings call|con-?call\b/i],
  ['deal', /\b(bulk|block) deal\b/i],
];
function categorize(text) { for (const [c, re] of CATS) if (re.test(text)) return c; return 'general'; }
const RISKY = new Set(['results', 'board_meeting', 'merger', 'regulatory', 'fund_raising', 'rights', 'split', 'bonus']);

function mk(o) { const title = clean(o.title).slice(0, 400); const it = { source: o.source, kind: o.kind, symbol: o.symbol || null, title, detail: clean(o.detail).slice(0, 1200), url: o.url || null, ts: o.ts || null, eventDate: o.eventDate || null, official: !!o.official }; it.category = o.category || categorize(`${title} ${it.detail}`); it.id = o.id || `${o.source}:${keyOf(it)}`; return it; }

function fromNseAnnouncements(j) {
  return arr(j).map((r) => mk({ source: 'NSE', kind: 'announcement', official: true, symbol: r.symbol, title: r.desc || r.subject, detail: r.attchmntText, url: r.attchmntFile, ts: parseDate(r.an_dt || r.sort_date || r.dt), id: r.seq_id ? 'NSE:ann:' + r.seq_id : undefined }));
}
function fromNseBoardMeetings(j) {
  return arr(j).map((r) => { const d = parseDate(r.bm_date || r.meetingDate); return mk({ source: 'NSE', kind: 'board_meeting', official: true, symbol: r.bm_symbol || r.symbol, title: `Board meeting: ${r.bm_purpose || r.purpose || ''}`, detail: r.bm_desc || r.description, url: r.attachment || null, ts: parseDate(r.bm_timestamp || r.sort_date) || d, eventDate: ymd(d), category: /result/i.test(`${r.bm_purpose} ${r.bm_desc}`) ? 'results' : 'board_meeting' }); });
}
function fromNseCorpActions(j) {
  return arr(j).map((r) => { const ex = parseDate(r.exDate); return mk({ source: 'NSE', kind: 'corp_action', official: true, symbol: r.symbol, title: r.subject || r.purpose, detail: `Ex-date ${r.exDate || '-'}, record date ${r.recDate || '-'}`, ts: ex, eventDate: ymd(ex) }); });
}
function fromNseEventCalendar(j) {
  return arr(j).map((r) => { const d = parseDate(r.date); return mk({ source: 'NSE', kind: 'event', official: true, symbol: r.symbol, title: `${r.purpose || 'Event'}`, detail: r.bm_desc || r.description, ts: d, eventDate: ymd(d), category: /result/i.test(`${r.purpose} ${r.bm_desc}`) ? 'results' : undefined }); });
}
/** NSE large-deal snapshot → bulk/block deals, optionally only for `symbols` (Set). */
function fromNseLargeDeals(j, symbols) {
  const out = [];
  for (const [key, label] of [['BULK_DEALS_DATA', 'Bulk'], ['BLOCK_DEALS_DATA', 'Block'], ['SHORT_DEALS_DATA', 'Short']]) {
    for (const r of (j && j[key]) || []) {
      if (symbols && !symbols.has(r.symbol)) continue;
      const qty = Number(String(r.qty || r.quantity || '').replace(/,/g, '')); const px = Number(String(r.watp || r.tradePrice || r.price || '').replace(/,/g, ''));
      const side = String(r.buySell || r.buy_sell || '').toUpperCase();
      out.push(mk({ source: 'NSE', kind: 'deal', official: true, symbol: r.symbol, title: `${label} deal: ${r.clientName || r.client || 'client'} ${side === 'BUY' ? 'bought' : side === 'SELL' ? 'sold' : side} ${qty ? qty.toLocaleString('en-IN') : ''} @ ₹${px || '-'}`, detail: r.name || '', ts: parseDate(r.date), category: 'deal', id: `NSE:deal:${label}:${r.symbol}:${r.date}:${r.clientName}:${side}:${qty}` }));
      out[out.length - 1].dealSide = side; out[out.length - 1].dealValue = qty * px;
    }
  }
  return out;
}
function fromBse(j, symbol) {
  return arr(j).map((r) => mk({ source: 'BSE', kind: 'announcement', official: true, symbol: symbol || null, title: r.NEWSSUB || r.HEADLINE, detail: r.HEADLINE && r.NEWSSUB !== r.HEADLINE ? r.HEADLINE : r.MORE, url: r.ATTACHMENTNAME ? 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/' + r.ATTACHMENTNAME : null, ts: parseDate(r.DissemDT || r.NEWS_DT), id: r.NEWSID ? 'BSE:' + r.NEWSID : undefined, category: r.CATEGORYNAME && /result/i.test(r.CATEGORYNAME) ? 'results' : undefined }));
}
/** Minimal RSS 2.0 parser (no deps). Google News titles are "Headline - Publisher". */
function parseRss(xml, { source = 'RSS', symbol = null } = {}) {
  const out = []; const items = String(xml || '').match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const tag = (s, t) => { const m = s.match(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)<\\/${t}>`, 'i')); return m ? m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1') : ''; };
  for (const it of items) {
    let title = clean(tag(it, 'title')); let publisher = clean(tag(it, 'source'));
    if (!publisher && /news\.google\./.test(tag(it, 'link'))) { const m = title.match(/\s[-–]\s([^-–]{2,60})$/); if (m) publisher = m[1].trim(); }
    if (publisher && title.endsWith(' - ' + publisher)) title = title.slice(0, -(publisher.length + 3));
    const link = clean(tag(it, 'link')) || null; if (!title) continue;
    const n = mk({ source: publisher ? `${source}: ${publisher}` : source, kind: 'news', official: false, symbol, title, detail: tag(it, 'description'), url: link && /^https?:\/\//i.test(link) ? link : null, ts: parseDate(clean(tag(it, 'pubDate'))) });
    n.publisher = publisher || null; out.push(n);
  }
  return out;
}
/** Keep only general-feed items that mention the company (name words or symbol). */
function mentions(item, { symbol, name }) {
  const text = `${item.title} ${item.detail}`.toLowerCase();
  if (symbol && new RegExp(`\\b${symbol.toLowerCase().replace(/[^a-z0-9]/g, '\\$&')}\\b`).test(text)) return true;
  const core = String(name || '').toLowerCase().replace(/\b(limited|ltd|india|industries|corporation|company|co|the|of|and|&)\b\.?/g, ' ').replace(/[^a-z0-9 ]/g, ' ').trim();
  return core.length >= 4 && text.includes(core.split(/\s+/).slice(0, 2).join(' '));
}
/** Dedupe key: normalised title (publisher suffix/punctuation/stopwords stripped) + IST day. */
function keyOf(it) {
  const t = String(it.title || '').toLowerCase().replace(/\s[-–|]\s[^-–|]{2,40}$/, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\b(the|a|an|of|to|in|on|for|and|ltd|limited|shares?|stock)\b/g, ' ').replace(/\s+/g, ' ').trim();
  return `${(it.symbol || '').toUpperCase()}|${t.slice(0, 90)}|${ymd(it.ts) || it.eventDate || ''}`;
}
const RANK = { NSE: 3, BSE: 2 };
/** Merge lists, drop duplicates (same id, same url, or same normalised title+day), prefer official sources. Newest first. */
function dedupe(lists) {
  const byKey = new Map(); const seenUrl = new Map();
  const score = (x) => (x.official ? 10 : 0) + (RANK[x.source] || 0) + (x.detail ? 1 : 0);
  for (const it of [].concat(...lists)) {
    if (!it || !it.title) continue;
    const k = keyOf(it); const u = it.url ? it.url.replace(/[?#].*$/, '') : null;
    const prevK = byKey.get(k) || (u && seenUrl.get(u)) || byKey.get('id:' + it.id);
    if (prevK) { if (score(it) > score(prevK.item)) { prevK.item = { ...it, alsoIn: [...new Set([...(prevK.item.alsoIn || []), prevK.item.source])] }; } else prevK.item.alsoIn = [...new Set([...(prevK.item.alsoIn || []), it.source])]; continue; }
    const box = { item: { ...it } }; byKey.set(k, box); byKey.set('id:' + it.id, box); if (u) seenUrl.set(u, box);
  }
  const uniq = new Set(); const out = [];
  for (const b of byKey.values()) if (!uniq.has(b)) { uniq.add(b); out.push(b.item); }
  return out.sort((a, b) => (b.ts || 0) - (a.ts || 0));
}
/** New items since the previously seen ids (for alerts). */
function fresh(items, seenIds) { const s = seenIds instanceof Set ? seenIds : new Set(seenIds || []); return items.filter((i) => !s.has(i.id)); }

/**
 * Event risk around `now`: upcoming results/board meetings/ex-dates.
 * returns { level:'none'|'watch'|'high'|'today', sizeMult, events:[{title, eventDate, daysAway, category}], notes:[] }
 */
function eventRisk(items, now = Date.now(), { lookaheadDays = 3 } = {}) {
  const today = ymd(now); const dayMs = 86400e3; const evs = [];
  for (const it of items || []) {
    const d = it.eventDate;
    if (!d) continue;
    const daysAway = Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / dayMs);
    if (daysAway < 0 || daysAway > lookaheadDays) continue;
    if (!RISKY.has(it.category) && it.kind !== 'corp_action') continue;
    evs.push({ title: it.title, eventDate: d, daysAway, category: it.category, kind: it.kind });
  }
  evs.sort((a, b) => a.daysAway - b.daysAway);
  const notes = []; let level = 'none'; let sizeMult = 1;
  const major = evs.filter((e) => ['results', 'board_meeting', 'merger', 'fund_raising', 'rights'].includes(e.category));
  if (major.some((e) => e.daysAway === 0)) { level = 'today'; sizeMult = 0; notes.push(`Event today (${major.find((e) => e.daysAway === 0).title}) – gap/volatility risk; avoid new positions or wait until after the announcement.`); }
  else if (major.some((e) => e.daysAway <= 1)) { level = 'high'; sizeMult = 0.5; notes.push(`Event tomorrow (${major.find((e) => e.daysAway <= 1).title}) – size halved; consider waiting.`); }
  else if (major.length) { level = 'watch'; sizeMult = 0.75; notes.push(`Event in ${major[0].daysAway} days (${major[0].title}) – size reduced.`); }
  for (const e of evs.filter((x) => x.kind === 'corp_action')) notes.push(`Corporate action ${e.title} on ${e.eventDate} – price will adjust on the ex-date; stops/targets may need updating.`);
  // recent regulatory/negative official news also raises risk
  const recentReg = (items || []).filter((i) => i.category === 'regulatory' && i.ts && now - i.ts < 3 * dayMs);
  if (recentReg.length) { if (level === 'none') level = 'watch'; sizeMult = Math.min(sizeMult, 0.75); notes.push(`Recent regulatory/legal item: “${recentReg[0].title.slice(0, 90)}”.`); }
  return { level, sizeMult, events: evs, notes };
}
module.exports = { URLS, parseDate, ymd, clean, categorize, CATS, fromNseAnnouncements, fromNseBoardMeetings, fromNseCorpActions, fromNseEventCalendar, fromNseLargeDeals, fromBse, parseRss, mentions, keyOf, dedupe, fresh, eventRisk };
