'use strict';
/**
 * Maps Jiv ITR answers to fields on the open return form. Pure: works on the field descriptors that the page scanner
 * (page-preload extract) returns, so the same code runs against the real portal and the local test fixtures.
 *
 * Mapping table per form/AY. Labels follow the official form text in CBDT Notification 45/2026 (ITR-1 / ITR-4,
 * AY 2026-27). The live e-Filing pages sit behind login and were NOT inspected – labels there may differ; when a label
 * does not match exactly one visible, editable field, Jiv does not guess: it reports the item as "needs you".
 *
 * Rules: never fill PAN/Aadhaar/bank/password/OTP (portal prefills identity; bank and secrets are user-only), never
 * overwrite a value the portal already shows (it is usually prefilled from AIS/Form 16 – Jiv reports the difference),
 * never touch read-only/computed fields, never choose the tax regime or any Yes/No declaration for you.
 */
const C = require('./compute');

const T = (re) => ({ label: re });
// value(x, ctx) → number|null ; regime-dependent values use ctx.regime ('new'|'old')
const MAP = {
  common: [
    { key: 'salary171', section: 'Salary', ...T(/salary\s+as\s+per\s+sec(tion)?\.?\s*17\s*\(\s*1\s*\)/i), value: (r) => r.salary171 },
    { key: 'salary172', section: 'Salary', ...T(/(value\s+of\s+)?perquisites\s+(as\s+per|u\/s)\s*(sec(tion)?\.?)?\s*17\s*\(\s*2\s*\)/i), value: (r) => r.salary172 },
    { key: 'salary173', section: 'Salary', ...T(/profits?\s+in\s+lieu\s+of\s+salary/i), value: (r) => r.salary173 },
    { key: 'stdDeduction', section: 'Salary', ...T(/standard\s+deduction\s+(u\/s|under\s+section)\s*16\s*\(\s*ia\s*\)/i), value: (r, c) => (c.x.salary.gross ? Math.min(c.rules[c.regime === 'old' ? 'oldRegime' : 'newRegime'].standardDeduction, c.x.salary.gross) : null) },
    { key: 'professionalTax', section: 'Salary', ...T(/professional\s+tax\s+(u\/s|under\s+section)\s*16\s*\(\s*iii\s*\)/i), value: (r, c) => (c.regime === 'old' ? c.x.salary.professionalTax : null) },
    { key: 'd80C', section: 'Deductions', ...T(/(^|[^0-9a-z])80\s*-?\s*C(?![a-z(])/i), oldOnly: true, value: (r, c) => Math.min(c.x.ded.c80, c.rules.oldRegime.deductionCaps['80C+80CCC+80CCD(1)']) },
    { key: 'd80CCD1B', section: 'Deductions', ...T(/80\s*-?\s*CCD\s*\(\s*1\s*B\s*\)/i), oldOnly: true, value: (r, c) => Math.min(c.x.ded.ccd1b, c.rules.oldRegime.deductionCaps['80CCD(1B)']) },
    { key: 'd80CCD2', section: 'Deductions', ...T(/80\s*-?\s*CCD\s*\(\s*2\s*\)/i), value: (r, c) => c.x.ded.ccd2 },
    { key: 'd80TTA', section: 'Deductions', ...T(/(^|[^0-9a-z])80\s*-?\s*TTA(?![a-z])/i), oldOnly: true, value: (r, c) => (c.x.age >= 60 ? null : Math.min(c.x.other.savingsInterest, c.rules.oldRegime.deductionCaps['80TTA'])) },
    { key: 'd80TTB', section: 'Deductions', ...T(/(^|[^0-9a-z])80\s*-?\s*TTB(?![a-z])/i), oldOnly: true, value: (r, c) => (c.x.age >= 60 ? Math.min(c.x.other.savingsInterest + c.x.other.depositInterest, c.rules.oldRegime.deductionCaps['80TTB']) : null) },
  ],
  'ITR-4': [
    { key: 'e1a', section: '44AD', sectionRe: /44\s*AD(?!A)/i, ...T(/through\s+a\/c\s+payee\s+cheque|electronic\s+(clearing|modes)/i), value: (r, c) => (c.x.business.scheme === '44AD' && n(r.digitalTurnover) ? c.x.business.digitalTurnover : null) },
    { key: 'e1b', section: '44AD', sectionRe: /44\s*AD(?!A)/i, ...T(/receipts?\s+in\s+cash/i), value: (r, c) => (c.x.business.scheme === '44AD' && n(r.digitalTurnover) ? Math.max(0, c.x.business.turnover - c.x.business.digitalTurnover) : null) },
    { key: 'e3a', section: '44ADA', sectionRe: /44\s*ADA/i, ...T(/through\s+a\/c\s+payee\s+cheque|electronic\s+(clearing|modes)/i), value: (r) => (r.presumptive === '44ADA' && n(r.receiptsDigital) ? n(r.receiptsDigital) : null) },
    { key: 'e3b', section: '44ADA', sectionRe: /44\s*ADA/i, ...T(/receipts?\s+in\s+cash/i), value: (r) => (r.presumptive === '44ADA' && n(r.receiptsDigital) ? Math.max(0, n(r.receipts) - n(r.receiptsDigital)) : null) },
  ],
};
// Things Jiv shows you but never types (identity, bank, regime choice, dropdown-row schedules).
const GUIDE = [
  { key: 'regime', match: /opt(ing)?\s*out\s+of\s+(the\s+)?new\s+tax\s+regime|10-?IEA|115BAC/i, text: (c) => `Tax regime: Jiv's comparison says the ${c.better === 'old' ? 'OLD' : 'NEW'} regime costs less for your answers. The choice (and Form 10-IEA for business income) is yours – Jiv never selects it.` },
  { key: 'identity', match: /\bPAN\b|aadhaar|date\s+of\s+birth|mobile|e-?mail/i, text: () => 'Identity and contact fields are prefilled by the portal from your PAN record – check them; Jiv does not type them.' },
  { key: 'bank', match: /account\s*(number|no)|IFS\s*C|bank/i, text: () => 'Bank account for refund: select / confirm it yourself (the account must be pre-validated on the portal). Jiv never types bank details.' },
  { key: 'exempt', match: /allowances?\s+to\s+the\s+extent\s+exempt|exempt\s+u\/s\s*10/i, text: (c) => (c.x.salary.exempt ? `Exempt allowances u/s 10: pick each type in the portal's dropdown (total from your answers ₹${c.x.salary.exempt.toLocaleString('en-IN')}; old regime only).` : null) },
  { key: 'otherSources', match: /other\s+sources|nature\s+of\s+income|interest\s+from\s+sav/i, text: (c) => { const o = c.x.other; const parts = [['Savings interest', o.savingsInterest], ['Deposit interest', o.depositInterest], ['Dividends', o.dividends], ['Family pension', o.familyPension], ['Other', o.other]].filter(([, v]) => v); return parts.length ? `Income from other sources is a dropdown list on the portal – add a row per item: ${parts.map(([k, v]) => `${k} ₹${v.toLocaleString('en-IN')}`).join(', ')}.` : null; } },
  { key: 'tds', match: /\bTDS\b|tax\s+deducted|TAN\b/i, text: (c) => (c.x.paid.tds ? `TDS schedule rows come from Form 26AS/AIS; check them against your Form 16/16A (your total ₹${c.x.paid.tds.toLocaleString('en-IN')}).` : null) },
  { key: 'presumptiveSplit', match: /44\s*ADA?|presumptive|gross\s+(turnover|receipts)/i, text: (c, r) => ((c.x.business.scheme === '44AD' && !n(r.digitalTurnover)) || (c.x.business.scheme === '44ADA' && !n(r.receiptsDigital)) ? 'Presumptive income: Jiv does not know how your turnover/receipts split between bank/digital and cash, so it did not fill those boxes – enter the split from your books.' : null) },
  { key: 'challan', match: /BSR\s*code|challan/i, text: () => 'Advance / self-assessment tax: enter BSR code, date and challan number yourself from your challan receipt.' },
];
const n = (v) => { const x = Number(String(v == null ? '' : v).replace(/[,₹\s]/g, '')); return Number.isFinite(x) && x > 0 ? Math.round(x) : 0; };
const FILLABLE = new Set(['text', 'number', 'textarea']);
const textOf = (f) => [f.label, f.ariaLabel, f.title, f.placeholder].filter(Boolean).join(' | ');
const numOf = (v) => { const s = String(v == null ? '' : v).replace(/[,₹\s]/g, ''); return s === '' ? null : (Number.isFinite(Number(s)) ? Number(s) : NaN); };

/**
 * plan(fields, rawIntake, { rules, form, regime }) →
 *   { items:[{fid,value,key,label}], filled:[...], skipped:[{key,label,reason}], needsUser:[{key,label,reason}], guide:[text] }
 */
function plan(fields, raw, { rules, form = 'ITR-1', regime = 'new', better } = {}) {
  const x = C.normalise(raw || {}); const ctx = { x, rules, regime, better: better || regime };
  const visible = (fields || []).filter((f) => f && f.fid && !f.hidden);
  const entries = [...MAP.common, ...(form === 'ITR-4' ? MAP['ITR-4'] : [])];
  const items = []; const skipped = []; const needsUser = []; const used = new Set();
  for (const e of entries) {
    if (e.oldOnly && regime !== 'old') continue;
    const v = e.value(raw || {}, ctx);
    if (v == null || !(v > 0)) continue;
    let cands = visible.filter((f) => e.label.test(textOf(f)) && (!e.sectionRe || e.sectionRe.test(`${f.section || ''} ${textOf(f)}`)));
    if (!cands.length) { skipped.push({ key: e.key, label: e.section, reason: `No "${e.key}" field on this page (another section/tab?) – value ₹${v.toLocaleString('en-IN')}` }); continue; }
    if (cands.length > 1) { needsUser.push({ key: e.key, label: cands.map((f) => f.label).join(' / ').slice(0, 160), reason: `More than one field matches – Jiv did not guess. Enter ₹${v.toLocaleString('en-IN')} in the right one.` }); continue; }
    const f = cands[0];
    if (used.has(f.fid)) { needsUser.push({ key: e.key, label: f.label, reason: 'Field matched two items – not filled.' }); continue; }
    used.add(f.fid);
    if (f.disabled || f.readOnly) { skipped.push({ key: e.key, label: f.label, reason: `Read-only (computed or prefilled by the portal${f.value ? `: ${f.value}` : ''})` }); continue; }
    if (f.blocked) { needsUser.push({ key: e.key, label: f.label, reason: `Blocked by Jiv safety (${f.blocked}). Enter ₹${v.toLocaleString('en-IN')} yourself.` }); continue; }
    if (!FILLABLE.has(f.kind)) { needsUser.push({ key: e.key, label: f.label, reason: `Not a plain number box (${f.kind}) – enter ₹${v.toLocaleString('en-IN')} yourself.` }); continue; }
    const cur = numOf(f.value);
    if (cur != null && cur !== 0) {
      if (cur === v) skipped.push({ key: e.key, label: f.label, reason: 'Already shows the same amount' });
      else needsUser.push({ key: e.key, label: f.label, reason: `Portal already shows ₹${Number.isNaN(cur) ? f.value : cur.toLocaleString('en-IN')} (probably prefilled from AIS/Form 16); your answer is ₹${v.toLocaleString('en-IN')}. Jiv did not overwrite – check which is right.` });
      continue;
    }
    items.push({ fid: f.fid, value: String(v), key: e.key, label: f.label, confidence: 1 });
  }
  const guide = [];
  const allText = visible.map((f) => `${textOf(f)} ${f.section || ''} ${f.name || ''}`).join('\n');
  for (const g of GUIDE) if (g.match.test(allText)) { const t = g.text(ctx, raw || {}); if (t) guide.push(t); }
  return { items, skipped, needsUser, guide };
}

/** Buttons Jiv must never press on a return page (it never clicks anything in ITR mode; this list is shown to you). */
const FINAL_RE = /submit|proceed\s+to\s+(verif|pay)|e-?verify|verify\s+(now|later|return)|pay\s+(now|tax)|file\s+(return|now)|preview\s+and\s+submit|confirm|validate|aadhaar\s+otp|evc|dsc/i;
function finalButtons(buttons) { return [...new Set((buttons || []).filter((b) => b && (FINAL_RE.test(`${b.text || ''} ${b.ariaLabel || ''}`) || b.cls === 'final' || b.cls === 'submit')).map((b) => b.text || b.ariaLabel).filter(Boolean))]; }

module.exports = { plan, finalButtons, MAP, GUIDE, FINAL_RE };
