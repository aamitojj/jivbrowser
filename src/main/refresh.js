'use strict';
/**
 * "Gather information when opened": with the user's consent, fetch the official source pages
 * listed in the knowledge base, detect what changed since the last launch, and (optionally)
 * ask the selected AI to summarise visa-relevant changes. Page text is untrusted.
 * Read-only GET requests only; no cookies/session of the browsing tabs are used.
 */
const crypto = require('crypto');
const { wrapUntrusted } = require('../shared/safety');

function htmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(br|p|div|li|h[1-6]|tr|td|th|section|article)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > 2).join('\n');
}

function lineDiff(oldText, newText, max = 40) {
  const a = new Set(String(oldText || '').split('\n')); const b = new Set(String(newText || '').split('\n'));
  return { added: [...b].filter((l) => !a.has(l)).slice(0, max), removed: [...a].filter((l) => !b.has(l)).slice(0, max) };
}

/**
 * @param {object} o {kb, guides:[keys], cache:{}, fetch, maxUrls, onProgress, summarize?:(prompt)=>Promise<string>}
 * @returns {Promise<{results:Array, cache:object}>}
 */
async function runRefresh(o) {
  const fetchImpl = o.fetch || globalThis.fetch;
  const cache = { ...(o.cache || {}) };
  const urls = [];
  for (const g of o.guides) for (const s of o.kb.officialSources(g)) urls.push({ guide: g, ...s });
  const list = urls.slice(0, o.maxUrls || 20);
  const results = [];
  for (const [i, u] of list.entries()) {
    o.onProgress && o.onProgress({ i, n: list.length, url: u.url });
    const r = { guide: u.guide, label: u.label, url: u.url, status: 'error' };
    try {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), o.timeoutMs || 15000);
      const res = await fetchImpl(u.url, { signal: ctrl.signal, headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) JivBrowser/0.2 (knowledge refresh)', accept: 'text/html,*/*' } });
      clearTimeout(t);
      r.httpStatus = res.status;
      const text = htmlToText(await res.text()).slice(0, 60000);
      const hash = crypto.createHash('sha256').update(text).digest('hex');
      const prev = cache[u.url];
      if (!res.ok) r.status = 'error';
      else if (!prev) r.status = 'new-baseline';
      else if (prev.hash === hash) r.status = 'unchanged';
      else { r.status = 'changed'; r.diff = lineDiff(prev.text, text); }
      if (res.ok) cache[u.url] = { hash, text: text.slice(0, 30000), checkedAt: new Date().toISOString(), lastChangedAt: r.status === 'changed' || !prev ? new Date().toISOString() : prev.lastChangedAt };
    } catch (e) { r.error = String(e.cause?.code || e.message || e); }
    results.push(r);
  }
  if (o.summarize) {
    for (const r of results.filter((x) => x.status === 'changed')) {
      const prompt = `An official visa page changed since the last check. Summarise ONLY visa-relevant changes (fees, required documents, eligibility, processing times, form changes) in at most 4 bullet points. If the changes are cosmetic (dates, menus, cookie banners) say "No meaningful change".\nPage: ${r.label} ${r.url}\nADDED LINES:\n${wrapUntrusted('official-page-added', r.diff.added.join('\n'), 5000)}\nREMOVED LINES:\n${wrapUntrusted('official-page-removed', r.diff.removed.join('\n'), 5000)}`;
      try { r.summary = await o.summarize(prompt); } catch (e) { r.summary = `(AI summary failed: ${e.message})`; }
    }
  }
  return { results, cache };
}

module.exports = { runRefresh, htmlToText, lineDiff };
