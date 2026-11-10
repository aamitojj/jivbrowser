'use strict';
/** PAN / Aadhaar / bank masking and redaction for Jiv ITR. Pure. These values are never logged or sent to AI. */
const SENSITIVE = Object.freeze(['pan', 'aadhaar', 'bankAccount', 'mobile', 'email', 'dob']);
const PAN_RE = /\b[A-Z]{5}[0-9]{4}[A-Z]\b/gi;
const AADHAAR_RE = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
const ACCOUNT_RE = /\b\d{9,18}\b/g;

const tail = (s, k) => String(s || '').replace(/[\s-]/g, '').slice(-k);
function maskPan(p) { const s = String(p || '').trim().toUpperCase(); return s ? `${'•'.repeat(Math.max(0, s.length - 4))}${s.slice(-4)}` : ''; }
function maskAadhaar(a) { const t = tail(a, 4); return t ? `XXXX XXXX ${t}` : ''; }
function maskAccount(a) { const t = tail(a, 4); return t ? `••••${t}` : ''; }
function maskEmail(e) { const s = String(e || ''); const at = s.indexOf('@'); return at > 0 ? `${s[0]}•••${s.slice(at)}` : (s ? '•••' : ''); }
function maskMobile(m) { const t = tail(m, 2); return t ? `••••••••${t}` : ''; }
const MASKERS = { pan: maskPan, aadhaar: maskAadhaar, bankAccount: maskAccount, email: maskEmail, mobile: maskMobile, dob: (d) => (d ? '••/••/••••' : '') };

/** Replace PAN / Aadhaar / long account numbers in free text (for logs, AI prompts, error messages). */
function redact(text) {
  return String(text == null ? '' : text).replace(PAN_RE, '[PAN]').replace(AADHAAR_RE, '[AADHAAR]').replace(ACCOUNT_RE, '[NUMBER]');
}
/** The profile as the UI may see it: sensitive values masked, plus `has<Key>` flags. */
function publicView(profile) {
  const out = {};
  for (const [k, v] of Object.entries(profile || {})) {
    if (SENSITIVE.includes(k)) { out[k] = v ? MASKERS[k](v) : ''; out[`has_${k}`] = !!v; } else out[k] = v;
  }
  return out;
}
/** Merge an edit from the UI: a sensitive field keeps its stored value unless the user typed a new, non-masked one. */
function mergeEdit(stored, edit) {
  const out = { ...(stored || {}) };
  for (const [k, v] of Object.entries(edit || {})) {
    if (/^has_/.test(k)) continue;
    if (SENSITIVE.includes(k)) {
      const s = String(v == null ? '' : v).trim();
      if (s === '__clear__') out[k] = '';
      else if (s && !/[•X]{2,}/.test(s)) out[k] = s;
    } else out[k] = v;
  }
  return out;
}
const validPan = (p) => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(String(p || '').toUpperCase());
const validIfsc = (s) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(s || '').toUpperCase());

module.exports = { SENSITIVE, maskPan, maskAadhaar, maskAccount, maskEmail, maskMobile, redact, publicView, mergeEdit, validPan, validIfsc };
