'use strict';
/**
 * Jiv ITR (main process). Guided intake, regime comparison and fill-on-page for the Indian income-tax return.
 *
 * Hard limits (enforced here, not just in the UI):
 *  - Never logs in, never reads/types passwords, OTPs, Aadhaar OTP, EVC, PAN, Aadhaar or bank numbers on the portal.
 *  - Never clicks anything (no Submit / Proceed to verification / e-Verify / Pay). There is no click path in this module.
 *  - Fills only on incometax.gov.in pages (or local Jiv test fixtures under /jiv-itr-fixture/), through the normal
 *    scan → safety.validatePlan → fill pipeline (AI-assisted mode gate + challenge pause apply; no AI provider is called).
 *  - Profile is per AY, encrypted with the OS keychain (safeStorage) and respects the PIN lock. Nothing goes to AI.
 *  - Fetched web pages are compared with the shipped rules; they never change a tax figure.
 */
const itrRules = require('../shared/itr/rules');
const intake = require('../shared/itr/intake');
const compute = require('../shared/itr/compute');
const { recommend } = require('../shared/itr/recommend');
const fieldMap = require('../shared/itr/fieldMap');
const privacy = require('../shared/itr/privacy');
const updates = require('../shared/itr/updates');

const PORTAL_LOGIN = 'https://eportal.incometax.gov.in/iec/foservices/#/login';
const FILL_ITEMS_BLOCKING = ['slabs', 'rebate', 'stdDeduction', 'surcharge', 'cess', 'capitalGains', 'presumptive', 'deductions', 'review'];

function fillAllowedUrl(u) {
  try {
    const x = new URL(u);
    if (x.protocol === 'https:' && (x.hostname === 'incometax.gov.in' || x.hostname.endsWith('.incometax.gov.in'))) return 'portal';
    if (x.protocol === 'http:' && (x.hostname === '127.0.0.1' || x.hostname === 'localhost') && /\/jiv-itr-fixture\//.test(x.pathname)) return 'fixture';
  } catch { /* ignore */ }
  return null;
}

function reviewChecklist(rec, cmp) {
  return [
    'Compare every prefilled amount with your AIS, TIS, Form 26AS and Form 16 (mismatches lead to notices).',
    `Form: ${rec && rec.form ? rec.form : 'not decided'} – confirm on the portal's "Which ITR form" step.`,
    `Regime: choose deliberately (Jiv's comparison: ${cmp && cmp.ok ? (cmp.better === 'same' ? 'same tax' : `${cmp.better} regime lower by ₹${cmp.saving.toLocaleString('en-IN')}`) : 'not computed'}). The portal default is the new regime.`,
    'Check TDS/TCS schedules and challans (advance / self-assessment tax) against Form 26AS.',
    'Interest u/s 234A/B/C and fee u/s 234F are computed by the portal – read Part D / Tax computation before submitting.',
    'Bank account for refund must be pre-validated on the portal; select it yourself.',
    'Preview the return. YOU press Submit/Proceed and e-Verify (Aadhaar OTP / net banking / EVC / DSC) yourself – within 30 days of filing, or it is treated as not filed.',
    'Jiv is an assistant, not a Chartered Accountant. You are responsible for what you file.',
  ];
}

function createItr({ store, bset, saveBset, activeTab, scan, fill, fetchText, now = () => new Date(), log = () => {} }) {
  const ay = itrRules.current().ay; const FILE = `itr-${ay}.bin`; const STATE = 'itr-state.json';
  const rules = () => itrRules.get(ay);
  const assertUnlocked = () => { if (store.locked) throw new Error('Jiv ITR data is locked. Unlock with your PIN (Settings → Security).'); };
  // Incognito windows (IncognitoStore has `mem`) do not see saved ITR answers unless the profile is shared there.
  const load = () => { assertUnlocked(); if (store.mem instanceof Map && !store.mem.has(FILE) && !store.profileShared) return {}; return store.readSecretJson(FILE, {}); };
  const save = (p) => { assertUnlocked(); store.writeSecretJson(FILE, p || {}); };
  const state = () => { const s = store.readJson ? store.readJson(STATE, {}) : {}; return s && s.rulesVersion === rules().rulesVersion ? s : {}; };
  const saveState = (s) => { if (store.writeJson) store.writeJson(STATE, s); };
  const blocked = () => new Set((state().blocked || []));
  let inflight = null;

  function status() {
    const st = state();
    return { ...itrRules.status(now()), autoCheck: !!(bset().itr || {}).autoCheckRules, lastCheck: st.checkedAt ? { checkedAt: st.checkedAt, changes: st.changes || [], blocked: st.blocked || [], errors: st.errors || [], complete: !!st.complete } : null, locked: !!store.locked, portalUrl: PORTAL_LOGIN, sources: rules().sources };
  }

  async function checkUpdates({ auto } = {}) {
    if (auto) { if (!(bset().itr || {}).autoCheckRules) return { skipped: 'auto-check is off', ...status() }; if (!updates.due(state().checkedAt, now())) return { skipped: 'checked within the last day', ...status() }; }
    if (!inflight) {
      inflight = (async () => {
        const r = await updates.check(rules(), fetchText, now());
        saveState({ ...r, rulesVersion: rules().rulesVersion });
        log(`itr: rule check ${r.complete ? 'complete' : 'incomplete'}, ${r.changes.length} change(s), blocked=${r.blocked.join(',') || 'none'}`);
        return r;
      })().finally(() => { inflight = null; });
    }
    await inflight; return status();
  }

  function computeAll() {
    const p = load(); const input = intake.toComputeInput(p); const R = rules();
    const cmp = compute.compute(input, R, { blocked: blocked() });
    const rec = recommend(input, R);
    const regime = p.regimeChoice === 'new' || p.regimeChoice === 'old' ? p.regimeChoice : (cmp.ok && cmp.better === 'old' ? 'old' : 'new');
    let fee = null;
    if (cmp.ok) {
      const today = now().toISOString().slice(0, 10); const due = input.presumptive && input.presumptive !== '' ? R.dueDates.businessNoAudit : R.dueDates.nonAudit;
      const ti = (regime === 'old' ? cmp.oldRegime : cmp.newRegime).totalIncome;
      fee = { dueDate: due, ifFiledToday: compute.lateFee(ti, today, due, R), note: 'Fee u/s 234F if filed today (non-audit case); the portal computes the final figure along with interest u/s 234A/B/C.' };
    }
    return { compute: cmp, recommendation: rec, regime, fee, checklist: reviewChecklist(rec, cmp), disclaimer: 'Jiv ITR is an assistant, not a Chartered Accountant. Figures follow the rules Jiv verified on ' + R.verifiedOn + ' from official sources; correctness cannot be guaranteed. You review and submit the return yourself.' };
  }

  async function fillPage() {
    const t = activeTab(); if (!t) throw new Error('No tab is open.');
    const url = t.view.webContents.getURL(); const where = fillAllowedUrl(url);
    if (!where) throw new Error(`Open your return on the e-Filing portal (incometax.gov.in) first, log in yourself, and go to the section you want filled. Jiv fills only there. (${PORTAL_LOGIN})`);
    const b = blocked(); const hard = FILL_ITEMS_BLOCKING.filter((k) => b.has(k));
    if (hard.length) throw new Error(`Official sources changed something Jiv's figures depend on (${hard.join(', ')}) after the rules were verified. Jiv will not fill amounts until an app update brings checked rules. See jiv://itr for details.`);
    const p = load(); if (!Object.keys(p).length) throw new Error('No Jiv ITR answers saved yet. Open jiv://itr and fill the guided questions first.');
    const all = computeAll();
    const page = await scan(); // AI-assisted mode + challenge pause gates live inside scan()/fill()
    const pl = fieldMap.plan(page.fields, intake.toComputeInput(p), { rules: rules(), form: all.recommendation.form || 'ITR-1', regime: all.regime, better: all.compute.ok ? all.compute.better : all.regime });
    let results = []; let rejected = [];
    if (pl.items.length) ({ results, rejected } = await fill(pl.items.map(({ fid, value, confidence }) => ({ fid, value, confidence }))));
    const okIds = new Set(results.filter((r) => r.ok).map((r) => r.fid));
    const filled = pl.items.filter((i) => okIds.has(i.fid)).map((i) => ({ key: i.key, label: i.label, value: Number(i.value).toLocaleString('en-IN') }));
    const failed = pl.items.filter((i) => !okIds.has(i.fid)).map((i) => ({ key: i.key, label: i.label, reason: (rejected.find((r) => r.fid === i.fid) || {}).reason || 'The page did not accept the value' }));
    log(`itr: fill on ${where} page – filled ${filled.length}, skipped ${pl.skipped.length}, needs-you ${pl.needsUser.length + failed.length}`);
    return {
      where, section: page.title || '', filled, skipped: pl.skipped, needsUser: [...pl.needsUser, ...failed], guide: pl.guide,
      notClicked: fieldMap.finalButtons(page.buttons), regime: all.regime, form: all.recommendation.form,
      fieldMapWarning: b.has('fieldMap') ? 'The official utilities/schema changed after Jiv\'s field labels were checked – double-check every filled box.' : null,
      checklist: all.checklist, disclaimer: all.disclaimer,
    };
  }

  const handlers = {
    'itr:status': () => status(),
    'itr:schema': () => ({ steps: intake.STEPS }),
    'itr:get': () => privacy.publicView(load()),
    // Autosave-friendly: everything valid is saved; an invalid PAN/IFSC is NOT stored (the previous value is kept) and
    // comes back as a warning instead of failing the whole section.
    'itr:save': (edit) => {
      const stored = load(); const merged = intake.sanitize(privacy.mergeEdit(stored, edit && typeof edit === 'object' ? edit : {})); const warnings = [];
      if (merged.pan) { merged.pan = merged.pan.toUpperCase(); if (!privacy.validPan(merged.pan)) { warnings.push('PAN not saved: it must look like ABCDE1234F.'); if (stored.pan) merged.pan = stored.pan; else delete merged.pan; } }
      if (merged.ifsc) { merged.ifsc = merged.ifsc.toUpperCase(); if (!privacy.validIfsc(merged.ifsc)) { warnings.push('IFSC not saved: it must look like SBIN0001234.'); if (stored.ifsc) merged.ifsc = stored.ifsc; else delete merged.ifsc; } }
      save(merged); return { ...privacy.publicView(merged), _warnings: warnings };
    },
    'itr:clear': () => { save({}); return {}; },
    'itr:compute': () => computeAll(),
    'itr:checkUpdates': (a) => checkUpdates({ auto: !!(a && a.auto) }),
    'itr:setAutoCheck': (on) => { saveBset({ itr: { autoCheckRules: !!(on && typeof on === 'object' ? on.on : on) } }); return status(); },
    'itr:fill': () => fillPage(),
  };
  return { handlers, fillAllowedUrl, status, checkUpdates, computeAll, fillPage };
}

module.exports = { createItr, fillAllowedUrl, PORTAL_LOGIN, reviewChecklist };
