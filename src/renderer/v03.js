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
    el('button', { text: '🇺🇸 US visa appointment finder', onclick: openSlots }), el('button', { text: '📄 Capture & analyse', onclick: openCapture })));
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
let slotStatusView = null;
aib.on('slots:status', (s) => { if (slotStatusView && document.body.contains(slotStatusView.node)) slotStatusView.render(s); });
aib.on('tabs:update', () => { if (slotStatusView && document.body.contains(slotStatusView.node) && !$('#modal').hidden) slotStatusView.updateTabs(); });

async function openSlots() {
  const [cfgR, initial, initialTabs] = await Promise.all([aib.invoke('slots:config'), aib.invoke('slots:status'), aib.invoke('slots:tabs')]);
  let c = cfgR.config;
  const root = el('div', { class: 'visa-journey' });
  const status = el('div', { class: 'visa-status', role: 'status', 'aria-live': 'polite' });
  const error = el('div', { class: 'visa-error', role: 'alert', hidden: true });
  const tell = (message = '') => { error.textContent = message; error.hidden = !message; };
  const field = (title, input) => el('label', { class: 'visa-field' }, el('span', { text: title }), input);
  const from = el('input', { type: 'date', value: c.from || '' });
  const to = el('input', { type: 'date', value: c.to || '' });
  const posts = cfgR.posts.map((p) => ({ p, input: el('input', { type: 'checkbox', checked: c.posts.includes(p) }) }));
  const ofc = el('input', { type: 'checkbox', checked: c.wantOfc });
  const interview = el('input', { type: 'checkbox', checked: c.wantInterview });
  const plan = c.planning || {};
  const visaTypes = ['B1/B2','F/M/J','H/L/O/P/Q','C/D','Interview waiver'];
  const visaType = el('select', {}, visaTypes.map((v)=>el('option',{value:v,selected:v===(plan.visa||'B1/B2'),text:v})));
  const groupSize = el('input',{type:'number',min:1,max:20,value:plan.groupSize||1});
  const currentInterview = el('input',{type:'date',value:plan.currentInterview||''});
  const maxGap = el('input',{type:'number',min:1,max:60,value:plan.maxGap||14});
  const earlierOnly = el('input',{type:'checkbox',checked:!!plan.earlierOnly});
  let reports = [...(plan.reports||[])];
  const insights = el('div',{class:'visa-insights'});
  const openPublic = async (url) => { await aib.invoke('tabs:new',url); closeModal(); };
  const reportCity = el('select',{},cfgR.posts.map((p)=>el('option',{value:p,text:p})));
  const reportKind = el('select',{},[['ofc','Biometrics / OFC'],['interview','Interview'],['unknown','Unspecified']].map(([value,text])=>el('option',{value,text})));
  const reportSource = el('select',{},['Community tracker','Applicant report','Other public source'].map((x)=>el('option',{value:x,text:x})));
  const reportDate = el('input',{type:'date'});
  const reportSeen = el('input',{type:'datetime-local'});
  const reportMsg = el('p',{class:'note','aria-live':'polite'});
  const reportSave = el('button',{text:'Save public sighting'});
  const reportClear = el('button',{text:'Clear public sightings'});
  const reportForm = el('details',{class:'visa-advanced'},el('summary',{text:'Record a public or community sighting'}),
    el('p',{class:'note',text:'Optional: enter a date you saw on a public tracker or applicant report. Never paste credentials or personal details. This is not live availability.'}),
    el('div',{class:'visa-fields'},field('City',reportCity),field('Appointment type',reportKind),field('Reported appointment date (optional)',reportDate),field('When the source saw it (your local time)',reportSeen),field('Source type',reportSource)),
    el('div',{class:'visa-links'},reportSave,reportClear),reportMsg);
  const sound = el('input', { type: 'checkbox', checked: c.sound });
  const desktop = el('input', { type: 'checkbox', checked: c.desktop });
  const toggle = (input, label) => el('label', { class: 'visa-option' }, input, el('span', { text: label }));
  const phone = el('select', {}, ['none', 'telegram', 'webhook'].map((k) => el('option', { value: k, selected: c.webhook.kind === k, text: { none: 'Off', telegram: 'Telegram', webhook: 'HTTPS webhook' }[k] })));
  const url = el('input', { type: 'url', placeholder: 'https://your-endpoint', value: c.webhook.url || '' });
  const chat = el('input', { type: 'text', placeholder: 'Telegram chat ID', value: c.webhook.chatId || '' });
  const token = el('input', { type: 'password', placeholder: cfgR.hasTelegramToken ? 'Token already saved' : 'Telegram bot token' });
  const phoneFields = el('div', { class: 'visa-fields' }, field('Webhook URL', url), field('Chat ID', chat), field('Bot token', token));
  const syncPhone = () => { phoneFields.hidden = phone.value === 'none'; url.parentElement.hidden = phone.value !== 'webhook'; chat.parentElement.hidden = token.parentElement.hidden = phone.value !== 'telegram'; };
  phone.addEventListener('change', syncPhone); syncPhone();
  const advanced = el('details', { class: 'visa-advanced' }, el('summary', { text: 'Notification preferences' }),
    el('div', { class: 'visa-options' }, toggle(sound, 'Sound'), toggle(desktop, 'Desktop alerts')),
    field('Phone alerts', phone), phoneFields, el('p', { class: 'note', text: 'Alerts include the appointment type, city and date only.' }));
  const start = el('button', { class: 'visa-action primary', text: 'Start watching selected tab' });
  const read = el('button', { class: 'visa-action', text: 'Read calendar now' });
  const focusVisa = el('button', { class: 'visa-action', text: 'Return to visa tab' });
  const openPortal = el('button', { class: 'visa-action', text: 'Open scheduling portal' });
  const selectTab = el('select', { 'aria-label': 'Choose a visa scheduling tab' });
  const tabNote = el('p', { class: 'note', 'aria-live': 'polite' });
  let availableTabs = initialTabs, tabRequest = 0;
  function renderTabs() {
    const previous = Number(selectTab.value);
    const chosen = (last.running && availableTabs.find(t => t.id === last.tabId)) || availableTabs.find(t => t.id === previous) || availableTabs.find(t => t.id === last.tabId) || availableTabs.find(t => t.active) || availableTabs.find(t => !t.sleeping) || availableTabs[0];
    selectTab.replaceChildren(...(availableTabs.length ? availableTabs.map((t,i)=>el('option',{value:t.id,text:`Tab ${i+1} · ${t.host}${t.active?' · active':''}${t.sleeping?' · sleeping':''}${t.verification?' · verification required':''}`})) : [el('option',{value:'',text:'No official scheduling tab open'})]));
    if(chosen) selectTab.value=String(chosen.id);
    const t = availableTabs.find(x=>x.id===Number(selectTab.value));
    tabNote.textContent = t?.verification ? 'Complete verification yourself before starting.' : t?.sleeping ? 'Return to this tab to wake it, then sign in yourself.' : t?.loading ? 'Wait for the portal to finish loading.' : t ? 'Linked to this browser tab. No AI provider or API key needed.' : 'Open the official scheduling portal to connect a tab.';
    selectTab.disabled = busy || last.running || !availableTabs.length;
    start.disabled = busy || last.running || !t || t.sleeping || t.loading || t.verification;
    focusVisa.disabled = busy || !t;
    openPortal.disabled = busy;
    read.disabled = busy || !last.running || !!t?.loading;
  }
  async function updateTabs() {
    const request=++tabRequest;
    try { const list=await aib.invoke('slots:tabs'); if(request===tabRequest) { availableTabs=list; renderTabs(); } } catch { /* tab list may change while window closes */ }
  }
  const stop = el('button', { class: 'visa-action', text: 'Stop' });
  const save = el('button', { class: 'visa-action', text: 'Save preferences' });
  let busy = false; let last = initial;
  function renderInsights(data) {
    insights.textContent = '';
    if (!data) return;
    const ist = (ms) => new Date(ms).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'})+' IST';
    const estimate = (x) => x==null?'Not published': x==='<0.5'?'Under 0.5 month':x+' months';
    const waits = el('div',{class:'visa-waits'},...data.waits.map((r)=>el('div',{class:'visa-wait'},el('b',{text:r.post}),el('strong',{text:estimate(r.estimate)}),r.visitorAverage?el('span',{class:'note',text:'Previous average: '+r.visitorAverage}):null)));
    insights.append(el('h4',{text:'Official wait-time comparison · '+data.plan.visa}),
      el('p',{class:'note',text:'Published '+data.asOf+(data.cached?' · Retrieved from official page':' · Bundled snapshot')+' · '+(data.stale?'Older than 35 days — check the source for an update.':'Monthly estimate, not a real-time slot.')+' Interview-waiver availability is not included.'}),waits,
      el('div',{class:'visa-links'},el('button',{text:'Refresh published estimates',disabled:busy,onclick:()=>act(async()=>{ const r=await aib.invoke('slots:refreshWaitTimes'); renderStatus(r.status); if(!r.ok) throw new Error(r.error); sys('Published visa estimates refreshed.'); })}),el('button',{text:'Official wait-time page ↗',onclick:()=>openPublic(data.source)}),el('button',{text:'Community activity ↗',onclick:()=>openPublic('https://checkvisaslots.com/visa-slots-info/in/')})),
      el('h4',{text:'Your public sightings'}),data.reports.length?el('div',{class:'visa-signal-list'},data.reports.slice(0,8).map((r)=>el('div',{class:'visa-result'},el('strong',{text:r.post+' · '+(r.kind==='ofc'?'OFC':r.kind==='interview'?'Interview':'Unspecified')}),el('span',{text:(r.date||'No date reported')+' · '+r.freshness+' · '+r.ageMin+' min old'}),el('small',{text:r.source+' · '+ist(r.at)+' · Unverified'})))):el('p',{class:'note',text:'No matching public sightings saved. Open the public activity source or add a report below.'}),
      el('h4',{text:'Private calendar history'}),el('p',{class:'note',text:'Dates observed on your calendar, labelled with the visa category you selected. They may no longer be available. Shown for up to 30 days and stored only on this device.'}),
      el('button',{text:'Clear local history',disabled:busy||last.running,onclick:()=>act(async()=>{ renderStatus(await aib.invoke('slots:clearHistory')); sys('Local calendar history cleared.'); })}),
      data.history.length?el('div',{class:'visa-signal-list'},data.history.slice(0,8).map((r)=>el('div',{class:'visa-result'},el('strong',{text:r.date}),el('span',{text:r.post+' · '+r.kind+' · '+ist(r.at)})))):el('p',{class:'note',text:'No matching calendar sightings yet.'}),
      el('h4',{text:'Possible same-city OFC + interview combinations'}),
      el('p',{class:'note',text:'Uses only separately observed dates from the last hour, not public reports. This is a planning aid, not confirmation that both appointments can be booked together. Confirm timing and group capacity on the official portal.'}),
      data.pairs.length?el('div',{class:'visa-signal-list'},data.pairs.map((r)=>el('div',{class:'visa-result'},el('strong',{text:r.post+' · '+r.gap+' day gap'}),el('span',{text:'OFC '+r.ofc+' → Interview '+r.interview}),el('small',{text:(r.daysEarlier>0?r.daysEarlier+' days earlier than existing interview · ':'')+'Older sighting '+r.ageMin+' min ago · Unconfirmed pair'})))):el('p',{class:'note',text:'No recent compatible date pair recorded. Check both calendar stages manually.'}));
    if(data.plan.groupSize>1) insights.append(el('p',{class:'visa-foot',text:'Group of '+data.plan.groupSize+': Jiv cannot infer seats for every applicant from a date alone. Only the official portal can confirm group availability.'}));
  }
  function renderStatus(s) {
    last = s; status.textContent = '';
    const stages = { starting:['Connecting','Wait for the first local read.'],loading:['Page loading','Wait for the website to finish loading.'],logged_out:['Sign-in required','Sign in on the official site yourself, then restart.'],challenge:['Verification required','Complete the verification yourself. Jiv will not bypass it.'],payment:['Payment step may be visible','Check the fee or receipt on the official portal. Jiv never pays for you.'],application:['Application details may be visible','Review your DS-160 and application details yourself.'],confirmation:['Confirmation or summary may be visible','Verify the appointment status yourself; Jiv has not booked anything.'],ofc_step:['Biometrics step may be visible','Choose your city and open the calendar on the portal.'],interview_step:['Interview step may be visible','Choose your city and open the calendar on the portal.'],ofc_calendar:['Biometrics calendar','Visible selectable dates are being checked.'],interview_calendar:['Interview calendar','Visible selectable dates are being checked.'],both_calendars:['OFC and interview calendars','Review both dates and times on the portal.'],no_slots:['No appointments shown','Search again only as permitted by the official site.'],unreadable:['Could not read this page','Availability is unknown. Review the page yourself.'],unknown:['Portal stage unknown','Open the OFC or interview calendar yourself.'],error:['Portal error','Follow the site guidance and try again later.'] };
    const stage = stages[s.stage];
    const headline = s.running ? (s.lastResult === 'no_slots' ? 'No appointments shown' : s.lastResult === 'no_match' ? 'No matching dates yet' : s.lastResult === 'no_calendar' ? 'Open the appointment calendar' : s.lastResult === 'unreadable' ? 'Calendar could not be read' : s.lastResult === 'unverified' ? 'Date needs manual verification' : 'Watching your open page') : s.stopKind === 'found' ? 'Matching date seen' : s.stopKind === 'unverified' ? 'Date needs manual verification' : 'Ready to watch';
    status.append(el('div', { class: 'visa-status-top' }, el('span', { class: 'visa-dot' + (s.running ? ' live' : '') }), el('b', { text: headline })));
    if (stage && (s.running || ['logged_out','challenge','error','unreadable'].includes(s.stage))) status.append(el('p', { class:'visa-stage', text: stage[0]+' — '+stage[1] }));
    if (s.stoppedReason && !s.running) status.append(el('p', { text: s.stoppedReason }));
    if (s.running && s.lastResult === 'no_calendar') status.append(el('p', { text: 'Navigate to the OFC or interview calendar. Jiv only reads dates displayed in this tab.' }));
    if (s.lastResult === 'unverified') status.append(el('p', { text: 'A date is visible, but Jiv cannot verify its city or appointment type. Review it on the official page.' }));
    if (s.lastResult === 'unreadable') status.append(el('p', { text: 'This is not evidence that appointments are unavailable. Check your page manually.' }));
    if (s.lastCheck) status.append(el('div', { class: 'visa-metrics' }, el('span', { text: 'Last read: ' + new Date(s.lastCheck).toLocaleTimeString() }), el('span', { text: (s.checks || 0) + ' page reads' })));
    for (const m of (s.matches || []).slice(0, 5)) status.append(el('div', { class: 'visa-result' }, el('strong', { text: m.date }), el('span', { text: (m.post || 'City unverified') + ' · ' + (m.kind === 'ofc' ? 'Biometrics' : m.kind === 'interview' ? 'Interview' : 'Type unverified') })));
    if (s.webhook && !s.webhook.ok) status.append(el('p', { class: 'visa-error', text: 'Phone notification failed. Check notification settings.' }));
    if (s.calendars?.length) status.append(el('p', { class: 'note', text: s.calendars.map((x) => `${x.location || 'City unknown'}: ${x.count} visible selectable date(s)`).join(' · ') }));
    if (s.log?.length) status.append(el('details', {}, el('summary', { text: 'Recent activity' }), el('ul', {}, s.log.slice(0, 6).map((l) => el('li', { text: new Date(l.t).toLocaleTimeString() + ' ' + l.msg })))));
    renderInsights(s.insights);
    renderTabs(); save.disabled = busy || !!s.running; stop.disabled = busy || !s.running; reportSave.disabled = reportClear.disabled = busy || !!s.running;
  }
  slotStatusView = { node: status, render: renderStatus, updateTabs };
  selectTab.onchange = renderTabs;
  async function persist() {
    const selected = posts.filter((x) => x.input.checked).map((x) => x.p);
    if (!selected.length) throw new Error('Choose at least one city.');
    if (!ofc.checked && !interview.checked) throw new Error('Choose biometrics or interview.');
    if (from.value && to.value && from.value > to.value) throw new Error('The start date must be on or before the end date.');
    if (earlierOnly.checked && !currentInterview.value) throw new Error('Enter your existing interview date before filtering earlier dates.');
    if (phone.value === 'webhook' && !/^https:\/\//i.test(url.value.trim())) throw new Error('Enter a valid HTTPS webhook URL.');
    if (phone.value === 'telegram' && (!chat.value.trim() || (!token.value.trim() && !cfgR.hasTelegramToken))) throw new Error('Enter your Telegram chat ID and bot token.');
    c = await aib.invoke('slots:save', { mode: 'passive', acknowledged: false, posts: selected, from: from.value, to: to.value, wantOfc: ofc.checked, wantInterview: interview.checked, planning:{visa:visaType.value,groupSize:Number(groupSize.value),currentInterview:currentInterview.value,earlierOnly:earlierOnly.checked,maxGap:Number(maxGap.value),reports}, preselect: false, sound: sound.checked, desktop: desktop.checked, webhook: { kind: phone.value, url: url.value.trim(), chatId: chat.value.trim() } });
    if (token.value.trim() && phone.value === 'telegram') { await aib.invoke('slots:setTelegramToken', token.value.trim()); token.value = ''; cfgR.hasTelegramToken = true; token.placeholder = 'Token already saved'; }
  }
  async function act(fn) { if (busy) return; busy = true; tell(); renderStatus(last); try { await fn(); } catch (e) { tell(cleanErr(e)); } finally { busy = false; renderStatus(last); } }
  save.onclick = () => act(async () => { await persist(); renderStatus(await aib.invoke('slots:status')); sys('Visa preferences saved.'); });
  reportSave.onclick = () => act(async () => {
    const at = new Date(reportSeen.value).getTime();
    if(!Number.isFinite(at)||at>Date.now()||Date.now()-at>30*86400000) throw new Error('Enter the source observation time, within the past 30 days and not in the future.');
    reports = [{ post:reportCity.value, visa:visaType.value, kind:reportKind.value, source:reportSource.value, date:reportDate.value, at },...reports];
    try { await persist(); reports=[...(c.planning?.reports||[])]; reportMsg.textContent='Sighting saved locally as unverified.'; renderStatus(await aib.invoke('slots:status')); }
    catch(e) { reports.shift(); throw e; }
  });
  reportClear.onclick = () => act(async () => {
    const previous = reports; reports=[];
    try { await persist(); reportMsg.textContent='Public sightings cleared.'; renderStatus(await aib.invoke('slots:status')); }
    catch(e) { reports=previous; throw e; }
  });
  start.onclick = () => act(async () => { const tabId=Number(selectTab.value); if(!tabId) throw new Error('Choose an official scheduling tab.'); await persist(); const r = await aib.invoke('slots:start', { mode: 'passive', tabId }); if (!r.ok) throw new Error(r.error); renderStatus(r.status); sys('Jiv is reading the selected calendar locally. Return to the visa tab to navigate, or use Read calendar now.'); });
  read.onclick = () => act(async () => { const r=await aib.invoke('slots:read'); renderStatus(r.status); if(!r.ok) throw new Error(r.error); });
  focusVisa.onclick = () => act(async () => { const r=await aib.invoke('slots:focus',Number(selectTab.value)); if(!r.ok) throw new Error(r.error); closeModal(); });
  openPortal.onclick = () => act(async () => { await aib.invoke('slots:open'); closeModal(); });
  stop.onclick = () => act(async () => renderStatus(await aib.invoke('slots:stop')));
  const step = (n, title, ...body) => el('section', { class: 'visa-step' }, el('div', { class: 'visa-step-head' }, el('span', { class: 'visa-num', text: n }), el('h3', { text: title })), ...body);
  root.append(el('div', { class: 'visa-hero' }, el('div', { class: 'visa-eyebrow', text: 'UNITED STATES · INDIA' }), el('h2', { text: 'Your US visa journey' }), el('p', { text: 'Prepare your application, then find a date that works for you.' })),
    step('1', 'Prepare your application', el('p', { text: 'Complete and submit DS-160, sign in to the scheduling portal, pay the applicable fee and open your appointment calendar.' }),
      el('div', { class: 'visa-links' }, el('button', { text: 'Open DS-160 ↗', onclick: () => openPublic('https://ceac.state.gov/genniv/') }), el('button', { text: 'Open visa scheduling ↗', onclick: () => openPortal.click() }))),
    step('2', 'Choose your preferences', el('div',{class:'visa-fields'},field('Visa category',visaType),field('Applicants in group',groupSize),field('Existing interview date (optional)',currentInterview),field('Preferred maximum OFC/interview gap (days)',maxGap)),toggle(earlierOnly,'Only alert for interviews earlier than existing date'),el('div', { class: 'visa-options' }, ...posts.map((x) => toggle(x.input, x.p))),
      el('div', { class: 'visa-fields' }, field('Earliest date (optional)', from), field('Latest date (optional)', to)),
      el('div', { class: 'visa-options' }, toggle(ofc, 'OFC / Biometrics'), toggle(interview, 'Consular interview')), advanced, save),
    step('3', 'Connected visa calendar', el('p', { text: 'Sign in and open the calendar yourself. The local finder keeps reading only the linked tab while you browse elsewhere, without AI or automatic website requests.' }), field('Linked scheduling tab', selectTab), tabNote, el('div',{class:'visa-links'},openPortal,focusVisa), status,
      el('div', { class: 'visa-links' }, start, read, stop)), error,
    step('4','Compare dates and sightings',el('p',{text:'Compare published estimates across your selected cities, record public sightings or review dates observed on your own calendar. Save preferences to update this view.'}),insights,reportForm),
    el('p', { class: 'visa-foot', text: 'The scheduling site restricts automated access. Jiv does not bypass verification, refresh the official site automatically, reserve a slot or guarantee one. Confirm dates and times yourself.' }));
  renderStatus(initial);
  openModal('US visa appointment finder', root);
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
