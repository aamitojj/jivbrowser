'use strict';
/** Deterministic intake wizard schema + sanitiser for Jiv ITR (works in Normal mode – no AI involved). Pure. */
const YN = [['no', 'No'], ['yes', 'Yes']];
const num = (key, label, help) => ({ key, label, type: 'amount', help });
const STEPS = Object.freeze([
  { id: 'you', title: 'About you', fields: [
    { key: 'taxpayerType', label: 'Who is filing?', type: 'select', options: [['individual', 'An individual (me)'], ['huf', 'HUF'], ['firm', 'Firm'], ['llp', 'LLP'], ['company', 'Company'], ['trust', 'Trust / institution']] },
    { key: 'age', label: 'Your age on 31 March 2026', type: 'number', help: '60+ = senior, 80+ = super-senior (old-regime slabs differ).' },
    { key: 'residency', label: 'Residential status for FY 2025-26', type: 'select', options: [['resident', 'Resident (ordinarily resident)'], ['rnor', 'Resident but not ordinarily resident'], ['nonresident', 'Non-resident']] },
    { key: 'govtEmployer', label: 'Employer is Central/State Government?', type: 'select', options: YN, help: 'Only changes the 80CCD(2) cap in the old regime.' },
  ] },
  { id: 'salary', title: 'Salary / pension (from Form 16 Part B)', fields: [
    num('salary171', 'Salary as per section 17(1)'), num('salary172', 'Value of perquisites u/s 17(2)'), num('salary173', 'Profits in lieu of salary u/s 17(3)'),
    num('salaryExempt', 'Allowances exempt u/s 10 (e.g. HRA) – old regime only'), num('professionalTax', 'Professional tax u/s 16(iii) – old regime only'),
    num('basicDa', 'Basic salary + DA (only to check the 80CCD(2) cap)'),
  ] },
  { id: 'house', title: 'House property (up to two for ITR-1/ITR-4)', fields: [
    { key: 'hp1Type', label: 'Property 1', type: 'select', options: [['', 'None'], ['self', 'Self-occupied'], ['let', 'Let out']] },
    num('hp1Rent', 'Property 1: rent received (if let out)'), num('hp1MunicipalTax', 'Property 1: municipal tax paid'), num('hp1Interest', 'Property 1: home-loan interest'),
    { key: 'hp2Type', label: 'Property 2', type: 'select', options: [['', 'None'], ['self', 'Self-occupied'], ['let', 'Let out']] },
    num('hp2Rent', 'Property 2: rent received'), num('hp2MunicipalTax', 'Property 2: municipal tax paid'), num('hp2Interest', 'Property 2: home-loan interest'),
    { key: 'hpMore', label: 'More than two house properties?', type: 'select', options: YN },
  ] },
  { id: 'other', title: 'Other income (check AIS / TIS)', fields: [
    num('savingsInterest', 'Savings bank interest'), num('depositInterest', 'FD / RD / other deposit interest'), num('dividends', 'Dividends'),
    num('familyPension', 'Family pension'), num('otherIncome', 'Other income (other sources)'), num('agriIncome', 'Agricultural income (exempt; for form choice)'),
  ] },
  { id: 'cg', title: 'Capital gains (from your broker\'s capital-gains statement)', fields: [
    num('stcg111A', 'Short-term gains on listed equity / equity MF (111A)'), num('ltcg112A', 'Long-term gains on listed equity / equity MF (112A), before ₹1.25 lakh exemption'),
    num('otherStcg', 'Other short-term gains (slab rate)'), num('otherLtcg', 'Other long-term gains (12.5%)'),
  ] },
  { id: 'business', title: 'Business / profession', fields: [
    { key: 'presumptive', label: 'Business or professional income?', type: 'select', options: [['', 'None'], ['44AD', 'Business – presumptive 44AD'], ['44ADA', 'Profession – presumptive 44ADA'], ['regular', 'Yes – regular books (not presumptive)']] },
    num('turnover', '44AD: total turnover'), num('digitalTurnover', '44AD: part received by bank / digital modes'),
    num('receipts', '44ADA: gross receipts'), num('receiptsDigital', '44ADA: part received by bank / digital modes'),
    num('businessIncome', 'Profit you declare (if higher than presumptive, or regular books)'),
    { key: 'cashShareLow', label: 'Cash receipts ≤ 5% of total?', type: 'select', options: YN, help: 'Raises the 44AD limit to ₹3 crore / 44ADA to ₹75 lakh.' },
  ] },
  { id: 'deductions', title: 'Deductions (old regime; new regime allows only 80CCD(2))', fields: [
    num('d80C', '80C / 80CCC / 80CCD(1) (PF, PPF, ELSS, LIC, tuition …)'), num('d80CCD1B', '80CCD(1B) extra NPS'), num('d80CCD2', '80CCD(2) employer NPS contribution'),
    num('d80DSelf', '80D health insurance – self/family'), { key: 'd80DSelfSenior', label: 'Self/spouse is a senior citizen?', type: 'select', options: YN },
    num('d80DParents', '80D health insurance – parents'), { key: 'd80DParentsSenior', label: 'Parents are senior citizens?', type: 'select', options: YN },
    num('d80G', '80G donations – eligible amount'), num('dOther', 'Other Chapter VI-A deductions (80E, 80EEA, 80U …)'),
  ] },
  { id: 'paid', title: 'Taxes already paid (check Form 26AS / AIS)', fields: [
    num('tds', 'TDS (salary + others)'), num('tcs', 'TCS'), num('advanceTax', 'Advance tax'), num('selfAssessmentTax', 'Self-assessment tax'),
  ] },
  { id: 'checks', title: 'Form eligibility questions', fields: [
    { key: 'director', label: 'Director in a company at any time in the year?', type: 'select', options: YN },
    { key: 'unlistedShares', label: 'Held unlisted equity shares?', type: 'select', options: YN },
    { key: 'foreignAssets', label: 'Assets / income / signing authority outside India?', type: 'select', options: YN },
    { key: 'tds194N', label: 'TDS deducted u/s 194N (cash withdrawals)?', type: 'select', options: YN },
    { key: 'esopDeferred', label: 'Tax on start-up ESOPs deferred?', type: 'select', options: YN },
    { key: 'carryForwardLoss', label: 'Losses to carry forward or brought forward?', type: 'select', options: YN },
  ] },
  { id: 'identity', title: 'Identity & refund bank (encrypted on this device; never sent to AI; Jiv does not type these on the portal)', fields: [
    { key: 'pan', label: 'PAN', type: 'secret' }, { key: 'aadhaar', label: 'Aadhaar', type: 'secret' },
    { key: 'bankAccount', label: 'Refund bank account number', type: 'secret' }, { key: 'ifsc', label: 'IFSC', type: 'text' },
    { key: 'regimeChoice', label: 'Regime you will choose', type: 'select', options: [['auto', 'Whichever Jiv shows is lower'], ['new', 'New regime (default)'], ['old', 'Old regime (opt out)']] },
  ] },
]);
const FIELDS = new Map(STEPS.flatMap((s) => s.fields).map((f) => [f.key, f]));

function sanitize(raw) {
  const out = {};
  for (const [k, v] of Object.entries(raw || {})) {
    const f = FIELDS.get(k); if (!f) continue;
    if (f.type === 'amount') { const x = Number(String(v == null ? '' : v).replace(/[,₹\s]/g, '')); if (Number.isFinite(x) && x > 0) out[k] = Math.min(Math.round(x), 1e12); }
    else if (f.type === 'number') { const x = Number(v); if (Number.isFinite(x) && x >= 0) out[k] = Math.min(Math.round(x), 130); }
    else if (f.type === 'select') { if (f.options.some(([o]) => o === v)) out[k] = v; }
    else out[k] = String(v == null ? '' : v).replace(/\p{Cc}/gu, '').trim().slice(0, 64);
  }
  return out;
}
/** Stored profile → input for compute/recommend/fieldMap */
function toComputeInput(p) {
  const x = { ...(p || {}) };
  x.houseProperties = [1, 2].filter((i) => p && p[`hp${i}Type`]).map((i) => ({ type: p[`hp${i}Type`], rent: p[`hp${i}Rent`], municipalTax: p[`hp${i}MunicipalTax`], interest: p[`hp${i}Interest`] }));
  if (p && p.hpMore === 'yes') x.houseProperties.push({ type: 'self' }, { type: 'self' });
  return x;
}
module.exports = { STEPS, FIELDS, sanitize, toComputeInput };
