'use strict';
/**
 * v0.3.1 pure helpers for custom form controls (no DOM): date formats per portal and per hint text,
 * split day/month/year controls, date-part option matching, and file-upload hints/checks.
 * The DOM mechanics (opening dropdowns, clicking calendar cells) live in preload/page-preload.js.
 */

const MON3 = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Typed-date defaults for portals we know (used only when the field itself gives no hint: no type=date,
 * placeholder, pattern, label or aria-describedby text). Heuristic, from the portals' visible hints; the
 * review table still shows every value before anything is typed.
 */
const PORTAL_DATE = [
  { re: /(^|\.)indianvisaonline\.gov\.in$/i, fmt: 'DD/MM/YYYY' },
  { re: /(^|\.)vfsglobal\.com$/i, fmt: 'DD/MM/YYYY' },
  { re: /(^|\.)france-visas\.gouv\.fr$/i, fmt: 'DD/MM/YYYY' },
  { re: /(^|\.)(canada\.ca|cic\.gc\.ca|ircc\.canada\.ca)$/i, fmt: 'YYYY-MM-DD' },
  { re: /(^|\.)gov\.uk$/i, fmt: 'SPLIT' }, // GOV.UK design system: separate Day / Month / Year inputs
  { re: /(^|\.)ceac\.state\.gov$/i, fmt: 'DD-MMM-YYYY' }, // plus split Day/Month/Year selects on DS-160
  { re: /(^|\.)(usvisascheduling\.com|ustraveldocs\.com)$/i, fmt: 'MM/DD/YYYY' },
  { re: /(^|\.)(immi\.homeaffairs\.gov\.au)$/i, fmt: 'DD MMM YYYY' },
];
function portalDateFormat(url) {
  let host = '';
  try { host = new URL(url).hostname; } catch { return null; }
  const p = PORTAL_DATE.find((x) => x.re.test(host));
  return p ? p.fmt : null;
}

// Order matters: longer/more specific patterns first.
const HINT_FORMATS = [
  [/\bYYYYMMDD\b/, 'YYYYMMDD'],
  [/\bDD-MMM-YYYY\b/, 'DD-MMM-YYYY'],
  [/\bDD MMM YYYY\b/, 'DD MMM YYYY'],
  [/\bMMM DD,? YYYY\b/, 'MMM DD, YYYY'],
  [/\bMM\/DD\/YYYY\b/, 'MM/DD/YYYY'],
  [/\bDD\/MM\/YYYY\b/, 'DD/MM/YYYY'],
  [/\bDD\.MM\.YYYY\b/, 'DD.MM.YYYY'],
  [/\bYYYY\/MM\/DD\b/, 'YYYY/MM/DD'],
  [/\bDD-MM-YYYY\b/, 'DD-MM-YYYY'],
  [/\bMM-DD-YYYY\b/, 'MM-DD-YYYY'],
  [/\bYYYY-MM-DD\b/, 'YYYY-MM-DD'],
  [/\bDD\/MM\/YY\b/, 'DD/MM/YY'],
  [/\bMM\/DD\/YY\b/, 'MM/DD/YY'],
];
/** Detect a date format from hint text such as "dd/mm/yyyy", "Format: DD.MM.YYYY" or "For example, 27 3 2007". */
function formatFromHint(text) {
  const h = String(text || '').toUpperCase().replace(/\bJJ\b/g, 'DD').replace(/\bAAAA\b/g, 'YYYY').replace(/\bTT\b/g, 'DD').replace(/\bJJJJ\b/g, 'YYYY');
  for (const [re, fmt] of HINT_FORMATS) if (re.test(h)) return fmt;
  // GOV.UK style example: "For example, 27 3 2007" (separate inputs)
  if (/FOR EXAMPLE,?\s+\d{1,2}\s+\d{1,2}\s+\d{4}/.test(h)) return 'SPLIT';
  // an example date in the hint: 31/12/1990 -> DD/MM/YYYY when unambiguous
  const ex = /\b(\d{1,2})([/.-])(\d{1,2})\2(\d{4})\b/.exec(h);
  if (ex) {
    const a = Number(ex[1]); const b = Number(ex[3]); const sep = ex[2];
    if (a > 12 && b <= 12) return `DD${sep}MM${sep}YYYY`;
    if (b > 12 && a <= 12) return `MM${sep}DD${sep}YYYY`;
  }
  if (/\b\d{4}-\d{2}-\d{2}\b/.test(h)) return 'YYYY-MM-DD';
  if (/\b\d{1,2}-(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)-\d{4}\b/.test(h)) return 'DD-MMM-YYYY';
  if (/\b\d{1,2} (JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]* \d{4}\b/.test(h)) return 'DD MMM YYYY';
  if (/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]* \d{1,2},? \d{4}\b/.test(h)) return 'MMM DD, YYYY';
  return null;
}

/** Which part of a date a single control holds, from its id/name/label (Day / Month / Year), or null. */
function datePart(f) {
  const raw = `${f.id || ''} ${f.name || ''}`;
  const m = /(Day|Month|Mon|Year|DD|MM|YYYY)(\]|\b|$)/.exec(raw.replace(/[\s_-]+$/g, ''));
  const lab = String(f.label || '').toLowerCase().trim();
  const fromRaw = m ? m[1].toLowerCase() : '';
  const s = fromRaw || (/^(day|dd)$/.test(lab) ? 'day' : /^(month|mm)$/.test(lab) ? 'month' : /^(year|yyyy)$/.test(lab) ? 'year' : '');
  if (/^(day|dd)$/.test(s)) return 'DD';
  if (/^(month|mon|mm)$/.test(s)) return 'MM';
  if (/^(year|yyyy)$/.test(s)) return 'YYYY';
  // name like "dob-day", "passport_expiry[day]"
  const n = raw.toLowerCase();
  if (/[\W_](day|dd)\]?\s*$/.test(n)) return 'DD';
  if (/[\W_](month|mm)\]?\s*$/.test(n)) return 'MM';
  if (/[\W_](year|yyyy)\]?\s*$/.test(n)) return 'YYYY';
  return null;
}

/** Group controls that form one split date (same prefix + Day/Month/Year). Returns [{prefix, day, month, year}] of fids. */
function splitDateGroups(fields) {
  const groups = new Map();
  for (const f of fields || []) {
    const part = datePart(f); if (!part) continue;
    const key = String(f.id || f.name || '').replace(/(Day|Month|Mon|Year|DD|MM|YYYY)\]?$/i, '').replace(/[[\]_-]+$/, '').replace(/^(ddl|tbx|txt|sel)/i, '') || f.section || '?';
    let g = groups.get(key); if (!g) { g = { prefix: key }; groups.set(key, g); }
    g[{ DD: 'day', MM: 'month', YYYY: 'year' }[part]] = f.fid;
  }
  return [...groups.values()].filter((g) => [g.day, g.month, g.year].filter(Boolean).length >= 2);
}

function parseISO(v) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || '').trim()); return m ? { y: m[1], m: m[2], d: m[3] } : null; }

/** Format an ISO date. Supports the formats returned by formatFromHint plus parts DD / MM / YYYY. */
function formatDate(iso, fmt) {
  const p = parseISO(iso); if (!p) return iso;
  const mi = Number(p.m) - 1; const mon = MON3[mi]; const monT = mon[0] + mon.slice(1).toLowerCase();
  switch (fmt) {
    case 'DD-MMM-YYYY': return `${p.d}-${mon}-${p.y}`;
    case 'DD MMM YYYY': return `${p.d} ${monT} ${p.y}`;
    case 'MMM DD, YYYY': return `${monT} ${p.d}, ${p.y}`;
    case 'MM/DD/YYYY': return `${p.m}/${p.d}/${p.y}`;
    case 'DD/MM/YYYY': return `${p.d}/${p.m}/${p.y}`;
    case 'DD.MM.YYYY': return `${p.d}.${p.m}.${p.y}`;
    case 'DD-MM-YYYY': return `${p.d}-${p.m}-${p.y}`;
    case 'MM-DD-YYYY': return `${p.m}-${p.d}-${p.y}`;
    case 'YYYY/MM/DD': return `${p.y}/${p.m}/${p.d}`;
    case 'YYYYMMDD': return `${p.y}${p.m}${p.d}`;
    case 'DD/MM/YY': return `${p.d}/${p.m}/${p.y.slice(2)}`;
    case 'MM/DD/YY': return `${p.m}/${p.d}/${p.y.slice(2)}`;
    case 'DD': return p.d;
    case 'MM': return p.m;
    case 'YYYY': return p.y;
    default: return iso;
  }
}

/** Parse a formatted date back to ISO (used to drive calendar widgets). Returns null if it does not parse. */
function parseDate(s, fmt) {
  const v = String(s || '').trim();
  if (parseISO(v)) return v;
  const monIdx = (t) => { const i = MON3.indexOf(String(t).slice(0, 3).toUpperCase()); return i < 0 ? null : i + 1; };
  const iso = (y, m, d) => { y = Number(y); m = Number(m); d = Number(d); if (y < 100) y += y > 50 ? 1900 : 2000; if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null; return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };
  let m;
  switch (fmt) {
    case 'MM/DD/YYYY': case 'MM-DD-YYYY': case 'MM/DD/YY': m = /^(\d{1,2})\D(\d{1,2})\D(\d{2,4})$/.exec(v); return m && iso(m[3], m[1], m[2]);
    case 'YYYY/MM/DD': m = /^(\d{4})\D(\d{1,2})\D(\d{1,2})$/.exec(v); return m && iso(m[1], m[2], m[3]);
    case 'YYYYMMDD': m = /^(\d{4})(\d{2})(\d{2})$/.exec(v); return m && iso(m[1], m[2], m[3]);
    case 'DD-MMM-YYYY': case 'DD MMM YYYY': m = /^(\d{1,2})[\s-]([A-Za-z]{3,})[\s-](\d{4})$/.exec(v); return m && monIdx(m[2]) && iso(m[3], monIdx(m[2]), m[1]);
    case 'MMM DD, YYYY': m = /^([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})$/.exec(v); return m && monIdx(m[1]) && iso(m[3], monIdx(m[1]), m[2]);
    default: m = /^(\d{1,2})\D(\d{1,2})\D(\d{2,4})$/.exec(v); return m && iso(m[3], m[2], m[1]);
  }
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/**
 * Pick the option of a Day / Month / Year select for an ISO date. Day options may be "5" or "05";
 * month options may be numbers, "Mar", "MAR", "March" (by value or label). Returns the option or null.
 */
function datePartOption(options, part, iso) {
  const p = parseISO(iso); if (!p || !options) return null;
  const opts = options.filter((o) => (o.value || o.label) && !/^(day|month|year|dd|mm|yyyy|select|--|-)/i.test(norm(o.label) || norm(o.value)) || /^\d+$/.test(o.value));
  const eqNum = (x, n) => /^\d+$/.test(String(x).trim()) && Number(x) === Number(n);
  if (part === 'DD') return opts.find((o) => eqNum(o.value, p.d)) || opts.find((o) => eqNum(o.label, p.d)) || null;
  if (part === 'YYYY') return opts.find((o) => String(o.value).trim() === p.y) || opts.find((o) => String(o.label).trim() === p.y) || null;
  if (part === 'MM') {
    const mi = Number(p.m) - 1; const names = [MON3[mi].toLowerCase(), MONTH_NAMES[mi].toLowerCase()];
    return opts.find((o) => names.includes(norm(o.label)) || names.includes(norm(o.value)))
      || opts.find((o) => eqNum(o.value, p.m) && (!o.label || eqNum(o.label, p.m) || names.some((n) => norm(o.label).startsWith(n.slice(0, 3)))))
      || opts.find((o) => eqNum(o.label, p.m))
      || opts.find((o) => norm(o.label).startsWith(names[0]))
      || null;
  }
  return null;
}

// ---------- file uploads ----------
const DOC_HINTS = [
  { docType: 'resume', re: /\bcv\b|curriculum vitae|r[eé]sum[eé]/ },
  { docType: 'cover_letter', re: /cover[ _-]?letter/ },
  { docType: 'supporting_statement', re: /supporting[ _-]?(statement|document)|selection criteria|personal statement/ },
  { docType: 'reference', re: /reference[ _-]?letter|referee|employment reference/ },
  { docType: 'qualification', re: /qualification|certificate|transcript|registration certificate/ },
  { docType: 'passport_photo', re: /photo|photograph|picture|selfie|facial image/ },
  { docType: 'passport', re: /passport|travel document|bio ?data/ },
  { docType: 'bank_statement', re: /bank|financial|funds|statement/ },
  { docType: 'itinerary', re: /itinerary|flight|ticket|travel plan/ },
  { docType: 'hotel', re: /hotel|accommodation|booking/ },
  { docType: 'previous_visa', re: /previous visa|prior visa|old visa/ },
  { docType: 'employment_letter', re: /employ|noc|leave letter|salary slip|pay ?slip/ },
  { docType: 'invitation', re: /invitation|invite/ },
];
/** Parse a size like "max 2 MB", "up to 500KB", "less than 1.5 mb" from label/hint text; bytes or null. */
function sizeLimitFrom(text) {
  const m = /(?:max(?:imum)?|up to|not (?:more|larger|exceed)\w*(?: than)?|less than|under|<=?|limit)\s*(?:size\s*)?(?:of\s*)?:?\s*(\d+(?:\.\d+)?)\s*(kb|mb|k|m)\b/i.exec(String(text || ''))
    || /(\d+(?:\.\d+)?)\s*(kb|mb)\s*(?:max|maximum|limit)/i.exec(String(text || ''));
  if (!m) return null;
  const n = Number(m[1]); const u = m[2].toLowerCase();
  return Math.round(n * (u.startsWith('k') ? 1024 : 1024 * 1024));
}
/** Normalise an accept attribute into extensions and MIME patterns. */
function parseAccept(accept) {
  const parts = String(accept || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return { exts: parts.filter((p) => p.startsWith('.')).map((p) => p.slice(1)), mimes: parts.filter((p) => p.includes('/')) };
}
const EXT_MIME = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', rtf: 'application/rtf', txt: 'text/plain', csv: 'text/csv', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
/** Hints for one file field: {accept:{exts,mimes}, maxBytes, docType, label}. */
function fileHints(f) {
  const text = `${f.label || ''} ${f.hint || ''} ${f.name || ''} ${f.id || ''}`;
  const n = text.toLowerCase();
  const d = DOC_HINTS.find((x) => x.re.test(n));
  let accept = parseAccept(f.accept);
  if (!accept.exts.length && !accept.mimes.length) {
    const exts = [];
    if (/\bpdf\b/.test(n)) exts.push('pdf');
    if (/\bjpe?g\b/.test(n)) exts.push('jpg', 'jpeg');
    if (/\bpng\b/.test(n)) exts.push('png');
    for (const e of ['docx', 'doc', 'rtf', 'txt', 'csv', 'xlsx']) if (new RegExp('\\b' + e + '\\b').test(n)) exts.push(e);
    accept = { exts, mimes: [] };
  }
  return { accept, maxBytes: sizeLimitFrom(text), docType: d ? d.docType : null, label: f.label || '', multiple: !!f.multiple };
}
/** Dialog filters for Electron's showOpenDialog from hints. */
function dialogFilters(h) {
  const exts = new Set(h.accept.exts);
  for (const m of h.accept.mimes) {
    if (m === 'image/*') ['jpg', 'jpeg', 'png', 'webp'].forEach((e) => exts.add(e));
    for (const [e, mm] of Object.entries(EXT_MIME)) if (mm === m) exts.add(e);
  }
  const list = [...exts];
  return list.length ? [{ name: 'Accepted files', extensions: list }, { name: 'All files', extensions: ['*'] }] : [{ name: 'All files', extensions: ['*'] }];
}
/** Check a chosen file against the field's hints. {ok, problems:[...]} (problems are shown; the user can still decide). */
function checkFile({ name, size }, h) {
  const problems = [];
  const ext = String(name || '').toLowerCase().split('.').pop();
  const allowed = new Set(h.accept.exts);
  for (const m of h.accept.mimes) for (const [e, mm] of Object.entries(EXT_MIME)) if (mm === m || (m.endsWith('/*') && mm.startsWith(m.slice(0, -1)))) allowed.add(e);
  if (allowed.size && !allowed.has(ext)) problems.push(`The page accepts ${[...allowed].join(', ')}; this file is .${ext}.`);
  if (h.maxBytes && size > h.maxBytes) problems.push(`The page says the limit is ${fmtBytes(h.maxBytes)}; this file is ${fmtBytes(size)}.`);
  if (/\.(exe|bat|cmd|ps1|js|vbs|msi|scr|com|sh)$/i.test(name || '')) problems.push('Executable files are never uploaded.');
  return { ok: problems.length === 0, blocked: /Executable/.test(problems.join(' ')), problems };
}
function fmtBytes(n) { return n >= 1048576 ? `${(n / 1048576).toFixed(n % 1048576 ? 1 : 0)} MB` : `${Math.round(n / 1024)} KB`; }
/** Rank already-attached files (from the chat) for a file field: best docType match first. */
function suggestFiles(h, attached) {
  return (attached || []).filter((a) => a.filePath).map((a) => {
    let score = 0;
    if (h.docType && a.docType === h.docType) score += 3;
    if (h.docType === 'passport_photo' && a.kind === 'image') score += 1;
    const c = checkFile({ name: a.name, size: a.size }, h);
    if (c.ok) score += 1; else if (c.blocked) score = -99;
    return { ...a, score, check: c };
  }).filter((a) => a.score > 0).sort((a, b) => b.score - a.score);
}

module.exports = { portalDateFormat, formatFromHint, datePart, splitDateGroups, formatDate, parseDate, datePartOption, fileHints, dialogFilters, checkFile, sizeLimitFrom, parseAccept, suggestFiles, fmtBytes, MON3, MONTH_NAMES };
