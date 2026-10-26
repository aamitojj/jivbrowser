'use strict';
/**
 * Stock Intelligence fetcher (main process): NSE announcements / board meetings / corporate actions / event calendar /
 * bulk-block deals, BSE announcements, Google News RSS (+ optional Moneycontrol / ET Markets RSS).
 * Polite: one request per host every ~1.2 s (NseClient), per-symbol cache (10 min), stale cache on errors.
 * Sends nothing but the public symbol/company name in the query. No credentials, no profile data.
 */
const news = require('../../shared/trading/news');
const sentiment = require('../../shared/trading/sentiment');
const BSE_HEADERS = { Referer: 'https://www.bseindia.com/', Origin: 'https://www.bseindia.com' };
const yyyymmdd = (ms) => new Date(ms + 5.5 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');

class NewsService {
  constructor({ nse, now = () => Date.now(), ttlMs = 10 * 60e3, sources = {} }) { this.nse = nse; this.now = now; this.ttl = ttlMs; this.cache = new Map(); this.sources = { nse: true, bse: true, google: true, moneycontrol: false, et: false, deals: true, ...sources }; this.dealsCache = null; }
  async deals() { if (this.dealsCache && this.now() - this.dealsCache.at < this.ttl) return this.dealsCache.j; const j = await this.nse.get(news.URLS.largeDeals, { json: true }); this.dealsCache = { at: this.now(), j }; return j; }
  /** returns {items, errors:[{source, error}], at, cached} */
  async forSymbol({ symbol, name, bseCode }, { force = false, officialOnly = false } = {}) {
    const key = symbol + (officialOnly ? ':off' : ''); const c = this.cache.get(key);
    if (!force && c && this.now() - c.at < this.ttl) return { ...c, cached: true };
    const S = this.sources; const lists = []; const errors = [];
    const run = async (src, fn) => { try { lists.push(await fn()); } catch (e) { errors.push({ source: src, error: String(e.message || e).slice(0, 160) }); } };
    if (S.nse) {
      await run('NSE announcements', async () => news.fromNseAnnouncements(await this.nse.get(news.URLS.announcements(symbol), { json: true })));
      await run('NSE board meetings', async () => news.fromNseBoardMeetings(await this.nse.get(news.URLS.boardMeetings(symbol), { json: true })));
      await run('NSE corporate actions', async () => news.fromNseCorpActions(await this.nse.get(news.URLS.corpActions(symbol), { json: true })));
      if (!officialOnly) await run('NSE event calendar', async () => news.fromNseEventCalendar(await this.nse.get(news.URLS.eventCalendar(symbol), { json: true })));
      if (S.deals && !officialOnly) await run('NSE bulk/block deals', async () => news.fromNseLargeDeals(await this.deals(), new Set([symbol])));
    }
    if (S.bse && bseCode && !officialOnly) await run('BSE announcements', async () => news.fromBse(await this.nse.get(news.URLS.bse(bseCode, yyyymmdd(this.now() - 30 * 86400e3), yyyymmdd(this.now())), { json: true, headers: BSE_HEADERS }), symbol));
    if (!officialOnly) {
      const q = `"${(name || symbol).replace(/"/g, '')}" NSE when:14d`;
      if (S.google) await run('Google News', async () => news.parseRss(await this.nse.get(news.URLS.googleNews(q), { xml: true }), { source: 'Google News', symbol }));
      const who = { symbol, name };
      if (S.moneycontrol) await run('Moneycontrol', async () => news.parseRss(await this.nse.get(news.URLS.moneycontrol, { xml: true, cacheKey: 'mc.xml', maxAgeMs: this.ttl }), { source: 'Moneycontrol', symbol }).filter((i) => news.mentions(i, who)));
      if (S.et) await run('ET Markets', async () => news.parseRss(await this.nse.get(news.URLS.etMarkets, { xml: true, cacheKey: 'et.xml', maxAgeMs: this.ttl }), { source: 'ET Markets', symbol }).filter((i) => news.mentions(i, who)));
    }
    const items = news.dedupe(lists).slice(0, 150);
    const out = { symbol, items, errors, at: this.now(), sentiment: sentiment.aggregate(items, { now: this.now() }), risk: news.eventRisk(items, this.now()) };
    if (items.length || !c) this.cache.set(key, out); else return { ...c, errors, cached: true, stale: true };
    return out;
  }
}
module.exports = { NewsService, BSE_HEADERS };
