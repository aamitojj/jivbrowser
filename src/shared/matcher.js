'use strict';
/**
 * Deterministic (no-AI) field matching and value formatting.
 * Used as (a) the "Quick fill" mode, (b) a baseline merged with LLM proposals,
 * (c) the mock provider for tests, and (d) local value substitution in privacy mode.
 */
const { KEYS } = require('./profileSchema');

// Ordered rules: more specific first. Each rule: key, patterns (regex on normalized text), optional `not`.
const RULES = [
  { key: 'sponsorRelationship', any: [/(relationship|relation).*sponsor/, /sponsor.*relation/] },
  { key: 'sponsorName', any: [/sponsor.*name/, /name of (the )?sponsor/] },
  { key: 'bankBalance', any: [/bank balance|closing balance|account balance|available balance/] },
  { key: 'bankName', any: [/bank name|name of (the |your )?bank/] },
  { key: 'tripBudget', any: [/funds available|amount of (money|funds)|budget for (the )?(trip|stay)/] },
  { key: 'flightDetails', any: [/flight (number|no\b|details)|booking reference|\bpnr\b/] },
  { key: 'criminalRecord', any: [/criminal|convicted|conviction/] },
  { key: 'employmentStartDate', any: [/(employed|working) since|employment start|start date of (employment|job)|date of joining/] },
  { key: 'numberOfChildren', any: [/number of children|how many children|no\.? of children/] },
  { key: 'fatherSurname', any: [/father.*(surname|family name|last name)/, /(surname|family name|last name).*father/] },
  { key: 'fatherGivenNames', any: [/father.*(given|first) name/, /(given|first) name.*father/, /father.*name/] },
  { key: 'motherSurname', any: [/mother.*(surname|family name|last name|maiden)/, /(surname|family name|last name).*mother/] },
  { key: 'motherGivenNames', any: [/mother.*(given|first) name/, /(given|first) name.*mother/, /mother.*name/] },
  { key: 'spouseDateOfBirth', any: [/spouse.*(date of birth|birth date|dob)/, /partner.*(date of birth|dob)/] },
  { key: 'spouseFullName', any: [/spouse.*name/, /partner.*name/, /husband|wife/] },
  { key: 'emergencyContactPhone', any: [/emergency.*(phone|tel|number)/] },
  { key: 'emergencyContactName', any: [/emergency.*(name|contact)/] },
  { key: 'employerPhone', any: [/(employer|company|school|work).*(phone|tel)/] },
  { key: 'employerAddress', any: [/(employer|company|school|work).*address/] },
  { key: 'employerName', any: [/(employer|company|school|organisation|organization).*name/, /name of (employer|company|school)/, /^employer$/, /current employer/] },
  { key: 'monthlyIncome', any: [/income|salary/] },
  { key: 'jobTitle', any: [/job title|position|designation/] },
  { key: 'occupation', any: [/occupation|profession/] },
  { key: 'passportNumber', any: [/passport.*(number|no\b|num)/, /travel document.*number/, /document number/, /^passport$/, /passportno|passport_?num|passportnumber/] },
  { key: 'passportIssueDate', any: [/(passport|document)?.*(date of issue|issue date|issued on|issuance date|date issued)/, /issuedate|dateofissue/] },
  { key: 'passportExpiryDate', any: [/(expiry|expiration|expire|valid until|valid to|date of expiry)/, /expirydate|dateofexpiry/] },
  { key: 'passportIssuingAuthority', any: [/issuing authority|issued by|authority/] },
  { key: 'passportIssuePlace', any: [/place of issue|issued in|city of issue|issuing (city|place)/] },
  { key: 'passportIssuingCountry', any: [/(issuing|issue) (country|state)|country of issue|country.*issued|issuing country/] },
  { key: 'passportType', any: [/passport type|type of passport|document type|type of (travel )?document/] },
  { key: 'nationalId', any: [/national id|national identi|identity card|id number|cnic|aadhaar|personal number|nic\b/] },
  { key: 'previousRefusalDetails', any: [/refus.*(detail|explain|reason)/, /(detail|explain).*refus/] },
  { key: 'previousRefusals', any: [/refus|denied a visa|been denied|deported|removed from/] },
  { key: 'countriesVisited', any: [/countries (visited|you have (visited|travel))|travel history/] },
  { key: 'previousVisas', any: [/previous visas?|prior visas?|visas? (held|issued) (previously|before|in the past)/] },
  { key: 'previousVisits', any: [/previous(ly)? (visit|travel)|been to|visited .* before|prior visit/] },
  { key: 'intendedArrivalDate', any: [/arrival date|date of arrival|arrive|entry date|date of entry|intended date.*(arrival|entry)/, /start date of (trip|journey|travel)/] },
  { key: 'intendedDepartureDate', any: [/departure date|date of departure|leave .*on|exit date|date of exit|return date/] },
  { key: 'lengthOfStayDays', any: [/length of stay|duration of stay|how long|number of days|intended stay/] },
  { key: 'cityOfEntry', any: [/port of entry|city of entry|point of entry|border crossing|entry point/] },
  { key: 'hotelName', any: [/hotel|accommodation name|host name|name of (host|inviting)/] },
  { key: 'addressInDestination', any: [/address (in|during|while)|address of (stay|accommodation|hotel)|where .* stay|accommodation address|address in (the )?(us|uk|japan|china|india|thailand|canada|australia|schengen|france|germany|uae)/] },
  { key: 'whoPays', any: [/who (will )?pay|paying for|cost of (trip|travel)|financ|sponsor/] },
  { key: 'travelCompanions', any: [/companion|travel(l)?ing with|accompan/] },
  { key: 'purposeOfTrip', any: [/purpose/, /reason for (travel|visit|trip)/] },
  { key: 'destinationCountry', any: [/destination|country (to|you are) visit/] },
  { key: 'placeOfBirthCountry', any: [/(country|state) of birth|birth ?country|born in.*country/] },
  { key: 'placeOfBirthCity', any: [/(city|town|place) of birth|birth ?(city|place)|birthplace/] },
  { key: 'dateOfBirth', any: [/date of birth|birth ?date|\bdob\b|born on/] },
  { key: 'otherNationalities', any: [/other (nationalit|citizenship)|dual|additional nationalit|another nationalit/] },
  { key: 'nationality', any: [/nationality|citizenship|citizen of/] },
  { key: 'maritalStatus', any: [/marital|civil status|married/] },
  { key: 'sex', any: [/^sex|\bsex\b|gender/] },
  { key: 'fullNameNative', any: [/native (alphabet|script|language)|in your (own|native)/] },
  { key: 'otherNames', any: [/other names|previous name|maiden|alias|former name|names? used/] },
  { key: 'surname', any: [/surname|family name|last name|lastname|last_name|apellido|\bnom\b/] },
  { key: 'givenNames', any: [/given name|first name|forename|firstname|first_name|middle name|prenom|prénom/] },
  { key: 'email', any: [/e-?mail/] },
  { key: 'phone', any: [/phone|telephone|mobile|cell|tel\b/] },
  { key: 'addressLine2', any: [/address line 2|address 2|address2|apartment|suite|unit\b/] },
  { key: 'addressLine1', any: [/address line 1|street|address 1|address1|home address|residential address|^address$|permanent address/] },
  { key: 'postalCode', any: [/postal|post code|postcode|zip/] },
  { key: 'stateProvince', any: [/state|province|region|county|prefecture/], not: [/united states|marital|statement/] },
  { key: 'city', any: [/city|town|locality/] },
  { key: 'country', any: [/country of residence|residence country|^country$|home country|country\b/] },
];

function normalize(s) {
  return String(s || '').toLowerCase().replace(/[_\-*:()[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function fieldText(f) {
  return normalize([f.label, f.ariaLabel, f.placeholder, f.name, f.id, f.title].filter(Boolean).join(' | '));
}

/** Return {key, score} for best profile key, or null. Section text (e.g. "Father") is used as context. */
function matchField(f) {
  const text = fieldText(f);
  const ctx = normalize(f.section || '');
  for (const pass of [text, ctx ? ctx + ' ' + text : null]) {
    if (!pass) continue;
    for (const r of RULES) {
      if (r.not && r.not.some((re) => re.test(pass))) continue;
      const hit = r.any.find((re) => re.test(pass));
      if (hit) return { key: r.key, score: pass === text ? 0.8 : 0.55, rule: String(hit) };
    }
  }
  return null;
}

// ---------- value formatting ----------
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function parseISO(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || '').trim());
  return m ? { y: m[1], m: m[2], d: m[3] } : null;
}

/** Detect the date format a field expects from its type/placeholder/label. */
function dateFormatFor(f) {
  if (f.type === 'date') return 'YYYY-MM-DD';
  const hint = String(f.placeholder || '') + ' ' + String(f.label || '') + ' ' + String(f.pattern || '');
  const h = hint.toUpperCase();
  if (/DD-MMM-YYYY/.test(h)) return 'DD-MMM-YYYY';
  if (/MM\/DD\/YYYY/.test(h)) return 'MM/DD/YYYY';
  if (/DD\/MM\/YYYY/.test(h)) return 'DD/MM/YYYY';
  if (/DD\.MM\.YYYY/.test(h)) return 'DD.MM.YYYY';
  if (/YYYY\/MM\/DD/.test(h)) return 'YYYY/MM/DD';
  if (/DD-MM-YYYY/.test(h)) return 'DD-MM-YYYY';
  if (/YYYY-MM-DD/.test(h)) return 'YYYY-MM-DD';
  const n = normalize(f.label + ' ' + f.name + ' ' + f.id);
  if (/\bday\b|\bdd\b/.test(n)) return 'DD';
  if (/\bmonth\b|\bmm\b/.test(n)) return 'MM';
  if (/\byear\b|\byyyy\b/.test(n)) return 'YYYY';
  return 'YYYY-MM-DD';
}

function formatDate(iso, fmt) {
  const p = parseISO(iso);
  if (!p) return iso;
  const mon = MONTHS[Number(p.m) - 1];
  switch (fmt) {
    case 'DD-MMM-YYYY': return `${p.d}-${mon}-${p.y}`;
    case 'MM/DD/YYYY': return `${p.m}/${p.d}/${p.y}`;
    case 'DD/MM/YYYY': return `${p.d}/${p.m}/${p.y}`;
    case 'DD.MM.YYYY': return `${p.d}.${p.m}.${p.y}`;
    case 'DD-MM-YYYY': return `${p.d}-${p.m}-${p.y}`;
    case 'YYYY/MM/DD': return `${p.y}/${p.m}/${p.d}`;
    case 'DD': return p.d;
    case 'MM': return p.m;
    case 'YYYY': return p.y;
    default: return iso;
  }
}

const ALIASES = {
  'united states': ['usa', 'us', 'united states of america', 'america'],
  'united kingdom': ['uk', 'gb', 'great britain', 'britain', 'united kingdom of great britain and northern ireland'],
  'united arab emirates': ['uae', 'ae', 'emirates'],
  india: ['in', 'ind', 'bharat'],
  pakistan: ['pk', 'pak'],
  china: ['cn', 'chn', "people's republic of china", 'prc'],
  male: ['m', 'man'],
  female: ['f', 'woman'],
  'x / other': ['x', 'other', 'unspecified'],
  yes: ['y', 'true'],
  no: ['n', 'false'],
  tourism: ['tourist', 'tourism', 'holiday', 'vacation', 'leisure', 'b2', 'visit'],
  'regular / ordinary': ['regular', 'ordinary', 'normal', 'p'],
  single: ['never married', 'unmarried'],
  self: ['myself', 'self', 'applicant'],
};

function variants(v) {
  const n = normalize(v);
  const out = new Set([n]);
  for (const [canon, al] of Object.entries(ALIASES)) {
    if (canon === n || al.includes(n)) { out.add(canon); al.forEach((a) => out.add(a)); }
  }
  return [...out];
}

/** Pick the best option ({value,label}) for a desired value; returns option or null. */
function matchOption(options, desired) {
  if (!options || !options.length || desired == null || desired === '') return null;
  const vs = variants(desired);
  const norm = options.map((o) => ({ o, v: normalize(o.value), l: normalize(o.label) }));
  for (const x of norm) if (vs.includes(x.v) || vs.includes(x.l)) return x.o;
  for (const x of norm) if (x.l && vs.some((v) => v.length > 2 && (x.l.startsWith(v) || v.startsWith(x.l)))) return x.o;
  for (const x of norm) if (x.l && vs.some((v) => v.length > 3 && x.l.includes(v))) return x.o;
  return null;
}

/** Produce the value to put into a page field for a given profile key. */
function valueFor(f, key, profile) {
  let v = profile[key];
  if (v == null || v === '') return null;
  if (/Date$|^dateOfBirth$/.test(key) || /date/i.test(key)) {
    if (parseISO(v)) v = formatDate(v, dateFormatFor(f));
  }
  if (f.kind === 'select' || f.kind === 'radio' || f.kind === 'combobox') {
    const opt = matchOption(f.options, v);
    if (f.kind === 'combobox' && !opt) return String(v);
    return opt ? opt.value : null;
  }
  if (f.kind === 'checkbox') return null; // too ambiguous for heuristics; leave to user/LLM
  if (f.maxLength && f.maxLength > 0 && String(v).length > f.maxLength) return null;
  return String(v);
}

/** Heuristic plan: [{fid, key, value, confidence, source:'heuristic'}] */
function heuristicPlan(fields, profile) {
  const out = [];
  for (const f of fields) {
    if (f.kind === 'file' || f.kind === 'password' || f.disabled || f.readOnly) continue;
    const m = matchField(f);
    if (!m) continue;
    const value = valueFor(f, m.key, profile || {});
    if (value == null) continue;
    out.push({ fid: f.fid, key: m.key, value, confidence: m.score, source: 'heuristic', reason: `label matched ${m.key}` });
  }
  return out;
}

module.exports = { RULES, normalize, matchField, matchOption, valueFor, heuristicPlan, formatDate, dateFormatFor, KEYS, MONTH_NAMES };
