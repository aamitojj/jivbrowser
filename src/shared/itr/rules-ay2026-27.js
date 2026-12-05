'use strict';
/**
 * Tax rules for Assessment Year 2026-27 (income of FY 2025-26), governed by the Income-tax Act, 1961.
 * Every figure has a source. Figures come only from official pages (incometax.gov.in / incometaxindia.gov.in / CBDT).
 * Ships with app releases. Web content fetched at runtime NEVER changes these numbers (see updates.js).
 * Research notes: docs/itr/RESEARCH-AY2026-27.md
 */
const S = {
  slabsPortal: 'https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1',
  thresholds: 'https://www.incometaxindia.gov.in/w/threshold-limits-under-income-tax-act',
  benefits: 'https://www.incometaxindia.gov.in/w/employees-benefits-allowable',
  returnOfIncome: 'https://www.incometaxindia.gov.in/w/return-of-income',
  memo2026: 'https://www.incometaxindia.gov.in/documents/81799/11848482/memo-2026.pdf',
  transitionFaq: 'https://www.incometaxindia.gov.in/documents/81799/11848482/Updated-FQAs-on-Interplay%26Transitions.pdf/e10ad2b6-9495-de90-58d3-20606d8954ae?t=1775128640970',
  notif45: 'https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-04/Notification%20No.45_2026.pdf',
  circular7: 'https://www.incometaxindia.gov.in/documents/d/guest/circular-7-2026-pdf',
  downloads: 'https://www.incometax.gov.in/iec/foportal/downloads/income-tax-returns',
  capitalGain: 'https://www.incometaxindia.gov.in/w/capital-gain',
};

module.exports = Object.freeze({
  ay: '2026-27', fy: '2025-26', act: 'Income-tax Act, 1961',
  actNote: 'The Income-tax Act, 2025 came into force on 1 April 2026, but income of FY 2025-26 is returned for AY 2026-27 under the 1961 Act. Income from 1 April 2026 is "Tax Year 2026-27" under the 2025 Act; that return is due in 2027 and Jiv does not have rules for it yet.',
  actSource: S.transitionFaq,
  verifiedOn: '2026-11-10',
  rulesVersion: '2026.11.10-1',
  sources: S,

  newRegime: {
    // 115BAC(1A), AY 2026-27 – memo-2026 / portal slab table
    slabs: [[400000, 0], [800000, 0.05], [1200000, 0.10], [1600000, 0.15], [2000000, 0.20], [2400000, 0.25], [Infinity, 0.30]],
    standardDeduction: 75000, // 16(ia) proviso – thresholds page item 22
    familyPensionMax: 25000, // 57(iia)
    rebate87A: { max: 60000, incomeLimit: 1200000, marginalRelief: true, slabTaxOnly: true }, // thresholds 8A + note
    surcharge: [[5000000, 0], [10000000, 0.10], [20000000, 0.15], [Infinity, 0.25]], // 37% band not applicable in new regime
    allowed: ['80CCD(2)', '80CCH', '24(b) let-out'],
    source: S.slabsPortal,
  },
  oldRegime: {
    slabsByAge: {
      below60: [[250000, 0], [500000, 0.05], [1000000, 0.20], [Infinity, 0.30]],
      senior60to79: [[300000, 0], [500000, 0.05], [1000000, 0.20], [Infinity, 0.30]],
      superSenior80plus: [[500000, 0], [1000000, 0.20], [Infinity, 0.30]],
    },
    standardDeduction: 50000,
    familyPensionMax: 15000,
    rebate87A: { max: 12500, incomeLimit: 500000, marginalRelief: false },
    surcharge: [[5000000, 0], [10000000, 0.10], [20000000, 0.15], [50000000, 0.25], [Infinity, 0.37]],
    deductionCaps: {
      '80C+80CCC+80CCD(1)': 150000, '80CCD(1B)': 50000,
      '80D self (non-senior)': 25000, '80D self (senior)': 50000, '80D parents (non-senior)': 25000, '80D parents (senior)': 50000,
      '80TTA': 10000, '80TTB': 50000, '24(b) self-occupied': 200000,
    },
    source: S.thresholds,
  },
  cessRate: 0.04, // Health & Education cess on tax + surcharge – portal note ***
  specialRates: {
    // transfers on/after 23 July 2024 (Finance (No.2) Act 2024) – capital-gain page
    '111A': { rate: 0.20 },
    '112A': { rate: 0.125, exemption: 125000 },
    surchargeCap: 0.15, // enhanced 25%/37% not levied on 111A/112A/dividend – portal note *
    source: S.capitalGain,
  },
  presumptive: {
    '44AD': { rate: 0.08, digitalRate: 0.06, turnoverLimit: 20000000, turnoverLimitLowCash: 30000000 },
    '44ADA': { rate: 0.50, receiptsLimit: 5000000, receiptsLimitLowCash: 7500000 },
    source: S.thresholds,
  },
  fees: {
    '234F': { fee: 5000, feeSmall: 1000, smallIncomeLimit: 500000 },
    '234I': { fee: 5000, feeSmall: 1000, smallIncomeLimit: 500000, note: 'revised return filed beyond 9 months (but before 12) from end of the relevant AY' },
    source: S.thresholds,
  },
  dueDates: {
    // Explanation 2 to 139(1) table – Return of Income page; audit cases extended by Circular 07/2026
    nonAudit: '2026-07-31', businessNoAudit: '2026-08-31', audit: '2026-11-21', transferPricing: '2026-11-30',
    belated: '2026-12-31', revised: '2027-03-31', eVerifyDays: 30, // updated-return (ITR-U) window: see `unverified`
    sources: [S.returnOfIncome, S.circular7],
  },
  forms: {
    'ITR-1': { incomeLimit: 5000000, maxHouseProperties: 2, ltcg112aLimit: 125000, agriLimit: 5000, residentOnly: true, source: S.notif45 },
    'ITR-4': { incomeLimit: 5000000, maxHouseProperties: 2, ltcg112aLimit: 125000, agriLimit: 5000, residentOnly: true, presumptive: true, source: S.notif45 },
    // Note: the portal help page still says "One House Property"; Notification 45/2026 (the binding text, rule 12(1)(a)(ii)
    // and 12(1)(ca) proviso item (IG)) says "two house properties" for both ITR-1 and ITR-4. ITR-2: no business income;
    // ITR-3: business/profession not eligible for ITR-4 (rule 12 / portal "Which ITR form" help).
    whichFormHelp: 'https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1',
  },
  // Snapshot of the official downloads page when these rules were verified (update checker compares against it).
  baseline: {
    checkedOn: '2026-11-10',
    utilities: {
      'Common Offline Utility': { version: '1.2.5', latest: '2026-10-16' },
      'ITR 1': { version: '1.2', latest: '2026-07-31', schemaLatest: '2026-06-30' },
      'ITR 2': { version: '1.4', latest: '2026-08-13', schemaLatest: '2026-08-13' },
      'ITR 3': { version: '1.4', latest: '2026-10-15', schemaLatest: '2026-06-30' },
      'ITR 4': { version: '1.2', latest: '2026-09-01', schemaLatest: '2026-06-30' },
    },
    latestNews: '2026-11-06',
  },
  unverified: [
    'Time limit for an updated return (ITR-U, section 139(8A)) – secondary sources say 48 months from the end of the AY; not confirmed on an official page here, so Jiv does not state or use it.',
    'Interest u/s 234A/234B/234C – not computed (the portal computes it).',
    'Labels of the live e-Filing return pages (behind login) – the field map follows the official form text in Notification 45/2026 and was tested only on local imitation pages.',
    'Surcharge marginal-relief edge cases are computed by the standard formula but not checked against an official worked example.',
    'Exact 87A interaction with special-rate income (111A/112A) beyond the official note "rebate shall not exceed tax at 115BAC(1A) rates".',
    'Section 80D/80TTB senior-citizen status of each insured person is taken from your answers.',
  ],
});
