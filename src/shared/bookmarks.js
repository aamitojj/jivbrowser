'use strict';
// Bookmark tree (Chrome-like: "Bookmarks bar" + "Other bookmarks"), Netscape HTML import/export, Chrome JSON import.

function empty() {
  return { version: 1, nextId: 3, roots: { bar: { id: 'bar', type: 'folder', title: 'Bookmarks bar', children: [] }, other: { id: 'other', type: 'folder', title: 'Other bookmarks', children: [] } } };
}
function normalize(t) { if (!t || !t.roots || !t.roots.bar || !t.roots.other) return empty(); return t; }
function* walk(node, parent = null, path = []) {
  yield { node, parent, path };
  if (node.type === 'folder') for (const c of node.children) yield* walk(c, node, [...path, node.title]);
}
function* all(t) { yield* walk(t.roots.bar); yield* walk(t.roots.other); }
function find(t, id) { for (const x of all(t)) if (String(x.node.id) === String(id)) return x; return null; }
function findByUrl(t, url) { for (const x of all(t)) if (x.node.type === 'url' && x.node.url === url) return x.node; return null; }
function list(t) { const out = []; for (const x of all(t)) if (x.node.type === 'url') out.push({ id: x.node.id, title: x.node.title, url: x.node.url, folder: x.path.slice(-1)[0] || '', path: x.path.join(' / ') }); return out; }
function folders(t) { const out = []; for (const x of all(t)) if (x.node.type === 'folder') out.push({ id: x.node.id, title: x.node.title, path: [...x.path, x.node.title].join(' / ') }); return out; }

const okUrl = (u) => /^(https?|file|jiv):/i.test(String(u || '')) && String(u).length < 4096;
const cleanTitle = (s, fb) => (String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300) || fb); // eslint-disable-line no-control-regex

function newId(t) { return String(t.nextId++); }
function insert(parent, node, index) {
  const i = index == null || index < 0 || index > parent.children.length ? parent.children.length : index;
  parent.children.splice(i, 0, node);
}
function add(t, { parentId = 'bar', title, url, index } = {}) {
  if (!okUrl(url)) throw new Error('Only http(s), file and jiv: links can be bookmarked.');
  const p = find(t, parentId); if (!p || p.node.type !== 'folder') throw new Error('No such folder');
  const node = { id: newId(t), type: 'url', title: cleanTitle(title, url), url: String(url), added: Date.now() };
  insert(p.node, node, index); return node;
}
function addFolder(t, { parentId = 'bar', title, index } = {}) {
  const p = find(t, parentId); if (!p || p.node.type !== 'folder') throw new Error('No such folder');
  const node = { id: newId(t), type: 'folder', title: cleanTitle(title, 'New folder'), children: [], added: Date.now() };
  insert(p.node, node, index); return node;
}
function update(t, id, { title, url } = {}) {
  const x = find(t, id); if (!x) throw new Error('Not found');
  if (title != null) x.node.title = cleanTitle(title, x.node.title);
  if (url != null && x.node.type === 'url') { if (!okUrl(url)) throw new Error('Bad URL'); x.node.url = String(url); }
  return x.node;
}
function remove(t, id) {
  if (id === 'bar' || id === 'other') throw new Error('Root folders cannot be removed');
  const x = find(t, id); if (!x || !x.parent) return false;
  x.parent.children = x.parent.children.filter((c) => c !== x.node); return true;
}
function contains(node, id) { for (const x of walk(node)) if (String(x.node.id) === String(id)) return true; return false; }
function move(t, id, parentId, index) {
  const x = find(t, id); const p = find(t, parentId);
  if (!x || !x.parent || !p || p.node.type !== 'folder') throw new Error('Bad move');
  if (x.node.type === 'folder' && contains(x.node, parentId)) throw new Error('Cannot move a folder into itself');
  const from = x.parent.children.indexOf(x.node);
  x.parent.children.splice(from, 1);
  if (x.parent === p.node && index != null && index > from) index--;
  insert(p.node, x.node, index); return true;
}

// ---- Netscape bookmark file (what Chrome/Edge/Firefox export) ----
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function toHtml(t) {
  const lines = ['<!DOCTYPE NETSCAPE-Bookmark-file-1>', '<!-- This is an automatically generated file.', '     It will be read and overwritten.', '     DO NOT EDIT! -->', '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', '<TITLE>Bookmarks</TITLE>', '<H1>Bookmarks</H1>', '<DL><p>'];
  const rec = (node, depth, isBar) => {
    const pad = '    '.repeat(depth);
    if (node.type === 'folder') {
      lines.push(`${pad}<DT><H3 ADD_DATE="${Math.floor((node.added || Date.now()) / 1000)}"${isBar ? ' PERSONAL_TOOLBAR_FOLDER="true"' : ''}>${esc(node.title)}</H3>`);
      lines.push(`${pad}<DL><p>`); for (const c of node.children) rec(c, depth + 1, false); lines.push(`${pad}</DL><p>`);
    } else lines.push(`${pad}<DT><A HREF="${esc(node.url)}" ADD_DATE="${Math.floor((node.added || Date.now()) / 1000)}">${esc(node.title)}</A>`);
  };
  rec(t.roots.bar, 1, true);
  for (const c of t.roots.other.children) rec(c, 1, false);
  lines.push('</DL><p>');
  return lines.join('\n') + '\n';
}
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
/** Parse a Netscape bookmark file into a folder node {title, children} (no DOM needed). */
function fromHtml(html) {
  const root = { type: 'folder', title: 'Imported', children: [], bar: null };
  const stack = [root]; let pending = null;
  const re = /<DT>\s*<H3([^>]*)>([\s\S]*?)<\/H3>|<DT>\s*<A\s([^>]*)>([\s\S]*?)<\/A>|<DL[^>]*>|<\/DL>/gi;
  let m;
  while ((m = re.exec(String(html)))) {
    const top = stack[stack.length - 1];
    if (m[2] !== undefined) {
      pending = { type: 'folder', title: cleanTitle(unesc(m[2].replace(/<[^>]+>/g, '')), 'Folder'), children: [] };
      if (/PERSONAL_TOOLBAR_FOLDER\s*=\s*"true"/i.test(m[1])) pending.isBar = true;
      top.children.push(pending);
    } else if (m[3] !== undefined) {
      const href = (m[3].match(/HREF\s*=\s*"([^"]*)"/i) || [])[1];
      const add = Number((m[3].match(/ADD_DATE\s*=\s*"(\d+)"/i) || [])[1]) * 1000 || undefined;
      const url = href && unesc(href);
      if (okUrl(url)) top.children.push({ type: 'url', title: cleanTitle(unesc(m[4].replace(/<[^>]+>/g, '')), url), url, added: add });
    } else if (/^<DL/i.test(m[0])) { if (pending) { stack.push(pending); pending = null; } else if (stack.length === 1 && root.children.length === 0) { /* outer list */ } }
    else if (stack.length > 1) stack.pop();
  }
  return root;
}
/** Chrome / Edge "Bookmarks" JSON file → folder node. */
function fromChromeJson(json) {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  const conv = (n) => (n.type === 'folder' ? { type: 'folder', title: cleanTitle(n.name, 'Folder'), children: (n.children || []).map(conv).filter(Boolean) } : okUrl(n.url) ? { type: 'url', title: cleanTitle(n.name, n.url), url: n.url } : null);
  const r = j && j.roots ? j.roots : {};
  const root = { type: 'folder', title: 'Imported', children: [] };
  if (r.bookmark_bar) root.children.push({ ...conv(r.bookmark_bar), isBar: true, title: 'Bookmarks bar' });
  if (r.other && (r.other.children || []).length) root.children.push({ ...conv(r.other), title: 'Other bookmarks' });
  if (r.synced && (r.synced.children || []).length) root.children.push({ ...conv(r.synced), title: 'Mobile bookmarks' });
  return root;
}
/** Insert an imported folder tree as a new folder in "Other bookmarks". Returns the count of links added. */
function importTree(t, folder, title) {
  let n = 0;
  const target = addFolder(t, { parentId: 'other', title: title || folder.title || 'Imported' });
  const rec = (src, dst) => {
    for (const c of src.children) {
      if (c.type === 'folder') { const f = addFolder(t, { parentId: dst.id, title: c.title }); rec(c, f); } else if (okUrl(c.url)) { const b = add(t, { parentId: dst.id, title: c.title, url: c.url }); if (c.added) b.added = c.added; n++; }
    }
  };
  rec(folder, target);
  return { folderId: target.id, count: n };
}
function count(t) { return list(t).length; }

module.exports = { empty, normalize, find, findByUrl, list, folders, add, addFolder, update, remove, move, toHtml, fromHtml, fromChromeJson, importTree, count, okUrl };
