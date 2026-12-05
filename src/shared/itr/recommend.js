'use strict';
/**
 * Which ITR form fits an individual (AY rules forms table + Income-tax Rules rule 12 as amended by Notification 45/2026).
 * Conservative: anything Jiv was not told, or that ITR-1/4 excludes, moves you to ITR-2/3. HUFs/firms/companies/trusts
 * (ITR-5/6/7) are out of scope – Jiv says so instead of guessing.
 */
const C = require('./compute');

function recommend(raw, rules) {
  const i = raw || {}; const x = C.normalise(i);
  const why = []; const blockers1 = [];
  if (i.taxpayerType && i.taxpayerType !== 'individual') {
    const map = { huf: 'ITR-2/3/4 (HUF)', firm: 'ITR-4 or ITR-5', llp: 'ITR-5', company: 'ITR-6', trust: 'ITR-7' };
    return { form: null, outOfScope: true, why: [`Jiv ITR only guides individuals. For a ${i.taxpayerType} the usual form is ${map[i.taxpayerType] || 'ITR-5/6/7'} – please use a CA or the portal's own guidance.`] };
  }
  const comp = C.compute(i, rules);
  const ti = comp.ok ? Math.max(comp.newRegime.totalIncome, comp.oldRegime.totalIncome) : null;
  const flag = (cond, text) => { if (cond) blockers1.push(text); };
  const F1 = rules.forms['ITR-1'];
  flag(x.residency !== 'resident', 'you are not a resident (ordinarily resident)');
  flag(ti == null || ti > F1.incomeLimit, `total income is above ₹50 lakh${ti == null ? ' (or could not be computed)' : ''}`);
  flag(x.houseProperties.length > F1.maxHouseProperties, `you have more than ${F1.maxHouseProperties} house properties`);
  flag(x.cg.stcg111A > 0 || x.cg.otherStcg > 0 || x.cg.otherLtcg > 0, 'you have capital gains other than 112A');
  flag(x.cg.ltcg112A > F1.ltcg112aLimit, 'your 112A long-term gains are above ₹1.25 lakh');
  flag(x.agri > F1.agriLimit, 'agricultural income is above ₹5,000');
  const yes = (k) => i[k] === true || i[k] === 'yes';
  flag(yes('director'), 'you are a company director');
  flag(yes('unlistedShares'), 'you held unlisted equity shares');
  flag(yes('foreignAssets'), 'you have assets or income outside India');
  flag(yes('tds194N'), 'TDS was deducted u/s 194N (cash withdrawals)');
  flag(yes('esopDeferred'), 'tax on ESOPs is deferred');
  flag(yes('carryForwardLoss'), 'you want to carry forward / set off earlier losses');
  const hpLoss = x.houseProperties.some((h) => h.type === 'let' && h.interest > (h.rent - h.municipalTax) * 0.7) || x.houseProperties.filter((h) => h.type === 'self').reduce((a, h) => a + h.interest, 0) > 200000;
  flag(hpLoss && yes('carryForwardLoss'), 'house-property loss to carry forward');
  const hasBiz = !!x.business.scheme;
  const presumptiveOk = (x.business.scheme === '44AD' && x.business.turnover <= (x.business.cashShareLow ? rules.presumptive['44AD'].turnoverLimitLowCash : rules.presumptive['44AD'].turnoverLimit)) ||
    (x.business.scheme === '44ADA' && x.business.receipts <= (x.business.cashShareLow ? rules.presumptive['44ADA'].receiptsLimitLowCash : rules.presumptive['44ADA'].receiptsLimit));

  let form;
  if (!hasBiz) {
    form = blockers1.length ? 'ITR-2' : 'ITR-1';
    if (form === 'ITR-1') why.push('Resident individual, total income up to ₹50 lakh, income only from salary/pension, up to two house properties, other sources and 112A gains up to ₹1.25 lakh.');
    else why.push(`ITR-1 does not fit because ${blockers1.join('; ')}. With no business income, ITR-2 is the form.`);
  } else if (presumptiveOk && !blockers1.length) {
    form = 'ITR-4'; why.push(`Resident with presumptive income u/s ${x.business.scheme}, total income up to ₹50 lakh and no ITR-4 exclusions.`);
  } else {
    form = 'ITR-3';
    const r = []; if (!presumptiveOk) r.push(x.business.scheme === 'regular' ? 'business/professional income is not presumptive (44AD/44ADA)' : 'turnover/receipts exceed the presumptive limit');
    why.push(`ITR-4 does not fit because ${[...r, ...blockers1].join('; ')}. Business/professional income then goes in ITR-3.`);
  }
  if (form === 'ITR-1' || form === 'ITR-4') why.push(`Source: Income-tax Rules rule 12 as amended by CBDT Notification 45/2026 (${rules.forms['ITR-1'].source}).`);
  why.push('Missed something (director, unlisted shares, foreign assets, losses)? The answer changes – answer those questions honestly.');
  return { form, why, blockers: blockers1 };
}

module.exports = { recommend };
