'use strict';
/**
 * US visa appointment slot watcher logic (India). Pure functions, unit-tested.
 * Jiv Browser only reads the calendar page the user has open in their own logged-in tab.
 * It never books, never solves captchas, never calls hidden/internal APIs, never uses several
 * accounts or proxies. Production automatic refresh is disabled because the scheduling site's Terms of
 * Use prohibit automated access (see usca.BOT_POLICY).
 */
const POSTS = [
  { id: 'NEW DELHI', re: /new ?delhi|delhi/i },
  { id: 'MUMBAI', re: /mumbai|bombay/i },
  { id: 'CHENNAI', re: /chennai|madras/i },
  { id: 'HYDERABAD', re: /hyderabad/i },
  { id: 'KOLKATA', re: /kolkata|calcutta/i },
];
const SCHED_HOSTS = /(^|\.)(usvisascheduling\.com|ustraveldocs\.com|usvisa-info\.com)$/i;

const DEFAULTS = {
  enabled: false,
  mode: 'passive', // 'passive' = only parse pages you load yourself; 'auto' = legacy smoke-test settings (not available on live pages)
  acknowledged: false, // user accepted the ToS warning for 'auto'
  intervalMin: 30, minIntervalMin: 15, jitter: 0.3, maxChecksPerDay: 24, maxBackoffMin: 240,
  quietStart: '', quietEnd: '', // e.g. '00:30'..'05:00' local time: no auto reloads
  posts: ['NEW DELHI', 'MUMBAI', 'CHENNAI', 'HYDERABAD', 'KOLKATA'],
  from: '', to: '', // ISO dates
  wantOfc: true, wantInterview: true,
  preselect: false, sound: true, desktop: true,
  webhook: { kind: 'none', url: '', chatId: '' }, // kind: none | webhook | telegram (token kept in encrypted secrets)
};

function postFor(text) { const p = POSTS.find((x) => x.re.test(String(text || ''))); return p ? p.id : null; }

/** Normalise settings from the UI; enforces the minimum interval and safe ranges. */
function sanitize(cfg = {}, { testMode = false } = {}) {
  const c = { ...DEFAULTS, ...cfg, webhook: { ...DEFAULTS.webhook, ...(cfg.webhook || {}) } };
  const floor = testMode ? 0.01 : DEFAULTS.minIntervalMin;
  c.intervalMin = Math.max(floor, Number(c.intervalMin) || DEFAULTS.intervalMin);
  c.jitter = Math.min(0.5, Math.max(0.1, Number(c.jitter) || DEFAULTS.jitter));
  c.maxChecksPerDay = Math.min(48, Math.max(1, Math.round(Number(c.maxChecksPerDay) || DEFAULTS.maxChecksPerDay)));
  c.posts = (Array.isArray(c.posts) ? c.posts : []).filter((p) => POSTS.some((x) => x.id === p));
  if (!['passive', 'auto'].includes(c.mode)) c.mode = 'passive';
  if (c.mode === 'auto' && !c.acknowledged) c.mode = 'passive';
  if (!['none', 'webhook', 'telegram'].includes(c.webhook.kind)) c.webhook.kind = 'none';
  if (c.webhook.kind === 'webhook' && !/^https:\/\//i.test(c.webhook.url) && !(testMode && /^http:\/\/127\.0\.0\.1/.test(c.webhook.url))) c.webhook.kind = 'none';
  return c;
}

/** Delay before the next automatic check: interval ± jitter, doubled per consecutive failure, capped. */
function nextDelayMs(cfg, failures = 0, rng = Math.random) {
  const base = cfg.intervalMin * 60000;
  const j = 1 + (rng() * 2 - 1) * cfg.jitter;
  const back = Math.min(2 ** Math.min(failures, 6), (cfg.maxBackoffMin * 60000) / base);
  return Math.round(base * j * Math.max(1, back));
}

function inQuietHours(cfg, d = new Date()) {
  if (!cfg.quietStart || !cfg.quietEnd) return false;
  const m = d.getHours() * 60 + d.getMinutes();
  const t = (s) => { const [h, mm] = s.split(':').map(Number); return h * 60 + (mm || 0); };
  const a = t(cfg.quietStart), b = t(cfg.quietEnd);
  return a <= b ? m >= a && m < b : m >= a || m < b;
}

const CHALLENGE = [
  [/access limitation/i, 'The site shows "Access limitation" (automation detected). Remove extensions and wait at least 24 hours.'],
  [/login not allowed|prohibited use of automation|automat(ed|ion) (access|tools?) (is )?(detected|prohibited)/i, 'The site blocked the login for suspected automation.'],
  [/too many (requests|attempts|logins)|rate limit|exceeded the (number|limit)/i, 'The site reports too many requests/logins.'],
  [/verify (that )?you are (a )?human|are you a robot|unusual (traffic|activity)|security check|i'?m not a robot|cloudflare/i, 'A human-verification challenge appeared.'],
  [/account (has been )?(suspended|locked|blocked)|scheduling privileges/i, 'The site reports an account restriction.'],
];

/**
 * Classify the state of the watched page. probe = {hasCaptcha, text, url, hasLogin}
 * Returns {state: ok|challenge|logged_out|error, reason}
 */
function classify(probe = {}) {
  const text = String(probe.text || '');
  if (probe.hasCaptcha) return { state: 'challenge', reason: 'A CAPTCHA is on the page. Solve it yourself; the watcher has stopped.' };
  for (const [re, why] of CHALLENGE) if (re.test(text)) return { state: 'challenge', reason: why };
  if (probe.hasLogin || /\b(sign in|log ?in) to (continue|your account)|session (has )?expired|you have been (signed|logged) out/i.test(text)) return { state: 'logged_out', reason: 'You are signed out. Sign in yourself, then resume.' };
  if (/\b(403|429|500|502|503)\b.*(error|forbidden|unavailable)|service unavailable|bad gateway/i.test(text)) return { state: 'error', reason: 'The site returned an error page.' };
  return { state: 'ok' };
}

const isIso = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
function inRange(date, from, to) { return isIso(date) && (!from || date >= from) && (!to || date <= to); }
function addDays(iso, n) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

/**
 * calendars: [{kind: 'ofc'|'interview'|'unknown', location, dates:[{date, ref}]}]
 * Returns matching slots sorted by date; OFC slots must be ≥1 day before the earliest wanted interview date when both are known.
 */
function findMatches(calendars = [], cfg = DEFAULTS, { interviewDate } = {}) {
  const out = []; const seen = new Set();
  for (const c of calendars) {
    const post = postFor(c.location) || null;
    if (!post || !cfg.posts.includes(post)) continue;
    const kind = c.kind || 'unknown';
    if (!['ofc', 'interview'].includes(kind)) continue;
    if (kind === 'ofc' && !cfg.wantOfc) continue;
    if (kind === 'interview' && !cfg.wantInterview) continue;
    for (const d of c.dates || []) {
      if (!inRange(d.date, cfg.from, cfg.to)) continue;
      if (kind === 'ofc' && interviewDate && d.date > addDays(interviewDate, -1)) continue;
      const key = `${post}|${kind}|${d.date}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ kind, post, date: d.date, ref: d.ref || null, calendar: c.id || null });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** OFC/interview pairing advice for a found interview date. */
function pairingNote(interviewDate) {
  if (!isIso(interviewDate)) return '';
  return `Book the OFC (biometrics) on or before ${addDays(interviewDate, -1)}: it must be at least one day before the interview on ${interviewDate}.`;
}

/** Daily budget: {day, count} */
function budget(b = {}, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  return b.day === day ? { day, count: b.count || 0 } : { day, count: 0 };
}

/** Message for phone notifications: no personal data, only post/date. */
function notifyText(m) { return `Jiv Browser: US visa ${m.kind === 'ofc' ? 'OFC/biometrics' : m.kind === 'interview' ? 'interview' : ''} slot seen at ${m.post || 'your post'} on ${m.date}. Open Jiv Browser and confirm it yourself.`.replace(/\s+/g, ' '); }

function calendarState(scan, matches) {
  if (!scan || scan.readable === false) return 'unreadable';
  if (matches.length) return 'found';
  if (scan.calendars?.some((c) => c.dates?.length && (!postFor(c.location) || !['ofc','interview'].includes(c.kind)))) return 'unverified';
  if (scan.noSlots) return 'no_slots';
  if (!scan.calendars?.length) return 'no_calendar';
  return 'no_match';
}

module.exports = { calendarState, POSTS, DEFAULTS, SCHED_HOSTS, postFor, sanitize, nextDelayMs, inQuietHours, classify, findMatches, inRange, addDays, pairingNote, budget, notifyText };
