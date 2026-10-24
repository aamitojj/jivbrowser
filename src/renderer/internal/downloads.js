'use strict';
const { api, $, h, toast, safe, fmtBytes, fmtDay, hostOf, onEvent } = window.jiv;
let items = [];
const act = (ch, id) => safe(api(ch, id)).then(load);
function status(d) {
  if (d.state === 'progressing' || d.state === 'paused') {
    const pct = d.total ? Math.round(d.received / d.total * 100) : null;
    return `${d.state === 'paused' ? 'Paused · ' : ''}${fmtBytes(d.received)}${d.total ? ' of ' + fmtBytes(d.total) + ` (${pct}%)` : ''}`;
  }
  if (d.state === 'dangerous') return 'Blocked until you choose Keep';
  if (d.state === 'cancelled') return d.discarded ? 'Deleted' : 'Cancelled';
  if (d.state === 'interrupted') return 'Failed - network error or interrupted';
  return fmtBytes(d.total || d.received);
}
function row(d) {
  const live = d.state === 'progressing' || d.state === 'paused';
  const acts = h('div', { class: 'acts' });
  if (d.state === 'progressing') acts.append(h('button', { text: 'Pause', onclick: () => act('downloads:pause', d.id) }), h('button', { text: 'Cancel', onclick: () => act('downloads:cancel', d.id) }));
  if (d.state === 'paused') acts.append(h('button', { text: 'Resume', onclick: () => act('downloads:resume', d.id) }), h('button', { text: 'Cancel', onclick: () => act('downloads:cancel', d.id) }));
  if (d.state === 'dangerous') acts.append(h('button', { class: 'danger', text: 'Keep anyway', onclick: () => act('downloads:keep', d.id) }), h('button', { class: 'primary', text: 'Delete from computer', onclick: () => act('downloads:discard', d.id) }));
  if (d.state === 'completed') acts.append(h('button', { text: 'Show in folder', onclick: () => act('downloads:show', d.id) }));
  if (d.state === 'interrupted' || d.state === 'cancelled') acts.append(h('button', { text: 'Retry', onclick: () => act('downloads:retry', d.id) }));
  const name = h('div', { class: 'name ell' + (d.state === 'cancelled' || d.state === 'interrupted' ? ' gone' : '') });
  if (d.state === 'completed') name.append(h('a', { href: '#', text: d.filename, onclick: (e) => { e.preventDefault(); act('downloads:open', d.id); } })); else name.textContent = d.filename;
  const bar = live ? h('div', { class: 'bar' }, h('div')) : null;
  if (bar && d.total) bar.firstChild.style.width = Math.round(d.received / d.total * 100) + '%';
  return h('div', { class: 'row dl', 'data-id': d.id, 'data-state': d.state },
    h('div', { class: 'ico', text: d.state === 'dangerous' ? '⚠' : '📄' }),
    h('div', { class: 'grow' }, name, h('div', { class: 'sub ell' }, h('span', { text: hostOf(d.url) + ' · ' }), h('span', { class: 'st', text: status(d) })),
      d.danger && (d.state === 'dangerous' || d.state === 'progressing') ? h('div', { class: 'danger-text', text: '⚠ ' + d.danger }) : null, bar, acts),
    h('button', { class: 'icon', title: 'Remove from list', text: '✕', disabled: live, onclick: () => act('downloads:remove', d.id) }));
}
function render() {
  const list = $('#list'); list.textContent = '';
  const q = $('#q').value.trim().toLowerCase();
  const shown = items.slice().sort((a, b) => b.start - a.start).filter((d) => !q || (d.filename + ' ' + d.url).toLowerCase().includes(q));
  if (!shown.length) { list.append(h('div', { class: 'empty', text: q ? 'No matching downloads' : 'Files you download appear here' })); }
  let day = null; let card = null;
  for (const d of shown) {
    const k = new Date(d.start).toDateString();
    if (k !== day) { day = k; list.append(h('h2', { text: fmtDay(d.start) })); card = h('div', { class: 'card' }); list.append(card); }
    card.append(row(d));
  }
  document.body.dataset.ready = '1';
}
async function load() { items = await safe(api('downloads:list')) || []; render(); }
$('#q').addEventListener('input', render);
$('#clear').addEventListener('click', async () => { await safe(api('downloads:clear'), 'Download list cleared (files stay on disk)'); load(); });
onEvent('downloads:changed', (list) => { if (Array.isArray(list)) { items = list; render(); } });
load();
void toast;
