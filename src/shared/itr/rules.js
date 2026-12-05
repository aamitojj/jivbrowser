'use strict';
/** Registry of verified rule sets. A new assessment / tax year only arrives with an app release. Pure. */
const AY2026 = require('./rules-ay2026-27');
const RULES = Object.freeze({ '2026-27': AY2026 });

/**
 * Which return can be filed with Jiv's rules on `now`. Income of FY 2025-26 (AY 2026-27) can be filed until
 * 31 Dec 2026 (belated) / revised until 31 Mar 2027 / updated (ITR-U) later. From 1 Apr 2027 the next return is for
 * Tax Year 2026-27 under the Income-tax Act, 2025 – Jiv has no rules for it yet and says so.
 */
function status(now = new Date()) {
  const d = now.toISOString().slice(0, 10); const r = AY2026; const D = r.dueDates;
  let phase;
  if (d <= D.nonAudit) phase = 'Original return (due 31 Jul 2026 for most individuals)';
  else if (d <= D.businessNoAudit) phase = 'Original return still on time only for non-audit business cases (31 Aug 2026); otherwise belated u/s 139(4) with fee u/s 234F';
  else if (d <= D.audit) phase = 'Original return on time only for audit cases (21 Nov 2026); otherwise belated return u/s 139(4) with fee u/s 234F';
  else if (d <= D.belated) phase = 'Belated return u/s 139(4) – last date 31 Dec 2026, fee u/s 234F applies';
  else if (d <= D.revised) phase = 'Only a revised return (if already filed) or an updated return ITR-U';
  else phase = 'Only an updated return (ITR-U, section 139(8A)) for AY 2026-27';
  const nextYear = d >= '2027-04-01' ? 'Income from 1 Apr 2026 (Tax Year 2026-27) is filed under the Income-tax Act, 2025 – Jiv does not have verified rules for it yet.' : null;
  return { ay: r.ay, act: r.act, verifiedOn: r.verifiedOn, rulesVersion: r.rulesVersion, phase, nextYear, actNote: r.actNote, actSource: r.actSource, dueDates: D, unverified: r.unverified };
}
const get = (ay) => RULES[ay] || null;
const current = () => AY2026;
module.exports = { RULES, get, current, status };
