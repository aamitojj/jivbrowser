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

const PORTAL_URL = 'https://www.usvisascheduling.com/';

/** Restrict reads to authenticated-provider HTTPS origins, without URL credentials or custom ports. */
function schedulingHost(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && SCHED_HOSTS.test(u.hostname) ? u.hostname : null;
  } catch { return null; }
}

/** Return a small local stage code, never page text, IDs or account information. */
function journeyStage(probe = {}, scan = null) {
  const state = classify(probe).state;
  if (state !== 'ok') return state;
  if (probe.readable === false) return 'unreadable';
  const kinds = new Set((scan?.calendars || []).map(c => c.kind));
  if (kinds.has('ofc') && kinds.has('interview')) return 'both_calendars';
  if (kinds.has('ofc')) return 'ofc_calendar';
  if (kinds.has('interview')) return 'interview_calendar';
  if (scan?.noSlots) return 'no_slots';
  const title = String(probe.title || '');
  const text = String(probe.text || '');
  if (/appointment confirmation|appointment summary/i.test(title) || /\bappointment confirmation\b/i.test(text)) return 'confirmation';
  if (/\b(payment options|payment method|pay (the |your )?(visa|mrv) fee|fee receipt|payment receipt)\b/i.test(title+' '+text)) return 'payment';
  if (/\b(ds-160 confirmation number|application details|applicant details|new application)\b/i.test(title+' '+text)) return 'application';
  if (/\b(ofc appointment|biometrics appointment|schedule ofc)\b/i.test(title+' '+text)) return 'ofc_step';
  if (/\b(consular appointment|schedule interview|interview appointment)\b/i.test(title+' '+text)) return 'interview_step';
  return scan?.readable === false ? 'unreadable' : 'unknown';
}

const DEFAULTS = {
  enabled: false,
  mode: 'passive', // 'passive' = only parse pages you load yourself; 'auto' = legacy smoke-test settings (not available on live pages)
  acknowledged: false, // user accepted the ToS warning for 'auto'
  intervalMin: 30, minIntervalMin: 15, jitter: 0.3, maxChecksPerDay: 24, maxBackoffMin: 240,
  quietStart: '', quietEnd: '', // e.g. '00:30'..'05:00' local time: no auto reloads
  posts: ['NEW DELHI', 'MUMBAI', 'CHENNAI', 'HYDERABAD', 'KOLKATA'],
  from: '', to: '', // ISO dates
  wantOfc: true, wantInterview: true,
  preselect: false, sound: true, desktop: true, planning: {},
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
  if (!['passive', 'auto'].includes(c.mode) || !testMode) c.mode = 'passive';
  if (!testMode) c.preselect = false; // live scheduling is strictly read-only
  if (c.mode === 'auto' && !c.acknowledged) c.mode = 'passive';
  if (!['none', 'webhook', 'telegram'].includes(c.webhook.kind)) c.webhook.kind = 'none';
  if (c.webhook.kind === 'webhook' && !/^https:\/\//i.test(c.webhook.url) && !(testMode && /^http:\/\/127\.0\.0\.1/.test(c.webhook.url))) c.webhook.kind = 'none';
  c.planning = cleanPlan(c.planning);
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
  [/access limitation/i, 'The site reports an access limitation. Stop using the finder on this page and follow the scheduling provider’s instructions.'],
  [/login not allowed|prohibited use of automation|automat(ed|ion) (access|tools?) (is )?(detected|prohibited)/i, 'The site blocked the login for suspected automation.'],
  [/too many (?:login |sign[- ]?in )?(requests|attempts|logins)|rate limit|exceeded the (number|limit)/i, 'The site reports too many requests/logins.'],
  [/verify (that )?you are (a )?human|are you a robot|unusual (traffic|activity)|security check|i'?m not a robot|cloudflare/i, 'A human-verification challenge appeared.'],
  [/account (?:has been |is )?(?:temporarily |permanently )?(suspended|locked|blocked)|scheduling privileges/i, 'The site reports an account restriction.'],
  [/\baccess (?:is )?denied\b|\b(?:your )?request (?:was |has been |is )?blocked\b|\b403\s+forbidden\b|\b429\s+too many requests\b/i, 'The scheduling provider denied or restricted access. Jiv has stopped.'],
];

/**
 * Classify visible page text/title and a matching main-frame HTTP status, if available.
 * Security or authentication signals take priority over any calendar data.
 */
function classify(probe = {}) {
  const title = String(probe.title || '').trim().slice(0, 500);
  const text = title + '\n' + String(probe.text || '').slice(0, 5000);
  const status = Number(probe.httpStatus) || 0;
  if (probe.hasCaptcha) return { state: 'challenge', reason: 'A CAPTCHA is on the page. Solve it yourself; the watcher has stopped.' };
  if ([403, 429, 451].includes(status) || /^(?:HTTP\s+)?(?:403|429|451)(?:\s|$)/i.test(title)) return { state: 'challenge', reason: 'The scheduling provider denied or restricted access. Jiv has stopped.' };
  for (const [re, why] of CHALLENGE) if (re.test(text)) return { state: 'challenge', reason: why };
  if (status === 401 || probe.hasLogin || /\b(sign[- ]?in|log[- ]?in) (?:to (?:continue|your account)|required|again)|session (?:has )?(?:expired|timed out)|you have been (signed|logged) out|\b401\s+unauthorized\b/i.test(text)) return { state: 'logged_out', reason: 'You are signed out. Sign in yourself, then resume.' };
  if (status >= 400 && status < 600 || /^(?:HTTP\s+)?[45]\d\d(?:\s|$)/.test(title) || /\b(?:404|500|502|503|504)\b.*(?:error|not found|unavailable|timeout)|service unavailable|bad gateway|gateway timeout/i.test(text)) return { state: 'error', reason: 'The site returned an error page.' };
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
function findMatches(calendars = [], cfg = DEFAULTS, { interviewDate, today } = {}) {
  const out = []; const seen = new Set();
  for (const c of calendars) {
    const post = postFor(c.location) || null;
    if (!post || !cfg.posts.includes(post)) continue;
    const kind = c.kind || 'unknown';
    if (!['ofc', 'interview'].includes(kind)) continue;
    if (kind === 'ofc' && !cfg.wantOfc) continue;
    if (kind === 'interview' && !cfg.wantInterview) continue;
    for (const d of c.dates || []) {
      if (!inRange(d.date, cfg.from, cfg.to) || (today && d.date < today)) continue;
      if (kind === 'interview' && cfg.planning?.earlierOnly && d.date >= cfg.planning.currentInterview) continue;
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

// Public Department of State monthly snapshot: NOT actual slot inventory.
const WAIT_SOURCE = 'https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/global-visa-wait-times.html';
const WAIT_AS_OF = '2026-12-18';
const WAIT_COLUMNS = ['B1/B2','F/M/J','H/L/O/P/Q','C/D','Interview waiver'];
const WAIT_ROWS = [
  { post: 'CHENNAI', visitorAverage: '4.5 months', next: [5, 2, 2, null] },
  { post: 'MUMBAI', visitorAverage: '7 months', next: [7.5, 3, 3, 1] },
  { post: 'KOLKATA', visitorAverage: '8 months', next: [8.5, 3, 1, null] },
  { post: 'HYDERABAD', visitorAverage: '5.5 months', next: [9.5, 1.5, 7, '<0.5'] },
  { post: 'NEW DELHI', visitorAverage: '6.5 months', next: [11, 1, 2, 2] }
];
const REPORT_SOURCES = ['Community tracker','Applicant report','Other public source'];
const DAY_MS = 86400000;
function indiaDate(now = Date.now()) { return new Date(now + 330 * 60000).toISOString().slice(0, 10); }
function cleanPlan(plan = {}, now = Date.now()) {
  const visa = WAIT_COLUMNS.includes(plan?.visa) ? plan.visa : 'B1/B2';
  const currentInterview = isIso(plan?.currentInterview) ? plan.currentInterview : '';
  const currentOfc = isIso(plan?.currentOfc) ? plan.currentOfc : '';
  const groupSize = Math.min(20, Math.max(1, Math.round(Number(plan?.groupSize) || 1)));
  const maxGap = Math.min(60, Math.max(1, Math.round(Number(plan?.maxGap) || 14)));
  const reports = [];
  const seen = new Set();
  for (const r of (Array.isArray(plan?.reports) ? plan.reports : []).slice(0, 200)) {
    if (!r || !POSTS.some((p) => p.id === r.post) || !WAIT_COLUMNS.includes(r.visa) || !['ofc','interview','unknown'].includes(r.kind) || !REPORT_SOURCES.includes(r.source)) continue;
    const at = Number(r.at);
    if (!Number.isFinite(at) || at <= 0 || at > now + 60000 || now - at > 30 * DAY_MS) continue;
    const date = isIso(r.date) ? r.date : '';
    const key = [r.post,r.visa,r.kind,r.source,date,at].join('|');
    if (seen.has(key)) continue; seen.add(key);
    reports.push({ post:r.post, visa:r.visa, kind:r.kind, source:r.source, date, at });
  }
  return { visa, currentInterview, currentOfc, groupSize, maxGap, earlierOnly: !!plan?.earlierOnly && !!currentInterview, reports:reports.sort((a,b)=>b.at-a.at).slice(0,50) };
}
function cleanHistory(rows, now = Date.now()) {
  const out = [];
  for (const r of (Array.isArray(rows) ? rows : []).slice(0, 300)) {
    if (!r || !POSTS.some((p) => p.id === r.post) || !['ofc','interview'].includes(r.kind) || !isIso(r.date) || !WAIT_COLUMNS.includes(r.visa)) continue;
    if (!Number.isFinite(r.at) || r.at > now + 60000 || now - r.at > 30 * DAY_MS) continue;
    out.push({ post:r.post, kind:r.kind, date:r.date, visa:r.visa, at:r.at });
  }
  return out.sort((a,b)=>b.at-a.at).slice(0,100);
}
function recordHistory(previous, matches, visa, now = Date.now()) {
  const rows = cleanHistory(previous, now);
  for (const m of matches) {
    if (!POSTS.some((p) => p.id === m.post) || !['ofc','interview'].includes(m.kind) || !isIso(m.date)) continue;
    // Record a sighting at most once per unique date/city/type in a 15-minute window.
    if (rows.some((r) => r.post === m.post && r.kind === m.kind && r.date === m.date && r.visa === visa && now-r.at < 15*60000)) continue;
    rows.push({ post:m.post, kind:m.kind, date:m.date, visa, at:now });
  }
  return cleanHistory(rows, now);
}
function daysBetween(a,b) { return (Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z')) / DAY_MS; }
// The only live data retrieval is a user-triggered GET of the public State Department page.
// No cookies, accounts, third-party APIs or scheduling website requests.
const MONTH_NAMES = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const OFFICIAL_POST_NAMES = {
  'chennai (madras)':'CHENNAI','chennai':'CHENNAI','mumbai (bombay)':'MUMBAI','mumbai':'MUMBAI',
  'kolkata':'KOLKATA','hyderabad':'HYDERABAD','new delhi':'NEW DELHI'
};
function cellText(html) {
  return String(html).replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|#160);/gi,' ').replace(/&(?:lt|#60|#x3c);/gi,'<').replace(/&(?:gt|#62|#x3e);/gi,'>').replace(/\s+/g,' ').trim();
}
function waitCell(text) {
  if (/^(?:NA|N\/A)$/i.test(text)) return null;
  if (/^<\s*0\.5\s+months?$/i.test(text)) return '<0.5';
  const m = /^(\d+(?:\.5)?)\s+months?$/i.exec(text);
  return m && Number(m[1])<=120 ? Number(m[1]) : undefined;
}
function cleanWaitSnapshot(snapshot, now=Date.now()) {
  if (!snapshot || !isIso(snapshot.asOf) || snapshot.asOf<WAIT_AS_OF || snapshot.asOf>indiaDate(now) || !Array.isArray(snapshot.rows) || snapshot.rows.length!==5) return null;
  const seen=new Set(); const rows=[];
  const allowed=(x)=>x===null || x==='<0.5' || typeof x==='number' && Number.isFinite(x) && x>=0 && x<=120 && Number.isInteger(x*2);
  for(const r of snapshot.rows) {
    if(!r||!POSTS.some(p=>p.id===r.post)||seen.has(r.post)||!Array.isArray(r.next)||r.next.length!==4||!r.next.every(allowed)||!allowed(r.average)) return null;
    seen.add(r.post); rows.push({post:r.post,average:r.average,next:r.next.slice()});
  }
  return {asOf:snapshot.asOf,rows};
}
function parseOfficialWaitHtml(html, now=Date.now()) {
  const s=String(html);
  if(s.length>3000000) throw new Error('Public wait-time page is unexpectedly large.');
  const stamp=/Last\s+updated:\s*(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{4})/i.exec(cellText(s));
  if(!stamp) throw new Error('No dated publication stamp found on the official table.');
  const month=MONTH_NAMES.indexOf(stamp[2].toUpperCase())+1;
  const asOf=stamp[3]+'-'+String(month).padStart(2,'0')+'-'+stamp[1].padStart(2,'0');
  const rows=[];
  // Accept only the official full six-column row shape and known India post names.
  for (const table of s.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const text=cellText(table[1]);
    if(!/B1\s*\/\s*B2/i.test(text)||!/next available appointment/i.test(text)||!/average wait/i.test(text)) continue;
    const candidate=[];
    for (const row of table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells=[...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(x=>cellText(x[1]));
      const post=OFFICIAL_POST_NAMES[String(cells[0]||'').toLowerCase()];
      if(!post) continue;
      if(cells.length!==6) throw new Error('Official wait-time table has an unexpected column structure.');
      const values=cells.slice(1).map(waitCell);
      if(values.some(x=>x===undefined)) throw new Error('Official wait-time table contains an unrecognized estimate.');
      candidate.push({post,average:values[0],next:values.slice(1)});
    }
    if(candidate.length) { rows.push(...candidate); break; }
  }
  const snapshot=cleanWaitSnapshot({asOf,rows},now);
  if(!snapshot) throw new Error('Official snapshot incomplete, invalid or older than the bundled publication.');
  return snapshot;
}

function slotInsights(cfg, history, now = Date.now(), cachedSnapshot = null) {
  const p = cleanPlan(cfg.planning, now);
  const index = WAIT_COLUMNS.indexOf(p.visa);
  const snapshot = cleanWaitSnapshot(cachedSnapshot,now);
  const asOf = snapshot?.asOf || WAIT_AS_OF;
  const sourceRows = snapshot ? snapshot.rows.map(r=>({...r,visitorAverage:r.average===null?null:r.average==='<0.5'?'Under 0.5 month':r.average+' months'})) : WAIT_ROWS;
  const waits = sourceRows.filter((r) => cfg.posts.includes(r.post)).map((r) => ({
    post:r.post, estimate:r.next[index] ?? null, visitorAverage:index===0 ? r.visitorAverage : null
  })).sort((a,b)=>(a.estimate===null?Infinity:a.estimate==='<0.5'?0.49:a.estimate)-(b.estimate===null?Infinity:b.estimate==='<0.5'?0.49:b.estimate));
  const ageDays = Math.max(0, daysBetween(asOf, indiaDate(now)));
  const today = indiaDate(now);
  const rows = cleanHistory(history, now).filter((r) => r.visa === p.visa && cfg.posts.includes(r.post) && r.date >= today && inRange(r.date,cfg.from,cfg.to));
  const reports = p.reports.filter((r) => r.visa === p.visa && cfg.posts.includes(r.post) && (!r.date || (r.date >= today && inRange(r.date,cfg.from,cfg.to))) && (r.kind === 'unknown' || r.kind === 'ofc' && cfg.wantOfc || r.kind === 'interview' && cfg.wantInterview))
    .map((r) => ({ ...r, ageMin:Math.max(0, Math.floor((now-r.at)/60000)), freshness:now-r.at <= 15*60000 ? 'recent' : now-r.at <= 60*60000 ? 'aging' : 'stale' }));
  const eligible = rows.filter((r) => now-r.at <= 60*60000);
  const ofcs = eligible.filter((r) => r.kind==='ofc');
  const interviews = eligible.filter((r) => r.kind==='interview');
  const pairs = [];
  const seenPairs = new Set();
  if (cfg.wantOfc && cfg.wantInterview && p.visa !== 'Interview waiver') {
    for (const i of interviews) {
      if (p.earlierOnly && i.date >= p.currentInterview) continue;
      for (const o of ofcs) {
        const gap = daysBetween(o.date,i.date);
        if (o.post !== i.post || gap < 1 || gap > p.maxGap) continue;
        const key = [i.post,o.date,i.date].join('|');
        if (seenPairs.has(key)) continue; seenPairs.add(key);
        pairs.push({ post:i.post, ofc:o.date, interview:i.date, gap, ageMin:Math.floor((now-Math.min(o.at,i.at))/60000), daysEarlier:p.currentInterview ? daysBetween(i.date,p.currentInterview) : null });
      }
    }
  }
  pairs.sort((a,b)=>a.interview.localeCompare(b.interview)||a.gap-b.gap);
  return { waits, asOf, source:WAIT_SOURCE, cached:!!snapshot, ageDays, stale:ageDays>35, reports, history:rows.slice(0,20), pairs:pairs.slice(0,8), plan:p };
}

module.exports = { PORTAL_URL, schedulingHost, journeyStage, cleanWaitSnapshot, parseOfficialWaitHtml, WAIT_COLUMNS, WAIT_SOURCE, WAIT_AS_OF, cleanPlan, cleanHistory, recordHistory, slotInsights, indiaDate, calendarState, POSTS, DEFAULTS, SCHED_HOSTS, postFor, sanitize, nextDelayMs, inQuietHours, classify, findMatches, inRange, addDays, pairingNote, budget, notifyText };
