'use strict';
/* global aib, el, $, state, navigate, openModal, closeModal, ROUTES, hostOf */
/**
 * v0.4 everyday-browser chrome: Chrome-style tab strip (favicons, pins, audio, groups, drag to reorder,
 * context menus), toolbar (home, star, zoom, downloads, ⋮ menu), bookmarks bar, find bar, infobars,
 * omnibox suggestions, theme / incognito / full screen. Everything privileged goes through aib.invoke.
 */
(() => {
  const B = { settings: null, groups: [], tree: null, infobars: [], sugg: null, dl: { active: 0, any: false }, pinW: 40 };
  const COLORS = { grey: '#5f6368', blue: '#1a73e8', red: '#d93025', yellow: '#f9ab00', green: '#188038', pink: '#d01884', purple: '#a142f4', cyan: '#007b83', orange: '#fa903e' };
  const PERM = { media: 'use your camera and microphone', geolocation: 'know your location', notifications: 'show notifications', 'clipboard-read': 'see text and images copied to the clipboard', midi: 'use MIDI devices', 'display-capture': 'share your screen', camera: 'use your camera', microphone: 'use your microphone' };
  const inv = (ch, a) => aib.invoke(ch, a).catch((e) => { console.warn(ch, e && e.message); return null; });
  const favOk = (u) => typeof u === 'string' && /^(https:|data:image\/)/.test(u) && !(B.settings && B.settings.incognito);
  function favEl(t) {
    if (t.loading) return el('span', { class: 'fav loading' });
    if (t.crashed) return el('span', { class: 'fav letter', text: '!' });
    if (t.internal) return el('img', { class: 'fav brandfav', src: 'assets/favicon.png', alt: '' });
    if (!t.url || t.url === 'about:blank') return el('img', { class: 'fav brandfav', src: 'assets/favicon.png', alt: '' });
    if (favOk(t.favicon)) {
      const img = el('img', { class: 'fav img', src: t.favicon, alt: '', referrerpolicy: 'no-referrer' });
      img.onerror = () => img.replaceWith(el('span', { class: 'fav letter', text: (hostOf(t.url)[0] || '•').toUpperCase() }));
      return img;
    }
    return el('span', { class: 'fav letter', text: (hostOf(t.url)[0] || '•').toUpperCase() });
  }
  const titleOf = (t) => (t.internal ? (t.title || 'Jiv Browser') : t.title && t.title !== t.url ? t.title : (t.url === 'about:blank' || !t.url ? 'New tab' : hostOf(t.url) || t.url));

  // ---------------- tab strip ----------------
  let dragId = null;
  function renderTabs(list) {
    const active = list.find((tab) => tab.active);
    const nextBlankTab = active && (!active.url || active.url === 'about:blank') ? active.id : null;
    if (blankTab !== nextBlankTab) {
      blankTab = nextBlankTab;
      refreshShortcuts();
    }
    const box = $('#tabs'); box.textContent = '';
    const gmap = new Map(B.groups.map((g) => [g.id, g]));
    let lastGroup = null; let index = 0;
    for (const t of list) {
      const g = t.groupId && gmap.get(t.groupId);
      if (g && t.groupId !== lastGroup) {
        const chip = el('div', { class: 'gchip' + (g.collapsed ? ' collapsed' : ''), title: g.collapsed ? 'Expand group' : 'Collapse group', 'data-group': g.id,
          onclick: () => inv('groups:update', { id: g.id, patch: { collapsed: !g.collapsed } }),
          oncontextmenu: (e) => { e.preventDefault(); inv('groups:menu', { id: g.id, x: e.clientX, y: e.clientY }); } }, g.title || '');
        chip.style.background = COLORS[g.color] || COLORS.grey;
        if (!g.title) chip.classList.add('empty');
        box.append(chip);
      }
      lastGroup = t.groupId || null;
      const myIndex = index++;
      if (g && g.collapsed && !t.active) continue;
      const node = el('div', { class: 'tab' + (t.active ? ' active' : '') + (t.pinned ? ' pinned' : '') + (g ? ' grouped' : '') + (t.sleeping ? ' sleeping' : ''), role: 'tab', draggable: 'true', 'data-id': t.id, 'aria-selected': t.active ? 'true' : 'false', title: `${titleOf(t)}\n${t.url || ''}${t.sleeping ? '\nSleeping to save memory – click to wake' : t.neverSleep ? '\nNever sleeps' : ''}`,
        onmousedown: (e) => { if (e.button === 0 && !e.target.closest('button')) inv('tabs:activate', t.id); },
        onauxclick: (e) => { if (e.button === 1) inv('tabs:close', t.id); },
        oncontextmenu: (e) => { e.preventDefault(); inv('tabs:menu', { id: t.id, x: e.clientX, y: e.clientY }); },
        ondragstart: (e) => { dragId = t.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-jiv-tab', String(t.id)); },
        ondragover: (e) => { if (dragId != null && dragId !== t.id) { e.preventDefault(); node.classList.add('dropbefore'); } },
        ondragleave: () => node.classList.remove('dropbefore'),
        ondrop: (e) => { e.preventDefault(); node.classList.remove('dropbefore'); if (dragId != null && dragId !== t.id) inv('tabs:move', { id: dragId, index: myIndex }); dragId = null; },
        ondragend: () => { dragId = null; } },
      favEl(t),
      t.pinned ? null : el('span', { class: 't', text: titleOf(t) }),
      t.sleeping ? el('span', { class: 'zz', 'aria-label': 'Sleeping tab', title: 'Sleeping to save memory – click to wake', text: '💤' }) : null,
      t.audible || t.muted ? el('button', { class: 'audio' + (t.muted ? ' muted' : ''), title: t.muted ? 'Unmute site' : 'Mute site', text: t.muted ? '🔇' : '🔊', onclick: (e) => { e.stopPropagation(); inv('tabs:mute', { id: t.id, value: !t.muted }); } }) : null,
      t.pinned ? null : el('button', { class: 'x', title: 'Close tab (Ctrl+W)', text: '✕', onclick: (e) => { e.stopPropagation(); inv('tabs:close', t.id); } }));
      if (g) node.style.setProperty('--gc', COLORS[g.color] || COLORS.grey);
      box.append(node);
    }
    box.ondragover = (e) => { if (dragId != null) e.preventDefault(); };
    box.ondrop = (e) => { if (dragId != null && e.target === box) { e.preventDefault(); inv('tabs:move', { id: dragId, index: list.length - 1 }); dragId = null; } };
    const a = list.find((t) => t.active);
    if (a) renderActive(a);
  }
  function renderActive(a) {
    const addr = $('#address');
    if (document.activeElement !== addr) addr.value = a.url === 'about:blank' ? '' : (a.url || '');
    $('#back').disabled = !a.canBack; $('#fwd').disabled = !a.canForward;
    $('#reload').textContent = a.loading ? '✕' : '↻'; $('#reload').title = a.loading ? 'Stop loading' : 'Reload (Ctrl+R) - Shift+click: hard reload';
    const lvl = a.domain ? a.domain.level : 'none';
    const b = $('#badge'); b.className = 'badge ' + lvl; b.title = (a.domain && a.domain.message) || 'No domain information';
    b.textContent = lvl === 'official' ? '🔒' : lvl === 'danger' ? '⛔' : lvl === 'warn' ? '⚠' : '●';
    b.hidden = lvl === 'none';
    const sec = $('#secure');
    if (a.internal) { sec.className = 'secure internal'; sec.textContent = 'Jiv'; sec.title = 'Jiv Browser page'; }
    else if (/^https:/.test(a.url || '')) { sec.className = 'secure ok'; sec.textContent = '🔒'; sec.title = 'Connection is secure (HTTPS)'; }
    else if (/^http:/.test(a.url || '') && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(a.url)) { sec.className = 'secure bad'; sec.textContent = 'Not secure'; sec.title = 'This site does not use HTTPS'; }
    else if (/^file:/.test(a.url || '')) { sec.className = 'secure file'; sec.textContent = '📄'; sec.title = 'Local file'; }
    else { sec.className = 'secure'; sec.textContent = ''; }
    const z = $('#zoom-ind'); const zf = Number(a.zoom) || 1;
    z.hidden = Math.abs(zf - 1) < 0.001; z.textContent = `🔍 ${Math.round(zf * 100)}%`;
    const st = $('#star'); st.textContent = a.bookmarked ? '★' : '☆'; st.classList.toggle('on', !!a.bookmarked); st.title = a.bookmarked ? 'Edit bookmark for this tab (Ctrl+D)' : 'Bookmark this tab (Ctrl+D)';
    st.hidden = !(/^(https?|file):/.test(a.url || ''));
    const blocked = a.blocked || {}; const bi = $('#blocked-ind');
    bi.hidden = true; bi.classList.remove('shield-off');
    // v0.14 Privacy Shield button: count of what was blocked here; click for details and the per-site switch
    const sh = a.shield; const total = (blocked.ads || 0) + (blocked.unwrapped || 0) + (blocked.fp || 0);
    if (sh && sh.level !== 'off' && sh.origin) {
      bi.hidden = false; bi.classList.toggle('shield-off', !sh.on);
      bi.textContent = sh.on ? `🛡 ${total}` : '🛡 off';
      bi.title = sh.on ? `Privacy Shield: ${total} blocked on this page (ads/trackers ${blocked.ads || 0}, redirects ${blocked.unwrapped || 0}, fingerprinting ${blocked.fp || 0}). Click for details.` : 'Privacy Shield is off for this site. Click to turn it back on.';
    } else if (blocked.ads) { bi.hidden = false; bi.textContent = `🛡 ${blocked.ads}`; bi.title = `Ad blocker: ${blocked.ads} request(s) blocked on this page`; }
    $('#blank').style.display = a.url && a.url !== 'about:blank' ? 'none' : 'flex';
    renderInfobars();
  }
  aib.on('groups:update', (g) => { B.groups = Array.isArray(g) ? g : []; renderTabs(state.tabs || []); });
  aib.on('group:rename', ({ id }) => editGroup(id));
  function editGroup(id) {
    const g = B.groups.find((x) => x.id === id); if (!g) return;
    const name = el('input', { value: g.title || '', placeholder: 'Name this group', maxlength: '60' });
    let color = g.color;
    const sw = el('div', { class: 'swatches' }, Object.keys(COLORS).map((c) => { const s = el('button', { class: 'sw' + (c === color ? ' on' : ''), title: c, 'aria-label': c, onclick: () => { color = c; sw.querySelectorAll('.sw').forEach((n) => n.classList.toggle('on', n.title === c)); } }); s.style.background = COLORS[c]; return s; }));
    const done = () => { inv('groups:update', { id, patch: { title: name.value, color } }); closeModal(); };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(); });
    openModal('Tab group', el('div', { class: 'groupedit' }, name, sw, el('div', { class: 'row-end' }, el('button', { class: 'primary', text: 'Done', onclick: done }))));
    setTimeout(() => name.focus(), 50);
  }
  $('#newtab').onclick = () => inv('tabs:new', {});
  $('#tabstrip').addEventListener('dblclick', (e) => { if (e.target.id === 'tabs' || e.target.classList.contains('grow')) inv('tabs:new', {}); });

  // ---------------- toolbar ----------------
  $('#reload').onclick = (e) => { const a = (state.tabs || []).find((t) => t.active); if (a && a.loading) inv('tabs:stop'); else inv('tabs:reload', !!(e.shiftKey || e.ctrlKey)); };
  $('#back').onclick = () => inv('tabs:back'); $('#fwd').onclick = () => inv('tabs:forward');
  $('#home').onclick = () => inv('tabs:home');
  $('#zoom-ind').onclick = () => inv('zoom:set', 0);
  $('#btn-menu').onclick = () => { const r = $('#btn-menu').getBoundingClientRect(); inv('menu:app', { x: r.right - 310, y: r.bottom }); };
  $('#btn-tabsearch').onclick = () => openTabSearch();
  $('#blocked-ind').onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); inv('shield:menu', { x: r.left, y: r.bottom + 2 }).then((ok) => { if (!ok) inv('page:openInternal', { name: 'settings', hash: '#shield' }); }).catch(() => inv('page:openInternal', { name: 'settings', hash: '#shield' })); };
  async function openTabSearch() {
    const closed = (await inv('tabs:closed')) || [];
    const r = $('#btn-tabsearch').getBoundingClientRect();
    inv('popup:show', { kind: 'tabsearch', rect: { x: r.right - 360, y: r.bottom + 2, width: 360, height: 420 }, data: { tabs: (state.tabs || []).map((t) => ({ id: t.id, title: titleOf(t), url: t.url, favicon: favOk(t.favicon) ? t.favicon : null })), closed } });
  }
  aib.on('tabsearch:open', openTabSearch);

  // star / bookmark editor
  async function starClick() {
    const a = (state.tabs || []).find((t) => t.active); if (!a || !/^(https?|file):/.test(a.url || '')) return;
    let node = await inv('bookmarks:op', { op: 'find', url: a.url }); let created = false;
    if (!node) { await inv('bookmarks:toggle', { url: a.url, title: a.title }); node = await inv('bookmarks:op', { op: 'find', url: a.url }); created = true; }
    if (!node) return;
    const folders = (await inv('bookmarks:op', { op: 'folders' })) || [];
    const r = $('#star').getBoundingClientRect();
    inv('popup:show', { kind: 'bookmark', rect: { x: r.right - 320, y: r.bottom + 6, width: 320, height: 210 }, data: { id: node.id, title: node.title, folderId: node.parentId || 'bar', folders, created } });
  }
  $('#star').onclick = starClick;
  aib.on('bookmark:star', starClick);

  // downloads button + bubble
  function dlButton() { const btn = $('#btn-dl'); btn.hidden = !B.dl.any; btn.classList.toggle('active', B.dl.active > 0); btn.style.setProperty('--p', String(B.dl.pct || 0)); }
  async function openDownloads() {
    const items = (await inv('downloads:list')) || [];
    const r = $('#btn-dl').getBoundingClientRect();
    inv('popup:show', { kind: 'downloads', rect: { x: r.right - 380, y: r.bottom + 2, width: 380, height: 420 }, data: { items } });
  }
  $('#btn-dl').onclick = openDownloads;
  aib.on('downloads:changed', (d) => {
    const items = (d && d.items) || (Array.isArray(d) ? d : []);
    const act = items.filter((x) => x.state === 'progressing');
    const tot = act.reduce((s, x) => s + (x.total || 0), 0); const got = act.reduce((s, x) => s + (x.received || 0), 0);
    B.dl = { any: B.dl.any || items.length > 0, active: act.length, pct: tot ? Math.round((got / tot) * 100) : 0 };
    dlButton();
  });
  aib.on('downloads:started', () => {
    B.dl.any = true;
    dlButton();
    const active = (state.tabs || []).find((tab) => tab.active);
    if (active?.internal !== 'downloads') openDownloads();
  });

  // ---------------- omnibox + suggestions ----------------
  const addr = $('#address');
  let seq = 0; let selected = 0; let items = []; let typed = '';
  function hideSugg() { if (B.sugg) { B.sugg = null; inv('popup:hide'); } items = []; selected = 0; }
  async function suggest() {
    const q = addr.value; typed = q; const my = ++seq;
    if (!q.trim()) { hideSugg(); return; }
    const r = await inv('omnibox:suggest', q);
    if (my !== seq || document.activeElement !== addr) return;
    items = (r && r.items) || []; selected = 0;
    if (!items.length) { hideSugg(); return; }
    const box = $('#omnibox').getBoundingClientRect();
    const data = { items, selected };
    if (B.sugg) inv('popup:update', data);
    else { B.sugg = true; inv('popup:show', { kind: 'suggest', rect: { x: box.left, y: box.bottom + 2, width: box.width, height: Math.min(420, 36 * items.length + 16) }, data, focus: false }); }
  }
  function go(it) {
    hideSugg();
    if (it && it.url) navigate(it.url); else if (addr.value.trim()) navigate(addr.value);
    addr.blur();
  }
  addr.addEventListener('input', suggest);
  addr.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!items.length) return; e.preventDefault();
      selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      const it = items[selected]; addr.value = it.type === 'jiv' ? '?' + it.text : it.type === 'search' || it.type === 'remote' ? it.text : (it.url || typed);
      inv('popup:update', { items, selected });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // Alt+Enter: Jiv Search (search + local summary of the top results; no AI)
      if (e.altKey && !e.ctrlKey && addr.value.trim()) { hideSugg(); navigate('?' + addr.value.trim().replace(/^\?\s*/, '')); addr.blur(); return; }
      if (e.altKey || (e.ctrlKey && !/[./:]/.test(addr.value))) { // Ctrl+Enter: add www. .com like Chrome
        if (e.ctrlKey) { hideSugg(); navigate(`https://www.${addr.value.trim()}.com/`); addr.blur(); return; }
      }
      go(items.length && selected > 0 ? items[selected] : (items[0] && items[0].url ? items[0] : null));
    } else if (e.key === 'Escape') {
      if (B.sugg) { hideSugg(); addr.value = typed; } else { const a = (state.tabs || []).find((t) => t.active); addr.value = a && a.url !== 'about:blank' ? a.url : ''; addr.select(); }
    } else if (e.key === 'Delete' && e.shiftKey && items[selected] && items[selected].type === 'history') {
      e.preventDefault(); inv('history:deleteUrl', items[selected].url).then(suggest);
    }
  });
  addr.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== addr) hideSugg(); }, 150));
  aib.on('popup:action', (a) => {
    if (!a) return;
    if (a.kind === 'suggest' && a.type === 'pick') go(items[a.index]);
    if (a.kind === 'bmfolder' && a.type === 'open' && a.url) { inv('popup:hide'); if (a.background) inv('tabs:open', { url: a.url, background: true }); else navigate(a.url); }
  });
  aib.on('popup:closed', (p) => { if (p && p.kind === 'suggest') B.sugg = null; });
  aib.on('omnibox:focus', (o) => {
    addr.focus();
    if (o && o.search) { addr.value = ''; addr.placeholder = `Search ${(B.settings && B.settings.engine && B.settings.engine.name) || 'the web'}`; } else addr.select();
  });
  window.JivOmniboxFocus.attach(addr, document);

  // ---------------- bookmarks bar ----------------
  async function loadTree() { B.tree = await inv('bookmarks:tree'); renderBar(); }
  function bmIcon(n) { if (n.type === 'folder') return el('span', { class: 'bmi', text: '📁' }); return el('span', { class: 'fav letter small', text: (hostOf(n.url)[0] || '•').toUpperCase() }); }
  function folderItems(f, depth = 0, out = []) { for (const c of f.children || []) { out.push({ id: c.id, type: c.type, title: c.title, url: c.url, depth }); if (c.type === 'folder' && depth < 3) folderItems(c, depth + 1, out); } return out; }
  function openFolder(f, anchor) {
    const r = anchor.getBoundingClientRect();
    inv('popup:show', { kind: 'bmfolder', rect: { x: r.left, y: r.bottom + 2, width: 300, height: 400 }, data: { title: f.title, items: folderItems(f) } });
  }
  function renderBar() {
    const bar = $('#bmbar'); const show = !!(B.settings && B.settings.showBookmarksBar);
    bar.hidden = !show; if (!show) { requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))); return; }
    const roots = (B.tree && B.tree.roots) || {}; const kids = (roots.bar && roots.bar.children) || [];
    bar.textContent = '';
    for (const n of kids) {
      const b = el('button', { class: 'bm', title: n.type === 'url' ? `${n.title}\n${n.url}` : n.title, 'data-id': n.id }, bmIcon(n), el('span', { text: n.title || n.url || '(no name)' }));
      if (n.type === 'url') {
        b.onclick = (e) => { if (e.ctrlKey || e.metaKey) inv('tabs:open', { url: n.url, background: true }); else if (e.shiftKey) inv('tabs:new', { url: n.url }); else navigate(n.url); };
        b.onauxclick = (e) => { if (e.button === 1) inv('tabs:open', { url: n.url, background: true }); };
      } else b.onclick = () => openFolder(n, b);
      b.oncontextmenu = (e) => { e.preventDefault(); inv('page:openInternal', { name: 'bookmarks' }); };
      bar.append(b);
    }
    if (!kids.length) bar.append(el('span', { class: 'bm-empty', text: 'For quick access, place your bookmarks here on the bookmarks bar. ' }), el('a', { class: 'bm-link', text: 'Import bookmarks now…', onclick: () => inv('page:openInternal', { name: 'settings', hash: '#import' }) }));
    const other = roots.other;
    if (other && (other.children || []).length) { const ob = el('button', { class: 'bm other', title: 'Other bookmarks' }, el('span', { class: 'bmi', text: '📁' }), el('span', { text: 'All bookmarks' })); ob.onclick = () => openFolder(other, ob); bar.append(el('span', { class: 'grow' }), ob); }
  }
  aib.on('bookmarks:changed', loadTree);

  // ---------------- find bar ----------------
  const fq = $('#find-q');
  function openFind() { $('#findbar').hidden = false; fq.focus(); fq.select(); if (fq.value) inv('find:start', { text: fq.value }); }
  function closeFind() { if ($('#findbar').hidden) return; $('#findbar').hidden = true; inv('find:stop'); }
  fq.addEventListener('input', () => inv('find:start', { text: fq.value }));
  fq.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inv('find:start', { text: fq.value, findNext: true, forward: !e.shiftKey }); } if (e.key === 'Escape') closeFind(); });
  $('#find-next').onclick = () => inv('find:start', { text: fq.value, findNext: true, forward: true });
  $('#find-prev').onclick = () => inv('find:start', { text: fq.value, findNext: true, forward: false });
  $('#find-x').onclick = closeFind;
  aib.on('find:open', openFind);
  aib.on('find:close', () => { $('#findbar').hidden = true; });
  aib.on('find:result', (r) => { if (!r) return; $('#find-n').textContent = `${r.active || 0}/${r.matches || 0}`; $('#find-n').classList.toggle('none', !!fq.value && !r.matches); });

  // ---------------- infobars (permissions, pop-ups, passwords) ----------------
  function renderInfobars() {
    const box = $('#infobars'); const a = (state.tabs || []).find((t) => t.active);
    const list = B.infobars.filter((x) => !a || x.tabId == null || x.tabId === a.id);
    box.textContent = '';
    for (const ib of list) {
      const reply = (answer) => { inv('infobar:respond', { kind: ib.kind, id: ib.id, answer, tabId: ib.tabId }); B.infobars = B.infobars.filter((x) => x !== ib); renderInfobars(); };
      let text = ''; let btns = [];
      if (ib.kind === 'permission') { text = `${hostOf(ib.origin) || ib.origin} wants to ${PERM[ib.perm] || 'use ' + ib.perm}`; btns = [['Allow', 'allow', 'primary'], ['Block', 'block', '']]; }
      else if (ib.kind === 'popup') { text = `Pop-ups blocked on this page (${ib.count || 1})`; btns = [['Open them', 'open', ''], ['Always allow pop-ups from this site', 'always', ''], ['Done', 'dismiss', 'primary']]; }
      else if (ib.kind === 'password') { text = `Save password${ib.username ? ` for ${ib.username}` : ''} on ${hostOf(ib.origin) || ib.origin}?${ib.update ? ' (updates the saved one)' : ''}`; btns = [[ib.update ? 'Update' : 'Save', 'save', 'primary'], ['Never for this site', 'never', '']]; }
      else if (ib.kind === 'loaderror') { text = `${ib.title || 'This page could not be loaded'}. ${ib.text || ''}`; btns = [['Reload', 'reload', 'primary'], ['Back', 'back', '']]; if (/^https:/i.test(ib.url || '')) btns.push(['Open in another browser', 'external', '']); }
      else if (ib.kind === 'challenge') { text = `${ib.title || 'Verification check'}: ${ib.text || ''}`; btns = [["I've finished the check", 'recheck', 'primary'], ['Open this page in Chrome/Edge', 'external', '']]; }
      else if (ib.kind === 'botblock') { text = `${ib.title || 'This site thinks you might be a bot'}. ${ib.text || ''}`; btns = [['Reload', 'reload', 'primary'], ...(ib.adblock ? [['Turn off ad blocker for this site', 'adblock', '']] : []), ['Open this page in Chrome/Edge', 'external', '']]; }
      else if (ib.kind === 'googleblock') { text = `${ib.title || 'Google didn’t let this sign-in finish'}. ${ib.text || ''}`; btns = [['Try again', 'retry', 'primary'], ['Sign in with a passkey', 'passkey', ''], ['Use “Sign in with Google” on sites', 'sites', '']]; }
      else continue;
      if (B.settings && B.settings.tor) btns = btns.filter((b) => b[1] !== 'external'); // a Tor window never hands pages to another browser
      box.append(el('div', { class: 'infobar ' + ib.kind, 'data-kind': ib.kind, 'data-id': ib.id || '' }, el('span', { class: 'ii', text: ib.kind === 'password' ? '🔑' : ib.kind === 'popup' ? '⧉' : ib.kind === 'googleblock' ? 'G' : (ib.kind === 'botblock' || ib.kind === 'challenge') ? '🛡' : ib.kind === 'loaderror' ? '⚠' : '🛈' }), el('span', { class: 'it', text }),
        ...btns.map(([l, v, c]) => el('button', { class: 'pill ' + c, text: l, onclick: () => reply(v) })), el('button', { class: 'icon x', title: 'Close', text: '✕', onclick: () => reply('dismiss') })));
    }
  }
  aib.on('infobar', (ib) => {
    if (!ib) return;
    B.infobars = B.infobars.filter((x) => !(x.kind === ib.kind && x.tabId === ib.tabId && (ib.kind !== 'permission' || x.id === ib.id)));
    B.infobars.push(ib); renderInfobars();
  });
  aib.on('infobar:close', (p) => { B.infobars = B.infobars.filter((x) => !(p && ((p.id && x.id === p.id) || (p.tabId && x.tabId === p.tabId && (!p.kind || x.kind === p.kind))))); renderInfobars(); });

  // ---------------- theme, incognito, full screen, routes ----------------
  let blankTab = null;
  let shortcutVersion = 0;
  let shortcutUndo = null;
  let shortcutBusy = false;
  const shortcutSettings = () => B.settings?.newTabShortcuts;
  function shortcutFeedback(message = '') {
    const feedback = $('#ntp-shortcut-feedback');
    feedback.textContent = message;
    feedback.hidden = !message;
  }

  async function saveShortcuts(patch) {
    if (shortcutBusy) return false;
    shortcutBusy = true;
    try {
      const saved = await inv('browser:save', { newTabShortcuts: patch });
      if (!saved) {
        shortcutFeedback('Could not save the shortcut settings.');
        return false;
      }
      applySettings(saved);
      shortcutFeedback();
      return true;
    } finally {
      shortcutBusy = false;
    }
  }

  function recentSites(history, dismissed) {
    const excluded = new Set(dismissed);
    const sites = new Map();
    for (const visit of history) {
      let page;
      try { page = new URL(visit.url); } catch { continue; }
      if (!['http:', 'https:'].includes(page.protocol) || excluded.has(page.origin)) continue;
      const entry = sites.get(page.origin) || { url: page.origin, title: page.hostname, count: 0 };
      entry.count++;
      sites.set(page.origin, entry);
    }
    return [...sites.values()].sort((a, b) => b.count - a.count).slice(0, 8);
  }

  async function refreshShortcuts() {
    const version = ++shortcutVersion;
    const section = $('#ntp-shortcuts');
    const config = shortcutSettings();
    section.hidden = !config || B.settings.incognito || B.settings.tor;
    if (section.hidden) return;
    $('#ntp-shortcut-add').hidden = config.mode !== 'custom' || config.items.length >= 12;
    $('#ntp-shortcut-undo').hidden = !shortcutUndo;
    const list = $('#ntp-shortcut-list');
    if (!blankTab || config.mode === 'hidden') {
      list.replaceChildren();
      return;
    }
    const custom = config.mode === 'custom';
    const items = custom ? config.items : recentSites((await inv('history:search', { limit: 500 })) || [], config.dismissed);
    if (version !== shortcutVersion) return;
    list.replaceChildren(...items.map((item, index) => el('div', { class: 'ntp-shortcut' },
      el('button', { type: 'button', title: item.url, text: item.title, onclick: () => navigate(item.url) }),
      custom ? el('button', { type: 'button', text: 'Edit', 'aria-label': `Edit ${item.title}`, onclick: () => editShortcut(index) }) : null,
      el('button', { type: 'button', text: '×', 'aria-label': `Remove ${item.title}`, onclick: () => removeShortcut(item, index, custom) }),
    )));
  }

  async function removeShortcut(item, index, custom) {
    const config = shortcutSettings();
    const patch = custom
      ? { items: config.items.filter((shortcut) => shortcut.url !== item.url) }
      : { dismissed: [...config.dismissed, item.url] };
    if (await saveShortcuts(patch)) {
      shortcutUndo = { item, index, custom };
      await refreshShortcuts();
      $('#ntp-shortcut-undo').focus();
    }
  }

  $('#ntp-shortcut-undo').onclick = async () => {
    if (!shortcutUndo) return;
    const { item, index, custom } = shortcutUndo;
    const config = shortcutSettings();
    if (custom && config.items.length >= 12 && !config.items.some((shortcut) => shortcut.url === item.url)) {
      shortcutFeedback('Remove another shortcut before restoring this one.');
      return;
    }
    const items = config.items.filter((shortcut) => shortcut.url !== item.url);
    items.splice(index, 0, item);
    if (await saveShortcuts(custom ? { items } : { dismissed: config.dismissed.filter((url) => url !== item.url) })) {
      shortcutUndo = null;
      await refreshShortcuts();
      $('#ntp-shortcut-settings').focus();
    }
  };

  function editShortcut(index) {
    const item = shortcutSettings().items[index];
    const title = el('input', { value: item?.title || '', maxlength: 50 });
    const url = el('input', { value: item?.url || '', placeholder: 'https://example.com', required: true });
    const feedback = el('p', { role: 'status' });
    const form = el('form', { onsubmit: async (event) => {
      event.preventDefault();
      let location;
      try {
        location = new URL(url.value.trim());
        if (!['https:', 'http:'].includes(location.protocol) || location.username || location.password || location.href.length > 2000) throw new Error();
      } catch {
        feedback.textContent = 'Enter a complete HTTP or HTTPS address without a username or password.';
        return;
      }
      const items = [...shortcutSettings().items];
      if (items.some((shortcut, i) => shortcut.url === location.href && i !== index)) {
        feedback.textContent = 'That website address is already in your shortcuts.';
        return;
      }
      if (!item && items.length >= 12) {
        feedback.textContent = 'You can save up to 12 shortcuts.';
        return;
      }
      items[index] = { title: title.value, url: location.href };
      if (await saveShortcuts({ items })) { closeModal(); $('#ntp-shortcut-settings').focus(); }
      else feedback.textContent = 'Could not save the shortcut.';
    } },
    el('label', {}, 'Name ', title), el('label', {}, 'Address ', url), feedback, el('button', { type: 'submit', text: 'Save' }));
    openModal(item ? 'Edit shortcut' : 'Add shortcut', form);
    (item ? title : url).focus();
  }

  $('#ntp-shortcut-add').onclick = () => editShortcut(shortcutSettings().items.length);
  $('#ntp-shortcut-settings').onclick = () => {
    const config = shortcutSettings();
    const choice = el('select', {}, [
      ['custom', 'My shortcuts'], ['visited', 'Most visited sites'], ['hidden', 'Hide shortcuts'],
    ].map(([value, text]) => el('option', { value, text, selected: value === config.mode })));
    const save = el('button', { type: 'button', text: 'Save', onclick: async () => {
      if (await saveShortcuts({ mode: choice.value })) closeModal();
    } });
    openModal('Website shortcuts', el('div', { class: 'row' }, el('label', {}, 'Show ', choice), save));
    choice.focus();
  };

  function applySettings(s) {
    if (!s) return;
    B.settings = s;
    $('#home').hidden = !s.showHome;
    document.body.classList.toggle('incognito', !!s.incognito);
    $('#incog-badge').hidden = !s.incognito || !!s.tor;
    document.body.classList.toggle('tor', !!s.tor);
    $('#tor-badge').hidden = !s.tor; $('#btn-newid').hidden = !s.tor;
    if (s.engine) { addr.placeholder = `Search ${s.engine.name} or type a URL`; const ns = $('#ntp-search'); if (ns) ns.placeholder = `Search ${s.engine.name} or type a URL`; }
    if (s.search && typeof setNtpJiv === 'function') setNtpJiv(!!s.search.jivDefault); // eslint-disable-line no-undef
    applyTheme(s.themeName || s.theme);
    renderBar();
    refreshShortcuts();
  }
  function applyTheme(name) { document.body.classList.toggle('dark', name === 'dark' || name === 'hud'); document.body.classList.toggle('hud', name === 'hud'); }
  aib.on('theme', applyTheme);
  aib.on('browser:settings', applySettings);
  // v0.10 Tor windows: badge with bootstrap progress, New identity
  function paintTor(st) {
    if (!st) return; const b = $('#tor-badge'); const p = Math.max(0, Math.min(100, Number(st.progress) || 0));
    b.classList.toggle('connecting', st.state === 'connecting'); b.classList.toggle('error', st.state === 'error');
    $('#tor-pct').textContent = st.state === 'ready' ? '' : st.state === 'error' ? '· not connected' : `· Connecting… ${p}%`;
    b.title = st.state === 'ready' ? 'Connected to Tor – open status' : st.state === 'error' ? (st.summary || 'Tor is not connected') : `Connecting to Tor… ${p}%`;
  }
  aib.on('tor:status', paintTor);
  $('#tor-badge').addEventListener('click', () => aib.invoke('tabs:new', 'jiv://tor').catch(() => {}));
  $('#btn-newid').addEventListener('click', () => aib.invoke('tor:newIdentity').catch(() => {}));
  aib.invoke('tor:status').then((st) => { if (st && st.tor) paintTor(st); }).catch(() => {});
  let fs = { html: false, window: false };
  aib.on('fullscreen', (p) => { fs = { ...fs, ...(p || {}) }; document.body.classList.toggle('fullscreen', !!(fs.html || fs.window)); setTimeout(() => window.dispatchEvent(new Event('resize')), 50); });
  aib.on('menu:route', ({ route, arg } = {}) => {
    const simple = { fill: () => $('#btn-fill').click(), profile: () => $('#btn-profile').click() };
    const fn = simple[route] || ROUTES[route]; if (fn) fn(arg);
  });
  aib.on('zoom:changed', () => { /* tab update carries the factor */ });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#findbar').hidden && document.activeElement !== addr) closeFind();
  });

  window.jivChrome = { renderTabs, editGroup };
  // initial state
  inv('browser:get').then(applySettings);
  loadTree();
  inv('downloads:list').then((l) => { if (Array.isArray(l) && l.length) { B.dl.any = true; dlButton(); } });
  inv('tabs:list').then((l) => { if (Array.isArray(l)) { state.tabs = l; renderTabs(l); } });
})();
