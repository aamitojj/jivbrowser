'use strict';
/* global aib, el, $, openModal, closeModal, sys, addMsg, navigate, showReview, setCollapsed, cleanErr, ROUTES, check, localAiPanel */
// Jiv Browser v0.3 UI: US & Canada home, slot finder, page capture & analysis, Jiv Agent panel, security & lock.
// Everything coming from pages/AI is inserted as text.

// ---------- dock tabs: Chat | Agent ----------
function setDockTab(which) {
  const agent = which === 'agent';
  $('#tab-chat').classList.toggle('on', !agent); $('#tab-agent').classList.toggle('on', agent);
  $('#messages').hidden = agent; $('#composer').hidden = agent; $('#agent-panel').hidden = !agent;
  if (agent) { $('#review').hidden = true; setTimeout(() => $('#ag-goal').focus(), 50); }
}
function openChat() {
  setDockTab('chat');
  if ($('#dock').classList.contains('collapsed')) setCollapsed(false, { focus: false });
  $('#input').focus();
}
ROUTES.chat = openChat;
$('#tab-chat').onclick = openChat;
$('#tab-agent').onclick = () => setDockTab('agent');
function openAgent() { if ($('#dock').classList.contains('collapsed')) setCollapsed(false); setDockTab('agent'); }
aib.on('agent:open', openAgent);

// ---------- Jiv Agent panel ----------
const AG = { info: { state: 'idle', steps: [] }, starting: false };
const ICON = { running: '⏳', done: '✓', failed: '✗', blocked: '⛔', 'needs-you': '✋', error: '✗' };
const STATE_TEXT = { idle: 'Ready', thinking: 'Thinking…', working: 'Working…', 'needs-you': 'Needs you', done: 'Done', paused: 'Paused', stopped: 'Stopped', error: 'Error' };
function renderAgent(info) {
  AG.info = info || AG.info; const i = AG.info;
  const chip = $('#ag-state'); chip.textContent = STATE_TEXT[i.state] || i.state; chip.className = `ag-chip s-${i.state}`;
  const brain = $('#ag-brain'); brain.hidden = !i.brain; brain.textContent = i.brain ? `Started with ${i.brain}` : '';
  const running = ['thinking', 'working', 'needs-you', 'paused'].includes(i.state);
  $('#ag-run').disabled = running || AG.starting; $('#ag-stop').disabled = !running; $('#ag-pause').disabled = !running;
  $('#ag-pause').textContent = i.state === 'paused' ? '▶ Resume' : '⏸ Pause';
  const plan = $('#ag-plan'); plan.textContent = '';
  if (i.plan && i.plan.length) plan.append(el('div', { class: 'note', text: 'Plan:' }), el('ol', {}, i.plan.map((s) => el('li', { text: s }))));
  const list = $('#ag-steps'); list.textContent = '';
  for (const s of i.steps || []) {
    const args = s.args && Object.keys(s.args).length ? JSON.stringify(s.args).slice(0, 120) : '';
    list.append(el('div', { class: `ag-step st-${s.status}` }, el('span', { class: 'ag-ic', text: ICON[s.status] || '•' }), el('b', { text: s.tool }), el('span', { class: 'muted', text: ' ' + args }), s.note ? el('div', { class: 'ag-note', text: s.note }) : null));
  }
  list.scrollTop = 1e9;
  const ans = $('#ag-answer'); ans.textContent = '';
  if (i.answer && !running) ans.append(el('div', { class: `msg assistant${i.result === 'error' ? ' warn' : ''}` }, i.answer));
}
aib.on('agent:update', renderAgent);
window.agentSwitchNotice = (notice) => {
  const tag = $('#ag-switch');
  tag.textContent = notice.text || '';
  tag.hidden = !tag.textContent;
};
function showAgentModelHelp(message) {
  const note = $('#ag-model-needed');
  note.textContent = message || '';
  note.hidden = !message;
}
$('#ag-local-ai').onclick = () => {
  const box = el('div');
  openModal('Local AI setup', box);
  localAiPanel(box, () => showAgentModelHelp('Model ready. Choose Start to run your task.'), { agent: true });
};
async function runAgent(goal) {
  if (AG.starting || AG.info.running) return;
  goal = String(goal || $('#ag-goal').value).trim(); if (!goal) return;
  openAgent(); $('#ag-prompt').textContent = '';
  showAgentModelHelp('');
  AG.starting = true;
  $('#ag-run').disabled = true;
  try {
    const result = await aib.invoke('agent:start', { goal });
    if (result?.needsModel) showAgentModelHelp(result.message);
  } catch (e) { showAgentModelHelp(cleanErr(e)); }
  finally {
    AG.starting = false;
    $('#ag-run').disabled = !!AG.info.running;
  }
}
$('#ag-run').onclick = () => runAgent();
$('#ag-goal').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runAgent(); } });
$('#ag-stop').onclick = () => aib.invoke('agent:stop');
$('#ag-pause').onclick = () => aib.invoke(AG.info.state === 'paused' ? 'agent:resume' : 'agent:pause');
$('#ag-audit').onclick = () => openAudit();
document.querySelectorAll('#ag-examples button').forEach((b) => { b.onclick = () => { $('#ag-goal').value = b.dataset.goal; $('#ag-goal').focus(); }; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ['thinking', 'working', 'needs-you', 'paused'].includes(AG.info.state)) { aib.invoke('agent:stop'); sys('Jiv Agent stopped (Esc).'); } });
aib.on('agent:approve', (req) => {
  openAgent();
  const card = el('div', { class: 'ag-card' }, el('div', {}, el('b', { text: '✋ Jiv needs your OK' })), el('div', { text: req.reason }),
    el('div', { class: 'note', text: `Action: ${req.tool} ${JSON.stringify(req.args || {}).slice(0, 200)}` }));
  const done = (v) => { aib.invoke('agent:respond', { id: req.id, value: v }); card.remove(); };
  card.append(el('div', { class: 'row' }, el('button', { class: 'primary', text: 'Allow once', onclick: () => done(true) }), el('button', { text: 'Deny', onclick: () => done(false) })));
  $('#ag-prompt').append(card); playChime(1);
});
aib.on('agent:ask', (req) => {
  openAgent();
  const inp = el('input', { type: 'text', placeholder: 'Your answer' });
  const card = el('div', { class: 'ag-card' }, el('b', { text: '💬 Jiv asks' }), el('div', { text: req.question }));
  const done = (v) => { aib.invoke('agent:respond', { id: req.id, value: v }); card.remove(); };
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(inp.value); });
  card.append(el('div', { class: 'row' }, inp, el('button', { class: 'primary', text: 'Send', onclick: () => done(inp.value) }), el('button', { text: 'Skip', onclick: () => done(null) })));
  $('#ag-prompt').append(card); playChime(1);
});

async function openAudit() {
  const list = await aib.invoke('audit:list');
  const tbl = el('table', { class: 'rev' }, el('tr', {}, ['Time', 'Action', 'Decision', 'Reason / details'].map((h) => el('th', { text: h }))));
  for (const a of list) tbl.append(el('tr', { class: `au-${a.decision}` }, el('td', { text: new Date(a.t).toLocaleString() }), el('td', { text: a.tool }), el('td', { text: a.decision }), el('td', { text: `${a.reason || ''}${a.args && Object.keys(a.args).length ? ' · ' + JSON.stringify(a.args).slice(0, 160) : ''}` })));
  openModal('Jiv Agent audit log', el('div', {},
    el('p', { class: 'note', text: 'Every agent action and the guard decision (allowed, blocked, approved, declined). Stored encrypted on this PC; field values are not logged.' }),
    el('div', { class: 'row' }, el('button', { class: 'danger', text: 'Clear log', onclick: async () => { if (confirm('Clear the audit log?')) { await aib.invoke('audit:clear'); openAudit(); } } })),
    list.length ? tbl : el('p', { class: 'note', text: 'No entries yet.' })));
}

// ---------- sound ----------
function playChime(n = 3) {
  try {
    const ctx = new AudioContext(); let t = ctx.currentTime;
    for (let i = 0; i < n; i++) for (const f of [880, 1320]) { const o = ctx.createOscillator(); const g = ctx.createGain(); o.frequency.value = f; o.connect(g); g.connect(ctx.destination); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18); o.start(t); o.stop(t + 0.2); t += 0.2; }
    setTimeout(() => ctx.close(), (n * 0.4 + 0.5) * 1000);
  } catch { /* ignore */ }
}

// ---------- US & Canada home ----------
async function openUsCa() {
  const info = await aib.invoke('usca:info');
  const body = el('div', {}, el('p', { class: 'note', text: 'US and Canada visitor visas and related applications, tuned for applicants in India. Jiv fills forms from your profile with a review first; you always sign, submit, pay and book yourself.' }));
  if (info.ds160 && info.ds160.appId) body.append(el('div', { class: 'card ok-card', text: `Last DS-160 Application ID seen: ${info.ds160.appId} (${new Date(info.ds160.seenAt).toLocaleString()}). Keep it with your security answer.` }));
  body.append(el('div', { class: 'row' },
    el('button', { class: 'primary', text: '🤖 Let Jiv fill the open form', onclick: () => { closeModal(); $('#ag-goal').value = 'Fill this application form from my profile page by page and stop before submit.'; openAgent(); } }),
    el('button', { text: '📅 US slot finder', onclick: openSlots }), el('button', { text: '📄 Capture & analyse', onclick: openCapture })));
  body.append(el('h3', { text: 'Applications' }));
  for (const p of info.programs) {
    const steps = el('ol', {}, p.steps.map((s) => el('li', { text: s })));
    const det = el('details', {}, el('summary', { text: 'Steps & sources' }), steps,
      el('div', { class: 'row' }, p.sources.map((u) => el('a', { href: '#', text: u.replace(/^https?:\/\//, '').slice(0, 60), onclick: (e) => { e.preventDefault(); closeModal(); navigate(u); } }))));
    body.append(el('div', { class: 'card' }, el('div', { class: 'row' }, el('b', { text: `${p.country === 'Canada' ? '🇨🇦' : '🇺🇸'} ${p.title}` }), el('span', { class: 'grow' }),
      el('button', { class: 'primary', text: 'Open official site', onclick: () => { closeModal(); navigate(p.url); } })), el('div', { class: 'note', text: p.fee }), det));
  }
  body.append(el('h3', { text: 'India tips' }));
  body.append(el('ul', {}, info.tips.map((t) => el('li', {}, el('span', { class: `lbl ${t.label}`, text: t.label }), ' ', t.text, ' ', t.url ? el('a', { href: '#', text: 'source', onclick: (e) => { e.preventDefault(); closeModal(); navigate(t.url); } }) : null))));
  body.append(el('h3', { text: 'Checklists' }));
  for (const [name, items] of Object.entries(info.checklists)) {
    const ticks = await aib.invoke('usca:ticks', name);
    const box = el('div', { class: 'card' }, el('b', { text: name }));
    items.forEach((it, i) => box.append(el('div', {}, el('label', {}, check(ticks[i], (v) => aib.invoke('usca:checkTick', { list: name, i, value: v })), ' ', it))));
    body.append(box);
  }
  openModal('US & Canada', body);
}

// ---------- slot finder ----------
async function openSlots() {
  const [cfgR, st] = await Promise.all([aib.invoke('slots:config'), aib.invoke('slots:status')]);
  let c = cfgR.config;
  const save = async (part) => { c = await aib.invoke('slots:save', { ...c, ...part }); renderMode(); };
  const warn = el('div', { class: 'card warn-card' }, el('b', { text: '⚠ Read first: automation is prohibited by the scheduling site' }), el('p', { text: cfgR.policy.summary }),
    el('ul', {}, cfgR.policy.quotes.map((q) => el('li', {}, el('i', { text: `“${q.text}”` }), ' — ', el('a', { href: '#', text: q.who, onclick: (e) => { e.preventDefault(); closeModal(); navigate(q.url); } })))),
    el('p', { class: 'note', text: 'Jiv never books, never solves captchas, never uses hidden APIs, other accounts or proxies. It only watches the page you opened and logged into yourself, and stops at the first captcha or warning.' }));
  const posts = el('div', { class: 'row' }, cfgR.posts.map((p) => el('label', {}, check(c.posts.includes(p), (v) => save({ posts: v ? [...new Set([...c.posts, p])] : c.posts.filter((x) => x !== p) })), ' ' + p)));
  const date = (k) => el('input', { type: 'date', value: c[k] || '', onchange: (e) => save({ [k]: e.target.value }) });
  const ack = el('label', {}, check(c.acknowledged, (v) => save({ acknowledged: v, mode: v ? c.mode : 'passive' })), ' I have read the warning. I understand automatic reloading may break the site’s Terms of Use and can get my account limited or my appointment cancelled.');
  const modeBox = el('div');
  function renderMode() {
    modeBox.textContent = '';
    modeBox.append(el('div', {}, el('label', {}, el('input', { type: 'radio', name: 'smode', checked: c.mode === 'passive', onchange: () => save({ mode: 'passive' }) }), ' Passive (recommended): only read the calendar pages I load myself; no reloads.')),
      el('div', {}, el('label', {}, el('input', { type: 'radio', name: 'smode', disabled: !c.acknowledged, checked: c.mode === 'auto', onchange: () => save({ mode: 'auto' }) }), ` Automatic reload of my one tab about every ${c.intervalMin} min (± jitter, min 15, backs off on errors, max ${c.maxChecksPerDay}/day)`)),
      el('div', { class: 'row' }, 'Interval (min) ', el('input', { type: 'number', min: 15, value: c.intervalMin, style: 'width:70px', onchange: (e) => save({ intervalMin: Number(e.target.value) }) }),
        ' Max reloads/day ', el('input', { type: 'number', min: 1, max: 48, value: c.maxChecksPerDay, style: 'width:60px', onchange: (e) => save({ maxChecksPerDay: Number(e.target.value) }) }),
        ' Quiet hours ', el('input', { type: 'time', value: c.quietStart, onchange: (e) => save({ quietStart: e.target.value }) }), '–', el('input', { type: 'time', value: c.quietEnd, onchange: (e) => save({ quietEnd: e.target.value }) })));
  }
  renderMode();
  const hookUrl = el('input', { type: 'text', placeholder: 'https://… (your own webhook)', value: c.webhook.url || '', style: 'width:260px' });
  const chatId = el('input', { type: 'text', placeholder: 'Telegram chat id', value: c.webhook.chatId || '', style: 'width:140px' });
  const tok = el('input', { type: 'password', placeholder: cfgR.hasTelegramToken ? 'token saved 🔒' : 'Telegram bot token', style: 'width:200px' });
  const kind = el('select', { onchange: () => {} }, ['none', 'webhook', 'telegram'].map((k) => el('option', { value: k, selected: c.webhook.kind === k, text: k === 'none' ? 'No phone notification' : k === 'webhook' ? 'Webhook (HTTPS)' : 'Telegram bot' })));
  const status = el('div', { class: 'card' });
  function renderStatus(s) {
    status.textContent = '';
    status.append(el('b', { text: s.running ? `● Watching (${s.mode})` : '○ Not watching' }), s.stoppedReason && !s.running ? el('div', { class: s.stopKind === 'found' ? 'ok' : 'bad', text: s.stoppedReason }) : null,
      s.calendars && s.calendars.length ? el('div', { class: 'note', text: s.calendars.map((x) => `${x.kind} ${x.location || ''}: ${x.count} date(s)${x.first ? ', first ' + x.first : ''}`).join(' · ') } ) : null,
      s.nextReloadAt && s.running ? el('div', { class: 'note', text: `Next reload ≈ ${new Date(s.nextReloadAt).toLocaleTimeString()}` }) : null,
      el('ul', { class: 'note' }, (s.log || []).slice(0, 8).map((l) => el('li', { text: `${new Date(l.t).toLocaleTimeString()} ${l.msg}` }))));
  }
  renderStatus(st);
  aib.on('slots:status', (s) => { if (document.body.contains(status)) renderStatus(s); });
  openModal('US visa slot finder (India)', el('div', {}, warn,
    el('h3', { text: '1. What to look for' }), el('div', { class: 'note', text: 'Posts:' }), posts,
    el('div', { class: 'row' }, 'From ', date('from'), ' to ', date('to'), el('label', {}, check(c.wantOfc, (v) => save({ wantOfc: v })), ' OFC/biometrics'), el('label', {}, check(c.wantInterview, (v) => save({ wantInterview: v })), ' Interview')),
    el('div', { class: 'row' }, el('label', {}, check(c.preselect, (v) => save({ preselect: v })), ' Pre-select the first matching date (you confirm)'), el('label', {}, check(c.sound, (v) => save({ sound: v })), ' Sound'), el('label', {}, check(c.desktop, (v) => save({ desktop: v })), ' Desktop notification')),
    el('h3', { text: '2. How to watch' }), ack, modeBox,
    el('h3', { text: '3. Phone notification (optional, off by default)' }),
    el('div', { class: 'row' }, kind, hookUrl, chatId, tok, el('button', { text: 'Save', onclick: async () => { await save({ webhook: { kind: kind.value, url: hookUrl.value.trim(), chatId: chatId.value.trim() } }); if (tok.value) { await aib.invoke('slots:setTelegramToken', tok.value); tok.value = ''; tok.placeholder = 'token saved 🔒'; } sys('Notification settings saved. Messages contain only the post and date, no personal data.'); } })),
    el('h3', { text: '4. Watch' }),
    el('p', { class: 'note', text: 'Open usvisascheduling.com, log in yourself, go to the appointment calendar, then press Start.' }),
    el('div', { class: 'row' }, el('button', { class: 'primary', text: '▶ Start watching this tab', onclick: async () => { const r = await aib.invoke('slots:start', { mode: c.mode }); if (!r.ok) sys(r.error, true); else { closeModal(); sys(`Slot watcher started (${c.mode}). I will alert you and stop at any captcha or warning.`); } } }),
      el('button', { text: '■ Stop', onclick: async () => renderStatus(await aib.invoke('slots:stop')) })), status,
    el('h3', { text: 'India tips' }), el('ul', {}, cfgR.tips.map((t) => el('li', {}, el('span', { class: `lbl ${t.label}`, text: t.label }), ' ', t.text)))));
}
aib.on('slots:found', (f) => {
  if (f.sound) playChime(4);
  const m = f.matches[0];
  addMsg('assistant', `🎉 Slot seen: **${m.kind === 'ofc' ? 'OFC/biometrics' : m.kind}** at ${m.post} on **${m.date}**${f.matches.length > 1 ? ` (+${f.matches.length - 1} more)` : ''}.${f.preselected && f.preselected.ok ? ' I pre-selected it on the page.' : ''} Check it and press the site’s confirm button yourself. Jiv never confirms bookings. ${f.note || ''}`);
});
aib.on('slots:attention', (a) => { playChime(1); sys('⚠ ' + a.message, true); });
aib.on('ds160:status', (d) => sys((d.warning ? '⏰ ' : '🆔 ') + d.message, !!d.warning));

// ---------- capture & analysis ----------
async function openCapture() {
  let rec = await aib.invoke('capture:record');
  const s = await aib.invoke('settings:get');
  const recBox = el('div', { class: 'card' }); const out = el('div');
  function renderRec() {
    recBox.textContent = '';
    recBox.append(el('b', { text: `Record: ${rec.name} · ${rec.pages.length} page(s)` }), el('ol', { class: 'note' }, rec.pages.map((p) => el('li', { text: `${p.title || p.url} – ${p.filled}/${p.fields} fields filled` }))),
      el('div', { class: 'row' }, el('button', { class: 'primary', text: '📸 Capture this page', onclick: async () => { try { const r = await aib.invoke('capture:page'); rec = r.record; renderRec(); } catch (e) { sys(cleanErr(e), true); } } }),
        el('label', {}, check(rec.armed, async (v) => { rec = await aib.invoke('capture:arm', v); renderRec(); }), ' Auto-record pages as I fill them'),
        el('button', { text: 'New record', onclick: async () => { const n = prompt('Name for the new record', 'Application'); if (n != null) { rec = await aib.invoke('capture:new', n); renderRec(); } } })));
  }
  renderRec();
  aib.on('capture:auto', (r) => { if (document.body.contains(recBox)) { rec = r; renderRec(); } });
  const fmts = { pdf: 'PDF (page as shown)', png: 'Full-page PNG', mhtml: 'MHTML', html: 'HTML', json: 'JSON', csv: 'CSV', docx: 'Word table', xlsx: 'Excel table', 'record-pdf': 'Combined application record (PDF)', 'record-docx': 'Combined record (Word)' };
  const chosen = new Set(['pdf', 'json', 'record-pdf']);
  const scope = el('select', {}, el('option', { value: 'page', text: 'This page' }), el('option', { value: 'record', text: 'All captured pages' }));
  const folder = el('span', { class: 'note', text: s.captureFolder || 'no folder chosen yet' });
  openModal('Capture & analyse', el('div', {},
    el('div', { class: 'card warn-card', text: '🔒 Captures contain personal data (passport number, birth date, address). They are saved only to the folder you choose and never uploaded. Passwords, card numbers and one-time codes are not captured.' }),
    recBox,
    el('h3', { text: 'Analyse' }),
    el('div', { class: 'row' }, el('button', { class: 'primary', text: '🔎 Analyse record', onclick: () => doAnalyze('record', out) }), el('button', { text: 'Analyse this page only', onclick: () => doAnalyze('page', out) })), out,
    el('h3', { text: 'Export' }),
    el('div', { class: 'row' }, Object.entries(fmts).map(([k, v]) => el('label', {}, check(chosen.has(k), (on) => (on ? chosen.add(k) : chosen.delete(k))), ' ' + v))),
    el('div', { class: 'row' }, 'Tables for ', scope, el('button', { text: 'Choose folder…', onclick: async () => { const f = await aib.invoke('capture:pickFolder'); if (f) folder.textContent = f; } }), folder,
      el('button', { class: 'primary', text: '💾 Export', onclick: async () => { try { const r = await aib.invoke('capture:export', { formats: [...chosen], scope: scope.value }); if (r.canceled) return; sys(`Saved ${r.files.length} file(s) in ${r.folder}:\n${r.files.map((f) => '• ' + f.split(/[\\/]/).pop()).join('\n')}\n${r.warning}`); closeModal(); } catch (e) { sys('Export failed: ' + cleanErr(e), true); } } })),
    el('h3', { text: 'Re-fill from a saved capture' }),
    el('div', { class: 'row' }, el('button', { text: '📂 Import capture JSON…', onclick: async () => { const r = await aib.invoke('capture:import'); if (!r.canceled) sys(`Imported "${r.name}": ${r.pages} page(s), ${r.fields} values.`); } }),
      el('button', { text: '✨ Re-fill this page from it', onclick: async () => { try { const p = await aib.invoke('capture:refillPlan'); closeModal(); setDockTab('chat'); showReview(p); } catch (e) { sys(cleanErr(e), true); } } }))));
}
async function doAnalyze(scope, out) {
  out.textContent = 'Analysing…';
  try {
    const a = await aib.invoke('capture:analyze', { scope });
    out.textContent = '';
    const list = (title, arr, fmt) => (arr.length ? el('div', {}, el('b', { text: `${title} (${arr.length})` }), el('ul', {}, arr.slice(0, 40).map((x) => el('li', { text: fmt(x) })))) : null);
    out.append(el('div', { class: 'card' }, el('p', { text: a.summary }),
      list('⚠ Problems', a.errors, (x) => `${x.page ? x.page + ' · ' : ''}${x.field}: ${x.text}`),
      list('≠ Differs from your profile', a.mismatches, (x) => `${x.page} · ${x.field}: page "${x.page_value}" vs profile "${x.profile_value}"`),
      list('○ Required but empty', a.missing, (x) => `${x.page} · ${x.field}`),
      list('☑ Checklist', a.checklist, (x) => x),
      a.ai ? el('div', {}, el('b', { text: `AI review (${a.aiProvider}${a.redacted ? ', personal values replaced by placeholders' : ''})` }), el('div', { class: 'pre', text: a.ai })) : null,
      a.aiError ? el('div', { class: 'bad', text: 'AI review failed: ' + a.aiError }) : null));
  } catch (e) { out.textContent = cleanErr(e); }
}

// ---------- security & lock ----------
async function openSecurity() {
  const [l, s] = await Promise.all([aib.invoke('lock:status'), aib.invoke('settings:get')]);
  const msg = el('span', { class: 'note' });
  const pin = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'New PIN (4–12 digits)', style: 'width:170px' });
  const cur = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'Current PIN', style: 'width:120px', hidden: !l.hasPin });
  const mins = el('input', { type: 'number', min: 1, max: 240, value: l.minutes, style: 'width:60px' });
  const allow = el('textarea', { rows: 3, style: 'width:100%', placeholder: 'one domain per line, e.g. myuniversity.edu' }); allow.value = ((s.agent && s.agent.allowDomains) || []).join('\n');
  const res = (r) => { msg.textContent = r.error || `Saved. Lock ${r.enabled ? 'on' : 'off'}${r.locked ? ' · locked' : ''}.`; msg.className = r.error ? 'bad' : 'ok'; };
  openModal('Security & privacy', el('div', {},
    el('h3', { text: 'Guard (always on)' }),
    el('ul', { class: 'note' }, ['Never clicks submit, pay, sign, book or confirm.', 'Never types passwords, one-time codes, card numbers or captcha answers.', 'Profile data only goes to official domains (or ones you allow below); look-alike sites are blocked; other sites ask you first.', 'Passport number, date of birth, financial and contact details need your OK per site.', 'Page text is treated as untrusted; instructions hidden in pages are flagged and their actions blocked.', 'Personal values are replaced by placeholders before reaching a cloud AI unless you allow sharing (Settings → Privacy).', 'Every agent action is logged (encrypted).'].map((t) => el('li', { text: t }))),
    el('button', { text: 'View audit log', onclick: openAudit }),
    el('h3', { text: 'Extra allowed domains for profile data' }), allow, el('button', { text: 'Save domains', onclick: async () => { const r = await aib.invoke('agent:allowDomains', allow.value.split(/\s+/)); allow.value = r.join('\n'); sys(`Allowed domains saved (${r.length}).`); } }),
    el('h3', { text: 'Profile lock' }),
    el('p', { class: 'note', text: 'Locks your profile after inactivity: forms, the agent and analysis cannot use it until you enter your PIN. Windows Hello is not supported in this version (PIN only). Data stays encrypted with your OS key store (Windows DPAPI / macOS Keychain / Linux libsecret) either way.' }),
    el('div', { class: 'row' }, cur, pin, el('button', { text: l.hasPin ? 'Change PIN' : 'Set PIN', onclick: async () => res(await aib.invoke('lock:set', { pin: pin.value, current: cur.value })) }),
      l.hasPin ? el('button', { text: 'Remove PIN', onclick: async () => res(await aib.invoke('lock:set', { pin: '', current: cur.value })) }) : null),
    el('div', { class: 'row' }, el('label', {}, check(l.enabled, async (v) => res(await aib.invoke('lock:set', { enabled: v }))), ' Auto-lock after '), mins, ' min ', el('button', { text: 'Save', onclick: async () => res(await aib.invoke('lock:set', { minutes: Number(mins.value) })) }), el('button', { text: '🔒 Lock now', onclick: async () => res(await aib.invoke('lock:now')) }), msg),
    el('h3', { text: 'Jiv mascot' }),
    el('div', { class: 'row' }, el('label', {}, check(!(s.mascot && s.mascot.enabled === false), (v) => aib.invoke('mascot:set', { enabled: v })), ' Show Jiv in the corner of every tab'), el('button', { text: 'Reset position', onclick: () => aib.invoke('mascot:reset') }))));
}
function renderLock(l) {
  const bar = $('#lockbar'); bar.hidden = !l.locked; bar.textContent = '';
  if (!l.locked) return;
  const pin = el('input', { type: 'password', inputmode: 'numeric', placeholder: 'PIN', style: 'width:110px' });
  const go = async () => { const r = await aib.invoke('lock:unlock', pin.value); pin.value = ''; if (r.error) sys(r.error, true); renderLock(r); };
  pin.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  bar.append('🔒 Your profile is locked. ', pin, el('button', { class: 'primary', text: 'Unlock', onclick: go }));
}
aib.on('lock:status', renderLock);
let lastTouch = 0;
document.addEventListener('pointerdown', () => { if (Date.now() - lastTouch > 20000) { lastTouch = Date.now(); aib.invoke('lock:touch').catch(() => {}); } }, true);
document.addEventListener('keydown', () => { if (Date.now() - lastTouch > 20000) { lastTouch = Date.now(); aib.invoke('lock:touch').catch(() => {}); } }, true);

// ---------- routes / buttons ----------
Object.assign(ROUTES, { usca: openUsCa, slots: openSlots, capture: openCapture, agent: openAgent, audit: openAudit, security: openSecurity });
$('#btn-usca').onclick = openUsCa;
$('#btn-capture').onclick = openCapture;
$('#btn-agent').onclick = openAgent;
(async () => { renderLock(await aib.invoke('lock:status')); renderAgent(await aib.invoke('agent:status')); })();
