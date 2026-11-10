'use strict';
/**
 * "Check for tax-rule updates". Fetches two official pages (fixed URLs, GET only, no retries), compares them with the
 * snapshot taken when the rules file was verified, and reports what changed with links.
 *
 * It NEVER changes a tax figure: rule data only changes through an app release. If an official item after the
 * verification date looks like it touches AY 2026-27 computation, the matching items are BLOCKED – Jiv refuses to
 * compute them until an update ships. Utility/schema changes mark the field mapping as "may be out of date".
 * Keyword matching is a heuristic; it can miss a change. Jiv says so.
 */
const SOURCES = Object.freeze({
  downloads: 'https://www.incometax.gov.in/iec/foportal/downloads/income-tax-returns',
  news: 'https://www.incometax.gov.in/iec/foportal/latest-news',
});
const MONTHS = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
const isoOf = (d) => { const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(d || '').trim()); return m && MONTHS[m[2].toLowerCase()] ? `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}` : null; };

function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d|\/td|\/th|\/span|\/a)\b[^>]*>/gi, '$&\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#039;/g, "'")
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/** Downloads page → { ay, utilities: { 'Common Offline Utility': {version, latest}, 'ITR 1': {version, latest, schemaLatest}, … } } */
function parseDownloads(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const utilities = {}; let cur = null; let ay = null;
  const nextDate = (i) => { const same = /(\d{1,2}-[A-Za-z]{3}-\d{4})\s*$/.exec(lines[i]); if (same && isoOf(same[1])) return isoOf(same[1]); for (let j = i + 1; j < Math.min(lines.length, i + 3); j++) { const d = isoOf(lines[j]); if (d) return d; } return null; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const ayM = /for the AY\s*(\d{4}-\d{2})/i.exec(l); if (ayM && !ay) ay = ayM[1];
    if (/^Common Offline Utility \(/i.test(l)) { cur = 'Common Offline Utility'; utilities[cur] = utilities[cur] || {}; continue; }
    const f = /^ITR[\s-]?([1-7])$/i.exec(l); if (f) { cur = `ITR ${f[1]}`; utilities[cur] = {}; continue; }
    if (/^ITR[\s-]?(U|V)\b/i.test(l) || /^Form\b/i.test(l)) { cur = null; continue; }
    if (!cur) continue;
    const u = utilities[cur];
    const v = /\(version\s*([\d.]+)\)/i.exec(l); if (v && !u.version) u.version = v[1];
    if (/^Date of release of latest version of utility/i.test(l) && !u.latest) u.latest = nextDate(i);
    if (/^Date of latest release of JSON Schema/i.test(l) && !u.schemaLatest) u.schemaLatest = nextDate(i);
  }
  return { ay, utilities };
}

/** Latest-news page → [{ date:'YYYY-MM-DD', text }] newest first */
function parseNews(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean); const out = [];
  for (let i = 0; i < lines.length; i++) {
    const d = isoOf(lines[i]); if (!d || /^Date of/i.test(lines[i - 1] || '')) continue;
    const body = []; for (let j = i + 1; j < lines.length && !isoOf(lines[j]) && body.length < 4; j++) { if (/^(e-Filing Calendar|View All|Read more)/i.test(lines[j])) break; body.push(lines[j]); }
    if (body.length) out.push({ date: d, text: body.join(' ').slice(0, 800) });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1));
}

const RELEVANT = /AY\s*2026-?27|assessment\s+year\s+2026-?27|Income[- ]tax\s+Act,?\s*1961|F\.?Y\.?\s*2025-?26|financial\s+year\s+2025-?26/i;
const ITEMS = [
  ['slabs', /slab|115BAC|rates?\s+of\s+(income-?)?tax|new\s+tax\s+regime/i],
  ['rebate', /87A|rebate/i],
  ['stdDeduction', /standard\s+deduction/i],
  ['surcharge', /surcharge/i],
  ['cess', /\bcess\b/i],
  ['capitalGains', /111A|112A|capital\s+gains?/i],
  ['presumptive', /44AD|44ADA|presumptive/i],
  ['deductions', /80C|80D|80CCD|80TT|chapter\s+VI-?A|80G\b/i],
  ['dueDates', /due\s+date|extend/i],
  ['fieldMap', /\bITR[- ]?[1-7U]\b|utility|schema/i],
];

/**
 * compare(rules, { downloads, news }) → { changes:[{kind, title, detail, date?, url, affects:[]}], blocked:[items], informational:n }
 * `downloads` / `news` are the parsed objects (or null when the fetch failed).
 */
function compare(rules, { downloads, news } = {}) {
  const base = rules.baseline || {}; const changes = []; const blocked = new Set();
  if (downloads) {
    if (downloads.ay && downloads.ay !== rules.ay) changes.push({ kind: 'downloads', title: `The downloads page now defaults to AY ${downloads.ay}`, detail: 'A new assessment / tax year has been opened. Jiv only has rules for AY ' + rules.ay + '.', url: SOURCES.downloads, affects: ['fieldMap'] });
    for (const [name, b] of Object.entries(base.utilities || {})) {
      const c = downloads.utilities && downloads.utilities[name];
      if (!c) { changes.push({ kind: 'utility', title: `${name}: not found on the downloads page`, detail: 'The page layout may have changed – check manually.', url: SOURCES.downloads, affects: ['fieldMap'] }); continue; }
      const diffs = [];
      if (c.version && b.version && c.version !== b.version) diffs.push(`version ${b.version} → ${c.version}`);
      if (c.latest && b.latest && c.latest !== b.latest) diffs.push(`utility release ${b.latest} → ${c.latest}`);
      if (c.schemaLatest && b.schemaLatest && c.schemaLatest !== b.schemaLatest) diffs.push(`JSON schema ${b.schemaLatest} → ${c.schemaLatest}`);
      if (diffs.length) changes.push({ kind: 'utility', title: `${name} updated`, detail: `${diffs.join(', ')}. Form labels Jiv matches may have changed.`, url: SOURCES.downloads, affects: ['fieldMap'] });
    }
    for (const a of changes) for (const k of a.affects) blocked.add(k);
  }
  let informational = 0;
  if (Array.isArray(news)) {
    for (const item of news) {
      if (!base.latestNews || item.date <= base.latestNews) continue;
      if (!RELEVANT.test(item.text)) { informational++; changes.push({ kind: 'info', date: item.date, title: 'Official news (not AY ' + rules.ay + ')', detail: item.text, url: SOURCES.news, affects: [] }); continue; }
      const affects = ITEMS.filter(([, re]) => re.test(item.text)).map(([k]) => k);
      const aff = affects.length ? affects : ['review'];
      changes.push({ kind: 'news', date: item.date, title: `Official update for AY ${rules.ay}`, detail: item.text, url: SOURCES.news, affects: aff });
      for (const k of aff) blocked.add(k);
    }
  }
  return { changes, blocked: [...blocked], informational };
}

/** Run a check with an injected fetchText(url) → Promise<string>. Never throws; failures are reported. */
async function check(rules, fetchText, now = new Date()) {
  const errors = []; let downloads = null; let news = null;
  try { downloads = parseDownloads(htmlToText(await fetchText(SOURCES.downloads))); if (!Object.keys(downloads.utilities).length) { errors.push('Could not read the downloads page (layout changed or blocked).'); downloads = null; } } catch (e) { errors.push(`Downloads page: ${String(e && e.message || e).slice(0, 120)}`); }
  try { news = parseNews(htmlToText(await fetchText(SOURCES.news))); if (!news.length) { errors.push('Could not read the latest-news page.'); news = null; } } catch (e) { errors.push(`News page: ${String(e && e.message || e).slice(0, 120)}`); }
  const r = compare(rules, { downloads, news });
  return { ...r, checkedAt: now.toISOString(), rulesVersion: rules.rulesVersion, errors, complete: !errors.length };
}

/** Once a day at most. */
function due(lastCheckedIso, now = new Date()) { const t = Date.parse(lastCheckedIso || ''); return !Number.isFinite(t) || now.getTime() - t >= 24 * 3600 * 1000; }

module.exports = { SOURCES, htmlToText, parseDownloads, parseNews, compare, check, due, isoOf };
