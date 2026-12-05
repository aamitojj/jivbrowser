'use strict';
// v0.5.0 Stock Intelligence – news parsing/dedupe/event risk, offline sentiment, AI payload privacy,
// Trade Setup generator, polite NSE client and the news service (all offline, mocked transports).
const test = require('node:test');
const assert = require('node:assert');
const news = require('../../src/shared/trading/news');
const S = require('../../src/shared/trading/sentiment');
const setup = require('../../src/shared/trading/setup');
const { NseClient } = require('../../src/main/trading/nse');
const { NewsService } = require('../../src/main/trading/newsHost');
const NOW = Date.parse('2026-10-27T10:00:00+05:30');

test('news: NSE and BSE announcements normalise to official items', () => {
  const n = news.fromNseAnnouncements([{ symbol: 'ALPHA', desc: 'Outcome of Board Meeting', attchmntText: 'Financial results for the quarter', an_dt: '26-Oct-2026 18:30:00', seq_id: '77', attchmntFile: 'https://nsearchives.nseindia.com/x.pdf' }]);
  assert.strictEqual(n[0].source, 'NSE'); assert.ok(n[0].official); assert.strictEqual(n[0].id, 'NSE:ann:77'); assert.ok(n[0].ts > 0);
  const b = news.fromBse({ Table: [{ NEWSID: 'X1', NEWSSUB: 'Alpha Ltd - Order win of Rs 500 crore', HEADLINE: 'Alpha bags order', DissemDT: '2026-10-26T15:00:00', ATTACHMENTNAME: 'a.pdf' }] }, 'ALPHA');
  assert.strictEqual(b[0].source, 'BSE'); assert.strictEqual(b[0].symbol, 'ALPHA'); assert.match(b[0].url, /bseindia\.com/);
});
test('news: Google News RSS parsing strips the publisher and keeps only http(s) links', () => {
  const xml = '<rss><channel><item><title><![CDATA[Alpha profit jumps 40% - Mint]]></title><link>https://news.google.com/rss/articles/abc</link><pubDate>Mon, 26 Oct 2026 10:00:00 GMT</pubDate><source url="https://livemint.com">Mint</source></item>'
    + '<item><title>Evil</title><link>javascript:alert(1)</link></item></channel></rss>';
  const r = news.parseRss(xml, { source: 'Google News', symbol: 'ALPHA' });
  assert.strictEqual(r.length, 2); assert.strictEqual(r[0].title, 'Alpha profit jumps 40%'); assert.strictEqual(r[0].publisher, 'Mint');
  assert.strictEqual(r[0].source, 'Google News: Mint'); assert.strictEqual(r[1].url, null);
});
test('news: dedupe merges duplicates and prefers official sources; mentions filter', () => {
  const t = NOW - 3600e3;
  const a = { source: 'Google News: Mint', title: 'Alpha Ltd wins order', symbol: 'ALPHA', ts: t, id: 'g1', official: false };
  const b = { source: 'NSE', title: 'Alpha wins order', symbol: 'ALPHA', ts: t, id: 'n1', official: true };
  const d = news.dedupe([[a], [b]]); assert.strictEqual(d.length, 1); assert.strictEqual(d[0].source, 'NSE'); assert.ok(d[0].alsoIn.includes('Google News: Mint'));
  assert.ok(news.mentions({ title: 'Alpha Industries shares rally', detail: '' }, { symbol: 'ALPHAIND', name: 'Alpha Industries Limited' }));
  assert.ok(!news.mentions({ title: 'Markets close higher', detail: '' }, { symbol: 'ALPHA', name: 'Alpha Industries Limited' }));
  assert.deepStrictEqual(news.fresh(d, ['n1']), []);
});
test('news: event risk – results today blocks, tomorrow halves size', () => {
  const today = news.ymd(NOW); const tomorrow = news.ymd(NOW + 86400e3);
  const r0 = news.eventRisk([{ title: 'Board meeting: results', kind: 'board_meeting', category: 'results', eventDate: today }], NOW);
  assert.strictEqual(r0.level, 'today'); assert.strictEqual(r0.sizeMult, 0);
  const r1 = news.eventRisk([{ title: 'Board meeting: results', kind: 'board_meeting', category: 'results', eventDate: tomorrow }], NOW);
  assert.strictEqual(r1.level, 'high'); assert.strictEqual(r1.sizeMult, 0.5);
  assert.strictEqual(news.eventRisk([], NOW).level, 'none');
});
test('sentiment: positive, negative and negation', () => {
  assert.strictEqual(S.scoreText('Alpha net profit surges, beats estimates').label, 'positive');
  assert.strictEqual(S.scoreText('Alpha loss widens; brokerage downgrade').label, 'negative');
  assert.ok(S.scoreText('Alpha fails to beat estimates').score < 0, 'negation flips');
  assert.strictEqual(S.scoreText('Alpha to hold AGM on Friday').label, 'neutral');
});
test('sentiment: aggregate weights recency/official; AI payload has only headlines + public metadata', () => {
  const items = [{ id: 1, title: 'Profit surges to record high', ts: NOW - 3600e3, official: true }, { id: 2, title: 'Downgrade by broker', ts: NOW - 10 * 86400e3 }];
  const a = S.aggregate(items, { now: NOW }); assert.strictEqual(a.n, 2); assert.ok(a.score > 0); assert.strictEqual(a.label, 'positive');
  const p = S.aiPayload('ALPHA', [{ title: 'x', source: 'NSE', ts: NOW, official: true, category: 'results', detail: 'secret-ish detail', url: 'https://u', userId: 'AB1234' }]);
  assert.deepStrictEqual(Object.keys(p), ['symbol', 'headlines']);
  assert.deepStrictEqual(Object.keys(p.headlines[0]).sort(), ['category', 'date', 'official', 'source', 'title']);
});

function trend(dir = 1, n = 80) { const c = []; let p = 100; for (let i = 0; i < n; i++) { p *= 1 + dir * 0.006 + (i % 3 === 0 ? -0.002 * dir : 0); c.push({ time: i, open: p * 0.995, high: p * 1.01, low: p * 0.99, close: p, volume: 1e5 }); } return c; }
test('setup: uptrend + positive news → actionable BUY with stop below entry and risk-based qty', () => {
  const s = setup.generate({ symbol: 'ALPHA', candles: trend(1), sentiment: S.aggregate([{ title: 'Profit surges, beats estimates', ts: NOW, official: true }], { now: NOW }), capital: 100000, riskPct: 1 });
  assert.strictEqual(s.direction, 'BUY'); assert.ok(s.actionable); assert.ok(s.stop < s.entry && s.targets[0] > s.entry);
  assert.ok(s.riskAmount <= 1000 + 1e-6); assert.strictEqual(s.label, 'Ideas, not investment advice.');
  assert.strictEqual(s.planInput.side, 'BUY'); assert.strictEqual(s.planInput.product, 'CNC');
  const capped = setup.generate({ symbol: 'ALPHA', candles: trend(1), limits: { maxQty: 3 } }); assert.ok(capped.qty <= 3);
});
test('setup: event today is never actionable; bearish without intraday is advisory only; no data → NONE', () => {
  const ev = setup.generate({ symbol: 'ALPHA', candles: trend(1), risk: { level: 'today', sizeMult: 0, notes: ['Event today'] } });
  assert.strictEqual(ev.actionable, false); assert.ok(ev.confidence <= 25);
  const dn = setup.generate({ symbol: 'BETA', candles: trend(-1) }); assert.strictEqual(dn.direction, 'SELL'); assert.strictEqual(dn.actionable, false);
  const dn2 = setup.generate({ symbol: 'BETA', candles: trend(-1), intraday: true }); assert.strictEqual(dn2.product, 'MIS'); assert.ok(dn2.stop > dn2.entry); assert.strictEqual(dn2.planInput.mode, 'local');
  assert.strictEqual(setup.generate({ symbol: 'Z', candles: [] }).direction, 'NONE');
});
test('NSE client: cookie warm-up, retry on 403, polite spacing, HTML guard', async () => {
  const calls = []; let t = 0; const slept = []; let first = true;
  const transport = async (url, headers) => {
    calls.push({ url, cookie: headers.Cookie });
    if (url === 'https://www.nseindia.com/') return { status: 200, text: '<html>', headers: { 'set-cookie': ['nsit=abc; Path=/', 'bm_sv=xyz; Path=/'] } };
    if (/api\/x/.test(url) && first) { first = false; return { status: 403, text: '' }; }
    if (/html/.test(url)) return { status: 200, text: '<html>blocked</html>' };
    return { status: 200, text: '{"ok":1}' };
  };
  const c = new NseClient({ transport, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; }, minGapMs: 1000 });
  assert.deepStrictEqual(await c.get('https://www.nseindia.com/api/x', { json: true }), { ok: 1 });
  assert.strictEqual(calls[0].url, 'https://www.nseindia.com/'); assert.ok(calls.filter((x) => /api\/x/.test(x.url)).every((x) => x.cookie === 'nsit=abc; bm_sv=xyz'));
  await c.get('https://www.nseindia.com/api/y', { json: true }); assert.ok(slept.length >= 1 && slept[0] <= 1000);
  await assert.rejects(c.get('https://archives.nseindia.com/html.csv'), /HTML page/);
});
test('NewsService: merges sources, reports per-source errors, caches', async () => {
  const today = news.ymd(NOW); let hits = 0;
  const nse = { get: async (url) => {
    hits++;
    if (/announcements/.test(url)) return [{ symbol: 'ALPHA', desc: 'Alpha wins order worth Rs 300 crore', an_dt: '27-Oct-2026 09:00:00', seq_id: '1' }];
    if (/board-meetings|boardMeeting|board/i.test(url)) return [{ bm_symbol: 'ALPHA', bm_purpose: 'Financial Results', bm_date: today.split('-').reverse().join('-') }];
    if (/news\.google/.test(url)) return '<rss><item><title>Alpha profit surges - Mint</title><link>https://news.google.com/a</link></item></rss>';
    throw new Error('HTTP 503');
  } };
  const svc = new NewsService({ nse, now: () => NOW });
  const r = await svc.forSymbol({ symbol: 'ALPHA', name: 'Alpha Ltd' });
  assert.ok(r.items.length >= 2); assert.ok(r.errors.length >= 1 && r.errors.every((e) => /503/.test(e.error)));
  assert.ok(r.sentiment.n >= 2); assert.ok(['none', 'watch', 'high', 'today'].includes(r.risk.level));
  const before = hits; const r2 = await svc.forSymbol({ symbol: 'ALPHA', name: 'Alpha Ltd' }); assert.ok(r2.cached); assert.strictEqual(hits, before);
});
