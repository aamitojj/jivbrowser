'use strict';
// Search engines, omnibox input parsing and suggestion ranking (pure functions; unit tested).

const BUILTIN = [
  { id: 'google', name: 'Google', keyword: 'google.com', url: 'https://www.google.com/search?q=%s', suggest: 'https://suggestqueries.google.com/complete/search?client=firefox&q=%s' },
  { id: 'bing', name: 'Bing', keyword: 'bing.com', url: 'https://www.bing.com/search?q=%s', suggest: 'https://api.bing.com/osjson.aspx?query=%s' },
  { id: 'duckduckgo', name: 'DuckDuckGo', keyword: 'duckduckgo.com', url: 'https://duckduckgo.com/?q=%s', suggest: 'https://duckduckgo.com/ac/?type=list&q=%s' },
  { id: 'brave', name: 'Brave Search', keyword: 'search.brave.com', url: 'https://search.brave.com/search?q=%s', suggest: 'https://search.brave.com/api/suggest?q=%s' },
  { id: 'yahoo', name: 'Yahoo!', keyword: 'yahoo.com', url: 'https://search.yahoo.com/search?p=%s', suggest: 'https://search.yahoo.com/sugg/os?command=%s&output=fxjson' },
  { id: 'ecosia', name: 'Ecosia', keyword: 'ecosia.org', url: 'https://www.ecosia.org/search?q=%s', suggest: 'https://ac.ecosia.org/autocomplete?type=list&q=%s' },
  { id: 'startpage', name: 'Startpage', keyword: 'startpage.com', url: 'https://www.startpage.com/sp/search?query=%s', suggest: 'https://www.startpage.com/osuggestions?q=%s' },
];
const DEFAULT_ENGINE = 'duckduckgo';
const DDG_HTML = 'https://html.duckduckgo.com/html/?q=%s'; // stable, script-free results page used as the agent fallback

function defaults() { return { engines: BUILTIN.map((e) => ({ ...e, builtin: true })), defaultId: DEFAULT_ENGINE, remoteSuggest: false, jivDefault: false }; }

/** Merge stored config with the built-ins (built-ins can't be lost, custom ones are kept). */
function normalizeConfig(cfg) {
  const d = defaults();
  if (!cfg || typeof cfg !== 'object') return d;
  const custom = (Array.isArray(cfg.engines) ? cfg.engines : []).filter((e) => e && !e.builtin).map(sanitizeEngine).filter(Boolean);
  const kw = new Map((Array.isArray(cfg.engines) ? cfg.engines : []).filter((e) => e && e.builtin).map((e) => [e.id, e.keyword]));
  const engines = [...d.engines.map((e) => ({ ...e, keyword: cleanKeyword(kw.get(e.id)) || e.keyword })), ...custom];
  const defaultId = engines.some((e) => e.id === cfg.defaultId) ? cfg.defaultId : DEFAULT_ENGINE;
  return { engines, defaultId, remoteSuggest: !!cfg.remoteSuggest, jivDefault: cfg.jivDefault === true };
}
function cleanKeyword(k) { const s = String(k || '').trim().toLowerCase(); return /^[\w.@:-]{1,40}$/.test(s) ? s : ''; }

/** Validate a custom engine: https (or http on localhost) URL containing %s. */
function sanitizeEngine(e) {
  if (!e) return null;
  const name = String(e.name || '').trim().slice(0, 60);
  const url = String(e.url || '').trim();
  if (!name || !url.includes('%s')) return null;
  let u; try { u = new URL(url.replace(/%s/g, 'test')); } catch { return null; }
  const local = /^(localhost|127\.0\.0\.1)$/.test(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
  const keyword = cleanKeyword(e.keyword) || u.hostname.replace(/^www\./, '');
  const id = /^c_[\w-]{1,40}$/.test(e.id || '') ? e.id : `c_${keyword.replace(/[^\w-]/g, '_').slice(0, 30)}_${Math.abs(hash(url)) % 100000}`;
  return { id, name, keyword, url, suggest: '', builtin: false };
}
function hash(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

function engineById(cfg, id) { const c = normalizeConfig(cfg); return c.engines.find((e) => e.id === (id || c.defaultId)) || c.engines.find((e) => e.id === DEFAULT_ENGINE); }
function searchUrl(engine, q) { return engine.url.replace(/%s/g, encodeURIComponent(String(q))); }

const SCHEMES = /^(https?|file|about|view-source|jiv|data):/i;
function looksLikeUrl(s) {
  if (/\s/.test(s)) return false;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:]+\])(:\d+)?(\/.*)?$/i.test(s)) return true;
  return /^[\w-]+(\.[\w-]+)*\.[a-z][a-z0-9-]{1,62}(:\d+)?([/?#].*)?$/i.test(s);
}

/**
 * Turn omnibox text into a URL.
 * - real URLs and schemes pass through (no javascript:)
 * - "keyword query" uses that engine (Chrome-style keyword search)
 * - anything else is searched with the default engine
 */
function resolveInput(input, cfg, { httpsFirst = true } = {}) {
  const s = String(input || '').trim();
  if (!s) return { url: 'about:blank', kind: 'blank' };
  if (/^javascript:/i.test(s)) return { url: 'about:blank', kind: 'blocked' };
  if (SCHEMES.test(s)) return { url: s, kind: 'url' };
  if (looksLikeUrl(s)) {
    const local = /^(localhost|127\.|\d{1,3}(\.\d{1,3}){3}|\[)/i.test(s) || /^[^/?#]+\.onion(:\d+)?([/?#]|$)/i.test(s); // onion: plain http, Tor encrypts
    return { url: (local || !httpsFirst ? 'http://' : 'https://') + s, kind: 'url' };
  }
  const c = normalizeConfig(cfg);
  const m = s.match(/^(\S+)\s+(.+)$/);
  if (m) {
    const e = c.engines.find((x) => x.keyword === m[1].toLowerCase() || x.id === m[1].toLowerCase());
    if (e) return { url: searchUrl(e, m[2]), kind: 'search', engine: e.id, query: m[2] };
  }
  const e = engineById(c);
  return { url: searchUrl(e, s), kind: 'search', engine: e.id, query: s };
}

/** URL the agent uses for web_search: chosen engine, with a parse-friendly DuckDuckGo HTML fallback. */
function agentSearchUrls(cfg, q) {
  const e = engineById(cfg);
  const primary = searchUrl(e, q); const fallback = DDG_HTML.replace('%s', encodeURIComponent(q));
  return { engine: e.id, name: e.name, primary, fallback };
}

/** Parse a remote OpenSearch-style suggestion reply (["q", ["a","b"]] or DDG/[{phrase}] formats). */
function parseRemoteSuggestions(body) {
  let j = body;
  if (typeof body === 'string') { try { j = JSON.parse(body); } catch { return []; } }
  let list = [];
  if (Array.isArray(j) && Array.isArray(j[1])) list = j[1];
  else if (Array.isArray(j)) list = j.map((x) => (typeof x === 'string' ? x : x && (x.phrase || x.q)));
  else if (j && j.gossip && Array.isArray(j.gossip.results)) list = j.gossip.results.map((x) => x.key);
  return list.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 200)).slice(0, 8);
}

/** Rank history + bookmarks for omnibox text (frecency-ish, prefix matches first). */
function suggest(text, { history = [], bookmarks = [], max = 8 } = {}) {
  const q = String(text || '').trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const score = (url, title, base) => {
    const u = String(url).toLowerCase().replace(/^https?:\/\/(www\.)?/, ''); const t = String(title || '').toLowerCase();
    if (!words.every((w) => u.includes(w) || t.includes(w))) return 0;
    let s = base;
    if (u.startsWith(q)) s += 60; else if (u.split(/[/.]/).some((p) => p.startsWith(words[0]))) s += 25;
    if (t.startsWith(q)) s += 20;
    return s;
  };
  const byUrl = new Map();
  for (const b of bookmarks) { const s = score(b.url, b.title, 40); if (s) byUrl.set(b.url, { type: 'bookmark', url: b.url, title: b.title || b.url, score: s }); }
  const now = Date.now();
  for (const h of history) {
    const ageDays = (now - (h.lastVisit || h.ts || 0)) / 86400000;
    const s = score(h.url, h.title, Math.min(30, (h.visits || 1) * 4) + Math.max(0, 20 - ageDays) + (h.typed ? 10 : 0));
    if (!s) continue;
    const cur = byUrl.get(h.url);
    if (cur) cur.score += s / 2; else byUrl.set(h.url, { type: 'history', url: h.url, title: h.title || h.url, score: s });
  }
  return [...byUrl.values()].sort((a, b) => b.score - a.score).slice(0, max);
}

module.exports = { BUILTIN, DEFAULT_ENGINE, DDG_HTML, defaults, normalizeConfig, sanitizeEngine, engineById, searchUrl, resolveInput, looksLikeUrl, agentSearchUrls, parseRemoteSuggestions, suggest, cleanKeyword };
