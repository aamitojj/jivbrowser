'use strict';
/* Jiv Search view helpers (pure; unit tested). Text is always rendered with textContent by the caller. */
(function (root) {
  /** Split a result item into text and citation parts: [{text}, {cite: 1}, {cite: 3}]. Unknown numbers are dropped. */
  function parts(item, sources) {
    const ok = new Set((sources || []).map((s) => s.n));
    return [{ text: String((item && item.text) || '') }, ...((item && item.cites) || []).filter((n) => ok.has(n)).map((n) => ({ cite: n }))];
  }
  /** Status line for a poll reply. */
  function statusText(p) {
    if (!p) return '';
    if (p.error) return p.error.message || 'Jiv Search failed.';
    if (!p.done) return p.status || 'Searching…';
    const r = p.result; if (!r) return '';
    if (!r.ok) return r.message;
    return `${r.cached ? 'From this session’s cache · ' : ''}Read ${r.pagesRead} of ${r.sources.filter((s) => s.note !== 'instant answer').length} pages via ${r.source} in ${(r.ms / 1000).toFixed(1)} s`;
  }
  /** Only http(s) links are ever made clickable. */
  function safeHref(u) { try { const x = new URL(String(u)); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } }
  /** Search URL for a query on this page. */
  function pageUrl(q) { return 'jiv://search?q=' + encodeURIComponent(String(q || '').trim()); }
  const api = { parts, statusText, safeHref, pageUrl };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.JivSearchView = api;
}(typeof window !== 'undefined' ? window : globalThis));
