'use strict';
/**
 * v0.3.1 smoke block: custom form controls + guided uploads on tests/fixtures/widgets.html
 * (real select2 / react-select / jQuery UI datepicker, emulated mat-select / ARIA combobox / ARIA dialog date picker,
 * split day/month/year selects and inputs, typed date with a format hint, file uploads via CDP after approval).
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
function waitLoad(wc) { return new Promise((r) => { if (!wc.isLoading()) r(); else wc.once('did-finish-load', r); }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runWidgets(ctx, { step, shot, fixtures }) {
  const prof = ctx.store.getProfile();
  ctx.store.saveProfile({ ...prof, placeOfBirthCountry: 'India', passportIssueDate: '2019-03-05', passportExpiryDate: '2031-03-27', intendedDepartureDate: '2026-12-24' });
  const t = ctx.createTab('file://' + path.join(fixtures, 'widgets.html'));
  const wc = t.view.webContents;
  await waitLoad(wc); await sleep(1200);
  const state = () => wc.executeJavaScript('window.__state()', true);
  const page = await ctx.scan();
  const by = (re) => page.fields.find((f) => re.test(f.label || ''));
  const tags = {
    cob: (by(/country of birth/i) || {}).widget, nat: (by(/nationality/i) || {}).widget, ms: (by(/marital/i) || {}).widget,
    pt: (by(/purpose/i) || {}).widget, dob: (by(/date of birth/i) || {}).widget, arr: (by(/arrival/i) || {}).widget,
  };
  step('widgets: scan recognises select2 / react-select / ARIA combobox / mat-select / datepickers', tags.cob === 'select2' && tags.nat === 'react-select' && tags.ms === 'aria-combobox' && tags.pt === 'mat-select' && tags.dob === 'datepicker' && tags.arr === 'datepicker', tags);
  const files = page.fields.filter((f) => f.kind === 'file');
  step('widgets: file inputs found (incl. a visually hidden one) with accept + hints', files.length === 2 && files.some((f) => f.accept === '.pdf') && files.some((f) => f.accept === 'image/jpeg'), files.map((f) => ({ label: f.label, accept: f.accept, hidden: f.hidden })));
  const arrF = by(/arrival/i) || {};
  step('widgets: date format read from the field hint', (arrF.dateHint || '').includes('10 Dec 2026'), { dateHint: arrF.dateHint });

  const p = await ctx.plan({});
  const planned = Object.fromEntries(p.plan.map((i) => [i.label || i.fid, i.value]));
  step('widgets: plan never includes file inputs', !p.plan.some((i) => (page.fields.find((f) => f.fid === i.fid) || {}).kind === 'file'), planned);
  const fr = await ctx.fill(p.plan);
  await sleep(500);
  const s = await state();
  const failed = fr.results.filter((r) => !r.ok);
  step('widgets: select2 (real) set to India and shown', s.cob === 'IN' && /India/.test(s.cobShown), { cob: s.cob, shown: s.cobShown });
  step('widgets: react-select (real) set to India and shown', s.nat === 'IND' && s.natShown === 'India', { nat: s.nat, shown: s.natShown });
  step('widgets: ARIA select-only combobox set (emulated)', s.ms === 'S' && s.msShown === 'Single', { ms: s.ms, shown: s.msShown });
  step('widgets: mat-select set via overlay options (emulated)', s.pt === 'TOU' && /Tourism/.test(s.ptShown), { pt: s.pt, shown: s.ptShown });
  step('widgets: jQuery UI datepicker (readonly) picked via month/year selects + day cell', s.dob === '14/03/1990', { dob: s.dob });
  step('widgets: ARIA dialog date picker navigated to the month and day clicked (emulated)', s.arr === '10 Dec 2026', { arr: s.arr });
  step('widgets: split day/month/year selects (month names) filled', s.issue.join('|') === '5|3|2019', { issue: s.issue });
  step('widgets: GOV.UK-style split day/month/year inputs filled', s.expiry.join('|') === '27|03|2031', { expiry: s.expiry });
  step('widgets: typed date uses the hinted format DD.MM.YYYY', s.dep === '24.12.2026', { dep: s.dep });
  step('widgets: no fill errors and nothing submitted', failed.length === 0 && !s.submitted, { failed, rejected: (fr.rejected || []).length });
  await wc.executeJavaScript('window.scrollTo(0, 0)', true); await sleep(300);
  await shot('ui-widgets-filled.png'); // dropdowns + calendar date at the top of the form
  await wc.executeJavaScript('window.scrollTo(0, document.body.scrollHeight)', true); await sleep(300);
  await shot('ui-widgets-filled-dates.png'); // split / typed dates + upload fields

  // ---- uploads ----
  const up = ctx.uploader();
  const bankF = files.find((f) => f.accept === '.pdf'), photoF = files.find((f) => f.accept === 'image/jpeg');
  const prep = await up.prepare(bankF.fid);
  step('upload: prepare reads type/size/document hints', prep.types === 'pdf' && prep.max === '2 MB' && prep.docType === 'bank_statement', prep);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-up-'));
  const exe = path.join(tmp, 'statement.exe'); fs.writeFileSync(exe, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64)]));
  const big = path.join(tmp, 'big_statement.pdf'); fs.writeFileSync(big, Buffer.concat([fs.readFileSync(path.join(fixtures, 'files', 'bank_statement.pdf')), Buffer.alloc(3 * 1048576)]));
  let asked = 0, pickNext = null, answer = false;
  global.__smokePickFile = () => pickNext;
  global.__smokeApprove = (info) => { asked++; global.__lastApproveInfo = info; return answer; };
  try {
    // executable -> blocked before any approval prompt
    pickNext = exe;
    const rx = await up.pick({ fid: bankF.fid });
    let s1 = await state();
    step('upload: executable blocked (never asked, nothing set)', rx.blocked && asked === 0 && !s1.uploads.bank, rx);
    // declined -> nothing set
    pickNext = path.join(fixtures, 'files', 'bank_statement.pdf'); answer = false;
    const rd = await up.pick({ fid: bankF.fid });
    s1 = await state();
    step('upload: declined approval puts nothing into the page', rd.declined && asked === 1 && !s1.uploads.bank, rd);
    // approved -> set via CDP, page sees the change event
    answer = true;
    const ra = await up.pick({ fid: bankF.fid });
    await sleep(300);
    s1 = await state();
    step('upload: approved file placed via CDP DOM.setFileInputFiles; page got the change event', ra.ok && asked === 2 && s1.uploads.bank && s1.uploads.bank.name === 'bank_statement.pdf' && !wc.debugger.isAttached(), { ra, page: s1.uploads.bank });
    // oversized -> warning shown in the approval prompt
    pickNext = big; answer = false;
    const rb = await up.pick({ fid: bankF.fid });
    const warned = (global.__lastApproveInfo.problems || []).some((x) => /limit is 2 MB/.test(x));
    step('upload: oversized file flagged in the approval prompt (declined here)', rb.declined && warned, global.__lastApproveInfo.problems);
    // photo: JPEG ok; PNG flagged as wrong type
    pickNext = path.join(fixtures, 'files', 'passport_specimen.png'); answer = false;
    await up.pick({ fid: photoF.fid });
    const typeWarn = (global.__lastApproveInfo.problems || []).some((x) => /accepts/.test(x));
    pickNext = path.join(fixtures, 'files', 'passport_photo.jpg'); answer = true;
    const rp = await up.pick({ fid: photoF.fid });
    s1 = await state();
    step('upload: wrong type flagged; JPEG photo placed after approval', typeWarn && rp.ok && s1.uploads.photo && s1.uploads.photo.type === 'image/jpeg', { typeWarn, rp: rp.message, page: s1.uploads.photo });
    const audit = ctx.store.getAudit().filter((a) => a.type === 'upload');
    step('upload: every attempt audited (blocked / declined / placed)', audit.some((a) => /executable/.test(a.reason || '')) && audit.some((a) => /declined/.test(a.reason || '')) && audit.filter((a) => a.ok).length >= 2, audit.slice(-6));
    step('upload: nothing submitted', !s1.submitted);
    await shot('ui-upload-approved.png');
    // ---- the same flow through the real review panel buttons ----
    const ui = ctx.win().webContents;
    const uiEval = (js) => ui.executeJavaScript(js, true);
    await uiEval("document.querySelector('#btn-fill').click()");
    let nUp = 0; for (let i = 0; i < 30 && !nUp; i++) { await sleep(250); nUp = await uiEval("document.querySelectorAll('#review .uploads .uprow').length"); }
    await uiEval("[...document.querySelectorAll('#review .uprow')].find((r) => /photo/i.test(r.textContent)).querySelector('button').click()");
    let prepTxt = ''; for (let i = 0; i < 20 && !/Accepts/.test(prepTxt); i++) { await sleep(200); prepTxt = await uiEval("[...document.querySelectorAll('#review .uprow')].find((r) => /photo/i.test(r.textContent)).querySelector('.note').textContent"); }
    pickNext = path.join(fixtures, 'files', 'passport_photo.jpg'); answer = true;
    await uiEval("[...[...document.querySelectorAll('#review .uprow')].find((r) => /photo/i.test(r.textContent)).querySelectorAll('button')].find((b) => /Choose file/.test(b.textContent)).click()");
    let doneTxt = ''; for (let i = 0; i < 20 && !/✅/.test(doneTxt); i++) { await sleep(200); doneTxt = await uiEval("[...document.querySelectorAll('#review .uprow')].find((r) => /photo/i.test(r.textContent)).querySelector('.note').textContent"); }
    step('UI: review panel lists uploads; Prepare -> Choose file -> approve places the file', nUp === 2 && /Accepts: image\/jpeg · max 240 KB/.test(prepTxt) && /✅ passport_photo\.jpg/.test(doneTxt), { nUp, prepTxt, doneTxt });
    await uiEval("(() => { const r = document.querySelector('#review'); r.scrollTop = r.scrollHeight; return { top: r.scrollTop, h: r.scrollHeight, ch: r.clientHeight }; })()"); await sleep(300);
    await shot('ui-upload-review.png');
    await uiEval("[...document.querySelectorAll('#review button')].find((b) => b.textContent === 'Close').click()");
  } finally {
    delete global.__smokePickFile; delete global.__smokeApprove; delete global.__lastApproveInfo;
    fs.rmSync(tmp, { recursive: true, force: true });
    ctx.store.saveProfile(prof);
  }
  return t;
}

module.exports = { runWidgets };
