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
