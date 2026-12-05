'use strict';
/**
 * User-Agent Client Hints (Sec-CH-UA*) for Jiv Browser.
 *
 * Electron exposes navigator.userAgentData (brands "Chromium" + a GREASE brand) but sends no Sec-CH-UA request
 * headers. Real Chromium browsers send them, so the missing headers make Jiv look inconsistent. These helpers build
 * headers that say exactly what the engine already reports to JavaScript: the bundled Chromium version and the
 * Chromium brand. Jiv never claims the "Google Chrome" brand.
 * Pure functions (no Electron), unit-tested.
 */
const GREASE_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
const GREASE_VERSIONS = ['8', '99', '24'];

/** Chromium's GREASE brand for a major version (same algorithm as components/embedder_support/user_agent_utils.cc). */
function greaseBrand(major) {
  const s = Number(major) || 0;
  return { brand: `Not${GREASE_CHARS[s % 11]}A${GREASE_CHARS[(s + 1) % 11]}Brand`, version: GREASE_VERSIONS[s % 3] };
}

/** [{brand, version}] (major versions) and fullVersionList, in the order Chromium shuffles them. */
function brandLists(fullVersion) {
  const full = String(fullVersion || '0.0.0.0');
  const major = full.split('.')[0];
  const g = greaseBrand(major);
  const real = { brand: 'Chromium', version: major };
  const order = Number(major) % 2 === 0 ? [g, real] : [real, g];
  const brands = order.map((b) => ({ brand: b.brand, version: b.version }));
  const fullVersionList = order.map((b) => (b === g ? { brand: g.brand, version: `${g.version}.0.0.0` } : { brand: 'Chromium', version: full }));
  return { brands, fullVersionList };
}

const q = (s) => `"${String(s).replace(/["\\]/g, '')}"`;
const list = (arr) => arr.map((b) => `${q(b.brand)};v=${q(b.version)}`).join(', ');
function platformName(p = process.platform) { return p === 'win32' ? 'Windows' : p === 'darwin' ? 'macOS' : p === 'linux' ? 'Linux' : 'Unknown'; }

/** Parse an Accept-CH / Critical-CH response header value into a Set of lower-case hint names. */
function parseAcceptCH(v) {
  const out = new Set();
  for (const part of [].concat(v || [])) for (const x of String(part).split(',')) { const n = x.trim().toLowerCase(); if (n) out.add(n); }
  return out;
}

/**
 * Headers to add to a request.
 * @param o.fullVersion  process.versions.chrome
 * @param o.platform     process.platform
 * @param o.arch         process.arch
 * @param o.requested    Set of high-entropy hints the origin asked for with Accept-CH
 * @param o.brands       optional override (calibrated from navigator.userAgentData)
 */
function hintHeaders(o = {}) {
  const lists = o.brands && o.brands.brands && o.brands.fullVersionList ? o.brands : brandLists(o.fullVersion);
  const h = {
    'sec-ch-ua': list(lists.brands),
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': q(platformName(o.platform)),
  };
  const r = o.requested || new Set();
  if (r.has('sec-ch-ua-full-version-list')) h['sec-ch-ua-full-version-list'] = list(lists.fullVersionList);
  if (r.has('sec-ch-ua-full-version')) h['sec-ch-ua-full-version'] = q(o.fullVersion);
  if (r.has('sec-ch-ua-arch')) h['sec-ch-ua-arch'] = q(/arm/.test(o.arch || '') ? 'arm' : 'x86');
  if (r.has('sec-ch-ua-bitness')) h['sec-ch-ua-bitness'] = q(/64/.test(o.arch || 'x64') ? '64' : '32');
  if (r.has('sec-ch-ua-model')) h['sec-ch-ua-model'] = '""';
  if (r.has('sec-ch-ua-wow64')) h['sec-ch-ua-wow64'] = '?0';
  return h;
}

/** Add hints to request headers without overwriting any the engine already set. Only for secure (https/wss) URLs. */
function addHints(requestHeaders, url, o) {
  if (!/^(https|wss):/i.test(String(url || ''))) return requestHeaders;
  const have = new Set(Object.keys(requestHeaders).map((k) => k.toLowerCase()));
  // Chromium sends the low-entropy hints FIRST (before Upgrade-Insecure-Requests / User-Agent). Appending them after
  // Accept-Language gave Jiv a header order no real Chromium browser has, so build the hints first, then the rest.
  const out = {};
  for (const [k, v] of Object.entries(hintHeaders(o))) if (!have.has(k)) out[k] = v;
  for (const [k, v] of Object.entries(requestHeaders)) out[k] = v;
  return out;
}

/** The platform part of Chromium's reduced User-Agent (frozen values, see chromium.org/updates/ua-reduction). */
function uaPlatform(p = process.platform) { return p === 'win32' ? 'Windows NT 10.0; Win64; x64' : p === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : p === 'android' ? 'Linux; Android 10; K' : 'X11; Linux x86_64'; }

/**
 * The User-Agent every current Chromium browser sends (UA reduction): only the MAJOR version, as "Chrome/156.0.0.0".
 * The full build number stays available through navigator.userAgentData / Sec-CH-UA-Full-Version-List, exactly like
 * Chromium. Electron does not apply UA reduction, so its default UA ("Chrome/156.0.8078.48 Electron/45.0.0") matched no
 * real browser. Since v0.7.5 Jiv also leaves out its own "JivBrowser/x" token (like Brave and Vivaldi): a product token
 * with no matching Sec-CH-UA brand is itself an inconsistency. Jiv still never claims the "Google Chrome" brand.
 */
function chromiumUA(fullVersion, p = process.platform) {
  const major = String(fullVersion || '0').split('.')[0];
  return `Mozilla/5.0 (${uaPlatform(p)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/** Accept-Language exactly as Chromium builds it from navigator.languages ("en-US,en;q=0.9,hi;q=0.8"). */
function languageList(langs) {
  const ok = [];
  for (const l of [].concat(langs || [])) { const s = String(l || '').trim(); if (/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(s) && !ok.includes(s)) ok.push(s); }
  return ok.slice(0, 12).join(',');
}

/** The Accept-Language header Chromium derives from a language list (it adds the q-values itself). */
function acceptLanguage(langs) {
  const ok = [];
  for (const l of [].concat(langs || [])) { const s = String(l || '').trim(); if (/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/.test(s) && !ok.includes(s)) ok.push(s); }
  if (!ok.length) return '';
  let q = 1;
  return ok.slice(0, 12).map((l, i) => { if (i === 0) return l; q = Math.max(0.1, q - 0.1); return `${l};q=${q.toFixed(1)}`; }).join(',');
}

/**
 * The UA string must be Chromium's reduced one for the bundled engine: no Electron or npm-package token and
 * "Chrome/<major>.0.0.0". (A "JivBrowser/x" product token is tolerated here for old profiles but is no longer sent.)
 */
function uaProblems(ua, fullVersion) {
  const p = [];
  const major = String(fullVersion || '').split('.')[0];
  if (/Electron\//.test(ua)) p.push('Electron token in User-Agent');
  if (/(jiv-browser|visa-ai-browser)\//i.test(ua)) p.push('npm package token in User-Agent');
  if (!new RegExp(`Chrome/${major}\\.0\\.0\\.0\\b`).test(ua)) p.push(new RegExp(`Chrome/${major}\\.`).test(ua) ? 'User-Agent has the full Chrome build number (real Chromium sends only the major version)' : 'User-Agent Chrome version differs from the bundled Chromium');
  return p;
}

module.exports = { greaseBrand, brandLists, hintHeaders, addHints, parseAcceptCH, platformName, uaProblems, uaPlatform, chromiumUA, acceptLanguage, languageList };
