'use strict';
/**
 * Settings → Google account (main process).
 *  - "Sign in with Google" opens Google's own sign-in page in a normal tab of the default (persistent) session.
 *  - Signed-in status = SAPISID / SID cookie PRESENT for google.com. Only cookie names are looked at, never values.
 *  - "Sign out of Google" removes google.com and youtube.com cookies (after the user confirms in the page).
 *  - Google's "This browser or app may not be secure" page is detected and explained with a Jiv banner.
 * Jiv never types into Google's sign-in page, never solves captchas or skips 2-step verification, and the Jiv Agent
 * is not allowed on accounts.google.com (guard.js + scan()).
 */
const g = require('../shared/googleAccount');
const uaHints = require('../shared/uaHints');

function createGoogleAccount({ getSession, createTab, send, app, incognito = false }) {
  async function googleCookieNames() {
    const ses = getSession();
    const list = await ses.cookies.get({ domain: 'google.com' });
    return list.map((c) => c.name); // names only
  }
  async function status() {
    let signedIn = false;
    try { signedIn = g.signedInFromNames(await googleCookieNames()); } catch { signedIn = false; }
    return { signedIn, incognito, signInUrl: g.SIGNIN_URL };
  }
  function openSignIn() {
    const t = createTab(g.SIGNIN_URL);
    return { ok: true, tabId: t && t.id };
  }
  /** Remove every cookie for google.com / youtube.com and their subdomains. */
  async function signOut() {
    const ses = getSession();
    const all = await ses.cookies.get({});
    let n = 0;
    for (const c of all) {
      if (!g.isSignOutDomain(c.domain)) continue;
      try { await ses.cookies.remove(g.cookieUrl(c), c.name); n++; } catch { /* ignore */ }
    }
    try { await ses.cookies.flushStore(); } catch { /* ignore */ }
    return { ok: true, removed: n, ...(await status()) };
  }
  /**
   * "Try again" after Google's block page: Google stores the rejection in accounts.google.com cookies, which makes every
   * retry fail instantly. Only those accounts.google.com cookies are cleared (you were not signed in on this page anyway).
   */
  async function retry() {
    const ses = getSession();
    const list = await ses.cookies.get({ domain: 'accounts.google.com' });
    for (const c of list) { if (String(c.domain).replace(/^\./, '') !== 'accounts.google.com') continue; try { await ses.cookies.remove(g.cookieUrl(c), c.name); } catch { /* ignore */ } }
    return openSignIn();
  }
  /** What Google's sign-in checks can see, for Settings (no secrets). */
  function checks(policy) {
    const ses = getSession();
    const ua = ses.getUserAgent();
    const problems = uaHints.uaProblems(ua, process.versions.chrome);
    const remoteDebugging = !!(app && (app.commandLine.hasSwitch('remote-debugging-port') || app.commandLine.hasSwitch('remote-debugging-pipe')));
    const automation = !!(app && app.commandLine.hasSwitch('enable-automation'));
    const hints = policy && policy.hintsFor ? policy.hintsFor('https://accounts.google.com/', new Set(['sec-ch-ua-full-version-list'])) : null;
    return { userAgent: ua, chromium: process.versions.chrome, uaOk: !problems.length, problems, clientHints: hints, remoteDebugging, automation, javascript: true, thirdPartyCookiesForGoogleSignIn: true };
  }

  /** Called from the tab's did-navigate / did-stop-loading. */
  async function inspectTab(t) {
    const wc = t && t.view && t.view.webContents; if (!wc || wc.isDestroyed()) return false;
    const url = wc.getURL();
    if (g.hostOf(url) !== 'accounts.google.com') return false;
    let blocked = g.isBlockPage(url);
    if (!blocked) {
      // read the visible text in an isolated world (the page cannot fake it via JS overrides); used only for this check
      try { const txt = await wc.executeJavaScriptInIsolatedWorld(1009, [{ code: 'String(document.body ? document.body.innerText : "").slice(0, 4000)' }]); blocked = g.isBlockPage(url, txt); } catch { blocked = false; }
    }
    if (blocked && !t.googleBlockShown) {
      t.googleBlockShown = true;
      send('infobar', { tabId: t.id, kind: 'googleblock', title: g.BANNER.title, text: g.BANNER.text });
    }
    return blocked;
  }

  return { status, openSignIn, signOut, retry, checks, inspectTab, SIGNIN_URL: g.SIGNIN_URL, PASSKEY_HELP_URL: g.PASSKEY_HELP_URL };
}

module.exports = { createGoogleAccount };
