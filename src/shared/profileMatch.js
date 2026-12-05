'use strict';
/**
 * Normalization-aware matching of the user's profile values inside arbitrary text (form values, URLs,
 * page text). Used by the guard (detect profile data the agent is about to send) and by redaction
 * (hide profile values from cloud AIs). Pure functions, unit-tested.
 *
 * A profile value matches regardless of case, spacing and punctuation ("K1234567" ~ "K 123-4567"),
 * and ISO dates (YYYY-MM-DD, the profile format) also match in the common page formats:
 * DD/MM/YYYY, MM/DD/YYYY, YYYY/MM/DD, DD.MM.YY, D/M/YYYY, "01 Feb 1990", "February 1, 1990", ...
 */
const { FIELDS } = require('./profileSchema');

const SELECT_KEYS = new Set(FIELDS.filter((f) => f.options).map((f) => f.key));
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** lower-case, accents folded, everything except letters and digits removed */
function normalize(s) {
  return String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function dateVariants(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso).trim());
  if (!m) return [];
  const [, y, mm, dd] = m; const y2 = y.slice(2); const d = String(Number(dd)); const mo = String(Number(mm));
  const long = MONTHS[Number(mm) - 1]; if (!long) return [];
  const short = long.slice(0, 3);
  const out = [
    y + mm + dd, dd + mm + y, mm + dd + y, dd + mm + y2, mm + dd + y2, y + dd + mm,
    d + mo + y, mo + d + y,
  ];
  for (const name of [long, short]) for (const day of [dd, d]) out.push(day + name + y, name + day + y, day + name + y2, y + name + day);
  return out;
}

/** All normalized forms a profile value may take on a page. */
function valueVariants(value) {
  const v = String(value ?? '').trim();
  const out = new Set();
  const n = normalize(v); if (n) out.add(n);
  for (const x of dateVariants(v)) out.add(x);
  return [...out];
}

const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Regex that finds the normalized form `n` in raw text with up to two separator chars between characters. */
function flexRegex(n) {
  return new RegExp(`(?<![\\p{L}\\p{N}])${[...n].map(esc).join('[^\\p{L}\\p{N}]{0,2}')}(?![\\p{L}\\p{N}])`, 'giu');
}

/** Is this value distinctive enough to be detected as "the user's data" (not e.g. "Male" or "14")? */
function detectable(key, value) {
  if (SELECT_KEYS.has(key)) return false;
  const n = normalize(value);
  if (n.length < 3) return false;
  if (/^\d+$/.test(n) && n.length < 5) return false;
  return true;
}

let cache = { sig: null, list: null };
/**
 * Matchers for a profile: [{key, n, re, detect}] sorted longest first.
 * `detect` = usable to decide that some text carries profile data (excludes option values and tiny values).
 */
function matchers(profile = {}) {
  let sig; try { sig = JSON.stringify(profile); } catch { sig = null; }
  if (sig && cache.sig === sig) return cache.list;
  const list = [];
  for (const [key, v] of Object.entries(profile || {})) {
    if (v == null || (typeof v !== 'string' && typeof v !== 'number')) continue;
    const raw = String(v).trim(); if (raw.length < 3) continue;
    const detect = detectable(key, raw);
    for (const n of valueVariants(raw)) if (n.length >= 3) list.push({ key, n, re: flexRegex(n), detect, value: raw });
  }
  list.sort((a, b) => b.n.length - a.n.length);
  if (sig) cache = { sig, list };
  return list;
}

/**
 * Profile keys whose values appear in `text` (normalization-aware).
 * opts.keys: optional Set/array restricting which keys count.
 */
function profileKeysIn(text, profile = {}, opts = {}) {
  const s = String(text ?? ''); if (!s.trim()) return [];
  const only = opts.keys ? new Set(opts.keys) : null;
  const found = new Set();
  for (const m of matchers(profile)) {
    if (!m.detect || found.has(m.key) || (only && !only.has(m.key))) continue;
    m.re.lastIndex = 0;
    if (m.re.test(s)) found.add(m.key);
  }
  return [...found];
}

/** Replace every profile value (any format) with {{profile.key}}. Returns {text, map}. */
function redactProfile(text, profile = {}) {
  let s = String(text ?? ''); const map = {};
  for (const m of matchers(profile)) {
    m.re.lastIndex = 0;
    if (!m.re.test(s)) continue;
    const ph = `{{profile.${m.key}}}`;
    m.re.lastIndex = 0;
    s = s.replace(m.re, ph); map[ph] = m.value;
  }
  return { text: s, map };
}

/** Decode a URL for inspection (percent-encoding, '+' as space). */
function decodeUrl(u) {
  let s = String(u ?? '');
  for (let i = 0; i < 2; i++) { try { s = decodeURIComponent(s.replace(/\+/g, ' ')); } catch { break; } }
  return s;
}

module.exports = { normalize, dateVariants, valueVariants, matchers, profileKeysIn, redactProfile, decodeUrl, SELECT_KEYS };
