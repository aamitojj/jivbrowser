'use strict';
/**
 * Headless smoke test (AIB_SMOKE=1). Loads tests/fixtures/form.html in a real tab, then:
 *  scan -> plan (mock provider) -> fill -> verify values in the page -> try to click the final
 *  submit (must be refused) -> click "Next" (nav, confirmed) -> scan/plan/fill page 2 -> verify.
 * Writes a JSON report (and a screenshot) to AIB_SMOKE_OUT and exits with 0/1.
 */
const fs = require('fs');
const path = require('path');

function waitLoad(wc) { return new Promise((r) => { if (!wc.isLoading()) r(); else wc.once('did-finish-load', r); }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(ctx) {
  const outDir = process.env.AIB_SMOKE_OUT || path.join(process.cwd(), 'dist', 'smoke');
  fs.mkdirSync(outDir, { recursive: true });
  const report = { startedAt: new Date().toISOString(), steps: [], pass: false };
  const step = (name, ok, detail) => { report.steps.push({ name, ok: !!ok, detail }); console.log(`[smoke] ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + JSON.stringify(detail).slice(0, 400) : ''}`); };
  try {
    await new Promise((r) => (ctx.win().webContents.isLoading() ? ctx.win().webContents.once('did-finish-load', r) : r()));
    const fixtures = process.env.AIB_FIXTURES || path.join(__dirname, '..', '..', 'tests', 'fixtures');
    const profile = JSON.parse(fs.readFileSync(path.join(fixtures, 'profile.json'), 'utf8'));
    ctx.store.saveProfile(profile);
    const s = ctx.store.getSettings();
    s.providers = [{ id: 'mock1', presetId: 'mock', name: 'Mock', type: 'mock', baseUrl: '', model: 'mock' }];
    s.activeProviderId = 'mock1'; s.startupResearch = { asked: true, enabled: false }; ctx.store.saveSettings(s);
    step('encrypted store round-trip', JSON.stringify(ctx.store.getProfile()) === JSON.stringify(profile), { mode: ctx.store.encryptionMode });

    const url = process.env.AIB_SMOKE_URL || 'file://' + path.join(fixtures, 'form.html');
    const t = ctx.createTab(url);
    const wc = t.view.webContents;
    await waitLoad(wc); await sleep(800);
    const evalPage = (js) => wc.executeJavaScript(js, true);

    // ---- page 1 ----
    const page = await ctx.scan();
    step('scan finds fields (incl. iframe + shadow DOM)', page.fields.length >= 12, { fields: page.fields.length, labels: page.fields.map((f) => f.label).slice(0, 30) });
    step('captcha detected', page.hasCaptcha === true);
    const finalBtn = page.buttons.find((b) => b.cls === 'final');
    const nextBtn = page.buttons.find((b) => b.cls === 'nav');
    step('buttons classified', !!finalBtn && !!nextBtn, page.buttons.map((b) => `${b.text}:${b.cls}`));
    const blockedCard = page.fields.find((f) => /card/i.test(f.label));
    step('card field blocked', !!blockedCard && !!blockedCard.blocked, blockedCard && blockedCard.blocked);

    const p1 = await ctx.plan({});
    step('plan produced', p1.plan.length >= 10, { n: p1.plan.length, keys: p1.plan.map((x) => `${x.key || x.profileKey}=${x.value}`) });
    step('plan has no card/password/file values', !p1.plan.some((x) => ['password', 'file'].includes(x.kind) || /card/i.test(x.label || '')));
    const f1 = await ctx.fill(p1.plan);
    const okCount = f1.results.filter((r) => r.ok).length;
    step('fill results', okCount >= 10, { ok: okCount, failed: f1.results.filter((r) => !r.ok) });

    const vals = await evalPage('window.__readState()');
    report.page1State = vals;
    const expect = {
      surname: 'DOE', given: 'JANE MARIE', dob: '14/03/1990', sex: 'F', nationality: 'IN', passport: 'Z1234567', email: 'jane.doe@example.com',
      marital: 'Single', purpose: 'tourism', arrival: '2026-12-10', iframeCity: 'Mumbai', shadowPhone: '+91 98765 43210', comboCountry: 'India',
    };
    const mismatches = Object.entries(expect).filter(([k, v]) => String(vals[k] || '') !== v).map(([k, v]) => ({ k, want: v, got: vals[k] }));
    step('page-1 values persisted in React/controlled state', mismatches.length === 0, mismatches);
    step('card field left empty', !vals.card, vals.card);
    step('no submit fired during fill', !vals.submitted);

    const refused = await ctx.click(finalBtn.bid, true);
    step('final submit click refused', refused.ok === false && /never clicks/i.test(refused.error || ''), refused);
    const needs = await ctx.click(nextBtn.bid, false);
    step('nav click needs confirmation', needs.needsConfirm === true);
    const sub = await evalPage('window.__readState().submitted');
    step('form still not submitted', !sub);
    try { const img = await wc.capturePage(); fs.writeFileSync(path.join(outDir, 'page1.png'), img.toPNG()); } catch (e) { step('screenshot', false, e.message); }

    const clicked = await ctx.click(nextBtn.bid, true);
    step('confirmed Next click', clicked.ok, clicked);
    await sleep(600);

    // ---- page 2 ----
    const page2 = await ctx.scan();
    step('page 2 scanned', page2.fields.some((f) => /employer/i.test(f.label)), page2.fields.map((f) => f.label));
    const p2 = await ctx.plan({});
    await ctx.fill(p2.plan);
    const v2 = await evalPage('window.__readState()');
    report.page2State = v2;
    const exp2 = { employer: 'Acme Software Pvt Ltd', occupation: 'Software engineer', refused: 'no', fatherSurname: 'DOE' };
    const mm2 = Object.entries(exp2).filter(([k, v]) => String(v2[k] || '') !== v).map(([k, v]) => ({ k, want: v, got: v2[k] }));
    step('page-2 values persisted', mm2.length === 0, mm2);
    step('still not submitted at end', !v2.submitted);
    try { const img = await wc.capturePage(); fs.writeFileSync(path.join(outDir, 'page2.png'), img.toPNG()); } catch { /* ignore */ }
    // ---- UI end-to-end: press the real chrome buttons ----
    const ui = ctx.win().webContents;
    const uiEval = (js) => ui.executeJavaScript(js, true);
    await uiEval("document.querySelector('#btn-fill').click()");
    let rows = 0;
    for (let i = 0; i < 20 && !rows; i++) { await sleep(250); rows = await uiEval("document.querySelector('#review').hidden ? 0 : document.querySelectorAll('#review table tr').length - 1"); }
    step('UI: Fill form shows review table', rows >= 4, { rows });
    await uiEval("[...document.querySelectorAll('#review button')].find((b) => b.textContent === 'Fill selected').click()");
    await sleep(800);
    const lastMsg = await uiEval("[...document.querySelectorAll('.msg.assistant')].pop().textContent");
    step('UI: Fill selected reports result and never submits', /Filled \d+ field/.test(lastMsg) && /never submit/i.test(lastMsg), lastMsg.slice(0, 200));
    await uiEval("document.querySelector('#input').value = 'What documents do I need?'; document.querySelector('#send').click()");
    let reply = '';
    for (let i = 0; i < 20 && !/Mock AI/.test(reply); i++) { await sleep(250); reply = await uiEval("([...document.querySelectorAll('.msg.assistant')].pop() || {}).textContent || ''"); }
    step('UI: chat round-trip with mock provider', /Mock AI/.test(reply), reply.slice(0, 160));
    const v3 = await evalPage('window.__readState()');
    step('UI flow did not submit', !v3.submitted);
    try { const img = await ui.capturePage(); fs.writeFileSync(path.join(outDir, 'ui-chrome.png'), img.toPNG()); } catch { /* ignore */ }

    // ================= v0.2: files, import, self-collection, updates, checklist, templates =================
    const ff = path.join(fixtures, 'files');
    const ing = async (n) => ctx.files.ingest({ name: n, bytes: new Uint8Array(fs.readFileSync(path.join(ff, n))) });
    const pass = await ing('passport_specimen.png');
    step('file: passport scan OCR + MRZ check digits valid', pass.docType === 'passport' && pass.mrzValid === true, { docType: pass.docType, mrzValid: pass.mrzValid, chars: pass.chars, warnings: pass.warnings });
    const bank = await ing('bank_statement.pdf');
    step('file: bank statement PDF text (pdf.js)', bank.docType === 'bank_statement' && bank.chars > 200, { docType: bank.docType, chars: bank.chars });
    const itin = await ing('itinerary.pdf');
    step('file: itinerary PDF classified', itin.docType === 'itinerary', { docType: itin.docType });
    const aiJson = await ing('ai_details.json');
    const docx = await ing('details.docx');
    step('file: AI-made JSON + DOCX (mammoth) read', aiJson.chars > 50 && docx.chars > 50, { json: aiJson.docType, docx: docx.chars });
    let exeRefused = false;
    try { await ctx.files.ingest({ name: 'evil.exe', bytes: new Uint8Array(Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)])) }); } catch { exeRefused = true; }
    step('file: executables refused', exeRefused);

    const before = JSON.stringify(ctx.store.getProfile());
    const prop = await ctx.proposeImport({ fileIds: [pass.id, bank.id, itin.id, aiJson.id], useAI: true });
    const pv = Object.fromEntries(prop.proposals.map((p) => [p.key, p.value]));
    step('import: proposals from documents (MRZ passport no., bank, itinerary, AI JSON)', pv.passportNumber === 'L898902C3' && !!pv.bankName && pv.intendedArrivalDate === '2026-12-10' && pv.hotelName === 'The Strand Palace', { n: prop.proposals.length, aiUsed: prop.aiUsed, sample: { passportNumber: pv.passportNumber, bankName: pv.bankName, intendedArrivalDate: pv.intendedArrivalDate, hotelName: pv.hotelName, surname: pv.surname } });
    step('import: nothing saved before review', JSON.stringify(ctx.store.getProfile()) === before);
    const mr = ctx.mergeProfile({ hotelName: 'The Strand Palace', notAField: 'x' });
    step('import: reviewed values merged into encrypted profile (unknown keys dropped)', mr.saved === 1 && ctx.store.getProfile().hotelName === 'The Strand Palace', mr);
    const iv = ctx.interviewNext({});
    step('self-collection: assistant asks for a missing field', !!(iv && (iv.key || iv.done)), iv && { key: iv.key, question: iv.question, remaining: iv.remaining });

    const cs = await ctx.chatSend({ text: 'Summarise this statement', history: [], fileIds: [bank.id] });
    step('chat: file content reaches the AI as untrusted data', /Mock AI\) I read 1 attached file/.test(cs.text || ''), (cs.text || '').slice(0, 200));

    const ck = ctx.checklistGet({ country: 'United Kingdom' });
    step('checklist: KB checklist evaluated against attached files', Array.isArray(ck.items) && ck.items.length >= 3 && ck.summary.done >= 1, ck.summary);

    wc.reload(); await sleep(300); await waitLoad(wc); await sleep(800); // fresh, empty page 1 of the same portal
    await ctx.scan();
    const p2b = await ctx.plan({});
    step('templates: second visit uses saved per-portal template', (p2b.templateUsed || 0) >= 10, { templateUsed: p2b.templateUsed, n: p2b.plan.length });

    // ---- updates (local generic feed served by run-smoke.js; dummy installer, dev-key signature) ----
    if (process.env.AIB_FEED_URL) {
      const st = ctx.store.getSettings(); st.update = { provider: 'generic', url: process.env.AIB_FEED_URL, checkOnLaunch: false, requireSignature: true }; ctx.store.saveSettings(st);
      const ua = await ctx.chatSend({ text: 'Is there an update for Jiv Browser?', history: [] });
      step('update via AI: assistant proposes check_update action (no code changes)', (ua.actions || []).some((a) => a.type === 'check_update') && !(ua.actions || []).some((a) => /install|exec|run/.test(a.type)), ua.actions);
      const chk = await ctx.updater.check({ silent: true });
      step('update: feed check finds 0.2.1 with notes', chk.status === 'available' && chk.available && chk.available.version === '0.2.1', { status: chk.status, error: chk.error, available: chk.available && { version: chk.available.version, notes: chk.available.notes.slice(0, 80) } });
      let dl;
      try { dl = await ctx.updater.download(); } catch (e) { dl = { status: 'error', error: e.message }; }
      const signed = process.env.AIB_FEED_SIGNED === '1';
      step('update: download verified (sha512 + Ed25519)', signed ? dl.status === 'ready' && /Ed25519/.test(dl.downloaded && dl.downloaded.signature) : dl.status === 'error', { status: dl.status, error: dl.error, downloaded: dl.downloaded });
      let inst; try { inst = await ctx.updater.installDownloaded(); } catch (e) { inst = { error: e.message }; }
      step('update: install needs confirmation (declined in smoke, nothing run)', !inst.ok, inst);
      const exe = path.join(process.env.AIB_FEED_DIR, 'Jiv-Browser-Setup-0.2.1.exe');
      const vf = await ctx.updater.verifyFile({ filePath: exe });
      step('update from file: signed package verified', signed ? vf.ok && !!vf.token : !vf.ok, { ok: vf.ok, method: vf.method, reasons: vf.reasons });
      const bad = path.join(path.dirname(exe), 'tampered', 'Jiv-Browser-Setup-0.2.1.exe');
      fs.mkdirSync(path.dirname(bad), { recursive: true });
      const b = fs.readFileSync(exe); b[b.length - 1] ^= 1; fs.writeFileSync(bad, b);
      fs.copyFileSync(exe + '.sig.json', bad + '.sig.json');
      const vb = await ctx.updater.verifyFile({ filePath: bad });
      step('update from file: tampered package refused', !vb.ok && !vb.token, { reasons: vb.reasons });
      let fi; try { fi = await ctx.updater.installFile(vf.token || 'none'); } catch (e) { fi = { error: e.message }; }
      step('update from file: install requires Windows + confirmation (nothing executed)', !fi.ok, fi);
    } else step('update feed not provided by runner', false);

    // ---- UI: import review + updates screens ----
    await uiEval(`runImport(${JSON.stringify([pass.id, bank.id, itin.id])})`);
    let irows = 0;
    for (let i = 0; i < 30 && !irows; i++) { await sleep(250); irows = await uiEval("document.querySelector('#modal').hidden ? 0 : document.querySelectorAll('#modal-body table tr').length - 1"); }
    step('UI: import review screen lists proposals before saving', irows >= 5, { rows: irows });
    await sleep(400);
    try { const img = await ui.capturePage(); fs.writeFileSync(path.join(outDir, 'ui-import-review.png'), img.toPNG()); } catch { /* ignore */ }
    await uiEval("document.querySelector('#modal-close').click()");
    await uiEval("document.querySelector('#btn-update').click()");
    let ut = '';
    for (let i = 0; i < 20 && !/0\.2\.1/.test(ut); i++) { await sleep(250); ut = await uiEval("document.querySelector('#modal').hidden ? '' : document.querySelector('#modal-body').textContent"); }
    step('UI: Updates screen shows available version', /0\.2\.1/.test(ut), ut.slice(0, 160));
    await sleep(400);
    try { const img = await ui.capturePage(); fs.writeFileSync(path.join(outDir, 'ui-updates.png'), img.toPNG()); } catch { /* ignore */ }
    await uiEval("document.querySelector('#modal-close').click()");
    const v4 = await evalPage('window.__readState()');
    step('nothing submitted at the very end', !v4.submitted);
    report.pass = report.steps.every((x) => x.ok);
  } catch (e) {
    step('exception', false, String(e && e.stack || e));
  }
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(outDir, 'smoke-report.json'), JSON.stringify(report, null, 2));
  console.log(`[smoke] RESULT ${report.pass ? 'PASS' : 'FAIL'} (${report.steps.filter((x) => x.ok).length}/${report.steps.length})`);
  ctx.app.exit(report.pass ? 0 : 1);
}

module.exports = { run };
