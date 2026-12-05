'use strict';
/**
 * Event Radar: one feed of official corporate events for the watchlist + holdings.
 * Sources (unofficial NSE/BSE JSON endpoints, polled politely and cached by the host):
 * announcements, board meetings / results calendar, corporate actions, bulk/block deals,
 * insider trades (SEBI PIT), substantial acquisitions (SAST reg 29), promoter pledge.
 */
const news = require('./news');
const NSE = (p, s) => `https://www.nseindia.com/api/${p}?index=equities&symbol=${encodeURIComponent(s)}`;
const URLS = { pit: (s) => NSE('corporates-pit', s), sast: (s) => NSE('corporate-sast-reg29', s), pledge: (s) => NSE('corporate-pledgedata', s) };
const CATEGORIES = ['results', 'announcement', 'board_meeting', 'corp_action', 'deal', 'insider', 'sast', 'pledge'];
const CAT_LABEL = { results: 'Results', announcement: 'Announcement', board_meeting: 'Board meeting', corp_action: 'Corp. action', deal: 'Bulk/Block deal', insider: 'Insider trade', sast: 'SAST', pledge: 'Pledge' };
const arr = (j) => (Array.isArray(j) ? j : j && Array.isArray(j.data) ? j.data : []);
const num = (x) => { const v = Number(String(x == null ? '' : x).replace(/[,\s]/g, '')); return Number.isFinite(v) ? v : 0; };
const fmtCr = (v) => (v >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : v >= 1e5 ? `₹${(v / 1e5).toFixed(2)} L` : `₹${Math.round(v).toLocaleString('en-IN')}`);

function fromPit(j) {
  return arr(j).map((r) => {
    const side = String(r.tdpTransactionType || r.acqMode || '').trim(); const val = num(r.secVal); const qty = num(r.secAcq);
    const ts = news.parseDate(r.date || r.intimDt || r.acqtoDt);
    return { id: `PIT:${r.symbol}:${r.did || r.acqName}:${r.date || r.acqtoDt}:${qty}`, source: 'NSE', kind: 'insider', category: 'insider', official: true, symbol: r.symbol, title: `Insider ${/sell/i.test(side) ? 'SOLD' : /buy|acqui/i.test(side) ? 'BOUGHT' : side || 'traded'}: ${r.acqName || 'insider'} (${r.personCategory || 'insider'}) ${qty ? qty.toLocaleString('en-IN') + ' sh' : ''}${val ? ' · ' + fmtCr(val) : ''}`.trim(), detail: `${r.secType || ''} ${r.acqMode || ''} ${r.acqfromDt ? 'from ' + r.acqfromDt : ''} ${r.acqtoDt ? 'to ' + r.acqtoDt : ''}`.trim(), url: r.xbrl || null, ts, side: /sell/i.test(side) ? 'SELL' : /buy|acqui/i.test(side) ? 'BUY' : side.toUpperCase(), value: val, promoter: /promoter/i.test(r.personCategory || '') };
  });
}
function fromSast(j) {
  return arr(j).map((r) => ({ id: `SAST:${r.symbol}:${r.acquirerName}:${r.timestamp || r.date}`, source: 'NSE', kind: 'sast', category: 'sast', official: true, symbol: r.symbol, title: `SAST: ${r.acquirerName || r.acqName || 'acquirer'} ${/sale|dispos/i.test(r.acqSaleType || '') ? 'sold' : 'acquired'} – holding now ${r.totAftAcqShare || r.totAcqShare || r.afterAcqSharesPer || '?'}%`, detail: r.acqSaleType || '', url: r.attachement || r.attachment || null, ts: news.parseDate(r.timestamp || r.date) }));
}
/** latest promoter pledge % from corporate-pledgedata */
function pledgePct(j) {
  const rows = arr(j); if (!rows.length) return null; const r = rows[0];
  for (const k of ['percSharesPledged', 'per3', 'perPromoterShares', 'percPromoterShares', 'pledgedPerc']) if (r[k] != null && r[k] !== '' && Number.isFinite(num(r[k]))) return num(r[k]);
  return null;
}
/** normalise any news item into a radar item with a radar category */
function classify(it) {
  let cat = it.kind === 'insider' ? 'insider' : it.kind === 'sast' ? 'sast' : it.kind === 'deal' ? 'deal' : it.kind === 'corp_action' ? 'corp_action' : it.kind === 'board_meeting' ? 'board_meeting' : it.category === 'results' ? 'results' : it.kind === 'event' ? (it.category === 'results' ? 'results' : 'board_meeting') : it.category === 'pledge' ? 'pledge' : 'announcement';
  if (cat === 'board_meeting' && /result/i.test(it.title)) cat = 'results';
  return { ...it, radarCat: cat, catLabel: CAT_LABEL[cat] };
}
function important(it) {
  if (it.radarCat === 'results' || it.radarCat === 'sast' || it.radarCat === 'pledge') return true;
  if (it.radarCat === 'insider') return (it.value || 0) >= 1e6 || !!it.promoter;
  if (it.radarCat === 'deal') return (it.dealValue || 0) >= 1e7;
  return ['merger', 'regulatory', 'fund_raising', 'buyback', 'bonus', 'split', 'order_win', 'credit_rating'].includes(it.category);
}
/** merge + filter. filters: {cats:Set|array, symbols?, q?, since?} */
function build(lists, { cats, symbols, q, since } = {}) {
  const all = news.dedupe(lists).map(classify).map((it) => ({ ...it, important: important(it) }));
  const C = cats ? new Set(cats) : null; const S = symbols ? new Set(symbols) : null; const Q = q ? String(q).toLowerCase() : '';
  return all.filter((it) => (!C || C.has(it.radarCat)) && (!S || S.has(it.symbol)) && (!Q || `${it.symbol} ${it.title}`.toLowerCase().includes(Q)) && (!since || (it.ts || 0) >= since || (it.eventDate && Date.parse(it.eventDate) >= since)));
}
function counts(items) { const c = {}; for (const k of CATEGORIES) c[k] = 0; for (const i of items) c[i.radarCat] = (c[i.radarCat] || 0) + 1; return c; }
/** text sent to the optional AI summary – PUBLIC data only (title/detail/source/url), never account info */
function aiPayload(it) { return { symbol: it.symbol, category: it.catLabel, title: it.title, detail: String(it.detail || '').slice(0, 800), source: it.source, url: it.url, date: it.eventDate || (it.ts ? new Date(it.ts).toISOString() : null) }; }
function notifyText(it) { return `${it.symbol || ''} · ${it.catLabel}: ${it.title}`.slice(0, 240); }
/** deterministic demo events (paper/demo mode) */
function demo(now = Date.now(), syms = ['DEMO-RELIANCE', 'DEMO-INFY', 'DEMO-TCS', 'DEMO-HDFCBANK', 'DEMO-SBIN']) {
  const h = 3600e3; const d = (n) => news.ymd(now + n * 86400e3);
  const L = [
    { id: 'demo:r1', source: 'NSE', kind: 'event', category: 'results', official: true, symbol: syms[1], title: 'Financial Results for Q2 FY27 – board meeting', eventDate: d(1), ts: now - 2 * h, url: 'https://www.nseindia.com/companies-listing/corporate-filings-event-calendar' },
    { id: 'demo:a1', source: 'NSE', kind: 'announcement', category: 'order_win', official: true, symbol: syms[0], title: 'Bags order worth ₹1,250 crore from a PSU', ts: now - 1 * h, url: 'https://nsearchives.nseindia.com/corporate/DEMO_order.pdf' },
    { id: 'demo:d1', source: 'NSE', kind: 'deal', category: 'deal', official: true, symbol: syms[4], title: 'Block deal: DEMO MUTUAL FUND bought 12,50,000 @ ₹818.40', ts: now - 3 * h, dealSide: 'BUY', dealValue: 1.023e9 },
    { id: 'demo:i1', source: 'NSE', kind: 'insider', category: 'insider', official: true, symbol: syms[2], title: 'Insider SOLD: Demo Promoter Trust (Promoter Group) 2,00,000 sh · ₹62.00 Cr', ts: now - 5 * h, side: 'SELL', value: 6.2e8, promoter: true },
    { id: 'demo:s1', source: 'NSE', kind: 'sast', category: 'sast', official: true, symbol: syms[3], title: 'SAST: Demo Capital LLP acquired – holding now 5.02%', ts: now - 26 * h },
    { id: 'demo:c1', source: 'NSE', kind: 'corp_action', category: 'dividend', official: true, symbol: syms[0], title: 'Interim Dividend - Rs 5.50 Per Share', eventDate: d(3), ts: now - 30 * h, detail: `Ex-date ${d(3)}` },
    { id: 'demo:b1', source: 'BSE', kind: 'board_meeting', category: 'board_meeting', official: true, symbol: syms[4], title: 'Board meeting: Fund raising via QIP', eventDate: d(5), ts: now - 8 * h },
  ];
  return L.map((x) => ({ detail: '', url: null, eventDate: null, ...x }));
}
module.exports = { URLS, CATEGORIES, CAT_LABEL, fromPit, fromSast, pledgePct, classify, important, build, counts, aiPayload, notifyText, demo };
