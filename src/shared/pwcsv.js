'use strict';
/**
 * Password CSV import (Chrome, Edge, Firefox exports). Pure functions, unit-tested.
 * Runs in the MAIN process only. Plaintext passwords never leave it: the renderer gets masked reviews.
 *
 *  Chrome / Edge : name,url,username,password,note
 *  Firefox       : "url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"
 */
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_ROWS = 50000;

/** RFC 4180 parser: quoted fields, "" escapes, commas and newlines in quotes, CRLF/LF/CR, leading BOM. */
function parseCSV(text) {
  let s = String(text == null ? '' : text);
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const rows = []; let row = []; let f = ''; let i = 0; let inQ = false; let any = false;
  while (i < s.length) {
    const c = s[i];
    if (inQ) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i += 2; continue; } inQ = false; i++; continue; }
      f += c; i++; continue;
    }
    if (c === '"') { inQ = true; any = true; i++; continue; }
    if (c === ',') { row.push(f); f = ''; any = true; i++; continue; }
    if (c === '\r' || c === '\n') {
      row.push(f); f = '';
      if (any || row.length > 1 || row[0] !== '') rows.push(row);
      row = []; any = false;
      i += c === '\r' && s[i + 1] === '\n' ? 2 : 1;
      if (rows.length > MAX_ROWS) throw new Error(`Too many rows (over ${MAX_ROWS}).`);
      continue;
    }
    f += c; any = true; i++;
  }
  if (inQ) throw new Error('The file ends inside a quoted field (it may be cut off).');
  row.push(f);
  if (any || row.length > 1 || row[0] !== '') rows.push(row);
  return rows;
}

/** Which browser made the file, from its header row. */
function detectFormat(header) {
  const h = (header || []).map((x) => String(x).trim().toLowerCase());
  const has = (...k) => k.every((x) => h.includes(x));
  if (has('url', 'username', 'password') && (h.includes('httprealm') || h.includes('formactionorigin') || h.includes('guid'))) return 'firefox';
  if (has('name', 'url', 'username', 'password')) return 'chrome'; // Edge uses the same columns
  if (has('url', 'username', 'password')) return 'generic';
  return null;
}

/** https://a.example/login?x → https://a.example. null for non-http(s). */
function originOf(u) {
  try { const x = new URL(String(u).trim()); if (x.protocol !== 'http:' && x.protocol !== 'https:') return null; return x.origin; } catch { return null; }
}

/**
 * Parse an exported file into rows {line, origin, username, password} and skipped rows {line, reason, url}.
 * Skipped reasons: 'android' (android:// app logins), 'not-web' (other schemes), 'no-password', 'bad-url', 'too-long'.
 */
function parseExport(text) {
  if (String(text || '').length > MAX_BYTES) throw new Error('The file is too large for a password export.');
  const rows = parseCSV(text);
  if (!rows.length) throw new Error('The file is empty.');
  const format = detectFormat(rows[0]);
  if (!format) throw new Error('This does not look like a Chrome, Edge or Firefox password export (no url, username and password columns).');
  const hdr = rows[0].map((x) => String(x).trim().toLowerCase());
  const col = (n) => hdr.indexOf(n);
  const iu = col('url'); const iun = col('username'); const ip = col('password'); const iform = col('formactionorigin');
  const entries = []; const skipped = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length === 1 && row[0].trim() === '') continue;
    const url = String(row[iu] || '').trim();
    const username = String(row[iun] || '');
    const password = String(row[ip] || '');
    const line = r + 1;
    const shownUrl = url.slice(0, 200);
    if (/^android:\/\//i.test(url)) { skipped.push({ line, reason: 'android', url: shownUrl, username: username.slice(0, 200) }); continue; }
    let origin = originOf(url);
    if (!origin && iform >= 0) origin = originOf(row[iform]);
    if (!origin) { skipped.push({ line, reason: /^[a-z][a-z0-9+.-]*:/i.test(url) ? 'not-web' : 'bad-url', url: shownUrl, username: username.slice(0, 200) }); continue; }
    if (!password) { skipped.push({ line, reason: 'no-password', url: shownUrl, username: username.slice(0, 200) }); continue; }
    if (password.length > 1000 || username.length > 300) { skipped.push({ line, reason: 'too-long', url: shownUrl, username: username.slice(0, 200) }); continue; }
    entries.push({ line, origin, username, password });
  }
  return { format, entries, skipped, total: rows.length - 1 };
}

/**
 * Compare parsed entries with the saved store.
 * existing: (origin, username) => saved password string or null (main process only).
 * Returns items with status 'new' | 'same' (identical already saved) | 'dup' (repeated in the file, identical) | 'conflict'.
 * Within the file the LAST row for an origin+username wins (later rows are newer exports); earlier ones are 'dup' / 'filedup'.
 */
function classify(entries, existing) {
  const last = new Map();
  for (const e of entries) last.set(`${e.origin}\n${e.username}`, e);
  const items = []; const seen = new Set();
  for (const e of entries) {
    const k = `${e.origin}\n${e.username}`;
    if (last.get(k) !== e) { items.push({ ...e, status: 'filedup' }); continue; }
    if (seen.has(k)) continue; seen.add(k);
    const cur = existing ? existing(e.origin, e.username) : null;
    if (cur == null) items.push({ ...e, status: 'new' });
    else if (cur === e.password) items.push({ ...e, status: 'same' });
    else items.push({ ...e, status: 'conflict' });
  }
  return items;
}

function mask(pw) { const n = String(pw || '').length; return n ? '•'.repeat(Math.min(12, Math.max(8, n))) : ''; }

const SKIP_TEXT = { android: 'Android app login (android://), not a website', 'not-web': 'not an http(s) website address', 'bad-url': 'missing or unreadable website address', 'no-password': 'no password in this row', 'too-long': 'password or username too long' };

/** What the renderer may see: no plaintext, ever. */
function maskedReview(items, skipped, format) {
  const vis = items.filter((i) => i.status !== 'filedup');
  return {
    format, formatName: { chrome: 'Chrome / Edge', firefox: 'Firefox', generic: 'CSV' }[format] || 'CSV',
    counts: { total: items.length + skipped.length, new: vis.filter((i) => i.status === 'new').length, same: vis.filter((i) => i.status === 'same').length, conflict: vis.filter((i) => i.status === 'conflict').length, fileDup: items.length - vis.length, skipped: skipped.length, android: skipped.filter((s) => s.reason === 'android').length },
    items: vis.map((i, n) => ({ key: n, origin: i.origin, host: (() => { try { return new URL(i.origin).host; } catch { return i.origin; } })(), username: i.username, password: mask(i.password), status: i.status, line: i.line })),
    skipped: skipped.map((s) => ({ line: s.line, reason: s.reason, why: SKIP_TEXT[s.reason] || s.reason, url: s.url, username: s.username })),
  };
}

module.exports = { parseCSV, detectFormat, originOf, parseExport, classify, mask, maskedReview, SKIP_TEXT, MAX_BYTES };
