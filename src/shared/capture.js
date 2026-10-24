'use strict';
/**
 * Page capture & analysis (v0.3): normalise live form values captured from a page, accumulate the pages of a
 * multi-page application into one record, check it against the profile, and export it as JSON / CSV / DOCX /
 * XLSX / HTML (for the combined PDF). Exports are written only to a folder the user picks; nothing is uploaded.
 */
const JSZip = require('jszip');
const { matchField, normalize } = require('./matcher');
const safety = require('./safety');

const SENSITIVE_LABEL = /(password|passcode|\bpin\b|otp|one[- ]time|cvv|cvc|card ?number|security code)/i;

/** Clean one raw page capture from the preload into a stable structure. */
function normalizePage(raw = {}) {
  const fields = [];
  for (const f of raw.fields || []) {
    const masked = f.kind === 'password' || safety.isCardField(f) || SENSITIVE_LABEL.test(`${f.label} ${f.name} ${f.id}`);
    fields.push({
      section: String(f.section || '').slice(0, 200), label: String(f.label || f.name || f.id || '').slice(0, 300), kind: f.kind || 'text', type: f.type || '',
      name: f.name || '', id: f.id || '', value: masked ? '' : String(f.value ?? '').slice(0, 4000), display: masked ? '[not captured: sensitive]' : String(f.display ?? f.value ?? '').slice(0, 4000),
      required: !!f.required, frame: f.frame || 'top', masked: masked || undefined,
    });
  }
  const pairs = (raw.pairs || []).slice(0, 500).map((p) => ({ section: String(p.section || '').slice(0, 200), label: String(p.label || '').slice(0, 300), value: String(p.value || '').slice(0, 2000) }));
  return { url: raw.url || '', title: raw.title || '', headings: (raw.headings || []).slice(0, 20), capturedAt: raw.capturedAt || new Date().toISOString(), fields, pairs, sig: pageSig(raw) };
}

function pageSig(p) { let path = ''; try { const u = new URL(p.url); path = u.host + u.pathname; } catch { path = p.url || ''; } return `${path}#${normalize((p.headings || [])[0] || p.title || '')}`; }

function newRecord(name) { return { app: 'Jiv Browser', format: 'jiv-capture/1', name: name || 'Application record', createdAt: new Date().toISOString(), pages: [] }; }

/** Add or replace a page (same url+heading = same page; the newest values win). */
function addPage(record, page) {
  const i = record.pages.findIndex((p) => p.sig === page.sig);
  if (i >= 0) record.pages[i] = page; else record.pages.push(page);
  record.updatedAt = new Date().toISOString();
  return record;
}

function rows(record) {
  const out = [];
  record.pages.forEach((p, i) => {
    const pageName = p.headings[0] || p.title || p.url;
    for (const f of p.fields) out.push({ page: i + 1, pageName, section: f.section, field: f.label, value: f.display || f.value });
    for (const x of p.pairs) out.push({ page: i + 1, pageName, section: x.section, field: x.label, value: x.value });
  });
  return out;
}

// ---------------- analysis ----------------
const iso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
function toIso(v) {
  const s = String(v || '').trim();
  if (iso(s)) return s;
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s); if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; // assume D/M/Y
  const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  m = /^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -](\d{4})$/.exec(s); if (m && MON.includes(m[2].toUpperCase())) return `${m[3]}-${String(MON.indexOf(m[2].toUpperCase()) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}
const comparable = (v) => normalize(v).replace(/[^a-z0-9]/g, '');

/** Combine split day/month/year selects (e.g. DS-160 ddlDOBDay/ddlDOBMonth/tbxDOBYear) into one value. */
function splitDates(fields) {
  const groups = new Map();
  for (const f of fields) {
    const m = /^(.*?)(Day|Month|Year)$/i.exec(f.id || f.name || '');
    if (!m) continue;
    const key = m[1].replace(/(ddl|tbx|txt|cbo|drp)(?=[A-Z]*$|[A-Z])/g, ''); // CEAC mixes ddlDOBDay + tbxDOBYear
    const g = groups.get(key) || {}; g[m[2].toLowerCase()] = f; groups.set(key, g);
  }
  const out = [];
  const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  for (const [base, g] of groups) {
    if (!g.day || !g.month || !g.year || !g.day.value || !g.month.value || !g.year.value) continue;
    let mo = Number(g.month.value); if (!mo) mo = MON.indexOf(String(g.month.value).toUpperCase()) + 1;
    if (!mo) continue;
    let label = String(g.day.label || '').replace(/\s*\(?day\)?\s*$/i, '').trim();
    if (!label) label = /DOB$/i.test(base) ? 'Date of Birth' : base.split(/[_$]/).pop();
    out.push({ base, label, section: g.day.section, value: `${g.year.value}-${String(mo).padStart(2, '0')}-${String(g.day.value).padStart(2, '0')}`, id: base });
  }
  return out;
}

/**
 * Deterministic checks of a record against the profile.
 * Returns {summary, missing:[], mismatches:[], errors:[], checklist:[]}
 */
function analyze(record, profile = {}, { now = new Date() } = {}) {
  const missing = []; const mismatches = []; const errors = []; const found = {};
  let total = 0; let filled = 0;
  for (const p of record.pages) {
    const pageName = p.headings[0] || p.title || p.url;
    const all = [...p.fields, ...splitDates(p.fields).map((d) => ({ ...d, kind: 'date', display: d.value }))];
    for (const f of all) {
      if (f.masked || f.kind === 'file' || f.kind === 'button') continue;
      if (/(Day|Month|Year)$/i.test(f.id || '')) continue;
      total++;
      const val = String(f.value || '').trim();
      if (val && !(f.kind === 'checkbox' && val === 'false')) filled++;
      if (f.required && (!val || val === 'false' && f.kind === 'checkbox')) missing.push({ page: pageName, field: f.label });
      const m = matchField({ label: f.label, name: f.name, id: f.id, section: f.section });
      if (!m || !val) continue;
      found[m.key] = found[m.key] || val;
      const pv = profile[m.key];
      if (pv == null || pv === '') continue;
      let same;
      if (/Date|dateOfBirth/.test(m.key)) { const a = toIso(f.display && iso(toIso(f.display) || '') ? f.display : val); same = !a || a === pv; if (!a && val) errors.push({ page: pageName, field: f.label, text: `"${val}" is not a recognised date format.` }); } else if (f.kind === 'select' || f.kind === 'radio') same = comparable(f.display || val).includes(comparable(pv)) || comparable(pv).includes(comparable(f.display || val)) || comparable(val) === comparable(pv);
      else same = comparable(val) === comparable(pv);
      if (!same) mismatches.push({ page: pageName, field: f.label, key: m.key, page_value: f.display || val, profile_value: pv });
    }
  }
  // cross-field checks
  const exp = toIso(found.passportExpiryDate || '') || profile.passportExpiryDate;
  const dep = toIso(found.intendedDepartureDate || '') || profile.intendedDepartureDate || toIso(found.intendedArrivalDate || '') || profile.intendedArrivalDate;
  if (exp) {
    const ref = dep ? Date.parse(dep) : now.getTime();
    const months = (Date.parse(exp) - ref) / (30.44 * 864e5);
    if (Date.parse(exp) < now.getTime()) errors.push({ field: 'Passport expiry', text: `Passport expired on ${exp}.` });
    else if (months < 6) errors.push({ field: 'Passport expiry', text: `Passport expires ${exp}, less than 6 months after the trip (US and many countries expect 6 months' validity).` });
  }
  const dob = toIso(found.dateOfBirth || ''); if (dob && Date.parse(dob) > now.getTime()) errors.push({ field: 'Date of birth', text: `Date of birth ${dob} is in the future.` });
  const arr = toIso(found.intendedArrivalDate || ''); const dpt = toIso(found.intendedDepartureDate || '');
  if (arr && dpt && dpt < arr) errors.push({ field: 'Travel dates', text: `Departure ${dpt} is before arrival ${arr}.` });
  if (found.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(found.email)) errors.push({ field: 'Email', text: `"${found.email}" does not look like an email address.` });
  for (const k of ['surname', 'givenNames']) if (found[k] && profile[k] && comparable(found[k]) !== comparable(profile[k])) errors.push({ field: k === 'surname' ? 'Surname' : 'Given names', text: `Name on the form ("${found[k]}") differs from your profile/passport ("${profile[k]}"). Names must match the passport exactly.` });
  const checklist = [
    `${record.pages.length} page(s) captured; ${filled}/${total} fields have a value.`,
    missing.length ? `Fill ${missing.length} required field(s) that are empty.` : 'No empty required fields found.',
    mismatches.length ? `Resolve ${mismatches.length} difference(s) from your profile.` : 'Values match your profile where both exist.',
    'Answer all security/background questions yourself.',
    'Keep the Application ID / reference number and the confirmation page.',
    'Submit, sign and pay yourself on the official site.',
  ];
  const summary = `Captured ${record.pages.length} page(s): ${record.pages.map((p) => p.headings[0] || p.title).filter(Boolean).slice(0, 8).join(', ')}. ${filled} of ${total} fields filled, ${missing.length} required empty, ${mismatches.length} differ from profile, ${errors.length} issue(s).`;
  return { summary, missing, mismatches, errors, checklist, stats: { pages: record.pages.length, total, filled } };
}

// ---------------- exports ----------------
function csvCell(v) { const s = String(v ?? ''); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s; }
function toCsv(record) { return ['Page,Page name,Section,Field,Value', ...rows(record).map((r) => [r.page, r.pageName, r.section, r.field, r.value].map(csvCell).join(','))].join('\r\n') + '\r\n'; }
function toJson(record) { return JSON.stringify(record, null, 2); }
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
// strip characters that are illegal in XML 1.0
const xmlSafe = (s) => esc(String(s ?? '').replace(/[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD]/g, '')); // eslint-disable-line no-control-regex

function toHtml(record, analysis) {
  const r = rows(record);
  const byPage = new Map(); for (const x of r) { if (!byPage.has(x.page)) byPage.set(x.page, []); byPage.get(x.page).push(x); }
  let h = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(record.name)}</title><style>body{font:12px Segoe UI,Arial,sans-serif;margin:24px;color:#202124}h1{font-size:20px}h2{font-size:15px;margin-top:22px;border-bottom:1px solid #dadce0}table{border-collapse:collapse;width:100%}td,th{border:1px solid #dadce0;padding:4px 6px;text-align:left;vertical-align:top}th{background:#f1f3f4}.warn{background:#fef7e0;padding:8px;border:1px solid #f9ab00}.small{color:#5f6368}</style></head><body>`;
  h += `<h1>${esc(record.name)}</h1><p class="small">Captured with Jiv Browser on ${esc(record.updatedAt || record.createdAt)}. Contains personal data: store securely, do not share.</p>`;
  if (analysis) h += `<div class="warn"><b>Analysis:</b> ${esc(analysis.summary)}<ul>${[...analysis.errors.map((e) => e.text), ...analysis.mismatches.map((m) => `${m.field}: page "${m.page_value}" vs profile "${m.profile_value}"`)].map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>`;
  record.pages.forEach((p, i) => {
    h += `<h2>Page ${i + 1}: ${esc(p.headings[0] || p.title)}</h2><p class="small">${esc(p.url)} · ${esc(p.capturedAt)}</p><table><tr><th>Section</th><th>Field</th><th>Value</th></tr>`;
    for (const x of byPage.get(i + 1) || []) h += `<tr><td>${esc(x.section)}</td><td>${esc(x.field)}</td><td>${esc(x.value)}</td></tr>`;
    h += '</table>';
  });
  return h + '</body></html>';
}

async function toDocx(record, analysis) {
  const zip = new JSZip();
  const P = (t, b) => `<w:p><w:r>${b ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${xmlSafe(t)}</w:t></w:r></w:p>`;
  const cell = (t, b) => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${P(t, b)}</w:tc>`;
  let body = P(record.name, true) + P(`Captured with Jiv Browser ${record.updatedAt || record.createdAt}. Contains personal data.`);
  if (analysis) { body += P('Analysis', true) + P(analysis.summary); for (const e of analysis.errors) body += P('• ' + e.text); for (const m of analysis.mismatches) body += P(`• ${m.field}: page "${m.page_value}" vs profile "${m.profile_value}"`); }
  const all = rows(record);
  record.pages.forEach((p, i) => {
    body += P(`Page ${i + 1}: ${p.headings[0] || p.title}`, true) + P(p.url);
    body += '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="5000" w:type="pct"/><w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>';
    body += `<w:tr>${cell('Section', true)}${cell('Field', true)}${cell('Value', true)}</w:tr>`;
    for (const x of all.filter((r) => r.page === i + 1)) body += `<w:tr>${cell(x.section)}${cell(x.field)}${cell(x.value)}</w:tr>`;
    body += '</w:tbl>';
  });
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function toXlsx(record) {
  const zip = new JSZip();
  const colName = (i) => String.fromCharCode(65 + i);
  const data = [['Page', 'Page name', 'Section', 'Field', 'Value'], ...rows(record).map((r) => [r.page, r.pageName, r.section, r.field, r.value])];
  const sheet = data.map((row, ri) => `<row r="${ri + 1}">${row.map((v, ci) => (typeof v === 'number' ? `<c r="${colName(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${colName(ci)}${ri + 1}" t="inlineStr"><is><t xml:space="preserve">${xmlSafe(v)}</t></is></c>`)).join('')}</row>`).join('');
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Capture" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
  zip.file('xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="6"/><col min="2" max="3" width="28"/><col min="4" max="4" width="40"/><col min="5" max="5" width="40"/></cols><sheetData>${sheet}</sheetData></worksheet>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** Validate an imported capture file. */
function parseImport(text) {
  const j = JSON.parse(String(text));
  if (!j || j.format !== 'jiv-capture/1' || !Array.isArray(j.pages)) throw new Error('Not a Jiv Browser capture file (jiv-capture/1).');
  j.pages = j.pages.slice(0, 200).map((p) => normalizePage(p));
  return j;
}

/**
 * Build a re-fill plan for the current page's fields from a saved capture.
 * Matching order: same id, same name, same section+label, same label. Values are validated later by safety.validatePlan.
 */
function refillPlan(record, fields) {
  const src = record.pages.flatMap((p) => p.fields.filter((f) => !f.masked && f.value !== '' && f.kind !== 'file'));
  const out = [];
  for (const f of fields) {
    if (f.blocked) continue;
    const lbl = normalize(f.label);
    const hit = (f.id && src.find((s) => s.id === f.id)) || (f.name && src.find((s) => s.name === f.name)) || src.find((s) => normalize(s.label) === lbl && normalize(s.section) === normalize(f.section || '')) || (lbl && src.find((s) => normalize(s.label) === lbl));
    if (!hit) continue;
    let value = hit.value;
    if (f.kind === 'checkbox') value = hit.value === 'true' ? 'true' : 'false';
    if ((f.kind === 'select' || f.kind === 'radio') && f.options && !f.options.some((o) => o.value === value)) { const o = f.options.find((x) => normalize(x.label) === normalize(hit.display)); if (!o) continue; value = o.value; }
    out.push({ fid: f.fid, label: f.label, value, confidence: hit.id && hit.id === f.id ? 0.95 : 0.8, source: 'saved capture', reason: `from capture: ${hit.label}` });
  }
  return out;
}

function slug(s) { return String(s || 'page').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'page'; }

module.exports = { normalizePage, newRecord, addPage, rows, analyze, toCsv, toJson, toHtml, toDocx, toXlsx, parseImport, refillPlan, splitDates, toIso, slug, pageSig };
