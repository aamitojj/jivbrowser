'use strict';
/**
 * "Open this page in Chrome/Edge": hands the current https URL to an installed Chrome or Edge (the user's own
 * browser, with their own cookies), falling back to the system default browser. Nothing else is passed along:
 * no cookies, no profile data. Used from the "This site thinks you might be a bot" banner.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

/** Candidate executables, most preferred first (pure: env + platform in, list out). */
function candidates(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
    return [
      ...roots.map((r) => ({ browser: 'Chrome', file: path.win32.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe') })),
      ...roots.map((r) => ({ browser: 'Edge', file: path.win32.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe') })),
    ];
  }
  if (platform === 'darwin') return [{ browser: 'Chrome', app: 'Google Chrome', file: '/Applications/Google Chrome.app' }, { browser: 'Edge', app: 'Microsoft Edge', file: '/Applications/Microsoft Edge.app' }];
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable'].map((f) => ({ browser: /edge/.test(f) ? 'Edge' : 'Chrome', file: f }));
}

/** Only plain https pages are handed over. */
function safeUrl(u) { try { const x = new URL(String(u)); return x.protocol === 'https:' && !x.username && !x.password ? x.href : null; } catch { return null; } }

async function openInChromeOrEdge(url, { shell, platform = process.platform, env = process.env, exists = fs.existsSync, run = spawn } = {}) {
  const u = safeUrl(url); if (!u) return { ok: false, error: 'Only https pages can be opened in another browser.' };
  for (const c of candidates(platform, env)) {
    if (!exists(c.file)) continue;
    try {
      const child = platform === 'darwin' ? run('open', ['-a', c.app, u], { detached: true, stdio: 'ignore' }) : run(c.file, [u], { detached: true, stdio: 'ignore' });
      if (child && child.unref) child.unref();
      return { ok: true, browser: c.browser };
    } catch { /* try the next one */ }
  }
  if (platform === 'win32' && shell) { try { await shell.openExternal('microsoft-edge:' + u); return { ok: true, browser: 'Edge' }; } catch { /* fall through */ } }
  if (shell) { try { await shell.openExternal(u); return { ok: true, browser: 'your default browser' }; } catch { /* ignore */ } }
  return { ok: false };
}

module.exports = { candidates, safeUrl, openInChromeOrEdge };
