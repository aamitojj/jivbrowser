'use strict';
const safety = require('../shared/safety');
const FILE = 'job-apply.bin';
const FIELDS = Object.freeze({
  givenName: ['first name','given name','given names'],
  familyName: ['last name','surname','family name'],
  fullName: ['full name','applicant name'],
  email: ['email','email address','e-mail','e-mail address'],
  phone: ['phone','phone number','mobile number','telephone number'],
  city: ['city','town','city/town'],
  region: ['state','province','state/province'],
  postalCode: ['postal code','zip code','postcode'],
  country: ['country of residence','current country of residence'],
  linkedIn: ['linkedin','linkedin url','linkedin profile','linkedin profile url'],
});
const STATUS = ['Saved','Preparing','Applied','Interview','Offer','Rejected','Withdrawn'];
const SPONSOR = ['Unknown','Possible','Confirmed by employer','Not offered'];
function str(v, max = 250) { return typeof v === 'string' ? v.trim().slice(0,max) : ''; }
function safeUrl(v) {
  try { const u = new URL(str(v,2048)); if (u.protocol === 'https:' && !u.username && !u.password) return u.href; } catch {}
  return '';
}
function clean(data = {}) {
  const src = data && typeof data === 'object' ? data : {};
  const profile = Object.fromEntries(Object.keys(FIELDS).map(k => [k,str(src.profile?.[k])]));
  const jobs = (Array.isArray(src.jobs) ? src.jobs : []).slice(0,500).filter(x => x && typeof x === 'object').map(j => ({
    employer: str(j.employer), role: str(j.role), country: str(j.country), url: safeUrl(j.url),
    status: STATUS.includes(j.status) ? j.status : 'Saved',
    sponsorship: SPONSOR.includes(j.sponsorship) ? j.sponsorship : 'Unknown',
    notes: str(j.notes,2000),
  })).filter(j => j.employer || j.role || j.url);
  return { profile,jobs };
}
function createJobApply({store, incognito = false}) {
  function guard() {
    if (incognito) throw new Error('JIV Apply is unavailable in private and Tor windows.');
    if (store.locked) throw new Error('Unlock your profile in Settings → Security first.');
    if (store.encryptionMode !== 'os' || store.safe?.getSelectedStorageBackend?.() === 'basic_text') throw new Error('JIV Apply requires operating-system-backed encryption.');
  }
  return {
    get() { guard(); return clean(store.readSecretJson(FILE, {})); },
    save(data) { guard(); const value = clean(data); store.writeSecretJson(FILE,value); return value; },
  };
}
function keyFor(field) {
  const label = str(field.label).toLowerCase().replace(/\s*\*\s*$/, '').replace(/:\s*$/, '').replace(/\s+/g,' ');
  return Object.keys(FIELDS).find(k => FIELDS[k].includes(label));
}
function suggestions(fields, profile) {
  const out = [];
  for (const f of fields || []) {
    if (!f || !f.fid || f.value || f.blocked || f.disabled || f.readOnly || f.widget || f.options?.length || !['text','email','tel','url','textarea'].includes(f.kind)) continue;
    if (safety.fieldBlockedReason(f)) continue;
    const key = keyFor(f);
    if (!key) continue;
    // Even an exact visible label cannot override sensitive metadata.
    if (/password|secret|otp|verification|captcha|passport|social.security|national.id|salary|sponsor|authori[sz]|citizen|visa|bank|credit|payment|signature|consent|declar/i.test([f.id,f.name,f.autocomplete].join(' '))) continue;
    const value = str(profile?.[key]);
    if (value) out.push({ fid:f.fid,label:f.label,value,confidence:1,source:'jiv-apply',reason:'Exact job-profile label',kind:f.kind });
  }
  return safety.validatePlan(out, fields || []).ok;
}
module.exports = { FIELDS, STATUS, SPONSOR, clean, suggestions, createJobApply };
