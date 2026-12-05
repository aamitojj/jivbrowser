'use strict';
/**
 * Regime comparison for an individual (AY rules from rules-*.js). Pure, deterministic, every step listed.
 * What it does NOT do (shown to the user as "not computed"): interest u/s 234A/B/C, carry-forward of losses,
 * indexation option for land/building, AMT, foreign tax credit, clubbing, relief u/s 89, HRA calculation (you enter the
 * exempt amount from Form 16), rounding u/s 288A/288B. The e-Filing portal computes the final figures.
 */
const n = (v) => { const x = Number(String(v == null ? '' : v).replace(/[,₹\s]/g, '')); return Number.isFinite(x) && x > 0 ? Math.round(x) : 0; };
const r0 = (x) => Math.round(x);

function slabTax(income, slabs) {
  let tax = 0; let prev = 0; const steps = [];
  for (const [top, rate] of slabs) {
    if (income <= prev) break;
    const part = Math.min(income, top) - prev;
    if (rate && part > 0) { tax += part * rate; steps.push(`${(rate * 100).toFixed(rate * 100 % 1 ? 1 : 0)}% on ₹${fmt(part)}`); }
    prev = top;
  }
  return { tax: r0(tax), steps };
}
const basicLimit = (slabs) => slabs[0][0];
function fmt(x) { return Math.round(x).toLocaleString('en-IN'); }

function ageBand(age) { const a = Number(age) || 0; return a >= 80 ? 'superSenior80plus' : a >= 60 ? 'senior60to79' : 'below60'; }

/** Normalise raw intake (strings from the form) into numbers. */
function normalise(raw = {}) {
  const i = raw || {};
  const hp = (Array.isArray(i.houseProperties) ? i.houseProperties : []).slice(0, 10).map((h) => ({ type: h && h.type === 'let' ? 'let' : 'self', rent: n(h && h.rent), municipalTax: n(h && h.municipalTax), interest: n(h && h.interest) }));
  return {
    age: Math.max(0, Math.min(120, Number(i.age) || 0)),
    residency: ['resident', 'rnor', 'nonresident'].includes(i.residency) ? i.residency : 'resident',
    salary: { gross: n(i.salaryGross) || (n(i.salary171) + n(i.salary172) + n(i.salary173)), exempt: n(i.salaryExempt), professionalTax: n(i.professionalTax), basicDa: n(i.basicDa) },
    houseProperties: hp,
    other: { savingsInterest: n(i.savingsInterest), depositInterest: n(i.depositInterest), dividends: n(i.dividends), familyPension: n(i.familyPension), other: n(i.otherIncome) },
    cg: { stcg111A: n(i.stcg111A), ltcg112A: n(i.ltcg112A), otherStcg: n(i.otherStcg), otherLtcg: n(i.otherLtcg) },
    business: { scheme: ['44AD', '44ADA'].includes(i.presumptive) ? i.presumptive : (n(i.businessIncome) ? 'regular' : null), turnover: n(i.turnover), digitalTurnover: n(i.digitalTurnover), receipts: n(i.receipts), declared: n(i.businessIncome), cashShareLow: i.cashShareLow === true || i.cashShareLow === 'yes' },
    agri: n(i.agriIncome),
    ded: { c80: n(i.d80C), ccd1b: n(i.d80CCD1B), ccd2: n(i.d80CCD2), dSelf: n(i.d80DSelf), dParents: n(i.d80DParents), selfSenior: i.d80DSelfSenior === true || i.d80DSelfSenior === 'yes', parentsSenior: i.d80DParentsSenior === true || i.d80DParentsSenior === 'yes', g80: n(i.d80G), other: n(i.dOther) },
    paid: { tds: n(i.tds), tcs: n(i.tcs), advance: n(i.advanceTax), selfAssessment: n(i.selfAssessmentTax) },
    govtEmployer: i.govtEmployer === true || i.govtEmployer === 'yes',
  };
}

/** Which rule items a computation for this intake depends on (used to refuse when an official change touches them). */
function itemsNeeded(x) {
  const s = new Set(['slabs', 'rebate', 'surcharge', 'cess']);
  if (x.salary.gross) s.add('stdDeduction');
  if (x.cg.stcg111A || x.cg.ltcg112A || x.cg.otherLtcg) s.add('capitalGains');
  if (x.business.scheme === '44AD' || x.business.scheme === '44ADA') s.add('presumptive');
  if (Object.values(x.ded).some((v) => typeof v === 'number' && v > 0)) s.add('deductions');
  return s;
}

function computeRegime(x, rules, regime) {
  const R = regime === 'new' ? rules.newRegime : rules.oldRegime;
  const isNew = regime === 'new';
  const lines = []; const notes = [];
  const L = (label, amount, how) => lines.push({ label, amount: r0(amount), how: how || '' });

  // Salary
  const sd = Math.min(R.standardDeduction, x.salary.gross);
  const salExempt = isNew ? 0 : x.salary.exempt;
  const pt = isNew ? 0 : x.salary.professionalTax;
  const salary = Math.max(0, x.salary.gross - salExempt - sd - pt);
  if (x.salary.gross) {
    L('Gross salary / pension', x.salary.gross);
    if (salExempt) L('Less: exempt allowances (from Form 16, e.g. HRA u/s 10(13A))', -salExempt);
    if (isNew && x.salary.exempt) notes.push('Exempt allowances such as HRA are not allowed in the new regime (ignored).');
    L(`Less: standard deduction u/s 16(ia) (${isNew ? 'new' : 'old'} regime cap ₹${fmt(R.standardDeduction)})`, -sd);
    if (pt) L('Less: professional tax u/s 16(iii)', -pt);
    if (isNew && x.salary.professionalTax) notes.push('Professional tax u/s 16(iii) is not allowed in the new regime (ignored).');
    L('Income from salary', salary);
  }
  // House property
  let hp = 0; let selfInterest = 0;
  for (const h of x.houseProperties) {
    if (h.type === 'let') { const nav = Math.max(0, h.rent - h.municipalTax); hp += nav - 0.3 * nav - h.interest; } else if (!isNew) selfInterest += h.interest;
    else if (h.interest) notes.push('Home-loan interest on a self-occupied house is not allowed in the new regime (ignored).');
  }
  if (!isNew) hp -= Math.min(selfInterest, rules.oldRegime.deductionCaps['24(b) self-occupied']);
  if (hp < 0) {
    if (isNew) { notes.push('House-property loss cannot be set off against other income in the new regime (taken as nil; carry-forward not computed).'); hp = 0; } else if (hp < -200000) { notes.push('House-property loss set off is limited to ₹2,00,000 (rest carried forward – not computed).'); hp = -200000; }
  }
  if (x.houseProperties.length) L('Income from house property (30% standard deduction on let-out value, less interest)', hp);
  // Business (presumptive)
  let biz = 0; const P = rules.presumptive;
  if (x.business.scheme === '44AD') {
    const cashT = Math.max(0, x.business.turnover - x.business.digitalTurnover);
    const deemed = cashT * P['44AD'].rate + x.business.digitalTurnover * P['44AD'].digitalRate;
    biz = Math.max(deemed, x.business.declared);
    const limit = x.business.cashShareLow ? P['44AD'].turnoverLimitLowCash : P['44AD'].turnoverLimit;
    if (x.business.turnover > limit) notes.push(`Turnover above ₹${fmt(limit)}: section 44AD is not available – you need regular books (ITR-3).`);
    L('Business income u/s 44AD (8% / 6% digital, or higher declared)', biz);
  } else if (x.business.scheme === '44ADA') {
    biz = Math.max(x.business.receipts * P['44ADA'].rate, x.business.declared);
    const limit = x.business.cashShareLow ? P['44ADA'].receiptsLimitLowCash : P['44ADA'].receiptsLimit;
    if (x.business.receipts > limit) notes.push(`Receipts above ₹${fmt(limit)}: section 44ADA is not available – you need regular books (ITR-3).`);
    L('Professional income u/s 44ADA (50%, or higher declared)', biz);
  } else if (x.business.scheme === 'regular') { biz = x.business.declared; L('Business / professional income (as you entered)', biz); }
  // Other sources
  const fpDed = Math.min(Math.round(x.other.familyPension / 3), R.familyPensionMax);
  const other = x.other.savingsInterest + x.other.depositInterest + x.other.dividends + x.other.other + Math.max(0, x.other.familyPension - fpDed);
  if (other) L('Income from other sources (interest, dividends, family pension less 57(iia), other)', other);
  // Capital gains
  const special = x.cg.stcg111A + x.cg.ltcg112A + x.cg.otherLtcg;
  if (special) L('Capital gains at special rates (111A, 112A, other LTCG)', special);
  if (x.cg.otherStcg) L('Other short-term capital gains (slab rates)', x.cg.otherStcg);
  if (x.cg.otherLtcg) notes.push('Other long-term gains are taxed at 12.5% without indexation; the 20%-with-indexation option for land/buildings bought before 23-07-2024 is not computed.');

  const gti = salary + hp + biz + other + special + x.cg.otherStcg;
  L('Gross total income', gti);

  // Deductions (Chapter VI-A) – never against special-rate gains
  const C = rules.oldRegime.deductionCaps; const ded = [];
  const senior = x.age >= 60;
  if (!isNew) {
    if (x.ded.c80) ded.push(['80C / 80CCC / 80CCD(1)', Math.min(x.ded.c80, C['80C+80CCC+80CCD(1)'])]);
    if (x.ded.ccd1b) ded.push(['80CCD(1B) NPS', Math.min(x.ded.ccd1b, C['80CCD(1B)'])]);
    if (x.ded.dSelf) ded.push(['80D self/family', Math.min(x.ded.dSelf, x.ded.selfSenior || senior ? C['80D self (senior)'] : C['80D self (non-senior)'])]);
    if (x.ded.dParents) ded.push(['80D parents', Math.min(x.ded.dParents, x.ded.parentsSenior ? C['80D parents (senior)'] : C['80D parents (non-senior)'])]);
    if (senior && x.residency !== 'nonresident') { const t = Math.min(x.other.savingsInterest + x.other.depositInterest, C['80TTB']); if (t) ded.push(['80TTB interest (senior)', t]); } else { const t = Math.min(x.other.savingsInterest, C['80TTA']); if (t) ded.push(['80TTA savings interest', t]); }
    if (x.ded.g80) { ded.push(['80G donations (eligible amount as you entered)', x.ded.g80]); notes.push('80G: Jiv uses the eligible amount you entered; it does not apply the 50%/100% and qualifying-limit rules.'); }
    if (x.ded.other) { ded.push(['Other Chapter VI-A deductions (as you entered)', x.ded.other]); notes.push('Other deductions are taken as you entered them; Jiv does not check their limits.'); }
  } else if (Object.entries(x.ded).some(([k, v]) => k !== 'ccd2' && typeof v === 'number' && v > 0)) notes.push('Chapter VI-A deductions (80C, 80D, 80TTA/TTB, 80G …) are not allowed in the new regime, except 80CCD(2) (ignored).');
  if (x.ded.ccd2) {
    const capPct = isNew || x.govtEmployer ? 0.14 : 0.10;
    if (x.salary.basicDa) ded.push([`80CCD(2) employer NPS (cap ${capPct * 100}% of basic+DA)`, Math.min(x.ded.ccd2, Math.round(x.salary.basicDa * capPct))]);
    else { ded.push(['80CCD(2) employer NPS (as you entered – cap not checked: enter basic+DA)', x.ded.ccd2]); }
  }
  const dedRaw = ded.reduce((a, [, v]) => a + v, 0);
  const dedAllowed = Math.min(dedRaw, Math.max(0, gti - special));
  for (const [k, v] of ded) L(`Less: ${k}`, -v);
  if (dedAllowed < dedRaw) L('Deductions limited to income other than special-rate gains', dedAllowed - dedRaw);
  const ti = Math.max(0, gti - dedAllowed);
  L('Total income', ti);

  // Tax
  const slabs = isNew ? R.slabs : R.slabsByAge[ageBand(x.age)];
  const normal = Math.max(0, ti - special);
  const st = slabTax(normal, slabs);
  L(`Tax on ₹${fmt(normal)} at slab rates`, st.tax, st.steps.join(' + ') || 'below basic exemption');
  // special rates; residents may use unused basic exemption against them
  const SR = rules.specialRates;
  let unused = x.residency === 'nonresident' ? 0 : Math.max(0, basicLimit(slabs) - normal);
  const useUnused = (amt) => { const u = Math.min(unused, amt); unused -= u; return amt - u; };
  const stcgT = useUnused(x.cg.stcg111A);
  const ltcg112T = useUnused(Math.max(0, x.cg.ltcg112A - SR['112A'].exemption));
  const ltcgOtherT = useUnused(x.cg.otherLtcg);
  const specialTax = stcgT * SR['111A'].rate + ltcg112T * SR['112A'].rate + ltcgOtherT * SR['112A'].rate;
  if (special) L('Tax on special-rate gains (111A 20%; 112A 12.5% above ₹1.25 lakh; other LTCG 12.5%)', specialTax);
  // 87A (resident individuals): only against slab-rate tax
  let rebate = 0; const RB = R.rebate87A;
  if (x.residency !== 'nonresident') {
    if (ti <= RB.incomeLimit) rebate = Math.min(RB.max, st.tax);
    else if (isNew && RB.marginalRelief && st.tax > ti - RB.incomeLimit) { rebate = st.tax - (ti - RB.incomeLimit); notes.push('Marginal relief under section 87A applied (income slightly above ₹12 lakh).'); }
  }
  if (rebate) L('Less: rebate u/s 87A (not available against 111A/112A tax)', -rebate);
  const taxBeforeSur = Math.max(0, st.tax - rebate) + specialTax;
  // Surcharge (with standard marginal relief)
  const surRate = (inc) => { for (const [top, rt] of R.surcharge) if (inc <= top) return rt; return 0; };
  const sr = surRate(ti); let surcharge = 0;
  if (sr) {
    const srSpecial = Math.min(sr, SR.surchargeCap);
    surcharge = Math.max(0, st.tax - rebate) * sr + specialTax * srSpecial;
    const thresholds = R.surcharge.map(([t]) => t).filter((t) => Number.isFinite(t) && t < ti);
    const T = thresholds.length ? thresholds[thresholds.length - 1] : null;
    if (T) {
      const scale = T / ti; const atT = (slabTax(normal * scale, slabs).tax + specialTax * scale); const srT = surRate(T);
      const cap = atT * (1 + srT) + (ti - T) - taxBeforeSur;
      if (surcharge > cap && cap >= 0) { surcharge = cap; notes.push('Marginal relief on surcharge applied (approximation – check with the portal).'); }
    }
    L(`Surcharge (${sr * 100}%${srSpecial < sr ? `, ${srSpecial * 100}% on special-rate gains` : ''})`, surcharge);
  }
  const cess = (taxBeforeSur + surcharge) * rules.cessRate;
  L(`Health & education cess ${rules.cessRate * 100}%`, cess);
  const totalTax = r0(taxBeforeSur + surcharge + cess);
  L('Total tax liability', totalTax);
  const paid = x.paid.tds + x.paid.tcs + x.paid.advance + x.paid.selfAssessment;
  if (paid) L('Less: TDS / TCS / advance / self-assessment tax paid', -paid);
  return { regime, grossTotalIncome: r0(gti), totalIncome: r0(ti), totalTax, paid, balance: totalTax - paid, lines, notes };
}

/**
 * compute(rawIntake, rules, { blocked }) → { ok, refused?, newRegime, oldRegime, better, notComputed }
 * `blocked`: Set of rule items an official change has touched since the rules were verified – those computations are refused.
 */
function compute(raw, rules, { blocked = new Set() } = {}) {
  if (!rules) return { ok: false, refused: ['No verified tax rules for this assessment year.'] };
  const x = normalise(raw);
  const need = itemsNeeded(x);
  const hit = [...need].filter((k) => blocked.has(k));
  if (hit.length) return { ok: false, refused: hit.map((k) => `Official sources changed something about "${k}" after Jiv's rules were verified (${rules.verifiedOn}). Jiv will not compute this until an app update brings checked rules.`), blockedItems: hit };
  const newR = computeRegime(x, rules, 'new'); const oldR = computeRegime(x, rules, 'old');
  const better = newR.totalTax < oldR.totalTax ? 'new' : oldR.totalTax < newR.totalTax ? 'old' : 'same';
  return {
    ok: true, ay: rules.ay, rulesVersion: rules.rulesVersion, newRegime: newR, oldRegime: oldR, better, saving: Math.abs(newR.totalTax - oldR.totalTax),
    notComputed: ['Interest u/s 234A/234B/234C', 'Carry-forward / set-off of earlier losses', 'Indexation option for land/building bought before 23-07-2024', 'AMT, relief u/s 89/90/91, clubbing of income', 'Rounding u/s 288A/288B', 'HRA calculation (enter the exempt amount from your Form 16)'],
  };
}

/** Late fee u/s 234F for a return filed on `filedOn` (ISO date) against `dueDate`. */
function lateFee(totalIncome, filedOn, dueDate, rules) {
  if (!filedOn || !dueDate || String(filedOn) <= String(dueDate)) return 0;
  const F = rules.fees['234F'];
  return totalIncome <= F.smallIncomeLimit ? F.feeSmall : F.fee;
}

module.exports = { compute, computeRegime, normalise, slabTax, lateFee, itemsNeeded, ageBand };
