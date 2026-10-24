'use strict';
/* Rebuilds the allow-listed article tree with createElement: no page HTML or script runs here. */
const { api, $, h } = window.jiv;
const TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'EM', 'I', 'STRONG', 'B', 'A', 'IMG', 'FIGURE', 'FIGCAPTION', 'BR', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'SUB', 'SUP', 'SPAN', 'DIV', 'SECTION', 'ARTICLE']);
function build(n, depth = 0) {
  if (n == null || depth > 60) return null;
  if (typeof n === 'string') return document.createTextNode(n);
  if (!TAGS.has(n.t)) return null;
  const el = document.createElement(n.t === 'ARTICLE' || n.t === 'SECTION' ? 'div' : n.t.toLowerCase());
  if (n.t === 'A' && /^https?:/i.test(n.href || '')) el.href = n.href;
  if (n.t === 'IMG') { if (!/^https?:/i.test(n.src || '')) return null; el.src = n.src; el.alt = n.alt || ''; el.loading = 'lazy'; el.referrerPolicy = 'no-referrer'; }
  for (const c of n.c || []) { const k = build(c, depth + 1); if (k) el.append(k); }
  return el;
}
let size = 19;
(async () => {
  const id = new URLSearchParams(location.search).get('id');
  const r = await api('reader:get', { id }).catch(() => null);
  const art = $('#art'); art.textContent = '';
  if (!r) { art.append(h('p', { text: 'This article is no longer available. Reload the original page and open Reader mode again.' })); return; }
  document.title = r.title || 'Reader mode';
  if (r.lang) document.documentElement.lang = r.lang;
  art.append(h('h1', { class: 'title', text: r.title }), h('div', { class: 'meta', text: [r.siteName, r.byline].filter(Boolean).join(' · ') }));
  const body = build(r.tree); if (body) art.append(body);
  $('#orig').addEventListener('click', () => { location.href = r.url; });
  document.body.dataset.ready = '1';
})();
$('#smaller').addEventListener('click', () => { size = Math.max(14, size - 2); $('#art').style.fontSize = size + 'px'; });
$('#larger').addEventListener('click', () => { size = Math.min(32, size + 2); $('#art').style.fontSize = size + 'px'; });
$('#font').addEventListener('click', () => $('#art').classList.toggle('sans'));
