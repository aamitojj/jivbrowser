'use strict';
/**
 * jiv:// internal pages (settings, history, bookmarks, downloads, warning, reader).
 *  - served from src/renderer/internal with a strict CSP (no inline script, no network)
 *  - web pages can never navigate to, open or frame jiv:// (checked in main + frame-ancestors 'none')
 *  - each page may only call the IPC channels it needs (per-page allow-list), and only from
 *    its top frame; the Jiv Agent refuses to scan or act on jiv:// pages
 */
const fs = require('fs');
const path = require('path');
const { ipcMain } = require('electron');

const DIR = path.join(__dirname, '..', 'renderer', 'internal');
const THEME_DIR = path.join(__dirname, '..', 'renderer', 'theme'); // v0.13 HUD theme: hud-internal.css + local OFL fonts
let themeOf = () => 'light';
/** main.js tells us the live theme; jiv://<page>/hud.css is the HUD stylesheet in the HUD theme and empty otherwise. */
function setThemeGetter(fn) { if (typeof fn === 'function') themeOf = fn; }
const PAGES = ['settings', 'history', 'bookmarks', 'downloads', 'warning', 'reader', 'itr', 'search', 'tor'];
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: https: http:; font-src 'self'; connect-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

const ALLOW = {
  settings: [/^control:(status|start|stop|documents|pickDocuments|clearDocuments)$/, /^usage:status$/, /^(settings|search|passwords|sites|clear|importer|bookmarks|history|extensions|browser|downloads|adblock|shield|sleep|default|theme|startup|autofill|spell|incognito|google|pwimport):/, /^itr:(status|setAutoCheck|checkUpdates)$/, /^jivsearch:(config|setConfig|setKey|clearHistory|clearCache)$/, /^tor:(config|setConfig|open)$/, /^tabs:open$/, /^jiv:openAiSettings$/],
  history: [/^history:/, /^tabs:open$/, /^bookmarks:toggle$/],
  bookmarks: [/^bookmarks:/, /^tabs:open$/],
  downloads: [/^downloads:/],
  warning: [/^warning:/],
  reader: [/^reader:/, /^tabs:open$/],
  // Jiv ITR page: everything except itr:fill (filling acts on the active web tab and is started from the side panel only)
  // Jiv Search page: search jobs, opening a result in this tab, private history (no settings or keys from here)
  search: [/^jivsearch:(start|poll|cancel|open|config|history)$/],
  tor: [/^tor:(status|circuit|newIdentity|open|config|setConfig)$/],
  itr: [/^itr:(status|schema|get|save|clear|compute|checkUpdates|setAutoCheck)$/, /^tabs:open$/],
};

function pageOf(url) { try { const u = new URL(url); return u.protocol === 'jiv:' && PAGES.includes(u.hostname) ? u.hostname : null; } catch { return null; } }
function isJiv(url) { return /^jiv:/i.test(String(url || '')); }

function respond(file) {
  const ext = path.extname(file);
  return new Response(fs.readFileSync(file), { status: 200, headers: { 'content-type': TYPES[ext] || 'application/octet-stream', 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
}

/** Serve jiv:// in a session. */
function registerProtocol(ses) {
  if (ses.protocol.isProtocolHandled && ses.protocol.isProtocolHandled('jiv')) return;
  ses.protocol.handle('jiv', (req) => {
    try {
      const u = new URL(req.url);
      const host = u.hostname;
      if (!PAGES.includes(host)) return new Response('Not found', { status: 404 });
      const name = path.basename(decodeURIComponent(u.pathname || '/'));
      let file;
      if (name === 'hud.css') { let css = ''; try { const t = themeOf(); if (t === 'hud' || t === 'hud-tor') css = fs.readFileSync(path.join(THEME_DIR, 'hud-internal.css'), 'utf8') + (t === 'hud-tor' ? '\n:root { --hud-acc: #b07cf0; --hud-acc-2: #d2b0ff; --hud-glow: rgba(176, 124, 240, .45); --hud-acc-bg: rgba(176, 124, 240, .14); }\n' : ''); } catch { css = ''; } return new Response(css, { status: 200, headers: { 'content-type': TYPES['.css'], 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } }); }
      if (/^[\w.-]+\.woff2$/.test(name)) { const f = path.join(THEME_DIR, 'fonts', name); if (!f.startsWith(path.join(THEME_DIR, 'fonts') + path.sep) || !fs.existsSync(f)) return new Response('Not found', { status: 404 }); return respond(f); }
      if (!name || !path.extname(name)) file = path.join(DIR, host + '.html');
      else if (/^[\w.-]+\.(js|css|svg|png)$/.test(name)) file = path.join(DIR, name);
      else return new Response('Not found', { status: 404 });
      if (!file.startsWith(DIR + path.sep) || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
      return respond(file);
    } catch { return new Response('Bad request', { status: 400 }); }
  });
}

/**
 * Route jivInternal.invoke() calls. `isTab(wc)` must say whether the sender is one of our tabs.
 * `handlers` maps channel -> fn(args, {wc, page}).
 */
function registerRouter({ isTab, handlers }) {
  ipcMain.handle('jiv:internal', async (e, ch, args) => {
    const wc = e.sender;
    if (!isTab(wc)) throw new Error('forbidden');
    if (!e.senderFrame || e.senderFrame !== wc.mainFrame) throw new Error('forbidden (frame)');
    const page = pageOf(e.senderFrame.url);
    if (!page) throw new Error('forbidden (origin)');
    ch = String(ch || '');
    if (!(ALLOW[page] || []).some((re) => re.test(ch))) throw new Error(`channel ${ch} not allowed on jiv://${page}`);
    const fn = handlers[ch];
    if (!fn) throw new Error('unknown channel ' + ch);
    return fn(args === undefined ? {} : args, { wc, page });
  });
}

module.exports = { registerProtocol, registerRouter, pageOf, isJiv, PAGES, CSP, ALLOW, setThemeGetter };
