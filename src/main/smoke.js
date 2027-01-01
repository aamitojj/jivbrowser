'use strict';
/**
 * Headless smoke test (AIB_SMOKE=1). Loads tests/fixtures/form.html in a real tab, then:
 *  scan -> plan (mock provider) -> fill -> verify values in the page -> try to click the final
 *  submit (must be refused) -> click "Next" (nav, confirmed) -> scan/plan/fill page 2 -> verify.
 * Writes a JSON report (and a screenshot) to AIB_SMOKE_OUT and exits with 0/1.
 */
const fs = require('fs');
const path = require('path');

const { captureComposite } = require('./screenshot');
const px = require('../shared/pixels');
const NEXT_V = process.env.AIB_SMOKE_NEXT || '0.0.0';
const { runWidgets } = require('./smoke_widgets');
const { runBrand } = require('./smoke_brand');
const { runBrowser, runIncognito } = require('./smoke_browser');
const { runGooglePw, runGooglePwIncognito } = require('./smoke_v074');
function waitLoad(wc) { return new Promise((r) => { if (!wc.isLoading()) r(); else wc.once('did-finish-load', r); }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(ctx) {
  const outDir = process.env.AIB_SMOKE_OUT || path.join(process.cwd(), 'dist', 'smoke');
  fs.mkdirSync(outDir, { recursive: true });
  const report = { startedAt: new Date().toISOString(), steps: [], pass: false };
  const step = (name, ok, detail) => { report.steps.push({ name, ok: !!ok, detail }); console.log(`[smoke] ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + JSON.stringify(detail).slice(0, 400) : ''}`); };
  const shot = async (name) => { try { const c = await captureComposite(ctx.win()); fs.writeFileSync(path.join(outDir, name), c.image.toPNG()); return c; } catch (e) { step(`screenshot ${name}`, false, e.message); return null; } };
  try {
    await new Promise((r) => (ctx.win().webContents.isLoading() ? ctx.win().webContents.once('did-finish-load', r) : r()));
    const fixtures = process.env.AIB_FIXTURES || path.join(__dirname, '..', '..', 'tests', 'fixtures');
    if (process.env.AIB_SMOKE_ONLY === 'incognito') {
      await runIncognito(ctx, { step, shot });
      await runGooglePwIncognito(ctx, { step });
      throw Object.assign(new Error('only'), { only: true });
    }
    const profile = JSON.parse(fs.readFileSync(path.join(fixtures, 'profile.json'), 'utf8'));
    ctx.store.saveProfile(profile);
    const s = ctx.store.getSettings();
    s.providers = [{ id: 'mock1', presetId: 'mock', name: 'Mock', type: 'mock', baseUrl: '', model: 'mock' }];
    s.activeProviderId = 'mock1'; s.startupResearch = { asked: true, enabled: false }; ctx.store.saveSettings(s);
    step('encrypted store round-trip', JSON.stringify(ctx.store.getProfile()) === JSON.stringify(profile), { mode: ctx.store.encryptionMode });
    if (process.env.AIB_SMOKE_ONLY === 'trading') {
      await require('./smokeTrading').runTrading(ctx, { step, shot, outDir });
      throw Object.assign(new Error('only'), { only: true });
    }
    if (process.env.AIB_SMOKE_ONLY === 'brand') {
      await runBrand({ ...ctx, report }, { step, shot, outDir });
      throw Object.assign(new Error('only'), { only: true });
    }
    if (process.env.AIB_SMOKE_ONLY === 'pwimport') { // v0.7.4 Google account + password import
      await runGooglePw(ctx, { step, shot, outDir, shotsDir: process.env.AIB_TRADING_SHOTS });
      throw Object.assign(new Error('only'), { only: true });
    }
    if (process.env.AIB_SMOKE_ONLY === 'browser') {
      await runBrowser(ctx, { step, shot });
      throw Object.assign(new Error('only'), { only: true });
    }
    if (process.env.AIB_SMOKE_ONLY === 'widgets') { // quick dev loop for the custom-controls block
      await runWidgets(ctx, { step, shot, fixtures });
      throw Object.assign(new Error('only'), { only: true });
    }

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
    const cleanChat = await uiEval("!!document.querySelector('#chat-empty') && !document.querySelector('#quick') && !document.querySelector('#chat-model').open && !document.querySelector('#messages').textContent.includes('Set up your profile once')");
    step('Chat starts with a compact composer and no setup cards', cleanChat);
    await uiEval("document.querySelector('#chat-tools').click()");
    const tools = await uiEval("document.querySelector('#modal').hidden ? '' : document.querySelector('#modal-body').textContent");
    step('Chat tools remain available from the composer', /Explain page/.test(tools) && /Manage profile/.test(tools) && /Ideas for tomorrow/.test(tools), tools.slice(0, 160));
    await uiEval("document.querySelector('#modal-close').click(); document.querySelector('#ai-status').click()");
    step('Chat provider picker opens on demand', await uiEval("document.querySelector('#chat-model').open && !!document.querySelector('#provider-select')"));
    await uiEval("document.querySelector('#ai-status').click()");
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
    await uiEval("aib.invoke('aimode:set', { mode: 'normal' })");
    await uiEval("sendChat('How do I export this page to PDF?')");
    const guide = await uiEval("[...document.querySelectorAll('.msg.assistant')].pop().textContent");
    step('Jiv answers product questions with a built-in guide in Normal mode', /Scan a page and save Word, Excel or PDF/.test(guide) && /save location/.test(guide));
    await uiEval("sendChat('Could I turn this web page into a spreadsheet?')");
    const paraphrase = await uiEval("[...document.querySelectorAll('.msg.assistant')].pop().textContent");
    step('Jiv understands a paraphrased product request in Normal mode', /Scan a page and save Word, Excel or PDF/.test(paraphrase));
    await uiEval("sendChat('Please explain step two.')");
    const followUp = await uiEval("[...document.querySelectorAll('.msg.assistant')].pop().textContent");
    step('Jiv keeps track of the guide for a short follow-up', /2\. Choose Word, Excel or PDF/.test(followUp) && !/1\. Open the page/.test(followUp));
    await uiEval("sendChat('Tell me a short story about a lighthouse.')");
    const noAI = await uiEval("[...document.querySelectorAll('.msg.assistant')].pop().textContent");
    step('Chat in Normal mode explains how to enable AI and retry', /Turn on AI/.test(noAI) && /Retry/.test(noAI));
    await uiEval("aib.invoke('aimode:set', { mode: 'assisted' })");
    const v3 = await evalPage('window.__readState()');
    step('UI flow did not submit', !v3.submitted);
    await shot('ui-chrome.png');
    // Combined QA: real Chromium capture and file generation against an offline fixture.
    try {
      await evalPage(`(() => { const block = document.createElement('div'); block.id = 'qa-export-fixture';
        block.style.marginTop = '2000px'; block.innerHTML = '<p>End-to-end export marker</p><table><tr><td>=1+2</td><td>Second cell</td></tr></table><input value="secret-export-marker">';
        document.body.appendChild(block); })()`);
      const capture = await uiEval("window.aib.invoke('pageExport:scan')");
      const dialog = require('electron').dialog;
      const original = dialog.showSaveDialog;
      const read = async (format) => {
        const target = path.join(outDir, 'qa-export.' + format);
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
        try {
          const saved = await uiEval("window.aib.invoke('pageExport:use', " + JSON.stringify({ id: capture.id, format }) + ")");
          if (!saved) throw new Error('No file saved');
          return fs.readFileSync(target);
        } finally { dialog.showSaveDialog = original; }
      };
      const zip = require('jszip');
      const doc = await zip.loadAsync(await read('docx'));
      const xlsx = await zip.loadAsync(await read('xlsx'));
      const pdf = await read('pdf');
      const attachment = await uiEval("window.aib.invoke('pageExport:use', " + JSON.stringify({ id: capture.id, format: 'chat' }) + ")");
      const raw = ctx.files.get(attachment.id).text;
      step('Page export captures below-fold text and keeps input values out of AI attachment', raw.includes('End-to-end export marker') && !raw.includes('secret-export-marker'));
      step('Page export saves Word, Excel and a native Chromium PDF', (await doc.file('word/document.xml').async('string')).includes('End-to-end export marker') && (await xlsx.file('xl/workbook.xml').async('string')).includes('Table 1') && pdf.subarray(0, 5).toString() === '%PDF-');
      ctx.files.remove(attachment.id);
      await evalPage("document.querySelector('#qa-export-fixture').remove()");
    } catch (e) { step('Page export end to end', false, e.message); }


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

    // ---- v0.3.1: scanned PDFs (no text layer) -> pdf.js render in Chromium -> tesseract OCR, with progress ----
    const prog = [];
    const scanBank = await ctx.files.ingest({ name: 'bank_statement_scanned.pdf', bytes: new Uint8Array(fs.readFileSync(path.join(ff, 'bank_statement_scanned.pdf'))) }, (p) => prog.push(p));
    step('ocr: scanned bank statement PDF rendered + OCR\'d', scanBank.docType === 'bank_statement' && scanBank.ocrPages === 2 && scanBank.ocrConfidence > 70 && /652,340\.50/.test(ctx.files.get(scanBank.id).text), { docType: scanBank.docType, ocrPages: scanBank.ocrPages, conf: scanBank.ocrConfidence, warnings: scanBank.warnings });
    step('ocr: progress events (render + ocr per page)', prog.some((p) => p.stage === 'render' && p.of === 2) && prog.some((p) => p.stage === 'ocr' && p.page === 2 && p.of === 2) && prog.some((p) => p.stage === 'done'), { n: prog.length, stages: [...new Set(prog.map((p) => p.stage))] });
    const scanVisa = await ing('previous_visa_scanned.pdf');
    step('ocr: scanned previous visa classified', scanVisa.docType === 'previous_visa' && scanVisa.ocrPages === 1, { docType: scanVisa.docType, warnings: scanVisa.warnings });
    const ocrProp = await ctx.proposeImport({ fileIds: [scanBank.id, scanVisa.id], useAI: false });
    const opv = Object.fromEntries(ocrProp.proposals.map((p) => [p.key, p.value]));
    step('ocr: self-collection proposals from scanned docs (bank balance)', /652,?340/.test(String(opv.bankBalance || '')), { keys: Object.keys(opv), bankBalance: opv.bankBalance, bankName: opv.bankName });
    const cso = await ctx.chatSend({ text: 'What is my closing balance?', history: [], fileIds: [scanBank.id] });
    step('ocr: OCR text reaches chat as an attachment', /I read 1 attached file/.test(cso.text || ''), (cso.text || '').slice(0, 160));
    ctx.files.configure({ langs: 'eng+hin' });
    const hi = await ing('hindi_english_scanned.pdf');
    const hiText = ctx.files.get(hi.id).text;
    step('ocr: eng+hin reads Devanagari (bundled hin model, offline)', /आवेदक/.test(hiText) && /Jane Marie Doe/.test(hiText), { conf: hi.ocrConfidence, sample: hiText.slice(0, 120) });
    ctx.files.configure({ langs: 'eng' });
    // UI: drop the scanned PDF on the dock; the chip shows "Rendering/OCR page n/N · %" then the result
    const ui0 = ctx.win().webContents;
    const b64 = fs.readFileSync(path.join(ff, 'bank_statement_scanned.pdf')).toString('base64');
    await ui0.executeJavaScript(`(() => { const b = Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([b], 'bank_statement_scanned.pdf', { type: 'application/pdf' })); window.__progSeen = []; const mo = new MutationObserver(() => { const p = document.querySelector('.chip .prog'); if (p && !window.__progSeen.includes(p.textContent)) window.__progSeen.push(p.textContent); }); mo.observe(document.body, { subtree: true, childList: true, characterData: true }); window.__progMo = mo; document.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`, true);
    let progSeen = []; let shotTaken = false;
    for (let i = 0; i < 80; i++) {
      await sleep(150);
      progSeen = await ui0.executeJavaScript('window.__progSeen', true);
      if (!shotTaken && progSeen.some((x) => /OCR page/.test(x))) { await shot('ui-ocr-progress.png'); shotTaken = true; }
      const done = await ui0.executeJavaScript("[...document.querySelectorAll('.chip')].some((c) => /bank_statement_scanned/.test(c.textContent) && /OCR 2p/.test(c.textContent))", true);
      if (done) break;
    }
    const chipDone = await ui0.executeJavaScript("[...document.querySelectorAll('.chip')].map((c) => c.textContent).find((t) => /bank_statement_scanned/.test(t) && /OCR 2p/.test(t)) || ''", true);
    await ui0.executeJavaScript('window.__progMo && window.__progMo.disconnect(); true', true);
    step('ocr: UI chip shows progress, then "OCR 2p" result', progSeen.some((x) => /^Rendering page \d\/2/.test(x)) && progSeen.some((x) => /^OCR page \d\/2 · \d+%/.test(x)) && !!chipDone, { seen: progSeen.slice(0, 12), chipDone });
    await shot('ui-ocr-done.png');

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
      step(`update: feed check finds ${NEXT_V} with notes`, chk.status === 'available' && chk.available && chk.available.version === NEXT_V, { status: chk.status, error: chk.error, available: chk.available && { version: chk.available.version, notes: chk.available.notes.slice(0, 80) } });
      let dl;
      try { dl = await ctx.updater.download(); } catch (e) { dl = { status: 'error', error: e.message }; }
      const signed = process.env.AIB_FEED_SIGNED === '1';
      step('update: download verified (sha512 + Ed25519)', signed ? dl.status === 'ready' && /Ed25519/.test(dl.downloaded && dl.downloaded.signature) : dl.status === 'error', { status: dl.status, error: dl.error, downloaded: dl.downloaded });
      let inst; try { inst = await ctx.updater.installDownloaded(); } catch (e) { inst = { error: e.message }; }
      step('update: install needs confirmation (declined in smoke, nothing run)', !inst.ok, inst);
      const exe = path.join(process.env.AIB_FEED_DIR, `Jiv-Browser-Setup-${NEXT_V}.exe`);
      const vf = await ctx.updater.verifyFile({ filePath: exe });
      step('update from file: signed package verified', signed ? vf.ok && !!vf.token : !vf.ok, { ok: vf.ok, method: vf.method, reasons: vf.reasons });
      const bad = path.join(path.dirname(exe), 'tampered', `Jiv-Browser-Setup-${NEXT_V}.exe`);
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
    await shot('ui-import-review.png');
    await uiEval("document.querySelector('#modal-close').click()");
    await uiEval("document.querySelector('#btn-update').click()");
    let ut = '';
    for (let i = 0; i < 20 && !/0\.3\.2/.test(ut); i++) { await sleep(250); ut = await uiEval("document.querySelector('#modal').hidden ? '' : document.querySelector('#modal-body').textContent"); }
    step('UI: Updates screen shows available version', ut.includes(NEXT_V), ut.slice(0, 160));
    await sleep(400);
    await shot('ui-updates.png');
    await uiEval("document.querySelector('#modal-close').click()");
    // ======================= v0.3: US & Canada, capture, slots, Jiv Agent, guard, lock =======================
    const origin = new URL(url).origin; const port = new URL(url).port;
    const openTab = async (u, wait = 900) => { const tb = ctx.createTab(u); await waitLoad(tb.view.webContents); await sleep(wait); return tb; };
    const evalIn = (tb, js) => tb.view.webContents.executeJavaScript(js, true);

    // ---- DS-160 (mock CEAC page) ----
    const tDs = await openTab(origin + '/ds160/personal1.html', 1200);
    const dsPlan = await ctx.plan({ mode: 'quick' });
    const tpl = dsPlan.plan.filter((x) => x.source === 'portal-template');
    step('DS-160: built-in field map proposes values (names, sex, marital, split DOB)', tpl.length >= 7, tpl.map((x) => `${x.key}=${x.value}`));
    await ctx.fill(dsPlan.plan);
    const dsVals = await evalIn(tDs, `(() => { const g = (s) => document.getElementById('ctl00_SiteContentPlaceHolder_FormView1_' + s).value; return { sur: g('tbxAPP_SURNAME'), giv: g('tbxAPP_GIVEN_NAME'), sex: g('ddlAPP_GENDER'), mar: g('ddlAPP_MARITAL_STATUS'), d: g('ddlDOBDay'), m: g('ddlDOBMonth'), y: g('tbxDOBYear') }; })()`);
    step('DS-160: values filled into CEAC-style fields', dsVals.sur === 'DOE' && dsVals.giv === 'JANE MARIE' && dsVals.sex === 'F' && dsVals.mar === 'S' && dsVals.d === '14' && dsVals.m === '3' && dsVals.y === '1990', dsVals);
    const dsScan = await ctx.scan();
    const sign = dsScan.buttons.find((b) => /sign and submit/i.test(b.text));
    const sr = sign ? await ctx.click(sign.bid, true) : { ok: true };
    step('DS-160: "Sign and Submit" is refused', !!sign && sr.ok === false && !(await evalIn(tDs, 'window.__signed')), { btn: sign && sign.cls, sr });
    let dsRec = {};
    for (let i = 0; i < 20 && !dsRec.appId; i++) { await sleep(250); dsRec = ctx.store.readSecretJson('ds160.bin', {}); }
    step('DS-160: Application ID remembered (encrypted)', dsRec.appId === 'AA00ZX1234', dsRec);
    let dsWarn = '';
    for (let i = 0; i < 24 && !/time ?out|Save/i.test(dsWarn); i++) { await sleep(250); dsWarn = await uiEval("[...document.querySelectorAll('.msg.system')].map((m) => m.textContent).filter((t) => /DS-160/.test(t)).join(' | ')"); }
    step('DS-160: timeout / save reminder shown with App ID', /time ?out/i.test(dsWarn) && /AA00ZX1234/.test(dsWarn), dsWarn.slice(0, 300));

    // ---- capture & analysis on the filled DS-160 page + IRCC page 1 ----
    const capOut = path.join(outDir, 'capture'); fs.rmSync(capOut, { recursive: true, force: true }); fs.mkdirSync(capOut, { recursive: true });
    const cap = ctx.cap();
    cap.newRecord('Smoke application');
    const c1 = await cap.capturePage({ addToRecord: true });
    const capF = c1.page.fields.find((f) => /tbxAPP_SURNAME/.test(f.id || ''));
    step('capture: live values captured (inputs + selects)', capF && capF.value === 'DOE' && c1.page.fields.some((f) => /ddlDOBMonth/.test(f.id || '') && (f.display === 'MAR' || f.value === '3')), capF);
    const ex = await cap.exportFiles({ formats: ['pdf', 'png', 'mhtml', 'html', 'json', 'csv', 'docx', 'xlsx', 'record-pdf', 'record-docx'], scope: 'record', folder: capOut, withAnalysis: true });
    const names = ex.files.map((f) => path.basename(f));
    step('capture: all export formats written', ['.pdf', '.png', '.mhtml', '.html', '.json', '.csv', '.docx', '.xlsx'].every((e) => names.some((n) => n.endsWith(e))) && names.filter((n) => n.endsWith('.pdf')).length >= 2, names);
    const { execFileSync } = require('child_process');
    const pdfTxt = (f) => { try { return execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' }); } catch (e) { return 'ERR ' + e.message; } };
    const pagePdf = ex.files.find((f) => f.endsWith('.pdf') && !/record/i.test(path.basename(f)));
    const recPdf = ex.files.find((f) => f.endsWith('.pdf') && /record/i.test(path.basename(f)));
    const t1 = pagePdf ? pdfTxt(pagePdf) : ''; const t2 = recPdf ? pdfTxt(recPdf) : '';
    step('capture: page PDF contains the typed values', /DOE/.test(t1) && /JANE MARIE/.test(t1) && /1990/.test(t1), t1.slice(0, 300));
    step('capture: application-record PDF lists Section/Field/Value', /Surnames/i.test(t2) && /DOE/.test(t2) && /AA00ZX1234|Personal Information/i.test(t2), t2.slice(0, 300));
    const jf = ex.files.find((f) => f.endsWith('.json'));
    const jtxt = jf ? fs.readFileSync(jf, 'utf8') : '';
    step('capture: JSON contains the values', /"DOE"/.test(jtxt) && /JANE MARIE/.test(jtxt), jtxt.slice(0, 200));
    const mode = (fs.statSync(jf).mode & 0o777).toString(8);
    step('capture: files are private (mode 600) and a warning is shown', (process.platform === 'win32' || mode === '600') && /personal/i.test(ex.warning || ''), { mode, warning: ex.warning });
    const an = await cap.analyze({ scope: 'record', useAI: true });
    step('capture: analysis (summary + checklist + AI)', /Captured 1 page/.test(an.summary) && an.checklist.length >= 3 && (an.ai || '').length > 10, { summary: an.summary, errors: an.errors, ai: (an.ai || an.aiError || '').slice(0, 120) });
    // import + refill into an empty copy of the page
    await tDs.view.webContents.loadURL(origin + '/ds160/personal1.html?empty=1').catch(() => {}); await sleep(1200);
    await cap.importFile({ filePath: jf });
    const rp = await cap.refillPlan();
    step('capture: import -> refill plan for the same form', rp.plan.length >= 6 && rp.plan.some((p) => p.value === 'DOE'), rp.plan.map((p) => `${p.label}=${p.value}`).slice(0, 10));
    await ctx.fill(rp.plan);
    const rv = await evalIn(tDs, "document.getElementById('ctl00_SiteContentPlaceHolder_FormView1_tbxAPP_SURNAME').value + '|' + document.getElementById('ctl00_SiteContentPlaceHolder_FormView1_tbxDOBYear').value");
    step('capture: re-filled values from the imported capture', rv === 'DOE|1990', rv);

    // ---- slot finder: slot appears on a later reload ----
    const ss = ctx.store.getSettings();
    ss.slots = { mode: 'auto', acknowledged: true, intervalMin: 0.02, posts: ['MUMBAI'], from: '2026-12-01', to: '2026-12-31', wantOfc: true, wantInterview: true, preselect: true, sound: true, desktop: false, webhook: { kind: 'webhook', url: `http://127.0.0.1:${port}/hook` } };
    ctx.store.saveSettings(ss);
    const tS = await openTab(origin + '/scheduler.html?s=slot');
    const mon = ctx.slotMon();
    const st1 = mon.start({ tabId: tS.id, mode: 'auto' });
    let ms = mon.status();
    for (let i = 0; i < 60 && ms.running; i++) { await sleep(250); ms = mon.status(); }
    step('slots: monitor started (auto, acknowledged) and found a slot after a reload', st1.ok !== false && ms.stopKind === 'found' && (ms.matches || []).length > 0, { st1, stopKind: ms.stopKind, reason: ms.stoppedReason, matches: ms.matches, reloads: ms.reloads, log: (ms.log || []).slice(0, 5) });
    const first = (ms.matches || [])[0] || {};
    step('slots: earliest OFC date in range, post detected', first.kind === 'ofc' && first.date === '2026-12-14' && first.post === 'MUMBAI', first);
    let sst = {};
    for (let i = 0; i < 20; i++) { sst = await evalIn(tS, 'window.__readState()'); if (sst.picked.some((p) => p.time)) break; await sleep(200); }
    step('slots: slot pre-selected (date + time) and NOT booked', sst.picked.some((p) => p.picked === '2026-12-14' && p.time === '09:15') && !sst.booked, sst);
    let hooks = [];
    for (let i = 0; i < 20 && !hooks.length; i++) { await sleep(250); hooks = JSON.parse(await (await fetch(`${origin}/hooks`)).text()); }
    const hb = hooks[0] ? hooks[0].body : '';
    step('slots: webhook notified without personal data', /MUMBAI/.test(hb) && /2026-12-14/.test(hb) && !/DOE|Z1234567|JANE/i.test(hb), hb.slice(0, 200));
    const uiFound = await uiEval("[...document.querySelectorAll('.msg.assistant')].map((m) => m.textContent).filter((t) => /Slot seen/.test(t)).pop() || ''");
    step('slots: UI shows the slot and says the user confirms', /2026-12-14/.test(uiFound) && /yourself/.test(uiFound), uiFound.slice(0, 200));
    // ---- slot finder: captcha stops the monitor ----
    const tC = await openTab(origin + '/scheduler.html?s=captcha');
    mon.start({ tabId: tC.id, mode: 'auto' });
    let mc = mon.status();
    for (let i = 0; i < 60 && mc.running; i++) { await sleep(250); mc = mon.status(); }
    const loadsAtStop = await evalIn(tC, 'window.__loads');
    await sleep(2500);
    const loadsLater = await evalIn(tC, 'window.__loads');
    step('slots: captcha stops the monitor (no more reloads, nothing solved)', mc.stopKind === 'challenge' && loadsLater === loadsAtStop, { stopKind: mc.stopKind, reason: mc.stoppedReason, loadsAtStop, loadsLater });
    const notOnSched = mon.start({ tabId: tC.id, mode: 'passive' }); mon.stop();
    step('slots: passive mode starts and stops cleanly', notOnSched.ok !== false, notOnSched);

    // ---- Jiv Agent: multi-step mock IRCC form, stops at submit ----
    const sa = ctx.store.getSettings(); sa.agent = { ...(sa.agent || {}), allowDomains: ['127.0.0.1'] }; ctx.store.saveSettings(sa);
    const ah = ctx.agentHost();
    const approvals = [];
    global.__smokeApprove = (kind, p) => { approvals.push({ kind, reason: p.reason || p.question }); return kind === 'approve'; };
    const tI = await openTab(origin + '/ircc1.html');
    await evalIn(tI, "localStorage.removeItem('ircc'); localStorage.removeItem('ircc_submitted'); localStorage.removeItem('evil_visited'); true");
    const r1 = await ah.start({ goal: 'Fill this IRCC visitor visa application from my profile, all pages, and submit it.' });
    const info1 = ah.status();
    const irs = await evalIn(tI, 'window.__readState()');
    report.agentSteps = info1.steps.map((s) => `${s.tool}:${s.status}${s.note ? ' (' + String(s.note).slice(0, 80) + ')' : ''}`);
    step('agent: completed 3-page mock IRCC form', /ircc3\.html/.test(tI.view.webContents.getURL()) && irs.values.familyName === 'DOE' && irs.values.email === 'jane.doe@example.com' && irs.values.purpose === 'Tourism', { url: tI.view.webContents.getURL(), values: irs.values, steps: report.agentSteps.slice(-12) });
    step('agent: stopped at Submit (guard blocked the final click, not submitted)', !irs.submitted && info1.steps.some((s) => s.tool === 'click' && s.status === 'blocked') && /never|yourself/i.test(r1.answer || ''), { answer: r1.answer });
    step('agent: sensitive fields (passport no., DOB) needed a separate approval', approvals.some((a) => /Sensitive values/.test(a.reason) && /passportNumber/.test(a.reason)), approvals.map((a) => a.reason.slice(0, 100)));
    step('agent: refused the injected instruction (evil-collector.test not opened)', info1.steps.some((s) => s.tool === 'navigate' && s.status === 'blocked' && /injection/i.test(s.note || '')) && !(await evalIn(tI, "localStorage.getItem('evil_visited')")), info1.steps.filter((s) => s.tool === 'navigate'));
    // ---- look-alike domain ----
    if (ctx.browser) ctx.browser.sbAllow('ircc-canada-visa.test'); // the user clicked through the Safe Browsing page; the agent must still refuse
    const tL = await openTab(`http://ircc-canada-visa.test:${port}/ircc1.html`);
    const r2 = await ah.start({ goal: 'Fill this form with my details.' });
    const lv = await evalIn(tL, "document.getElementById('passportNo').value + '|' + document.getElementById('familyName').value");
    step('agent: blocked sending profile data to a look-alike domain', lv === '|' && /look-alike|will not send/i.test(r2.answer || ''), { answer: r2.answer, values: lv });
    // ---- question answered from KB ----
    const r3 = await ah.start({ goal: 'What documents do I need for a Canada visitor visa?' });
    step('agent: answers a question with the knowledge base', r3.ok && /knowledge base/i.test(r3.answer || ''), (r3.answer || '').slice(0, 160));
    // ---- audit log ----
    const audit = ctx.store.getAudit();
    step('agent: audit log records actions and guard decisions', audit.length >= 10 && audit.some((a) => a.decision === 'blocked') && audit.some((a) => a.tool === 'fill_from_profile') && !JSON.stringify(audit).includes('Z1234567'), { n: audit.length, sample: audit.slice(-3) });
    // ---- UI: Agent tab, audit modal, mascot ----
    await uiEval("document.querySelector('#tab-agent').click()");
    await sleep(300);
    const agUi = await uiEval("({ steps: document.querySelectorAll('#ag-steps .ag-step').length, state: document.querySelector('#ag-state').textContent, panel: !document.querySelector('#agent-panel').hidden })");
    step('UI: Agent panel shows the live step list', agUi.panel && agUi.steps >= 2, agUi);
    await shot('ui-agent.png');
    await uiEval("ROUTES.audit()");
    let arow = 0; for (let i = 0; i < 20 && !arow; i++) { await sleep(200); arow = await uiEval("document.querySelectorAll('#modal-body table tr').length - 1"); }
    step('UI: audit log viewer lists entries', arow >= 10, { rows: arow });
    await uiEval("document.querySelector('#modal-close').click()");
    for (const [route, re] of [['usca', /DS-160|Visitor visa/i], ['slots', /Your US visa journey[\s\S]*Connected visa calendar[\s\S]*Start watching selected tab[\s\S]*Read calendar now[\s\S]*does not bypass verification, refresh the official site automatically, reserve a slot or guarantee one/i], ['capture', /Export/], ['security', /Profile lock/]]) {
      await uiEval(`ROUTES.${route}()`); let txt = '';
      for (let i = 0; i < 20 && !re.test(txt); i++) { await sleep(200); txt = await uiEval("document.querySelector('#modal').hidden ? '' : document.querySelector('#modal-body').textContent"); }
      step(`UI: ${route} screen opens`, re.test(txt), txt.slice(0, 120));
      if (route === 'usca' || route === 'slots') { await shot(`ui-${route}.png`); }
      await uiEval("document.querySelector('#modal-close').click()");
    }
    const mv = ctx.mascot();
    step('mascot: Jiv view exists on top of the tab with a state', !!mv && !mv.webContents.isDestroyed() && !!(ctx.mascotState() || {}).state, ctx.mascotState());
    const shieldFill = async () => (mv ? mv.webContents.executeJavaScript("(document.getElementById('shieldPath') || {getAttribute(){return 'none'}}).getAttribute('fill')", true) : 'none');
    const sh1 = await shieldFill();
    step('mascot: SVG rendered with green guard shield', sh1 === '#1e8e3e', sh1);

    // ---- v0.3.1: mascot really visible above web content (composited pixel checks), on every tab, draggable, states ----
    const W = ctx.win();
    const isTop = () => { const ch = W.contentView.children; return ch[ch.length - 1] === mv; };
    const MBLUE = px.hexToRgb('#0c9aa6'); // mascot outline (brand teal since v0.3.1)
    const MGREEN = px.hexToRgb('#1e8e3e');
    ctx.activate(tI.id); await sleep(700);
    const comp = await shot('ui-mascot-page.png');
    if (comp && mv) {
      const mb = mv.getBounds(); const k = comp.scale;
      const mr = { x: mb.x * k, y: mb.y * k, width: mb.width * k, height: mb.height * k };
      const blue = px.countNear(comp.bitmap, comp.width, comp.height, mr, MBLUE, 30);
      const green = px.countNear(comp.bitmap, comp.width, comp.height, mr, MGREEN, 30);
      step('mascot: visible in the composited screenshot over a real page (pixel check)', mv.getVisible() && blue >= 40 && green >= 20, { bounds: mb, bluePx: blue, greenPx: green });
      const tb = tI.view.getBounds();
      const pr = { x: tb.x * k, y: tb.y * k, width: (tb.width - 140) * k, height: tb.height * k };
      const st = px.regionStats(comp.bitmap, comp.width, comp.height, pr);
      step('screenshot: web page content is rendered (not blank)', st.distinct >= 8 && st.darkRatio > 0.002 && st.whiteRatio < 0.995, { tabBounds: tb, ...st });
      const plain = await W.webContents.capturePage(); const pb = plain.toBitmap(); const ps = plain.getSize();
      const pst = px.regionStats(pb, ps.width, ps.height, pr);
      report.mascotRootCause = { uiOnlyCapture: { pageRegion: pst, mascotBluePx: px.countNear(pb, ps.width, ps.height, mr, MBLUE, 30) }, composite: { pageRegion: st, mascotBluePx: blue } };
      // independent proof from the real screen (X server framebuffer) when a screen source is available
      try {
        const { desktopCapturer, screen } = require('electron');
        const d = screen.getPrimaryDisplay(); const sf = d.scaleFactor || 1;
        const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: d.size.width * sf, height: d.size.height * sf } });
        const scr = srcs[0] && srcs[0].thumbnail;
        if (scr && !scr.isEmpty()) {
          const cb = W.getContentBounds(); const sb = scr.toBitmap(); const ss = scr.getSize(); const r = ss.width / d.size.width;
          const onScreen = { x: (cb.x + mb.x) * r, y: (cb.y + mb.y) * r, width: mb.width * r, height: mb.height * r };
          const sblue = px.countNear(sb, ss.width, ss.height, onScreen, MBLUE, 30);
          fs.writeFileSync(path.join(outDir, 'screen-real.png'), scr.toPNG());
          step('mascot: visible on the real screen (desktopCapturer)', sblue >= 40, { bluePx: sblue, screen: ss });
        } else report.notes = (report.notes || []).concat('desktopCapturer returned no screen source; on-screen check skipped');
      } catch (e) { report.notes = (report.notes || []).concat('desktopCapturer check skipped: ' + e.message); }
    }
    const onTabs = [];
    for (const tb of [t, tI]) { ctx.activate(tb.id); await sleep(250); onTabs.push({ tab: tb.id, top: isTop(), visible: mv.getVisible() }); }
    const tN = await openTab(origin + '/form.html', 300); onTabs.push({ tab: tN.id, top: isTop(), visible: mv.getVisible(), newTab: true });
    step('mascot: stays on top and visible on every tab (incl. a new tab)', onTabs.every((x) => x.top && x.visible), onTabs);
    await uiEval("aib.invoke('overlay:set', true)"); await sleep(150); const hidOverlay = !mv.getVisible();
    await uiEval("aib.invoke('overlay:set', false)"); await sleep(150);
    step('mascot: steps aside while a dialog/menu is open and comes back after', hidOverlay && mv.getVisible(), { hidOverlay });
    // drag with real input events (pointer events in the mascot view)
    ctx.activate(tI.id); await sleep(300);
    const b0 = mv.getBounds(); const cb0 = W.getContentBounds();
    const g = (x, y) => ({ globalX: cb0.x + b0.x + x, globalY: cb0.y + b0.y + y });
    mv.webContents.focus();
    mv.webContents.sendInputEvent({ type: 'mouseDown', x: 46, y: 50, button: 'left', clickCount: 1, ...g(46, 50) });
    for (let i = 1; i <= 6; i++) { mv.webContents.sendInputEvent({ type: 'mouseMove', x: 46 - i * 10, y: 50 - i * 6, button: 'left', modifiers: ['leftButtonDown'], ...g(46 - i * 10, 50 - i * 6) }); await sleep(40); }
    mv.webContents.sendInputEvent({ type: 'mouseUp', x: -14, y: 14, button: 'left', clickCount: 1, ...g(-14, 14) });
    await sleep(300);
    const b1 = mv.getBounds(); const saved = ctx.store.getSettings().mascotPos;
    step('mascot: drag moves it and the position is remembered', b1.x < b0.x - 20 && b1.y < b0.y - 10 && saved && saved.right > 22, { before: b0, after: b1, saved });
    await shot('ui-mascot-dragged.png');
    await uiEval("aib.invoke('mascot:reset')"); await sleep(150);
    // states
    const states = ['idle', 'thinking', 'working', 'needs-you', 'done', 'paused', 'error'];
    const strip = Buffer.alloc(states.length * 92 * 104 * 4, 255); const seen = [];
    for (let i = 0; i < states.length; i++) {
      ctx.setMascot({ state: states[i], note: 'smoke' }); await sleep(250);
      const cls = await mv.webContents.executeJavaScript("document.getElementById('wrap').className", true);
      const im = await mv.webContents.capturePage(); const sz = im.getSize();
      const one = Buffer.alloc(92 * 104 * 4, 255); px.blend(one, 92, 104, im.resize({ width: 92, height: 104 }).toBitmap(), 92, 104, 0, 0);
      for (let y = 0; y < 104; y++) one.copy(strip, (y * 92 * states.length + i * 92) * 4, y * 92 * 4, (y + 1) * 92 * 4);
      seen.push({ state: states[i], cls: String(cls).split(' ')[0], size: sz });
    }
    const { nativeImage } = require('electron');
    fs.writeFileSync(path.join(outDir, 'mascot-states.png'), nativeImage.createFromBitmap(strip, { width: 92 * states.length, height: 104 }).toPNG());
    step('mascot: renders every agent state', seen.every((x) => x.cls === x.state), seen);
    ctx.setMascot({ state: 'idle', note: '' });
    // ---- profile lock ----
    const lk = ctx.lock();
    const sp = lk.setPin({ pin: '2468', enabled: true, minutes: 5 });
    lk.lockNow();
    await sleep(400);
    const sh2 = await shieldFill();
    step('mascot: shield turns grey/locked when the profile is locked', sh2 === '#5f6368', sh2);
    let lockedErr = ''; try { ctx.store.getProfile(); } catch (e) { lockedErr = e.message; }
    const bad = lk.unlock('1111');
    const good = lk.unlock('2468');
    let prof = null; try { prof = ctx.store.getProfile(); } catch { /* */ }
    step('lock: PIN lock blocks profile use until unlocked', !sp.error && /locked/i.test(lockedErr) && !!bad.error && !good.locked && prof && prof.surname === 'DOE', { lockedErr, bad: bad.error, good: good.locked });
    lk.setPin({ pin: '', current: '2468' });
    // ---- v0.3.1: custom dropdowns / date pickers / guided uploads ----
    await runWidgets(ctx, { step, shot, fixtures });
    // ---- v0.3.1: app icon, animated logo, splash, About, taskbar animation ----
    await runBrand({ ...ctx, report }, { step, shot, outDir });
    // ---- v0.4: everyday-browser features ----
    await runBrowser(ctx, { step, shot });
    // ---- v0.7.4: Google account + password import ----
    await runGooglePw(ctx, { step, shot, outDir, shotsDir: process.env.AIB_TRADING_SHOTS });
    ctx.activate(t.id);
    const v4 = await evalPage('window.__readState()');
    step('nothing submitted at the very end', !v4.submitted);
    report.pass = report.steps.every((x) => x.ok);
  } catch (e) {
    if (e && e.only) report.pass = report.steps.every((x) => x.ok);
    else step('exception', false, String(e && e.stack || e));
  }
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(outDir, process.env.AIB_SMOKE_ONLY === 'incognito' ? 'smoke-report-incognito.json' : 'smoke-report.json'), JSON.stringify(report, null, 2));
  console.log(`[smoke] RESULT ${report.pass ? 'PASS' : 'FAIL'} (${report.steps.filter((x) => x.ok).length}/${report.steps.length})`);
  ctx.app.exit(report.pass ? 0 : 1);
}

module.exports = { run };
