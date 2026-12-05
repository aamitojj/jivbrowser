'use strict';
const { api, $, h, toast, safe, fmtBytes, fmtDay, hostOf, onEvent, dialog } = window.jiv;
let items = [];
let filter = 'all';
let verifyingChecksum = false;
const act = (ch, id) => safe(api(ch, id)).then(load);

async function verifyChecksum(d) {
  if (verifyingChecksum) return;
  verifyingChecksum = true;
  try {
    await showChecksum(d);
  } finally {
    verifyingChecksum = false;
  }
}

async function showChecksum(d) {
  const input = await dialog('Verify SHA-256', [
    { name: 'expected', label: 'Publisher checksum (optional)', placeholder: '64 hexadecimal characters' },
  ], 'Calculate');
  if (!input) return;
  const result = $('#checksum-result');
  const status = $('#checksum-status');
  const value = $('#checksum-value');
  result.hidden = false;
  status.textContent = `Calculating SHA-256 for ${d.filename}…`;
  value.textContent = '';
  try {
    const { match, sha256 } = await api('downloads:checksum', { id: d.id, expected: input.expected });
    const message = match === null ? 'SHA-256' : match ? 'Checksum matches' : 'Checksum mismatch';
    status.textContent = `${message} for ${d.filename}`;
    value.textContent = sha256;
  } catch (error) {
    status.textContent = String(error.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }
}

function status(d) {
  if (d.state === 'queued' && d.scheduledStart) return 'Waiting for the download window at ' + d.scheduledStart;
  if (d.state === 'queued') return 'Waiting in queue' + (d.total ? ` · ${fmtBytes(d.total)}` : '');
  if (d.state === 'progressing' || d.state === 'paused') {
    const pct = d.total ? Math.round(d.received / d.total * 100) : null;
    const bits = [];
    if (d.state === 'paused') bits.push('Paused');
    bits.push(`${fmtBytes(d.received)}${d.total ? ' of ' + fmtBytes(d.total) + (pct != null ? ` (${pct}%)` : '') : ''}`);
    if (d.state === 'progressing' && d.speedLabel) bits.push(d.speedLabel);
    if (d.state === 'progressing' && d.etaLabel) bits.push(d.etaLabel);
    if (d.state === 'progressing' && !d.total && !d.speedLabel) bits.push('Size unknown');
    return bits.join(' · ');
  }
  if (d.state === 'dangerous') return 'Blocked until you choose Keep';
  if (d.state === 'cancelled') return d.discarded ? 'Deleted' : 'Cancelled';
  if (d.state === 'interrupted') return 'Failed — network error or interrupted. Retry downloads the file again from the start.';
  return fmtBytes(d.total || d.received);
}

function matches(d) {
  const q = $('#q').value.trim().toLowerCase();
  if (q && !(d.filename + ' ' + d.url + ' ' + (d.pageUrl || '')).toLowerCase().includes(q)) return false;
  if (filter === 'active') return ['progressing', 'paused', 'queued'].includes(d.state);
  if (filter === 'completed') return d.state === 'completed' || d.state === 'dangerous';
  if (filter === 'failed') return d.state === 'interrupted' || d.state === 'cancelled';
  return true;
}

function row(d) {
  const live = d.state === 'progressing' || d.state === 'paused' || d.state === 'queued';
  const acts = h('div', { class: 'acts' });
  if (d.state === 'progressing') acts.append(h('button', { text: 'Pause', onclick: () => act('downloads:pause', d.id) }), h('button', { text: 'Cancel', onclick: () => act('downloads:cancel', d.id) }));
  if (d.state === 'queued') acts.append(h('button', { text: 'Cancel', onclick: () => act('downloads:cancel', d.id) }));
  if (d.state === 'paused') acts.append(h('button', { text: 'Resume', onclick: () => act('downloads:resume', d.id) }), h('button', { text: 'Cancel', onclick: () => act('downloads:cancel', d.id) }));
  if (d.state === 'dangerous') acts.append(h('button', { class: 'danger', text: 'Keep anyway', onclick: () => act('downloads:keep', d.id) }), h('button', { class: 'primary', text: 'Delete from computer', onclick: () => act('downloads:discard', d.id) }));
  if (d.state === 'completed') acts.append(h('button', { text: 'Show in folder', onclick: () => act('downloads:show', d.id) }), h('button', { text: 'Open', onclick: () => act('downloads:open', d.id) }));
  if (d.state === 'completed') acts.append(h('button', { text: 'Verify SHA-256', onclick: () => verifyChecksum(d) }));
  if (d.state === 'interrupted' || d.state === 'cancelled') acts.append(h('button', { text: 'Retry', onclick: () => act('downloads:retry', d.id) }));
  if (d.url && /^https?:/i.test(d.url)) acts.append(h('button', { text: 'Copy link', onclick: async () => { const ok = await safe(api('downloads:copyLink', d.id)); toast(ok ? 'Link copied' : 'Could not copy link'); } }));

  const name = h('div', { class: 'name ell' + (d.state === 'cancelled' || d.state === 'interrupted' ? ' gone' : '') });
  if (d.state === 'completed') name.append(h('a', { href: '#', text: d.filename, onclick: (e) => { e.preventDefault(); act('downloads:open', d.id); } }));
  else name.textContent = d.filename;
  if (d.state === 'queued') name.append(h('span', { class: 'queue-pill', text: 'Queued' }));

  const bar = (d.state === 'progressing' || d.state === 'paused' || d.state === 'queued') ? h('div', { class: 'bar' + (d.total ? '' : ' indet') }, h('div')) : null;
  if (bar && d.total) bar.firstChild.style.width = Math.round(d.received / d.total * 100) + '%';
  else if (bar) bar.firstChild.style.width = '30%';

  return h('div', { class: 'row dl', 'data-id': d.id, 'data-state': d.state },
    h('div', { class: 'ico', text: d.state === 'dangerous' ? '⚠' : '📄' }),
    h('div', { class: 'grow' }, name, h('div', { class: 'sub ell' }, h('span', { text: hostOf(d.url) + ' · ' }), h('span', { class: 'st', text: status(d) })),
      d.danger && (d.state === 'dangerous' || d.state === 'progressing' || d.state === 'queued') ? h('div', { class: 'danger-text', text: '⚠ ' + d.danger }) : null, bar, acts),
    h('button', { class: 'icon', title: 'Remove from list', text: '✕', disabled: live, onclick: () => act('downloads:remove', d.id) }));
}

function render() {
  const list = $('#list'); list.textContent = '';
  const shown = items.slice().sort((a, b) => b.start - a.start).filter(matches);
  if (!shown.length) {
    const empty = filter === 'all' && !$('#q').value.trim()
      ? 'Files you download appear here'
      : 'No matching downloads';
    list.append(h('div', { class: 'empty', text: empty }));
  }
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
$('#hideChecksum').addEventListener('click', () => { $('#checksum-result').hidden = true; });
$('#addBatch').addEventListener('click', async () => {
  const input = await dialog('Add batch downloads', [
    { name: 'pattern', label: 'URL pattern (up to 50 links)', placeholder: 'https://example.com/file[001-020].zip' },
  ], 'Start batch');
  if (!input) return;
  const result = await safe(api('downloads:addBatch', input.pattern));
  if (result) toast(result.queued ? `Started ${result.started} of ${result.total} downloads; the rest are queued` : `Started ${result.started} of ${result.total} downloads`);
});
$('#clear').addEventListener('click', async () => { await safe(api('downloads:clear'), 'Completed downloads cleared from the list (files stay on disk)'); load(); });
$('#pauseAll').addEventListener('click', async () => { await safe(api('downloads:pauseAll')); load(); });
$('#resumeAll').addEventListener('click', async () => { await safe(api('downloads:resumeAll')); load(); });
document.querySelectorAll('.dl-filters .chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    filter = btn.getAttribute('data-filter') || 'all';
    document.querySelectorAll('.dl-filters .chip').forEach((b) => b.classList.toggle('on', b === btn));
    render();
  });
});
onEvent('downloads:changed', (list) => { if (Array.isArray(list)) { items = list; render(); } });
load();
void toast;
