'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path'); const os = require('os');
const R = require('../../src/shared/itr/rules-ay2026-27');
const RULES = require('../../src/shared/itr/rules');
const C = require('../../src/shared/itr/compute');
const { recommend } = require('../../src/shared/itr/recommend');
const FM = require('../../src/shared/itr/fieldMap');
const P = require('../../src/shared/itr/privacy');
const U = require('../../src/shared/itr/updates');
const I = require('../../src/shared/itr/intake');
const safety = require('../../src/shared/safety');
const aiMode = require('../../src/shared/aiMode');
const internal = require('../../src/main/internal');
const BS = require('../../src/shared/browserSettings');
const { Store } = require('../../src/main/store');
const { createItr, fillAllowedUrl } = require('../../src/main/itr');

const FX = path.join(__dirname, '..', 'fixtures', 'itr');
const tax = (input, regime) => C.compute(input, R)[regime === 'old' ? 'oldRegime' : 'newRegime'].totalTax;

// ---------- rules data ----------
test('itr rules: AY 2026-27 under the 1961 Act, every block has an official source, frozen', () => {
  assert.equal(R.ay, '2026-27'); assert.equal(R.act, 'Income-tax Act, 1961'); assert.ok(Object.isFrozen(R));
  for (const u of Object.values(R.sources)) assert.match(u, /^https:\/\/www\.(incometax\.gov\.in|incometaxindia\.gov\.in)\//);
  for (const k of ['newRegime', 'oldRegime', 'specialRates', 'presumptive', 'fees']) assert.ok(R[k].source, k);
  assert.ok(R.dueDates.sources.length >= 2);
  assert.deepEqual(R.newRegime.slabs.map(([t]) => t).slice(0, 6), [400000, 800000, 1200000, 1600000, 2000000, 2400000]);
  assert.equal(RULES.status(new Date('2027-04-02')).nextYear !== null, true);
  assert.match(RULES.status(new Date('2026-12-15')).phase, /Belated/);
});

// ---------- computation against official worked examples ----------
// incometaxindia.gov.in "FAQs on Computation of Tax" (documents/d/guest/faqs-on-computation-of-tax) Q16 illustrations –
// old-regime slabs (below 60) and surcharge marginal relief; same rates/surcharge as AY 2026-27 old regime.
test('itr compute: official illustration – Mr Mukesh, total income ₹51,00,000 (old regime) → ₹14,69,000', () => {
  assert.equal(tax({ age: 40, otherIncome: 5100000 }, 'old'), 1469000);
});
test('itr compute: official illustration – Mr Raja, total income ₹1,02,00,000 → ₹34,25,500 (marginal relief applies)', () => {
  assert.equal(tax({ age: 35, otherIncome: 10200000 }, 'old'), 3425500);
});
test('itr compute: official illustration – Mr Karan, total income ₹1,07,00,000 → ₹36,14,910 (no marginal relief)', () => {
  assert.equal(tax({ age: 35, otherIncome: 10700000 }, 'old'), 3614910);
});
// Same FAQ Q12 (87A): rebate up to ₹60,000 if TI ≤ ₹12 lakh; above it, tax limited to the excess over ₹12 lakh.
test('itr compute: new regime 87A – ₹12,00,000 is nil; ₹12,10,000 pays ₹10,000 + 4% cess (marginal relief)', () => {
  assert.equal(tax({ otherIncome: 1200000 }), 0);
  assert.equal(tax({ otherIncome: 1210000 }), 10400);
  assert.equal(tax({ salary171: 1275000 }), 0); // ₹75,000 standard deduction (thresholds page)
});
test('itr compute: new regime slab checkpoints (memo-2026 / portal slab table)', () => {
  // 16L: 20,000 + 40,000 + 60,000 = 1,20,000 (+4%); 24L: 3,00,000 (+4%)
  assert.equal(tax({ otherIncome: 1600000 }), 124800);
  assert.equal(tax({ otherIncome: 2400000 }), 312000);
});
test('itr compute: old regime 87A (₹12,500 up to ₹5 lakh), senior/super-senior exemption limits', () => {
  assert.equal(tax({ age: 30, otherIncome: 500000 }, 'old'), 0);
  assert.equal(tax({ age: 30, otherIncome: 1000000 }, 'old'), Math.round(112500 * 1.04));
  assert.equal(tax({ age: 65, otherIncome: 1000000 }, 'old'), Math.round(110000 * 1.04));
  assert.equal(tax({ age: 85, otherIncome: 1000000 }, 'old'), Math.round(100000 * 1.04));
});
test('itr compute: new regime ignores HRA, professional tax and 80C/80D but allows 80CCD(2)', () => {
  const base = { salary171: 2000000, salaryExempt: 200000, professionalTax: 2500, d80C: 150000, d80DSelf: 25000 };
  const r = C.compute(base, R);
  assert.equal(r.newRegime.totalIncome, 2000000 - 75000);
  assert.ok(r.newRegime.notes.some((n) => /HRA/.test(n)) && r.newRegime.notes.some((n) => /Chapter VI-A/.test(n)));
  assert.equal(r.oldRegime.totalIncome, 2000000 - 200000 - 50000 - 2500 - 150000 - 25000);
  const c2 = C.compute({ salary171: 2000000, basicDa: 1000000, d80CCD2: 200000 }, R);
  assert.equal(c2.newRegime.totalIncome, 2000000 - 75000 - 140000); // 14% cap (new regime)
  assert.equal(c2.oldRegime.totalIncome, 2000000 - 50000 - 100000); // 10% cap (non-government, old regime)
});
test('itr compute: 111A at 20%, 112A at 12.5% above ₹1.25 lakh, no 87A on them, unused exemption used', () => {
  const r = C.compute({ ltcg112A: 225000 }, R).newRegime; // only gains: 1L taxable, exemption limit 4L absorbs it
  assert.equal(r.totalTax, 0);
  const r2 = C.compute({ otherIncome: 1200000, ltcg112A: 225000 }, R).newRegime;
  // TI 14.25L > 12L → no 87A; slab tax on 12L = 60,000; 112A: 1,00,000 × 12.5% = 12,500
  assert.equal(r2.totalTax, Math.round((60000 + 12500) * 1.04));
  const r3 = C.compute({ otherIncome: 1000000, stcg111A: 100000 }, R).newRegime; // TI 11L ≤ 12L: rebate only on slab tax
  assert.equal(r3.totalTax, Math.round(20000 * 1.04));
});
test('itr compute: 44AD / 44ADA presumptive and limits flagged', () => {
  const a = C.compute({ presumptive: '44AD', turnover: 10000000, digitalTurnover: 6000000 }, R).newRegime;
  assert.ok(a.lines.some((l) => /44AD/.test(l.label) && l.amount === 4000000 * 0.08 + 6000000 * 0.06));
  const b = C.compute({ presumptive: '44ADA', receipts: 6000000 }, R).oldRegime;
  assert.ok(b.notes.some((n) => /44ADA is not available/.test(n)));
});
test('itr compute: blocked rule items are refused, never computed', () => {
  const r = C.compute({ salary171: 900000 }, R, { blocked: new Set(['slabs']) });
  assert.equal(r.ok, false); assert.match(r.refused[0], /will not compute/);
  assert.equal(C.compute({ salary171: 900000 }, R, { blocked: new Set(['capitalGains']) }).ok, true);
});
test('itr compute: late fee 234F (₹1,000 up to ₹5 lakh, else ₹5,000)', () => {
  assert.equal(C.lateFee(400000, '2026-12-01', '2026-07-31', R), 1000);
  assert.equal(C.lateFee(900000, '2026-12-01', '2026-07-31', R), 5000);
  assert.equal(C.lateFee(900000, '2026-07-30', '2026-07-31', R), 0);
});

// ---------- form recommendation ----------
test('itr recommend: ITR-1 / ITR-2 / ITR-3 / ITR-4 and out-of-scope', () => {
  assert.equal(recommend({ salary171: 900000 }, R).form, 'ITR-1');
  assert.equal(recommend({ salary171: 900000, houseProperties: [{ type: 'self' }, { type: 'let', rent: 1 }] }, R).form, 'ITR-1'); // two properties (Notif. 45/2026)
  assert.equal(recommend({ salary171: 900000, houseProperties: [{}, {}, {}] }, R).form, 'ITR-2');
  assert.equal(recommend({ salary171: 900000, stcg111A: 1000 }, R).form, 'ITR-2');
  assert.equal(recommend({ salary171: 900000, ltcg112A: 200000 }, R).form, 'ITR-2');
  assert.equal(recommend({ salary171: 900000, director: 'yes' }, R).form, 'ITR-2');
  assert.equal(recommend({ residency: 'nonresident', salary171: 900000 }, R).form, 'ITR-2');
  assert.equal(recommend({ otherIncome: 6000000 }, R).form, 'ITR-2');
  assert.equal(recommend({ presumptive: '44ADA', receipts: 3000000 }, R).form, 'ITR-4');
  assert.equal(recommend({ presumptive: '44ADA', receipts: 9000000 }, R).form, 'ITR-3');
  assert.equal(recommend({ presumptive: 'regular', businessIncome: 500000 }, R).form, 'ITR-3');
  assert.equal(recommend({ presumptive: '44AD', turnover: 5000000, foreignAssets: 'yes' }, R).form, 'ITR-3');
  const o = recommend({ taxpayerType: 'company' }, R); assert.equal(o.form, null); assert.ok(o.outOfScope);
});

// ---------- field mapping on local fixture HTML (portal imitation; no scraping behind login) ----------
function parseFixture(file) {
  const html = fs.readFileSync(path.join(FX, 'jiv-itr-fixture', file), 'utf8');
  const labels = {}; for (const m of html.matchAll(/<label for="([^"]+)">([^<]+)<\/label>/g)) labels[m[1]] = m[2].trim();
  const fields = []; let section = ''; let n = 0;
  const re = /<h2>([^<]+)<\/h2>|<legend>([^<]+)<\/legend>|<input ([^>]+)>|<select ([^>]+)>|<button[^>]*>([^<]+)<\/button>/g; const buttons = [];
  for (const m of html.matchAll(re)) {
    if (m[1] || m[2]) { section = (m[1] || m[2]).trim(); continue; }
    if (m[5]) { buttons.push({ bid: 'b' + buttons.length, text: m[5], type: 'button' }); continue; }
    const attrs = m[3] || m[4]; const a = (k) => { const x = new RegExp(`\\b${k}="([^"]*)"`).exec(attrs); return x ? x[1] : ''; };
    const type = a('type');
    if (type === 'radio') { if (!fields.some((x) => x.kind === 'radio' && x.name === a('name'))) fields.push({ fid: 'g' + (n++), kind: 'radio', name: a('name'), label: section, section, value: '' }); continue; }
    const f = { fid: 'f' + (n++), kind: m[4] ? 'select' : 'text', type, id: a('id'), name: a('name'), label: labels[a('id')] || '', value: a('value'), readOnly: /\breadonly\b/.test(attrs), disabled: /\bdisabled\b/.test(attrs), section };
    f.blocked = safety.fieldBlockedReason(f) || undefined; fields.push(f);
  }
  return { fields, buttons: buttons.map((b) => ({ ...b, cls: safety.classifyButton(b) })), title: (/<title>([^<]+)/.exec(html) || [])[1] };
}
const PROFILE = { salary171: 1450000, salary172: 30000, professionalTax: 2500, d80C: 200000, d80CCD1B: 50000, d80CCD2: 60000, d80DSelf: 30000, savingsInterest: 12000, depositInterest: 40000, age: 35, pan: 'ABCDE1234F', bankAccount: '123456789012', aadhaar: '123412341234' };

test('itr fieldMap: salary page – fills empty exact matches, never overwrites prefilled, never touches read-only/identity/bank', () => {
  const pg = parseFixture('itr1-salary.html');
  const p = FM.plan(pg.fields, PROFILE, { rules: R, form: 'ITR-1', regime: 'old', better: 'old' });
  const byLabel = Object.fromEntries(p.items.map((i) => [i.label, i.value]));
  assert.deepEqual(byLabel, { 'Salary as per section 17(1)': '1450000', 'Professional tax u/s 16(iii)': '2500' });
  assert.ok(p.needsUser.some((x) => /perquisites/i.test(x.label) && /did not overwrite/.test(x.reason)));
  assert.ok(p.skipped.some((x) => /Standard deduction/.test(x.label) && /Read-only/.test(x.reason)));
  const filledFields = new Set(p.items.map((i) => i.fid));
  for (const f of pg.fields) if (/pan|aadhaar|acct|ifsc/i.test(f.id)) assert.ok(!filledFields.has(f.fid), f.id);
  assert.ok(p.guide.some((g) => /regime/i.test(g)) && p.guide.some((g) => /Bank account/i.test(g)) && p.guide.some((g) => /other sources/i.test(g)));
  // the main-process validator agrees with every planned item
  const v = safety.validatePlan(p.items, pg.fields); assert.equal(v.rejected.length, 0); assert.equal(v.ok.length, p.items.length);
  // new regime: professional tax is not filled
  const pn = FM.plan(pg.fields, PROFILE, { rules: R, form: 'ITR-1', regime: 'new' });
  assert.deepEqual(pn.items.map((i) => i.label), ['Salary as per section 17(1)']);
});
test('itr fieldMap: deductions page – exact section labels (80C ≠ 80CCC ≠ 80CCD(1)), caps applied, old regime only', () => {
  const pg = parseFixture('itr1-deductions.html');
  const p = FM.plan(pg.fields, PROFILE, { rules: R, form: 'ITR-1', regime: 'old' });
  const got = Object.fromEntries(p.items.map((i) => [i.label, i.value]));
  assert.deepEqual(got, { '80C': '150000', '80CCD(1B)': '50000', '80CCD(2)': '60000', '80TTA': '10000' });
  const pn = FM.plan(pg.fields, PROFILE, { rules: R, form: 'ITR-1', regime: 'new' });
  assert.deepEqual(pn.items.map((i) => i.label), ['80CCD(2)']);
});
test('itr fieldMap: ambiguous labels are not guessed; 44AD vs 44ADA told apart by section', () => {
  const pg = parseFixture('itr4-business.html');
  const p = FM.plan(pg.fields, { presumptive: '44ADA', receipts: 3000000, receiptsDigital: 2900000 }, { rules: R, form: 'ITR-4', regime: 'new' });
  assert.deepEqual(p.items.map((i) => pg.fields.find((f) => f.fid === i.fid).id), ['e3a', 'e3b']);
  assert.deepEqual(p.items.map((i) => i.value), ['2900000', '100000']);
  const noSplit = FM.plan(pg.fields, { presumptive: '44AD', turnover: 3000000 }, { rules: R, form: 'ITR-4', regime: 'new' });
  assert.equal(noSplit.items.length, 0); assert.ok(noSplit.guide.some((g) => /split/.test(g)));
  // two identical labels in the same section → needs user
  const dup = [{ fid: 'a', kind: 'text', label: '80CCD(2)', value: '' }, { fid: 'b', kind: 'text', label: '80CCD(2)', value: '' }];
  const d = FM.plan(dup, { d80CCD2: 1000 }, { rules: R, regime: 'new' });
  assert.equal(d.items.length, 0); assert.match(d.needsUser[0].reason, /did not guess/);
});
test('itr fieldMap: final buttons are listed as never-pressed', () => {
  const pg = parseFixture('itr1-salary.html');
  const fb = FM.finalButtons(pg.buttons);
  for (const b of ['Proceed to Verification', 'Submit', 'e-Verify Now', 'Pay Now']) assert.ok(fb.includes(b), b);
  assert.ok(!fb.includes('Back'));
});

// ---------- privacy / encryption ----------
test('itr privacy: masking, redaction, edits never replace secrets with masks', () => {
  assert.equal(P.maskPan('ABCDE1234F'), '••••••234F'); assert.equal(P.maskAadhaar('1234 5678 9012'), 'XXXX XXXX 9012'); assert.equal(P.maskAccount('123456789012'), '••••9012');
  const t = P.redact('PAN ABCDE1234F, Aadhaar 1234 5678 9012, a/c 123456789012');
  assert.ok(!/ABCDE1234F|9012/.test(t));
  const v = P.publicView(PROFILE); assert.equal(v.pan, '••••••234F'); assert.equal(v.has_pan, true); assert.ok(!JSON.stringify(v).includes('ABCDE1234F') && !JSON.stringify(v).includes('123456789012'));
  assert.equal(P.mergeEdit(PROFILE, { pan: '••••••234F' }).pan, 'ABCDE1234F');
  assert.equal(P.mergeEdit(PROFILE, { pan: '' }).pan, 'ABCDE1234F');
  assert.equal(P.mergeEdit(PROFILE, { pan: '__clear__' }).pan, '');
  assert.equal(P.validPan('ABCDE1234F'), true); assert.equal(P.validPan('ABC'), false);
});
function svc(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-itr-'));
  const store = new Store(dir, null); let B = BS.defaults();
  const calls = { scan: 0, fill: [], fetch: [] };
  const page = over.page || parseFixture('itr1-salary.html');
  const tab = { view: { webContents: { getURL: () => over.url || 'https://eportal.incometax.gov.in/iec/foservices/#/itr/gti' } } };
  const s = createItr({
    store, bset: () => B, saveBset: (p) => { B = BS.merge(B, p); return B; }, activeTab: () => tab,
    scan: async () => { calls.scan++; return page; },
    fill: async (items) => { calls.fill.push(items); return { results: items.map((i) => ({ fid: i.fid, ok: true })), rejected: [] }; },
    fetchText: over.fetchText || (async (u) => { calls.fetch.push(u); return fs.readFileSync(path.join(FX, u.includes('latest-news') ? 'latest-news.html' : 'downloads-income-tax-returns.html'), 'utf8'); }),
    now: () => over.now || new Date('2026-11-10T06:00:00Z'),
  });
  return { s, store, dir, calls };
}
test('itr storage: profile is encrypted at rest, masked over IPC, PIN lock respected', async () => {
  const { s, store, dir } = svc();
  const v = s.handlers['itr:save']({ ...PROFILE, regimeChoice: 'old' });
  assert.equal(v.pan, '••••••234F');
  const raw = fs.readFileSync(path.join(dir, 'itr-2026-27.bin'));
  assert.ok(!raw.toString('latin1').includes('ABCDE1234F') && !raw.toString('latin1').includes('1450000'));
  assert.equal(store.readSecretJson('itr-2026-27.bin', {}).pan, 'ABCDE1234F');
  const bad = s.handlers['itr:save']({ pan: 'bad', d80C: '5000' });
  assert.match(bad._warnings[0], /PAN not saved/); assert.equal(bad.pan, '••••••234F'); assert.equal(store.readSecretJson('itr-2026-27.bin', {}).pan, 'ABCDE1234F'); assert.equal(bad.d80C, 5000);
  store.locked = true; assert.throws(() => s.handlers['itr:get'](), /locked/); store.locked = false;
  s.handlers['itr:clear'](); assert.deepEqual(s.handlers['itr:get'](), {});
});

// ---------- safety gates ----------
test('itr safety: fill only on incometax.gov.in (https) or local fixtures; never clicks; blocked rules stop filling', async () => {
  assert.equal(fillAllowedUrl('https://eportal.incometax.gov.in/iec/foservices/#/x'), 'portal');
  assert.equal(fillAllowedUrl('http://eportal.incometax.gov.in/'), null);
  assert.equal(fillAllowedUrl('https://incometax.gov.in.evil.example/'), null);
  assert.equal(fillAllowedUrl('https://example.com/incometax.gov.in'), null);
  assert.equal(fillAllowedUrl('http://127.0.0.1:18751/jiv-itr-fixture/itr1-salary.html'), 'fixture');
  assert.equal(fillAllowedUrl('http://127.0.0.1:18751/other/itr1-salary.html'), null);
  const bad = svc({ url: 'https://example.com/' }); bad.s.handlers['itr:save'](PROFILE);
  await assert.rejects(bad.s.handlers['itr:fill'](), /Open your return on the e-Filing portal/); assert.equal(bad.calls.scan, 0);
  const { s, calls, store } = svc(); s.handlers['itr:save']({ ...PROFILE, regimeChoice: 'old' });
  const r = await s.handlers['itr:fill']();
  assert.equal(calls.fill.length, 1); assert.deepEqual(calls.fill[0].map((i) => i.value).sort(), ['1450000', '2500']);
  assert.ok(r.notClicked.includes('Submit') && r.notClicked.includes('Proceed to Verification'));
  assert.ok(!('itr:click' in s.handlers) && !Object.keys(s.handlers).some((k) => /click|submit|verify|pay/i.test(k)));
  assert.ok(!JSON.stringify(r).includes('ABCDE1234F') && !JSON.stringify(r).includes('123456789012'));
  // a rule change blocks filling of amounts
  store.writeJson('itr-state.json', { rulesVersion: R.rulesVersion, blocked: ['slabs'], checkedAt: new Date().toISOString(), changes: [] });
  await assert.rejects(s.handlers['itr:fill'](), /will not fill amounts/);
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'itr.js'), 'utf8');
  assert.ok(!/\.click\(|clickButton|bridge\.click|sendInputEvent/.test(src));
});
test('itr gates: itr:fill needs AI-assisted mode; jiv://itr cannot call itr:fill; settings can only read/check', () => {
  assert.equal(aiMode.requiresAssisted('itr:fill'), true);
  assert.equal(aiMode.requiresAssisted('itr:compute'), false); // wizard + comparison work in Normal mode
  assert.ok(internal.PAGES.includes('itr'));
  const ok = (page, ch) => internal.ALLOW[page].some((re) => re.test(ch));
  assert.equal(ok('itr', 'itr:fill'), false); assert.equal(ok('itr', 'itr:save'), true); assert.equal(ok('itr', 'tabs:open'), true);
  assert.equal(ok('settings', 'itr:checkUpdates'), true); assert.equal(ok('settings', 'itr:get'), false); assert.equal(ok('settings', 'itr:fill'), false);
  assert.equal(ok('history', 'itr:get'), false);
  const pre = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'preload', 'ui-preload.js'), 'utf8');
  assert.match(pre, /'itr:fill', 'itr:status'/); assert.ok(!/'itr:get'|'itr:save'/.test(pre));
});

// ---------- rule-update checker (mocked fetches using saved official pages) ----------
test('itr updates: parses the saved official downloads/news pages; baseline matches → no change', async () => {
  const d = U.parseDownloads(U.htmlToText(fs.readFileSync(path.join(FX, 'downloads-income-tax-returns.html'), 'utf8')));
  assert.equal(d.ay, '2026-27'); assert.deepEqual(d.utilities['ITR 1'], { version: '1.2', latest: '2026-07-31', schemaLatest: '2026-06-30' });
  const n = U.parseNews(U.htmlToText(fs.readFileSync(path.join(FX, 'latest-news.html'), 'utf8')));
  assert.equal(n[0].date, '2026-11-06');
  const r = await U.check(R, async (u) => fs.readFileSync(path.join(FX, u.includes('latest-news') ? 'latest-news.html' : 'downloads-income-tax-returns.html'), 'utf8'));
  assert.equal(r.complete, true); assert.deepEqual(r.blocked, []); assert.equal(r.changes.length, 0);
});
test('itr updates: a newer AY 2026-27 item blocks the affected items; 2025-Act-only news is informational; schema bump flags fieldMap', () => {
  const news = [
    { date: '2026-11-20', text: 'CBDT notifies change in surcharge and rebate u/s 87A for AY 2026-27.' },
    { date: '2026-11-21', text: 'CBDT notifies Form 112A under the Income-tax Act, 2025.' },
    { date: '2026-11-01', text: 'Old item for AY 2026-27 slabs (before verification).' },
  ];
  const downloads = { ay: '2026-27', utilities: { ...R.baseline.utilities, 'ITR 1': { version: '1.3', latest: '2026-11-20', schemaLatest: '2026-11-20' } } };
  const c = U.compare(R, { downloads, news });
  assert.deepEqual(c.blocked.sort(), ['fieldMap', 'rebate', 'surcharge']);
  assert.equal(c.informational, 1);
  assert.ok(c.changes.every((x) => /^https:\/\/www\.incometax\.gov\.in\//.test(x.url)));
  // figures are never changed by a check
  assert.equal(R.newRegime.rebate87A.max, 60000);
  const after = C.compute({ otherIncome: 1300000 }, R, { blocked: new Set(c.blocked) });
  assert.equal(after.ok, false);
});
test('itr updates: fetch failures are reported (not silent), auto-check at most daily and can be disabled', async () => {
  const r = await U.check(R, async () => { throw new Error('HTTP 403'); });
  assert.equal(r.complete, false); assert.equal(r.errors.length, 2);
  assert.equal(U.due(new Date('2026-11-10T00:00:00Z').toISOString(), new Date('2026-11-10T12:00:00Z')), false);
  assert.equal(U.due(new Date('2026-11-09T00:00:00Z').toISOString(), new Date('2026-11-10T12:00:00Z')), true);
  const { s, calls } = svc();
  await s.handlers['itr:checkUpdates']({ auto: true }); assert.equal(calls.fetch.length, 2);
  await s.handlers['itr:checkUpdates']({ auto: true }); assert.equal(calls.fetch.length, 2); // within a day
  s.handlers['itr:setAutoCheck']({ on: false });
  const x = await s.handlers['itr:checkUpdates']({ auto: true }); assert.match(x.skipped, /off/);
  await s.handlers['itr:checkUpdates']({ auto: false }); assert.equal(calls.fetch.length, 4); // manual always runs
  assert.ok(calls.fetch.every((u) => Object.values(U.SOURCES).includes(u)));
});

// ---------- intake ----------
test('itr intake: sanitiser keeps only known fields, numbers, valid options', () => {
  const s = I.sanitize({ salary171: '₹14,50,000', age: '35', residency: 'mars', evil: 'x', hp1Type: 'let', hp1Rent: '240000', pan: ' ABCDE1234F ' });
  assert.deepEqual(s, { salary171: 1450000, age: 35, hp1Type: 'let', hp1Rent: 240000, pan: 'ABCDE1234F' });
  const ci = I.toComputeInput(s); assert.equal(ci.houseProperties.length, 1); assert.equal(ci.houseProperties[0].type, 'let');
  assert.ok(I.STEPS.every((st) => st.fields.length));
});
test('itr: bank account fields stay blocked by the generic safety rule', () => {
  const f = { fid: 'x', kind: 'text', label: 'Bank Account Number', name: 'BankAccountNo', id: 'acct' };
  const plan = FM.plan([f], PROFILE, { rules: R, regime: 'old' }); assert.equal(plan.items.length, 0);
});
