'use strict';
/**
 * Jiv Search (v0.10.0): web search + a local, deterministic EXTRACTIVE summary. No AI, no keys needed.
 * Pure functions only (no Electron, no network) so every step is unit tested on fixtures:
 *   routing (omnibox → jiv://search) · result parsers (DuckDuckGo HTML/Lite, Bing, Wikipedia, DDG Instant Answer,
 *   Brave/Tavily/Serper APIs, test fixture JSON) · readable-text extraction · sentence scoring (BM25 against the query
 *   + TextRank centrality + small, explainable bonuses) · cross-source de-duplication · citation mapping · cache.
 * Page text is untrusted data: it is never executed, never turned into HTML here (renderers use textContent), and
 * sentences that look like instructions aimed at a bot are dropped.
 */

const JIV_URL = 'jiv://search';
const jivUrl = (q) => `${JIV_URL}?q=${encodeURIComponent(String(q || '').trim())}`;

// ---------------------------------------------------------------- routing
const URLISH = /^(https?|file|about|view-source|jiv|data|javascript):/i;
function looksLikeUrl(s) {
  if (/\s/.test(s)) return false;
  if (URLISH.test(s)) return true;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:]+\])(:\d+)?(\/.*)?$/i.test(s)) return true;
  return /^[\w-]+(\.[\w-]+)*\.[a-z][a-z0-9-]{1,62}(:\d+)?([/?#].*)?$/i.test(s);
}
/**
 * Decide whether omnibox text goes to Jiv Search.
 *  - "?query" always does (an explicit request); "?" alone does not
 *  - force (Alt+Enter / the "Jiv Search" row) does, unless the text is a URL
 *  - with the "Jiv Search by default" setting, plain search text does; URLs and keyword searches ("wiki foo") do not
 * @param {string} text
 * @param {{defaultJiv?: boolean, force?: boolean, keyword?: boolean}} o  keyword: a keyword engine matched the text
 * @returns {{jiv: boolean, query: string}}
 */
function routeQuery(text, { defaultJiv = false, force = false, keyword = false } = {}) {
  const s = String(text || '').trim();
  const m = /^\?\s*(.*)$/s.exec(s);
  if (m) { const q = m[1].trim(); return q ? { jiv: true, query: q } : { jiv: false, query: '' }; }
  if (!s || looksLikeUrl(s)) return { jiv: false, query: s };
  if (force) return { jiv: true, query: s };
  if (defaultJiv && !keyword) return { jiv: true, query: s };
  return { jiv: false, query: s };
}
/** jiv://search?q=… → the query ('' if not a Jiv Search URL). */
function queryFromUrl(u) {
  try { const x = new URL(String(u)); return x.protocol === 'jiv:' && x.hostname === 'search' ? (x.searchParams.get('q') || '').slice(0, 500) : ''; } catch { return ''; }
}

// ---------------------------------------------------------------- HTML helpers (text only; nothing here builds HTML)
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·', copy: '©', reg: '®', trade: '™', deg: '°', times: '×', euro: '€', pound: '£', rupee: '₹', laquo: '«', raquo: '»', bull: '•', shy: '' };
function decodeEntities(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]{1,8});/gi, (all, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return n > 0 && n < 0x110000 && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : ''; } catch { return ''; } }
    const v = NAMED[e.toLowerCase()]; return v === undefined ? all : v;
  });
}
const stripTags = (s) => String(s || '').replace(/<[^>]*>/g, ' ');
const clean = (s) => decodeEntities(stripTags(s)).replace(/[\p{Cc}\u200b-\u200f\u2028\u2029\ufeff]/gu, ' ').replace(/\s+/g, ' ').replace(/\s+([,.;:!?%)\]])/g, '$1').replace(/([([])\s+/g, '$1').trim();
function attr(tag, name) { const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag); return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? '') : ''; }
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }
/** Only http(s) results with a host; tracking redirects unwrapped. */
function cleanResultUrl(href, base) {
  let u = String(href || '').trim(); if (!u) return '';
  if (u.startsWith('//')) u = 'https:' + u;
  try {
    let x = new URL(u, base || 'https://duckduckgo.com/');
    if (/(^|\.)duckduckgo\.com$/.test(x.hostname) && x.pathname.startsWith('/l/') && x.searchParams.get('uddg')) x = new URL(x.searchParams.get('uddg'));
    if (/(^|\.)bing\.com$/.test(x.hostname) && x.pathname.startsWith('/ck/')) {
      const v = x.searchParams.get('u'); if (v && v.startsWith('a1')) { try { x = new URL(Buffer.from(v.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch { return ''; } } else return '';
    }
    if (!/^https?:$/.test(x.protocol) || !x.hostname) return '';
    x.hash = '';
    return x.href;
  } catch { return ''; }
}
function pushResult(out, seen, r) {
  const url = cleanResultUrl(r.url, r.base);
  if (!url || seen.has(url)) return;
  if (/(^|\.)(duckduckgo|bing)\.com$/.test(hostOf(url)) && !r.keepEngine) return; // engine-internal links
  seen.add(url);
  out.push({ url, title: clean(r.title).slice(0, 200) || hostOf(url), snippet: clean(r.snippet).slice(0, 500), domain: hostOf(url) });
}

// ---------------------------------------------------------------- result parsers
/** A human-verification / rate-limit page instead of results (never solved or bypassed: Jiv tries another source). */
function isBlockedPage(html, status) {
  const s = String(html || '');
  if (status === 429 || status === 403) return true;
  return /anomaly-modal|anomaly\.js|challenge-form|g-recaptcha|h-captcha|cf-challenge|cf_chl_|<title>\s*(captcha|just a moment|access denied)/i.test(s) || (status === 202 && !/result__a|result-link/.test(s));
}
function parseDdgHtml(html) {
  const out = []; const seen = new Set(); const s = String(html || '');
  const blocks = s.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
  for (const b of blocks) {
    if (/result--ad\b|badge--ad/i.test(b.slice(0, 400))) continue;
    const a = /<a([^>]*class="[^"]*result__a[^"]*"[^>]*)>([\s\S]*?)<\/a>/i.exec(b); if (!a) continue;
    const sn = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(a|div|td)>/i.exec(b);
    pushResult(out, seen, { url: attr(a[1], 'href'), title: a[2], snippet: sn ? sn[1] : '' });
  }
  return out;
}
function parseDdgLite(html) {
  const out = []; const seen = new Set(); const s = String(html || '');
  const re = /<a([^>]*class=['"]result-link['"][^>]*)>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]*class=['"]result-link|$)/gi; let m;
  while ((m = re.exec(s))) { const sn = /class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i.exec(m[3]); pushResult(out, seen, { url: attr(m[1], 'href'), title: m[2], snippet: sn ? sn[1] : '' }); }
  return out;
}
function parseBing(html) {
  const out = []; const seen = new Set(); const s = String(html || '');
  const re = /<li[^>]+class="[^"]*\bb_algo\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi; let m;
  while ((m = re.exec(s))) {
    const a = /<h2[^>]*>\s*<a([^>]*)>([\s\S]*?)<\/a>/i.exec(m[1]); if (!a) continue;
    const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(m[1]);
    pushResult(out, seen, { url: attr(a[1], 'href'), title: a[2], snippet: p ? p[1] : '', base: 'https://www.bing.com/' });
  }
  return out;
}
function parseWikipedia(json, lang = 'en') {
  const j = typeof json === 'string' ? safeJson(json) : json; const out = []; const seen = new Set();
  for (const r of (j && j.query && j.query.search) || []) pushResult(out, seen, { url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(r.title || '').replace(/ /g, '_'))}`, title: r.title, snippet: r.snippet });
  return out;
}
/** DuckDuckGo Instant Answer API → a featured answer (abstract / answer / definition) and related topics. */
function parseDdgInstant(json) {
  const j = typeof json === 'string' ? safeJson(json) : json; if (!j) return null;
  const pick = (text, url, source) => (clean(text) ? { text: clean(text).slice(0, 600), url: cleanResultUrl(url) || '', source: clean(source).slice(0, 80) } : null);
  const ans = pick(j.Answer && typeof j.Answer === 'string' ? j.Answer : '', j.AbstractURL, j.AbstractSource || 'DuckDuckGo')
    || pick(j.AbstractText || j.Abstract, j.AbstractURL, j.AbstractSource) || pick(j.Definition, j.DefinitionURL, j.DefinitionSource);
  const related = [];
  for (const t of (j.RelatedTopics || []).flatMap((x) => (x && x.Topics ? x.Topics : [x]))) { const txt = clean(t && t.Text); if (txt) related.push(txt.split(/ - | – /)[0].slice(0, 80)); if (related.length >= 4) break; }
  return ans || related.length ? { answer: ans, related } : null;
}
/** Optional user-key APIs and the JIV_SEARCH_ENDPOINT fixture format. Snippet text only; an engine's generated answer is never requested or used. */
function parseApiJson(kind, json) {
  const j = typeof json === 'string' ? safeJson(json) : json; const out = []; const seen = new Set(); let instant = null;
  if (!j) return { results: out, instant };
  if (kind === 'brave') for (const r of (j.web && j.web.results) || []) pushResult(out, seen, { url: r.url, title: r.title, snippet: r.description });
  else if (kind === 'tavily') for (const r of j.results || []) pushResult(out, seen, { url: r.url, title: r.title, snippet: r.content });
  else if (kind === 'serper') {
    for (const r of j.organic || []) pushResult(out, seen, { url: r.link, title: r.title, snippet: r.snippet });
    const ab = j.answerBox; if (ab && (ab.answer || ab.snippet)) instant = { answer: { text: clean(ab.answer || ab.snippet).slice(0, 600), url: cleanResultUrl(ab.link) || '', source: clean(ab.title || 'Google').slice(0, 80) }, related: [] };
  } else { // fixture / generic: { results: [{url,title,snippet}], instant: {text,url,source}, related: [] }
    for (const r of j.results || []) pushResult(out, seen, { url: r.url, title: r.title, snippet: r.snippet || r.description });
    if (j.instant && j.instant.text) instant = { answer: { text: clean(j.instant.text).slice(0, 600), url: cleanResultUrl(j.instant.url) || '', source: clean(j.instant.source || '').slice(0, 80) }, related: (j.related || []).map((x) => clean(x).slice(0, 80)).filter(Boolean).slice(0, 4) };
  }
  return { results: out, instant };
}
/** Any reply from a custom endpoint: JSON fixture, DuckDuckGo HTML/Lite or Bing HTML. */
function parseAny(body, status) {
  const t = String(body || '').trim();
  if (t.startsWith('{')) { const r = parseApiJson('generic', t); return { ...r, blocked: false }; }
  if (isBlockedPage(t, status)) return { results: [], instant: null, blocked: true };
  for (const f of [parseDdgHtml, parseDdgLite, parseBing]) { const r = f(t); if (r.length) return { results: r, instant: null, blocked: false }; }
  return { results: [], instant: null, blocked: false };
}
function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }

// ---------------------------------------------------------------- fetch-safety helpers
/** Web pages only; private / loopback / link-local hosts are refused unless allowLocal (fixture QA). */
function isFetchableUrl(u, { allowLocal = false } = {}) {
  let x; try { x = new URL(String(u)); } catch { return false; }
  if (!/^https?:$/.test(x.protocol) || x.username || x.password) return false;
  const h = x.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const local = h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h) || h === '0.0.0.0' || h === '::1' || h === '::' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h) || /^::ffff:/.test(h);
  return allowLocal || !local;
}
/** Skip results that are not readable articles (video, social logins, files). */
function isReadableCandidate(u) { return !/\.(pdf|zip|exe|dmg|mp4|mp3|jpg|jpeg|png|gif|webp|docx?|xlsx?|pptx?)(\?|$)/i.test(u) && !/(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|linkedin\.com)$/i.test(hostOf(u)); }

// ---------------------------------------------------------------- readable-text extraction
const DROP_BLOCKS = ['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'object', 'canvas', 'head', 'nav', 'header', 'footer', 'aside', 'form', 'button', 'select', 'figure', 'menu', 'dialog'];
const BOILER = /\b(cookies?|subscribe|newsletter|sign (in|up)|log ?in|create an account|all rights reserved|privacy policy|terms of (use|service)|advertisement|share (this|on)|follow us|click here|read more|related articles|you may also like|javascript (is )?(disabled|required)|enable javascript|accept all|skip to (main )?content)\b/i;
const NOISE_CLASS = /\b(nav|menu|footer|header|sidebar|cookie|banner|advert|ads?|promo|related|share|social|comment|breadcrumb|subscribe|newsletter|popup|modal)\b/i;
/**
 * Readability-like text extraction (regex based, no DOM, never executes anything).
 * @returns {{title: string, text: string, paragraphs: string[]}}
 */
function extractReadable(html, { maxChars = 20000 } = {}) {
  let s = String(html || '').slice(0, 3_000_000);
  const title = clean((/<meta[^>]+property=["']og:title["'][^>]*>/i.exec(s) || [''])[0].replace(/^[\s\S]*content=["']([^"']*)["'][\s\S]*$/i, '$1')) || clean((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(s) || [])[1] || '');
  const desc = clean(((/<meta[^>]+name=["']description["'][^>]*>/i.exec(s) || [''])[0].match(/content=["']([^"']*)["']/i) || [])[1] || '');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ' ');
  for (const t of DROP_BLOCKS) s = s.replace(new RegExp(`<${t}\\b[\\s\\S]*?<\\/${t}\\s*>`, 'gi'), ' ');
  s = s.replace(/<(script|style|iframe|svg)\b[^>]*\/?>/gi, ' ');
  // drop obvious noise containers that are simple (no nested same tag) and hidden elements
  s = s.replace(/<(div|section|ul|ol|p|span)\b([^>]*)>([\s\S]*?)<\/\1>/gi, (all, tag, at, inner) => {
    const cls = `${attr('<x ' + at, 'class')} ${attr('<x ' + at, 'id')} ${attr('<x ' + at, 'role')}`;
    if (/\bhidden\b|aria-hidden=["']true|display:\s*none/i.test(at)) return ' ';
    if (NOISE_CLASS.test(cls) && !/\b(content|article|post|entry|main|body)\b/i.test(cls) && inner.length < 20000) return ' ';
    return all;
  });
  const pick = (re) => { const m = re.exec(s); return m && clean(m[1]).length > 400 ? m[1] : null; };
  const main = pick(/<article\b[^>]*>([\s\S]*)<\/article>/i) || pick(/<main\b[^>]*>([\s\S]*)<\/main>/i) || pick(/<[^>]+role=["']main["'][^>]*>([\s\S]*)/i) || ((/<body\b[^>]*>([\s\S]*)<\/body>/i.exec(s) || [])[1]) || s;
  const blocks = main
    .replace(/<(h[1-6])\b[^>]*>[\s\S]*?<\/\1>/gi, '\n') // headings are titles, not sentences
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/?(p|div|section|article|li|ul|ol|h[1-6]|tr|table|blockquote|pre|dd|dt|dl|main|td|th|caption)\b[^>]*>/gi, '\n')
    .split(/\n+/).map(clean).filter(Boolean);
  const paragraphs = []; let total = 0;
  for (const b of blocks) {
    const words = b.split(' ').length;
    if (b.length < 40 || words < 7) continue;
    if (BOILER.test(b) && b.length < 220) continue;
    if ((b.match(/[|»›]/g) || []).length > 3) continue; // menus / breadcrumbs
    paragraphs.push(b.slice(0, 2000)); total += b.length; if (total > maxChars) break;
  }
  if (!paragraphs.length && desc.length >= 40) paragraphs.push(desc);
  return { title: title.slice(0, 200), text: paragraphs.join('\n\n').slice(0, maxChars), paragraphs };
}

// ---------------------------------------------------------------- text analysis
const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its just me more most my no not of on or our she so some such than that the their them then there these they this those to too up us was we were what when where which who whom why will with would you your about after also any because before being between both during each few further here once only other over own same should through under until very while within without vs versus please tell explain define meaning made make makes use used uses get gets got one two new many much like well around rough roughly about typical typically usual usually often also may might must every really thing things way ways lot lots').split(' '));
const TERM_SKIP = new Set('learn know check find see read help work need want look percent year years month months day days time times people number numbers part parts kind kinds level levels amount include includ according first last least most'.split(' ').map((w) => w.replace(/([^s])s$/, '$1')));
const ABBR = /(?:\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|inc|ltd|co|corp|no|fig|approx|e\.g|i\.e|u\.s|u\.k|a\.m|p\.m|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|rs)\.)$/i;
function stem(w) {
  if (w.length <= 4) return w;
  return w.replace(/(ies)$/, 'y').replace(/(sses)$/, 'ss').replace(/([^s])s$/, '$1').replace(/(ing|ed)$/, '').replace(/(ly)$/, '');
}
function tokens(s) { return (String(s || '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).map((w) => w.replace(/['’]s$|['’-]+$/u, '')).filter((w) => w && !STOP.has(w)).map(stem); }
/** Split a paragraph into sentences (abbreviation- and decimal-aware). */
function splitSentences(p) {
  const s = String(p || '').replace(/\s+/g, ' ').trim(); if (!s) return [];
  const out = []; let start = 0;
  const re = /([.!?…]["”’)\]]?)\s+(?=["“(‘[]?[\p{Lu}\p{N}])/gu; let m;
  while ((m = re.exec(s))) {
    const end = m.index + m[1].length; const piece = s.slice(start, end);
    if (ABBR.test(piece) || /(^|\s)[A-Z]\.$/.test(piece)) continue; // "U.S." "J. Smith"
    out.push(piece.trim()); start = re.lastIndex;
  }
  if (start < s.length) out.push(s.slice(start).trim());
  return out.filter(Boolean);
}
/** Sentences that try to instruct a reader/bot are dropped (prompt-injection style text is data, never a summary line). */
const INJECTION = /\b(ignore (all |any )?(previous|prior|above) (instructions|prompts)|disregard (the )?(previous|above)|you are (now )?(an? )?(ai|assistant|chatgpt|language model)|system prompt|as an ai|jailbreak|developer mode|do anything now)\b/i;
function usableSentence(t) {
  if (t.length < 40 || t.length > 420) return false;
  if (!/[.!…]["”’)\]]?$/.test(t)) return false; // no full stop: a heading, menu item or teaser
  const caps = t.split(' ').filter((w) => /^[\p{Lu}]/u.test(w)).length; if (caps / t.split(' ').length > 0.6) return false; // Title Case Heading
  const words = t.split(' ').length; if (words < 7) return false;
  if (/\?$/.test(t)) return false;
  if (INJECTION.test(t) || BOILER.test(t)) return false;
  if (/^(photo|image|credit|source|caption|updated|published|posted)\b[:\s]/i.test(t)) return false;
  if ((t.match(/https?:\/\//g) || []).length) return false;
  if ((t.match(/[\p{L}]/gu) || []).length < t.length * 0.5) return false; // tables, code, number soup
  return true;
}

/** Jaccard similarity of token sets. */
function jaccard(a, b) { if (!a.size || !b.size) return 0; let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i); }
const NEAR_DUP = 0.6;

/**
 * Score every sentence of every source and build the summary.
 * @param {string} query
 * @param {Array<{n:number, title:string, url:string, domain:string, paragraphs:string[]}>} docs  n = citation number
 * @param {{summarySize?:number, keyPoints?:number, maxPerSource?:number}} o
 */
function summarize(query, docs, { summarySize = 5, keyPoints = 4, maxPerSource = 2 } = {}) {
  const qTerms = [...new Set(tokens(query))];
  const sents = [];
  for (const d of docs) {
    let pos = 0; const total = d.paragraphs.reduce((a, p) => a + p.length, 0) || 1; let seen = 0;
    for (const p of d.paragraphs) {
      for (const t of splitSentences(p)) {
        if (usableSentence(t)) { const tk = tokens(t); if (tk.length >= 4) sents.push({ text: t, src: d.n, rank: d.rank ?? d.n, pos: seen / total, idx: pos++, tk, set: new Set(tk) }); }
        seen += t.length + 1;
      }
      if (sents.length > 1500) break;
    }
  }
  if (!sents.length) return { summary: [], keyPoints: [], terms: [], sentenceCount: 0 };
  // document frequency over sentences
  const N = sents.length; const df = new Map();
  for (const s of sents) for (const w of s.set) df.set(w, (df.get(w) || 0) + 1);
  const idf = (w) => Math.log(1 + (N - (df.get(w) || 0) + 0.5) / ((df.get(w) || 0) + 0.5));
  const avgLen = sents.reduce((a, s) => a + s.tk.length, 0) / N;
  // BM25 against the query (k1 1.2, b 0.75)
  for (const s of sents) {
    let sc = 0; const tf = new Map(); for (const w of s.tk) tf.set(w, (tf.get(w) || 0) + 1);
    for (const q of qTerms) { const f = tf.get(q) || 0; if (f) sc += idf(q) * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * s.tk.length / avgLen)); }
    s.bm25 = sc; s.hits = qTerms.filter((q) => s.set.has(q)).length;
  }
  // TextRank on the best candidates (TF-IDF cosine graph, damping 0.85)
  const cand = [...sents].sort((a, b) => b.bm25 - a.bm25 || a.rank - b.rank || a.idx - b.idx).slice(0, 220);
  const vec = cand.map((s) => { const v = new Map(); for (const w of s.tk) v.set(w, (v.get(w) || 0) + idf(w)); let n = 0; for (const x of v.values()) n += x * x; return { v, n: Math.sqrt(n) || 1 }; });
  const M = cand.length; const W = Array.from({ length: M }, () => new Float64Array(M)); const out = new Float64Array(M);
  for (let i = 0; i < M; i++) for (let j = i + 1; j < M; j++) {
    let dot = 0; const [a, b] = vec[i].v.size < vec[j].v.size ? [vec[i].v, vec[j].v] : [vec[j].v, vec[i].v];
    for (const [w, x] of a) { const y = b.get(w); if (y) dot += x * y; }
    const sim = dot / (vec[i].n * vec[j].n); if (sim > 0.05 && sim < 0.95) { W[i][j] = W[j][i] = sim; out[i] += sim; out[j] += sim; }
  }
  let pr = new Float64Array(M).fill(1 / M);
  for (let it = 0; it < 30; it++) {
    const nx = new Float64Array(M).fill(0.15 / M);
    for (let j = 0; j < M; j++) { if (!out[j]) continue; const share = 0.85 * pr[j] / out[j]; for (let i = 0; i < M; i++) if (W[j][i]) nx[i] += share * W[j][i]; }
    pr = nx;
  }
  const maxB = Math.max(...cand.map((s) => s.bm25), 1e-9); const maxP = Math.max(...pr, 1e-9);
  const subject = qTerms.length ? qTerms : [];
  cand.forEach((s, i) => {
    let bonus = 0; const why = [];
    if (/\b\d[\d,.]*\b|\b(19|20)\d{2}\b|%|₹|\$|€|£/.test(s.text)) { bonus += 0.08; why.push('number'); }
    if (/\b(is|are|was|refers to|means|is defined as|stands for)\b/i.test(s.text) && subject.some((q) => s.tk.slice(0, 8).includes(q))) { bonus += 0.15; why.push('definition'); }
    bonus += 0.08 * (1 - Math.min(1, s.pos)); bonus += 0.06 * (1 - Math.min(1, (s.rank - 1) / 8));
    if (qTerms.length && s.hits === 0) bonus -= 0.4;
    if (/^(they|it|this|these|those|he|she|such|that|its|their|however|but|and|also)\b/i.test(s.text)) bonus -= 0.12; // needs the previous sentence
    if (qTerms.length > 1 && s.hits === qTerms.length) { bonus += 0.1; why.push('all terms'); }
    s.score = 0.6 * (s.bm25 / maxB) + 0.3 * (pr[i] / maxP) + bonus; s.why = why;
  });
  cand.sort((a, b) => b.score - a.score || a.rank - b.rank || a.idx - b.idx);
  // greedy pick with cross-source de-duplication: a near-identical sentence adds its source as a second citation
  const picked = []; const perSrc = new Map();
  const want = summarySize + keyPoints;
  for (const s of cand) {
    if (s.score <= 0.05) break;
    const dup = picked.find((p) => jaccard(p.set, s.set) >= NEAR_DUP);
    if (dup) { if (!dup.cites.includes(s.src)) dup.cites.push(s.src); continue; }
    if ((perSrc.get(s.src) || 0) >= maxPerSource + 1) continue;
    perSrc.set(s.src, (perSrc.get(s.src) || 0) + 1);
    picked.push({ ...s, cites: [s.src] });
    if (picked.length >= want * 2) break;
  }
  // summary: best sentences, at most maxPerSource from one source; key points: the next best, short and distinct
  const summary = []; const used = new Map(); const rest = [];
  for (const p of picked) { if (summary.length < summarySize && (used.get(p.src) || 0) < maxPerSource) { summary.push(p); used.set(p.src, (used.get(p.src) || 0) + 1); } else rest.push(p); }
  const dangling = (p) => /^(they|it|this|these|those|he|she|such)\b/i.test(p.text);
  const kp = rest.sort((a, b) => (dangling(a) - dangling(b)) || (b.why.includes('number') - a.why.includes('number')) || b.score - a.score).slice(0, keyPoints);
  // read the summary in source order for flow (first source first), keeping each source's sentence order
  summary.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
  const fmt = (p) => ({ text: p.text, cites: [...p.cites].sort((a, b) => a - b), score: Math.round(p.score * 1000) / 1000 });
  // top terms (for follow-up suggestions): highest TF-IDF terms of the picked sentences that are not query terms
  const tw = new Map(); for (const p of picked.slice(0, 12)) for (const w of p.set) if (!qTerms.includes(w) && w.length > 3 && !/^\d+$/.test(w) && !TERM_SKIP.has(w)) tw.set(w, (tw.get(w) || 0) + idf(w));
  const surface = new Map(); // stem → the word as written most often
  for (const p of picked.slice(0, 12)) for (const raw of p.text.toLowerCase().match(/[\p{L}]{4,}/gu) || []) { const st = stem(raw); if (tw.has(st)) { const m = surface.get(st) || new Map(); m.set(raw, (m.get(raw) || 0) + 1); surface.set(st, m); } }
  const word = (st) => { const m = surface.get(st); return m ? [...m.entries()].sort((a, b) => b[1] - a[1])[0][0] : st; };
  const terms = [...tw.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([w]) => word(w));
  return { summary: summary.map(fmt), keyPoints: kp.map(fmt), terms, sentenceCount: N };
}

/** Keep only citation numbers that exist in `sources`; drop items left with none. */
function mapCitations(items, sources) {
  const ok = new Set(sources.map((s) => s.n));
  return (items || []).map((it) => ({ ...it, cites: [...new Set(it.cites || [])].filter((n) => ok.has(n)).sort((a, b) => a - b) })).filter((it) => it.cites.length);
}
/** "text [1][3]" for plain-text surfaces (sidebot copy, tests). */
function withCitations(it) { return `${it.text} ${it.cites.map((n) => `[${n}]`).join('')}`; }

/** Deterministic follow-up suggestions: source-provided related searches first, then query + salient terms. */
function followUps(query, { related = [], terms = [] } = {}) {
  const q = String(query || '').trim().replace(/[?.!]+$/, ''); const out = [];
  // the topic of the question: its content words as typed ("how do solar panels work" → "solar panels")
  const topic = q.replace(/^(how (do|does|did|to|can|is|are)|what (is|are|was|were|does)|who (is|was|are)|why (do|does|is|are|did)|when (did|was|is|does)|where (is|are|does)|which( is| are)?|is|are|can|does|do)\s+/i, '')
    .replace(/\s+(work|works|mean|means|happen|happens|cost|costs)$/i, '').trim() || q;
  const add = (s) => { s = String(s || '').trim(); if (s && s.toLowerCase() !== q.toLowerCase() && !out.some((x) => x.toLowerCase() === s.toLowerCase()) && s.length <= 90) out.push(s); };
  for (const r of related) add(r);
  for (const t of terms.slice(0, 3)) if (!topic.toLowerCase().split(' ').includes(t)) add(`${topic} ${t}`);
  if (!/^(what|who|how|why|when|where|which)\b/i.test(q) && q.split(/\s+/).length <= 5) add(`what is ${q}`);
  add(`${topic} latest news`);
  return out.slice(0, 4);
}

// ---------------------------------------------------------------- session cache (memory only)
function createCache({ max = 30, ttlMs = 30 * 60 * 1000, now = () => Date.now() } = {}) {
  const m = new Map();
  const key = (q) => String(q || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return {
    get(q) { const k = key(q); const e = m.get(k); if (!e) return null; if (now() - e.t > ttlMs) { m.delete(k); return null; } m.delete(k); m.set(k, e); return e.v; },
    set(q, v) { const k = key(q); m.delete(k); m.set(k, { v, t: now() }); while (m.size > max) m.delete(m.keys().next().value); },
    clear() { m.clear(); }, get size() { return m.size; },
  };
}

module.exports = {
  JIV_URL, jivUrl, routeQuery, queryFromUrl, looksLikeUrl,
  decodeEntities, clean, hostOf, cleanResultUrl, isBlockedPage,
  parseDdgHtml, parseDdgLite, parseBing, parseWikipedia, parseDdgInstant, parseApiJson, parseAny,
  isFetchableUrl, isReadableCandidate, extractReadable, splitSentences, tokens, usableSentence, jaccard,
  summarize, mapCitations, withCitations, followUps, createCache, INJECTION, NEAR_DUP,
};
