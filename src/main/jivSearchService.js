'use strict';
/**
 * Jiv Search service (main process). No AI and no keys: search source → fetch top pages → readable text →
 * local extractive summary (src/shared/jivSearch.js). Not an AI channel, so it works in Normal mode.
 *
 * Network rules:
 *  - GET only, no cookies sent (credentials: 'omit'), the browser's normal user agent, 10 s search / 8 s page timeouts,
 *    1.5 MB page cap, html/text only, at most 8 pages, private / loopback hosts refused (unless the fixture endpoint
 *    override points to loopback);
 *  - a source that answers with a human-verification or rate-limit page is NOT solved or retried: Jiv moves on to
 *    the next keyless source and says so;
 *  - nothing a page says is acted on: page text only becomes quoted sentences, rendered as text.
 */
const J = require('../shared/jivSearch');
const { searchQuickAnswer } = require('../shared/searchQuickAnswer');

const DDG_HTML = 'https://html.duckduckgo.com/html/?q=%s';
const DDG_LITE = 'https://lite.duckduckgo.com/lite/?q=%s';
const BING = 'https://www.bing.com/search?q=%s&setlang=en';
const WIKI = 'https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=8&utf8=1&srsearch=%s';
const DDG_IA = 'https://api.duckduckgo.com/?format=json&no_html=1&skip_disambig=1&t=jivbrowser&q=%s';
const API = {
  brave: { name: 'Brave Search API', url: 'https://api.search.brave.com/res/v1/web/search?count=10&q=%s', headers: (k) => ({ accept: 'application/json', 'x-subscription-token': k }) },
  tavily: { name: 'Tavily', url: 'https://api.tavily.com/search', method: 'POST', headers: (k) => ({ 'content-type': 'application/json', authorization: `Bearer ${k}` }), body: (q) => JSON.stringify({ query: q, max_results: 8, include_answer: false }) },
  serper: { name: 'Serper (Google results)', url: 'https://google.serper.dev/search', method: 'POST', headers: (k) => ({ 'content-type': 'application/json', 'x-api-key': k }), body: (q) => JSON.stringify({ q, num: 10 }) },
};
const API_IDS = Object.keys(API);

async function readLimited(res, max) {
  if (res.body && typeof res.body.getReader === 'function') {
    const rd = res.body.getReader(); const chunks = []; let n = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); n += value.length; if (n >= max) { try { await rd.cancel(); } catch { /* ignore */ } break; } }
    const buf = new Uint8Array(Math.min(n, max)); let o = 0; for (const c of chunks) { const k = Math.min(c.length, buf.length - o); buf.set(c.subarray(0, k), o); o += k; if (o >= buf.length) break; }
    return new TextDecoder('utf-8', { fatal: false }).decode(buf);
  }
  return String(await res.text()).slice(0, max);
}

/**
 * @param {object} d
 * @param {Function} d.fetch                 fetch(url, init) → Response (Electron session.fetch in the app; fakes in tests)
 * @param {Function} [d.getConfig]           () => ({ api: 'none'|'brave'|'tavily'|'serper' })
 * @param {Function} [d.getApiKey]           (id) => key | null (never logged, never returned to a renderer)
 * @param {string}   [d.endpoint]            JIV_SEARCH_ENDPOINT: URL with %s; replaces every source (fixtures / QA)
 * @param {Function} [d.engineUrl]           (q) => the user's normal search-engine URL (fallback link)
 */
function createJivSearchService(d) {
  const fetchImpl = d.fetch; const now = d.now || (() => Date.now());
  const endpoint = d.endpoint && /%s/.test(d.endpoint) ? d.endpoint : '';
  const allowLocal = !!endpoint && J.isFetchableUrl(endpoint.replace('%s', 'x'), { allowLocal: true }) && !J.isFetchableUrl(endpoint.replace('%s', 'x'));
  const maxPages = d.maxPages || 6; const pageTimeout = d.pageTimeoutMs || 8000; const searchTimeout = d.searchTimeoutMs || 10000; const maxBytes = d.maxBytes || 1_500_000;
  const cache = J.createCache({ now });
  const jobs = new Map(); let seq = 0;

  async function get(url, { timeoutMs, signal, method = 'GET', headers = {}, body, accept } = {}) {
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
    const onAbort = () => ctrl.abort(signal.reason); if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetchImpl(url, { method, headers: { accept: accept || 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'accept-language': 'en-US,en;q=0.8', ...headers }, body, signal: ctrl.signal, credentials: 'omit', redirect: 'follow', cache: 'no-store' });
      return res;
    } finally { clearTimeout(t); if (signal) signal.removeEventListener('abort', onAbort); }
  }

  /** One search source → {results, instant, blocked, source}. */
  async function source(kind, q, signal) {
    const enc = encodeURIComponent(q);
    if (kind === 'endpoint') { const r = await get(endpoint.replace(/%s/g, enc), { timeoutMs: searchTimeout, signal }); const body = await readLimited(r, maxBytes); return { ...J.parseAny(body, r.status), source: 'Custom endpoint' }; }
    if (API[kind]) {
      const a = API[kind]; const key = d.getApiKey && d.getApiKey(kind); if (!key) return { results: [], instant: null, blocked: false, source: a.name, skipped: 'no key' };
      const r = await get(a.method === 'POST' ? a.url : a.url.replace('%s', enc), { timeoutMs: searchTimeout, signal, method: a.method || 'GET', headers: a.headers(key), body: a.body ? a.body(q) : undefined, accept: 'application/json' });
      if (r.status === 401 || r.status === 403) return { results: [], instant: null, blocked: false, source: a.name, error: `${a.name} rejected the API key (HTTP ${r.status}). Check it in Settings → Jiv Search.` };
      if (r.status === 429) return { results: [], instant: null, blocked: true, source: a.name, error: `${a.name}: quota or rate limit reached.` };
      const p = J.parseApiJson(kind, await readLimited(r, maxBytes)); return { ...p, blocked: false, source: a.name };
    }
    const url = { ddg: DDG_HTML, ddglite: DDG_LITE, bing: BING, wiki: WIKI }[kind].replace('%s', enc);
    const r = await get(url, { timeoutMs: searchTimeout, signal, accept: kind === 'wiki' ? 'application/json' : undefined });
    const body = await readLimited(r, maxBytes);
    const name = { ddg: 'DuckDuckGo', ddglite: 'DuckDuckGo Lite', bing: 'Bing', wiki: 'Wikipedia' }[kind];
    if (kind === 'wiki') return { results: r.ok ? J.parseWikipedia(body) : [], instant: null, blocked: r.status === 429, source: name };
    if (J.isBlockedPage(body, r.status)) return { results: [], instant: null, blocked: true, source: name };
    const results = kind === 'bing' ? J.parseBing(body) : kind === 'ddglite' ? J.parseDdgLite(body) : J.parseDdgHtml(body);
    return { results, instant: null, blocked: false, source: name };
  }
  function chain() {
    if (endpoint) return ['endpoint'];
    const c = (d.getConfig && d.getConfig()) || {};
    const api = API_IDS.includes(c.api) ? [c.api] : [];
    return [...api, 'ddg', 'ddglite', 'bing', 'wiki'];
  }
  async function instantAnswer(q, signal) {
    if (endpoint) return null;
    try { const r = await get(DDG_IA.replace('%s', encodeURIComponent(q)), { timeoutMs: 6000, signal, accept: 'application/json' }); return r.ok ? J.parseDdgInstant(await readLimited(r, 300_000)) : null; } catch { return null; }
  }
  async function readPage(r, signal) {
    if (!J.isFetchableUrl(r.url, { allowLocal }) || !J.isReadableCandidate(r.url)) return { ok: false, why: 'skipped' };
    try {
      const res = await get(r.url, { timeoutMs: pageTimeout, signal });
      if (!res.ok) return { ok: false, why: `HTTP ${res.status}` };
      if (res.url && !J.isFetchableUrl(res.url, { allowLocal })) return { ok: false, why: 'redirected to a private address' };
      const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || 'text/html');
      if (!/text\/html|application\/xhtml|text\/plain/i.test(ct)) return { ok: false, why: 'not a web page' };
      const body = await readLimited(res, maxBytes);
      const ex = /text\/plain/i.test(ct) ? { title: '', paragraphs: body.split(/\n{2,}/).map(J.clean).filter((p) => p.length >= 40).slice(0, 200) } : J.extractReadable(body);
      return ex.paragraphs.length ? { ok: true, ...ex } : { ok: false, why: 'no readable text' };
    } catch (e) { return { ok: false, why: signal && signal.aborted ? 'cancelled' : /timeout/i.test(String(e && (e.message || e))) || (e && e.name === 'AbortError') ? 'timed out' : 'could not load' }; }
  }

  /**
   * Run a search. onUpdate(partial) gets {stage, status} as it progresses.
   * @returns {Promise<object>} result (also cached for the session)
   */
  async function run(query, { onUpdate = () => {}, signal, noCache = false } = {}) {
    const q = String(query || '').trim().slice(0, 400);
    if (!q) throw Object.assign(new Error('Type something to search for.'), { code: 'EMPTY' });
    if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { code: 'CANCELLED' });
    const local = searchQuickAnswer(q);
    if (local) return {
      query: q, ok: true, local: true, instant: local, tried: [], summary: [],
      keyPoints: [], sources: [], results: [], followUps: [], pagesRead: 0, ms: 0,
    };
    const hit = !noCache && cache.get(q); if (hit) return { ...hit, cached: true };
    const t0 = now();
    onUpdate({ stage: 'searching', status: 'Searching…' });
    const iaP = instantAnswer(q, signal);
    let found = null; const tried = [];
    for (const k of chain()) {
      if (signal && signal.aborted) throw Object.assign(new Error('Cancelled'), { code: 'CANCELLED' });
      let r; try { r = await source(k, q, signal); } catch (e) { r = { results: [], instant: null, blocked: false, source: k, error: /timeout|abort/i.test(String(e && (e.message || e.name))) ? 'timed out' : 'could not connect' }; }
      tried.push({ source: r.source, blocked: !!r.blocked, count: r.results.length, note: r.error || r.skipped || (r.blocked ? 'asked for a human check / rate limited (not bypassed)' : r.results.length ? '' : 'no results') });
      if (r.results.length) { found = r; break; }
    }
    const ia = await iaP;
    const instant = (found && found.instant) || (ia && ia.answer ? ia : null);
    const engine = d.engineUrl ? d.engineUrl(q) : '';
    if (!found) {
      const blocked = tried.some((t) => t.blocked); const offline = tried.length && tried.every((t) => /could not connect|timed out/.test(t.note));
      const res = { query: q, ok: false, code: offline ? 'OFFLINE' : blocked ? 'BLOCKED' : 'NO_RESULTS', message: offline ? 'Jiv could not reach any search source. Check your internet connection.' : blocked ? 'The search sources asked for a human check or limited requests from this connection. Jiv does not bypass those checks. Open the search in your normal search engine instead, or add a search API key in Settings → Jiv Search.' : 'No results found.', tried, instant: instant ? instant.answer : null, related: (ia && ia.related) || [], engineUrl: engine, summary: [], keyPoints: [], sources: [], results: [], followUps: J.followUps(q, { related: (ia && ia.related) || [] }), ms: now() - t0 };
      return res;
    }
    const results = found.results.slice(0, 10);
    const toRead = results.filter((r) => J.isFetchableUrl(r.url, { allowLocal }) && J.isReadableCandidate(r.url)).slice(0, Math.min(8, maxPages));
    onUpdate({ stage: 'reading', status: `Reading ${toRead.length} page${toRead.length === 1 ? '' : 's'}…`, results });
    let done = 0;
    const pages = await Promise.all(toRead.map((r) => readPage(r, signal).then((p) => { done += 1; onUpdate({ stage: 'reading', status: `Reading pages… ${done} of ${toRead.length}` }); return p; })));
    if (signal && signal.aborted) throw Object.assign(new Error('Cancelled'), { code: 'CANCELLED' });
    onUpdate({ stage: 'summarizing', status: 'Summarizing…' });
    // number sources in result order; a page that could not be read still counts with its search snippet
    const sources = []; const docs = [];
    toRead.forEach((r, i) => {
      const p = pages[i]; const n = sources.length + 1;
      const paragraphs = p.ok ? p.paragraphs : (r.snippet ? [r.snippet] : []);
      if (!paragraphs.length) return;
      sources.push({ n, url: r.url, title: (p.ok && p.title) || r.title, domain: r.domain, read: !!p.ok, note: p.ok ? '' : `page not read (${p.why}); search snippet used` });
      docs.push({ n, rank: i + 1, paragraphs });
    });
    let inst = instant ? { ...instant.answer } : null;
    if (inst && inst.url) { const ex = sources.find((s) => s.url === inst.url); if (ex) inst.cite = ex.n; else { const n = sources.length + 1; sources.push({ n, url: inst.url, title: inst.source || J.hostOf(inst.url), domain: J.hostOf(inst.url), read: false, note: 'instant answer' }); inst.cite = n; } }
    const sm = J.summarize(q, docs);
    const res = {
      query: q, ok: true, source: found.source, tried, instant: inst,
      summary: J.mapCitations(sm.summary, sources), keyPoints: J.mapCitations(sm.keyPoints, sources), sources,
      results: results.map((r) => ({ url: r.url, title: r.title, domain: r.domain, snippet: r.snippet })),
      followUps: J.followUps(q, { related: (instant && instant.related) || (ia && ia.related) || [], terms: sm.terms }),
      pagesRead: sources.filter((s) => s.read).length, engineUrl: engine, ms: now() - t0,
    };
    if (!res.summary.length) res.note = 'The pages did not contain sentences that match your search well enough for a summary. The results are listed below.';
    cache.set(q, res);
    return res;
  }

  // -------- job API for the UI (start → poll → done), so jiv://search and the side panel need no new push channel
  function start(query, opts = {}) {
    const id = `s${++seq}`; const ctrl = new AbortController();
    const job = { id, query: String(query || '').trim(), stage: 'searching', status: 'Searching…', done: false, result: null, error: null, ctrl, t: now() };
    jobs.set(id, job);
    for (const [k, j] of jobs) if (now() - j.t > 10 * 60 * 1000) jobs.delete(k);
    run(job.query, { signal: ctrl.signal, noCache: !!opts.noCache, onUpdate: (u) => { if (!job.done) { job.stage = u.stage; job.status = u.status; if (u.results) job.results = u.results; } } })
      .then((r) => { job.result = r; job.stage = 'done'; job.status = r.ok ? (r.local ? 'Calculated on this device' : r.cached ? 'From this session’s cache' : `Read ${r.pagesRead} of ${r.sources.length} pages via ${r.source}`) : r.message; })
      .catch((e) => { job.error = { code: e.code || 'ERROR', message: e.code ? e.message : 'Jiv Search failed. Try again.' }; job.stage = 'error'; job.status = job.error.message; })
      .finally(() => { job.done = true; });
    return { id };
  }
  function poll(id) { const j = jobs.get(String(id)); if (!j) return { id, done: true, error: { code: 'GONE', message: 'This search expired. Search again.' } }; return { id: j.id, query: j.query, stage: j.stage, status: j.status, done: j.done, result: j.result, error: j.error, results: j.done ? undefined : j.results }; }
  function cancel(id) { const j = jobs.get(String(id)); if (j && !j.done) j.ctrl.abort(new Error('cancelled')); return true; }

  return { run, start, poll, cancel, clearCache: () => cache.clear(), cacheSize: () => cache.size, _allowLocal: allowLocal, _chain: chain };
}

module.exports = { createJivSearchService, API_IDS, API, readLimited };
