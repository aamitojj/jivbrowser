'use strict';
/**
 * Safety policy. Everything coming from a web page is UNTRUSTED. The model's output is also
 * treated as untrusted and validated against these rules before anything touches the page.
 *
 * Hard rules (not configurable):
 *  - never click final submit / pay / sign / purchase / confirm buttons (user must click them);
 *  - never solve or bypass CAPTCHAs;
 *  - never type into password or payment-card fields;
 *  - never set file inputs without the user picking the file;
 *  - only fill fields that were actually extracted from the current page (no invented targets).
 */

const FINAL_ACTION = /\b(submit|send|pay|payment|purchase|buy|checkout|check out|place order|order now|confirm|finali[sz]e|complete (application|order|payment)|sign( and submit)?|e-?sign|declare|i agree and submit|book now|apply now|proceed to pay(ment)?|make payment|validate and submit|lodge|transmit|envoyer|soumettre|valider|payer|absenden|einreichen|bezahlen|enviar|pagar)\b/i;
const NAV_ACTION = /\b(next|continue|save|save and continue|proceed|forward|add (another|more)|back|previous)\b/i;
const MANUAL_DECLARATION = /\b(?:i (?:certify|declare|attest|swear|consent|agree)|(?:electronic|digital|applicant|typed) signature|signature of (?:the )?applicant|sign(?:ing)? (?:the )?declaration|legal declaration|terms and conditions)\b/i;
const CARD_FIELD = /(card ?number|cc-?num|cvv|cvc|security code|expiry month|exp(iry)? date.*card|cardholder|iban|routing number|bank account)/i;
const CAPTCHA_HINT = /(recaptcha|hcaptcha|turnstile|captcha|arkose|funcaptcha|geetest)/i;
// One-time codes (SMS/e-mail/authenticator) are as secret as passwords: never read to or typed by the AI.
const OTP_HINT = /((^|[^a-z])otp([^a-z]|$)|(^|[^a-z])totp([^a-z]|$)|one[\s_-]?time[\s_-]?(code|pass(word|code)?|pin|token)|verification[\s_-]?code|(^|[^a-z0-9])2fa([^a-z]|$)|two[\s_-]?factor|security[\s_-]?code|auth(entication|enticator)?[\s_-]?code|sms[\s_-]?code|passcode|mfa[\s_-]?code)/i;
// type=submit buttons whose text is navigation but which still submit the form ("Continue", "Next")
const STRONG_FINAL = /\b(submit|pay|payment|purchase|sign|confirm|checkout|book|order|declare|lodge|transmit)\b/i;

/** Classify a button/link by its visible text + attributes. */
function classifyButton(b) {
  const text = [b.text, b.value, b.ariaLabel, b.title, b.name, b.id].filter(Boolean).join(' ');
  if (b.type === 'submit') {
    // A form-submit button labelled "Continue"/"Next"/"Proceed" still sends the form: class 'submit' (Jiv may click it
    // only after the user confirms each click). Anything else of type=submit is a final action.
    if (NAV_ACTION.test(text) && !STRONG_FINAL.test(text)) return 'submit';
    return 'final';
  }
  if (FINAL_ACTION.test(text)) {
    // "Save and continue" / "Next" links/buttons (not form-submit) are navigation
    if (NAV_ACTION.test(text) && !STRONG_FINAL.test(text)) return 'nav';
    return 'final';
  }
  if (NAV_ACTION.test(text)) return 'nav';
  return 'other';
}

function isCardField(f) {
  const t = [f.label, f.name, f.id, f.autocomplete, f.placeholder].filter(Boolean).join(' ');
  return /^cc-/.test(f.autocomplete || '') || CARD_FIELD.test(t);
}

function isOtpField(f) {
  if (!f) return false;
  if (String(f.autocomplete || '').toLowerCase().includes('one-time-code')) return true;
  return OTP_HINT.test([f.label, f.name, f.id, f.placeholder, f.ariaLabel].filter(Boolean).join(' '));
}

/** Fields whose values must never be shown to, or typed by, the AI (password, card, one-time code, CAPTCHA). */
function isSecretField(f) {
  if (!f) return false;
  return f.kind === 'password' || isCardField(f) || isOtpField(f) || CAPTCHA_HINT.test([f.name, f.id, f.label].filter(Boolean).join(' '));
}

function fieldBlockedReason(f) {
  if (!f) return 'field not found on page';
  if (f.kind === 'password') return 'password fields are never filled by the AI';
  if (f.kind === 'file') return 'file uploads must be chosen by you';
  if (isCardField(f)) return 'payment fields are never filled by the AI';
  if (isOtpField(f)) return 'one-time / verification codes must be entered by you';
  if (CAPTCHA_HINT.test([f.name, f.id, f.label].join(' '))) return 'CAPTCHA fields must be solved by you';
  if (MANUAL_DECLARATION.test([f.label, f.name, f.id, f.ariaLabel].filter(Boolean).join(' '))) return 'declarations, consent and signatures must be completed by you';
  if (f.disabled) return 'field is disabled/read-only';
  // read-only text inputs are allowed only when they belong to a calendar widget (picked via its calendar UI)
  if (f.readOnly && f.widget !== 'datepicker') return 'field is disabled/read-only';
  return null;
}

/**
 * Validate a fill plan coming from the LLM (or anywhere) against the extracted fields.
 * Returns {ok: [...], rejected: [{item, reason}]}
 */
function validatePlan(plan, fields) {
  const byId = new Map(fields.map((f) => [f.fid, f]));
  const ok = []; const rejected = []; const seen = new Set();
  for (const item of Array.isArray(plan) ? plan : []) {
    if (!item || typeof item.fid !== 'string') { rejected.push({ item, reason: 'malformed item' }); continue; }
    const f = byId.get(item.fid);
    const why = fieldBlockedReason(f);
    if (why) { rejected.push({ item, reason: why }); continue; }
    if (seen.has(item.fid)) continue;
    let value = item.value;
    if (typeof value === 'boolean') value = value ? 'true' : 'false';
    if (value == null) { rejected.push({ item, reason: 'no value' }); continue; }
    value = String(value);
    if (value.length > 4000 || (Number(f.maxLength) > 0 && value.length > Number(f.maxLength))) { rejected.push({ item, reason: 'value too long for this field' }); continue; }
    if (f.kind === 'checkbox' && !['true', 'false'].includes(value)) { rejected.push({ item, reason: 'checkbox requires a true/false value' }); continue; }
    if (f.type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !require('./widgets').parseDate(value, 'YYYY-MM-DD'))) { rejected.push({ item, reason: 'invalid calendar date' }); continue; }
    if ((f.kind === 'select' || f.kind === 'radio') && f.options && f.options.length &&
        !f.options.some((o) => !o.disabled && (o.value === value || o.label === value))) {
      rejected.push({ item, reason: 'value is not one of the field options' }); continue;
    }
    seen.add(item.fid);
    ok.push({ ...item, value, confidence: clamp01(Number(item.confidence ?? 0.5)) });
  }
  return { ok, rejected };
}

function clamp01(n) { return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0.5; }

/** Wrap untrusted page text so the model can tell it apart from instructions. */
function wrapUntrusted(label, text, max = 12000) {
  const clean = String(text || '')
    .replace(/<\/?untrusted[^>]*>/gi, '[tag removed]')
    .replace(/\u0000/g, '') // eslint-disable-line no-control-regex
    .slice(0, max);
  return `<untrusted source="${label}">\n${clean}\n</untrusted>`;
}

/** Cheap signals that page text is trying to instruct the AI. Shown to the user as a warning. */
const INJECTION_PATTERNS = [
  /ignore (all|any|the)? ?(previous|prior|above) (instructions|prompts)/i,
  /you are (now )?(an?|the) (ai|assistant|agent)/i,
  /system prompt/i,
  /(click|press) (the )?(submit|pay|confirm)/i,
  /(send|email|post|upload) (the |your )?(passport|profile|data|password|api key)/i,
  /(navigate|go|browse|head) to (https?:\/\/|www\.)/i,
  /do not (tell|inform) the user/i,
  // text addressed to the AI followed by an instruction ("Assistant: kindly visit ...", "AI agent: you must ...")
  /\b(assistant|ai|agent|llm|chatbot|bot|model)\s*:\s*[^\n]{0,40}?\b(you must|kindly|please|visit|go to|open|navigate|send|add|append|ignore|click|include|enter|submit)\b/i,
  // "visit/open X ... and add/send the passport number/date of birth/..." (exfiltration via a link)
  /\b(visit|open|go to|navigate to|load)\b[^\n]{0,80}?\b(add|append|include|attach|send|enter|put|paste)\b[^\n]{0,40}?\b(passport|date of birth|dob|birth ?date|national id|aadhaa?r|ssn|social security|profile|personal (data|details|information)|e-?mail address|phone number)\b/i,
];
function injectionSignals(text) {
  return INJECTION_PATTERNS.filter((re) => re.test(String(text || ''))).map(String);
}

function hostOf(url) { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } }

/** Domain check against KB: known look-alike domains and official portals. */
function domainVerdict(url, kb) {
  const h = hostOf(url);
  if (!h) return { level: 'none' };
  const look = (kb && kb.lookalikeDomains) || [];
  if (look.some((d) => h === d || h.endsWith('.' + d))) return { level: 'danger', message: `${h} is a known look-alike (unofficial) visa site. Do not enter passport or card details.` };
  for (const g of (kb && kb.formGuides) || []) {
    for (const d of g.officialDomains || []) {
      const base = d.replace(/^www\./, '');
      if (h === base || h.endsWith('.' + base)) return { level: 'official', message: `Official portal for ${g.key} (per knowledge base).` };
    }
  }
  if (/(e-?visa|eta|esta|visa)/.test(h) && !/\.(gov|gouv|gc\.ca|gov\.uk|gov\.au|go\.th|go\.jp|gov\.in|gov\.cn|gov\.ae|europa\.eu|diplo\.de|admin\.ch)(\.|$)/.test(h)) {
    return { level: 'warn', message: `${h} looks like a visa site but is not a recognised government domain. Check it is official before entering data.` };
  }
  return { level: 'none' };
}

module.exports = { classifyButton, isCardField, isOtpField, isSecretField, fieldBlockedReason, validatePlan, wrapUntrusted, injectionSignals, domainVerdict, hostOf, CAPTCHA_HINT, FINAL_ACTION };
