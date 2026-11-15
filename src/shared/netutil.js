'use strict';
// Small pure helpers for the network policy (unit tested): sites, third-party checks, HTTPS-first and dangerous downloads.

const MULTI = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'gov.au', 'co.in', 'gov.in', 'nic.in', 'org.in', 'net.in', 'ac.in',
  'co.nz', 'co.jp', 'co.kr', 'com.br', 'com.cn', 'com.mx', 'com.sg', 'com.tr', 'co.za', 'gc.ca', 'gov.cn', 'com.hk', 'com.tw', 'com.pk', 'com.ng', 'co.id', 'com.my', 'com.ph', 'gov.ph', 'com.ar', 'com.sa', 'com.eg']);

function hostOf(u) { try { return new URL(u).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return ''; } }
function isIp(h) { return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':'); }
/** eTLD+1-ish "site" for third-party decisions (heuristic list of common two-part suffixes). */
function siteOf(urlOrHost) {
  const h = urlOrHost.includes('/') ? hostOf(urlOrHost) : String(urlOrHost).toLowerCase();
  if (!h || isIp(h) || !h.includes('.')) return h;
  const p = h.split('.');
  const last2 = p.slice(-2).join('.');
  return MULTI.has(last2) && p.length >= 3 ? p.slice(-3).join('.') : last2;
}
function isThirdParty(reqUrl, topUrl) { const a = siteOf(reqUrl); const b = siteOf(topUrl || ''); return !!(a && b && a !== b); }

function isPrivateHost(h) {
  h = String(h || '').toLowerCase();
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.test') || !h.includes('.') && !h.includes(':')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (h === '::1' || /^f[cd]/.test(h) || /^fe80:/.test(h)) return true;
  return false;
}
/** HTTPS-first: which http main-frame URLs to try on https first. */
function shouldUpgrade(url, { enabled = true, allowed = () => false, anyPort = false } = {}) {
  if (!enabled) return false;
  let u; try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'http:') return false;
  if (isPrivateHost(u.hostname)) return false;
  if (/\.onion$/i.test(u.hostname)) return false; // onion services are end-to-end encrypted by Tor; most have no certificate
  if (u.port && u.port !== '80' && !anyPort) return false;
  return !allowed(u.hostname);
}
function upgraded(url) { const u = new URL(url); u.protocol = 'https:'; return u.href; }

// Same idea as Chrome's "dangerous file type" list on Windows.
const DANGEROUS = new Set(['exe', 'msi', 'msix', 'msixbundle', 'appx', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'ps1', 'psm1', 'reg', 'lnk', 'jar', 'dll', 'sys', 'inf', 'url', 'scf', 'application', 'gadget', 'msc', 'msp', 'mst', 'iso', 'img', 'vhd', 'vhdx', 'xll', 'docm', 'xlsm', 'pptm', 'apk', 'dmg', 'pkg', 'sh', 'crx']);
function extOf(name) { const m = String(name || '').toLowerCase().match(/\.([a-z0-9]{1,12})$/); return m ? m[1] : ''; }
function downloadDanger(filename, { sourceVerdict } = {}) {
  if (sourceVerdict === 'danger') return 'This file comes from a site flagged as a look-alike (unofficial) site.';
  const e = extOf(filename);
  if (DANGEROUS.has(e)) return `.${e} files can harm your computer. Keep it only if you trust the source.`;
  return '';
}
/** Safe file name for a download (no paths, no reserved names, no trailing dots). */
function safeFileName(name) {
  let n = String(name || 'download').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 180); // eslint-disable-line no-control-regex
  if (!n || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = '_' + (n || 'download');
  return n;
}

module.exports = { hostOf, siteOf, isThirdParty, isPrivateHost, shouldUpgrade, upgraded, DANGEROUS, extOf, downloadDanger, safeFileName };
