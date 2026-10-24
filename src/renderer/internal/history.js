'use strict';
const { api, $, h, toast, safe, fmtTime, fmtDay, hostOf, favicon, confirmDlg } = window.jiv;
const list = $('#list'); const sel = new Set(); let oldest = Infinity; let mode = 'all';
function openLink(e, url) { if (e.ctrlKey || e.metaKey || e.button === 1) { e.preventDefault(); api('tabs:open', { url, background: true }); } }
function updateSel() { $('#selbar').classList.toggle('hidden', !sel.size); $('#selcount').textContent = `${sel.size} selected`; }
function itemRow(v) {
  const cb = h('input', { type: 'checkbox', 'aria-label': 'Select' }); cb.checked = sel.has(v.id);
  cb.addEventListener('change', () => { if (cb.checked) sel.add(v.id); else sel.delete(v.id); updateSel(); });
  const a = h('a', { href: v.url, class: 'ell', text: v.title || v.url, title: v.url, onclick: (e) => openLink(e, v.url), onauxclick: (e) => openLink(e, v.url) });
  return h('div', { class: 'row hist', 'data-id': String(v.id) }, cb, h('span', { class: 'sub', text: fmtTime(v.ts) }), favicon(v.url),
    h('div', { class: 'grow ell' }, a, ' ', h('span', { class: 'sub', text: hostOf(v.url) })),
    h('button', { class: 'icon', title: 'More from this site', text: '⋯', onclick: () => { $('#q').value = hostOf(v.url); load(true); } }),
    h('button', { class: 'icon', title: 'Remove from history', 'aria-label': 'Remove from history', text: '✕', onclick: async () => { await safe(api('history:delete', [v.id]), 'Removed from history'); load(true); } }));
}
async function load(reset) {
  if (mode === 'closed') return loadClosed();
  if (reset) { list.textContent = ''; oldest = Infinity; sel.clear(); updateSel(); }
  const q = $('#q').value.trim();
  const items = await safe(api('history:search', { q, limit: 150, before: oldest })) || [];
  if (reset && !items.length) list.append(h('div', { class: 'empty', text: q ? 'No search results found' : 'Your browsing history appears here' }));
  let day = null; let cardEl = list.lastElementChild && list.lastElementChild.classList.contains('card') ? list.lastElementChild : null;
  let lastDay = cardEl ? cardEl.dataset.day : null;
  for (const v of items) {
    day = new Date(v.ts).toDateString();
    if (day !== lastDay) { cardEl = h('div', { class: 'card', 'data-day': day }, h('div', { class: 'row' }, h('b', { text: fmtDay(v.ts) }))); list.append(cardEl); lastDay = day; }
    cardEl.append(itemRow(v)); oldest = Math.min(oldest, v.ts);
  }
  $('#more').classList.toggle('hidden', items.length < 150);
  document.body.dataset.ready = '1';
}
async function loadClosed() {
  list.textContent = '';
  const items = await safe(api('history:closed')) || [];
  if (!items.length) { list.append(h('div', { class: 'empty', text: 'No recently closed tabs' })); return; }
  list.append(h('div', { class: 'card' }, h('div', { class: 'row' }, h('b', { text: 'Recently closed (Ctrl+Shift+T reopens the last one)' })),
    items.map((c) => h('div', { class: 'row' }, h('span', { class: 'sub', text: fmtTime(c.closedAt) }), favicon(c.url), h('div', { class: 'grow ell' }, h('a', { href: c.url, text: c.title || c.url, onclick: (e) => openLink(e, c.url) }))))));
}
function setMode(m) { mode = m; $('#nav-all').classList.toggle('on', m === 'all'); $('#nav-closed').classList.toggle('on', m === 'closed'); load(true); }
$('#nav-all').addEventListener('click', (e) => { e.preventDefault(); setMode('all'); });
$('#nav-closed').addEventListener('click', (e) => { e.preventDefault(); setMode('closed'); });
$('#nav-clear').addEventListener('click', (e) => { e.preventDefault(); api('tabs:open', { url: 'jiv://settings/#privacy' }); });
let t = null; $('#q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { mode = 'all'; load(true); }, 200); });
$('#more-btn').addEventListener('click', () => load(false));
$('#sel-cancel').addEventListener('click', () => { sel.clear(); for (const c of document.querySelectorAll('.hist input')) c.checked = false; updateSel(); });
$('#sel-del').addEventListener('click', async () => {
  if (!await confirmDlg('Remove selected items?', `${sel.size} page(s) will be removed from your history.`, 'Remove')) return;
  const n = await safe(api('history:delete', [...sel])); toast(`Removed ${n || 0} item(s)`); load(true);
});
setMode(location.hash === '#closed' ? 'closed' : 'all');
