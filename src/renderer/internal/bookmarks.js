'use strict';
const { api, $, h, toast, safe, favicon, dialog, confirmDlg, onEvent } = window.jiv;
let T = null; let cur = 'bar'; let dragId = null;
const op = (o) => api('bookmarks:op', o);
function findNode(node, id) { if (String(node.id) === String(id)) return node; for (const c of node.children || []) { const r = findNode(c, id); if (r) return r; } return null; }
const node = (id) => findNode(T.roots.bar, id) || findNode(T.roots.other, id);
function folderOptions() { const out = []; const rec = (n, d) => { out.push({ value: String(n.id), label: '  '.repeat(d) + n.title }); for (const c of n.children || []) if (c.type === 'folder') rec(c, d + 1); }; rec(T.roots.bar, 0); rec(T.roots.other, 0); return out; }
function renderTree() {
  const nav = $('#tree'); nav.textContent = '';
  const rec = (n, d) => {
    const a = h('a', { href: '#' + n.id, class: String(n.id) === String(cur) ? 'on' : '', text: '📁 ' + n.title, onclick: (e) => { e.preventDefault(); cur = n.id; render(); } });
    a.style.paddingLeft = (24 + d * 16) + 'px';
    a.addEventListener('dragover', (e) => { if (dragId) e.preventDefault(); });
    a.addEventListener('drop', async (e) => { e.preventDefault(); if (dragId) { await safe(op({ op: 'move', id: dragId, parentId: n.id })); dragId = null; refresh(); } });
    nav.append(a);
    for (const c of n.children || []) if (c.type === 'folder') rec(c, d + 1);
  };
  rec(T.roots.bar, 0); rec(T.roots.other, 0);
}
function itemRow(n, parent, idx) {
  const isF = n.type === 'folder';
  const r = h('div', { class: 'row click bm', draggable: 'true', 'data-id': String(n.id) },
    isF ? h('span', { class: 'fav letter', text: '📁' }) : favicon(n.url),
    h('div', { class: 'grow ell' }, h('div', { class: 'ell', text: n.title || n.url }), isF ? h('div', { class: 'sub', text: `${(n.children || []).length} items` }) : h('div', { class: 'sub ell', text: n.url })),
    h('button', { class: 'icon', title: 'Edit', text: '✎', onclick: async (e) => {
      e.stopPropagation();
      const f = [{ name: 'title', label: 'Name', value: n.title }]; if (!isF) f.push({ name: 'url', label: 'URL', value: n.url });
      f.push({ name: 'parentId', label: 'Folder', value: String(parent.id), options: folderOptions().filter((o) => o.value !== String(n.id)) });
      const v = await dialog(isF ? 'Edit folder' : 'Edit bookmark', f); if (!v) return;
      await safe(op({ op: 'update', id: n.id, title: v.title, url: v.url }));
      if (v.parentId !== String(parent.id)) await safe(op({ op: 'move', id: n.id, parentId: v.parentId }));
      refresh();
    } }),
    h('button', { class: 'icon', title: 'Delete', text: '🗑', onclick: async (e) => { e.stopPropagation(); if (isF && (n.children || []).length && !await confirmDlg('Delete folder?', `"${n.title}" and everything in it`, 'Delete')) return; await safe(op({ op: 'remove', id: n.id }), 'Deleted'); refresh(); } }));
  r.addEventListener('click', (e) => { if (isF) { cur = n.id; render(); } else if (e.ctrlKey || e.metaKey) api('tabs:open', { url: n.url, background: true }); else location.href = n.url; });
  r.addEventListener('auxclick', (e) => { if (e.button === 1 && !isF) api('tabs:open', { url: n.url, background: true }); });
  r.addEventListener('dragstart', () => { dragId = n.id; });
  r.addEventListener('dragover', (e) => { if (dragId && dragId !== n.id) e.preventDefault(); });
  r.addEventListener('drop', async (e) => { e.preventDefault(); if (!dragId || dragId === n.id) return; await safe(op({ op: 'move', id: dragId, parentId: isF ? n.id : parent.id, index: isF ? undefined : idx })); dragId = null; refresh(); });
  return r;
}
function render() {
  renderTree();
  const list = $('#list'); list.textContent = '';
  const q = $('#q').value.trim().toLowerCase();
  if (q) {
    const hits = []; const rec = (n, p) => { for (const [i, c] of (n.children || []).entries()) { if ((c.title + ' ' + (c.url || '')).toLowerCase().includes(q)) hits.push([c, n, i]); if (c.type === 'folder') rec(c, n); } };
    rec(T.roots.bar); rec(T.roots.other);
    if (!hits.length) list.append(h('div', { class: 'empty', text: 'No matching bookmarks' }));
    for (const [c, p, i] of hits) list.append(itemRow(c, p, i));
  } else {
    const f = node(cur) || T.roots.bar; cur = f.id;
    if (!(f.children || []).length) list.append(h('div', { class: 'empty', text: f.id === 'bar' ? 'Bookmark pages with the ☆ in the address bar (Ctrl+D) and they appear here and on the bookmarks bar.' : 'This folder is empty' }));
    for (const [i, c] of (f.children || []).entries()) list.append(itemRow(c, f, i));
  }
  document.body.dataset.ready = '1';
}
async function refresh() { T = await api('bookmarks:tree'); render(); }
$('#q').addEventListener('input', render);
$('#add-bm').addEventListener('click', async () => { const v = await dialog('Add bookmark', [{ name: 'title', label: 'Name' }, { name: 'url', label: 'URL', placeholder: 'https://' }, { name: 'parentId', label: 'Folder', value: String(cur), options: folderOptions() }], 'Add'); if (!v || !v.url) return; await safe(op({ op: 'add', title: v.title || v.url, url: /^\w+:/.test(v.url) ? v.url : 'https://' + v.url, parentId: v.parentId }), 'Bookmark added'); refresh(); });
$('#add-folder').addEventListener('click', async () => { const v = await dialog('Add folder', [{ name: 'title', label: 'Name', value: 'New folder' }, { name: 'parentId', label: 'In', value: String(cur), options: folderOptions() }], 'Add'); if (!v) return; await safe(op({ op: 'addFolder', title: v.title || 'New folder', parentId: v.parentId }), 'Folder added'); refresh(); });
$('#import').addEventListener('click', async () => { const r = await safe(api('bookmarks:import')); if (r) { toast(`Imported ${r.count || 0} bookmarks`); refresh(); } });
$('#export').addEventListener('click', async () => { const r = await safe(api('bookmarks:export')); if (r) toast('Exported to ' + r); });
onEvent('bookmarks:changed', refresh);
refresh();
