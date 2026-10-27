'use strict';
/**
 * "Sign in with Google" helpers (pure, unit-tested).
 * Jiv opens Google's own sign-in page in a normal tab. It never types into it, never reads cookie values,
 * and the Jiv Agent may not read or act on Google's sign-in host at all.
 */
const SIGNIN_URL = 'https://accounts.google.com/ServiceLogin?continue=https://myaccount.google.com';
const PASSKEY_HELP_URL = 'https://support.google.com/accounts/answer/13548313';
// Hosts the Jiv Agent can never open, read, fill, click or screenshot.
const NO_ACT_HOSTS = ['accounts.google.com'];
// Google sign-in infrastructure: third-party cookies stay allowed here even when "Block third-party cookies" is on.
const AUTH_COOKIE_HOSTS = ['accounts.google.com'];
const SIGNED_IN_COOKIES = ['SAPISID', 'SID', '__Secure-1PSID', '__Secure-3PSID'];
const SIGN_OUT_DOMAINS = ['google.com', 'youtube.com'];

function hostOf(u) { try { return new URL(String(u)).hostname.toLowerCase().replace(/\.$/, ''); } catch { return ''; } }
const under = (h, d) => h === d || h.endsWith('.' + d);

function isNoActHost(url) { const h = hostOf(url); return !!h && NO_ACT_HOSTS.some((d) => under(h, d)); }
function isAuthCookieHost(url) { const h = hostOf(url); return !!h && AUTH_COOKIE_HOSTS.some((d) => h === d); }

const BLOCK_TEXT = /(this browser or app may not be secure|couldn['’]t sign you in|could not sign you in)/i;
/** Google's "Couldn't sign you in / This browser or app may not be secure" page, by URL or by its text. */
function isBlockPage(url, text = '') {
  const h = hostOf(url);
  if (h !== 'accounts.google.com') return false;
  let path = ''; try { path = new URL(url).pathname; } catch { path = ''; }
  if (/\/signin\/rejected/i.test(path) || /[?&]rrk=46\b/.test(url)) return true;
  return BLOCK_TEXT.test(String(text || '').slice(0, 20000));
}

/** Signed in = SAPISID or SID cookie present for google.com. Takes cookie NAMES only (never values). */
function signedInFromNames(names) {
  const s = new Set((names || []).map(String));
  return s.has('SAPISID') || s.has('SID');
}

/** Cookie domain belongs to google.com / youtube.com (and their subdomains), e.g. ".google.com", "accounts.google.com". */
function isSignOutDomain(cookieDomain) {
  const h = String(cookieDomain || '').toLowerCase().replace(/^\./, '');
  return SIGN_OUT_DOMAINS.some((d) => under(h, d));
}
/** URL to pass to session.cookies.remove() for a cookie. */
function cookieUrl(c) { return `${c.secure ? 'https' : 'http'}://${String(c.domain || '').replace(/^\./, '')}${c.path || '/'}`; }

const BANNER = {
  title: 'Google didn’t let this sign-in finish',
  text: 'Google showed “This browser or app may not be secure”. Google sometimes blocks sign-in from browsers that are not Chrome, Edge, Firefox or Safari, especially browsers built on embedded frameworks like Jiv. Nothing is wrong with your account and Jiv did not see your password.',
  options: ['Try again', 'Sign in with a passkey', 'Use “Sign in with Google” on individual sites'],
};

module.exports = { SIGNIN_URL, PASSKEY_HELP_URL, NO_ACT_HOSTS, AUTH_COOKIE_HOSTS, SIGNED_IN_COOKIES, SIGN_OUT_DOMAINS, hostOf, isNoActHost, isAuthCookieHost, isBlockPage, signedInFromNames, isSignOutDomain, cookieUrl, BANNER };
