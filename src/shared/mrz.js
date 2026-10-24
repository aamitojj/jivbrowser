'use strict';
/**
 * ICAO 9303 machine-readable-zone (MRZ) parser for passports (TD3, 2x44) and ID cards (TD1 3x30, TD2 2x36).
 * Validates every check digit and repairs typical OCR confusions (0/O, 1/I, 2/Z, 5/S, 8/B, 6/G)
 * position-by-position, using the check digits to choose between alternatives.
 * Pure function; no I/O. Output feeds the profile importer (always shown for review before saving).
 */

const W = [7, 3, 1];
function charValue(c) {
  if (c === '<') return 0;
  if (c >= '0' && c <= '9') return c.charCodeAt(0) - 48;
  if (c >= 'A' && c <= 'Z') return c.charCodeAt(0) - 55;
  return -1;
}
function checkDigit(s) {
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    const v = charValue(s[i]);
    if (v < 0) return -1;
    sum += v * W[i % 3];
  }
  return sum % 10;
}

const TO_DIGIT = { O: '0', Q: '0', D: '0', I: '1', L: '1', Z: '2', S: '5', B: '8', G: '6', T: '7' };
const TO_ALPHA = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 8: 'B', 6: 'G', 7: 'Z', 4: 'A' };
const AMBIG = { 0: 'O', O: '0', 1: 'I', I: '1', 2: 'Z', Z: '2', 5: 'S', S: '5', 8: 'B', B: '8', 6: 'G', G: '6', 7: 'Z' };

const digits = (s) => s.replace(/./g, (c) => TO_DIGIT[c] || c);
const alphas = (s) => s.replace(/./g, (c) => TO_ALPHA[c] || c);

/** Try to make `field` satisfy `check` by swapping ambiguous characters (max 2^6 combos). */
function repairAlnum(field, check) {
  if (checkDigit(field) === Number(check)) return { value: field, ok: true };
  const pos = [];
  for (let i = 0; i < field.length && pos.length < 6; i++) if (AMBIG[field[i]]) pos.push(i);
  for (let mask = 1; mask < 1 << pos.length; mask++) {
    const arr = field.split('');
    pos.forEach((p, j) => { if (mask & (1 << j)) arr[p] = AMBIG[arr[p]]; });
    const cand = arr.join('');
    if (checkDigit(cand) === Number(check)) return { value: cand, ok: true, repaired: true };
  }
  return { value: field, ok: false };
}

function cleanLine(l) {
  return String(l).toUpperCase().replace(/[«‹]/g, '<').replace(/\s+/g, '').replace(/[^A-Z0-9<]/g, '<');
}

/** Find MRZ lines in free OCR text. Returns array of cleaned lines (2 or 3) or null. */
function findMrzLines(text) {
  const lines = String(text || '').split(/\r?\n/).filter((raw) => {
    const t = raw.replace(/\s+/g, '').toUpperCase();
    if (t.length < 28 || !/[<«‹]/.test(t)) return false;
    const good = (t.match(/[A-Z0-9<«‹]/g) || []).length;
    return good / t.length >= 0.92 && raw.trim().split(/\s+/).length <= 4;
  }).map(cleanLine);
  // TD3: two lines ~44 chars, first starts with P
  for (let i = 0; i + 1 < lines.length; i++) {
    const a = lines[i], b = lines[i + 1];
    if (/^P/.test(a) && a.length >= 40 && b.length >= 40) return [fit(a, 44), fit(b, 44)];
  }
  for (let i = 0; i + 2 < lines.length; i++) {
    if (lines[i].length >= 28 && lines[i + 1].length >= 28 && lines[i + 2].length >= 28 && /^[IAC]/.test(lines[i])) return [fit(lines[i], 30), fit(lines[i + 1], 30), fit(lines[i + 2], 30)];
  }
  for (let i = 0; i + 1 < lines.length; i++) {
    const a = lines[i], b = lines[i + 1];
    if (/^[IAC]/.test(a) && a.length >= 34 && b.length >= 34) return [fit(a, 36), fit(b, 36)];
  }
  return null;
}
function fit(l, n) { return l.length >= n ? l.slice(0, n) : l + '<'.repeat(n - l.length); }

function yymmdd(s, { future = false } = {}) {
  if (!/^\d{6}$/.test(s)) return null;
  const yy = Number(s.slice(0, 2)), mm = s.slice(2, 4), dd = s.slice(4, 6);
  if (Number(mm) < 1 || Number(mm) > 12 || Number(dd) < 1 || Number(dd) > 31) return null;
  const nowYY = new Date().getUTCFullYear() % 100;
  // birth dates: never in the future; expiry dates: assume 20xx unless clearly far past
  const century = future ? (yy < 70 ? 2000 : 1900) : (yy > nowYY ? 1900 : 2000);
  return `${century + yy}-${mm}-${dd}`;
}

function names(field) {
  const [sur, giv = ''] = field.replace(/<+$/, '').split('<<');
  const tidy = (s) => s.replace(/</g, ' ').replace(/\s+/g, ' ').trim();
  return { surname: tidy(sur || ''), givenNames: tidy(giv) };
}
const sexOf = (c) => (c === 'M' ? 'Male' : c === 'F' ? 'Female' : c === '<' || c === 'X' ? 'Unspecified' : null);

function parseTD3(l1, l2) {
  const checks = {};
  const docType = l1.slice(0, 2).replace(/<$/, '');
  const issuing = alphas(l1.slice(2, 5));
  const nm = names(l1.slice(5));
  const num = repairAlnum(l2.slice(0, 9), digits(l2[9]));
  checks.documentNumber = num.ok;
  const nationality = alphas(l2.slice(10, 13));
  const dob = digits(l2.slice(13, 19)); checks.dateOfBirth = checkDigit(dob) === Number(digits(l2[19]));
  const sex = l2[20] === 'P' ? 'F' : l2[20]; // common OCR slip
  const exp = digits(l2.slice(21, 27)); checks.expiryDate = checkDigit(exp) === Number(digits(l2[27]));
  const opt = repairAlnum(l2.slice(28, 42), l2[42] === '<' ? '0' : digits(l2[42]));
  checks.personalNumber = opt.ok || /^<+$/.test(l2.slice(28, 43));
  const composite = num.value + digits(l2[9]) + dob + digits(l2[19]) + exp + digits(l2[27]) + opt.value + (l2[42] === '<' ? '<' : digits(l2[42]));
  checks.composite = checkDigit(composite) === Number(digits(l2[43]));
  return {
    format: 'TD3', documentType: docType, issuingCountry: issuing, surname: nm.surname, givenNames: nm.givenNames,
    documentNumber: num.value.replace(/<+$/, ''), nationality, dateOfBirth: yymmdd(dob), sex: sexOf(sex),
    expiryDate: yymmdd(exp, { future: true }), personalNumber: opt.value.replace(/<+/g, ' ').trim(), checks,
    valid: Object.values(checks).every(Boolean), lines: [l1, l2],
  };
}

function parseTD1(l1, l2, l3) {
  const checks = {};
  const num = repairAlnum(l1.slice(5, 14), digits(l1[14])); checks.documentNumber = num.ok;
  const dob = digits(l2.slice(0, 6)); checks.dateOfBirth = checkDigit(dob) === Number(digits(l2[6]));
  const exp = digits(l2.slice(8, 14)); checks.expiryDate = checkDigit(exp) === Number(digits(l2[14]));
  const composite = l1.slice(5, 30) + l2.slice(0, 7) + l2.slice(8, 15) + l2.slice(18, 29);
  checks.composite = checkDigit(composite.replace(l1.slice(5, 14), num.value)) === Number(digits(l2[29]));
  const nm = names(l3);
  return {
    format: 'TD1', documentType: l1.slice(0, 2).replace(/<$/, ''), issuingCountry: alphas(l1.slice(2, 5)), documentNumber: num.value.replace(/<+$/, ''),
    dateOfBirth: yymmdd(dob), sex: sexOf(l2[7]), expiryDate: yymmdd(exp, { future: true }), nationality: alphas(l2.slice(15, 18)),
    surname: nm.surname, givenNames: nm.givenNames, personalNumber: l1.slice(15, 30).replace(/<+/g, ' ').trim(), checks,
    valid: Object.values(checks).every(Boolean), lines: [l1, l2, l3],
  };
}

function parseTD2(l1, l2) {
  const checks = {};
  const nm = names(l1.slice(5));
  const num = repairAlnum(l2.slice(0, 9), digits(l2[9])); checks.documentNumber = num.ok;
  const dob = digits(l2.slice(13, 19)); checks.dateOfBirth = checkDigit(dob) === Number(digits(l2[19]));
  const exp = digits(l2.slice(21, 27)); checks.expiryDate = checkDigit(exp) === Number(digits(l2[27]));
  return {
    format: 'TD2', documentType: l1.slice(0, 2).replace(/<$/, ''), issuingCountry: alphas(l1.slice(2, 5)), surname: nm.surname, givenNames: nm.givenNames,
    documentNumber: num.value.replace(/<+$/, ''), nationality: alphas(l2.slice(10, 13)), dateOfBirth: yymmdd(dob), sex: sexOf(l2[20]),
    expiryDate: yymmdd(exp, { future: true }), checks, valid: Object.values(checks).every(Boolean), lines: [l1, l2],
  };
}

/** Parse MRZ from OCR text or explicit lines. Returns parsed object or null. */
function parseMrz(input) {
  const lines = Array.isArray(input) ? input.map(cleanLine) : findMrzLines(input);
  if (!lines) return null;
  if (lines.length === 2 && lines[0].length === 44) return parseTD3(lines[0], fit(lines[1], 44));
  if (lines.length === 3) return parseTD1(fit(lines[0], 30), fit(lines[1], 30), fit(lines[2], 30));
  if (lines.length === 2 && lines[0].length === 36) return parseTD2(lines[0], fit(lines[1], 36));
  if (lines.length === 2) return parseTD3(fit(lines[0], 44), fit(lines[1], 44));
  return null;
}

/** ISO 3166 alpha-3 -> country name for common codes (falls back to the code). */
const A3 = { IND: 'India', USA: 'United States', GBR: 'United Kingdom', PAK: 'Pakistan', BGD: 'Bangladesh', NPL: 'Nepal', LKA: 'Sri Lanka', CHN: 'China', JPN: 'Japan', CAN: 'Canada', AUS: 'Australia', DEU: 'Germany', D: 'Germany', FRA: 'France', ITA: 'Italy', ESP: 'Spain', NLD: 'Netherlands', ARE: 'United Arab Emirates', SAU: 'Saudi Arabia', NGA: 'Nigeria', PHL: 'Philippines', IDN: 'Indonesia', BRA: 'Brazil', MEX: 'Mexico', RUS: 'Russia', TUR: 'Turkey', EGY: 'Egypt', ZAF: 'South Africa', KEN: 'Kenya', THA: 'Thailand', VNM: 'Vietnam', MYS: 'Malaysia', SGP: 'Singapore', KOR: 'South Korea', IRL: 'Ireland', NZL: 'New Zealand', UTO: 'Utopia (ICAO specimen)' };
const countryName = (c) => A3[String(c || '').replace(/<+/g, '')] || String(c || '').replace(/<+/g, '');

/** Map a parsed MRZ to profile keys. */
function mrzToProfile(m) {
  if (!m) return {};
  const out = {
    surname: m.surname, givenNames: m.givenNames, passportNumber: m.documentNumber, nationality: countryName(m.nationality),
    dateOfBirth: m.dateOfBirth, sex: m.sex && m.sex !== 'Unspecified' ? m.sex : undefined, passportExpiryDate: m.expiryDate,
    passportIssuingCountry: countryName(m.issuingCountry), passportType: m.documentType && m.documentType.startsWith('P') ? 'Regular / Ordinary' : undefined,
  };
  for (const k of Object.keys(out)) if (!out[k]) delete out[k];
  return out;
}

module.exports = { parseMrz, findMrzLines, checkDigit, mrzToProfile, countryName, repairAlnum };
