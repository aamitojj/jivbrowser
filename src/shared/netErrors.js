'use strict';
/**
 * Plain-language explanations for main-frame load failures (Chromium net error codes, net/base/net_error_list.h).
 * Pure; no page content, cookies or credentials are involved. Jiv never retries or reloads by itself.
 * Source: https://chromium.googlesource.com/chromium/src/+/main/net/base/net_error_list.h
 */

// Not real page errors: the navigation was replaced/cancelled (new URL typed, redirect to a download, stop button)
// or Jiv/the user blocked it on purpose and already shows its own page.
const IGNORE = new Set([-3 /* ABORTED */, -20 /* BLOCKED_BY_CLIENT: Jiv's own warning/blocker */]);

const KINDS = [
  { kind: 'offline', codes: [-106], title: 'You are offline', help: 'Check your Wi-Fi or network cable, then reload.' },
  { kind: 'dns', codes: [-105, -137], title: 'Site address not found', help: 'Check the spelling of the address. If it is right, the site or your DNS may be down; turning a VPN or proxy off can help.' },
  { kind: 'timeout', codes: [-7, -118], title: 'The site took too long to respond', help: 'The site may be busy or your connection slow. Reload, or try again later.' },
  { kind: 'connection', codes: [-100, -101, -102, -104, -109, -21, -324, -15, -130, -131, -111], title: 'Could not connect to the site', help: 'The connection was refused, reset or closed. Reload once; if it keeps happening, the site may be down or blocking your network (VPN, proxy, firewall).' },
  { kind: 'certificate', codes: [-200, -201, -202, -203, -204, -205, -206, -207, -208, -210, -211, -212, -213, -214, -215, -217, -218, -219], title: 'The site’s security certificate is not trusted', help: 'Jiv blocked this page to protect you. Check the date and time on your computer. Do not enter passwords or card details on this site.' },
  { kind: 'tls', codes: [-107, -113, -123, -126, -148, -150, -159, -172], title: 'Secure connection failed', help: 'Jiv and the site could not agree on a secure connection. An antivirus, firewall or proxy that inspects HTTPS can cause this.' },
  { kind: 'blocked', codes: [-10, -27, -22, -23, -301, -302], title: 'This page was blocked', help: 'The site, your network, or a policy blocked this page.' },
  { kind: 'http', codes: [-320, -325, -337, -370], title: 'The site sent an invalid response', help: 'This is usually a problem on the site’s side. Reload, or try later.' },
];

/** Returns null for codes that are not user-facing page errors; otherwise a description. */
function describe(code, desc) {
  const c = Number(code);
  if (!Number.isFinite(c) || c >= 0 || IGNORE.has(c)) return null;
  const k = KINDS.find((x) => x.codes.includes(c));
  const name = /^ERR_[A-Z0-9_]+$/.test(String(desc || '')) ? String(desc) : `error ${c}`;
  if (k) return { kind: k.kind, code: c, name, title: k.title, help: k.help };
  return { kind: 'other', code: c, name, title: 'This page could not be loaded', help: 'Reload once, or open the page in another browser to compare.' };
}

/** Should a failure be shown at all? Only main-frame, not right after the same navigation became a download. */
function shouldShow({ isMain, code, downloadAt = 0, now = Date.now() } = {}) {
  if (!isMain) return false;
  if (!describe(code)) return false;
  if (downloadAt && now - downloadAt < 5000) return false; // the navigation turned into a download (succeeded as a file)
  return true;
}

module.exports = { describe, shouldShow, IGNORE };
