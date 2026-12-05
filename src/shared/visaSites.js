'use strict';
/**
 * US visa portals that run strict bot protection (Cloudflare Turnstile, AWS WAF, reCAPTCHA Enterprise).
 * On these sites Jiv does nothing automatically: the page scanner ("Tell me when a page with a form loads"), the
 * DS-160 Application-ID reader and the Jiv Agent only run when the user starts them. Pure, unit-tested.
 */
const PROTECTED_VISA_DOMAINS = ['state.gov', 'usvisascheduling.com', 'usvisa-info.com', 'ustraveldocs.com'];

function hostOf(u) { try { return new URL(String(u)).hostname.toLowerCase().replace(/\.$/, ''); } catch { return ''; } }

/** true for https://ceac.state.gov/…, travel.state.gov, www.usvisascheduling.com, ais.usvisa-info.com, www.ustraveldocs.com … */
function isProtectedVisaHost(url) {
  if (!/^https?:/i.test(String(url || ''))) return false;
  const h = hostOf(url);
  return !!h && PROTECTED_VISA_DOMAINS.some((d) => h === d || h.endsWith('.' + d));
}

module.exports = { PROTECTED_VISA_DOMAINS, isProtectedVisaHost, hostOf };
