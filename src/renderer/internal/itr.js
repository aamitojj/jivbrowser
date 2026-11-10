'use strict';
/* jiv://itr – deterministic wizard (works in Normal mode), regime comparison, rule-update check and review checklist. */
(() => {
const { api, $, h, toast, safe, switchEl, confirmDlg } = window.jiv;
const F = window.JivItrForm;
let steps = []; let cur = 0; let saved = {}; let status = null;
const inr = (n) => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');

function renderStatus(s) {
  status = s;
  $('#ayPill').textContent = 'AY ' + s.ay; $('#ay2').textContent = s.ay;
  $('#rulesInfo').textContent = `AY ${s.ay} (income of FY 2025-26) under the ${s.act}. Rules verified on ${s.verifiedOn} (version ${s.rulesVersion}). Now: ${s.phase}.` + (s.nextYear ? ' ' + s.nextYear : '') + (s.lastCheck ? ` Last official check: ${new Date(s.lastCheck.checkedAt).toLocaleString()}.` : ' Not checked against official sources yet on this device.');
  const slot = $('#autoSlot'); slot.replaceChildren(switchEl(s.autoCheck, (on) => safe(api('itr:setAutoCheck', { on })).then((x) => x && renderStatus(x)), 'Check automatically'));
  const box = $('#changes'); box.replaceChildren();
  const lc = s.lastCheck;
  if (lc) {
    for (const e of lc.errors || []) box.append(h('div', { class: 'chg block', text: '⚠ Check incomplete: ' + e + ' – Jiv cannot confirm the rules are current.' }));
    const real = (lc.changes || []).filter((c) => c.affects && c.affects.length);
    if (!real.length && !(lc.errors || []).length) box.append(h('div', { class: 'chg', text: '✓ No change found on the official pages since the rules were verified. (Keyword check – it can miss a change; correctness is not guaranteed.)' }));
    for (const c of lc.changes || []) box.append(h('div', { class: 'chg' + (c.affects && c.affects.length ? ' block' : '') }, h('strong', { text: (c.date ? c.date + ' – ' : '') + c.title }), h('div', { text: c.detail }), c.affects && c.affects.length ? h('div', { class: 'sub', text: 'Affects: ' + c.affects.join(', ') + (c.affects.some((a) => a !== 'fieldMap') ? ' – blocked until a Jiv update brings checked rules.' : ' – field labels may have changed; check every filled box.') }) : null, h('a', { href: c.url, target: '_blank', rel: 'noopener', text: 'Official source' })));
  }
  const src = $('#sources'); src.replaceChildren(...Object.entries(s.sources || {}).map(([k, u]) => h('li', {}, h('a', { href: u, target: '_blank', rel: 'noopener', text: k }), ' ', h('span', { class: 'sub mono', text: u }))));
  src.append(h('li', {}, 'Which Act applies: ', h('a', { href: s.actSource, target: '_blank', rel: 'noopener', text: 'CBDT FAQs on transition to the Income-tax Act, 2025' }), ' – ' + s.actNote));
  $('#unverified').textContent = 'Not verified / not computed: ' + (s.unverified || []).join(' ');
}

function renderSteps() {
  const nav = $('#steps'); nav.replaceChildren(...steps.map((s, i) => h('button', { type: 'button', class: i === cur ? 'on' : '', text: `${i + 1}. ${s.title.split(' (')[0]}`, onclick: async () => { await saveNow(); cur = i; renderForm(); } })));
}
function renderForm() {
  renderSteps(); const s = steps[cur]; const f = $('#form');
  f.replaceChildren(h('h3', { text: s.title }), ...s.fields.map((q) => {
    let inp;
    if (q.type === 'select') { inp = h('select', { name: q.key }, q.options.map(([v, l]) => h('option', { value: v, text: l }))); inp.value = saved[q.key] != null ? saved[q.key] : q.options[0][0]; }
    else if (q.type === 'secret') { const st = F.secretStatus(saved, q.key); inp = h('input', { type: 'text', name: q.key, placeholder: st.placeholder, autocomplete: 'off', spellcheck: false }); inp.dataset.kind = 'secret'; }
    else { inp = h('input', { type: 'text', inputmode: 'numeric', name: q.key, value: saved[q.key] != null ? String(saved[q.key]) : '', placeholder: q.type === 'amount' ? '₹ 0' : '' }); }
    inp.id = 'q_' + q.key;
    const secretNote = q.type === 'secret' ? h('div', { class: 'sub secret-status', id: 'st_' + q.key, text: F.secretStatus(saved, q.key).text }) : null;
    return h('div', { class: 'q' }, h('label', { for: inp.id }, q.label, q.help ? h('div', { class: 'sub', text: q.help }) : null, secretNote), inp);
  }));
  $('#prevBtn').disabled = cur === 0; $('#nextBtn').textContent = cur === steps.length - 1 ? 'Save & compare' : 'Save & next';
}
function collect() {
  return F.collectEdits([...$('#form').querySelectorAll('[name]')].map((el) => ({ name: el.name, kind: el.dataset.kind || el.tagName.toLowerCase(), value: el.value })));
}
// After a save: secrets are cleared from the box and shown masked (value comes back masked from main).
function afterSave(r) {
  saved = r || saved;
  for (const el of $('#form').querySelectorAll('input[data-kind="secret"]')) {
    const rejected = ((r && r._warnings) || []).some((x) => x.toLowerCase().startsWith(el.name));
    if (el.value && !rejected && saved['has_' + el.name] && document.activeElement !== el) el.value = '';
    const st = F.secretStatus(saved, el.name); el.placeholder = st.placeholder; const n = document.getElementById('st_' + el.name); if (n) n.textContent = st.text;
  }
  const w = (r && r._warnings) || [];
  const s = $('#saveState'); if (s) s.textContent = w.length ? w.join(' ') : 'Saved ' + new Date().toLocaleTimeString();
}
const autosave = F.createAutosaver({
  collect, save: (edits) => api('itr:save', edits), delay: 400,
  onSaved: (r) => afterSave(r),
  onError: (e) => { toast(String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); const s = $('#saveState'); if (s) s.textContent = 'Not saved – fix the highlighted value'; },
});
$('#form').addEventListener('input', () => { const s = $('#saveState'); if (s) s.textContent = 'Saving…'; autosave.touch(); });
$('#form').addEventListener('change', () => autosave.touch());
$('#form').addEventListener('focusout', () => { if (autosave.pending) autosave.flush(); });
window.addEventListener('beforeunload', () => { if (autosave.pending) autosave.flush(); });
async function saveNow() { return autosave.flush(); }

function regimeTable(r, title) {
  return h('div', {}, h('h3', { text: `${title}: ${inr(r.totalTax)}` }), h('table', { class: 'cmp' }, r.lines.map((l) => h('tr', { class: /^Total tax|^Total income/.test(l.label) ? 'total' : '' }, h('td', {}, l.label, l.how ? h('div', { class: 'how', text: l.how }) : null), h('td', { class: 'amt', text: (l.amount < 0 ? '− ' : '') + inr(Math.abs(l.amount)) })))),
    r.notes.length ? h('ul', { class: 'checks' }, r.notes.map((n) => h('li', { class: 'sub', text: n }))) : null,
    h('div', { class: 'sub', text: r.balance >= 0 ? `Balance payable ≈ ${inr(r.balance)} (before interest/fee)` : `Refund ≈ ${inr(-r.balance)}` }));
}
async function calc() {
  const r = await safe(api('itr:compute')); if (!r) return;
  $('#resultCard').classList.remove('hidden'); const box = $('#result'); box.replaceChildren();
  const rec = r.recommendation;
  box.append(h('div', { class: 'verdict' }, h('strong', { text: rec.form ? `Recommended form: ${rec.form}` : 'Form: not covered' }), h('ul', { class: 'checks' }, rec.why.map((w) => h('li', { text: w })))));
  if (!r.compute.ok) box.append(h('div', { class: 'bad' }, h('strong', { text: 'Jiv will not compute this right now.' }), h('ul', { class: 'checks' }, r.compute.refused.map((x) => h('li', { text: x })))));
  else {
    const c = r.compute;
    box.append(h('div', { class: 'verdict', text: c.better === 'same' ? 'Both regimes give the same tax.' : `The ${c.better.toUpperCase()} regime is lower by ${inr(c.saving)} for your answers. Regime Jiv will assume when filling: ${r.regime.toUpperCase()}.` }));
    box.append(h('div', { class: 'reg' }, regimeTable(c.newRegime, 'New regime (115BAC, default)'), regimeTable(c.oldRegime, 'Old regime (opt out)')));
    box.append(h('div', { class: 'verdict sub', text: 'Not computed: ' + c.notComputed.join('; ') + '.' }));
    if (r.fee) box.append(h('div', { class: 'verdict sub', text: `Due date ${r.fee.dueDate}. ${r.fee.note} Fee if filed today: ${inr(r.fee.ifFiledToday)}.` }));
  }
  box.append(h('div', { class: 'verdict sub', text: r.disclaimer }));
  $('#checklist').replaceChildren(...r.checklist.map((x) => h('li', { text: x })));
}

async function init() {
  const s = await safe(api('itr:status')); if (s) renderStatus(s);
  const sc = await safe(api('itr:schema')); steps = (sc && sc.steps) || [];
  saved = (await safe(api('itr:get'))) || {};
  renderForm();
  if (Object.keys(saved).length) calc(); else safe(api('itr:compute')).then((r) => r && $('#checklist').replaceChildren(...r.checklist.map((x) => h('li', { text: x }))));
  if (s && s.autoCheck) safe(api('itr:checkUpdates', { auto: true })).then((x) => { if (x) { renderStatus(x); if (!x.skipped) calc(); } });
}
$('#checkBtn').addEventListener('click', async () => { await saveNow(); $('#checkBtn').disabled = true; const x = await safe(api('itr:checkUpdates', { auto: false })); $('#checkBtn').disabled = false; if (x) { renderStatus(x); toast('Checked official sources.'); calc(); } });
$('#nextBtn').addEventListener('click', async () => { if (!(await saveNow())) return; if (cur < steps.length - 1) { cur++; renderForm(); } else { renderForm(); calc(); } });
$('#saveBtn').addEventListener('click', async () => { if (await saveNow()) { toast('Saved (encrypted).'); renderForm(); } });
$('#prevBtn').addEventListener('click', async () => { await saveNow(); if (cur > 0) { cur--; renderForm(); } });
$('#calcBtn').addEventListener('click', async () => { await saveNow(); calc(); });
$('#clearBtn').addEventListener('click', async () => { if (!(await confirmDlg('Delete ITR answers?', 'This deletes your saved Jiv ITR answers for this assessment year from this device.', 'Delete'))) return; await safe(api('itr:clear'), 'Deleted.'); saved = {}; cur = 0; renderForm(); $('#resultCard').classList.add('hidden'); });
$('#portalBtn').addEventListener('click', () => safe(api('tabs:open', { url: status ? status.portalUrl : 'https://eportal.incometax.gov.in/iec/foservices/#/login' })));
init();
})();
