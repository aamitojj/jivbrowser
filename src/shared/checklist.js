'use strict';
/**
 * Document-checklist checker built on the bundled visa_documents knowledge base (kb.documents).
 * Splits the "Required documents" bullets of a country/category into checklist items, tags each item,
 * and marks items as provided when the user has attached/imported a matching document.
 * Purely advisory: the official checklist on the embassy/portal always wins.
 */
const TAGS = [
  ['passport', /passport|travel document/i],
  ['photo', /photo|photograph|picture/i],
  ['bank', /bank|financial|funds|statement|means of (support|subsistence)|solvency|income/i],
  ['itinerary', /ticket|itinerar|flight|round[- ]trip|onward|return (ticket|journey)|travel plan/i],
  ['accommodation', /hotel|accommodation|lodging|booking|address (in|of stay)/i],
  ['insurance', /insurance/i],
  ['employment', /employ|leave letter|\bnoc\b|no objection|payslip|salary|business registration|company|ties/i],
  ['invitation', /invitation|invite|host|sponsor/i],
  ['form', /form|application/i],
  ['previous_visa', /previous visa|visa history|prior visa/i],
  ['id', /national id|identity card|\bid\b copy/i],
];

function tagsFor(text) { return TAGS.filter(([, re]) => re.test(text)).map(([t]) => t); }

function splitItems(s) {
  return String(s || '').split(/\n|•|;(?=\s)/).map((x) => x.replace(/^[\s\-*•]+/, '').trim()).filter((x) => x.length > 2);
}

function categoriesFor(kb, country) { return kb.documentsFor(country).map((d) => d['Visa category']); }

/** Build the checklist for a destination. `purpose` biases the category choice (e.g. 'Tourism'). */
function checklistFor(kb, country, { category, purpose } = {}) {
  const docs = kb.documentsFor(country);
  if (!docs.length) return null;
  let d = category ? docs.find((x) => x['Visa category'] === category) : null;
  if (!d && purpose) {
    const want = /business/i.test(purpose) ? /business/i : /study/i.test(purpose) ? /study|student/i : /transit/i.test(purpose) ? /transit/i : /touris|visit|visitor/i;
    d = docs.find((x) => want.test(x['Visa category']));
  }
  d = d || docs[0];
  const items = splitItems(d['Required documents']).map((text, i) => ({ id: `r${i}`, text, tags: tagsFor(text), conditional: false }));
  splitItems(d.Conditional).forEach((text, i) => items.push({ id: `c${i}`, text, tags: tagsFor(text), conditional: true }));
  return { country: d.Country, category: d['Visa category'], categories: docs.map((x) => x['Visa category']), photo: d['Photo/format specs'], source: d.URL, sourceType: d['Source type'], lastChecked: d['Last checked'], items };
}

/** Tags for a user document (from importer doc type, file name and text). */
function docTags(file) {
  const t = new Set();
  const map = { passport: 'passport', bank_statement: 'bank', itinerary: 'itinerary', previous_visa: 'previous_visa' };
  if (map[file.docType]) t.add(map[file.docType]);
  for (const tag of tagsFor(`${file.name || ''} ${String(file.text || '').slice(0, 3000)}`)) if (['photo', 'insurance', 'invitation', 'employment', 'accommodation', 'itinerary', 'bank'].includes(tag)) t.add(tag);
  if (file.kind === 'image' && !t.size && /photo|selfie|portrait/i.test(file.name || '')) t.add('photo');
  return [...t];
}

/**
 * Evaluate a checklist.
 * @param list   output of checklistFor
 * @param files  [{name, docType, kind, text}] user documents seen this session (or remembered names/tags)
 * @param ticks  {itemId: true} manual ticks by the user
 * @param profile profile (for passport validity check)
 */
function evaluate(list, files = [], ticks = {}, profile = {}) {
  const fileTags = files.map((f) => ({ name: f.name, tags: f.tags || docTags(f) }));
  const items = list.items.map((it) => {
    const by = fileTags.filter((f) => f.tags.some((t) => it.tags.includes(t) && t !== 'form')).map((f) => f.name);
    const status = ticks[it.id] ? 'done' : by.length ? 'provided' : 'missing';
    return { ...it, status, matchedFiles: by };
  });
  const checks = [];
  const exp = profile.passportExpiryDate, dep = profile.intendedDepartureDate || profile.intendedArrivalDate;
  if (exp) {
    const ref = dep ? Date.parse(dep) : Date.now();
    const months = (Date.parse(exp) - ref) / (30.44 * 864e5);
    if (months < 0) checks.push({ level: 'danger', text: `Passport expires ${exp}, before the trip ends.` });
    else if (months < 6) checks.push({ level: 'warn', text: `Passport expires ${exp}: less than 6 months after the trip. Many countries require 6 months' validity.` });
    else checks.push({ level: 'ok', text: `Passport valid until ${exp} (${Math.floor(months)} months after the trip).` });
  }
  const required = items.filter((i) => !i.conditional);
  return { ...list, items, checks, summary: { required: required.length, done: required.filter((i) => i.status !== 'missing').length } };
}

module.exports = { checklistFor, evaluate, docTags, tagsFor, splitItems, categoriesFor };
