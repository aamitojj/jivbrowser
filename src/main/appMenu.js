'use strict';
/**
 * The "⋮" app menu: the template (same entries as before) and a serialisable model for the themed HTML popover.
 * No electron import here, so it is unit-testable. The native Menu (menus.js appMenu) is built from the same template.
 */
/** Chrome's "⋮" menu. */
function appMenuTemplate(A, st) {
  const z = Math.round((st.zoom || 1) * 100);
  return [
    { label: 'New tab', accelerator: 'Ctrl+T', click: A.newTab },
    { label: 'New Incognito window', accelerator: 'Ctrl+Shift+N', click: A.newIncognito },
    { label: 'New Tor window', accelerator: 'Ctrl+Alt+N', click: () => A.newTor() },
    ...(st.tor ? [{ label: 'New identity (Tor)', click: () => A.torNewIdentity() }] : []),
    { type: 'separator' },
    st.googleSignedIn
      ? { label: 'Google account', submenu: [{ label: 'Signed in to Google', enabled: false }, { label: 'Google account settings', click: () => A.openPage('settings', '#google') }] }
      : { label: 'Sign in with Google…', click: () => (A.signInGoogle ? A.signInGoogle() : A.openPage('settings', '#google')) },
    { label: 'Passwords and autofill', submenu: [{ label: 'Password manager', click: () => A.openPage('settings', '#passwords') }, { label: 'Import passwords…', click: () => A.openPage('settings', '#pwimport') }, { label: 'Addresses and more', click: () => A.openPage('settings', '#autofill') }] },
    { label: 'History', submenu: [{ label: 'History', accelerator: 'Ctrl+H', click: () => A.openPage('history') }, { label: 'Reopen closed tab', accelerator: 'Ctrl+Shift+T', enabled: !!st.canReopen, click: A.reopenClosed }, { type: 'separator' },
      ...(st.recentlyClosed || []).slice(0, 8).map((c) => ({ label: (c.title || c.url).slice(0, 60), click: () => A.reopenClosed(c.index) }))] },
    { label: 'Downloads', accelerator: 'Ctrl+J', click: () => A.openPage('downloads') },
    { label: 'Bookmarks and lists', submenu: [{ label: 'Bookmark this tab…', accelerator: 'Ctrl+D', click: A.bookmarkPage }, { label: 'Bookmark all tabs…', click: A.bookmarkAll }, { label: st.bookmarksBar ? 'Hide bookmarks bar' : 'Show bookmarks bar', accelerator: 'Ctrl+Shift+B', click: A.toggleBookmarksBar }, { label: 'Bookmark manager', accelerator: 'Ctrl+Shift+O', click: () => A.openPage('bookmarks') }, { type: 'separator' }, { label: 'Import bookmarks and settings…', click: () => A.openPage('settings', '#import') }] },
    { label: 'Extensions', visible: !st.incognito, submenu: [{ label: 'Manage extensions', click: () => A.openPage('settings', '#extensions') }, ...(st.extensions || []).map((e) => ({ label: e.name, enabled: false }))] },
    { label: 'Delete browsing data…', accelerator: 'Ctrl+Shift+Del', click: () => A.openPage('settings', '#clear') },
    { type: 'separator' },
    { label: `Zoom  ${z} %`, submenu: [{ label: 'Zoom in', accelerator: 'Ctrl+Plus', click: A.zoomIn }, { label: 'Zoom out', accelerator: 'Ctrl+-', click: A.zoomOut }, { label: 'Reset to 100 %', accelerator: 'Ctrl+0', click: A.zoomReset }, { type: 'separator' }, { label: 'Full screen', accelerator: 'F11', click: A.fullscreen }] },
    { type: 'separator' },
    { label: 'Print…', accelerator: 'Ctrl+P', click: A.print },
    { label: 'Save page as PDF…', click: A.savePdf },
    { label: 'Find and edit', submenu: [{ label: 'Find…', accelerator: 'Ctrl+F', click: A.find }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }] },
    { label: 'Reader mode', enabled: !!st.http, click: A.reader },
    { label: 'Cast, save and share', submenu: [{ label: 'Save page as…', accelerator: 'Ctrl+S', click: A.savePage }, { label: 'Copy link', click: A.copyLink }] },
    { label: 'More tools', submenu: [{ label: 'Search tabs', accelerator: 'Ctrl+Shift+A', click: A.tabSearch }, { label: 'View page source', accelerator: 'Ctrl+U', click: A.viewSource }, { label: 'Developer tools', accelerator: 'F12', click: A.devtools }, { label: 'Hard reload', accelerator: 'Ctrl+Shift+R', click: A.hardReload }] },
    { type: 'separator' },
    { label: 'Jiv AI', submenu: [
      { label: 'Fill this form', click: () => A.jiv('fill') }, { label: 'Ask Jiv (chat)', click: () => A.jiv('chat') }, { label: 'Jiv Agent', click: () => A.jiv('agent') },
      { label: 'My profile', click: () => A.jiv('profile') }, { label: 'Documents checklist', click: () => A.jiv('checklist') }, { label: 'US & Canada visas', click: () => A.jiv('usca') },
      { label: 'Capture & analyse page', click: () => A.jiv('capture') }, { label: 'Slot finder', click: () => A.jiv('slots') }, { label: 'AI providers & Jiv settings', click: () => A.jiv('settings') },
    ] },
    { label: 'Help', submenu: [{ label: 'About Jiv Browser', click: A.about }, { label: 'Keyboard shortcuts', click: () => A.openPage('settings', '#shortcuts') }, { label: 'Mouse gestures', click: () => A.openPage('settings', '#gestures') }] },
    { label: 'Settings', click: () => A.openPage('settings') },
    { label: 'Exit', click: A.quit },
  ];
}

const ROLE_LABEL = { cut: 'Cut', copy: 'Copy', paste: 'Paste' };
/**
 * Template → { items, run(id) }. items are plain JSON for the popover renderer:
 *   { id, label, accel, enabled, checked, children?: [...] } | { sep: true }
 * Handlers never leave the main process: the popover sends back only an id and run(id) calls the click (once, if enabled).
 */
function appMenuModel(A, st) {
  const handlers = new Map(); let seq = 0;
  const conv = (list) => {
    const out = [];
    for (const it of list || []) {
      if (!it || it.visible === false) continue;
      if (it.type === 'separator') { if (out.length && !out[out.length - 1].sep) out.push({ sep: true }); continue; }
      const label = String(it.label || ROLE_LABEL[it.role] || '').trim(); if (!label) continue;
      const o = { id: String(++seq), label, accel: it.accelerator ? String(it.accelerator).replace(/CmdOrCtrl/g, 'Ctrl') : '', enabled: it.enabled !== false };
      if (it.type === 'checkbox' || it.type === 'radio') o.checked = !!it.checked;
      if (Array.isArray(it.submenu)) { o.children = conv(it.submenu); if (!o.children.length) continue; }
      else if (!o.enabled) { /* disabled: shown, never runnable */ }
      else if (typeof it.click === 'function') handlers.set(o.id, it.click);
      else if (it.role && ROLE_LABEL[it.role]) handlers.set(o.id, () => (A.editRole ? A.editRole(it.role) : undefined));
      out.push(o);
    }
    while (out.length && out[out.length - 1].sep) out.pop();
    return out;
  };
  const items = conv(appMenuTemplate(A, st));
  return { items, run: (id) => { const fn = handlers.get(String(id)); if (!fn) return false; fn(); return true; } };
}

module.exports = { appMenuTemplate, appMenuModel };
