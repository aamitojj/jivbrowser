'use strict';
/* global jp */
const root = document.getElementById('root');
let cur = { kind: null, data: null };
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (v !== undefined && v !== null) el.setAttribute(k, v); }
  for (const c of kids.flat()) if (c != null) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
};
// rAF does not run while the popover is hidden, so also measure on a timer
const fit = () => { const go = () => jp.resize(root.getBoundingClientRect().height + 10); requestAnimationFrame(go); setTimeout(go, 60); };
const fav = (u) => { const s = h('span', { class: 'ic' }); if (u && /^(https?|data):/.test(u)) s.append(h('img', { src: u, alt: '' })); else s.textContent = '◌'; return s; };
const ICON = { jiv: '🔎', search: '⌕', history: '🕘', bookmark: '☆', url: '🌐', remote: '⌕', tab: '▭' };
const size = (n) => (n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n > 1e3 ? Math.round(n / 1e3) + ' KB' : (n || 0) + ' B');

function renderSuggest(d) {
  root.replaceChildren(...(d.items || []).map((it, i) => h('div', { class: 'row' + (i === d.selected ? ' sel' : ''), onmousedown: (e) => { e.preventDefault(); jp.action({ type: 'pick', index: i }); } },
    h('span', { class: 'ic' }, ICON[it.type] || '•'), h('span', { class: 't' }, it.title || it.text || it.url), it.url && it.type !== 'search' && it.type !== 'remote' && it.type !== 'jiv' ? h('span', { class: 'u' }, '– ' + it.url) : (it.type === 'search' || it.type === 'remote' || it.type === 'jiv' ? h('span', { class: 'm' }, '– ' + (it.engine || 'Search')) : null))));
}
function dlRow(x) {
  const pct = x.total ? Math.round((x.received / x.total) * 100) : 0;
  let st = '';
  if (x.state === 'queued') st = `Waiting in queue${x.total ? ', ' + size(x.total) : ''}`;
  else if (x.state === 'progressing') st = `${size(x.received)}${x.total ? ' of ' + size(x.total) : ''}${x.speedLabel ? ' · ' + x.speedLabel : ''}${x.etaLabel ? ' · ' + x.etaLabel : ''}`;
  else if (x.state === 'paused') st = `Paused, ${size(x.received)}${x.total ? ' of ' + size(x.total) : ''}`;
  else if (x.state === 'completed') st = size(x.total || x.received) + ' • Done';
  else if (x.state === 'dangerous') st = x.danger;
  else st = x.state === 'cancelled' ? 'Cancelled' : 'Failed';
  const A = (label, type, cls) => h('button', { class: cls || '', onclick: () => jp.action({ type, id: x.id }) }, label);
  const btns = [];
  if (x.state === 'dangerous') btns.push(A('Keep', 'keep', 'danger'), A('Discard', 'discard', 'primary'));
  if (x.state === 'progressing') btns.push(A('Pause', 'pause'), A('Cancel', 'cancel'));
  if (x.state === 'queued') btns.push(A('Cancel', 'cancel'));
  if (x.state === 'paused') btns.push(A('Resume', 'resume'), A('Cancel', 'cancel'));
  if (x.state === 'completed') btns.push(A('Open', 'open'), A('Show in folder', 'show'));
  if (x.state === 'interrupted' || x.state === 'cancelled') btns.push(A('Retry', 'retry'));
  return h('div', { class: 'dl', 'data-id': x.id }, h('div', { class: 'name' }, x.filename), h('div', { class: 'st' + (x.state === 'dangerous' ? ' bad' : '') }, st),
    x.state === 'progressing' || x.state === 'paused' ? h('div', { class: 'bar' }, (() => { const i = h('i'); i.style.width = pct + '%'; return i; })()) : null, h('div', {}, btns));
}
function renderDownloads(d) {
  const items = (d.items || []).slice(0, 6);
  root.replaceChildren(h('h3', {}, 'Recent download history'), ...(items.length ? items.map(dlRow) : [h('div', { class: 'empty' }, 'No downloads yet')]),
    h('div', { class: 'foot' }, h('a', { onclick: () => jp.action({ type: 'openPage' }) }, 'Full download history')));
}
function renderTabSearch(d) {
  const q = h('input', { placeholder: 'Search tabs', type: 'search' });
  const list = h('div');
  const draw = () => {
    const s = q.value.trim().toLowerCase();
    const m = (t) => !s || String(t.title).toLowerCase().includes(s) || String(t.url).toLowerCase().includes(s);
    const tabs = (d.tabs || []).filter(m); const closed = (d.closed || []).filter(m);
    list.replaceChildren(h('div', { class: 'sec' }, `Open tabs (${tabs.length})`), ...tabs.map((t) => h('div', { class: 'row', onclick: () => jp.action({ type: 'activate', id: t.id }) }, fav(t.favicon), h('span', { class: 't' }, t.title || t.url), h('span', { class: 'm' }, new URL(t.url || 'about:blank').hostname))),
      closed.length ? h('div', { class: 'sec' }, 'Recently closed') : null, ...closed.slice(0, 8).map((t) => h('div', { class: 'row', onclick: () => jp.action({ type: 'reopen', index: t.index }) }, h('span', { class: 'ic' }, '↺'), h('span', { class: 't' }, t.title || t.url))));
    fit();
  };
  q.addEventListener('input', draw);
  q.addEventListener('keydown', (e) => { if (e.key === 'Escape') jp.action({ type: 'close' }); if (e.key === 'Enter') { const first = list.querySelector('.row'); if (first) first.click(); } });
  root.replaceChildren(h('div', { class: 'search' }, q), list);
  draw(); setTimeout(() => q.focus(), 0);
}
function renderBookmark(d) {
  const title = h('input', { value: d.title || '' });
  const folder = h('select', {}, (d.folders || []).map((f) => { const o = h('option', { value: f.id }, f.path); if (f.id === d.folderId) o.selected = true; return o; }));
  const done = () => jp.action({ type: 'bmSave', id: d.id, title: title.value, folderId: folder.value });
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(); if (e.key === 'Escape') jp.action({ type: 'close' }); });
  root.replaceChildren(h('h3', {}, d.created ? 'Bookmark added' : 'Edit bookmark'), h('div', { class: 'form' }, h('label', {}, 'Name'), title, h('label', {}, 'Folder'), folder,
    h('div', { class: 'btns' }, h('button', { onclick: () => jp.action({ type: 'bmRemove', id: d.id }) }, 'Remove'), h('button', { class: 'primary', onclick: done }, 'Done'))));
  setTimeout(() => { title.focus(); title.select(); }, 0);
}

function renderFolder(d) {
  const rows = (d.items || []).map((it) => {
    const r = h('div', { class: 'row' + (it.type === 'folder' ? ' folder' : ''), title: it.url || it.title }, h('span', { class: 'ic' }, it.type === 'folder' ? '📁' : '☆'), h('span', { class: 't' }, it.title || it.url || '(no name)'));
    r.style.paddingLeft = (14 + 16 * (it.depth || 0)) + 'px';
    if (it.type === 'url') { r.addEventListener('click', (e) => jp.action({ type: 'open', url: it.url, background: e.ctrlKey || e.metaKey })); r.addEventListener('auxclick', (e) => { if (e.button === 1) jp.action({ type: 'open', url: it.url, background: true }); }); }
    return r;
  });
  root.replaceChildren(...(rows.length ? rows : [h('div', { class: 'empty' }, '(empty)')]));
}

/** The ⋮ app menu (themed; entries and ids come from main – only an id is sent back). Click a row to run it, a ▸ row opens its entries inline. */
function renderAppMenu(d) {
  const open = new Set(); let cursor = -1; const box = h('div', { class: 'am', role: 'menu' });
  const flat = () => [...box.querySelectorAll('.mi:not(.off)')];
  const row = (it, depth) => {
    if (it.sep) return h('div', { class: 'msep', role: 'separator' });
    const has = Array.isArray(it.children) && it.children.length; const isOpen = has && open.has(it.id);
    const r = h('div', { class: 'mi' + (it.enabled === false ? ' off' : '') + (isOpen ? ' open' : ''), role: has ? 'menuitem' : (it.checked != null ? 'menuitemcheckbox' : 'menuitem'), 'aria-disabled': it.enabled === false ? 'true' : null, 'aria-expanded': has ? String(!!isOpen) : null, 'data-id': it.id,
      onclick: () => { if (it.enabled === false) return; if (has) { if (open.has(it.id)) open.delete(it.id); else open.add(it.id); draw(); return; } jp.action({ type: 'pick', id: it.id }); } },
    h('span', { class: 'mt' }, (it.checked ? '✓ ' : '') + it.label), it.accel ? h('span', { class: 'ma' }, it.accel) : null, has ? h('span', { class: 'mc' }, isOpen ? '▾' : '▸') : null);
    r.style.paddingLeft = (14 + 16 * depth) + 'px';
    return [r, ...(isOpen ? it.children.flatMap((c) => row(c, depth + 1)) : [])];
  };
  function draw() { box.replaceChildren(...(d.items || []).flatMap((it) => row(it, 0))); if (cursor >= 0) { const f = flat(); if (f[cursor]) f[cursor].classList.add('sel'); } fit(); }
  box.addEventListener('mousemove', (e) => { const r = e.target.closest && e.target.closest('.mi'); if (!r) return; const f = flat(); cursor = f.indexOf(r); for (const x of f) x.classList.toggle('sel', x === r); });
  document.onkeydown = (e) => {
    if (e.key === 'Escape') { jp.action({ type: 'close' }); return; }
    const f = flat(); if (!f.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); cursor = e.key === 'ArrowDown' ? Math.min(f.length - 1, cursor + 1) : Math.max(0, cursor < 0 ? 0 : cursor - 1); f.forEach((x, i) => x.classList.toggle('sel', i === cursor)); f[cursor].scrollIntoView({ block: 'nearest' }); }
    else if ((e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') && cursor >= 0) { e.preventDefault(); f[cursor].click(); }
    else if (e.key === 'ArrowLeft' && cursor >= 0) { const id = f[cursor].getAttribute('data-id'); if (open.has(id)) { open.delete(id); draw(); } }
  };
  root.replaceChildren(box); draw();
}

jp.on((m) => {
  if (!m.update) { cur = m; document.body.className = `${m.kind} ${m.theme === 'dark' || m.theme === 'hud' ? 'dark' : ''} ${m.theme === 'hud' ? 'hud' : ''} ${m.tor ? 'tor' : ''}`; }
  else cur = { ...cur, data: m.data };
  const d = cur.data || {};
  if (cur.kind === 'suggest') renderSuggest(d);
  else if (cur.kind === 'downloads') renderDownloads(d);
  else if (cur.kind === 'tabsearch') { if (!m.update) renderTabSearch(d); }
  else if (cur.kind === 'bookmark') { if (!m.update) renderBookmark(d); }
  else if (cur.kind === 'bmfolder') renderFolder(d);
  else if (cur.kind === 'appmenu') { if (!m.update) renderAppMenu(d); }
  fit();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') jp.action({ type: 'close' }); });
