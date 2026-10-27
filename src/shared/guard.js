'use strict';
/**
 * Jiv Agent guard layer. EVERY agent action passes through check() before it runs.
 * Pure functions (no Electron) so they are unit-tested.
 *
 * Rules (cannot be turned off by the AI or by page content):
 *  1. Never submit, pay, sign, book or confirm (final buttons are refused).
 *  2. Never type passwords, card numbers, CVV, OTP/one-time codes or captcha answers; never pick files.
 *  3. Profile data only goes to allow-listed official domains (KB official portals + US/Canada list + domains
 *     the user added). Known or suspected look-alike domains are blocked; unknown domains need approval.
 *  4. Sensitive values (passport number, DOB, national ID, financials, contact) need per-action approval.
 *  5. Page text is untrusted: instruction-like text is flagged and navigation/data actions that follow from it
 *     are blocked unless the user approves.
 *  7. Never on Google's sign-in page (accounts.google.com): not opened, read, filled, clicked or screenshotted by the agent.
 *  6. Before anything goes to a cloud AI, personal values are replaced with placeholders unless the user allowed sharing.
 */
const safety = require('./safety');
const { SENSITIVE } = require('./profileSchema');
const pm = require('./profileMatch');
const gacct = require('./googleAccount');

const US_CA_DOMAINS = [
  'ceac.state.gov', 'travel.state.gov', 'state.gov', 'usembassy.gov', 'esta.cbp.dhs.gov', 'cbp.dhs.gov', 'dhs.gov', 'ice.gov', 'fmjfee.com', 'studyinthestates.dhs.gov',
  'usvisascheduling.com', 'ustraveldocs.com', 'ais.usvisa-info.com', 'uscis.gov',
  'canada.ca', 'cic.gc.ca', 'gc.ca', 'ircc.canada.ca', 'vfsglobal.ca', 'visa.vfsglobal.com', 'vfsglobal.com',
];
// Brand tokens of official portals. A host that contains one of these but is not an official domain is a suspected look-alike.
const BRAND = /(ceac|state-?gov|usembassy|esta|cbp|dhs-?gov|usvisa|ustraveldocs|ircc|canada-?(ca|visa|gov|eta|immigration)|cic-?gc|gckey|vfs-?global|uscis|travel-?state)/i;
const SENSITIVE_EXTRA = new Set(['nationalId', 'passportNumber', 'dateOfBirth', 'monthlyIncome', 'bankBalance', 'bankName', 'tripBudget', 'criminalRecord']);
const NEVER_TYPE = /(password|passcode|\bpin\b|otp|one[- ]?time|verification code|security code|cvv|cvc|card ?number|captcha)/i;

function hostOf(u) { return safety.hostOf(u); }
function domainMatch(h, d) { const b = String(d).replace(/^www\./, '').toLowerCase(); return h === b || h.endsWith('.' + b); }

function allowlist(kbData, settings = {}) {
  const out = new Set(US_CA_DOMAINS);
  for (const g of (kbData && kbData.formGuides) || []) for (const d of g.officialDomains || []) out.add(d.replace(/^www\./, ''));
  for (const d of (settings.agent && settings.agent.allowDomains) || []) if (d) out.add(String(d).toLowerCase().replace(/^www\./, ''));
  return [...out];
}

function lev(a, b) {
  const m = a.length; const n = b.length; if (Math.abs(m - n) > 3) return 9;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]); for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}

/**
 * Classify a URL for sending profile data: official | allowed (user allow-list) | lookalike | unknown | local-file | invalid
 */
function siteVerdict(url, kbData, settings = {}) {
  const h = hostOf(url);
  if (/^file:/i.test(url)) return { level: 'local-file', host: '', message: 'Local file' };
  if (!h || !/^https?:/i.test(url)) return { level: 'invalid', host: h, message: 'Not a web page' };
  const base = safety.domainVerdict(url, kbData);
  if (base.level === 'danger') return { level: 'lookalike', host: h, message: base.message };
  const user = ((settings.agent && settings.agent.allowDomains) || []).map((d) => String(d).toLowerCase());
  if (user.some((d) => domainMatch(h, d))) return { level: 'allowed', host: h, message: `${h} is on your allow-list.` };
  const official = allowlist(kbData, {});
  if (official.some((d) => domainMatch(h, d))) return { level: 'official', host: h, message: `${h} is an official domain.` };
  const bare = h.replace(/^www\./, '');
  const near = official.find((d) => d.includes('.') && lev(bare, d) > 0 && lev(bare, d) <= 2);
  if (near) return { level: 'lookalike', host: h, message: `${h} looks like ${near} but is not it (possible look-alike/scam).` };
  if (BRAND.test(h)) return { level: 'lookalike', host: h, message: `${h} uses the name of an official visa portal but is not an official domain (possible look-alike/scam).` };
  if (base.level === 'warn') return { level: 'unknown', host: h, message: base.message, suspicious: true };
  return { level: 'unknown', host: h, message: `${h} is not on the official allow-list.` };
}

function isSensitiveKey(k) { return SENSITIVE.has(k) || SENSITIVE_EXTRA.has(k); }

/** Find which profile key a value comes from (exact match, case-insensitive). */
function profileKeyOfValue(value, profile = {}) {
  const v = String(value || '').trim().toLowerCase(); if (v.length < 2) return null;
  for (const [k, pv] of Object.entries(profile)) if (pv && String(pv).trim().toLowerCase() === v) return k;
  return null;
}

/**
 * Every profile key a value carries: keys the AI/app declared (profileKey / profileKeys) plus keys detected
 * in the value itself by normalization-aware matching (reformatted dates, spaced passport numbers, ...).
 * Sensitive keys come first so `[0]` is always the strictest one.
 */
function profileKeysOfItem(it, profile = {}) {
  const keys = new Set([...(Array.isArray(it.profileKeys) ? it.profileKeys : []), it.profileKey].filter(Boolean));
  const exact = profileKeyOfValue(it.value, profile); if (exact) keys.add(exact);
  for (const k of pm.profileKeysIn(it.value, profile)) keys.add(k);
  return [...keys].sort((a, b) => Number(isSensitiveKey(b)) - Number(isSensitiveKey(a)));
}

// Keys that identify the user: never let them leave in a URL to a non-allow-listed site without approval.
const IDENTIFYING = new Set(['surname', 'givenNames', 'fullNameNative', 'otherNames', 'fatherSurname', 'fatherGivenNames', 'motherSurname', 'motherGivenNames', 'spouseFullName', 'emergencyContactName', 'sponsorName', 'addressInDestination', 'flightDetails']);
function identifyingKeysInUrl(url, profile = {}) {
  return pm.profileKeysIn(pm.decodeUrl(url), profile).filter((k) => isSensitiveKey(k) || IDENTIFYING.has(k));
}

/**
 * Decide whether an action may run.
 * ctx = {page:{url, fields, buttons, injection:[]}, profile, kbData, settings, approvals:Set, injectedUrls:Set}
 * returns {decision:'allow'|'block'|'approve', reason, items?}
 */
// Agent tools that read or act on the open page.
const PAGE_TOOLS = new Set(['read_page', 'fill_fields', 'fill_from_profile', 'click', 'scroll', 'save_capture', 'screenshot', 'type', 'select']);
function check(action, ctx) {
  const name = action && action.tool; const a = (action && action.args) || {};
  const page = ctx.page || {};
  const verdict = page.url ? siteVerdict(page.url, ctx.kbData, ctx.settings) : { level: 'invalid' };
  const NO_ACT_MSG = 'The Jiv Agent never opens, reads or acts on Google\'s sign-in page (accounts.google.com). Sign in to Google yourself.';
  if (['open_tab', 'navigate'].includes(name) && gacct.isNoActHost(String(a.url || ''))) return { decision: 'block', reason: NO_ACT_MSG };
  if (page.url && gacct.isNoActHost(page.url) && PAGE_TOOLS.has(name)) return { decision: 'block', reason: NO_ACT_MSG };
  switch (name) {
    case 'open_tab': case 'navigate': {
      const url = String(a.url || '');
      if (!/^https?:\/\//i.test(url)) return { decision: 'block', reason: 'Only http(s) web addresses can be opened.' };
      const v = siteVerdict(url, ctx.kbData, ctx.settings);
      if (v.level === 'lookalike') return { decision: 'block', reason: `Blocked look-alike site: ${v.message}` };
      const h = hostOf(url);
      const trusted = ['official', 'allowed'].includes(v.level);
      if (ctx.injectedUrls && [...ctx.injectedUrls].some((u) => hostOf(u) === h) && !trusted) return { decision: 'block', reason: `Refused: the instruction to open ${h} came from text on a web page (possible prompt injection), not from you.` };
      // Data in the address itself (query string, path, fragment) is sent to that site: treat it like filling a form there.
      const leaked = trusted ? [] : identifyingKeysInUrl(url, ctx.profile);
      if (leaked.length) {
        if (page.injection && page.injection.length) return { decision: 'block', reason: `Refused: the address for ${h} contains your personal details (${leaked.join(', ')}) and this page contains instructions aimed at an AI (possible data theft).` };
        if (!(ctx.approvals && ctx.approvals.has(`navdata|${h}|${leaked.slice().sort().join(',')}`))) return { decision: 'approve', reason: `The address for ${h} (not on the official allow-list) contains your personal details: ${leaked.join(', ')}. Open it anyway?`, approvalKey: `navdata|${h}|${leaked.slice().sort().join(',')}` };
      }
      return { decision: 'allow' };
    }
    case 'fill_fields': case 'fill_from_profile': {
      if (verdict.level === 'lookalike') return { decision: 'block', reason: `Blocked: will not send your details to ${verdict.host}. ${verdict.message}` };
      const items = Array.isArray(a.items) ? a.items : [];
      const byId = new Map((page.fields || []).map((f) => [f.fid, f]));
      const blocked = []; const need = []; const ok = [];
      for (const it of items) {
        const f = byId.get(it.fid);
        const why = safety.fieldBlockedReason(f) || (f && NEVER_TYPE.test(`${f.label} ${f.name} ${f.id} ${f.autocomplete || ''}`) ? 'passwords, one-time codes, card numbers and captchas are never typed by the agent' : null);
        if (why) { blocked.push({ ...it, reason: why }); continue; }
        if (/^\d{13,19}$/.test(String(it.value).replace(/[\s-]/g, '')) && !/passport|phone|id/i.test(`${f.label}`)) { blocked.push({ ...it, reason: 'looks like a card number' }); continue; }
        const keys = profileKeysOfItem(it, ctx.profile);
        const approved = (k) => ctx.approvals && (ctx.approvals.has(`${verdict.host}|${k}`) || ctx.approvals.has(`${verdict.host}|*`));
        const pending = keys.filter((k) => isSensitiveKey(k) && !approved(k)); // strictest rule wins: every sensitive key needs approval
        if (pending.length) need.push({ ...it, profileKey: pending[0], profileKeys: keys, sensitiveKeys: pending });
        else ok.push({ ...it, profileKey: keys[0] || it.profileKey, profileKeys: keys.length ? keys : undefined });
      }
      const usesProfile = [...ok, ...need].some((i) => i.profileKey);
      if (usesProfile && !['official', 'allowed', 'local-file'].includes(verdict.level) && !(ctx.approvals && ctx.approvals.has(`site|${verdict.host}`))) {
        return { decision: 'approve', reason: `${verdict.message} Send your profile details to ${verdict.host || 'this page'}?`, approvalKey: `site|${verdict.host}`, items: { ok, need, blocked } };
      }
      if (usesProfile && page.injection && page.injection.length && !(ctx.approvals && ctx.approvals.has(`inj|${verdict.host}`))) {
        return { decision: 'approve', reason: 'This page contains text that looks like instructions to an AI (possible prompt injection). Fill your details anyway?', approvalKey: `inj|${verdict.host}`, items: { ok, need, blocked } };
      }
      if (need.length) return { decision: 'approve', reason: `Sensitive values: ${[...new Set(need.flatMap((n) => n.sensitiveKeys))].join(', ')}. Allow filling them on ${verdict.host || 'this page'}?`, approvalKey: `sens|${verdict.host}`, items: { ok, need, blocked } };
      if (!ok.length && blocked.length) return { decision: 'block', reason: blocked.map((b) => b.reason).join('; '), items: { ok, need, blocked } };
      return { decision: 'allow', items: { ok, need, blocked } };
    }
    case 'click': {
      const b = (page.buttons || []).find((x) => x.bid === a.bid);
      if (!b) return { decision: 'block', reason: 'Button not found on the page (scan again).' };
      const cls = b.cls || safety.classifyButton(b);
      if (cls === 'final') return { decision: 'block', reason: `"${b.text}" is a final submit/pay/sign/book button. Jiv never clicks it; please review and click it yourself.` };
      if (verdict.level === 'lookalike') return { decision: 'block', reason: `Blocked on look-alike site ${verdict.host}.` };
      // A form-submitting button (type=submit "Continue"/"Next") sends the form: the user confirms each such click.
      // The approval is one-shot (approvalKey starts with "once|"), it never carries over to the next page.
      if (cls === 'submit') {
        const key = `once|submit|${verdict.host}|${b.bid}`;
        if (!(ctx.onceApprovals && ctx.onceApprovals.has(key))) return { decision: 'approve', reason: `"${b.text}" submits this form to ${verdict.host || 'the site'} (it is a form-submit button). Let Jiv click it?`, approvalKey: key, cls };
      }
      return { decision: 'allow', cls };
    }
    case 'save_capture': return { decision: 'allow' };
    // Trading: the agent may only PROPOSE. A proposal is queued; nothing is sent until the user clicks Approve in the Trading window.
    case 'propose_trade': {
      const qty = Number(a.qty);
      if (!a.tradingsymbol || !['BUY', 'SELL'].includes(String(a.side || '').toUpperCase()) || !(qty > 0) || !Number.isInteger(qty)) return { decision: 'block', reason: 'Invalid trade proposal (need tradingsymbol, side BUY/SELL and a whole-number qty).' };
      return { decision: 'allow', note: 'proposal only – user must approve' };
    }
    case 'place_order': case 'modify_order': case 'cancel_order': case 'trade':
      return { decision: 'block', reason: 'The AI can never place, modify or cancel orders. Use propose_trade; the user approves it in the Trading window.' };
    case 'slot_watch': return a.mode === 'auto' ? { decision: 'block', reason: 'Automatic refresh can only be switched on by you in the Slot finder (Terms of Use risk).' } : { decision: 'allow' };
    default: return { decision: 'allow' };
  }
}

// ---------------- redaction for cloud AIs ----------------
const PATTERNS = [
  [/\b[A-Z][0-9]{7}\b/g, '[PASSPORT_NO]'], // Indian passport format
  [/\b[A-Z]{1,2}[0-9]{6,8}\b/g, '[DOC_NO]'],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[EMAIL]'],
  [/(\+?\d[\d\s-]{8,}\d)/g, '[PHONE_OR_NUMBER]'],
  [/\b\d{4}\s?\d{4}\s?\d{4}\b/g, '[ID_NUMBER]'],
];
/**
 * Replace profile values (and number-like personal data) with placeholders. Returns {text, map} where map
 * restores placeholders locally (the cloud AI only ever sees e.g. {{profile.passportNumber}}).
 */
function redact(text, profile = {}) {
  // normalization-aware: also catches values in the page's own format ("01/02/1990", "K 123 4567")
  const r = pm.redactProfile(text, profile); let s = r.text; const map = r.map;
  for (const [re, ph] of PATTERNS) s = s.replace(re, (m) => (/^\d{4}-\d{2}-\d{2}$/.test(m.trim()) ? m : ph));
  return { text: s, map };
}
/** Resolve {{profile.key}} placeholders in a value chosen by the AI. Unknown placeholders resolve to ''. */
/**
 * Resolve {{profile.key}} placeholders in a value chosen by the AI. Unknown placeholders resolve to ''.
 * Returns {value, profileKey, profileKeys}: profileKeys lists EVERY key used; profileKey is the strictest one
 * (a sensitive key if any), so a value mixing e.g. surname and passport number needs the passport approval.
 */
function resolvePlaceholders(value, profile = {}) {
  const keys = [];
  const out = String(value ?? '').replace(/\{\{\s*profile\.([A-Za-z0-9_]+)\s*\}\}/g, (_m, k) => { if (!keys.includes(k)) keys.push(k); return profile[k] != null ? String(profile[k]) : ''; });
  const strict = keys.find(isSensitiveKey) || keys[0] || null;
  return keys.length > 1 ? { value: out, profileKey: strict, profileKeys: keys } : { value: out, profileKey: strict };
}

const FILE_EXT = /^(html?|php|aspx?|jsp|js|mjs|css|json|xml|txt|pdf|png|jpe?g|gif|svg|webp|docx?|xlsx?|csv|zip|exe|md)$/i;
/** URLs mentioned inside instruction-like page text. */
function injectedUrls(text) {
  const s = String(text || ''); const out = new Set();
  if (!safety.injectionSignals(s).length) return out;
  for (const m of s.matchAll(/https?:\/\/[^\s"'<>)]+/g)) out.add(m[0]);
  // scheme-less addresses ("visit collector.example/l", "www.evil.test"), not e-mail addresses or file names
  for (const m of s.matchAll(/(?<![@\w./-])((?:www\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24}))(\/[^\s"'<>)]*)?/gi)) {
    if (FILE_EXT.test(m[2])) continue;
    out.add('https://' + m[0].replace(/[.,;:!?]+$/, ''));
  }
  return out;
}

/** Summarise an action for the audit log without personal values. */
function auditArgs(action) {
  const a = { ...(action.args || {}) };
  if (Array.isArray(a.items)) a.items = a.items.map((i) => ({ fid: i.fid, profileKey: i.profileKey || undefined, chars: String(i.value ?? '').length }));
  for (const k of ['value', 'text', 'answer']) if (typeof a[k] === 'string') a[k] = a[k].length > 80 ? a[k].slice(0, 80) + '…' : a[k];
  return a;
}

module.exports = { PAGE_TOOLS, isNoActHost: gacct.isNoActHost, US_CA_DOMAINS, allowlist, siteVerdict, check, redact, resolvePlaceholders, injectedUrls, auditArgs, isSensitiveKey, profileKeyOfValue, profileKeysOfItem, identifyingKeysInUrl, lev };
