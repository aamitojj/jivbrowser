'use strict';
/**
 * Keyboard shortcut catalogue for Settings › Keyboard shortcuts.
 * Display / search / conflict helpers only — actual bindings live in menus.js
 * (Electron accelerators) and a few before-input-event handlers in main.
 * Remapping is intentionally not supported yet (see sanitizeCustom).
 */

const IS_MAC = false; // Windows-first product; Settings shows Ctrl. macOS would use ⌘.

/** [action label, binding hint(s), optional tags for search] */
const CATALOG = [
  ['New tab', 'Ctrl+T', ['tab']],
  ['New Incognito window', 'Ctrl+Shift+N', ['incognito', 'private']],
  ['New Tor window', 'Ctrl+Alt+N', ['tor', 'onion', 'private', 'anonymous']],
  ['New window', 'Ctrl+N (opens a new tab — Jiv uses one window)', ['window']],
  ['Reopen closed tab', 'Ctrl+Shift+T', ['tab', 'undo']],
  ['Close tab', 'Ctrl+W / Ctrl+F4', ['tab', 'close']],
  ['Next / previous tab', 'Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PgDn / Ctrl+PgUp', ['tab']],
  ['Go to tab 1–8 / last tab', 'Ctrl+1 … Ctrl+8 / Ctrl+9', ['tab']],
  ['Search tabs', 'Ctrl+Shift+A', ['tab', 'search']],
  ['Focus address bar', 'Ctrl+L / Alt+D / F6', ['omnibox', 'url']],
  ['Show / hide Jiv panel', 'Alt+J', ['jiv', 'chat', 'panel', 'bot', 'sidebar']],
  ['Search with default engine', 'Ctrl+K / Ctrl+E', ['search']],
  ['Back / forward', 'Alt+Left / Alt+Right · mouse buttons 4 / 5', ['navigate', 'mouse']],
  ['Home page', 'Alt+Home', ['home']],
  ['Reload / hard reload', 'F5, Ctrl+R / Ctrl+Shift+R, Shift+F5', ['reload']],
  ['Find in page / next / previous', 'Ctrl+F / F3, Ctrl+G / Shift+F3, Ctrl+Shift+G', ['find']],
  ['Zoom in / out / reset', 'Ctrl+= / Ctrl+- / Ctrl+0 · also Ctrl and numpad +/−/0 · Ctrl+mouse wheel', ['zoom', 'keypad', 'numpad', 'wheel']],
  ['Full screen', 'F11', ['fullscreen']],
  ['Print', 'Ctrl+P', ['print']],
  ['Save page', 'Ctrl+S', ['save']],
  ['Open file', 'Ctrl+O', ['open']],
  ['View source', 'Ctrl+U', ['source']],
  ['Developer tools', 'F12 / Ctrl+Shift+I / Ctrl+Shift+J', ['devtools']],
  ['Bookmark this tab / all tabs', 'Ctrl+D / Ctrl+Shift+D', ['bookmark']],
  ['Show bookmarks bar', 'Ctrl+Shift+B', ['bookmark']],
  ['Bookmark manager', 'Ctrl+Shift+O', ['bookmark']],
  ['History', 'Ctrl+H', ['history']],
  ['Downloads', 'Ctrl+J', ['downloads']],
  ['Clear browsing data', 'Ctrl+Shift+Delete', ['clear', 'privacy']],
  ['Settings', 'Ctrl+,', ['settings']],
  ['Jiv Trade', 'Ctrl+Shift+Y', ['trading']],
];

function platformHint(binding) {
  if (!IS_MAC) return binding;
  return String(binding).replace(/Ctrl\+/g, '⌘').replace(/Alt\+/g, '⌥');
}

function list({ q = '' } = {}) {
  const s = String(q || '').trim().toLowerCase();
  return CATALOG
    .map(([action, keys, tags]) => ({ action, keys: platformHint(keys), tags: tags || [] }))
    .filter((row) => {
      if (!s) return true;
      const hay = `${row.action} ${row.keys} ${(row.tags || []).join(' ')}`.toLowerCase();
      return hay.includes(s);
    });
}

/** Normalise a user-entered accelerator for future remapping (not wired yet). */
function normalizeAccel(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 40) return null;
  const parts = s.split('+').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const mods = new Set();
  let key = null;
  for (const p of parts) {
    const low = p.toLowerCase();
    if (low === 'ctrl' || low === 'control' || low === 'cmdorctrl' || low === 'cmd' || low === 'command' || low === 'meta') mods.add('Ctrl');
    else if (low === 'alt' || low === 'option') mods.add('Alt');
    else if (low === 'shift') mods.add('Shift');
    else if (key) return null; // only one non-modifier
    else key = p.length === 1 ? p.toUpperCase() : p;
  }
  if (!key) return null;
  // Never steal plain letter keys without a modifier
  if (!mods.size && /^[A-Z0-9]$/i.test(key)) return null;
  const order = ['Ctrl', 'Alt', 'Shift'];
  return [...order.filter((m) => mods.has(m)), key].join('+');
}

/** Detect duplicate accelerators in a custom map { actionId: accel }. */
function findConflicts(customMap) {
  const byAccel = new Map();
  const conflicts = [];
  for (const [id, accel] of Object.entries(customMap || {})) {
    const n = normalizeAccel(accel);
    if (!n) continue;
    const k = n.toLowerCase();
    if (byAccel.has(k)) conflicts.push({ accel: n, actions: [byAccel.get(k), id] });
    else byAccel.set(k, id);
  }
  return conflicts;
}

/** Remapping is not enabled; always return empty / defaults. */
function sanitizeCustom() {
  return {};
}

module.exports = {
  CATALOG, list, platformHint, normalizeAccel, findConflicts, sanitizeCustom,
};
