'use strict';
/**
 * Native menus (they float above web content): the hidden application menu that carries the
 * Chrome keyboard shortcuts, the "⋮" app menu, the tab context menu and the page context menu.
 */
const { Menu, clipboard } = require('electron');

function appShortcuts(A) {
  const tabKeys = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ label: `Tab ${n}`, accelerator: `CmdOrCtrl+${n}`, click: () => A.selectTab(n - 1) }));
  return Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'New tab', accelerator: 'CmdOrCtrl+T', click: A.newTab },
      { label: 'New window', accelerator: 'CmdOrCtrl+N', click: A.newWindow },
      { label: 'New Incognito window', accelerator: 'CmdOrCtrl+Shift+N', click: A.newIncognito },
      { label: 'New Tor window', accelerator: 'CmdOrCtrl+Alt+N', click: () => A.newTor() },
      { label: 'Reopen closed tab', accelerator: 'CmdOrCtrl+Shift+T', click: A.reopenClosed },
      { label: 'Close tab', accelerator: 'CmdOrCtrl+W', click: A.closeTab },
      { label: 'Close tab ', accelerator: 'CmdOrCtrl+F4', click: A.closeTab, visible: false },
      { label: 'Close window', accelerator: 'CmdOrCtrl+Shift+W', click: A.closeWindow },
      { type: 'separator' },
      { label: 'Open file…', accelerator: 'CmdOrCtrl+O', click: A.openFile },
      { label: 'Save page as…', accelerator: 'CmdOrCtrl+S', click: A.savePage },
      { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: A.print },
      { type: 'separator' }, { role: 'quit' },
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle', accelerator: 'CmdOrCtrl+Shift+V' }, { role: 'selectAll' },
      { type: 'separator' },
      { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: A.find },
      { label: 'Find next', accelerator: 'F3', click: A.findNext }, { label: 'Find next ', accelerator: 'CmdOrCtrl+G', click: A.findNext, visible: false },
      { label: 'Find previous', accelerator: 'Shift+F3', click: A.findPrev }, { label: 'Find previous ', accelerator: 'CmdOrCtrl+Shift+G', click: A.findPrev, visible: false },
    ] },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: A.reload }, { label: 'Reload ', accelerator: 'F5', click: A.reload, visible: false },
      { label: 'Hard reload', accelerator: 'CmdOrCtrl+Shift+R', click: A.hardReload }, { label: 'Hard reload ', accelerator: 'CmdOrCtrl+F5', click: A.hardReload, visible: false }, { label: 'Hard reload  ', accelerator: 'Shift+F5', click: A.hardReload, visible: false },
      { label: 'Stop', click: A.stop },
      { label: 'Show / hide Jiv panel', accelerator: 'Alt+J', click: () => A.toggleDock && A.toggleDock() },
      { type: 'separator' },
      { label: 'Zoom in', accelerator: 'CmdOrCtrl+=', click: A.zoomIn }, { label: 'Zoom in ', accelerator: 'CmdOrCtrl+Plus', click: A.zoomIn, visible: false }, { label: 'Zoom in  ', accelerator: 'CmdOrCtrl+numadd', click: A.zoomIn, visible: false },
      { label: 'Zoom out', accelerator: 'CmdOrCtrl+-', click: A.zoomOut }, { label: 'Zoom out ', accelerator: 'CmdOrCtrl+numsub', click: A.zoomOut, visible: false },
      { label: 'Actual size', accelerator: 'CmdOrCtrl+0', click: A.zoomReset }, { label: 'Actual size ', accelerator: 'CmdOrCtrl+num0', click: A.zoomReset, visible: false },
      { label: 'Full screen', accelerator: 'F11', click: A.fullscreen },
      { type: 'separator' },
      { label: 'Show bookmarks bar', accelerator: 'CmdOrCtrl+Shift+B', click: A.toggleBookmarksBar },
      { label: 'Reader mode', click: A.reader },
      { label: 'View page source', accelerator: 'CmdOrCtrl+U', click: A.viewSource },
      { label: 'Developer tools', accelerator: 'F12', click: A.devtools }, { label: 'Developer tools ', accelerator: 'CmdOrCtrl+Shift+I', click: A.devtools, visible: false }, { label: 'Console', accelerator: 'CmdOrCtrl+Shift+J', click: A.devtools, visible: false },
      { role: 'toggleDevTools', label: 'Jiv UI developer tools', accelerator: 'CmdOrCtrl+Alt+Shift+I' },
    ] },
    { label: 'Go', submenu: [
      { label: 'Back', accelerator: 'Alt+Left', click: A.back }, { label: 'Forward', accelerator: 'Alt+Right', click: A.forward }, { label: 'Home', accelerator: 'Alt+Home', click: A.home },
      { label: 'Focus address bar', accelerator: 'CmdOrCtrl+L', click: A.focusOmnibox }, { label: 'Focus address bar ', accelerator: 'Alt+D', click: A.focusOmnibox, visible: false }, { label: 'Focus address bar  ', accelerator: 'F6', click: A.focusOmnibox, visible: false },
      { label: 'Search', accelerator: 'CmdOrCtrl+K', click: A.focusSearch }, { label: 'Search ', accelerator: 'CmdOrCtrl+E', click: A.focusSearch, visible: false },
      { type: 'separator' },
      { label: 'Next tab', accelerator: 'CmdOrCtrl+Tab', click: A.nextTab }, { label: 'Next tab ', accelerator: 'CmdOrCtrl+PageDown', click: A.nextTab, visible: false },
      { label: 'Previous tab', accelerator: 'CmdOrCtrl+Shift+Tab', click: A.prevTab }, { label: 'Previous tab ', accelerator: 'CmdOrCtrl+PageUp', click: A.prevTab, visible: false },
      ...tabKeys, { label: 'Last tab', accelerator: 'CmdOrCtrl+9', click: A.lastTab },
      { label: 'Search tabs', accelerator: 'CmdOrCtrl+Shift+A', click: A.tabSearch },
    ] },
    { label: 'Bookmarks', submenu: [
      { label: 'Bookmark this tab', accelerator: 'CmdOrCtrl+D', click: A.bookmarkPage },
      { label: 'Bookmark all tabs', accelerator: 'CmdOrCtrl+Shift+D', click: A.bookmarkAll },
      { label: 'Bookmark manager', accelerator: 'CmdOrCtrl+Shift+O', click: () => A.openPage('bookmarks') },
    ] },
    { label: 'Tools', submenu: [
      { label: 'History', accelerator: 'CmdOrCtrl+H', click: () => A.openPage('history') },
      { label: 'Downloads', accelerator: 'CmdOrCtrl+J', click: () => A.openPage('downloads') },
      { label: 'Clear browsing data…', accelerator: 'CmdOrCtrl+Shift+Delete', click: () => A.openPage('settings', '#clear') },
      { label: 'Jiv Trade (Zerodha)', accelerator: 'CmdOrCtrl+Shift+Y', click: () => A.jiv('trading') },
      { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => A.openPage('settings') },
    ] },
    { label: 'Help', submenu: [{ label: 'About Jiv Browser', click: A.about }, { label: 'Keyboard shortcuts', click: () => A.openPage('settings', '#shortcuts') }, { label: 'Mouse gestures', click: () => A.openPage('settings', '#gestures') }] },
  ]);
}

/** Chrome's "⋮" menu. */
function appMenu(A, st) {
  const z = Math.round((st.zoom || 1) * 100);
  return Menu.buildFromTemplate([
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
  ]);
}

const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
function tabMenu(A, t, st) {
  return Menu.buildFromTemplate([
    { label: 'New tab to the right', click: () => A.newTabRight(t.id) },
    { label: t.groupId ? 'Remove from group' : 'Add tab to new group', click: () => (t.groupId ? A.ungroup(t.id) : A.newGroup(t.id)) },
    ...(st.groups && st.groups.length ? [{ label: 'Add tab to group', submenu: st.groups.map((g) => ({ label: g.title || `(${g.color})`, click: () => A.addToGroup(t.id, g.id) })) }] : []),
    { type: 'separator' },
    { label: 'Reload', click: () => A.reloadTab(t.id) },
    { label: 'Duplicate', click: () => A.duplicate(t.id) },
    { label: t.pinned ? 'Unpin' : 'Pin', click: () => A.pin(t.id, !t.pinned) },
    { label: t.muted ? 'Unmute site' : 'Mute site', click: () => A.mute(t.id, !t.muted) },
    { type: 'separator' },
    { label: 'Close', accelerator: 'Ctrl+W', click: () => A.closeTabId(t.id) },
    { label: 'Close other tabs', click: () => A.closeOthers(t.id) },
    { label: 'Close tabs to the right', click: () => A.closeRight(t.id) },
    { type: 'separator' },
    { label: 'Reopen closed tab', accelerator: 'Ctrl+Shift+T', enabled: !!st.canReopen, click: A.reopenClosed },
    { label: 'Bookmark all tabs…', click: A.bookmarkAll },
  ]);
}
function groupMenu(A, g) {
  return Menu.buildFromTemplate([
    { label: 'Rename group…', click: () => A.renameGroup(g.id) },
    { label: 'Colour', submenu: GROUP_COLORS.map((c) => ({ label: c[0].toUpperCase() + c.slice(1), type: 'radio', checked: g.color === c, click: () => A.groupUpdate(g.id, { color: c }) })) },
    { label: g.collapsed ? 'Expand group' : 'Collapse group', click: () => A.groupUpdate(g.id, { collapsed: !g.collapsed }) },
    { label: 'New tab in group', click: () => A.newTabInGroup(g.id) },
    { type: 'separator' },
    { label: 'Ungroup', click: () => A.ungroupAll(g.id) },
    { label: 'Close group', click: () => A.closeGroup(g.id) },
  ]);
}

/** Right-click on a page. `params` from webContents 'context-menu'. */
function pageMenu(A, wc, p, st) {
  const items = [];
  const sep = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }); };
  if (p.misspelledWord) {
    for (const s of (p.dictionarySuggestions || []).slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    if (!(p.dictionarySuggestions || []).length) items.push({ label: 'No spelling suggestions', enabled: false });
    items.push({ label: 'Add to dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
    sep();
  }
  if (p.linkURL) {
    items.push({ label: 'Open link in new tab', click: () => A.openTab(p.linkURL, { background: true, opener: wc }) });
    if (!st.incognito) items.push({ label: 'Open link in Incognito window', click: () => A.newIncognito(p.linkURL) });
    if (!st.tor) items.push({ label: 'Open link in Tor window', click: () => A.newTor(p.linkURL) });
    items.push({ label: 'Save link as…', click: () => wc.downloadURL(p.linkURL) });
    items.push({ label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) });
    sep();
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push({ label: 'Open image in new tab', click: () => A.openTab(p.srcURL, { background: true }) });
    items.push({ label: 'Save image as…', click: () => wc.downloadURL(p.srcURL) });
    items.push({ label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) });
    items.push({ label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) });
    sep();
  }
  if ((p.mediaType === 'video' || p.mediaType === 'audio') && p.srcURL) {
    items.push({ label: `Save ${p.mediaType} as…`, click: () => wc.downloadURL(p.srcURL) }, { label: `Copy ${p.mediaType} address`, click: () => clipboard.writeText(p.srcURL) });
    sep();
  }
  if (p.isEditable) {
    items.push({ role: 'undo', enabled: p.editFlags.canUndo }, { role: 'redo', enabled: p.editFlags.canRedo }, { type: 'separator' },
      { role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy }, { role: 'paste', enabled: p.editFlags.canPaste },
      { label: 'Paste as plain text', enabled: p.editFlags.canPaste, click: () => wc.pasteAndMatchStyle() }, { role: 'selectAll' });
    sep();
  } else if (p.selectionText && p.selectionText.trim()) {
    const q = p.selectionText.trim().replace(/\s+/g, ' ');
    items.push({ role: 'copy' });
    items.push({ label: `Search ${st.engineName} for "${q.length > 30 ? q.slice(0, 30) + '…' : q}"`, click: () => A.searchNewTab(q) });
    items.push({ label: 'Ask Jiv about this', click: () => A.jiv('chat', q) });
    sep();
  }
  if (!p.linkURL && !p.isEditable && !(p.selectionText || '').trim() && p.mediaType === 'none') {
    items.push({ label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', click: () => wc.reload() }, { type: 'separator' },
      { label: 'Save as…', click: A.savePage }, { label: 'Print…', click: A.print }, { label: 'Reader mode', enabled: /^https?:/.test(wc.getURL()), click: A.reader },
      { label: 'Translate with Jiv', click: () => A.jiv('translate') });
    sep();
    items.push({ label: 'View page source', click: A.viewSource });
  }
  items.push({ label: '📈 Open Jiv Trade', click: () => A.jiv('trading') }, { type: 'separator' });
  items.push({ label: 'Inspect', click: () => { wc.inspectElement(p.x, p.y); if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: 'detach' }); } });
  return Menu.buildFromTemplate(items);
}

module.exports = { appShortcuts, appMenu, tabMenu, groupMenu, pageMenu, GROUP_COLORS };
