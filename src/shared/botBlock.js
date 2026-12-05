'use strict';
/**
 * Recognise a site's bot-protection / block page (Cloudflare, Akamai, Imperva, AWS CloudFront/WAF, F5, DataDome,
 * PerimeterX) from the main-frame HTTP status, a few response headers and the page title, so Jiv can explain it in
 * plain language. Jiv never tries to get past these pages: no captcha solving, no automatic retries, no disguises.
 * Pure functions (no Electron), unit-tested.
 */

const lower = (h) => { const o = {}; for (const [k, v] of Object.entries(h || {})) o[String(k).toLowerCase()] = [].concat(v).join(', '); return o; };

/** Which bot-protection / CDN served the response (from headers), or null. */
function providerOf(headers) {
  const h = lower(headers);
  const server = h.server || '';
  if (h['cf-mitigated'] || h['cf-ray'] || /cloudflare/i.test(server)) return 'Cloudflare';
  if (h['x-iinfo'] || h['x-cdn'] === 'Incapsula' || /incapsula|imperva/i.test(h['x-cdn'] || '')) return 'Imperva';
  if (/akamai/i.test(server) || h['akamai-grn'] || h['x-akamai-transformed']) return 'Akamai';
  if (h['x-datadome'] || /datadome/i.test(server)) return 'DataDome';
  if (h['x-px-blocked'] || /perimeterx/i.test(server)) return 'PerimeterX';
  if (h['x-amz-cf-id'] || /cloudfront/i.test(server) || /cloudfront/i.test(h.via || '')) return 'AWS CloudFront';
  if (/^bigip|f5/i.test(server)) return 'F5';
  return null;
}

// Titles of challenge / block pages (English; the providers serve these regardless of the site's language).
const TITLES = [
  [/^just a moment\.{0,3}$/i, 'Cloudflare', 'challenge'],
  [/attention required!? \| cloudflare/i, 'Cloudflare', 'block'],
  [/^access denied$/i, null, 'block'],
  [/request unsuccessful|incapsula incident/i, 'Imperva', 'block'],
  [/the request could not be satisfied/i, 'AWS CloudFront', 'block'],
  [/^request rejected$/i, 'F5', 'block'],
  [/pardon our interruption/i, null, 'challenge'],
  [/are you a (robot|human)|verify you are (a )?human|human verification|bot (check|detected|protection)|access limitation/i, null, 'challenge'],
  [/^(403 )?forbidden$|^error 1020|^access to this page has been denied/i, null, 'block'],
];

/**
 * @param o.status   main-frame HTTP status code
 * @param o.headers  main-frame response headers
 * @param o.title    document title
 * @returns null, or { provider, kind: 'challenge'|'block'|'ratelimit', status }
 */
function detect(o = {}) {
  const status = Number(o.status) || 0;
  const h = lower(o.headers);
  const title = String(o.title || '').trim().slice(0, 200);
  const provider = providerOf(h);
  if (/challenge/i.test(h['cf-mitigated'] || '')) return { provider: 'Cloudflare', kind: 'challenge', status };
  const t = TITLES.find(([re]) => re.test(title));
  if (t && (status >= 400 || provider || t[2] === 'challenge')) return { provider: t[1] || provider, kind: t[2], status };
  if (status === 429 && provider) return { provider, kind: 'ratelimit', status };
  // A bare 403 from a bot-protection provider with an empty/generic title (Imperva, Akamai, DataDome serve these)
  if (status === 403 && provider && provider !== 'AWS CloudFront' && provider !== 'Cloudflare' && (!title || /denied|forbidden|blocked|error/i.test(title))) return { provider, kind: 'block', status };
  return null;
}

/** Plain-language banner text. */
function banner(r, { adblock = false, extensions = false, host = '' } = {}) {
  const who = r && r.provider ? `${host || 'This site'} uses ${r.provider} to stop automated traffic` : `${host || 'This site'} is checking whether you are a real person`;
  const first = r && r.kind === 'challenge' ? `${who}. If you see a "Verify you are human" box, tick it yourself and wait a few seconds.`
    : r && r.kind === 'ratelimit' ? `${who} and says there were too many requests. Wait a few minutes before reloading.`
      : `${who} and blocked this visit.`;
  const tips = ['Reload the page once'];
  if (adblock) tips.push('turn off the ad blocker for this site');
  if (extensions) tips.push('turn off extensions in Settings');
  tips.push('turn off any VPN or proxy (these sites often block VPN and data-centre addresses)');
  tips.push('or open the page in Chrome or Edge');
  return { title: 'This site thinks you might be a bot', text: `${first} Try this: ${tips.join(', ')}. Jiv does not try to get around these checks.` };
}

// Human-verification widgets (Cloudflare Turnstile, hCaptcha, reCAPTCHA) run in a cross-site iframe. For a check the
// person completes to "stick", that frame must behave exactly like in any normal browser: Jiv never blocks, rewrites or
// strips cookies from it, and never injects its page script into it. (Jiv does not solve or skip these checks.)
const CHALLENGE_HOSTS = ['challenges.cloudflare.com', 'hcaptcha.com', 'recaptcha.net'];
const CHALLENGE_PATHS = [{ host: 'www.google.com', path: /^\/recaptcha\// }, { host: 'www.gstatic.com', path: /^\/recaptcha\// }];

function parse(url) { try { return new URL(String(url || '')); } catch { return null; } }

/** True for a human-verification widget's own host/frame (challenges.cloudflare.com, *.hcaptcha.com, reCAPTCHA). */
function isChallengeUrl(url) {
  const u = parse(url); if (!u || !/^(https?|wss?):$/.test(u.protocol)) return false;
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (CHALLENGE_HOSTS.some((d) => h === d || h.endsWith('.' + d))) return true;
  return CHALLENGE_PATHS.some((c) => h === c.host && c.path.test(u.pathname));
}

/** True for Cloudflare's challenge endpoints on any site (/cdn-cgi/challenge-platform/…, incl. its private-access-token
 * requests). Cloudflare's analytics beacon (/cdn-cgi/rum) is NOT included; the tracker blocker may still block it. */
function isCloudflareEndpoint(url) { const u = parse(url); return !!u && /^\/cdn-cgi\/(challenge-platform|pat)(\/|$)/.test(u.pathname); }

/** Requests the ad/tracker blocker must never touch. */
function adblockExempt(url) { return isChallengeUrl(url) || isCloudflareEndpoint(url); }

module.exports = { detect, providerOf, banner, isChallengeUrl, isCloudflareEndpoint, adblockExempt };
