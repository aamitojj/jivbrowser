'use strict';
/* global aib */
// Browser chrome UI. Everything from pages/AI is inserted as text (never innerHTML).
const $ = (s) => document.querySelector(s);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
const state = { tabs: [], history: [], settings: null, presets: [], lastPlan: null, busy: false };

// ---------- rich text (safe) ----------
function richText(text) {
  const frag = document.createDocumentFragment();
  const re = /(\*\*[^*]+\*\*|https?:\/\/[^\s)<>"']+)/g;
  let last = 0; let m;
  const s = String(text || '');
  while ((m = re.exec(s))) {
    frag.append(s.slice(last, m.index));
    if (m[0].startsWith('**')) frag.append(el('b', { text: m[0].slice(2, -2) }));
    else { const u = m[0].replace(/[.,;:]+$/, ''); frag.append(el('a', { href: '#', onclick: (e) => { e.preventDefault(); navigate(u); } , text: u })); frag.append(m[0].slice(u.length)); }
    last = m.index + m[0].length;
  }
  frag.append(s.slice(last));
  return frag;
}
function addMsg(role, text, opts = {}) {
  const m = el('div', { class: `msg ${role}${opts.warn ? ' warn' : ''}` }, richText(text));
  if (opts.actions && opts.actions.length) m.append(el('div', { class: 'actions' }, opts.actions));
  $('#messages').append(m); $('#messages').scrollTop = 1e9;
  return m;
}
const sys = (t, warn) => addMsg('system', t, { warn });

// ---------- layout ----------
function reportViewport() {
  const r = $('#viewport').getBoundingClientRect();
  aib.viewport({ x: r.left, y: r.top, width: r.width, height: r.height });
}
new ResizeObserver(reportViewport).observe($('#viewport'));
window.addEventListener('resize', reportViewport);
(() => {
  const dock = $('#dock'); let startY = 0; let startH = 0;
  const mv = (e) => { dock.style.height = Math.max(120, Math.min(window.innerHeight - 160, startH + (startY - e.clientY))) + 'px'; reportViewport(); };
  $('#resizer').addEventListener('mousedown', (e) => { startY = e.clientY; startH = dock.offsetHeight; document.addEventListener('mousemove', mv); document.addEventListener('mouseup', () => document.removeEventListener('mousemove', mv), { once: true }); });
  $('#btn-collapse').onclick = () => { dock.classList.toggle('collapsed'); setTimeout(reportViewport, 0); };
})();

// ---------- tabs ----------
function renderTabs(list) {
  state.tabs = list;
  const box = $('#tabs'); box.textContent = '';
  for (const t of list) {
    box.append(el('div', { class: 'tab' + (t.active ? ' active' : ''), title: t.url, onclick: () => aib.invoke('tabs:activate', t.id) },
      el('span', { class: 't', text: (t.loading ? '⟳ ' : '') + (t.title || t.url || 'New tab') }),
      el('button', { class: 'x', title: 'Close', onclick: (e) => { e.stopPropagation(); aib.invoke('tabs:close', t.id); }, text: '✕' })));
  }
  const a = list.find((t) => t.active);
  if (a) {
    if (document.activeElement !== $('#address')) $('#address').value = a.url === 'about:blank' ? '' : a.url;
    $('#back').disabled = !a.canBack; $('#fwd').disabled = !a.canForward;
    const lvl = a.domain ? a.domain.level : 'none';
    const b = $('#badge'); b.className = 'badge ' + lvl; b.title = (a.domain && a.domain.message) || 'No domain information';
    $('#blank').style.display = a.url && a.url !== 'about:blank' ? 'none' : 'flex';
  }
}
function navigate(url) { aib.invoke('tabs:navigate', url); }
$('#address').addEventListener('keydown', (e) => { if (e.key === 'Enter') { navigate(e.target.value); e.target.blur(); } });
$('#back').onclick = () => aib.invoke('tabs:back');
$('#fwd').onclick = () => aib.invoke('tabs:forward');
$('#reload').onclick = () => aib.invoke('tabs:reload');
$('#newtab').onclick = () => aib.invoke('tabs:new', 'about:blank');
aib.on('tabs:update', renderTabs);

// ---------- modal ----------
function openModal(title, body) {
  $('#modal-title').textContent = title; const b = $('#modal-body'); b.textContent = ''; b.append(body);
  $('#modal').hidden = false; aib.invoke('overlay:set', true);
}
function closeModal() { $('#modal').hidden = true; aib.invoke('overlay:set', false); refreshProviders(); }
$('#modal-close').onclick = closeModal;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

// ---------- providers ----------
async function refreshProviders() {
  state.settings = await aib.invoke('settings:get');
  const sel = $('#provider-select'); sel.textContent = '';
  sel.append(el('option', { value: '', text: 'No AI (built-in matching only)' }));
  for (const p of state.settings.providers) sel.append(el('option', { value: p.id, selected: p.id === state.settings.activeProviderId, text: `${p.name}${p.model ? ' · ' + p.model : ''}` }));
  const act = state.settings.providers.find((p) => p.id === state.settings.activeProviderId);
  $('#ai-status').textContent = act ? `AI: ${act.presetId && state.presets.find((x) => x.id === act.presetId)?.local ? 'local' : (act.type === 'mock' ? 'mock' : 'cloud')}` : 'AI: none';
  $('#ai-status').classList.toggle('on', !!act);
}
$('#provider-select').onchange = async (e) => { await aib.invoke('providers:setActive', e.target.value || null); refreshProviders(); };

function providerForm(existing, prefill) {
  const p = { ...(prefill || {}), ...(existing || {}) };
  const presetSel = el('select', {}, state.presets.map((x) => el('option', { value: x.id, selected: x.id === (p.presetId || 'ollama'), text: x.name })));
  const name = el('input', { value: p.name || '' }); const baseUrl = el('input', { value: p.baseUrl || '', class: 'grow' });
  const model = el('input', { value: p.model || '', list: 'models-dl', placeholder: 'model id (click Load models)' });
  const dl = el('datalist', { id: 'models-dl' }, (p.models || []).map((m) => el('option', { value: m })));
  const key = el('input', { type: 'password', placeholder: p.hasKey ? '•••••• saved (leave blank to keep)' : 'API key (stored encrypted on this PC)', autocomplete: 'off' });
  const deployment = el('input', { value: p.deployment || '', placeholder: 'Azure deployment name' });
  const apiVersion = el('input', { value: p.apiVersion || '', placeholder: 'Azure api-version' });
  const jsonMode = el('input', { type: 'checkbox', checked: !!p.jsonMode });
  const status = el('span', { class: 'note' });
  const azureRow = el('div', { class: 'row' }, 'Deployment', deployment, 'API version', apiVersion);
  const applyPreset = (force) => {
    const pr = state.presets.find((x) => x.id === presetSel.value); if (!pr) return;
    if (force || !name.value) name.value = pr.name; if (force || !baseUrl.value) baseUrl.value = pr.baseUrl;
    if (force) { jsonMode.checked = !!pr.jsonMode; apiVersion.value = pr.apiVersion || ''; }
    azureRow.style.display = pr.type === 'azure' ? '' : 'none';
    key.disabled = pr.type === 'mock';
  };
  presetSel.onchange = () => applyPreset(true); applyPreset(!existing && !prefill);
  const collect = () => { const pr = state.presets.find((x) => x.id === presetSel.value); return { id: p.id, presetId: pr.id, type: pr.type, name: name.value, baseUrl: baseUrl.value, model: model.value, deployment: deployment.value, apiVersion: apiVersion.value, jsonMode: jsonMode.checked }; };
  const loadBtn = el('button', { text: 'Load models', onclick: async () => {
    status.textContent = 'Loading models…';
    try { const ms = await aib.invoke('providers:listModels', { provider: collect(), apiKey: key.value || '__keep__' }); dl.textContent = ''; ms.forEach((m) => dl.append(el('option', { value: m }))); if (!model.value && ms[0]) model.value = ms[0]; status.textContent = `${ms.length} models found`; } catch (e) { status.textContent = 'Failed: ' + cleanErr(e); }
  } });
  const save = el('button', { class: 'primary', text: 'Save provider', onclick: async () => {
    try { await aib.invoke('providers:save', { provider: collect(), apiKey: key.value ? key.value : '__keep__' }); await refreshProviders(); openSettings(); } catch (e) { status.textContent = 'Error: ' + cleanErr(e); }
  } });
  return el('div', { class: 'card' },
    el('div', { class: 'row' }, 'Type', presetSel, 'Name', name),
    el('div', { class: 'row', style: 'margin-top:6px' }, 'Base URL', baseUrl),
    el('div', { class: 'row', style: 'margin-top:6px' }, 'Model', model, dl, loadBtn, 'API key', key),
    azureRow,
    el('div', { class: 'row', style: 'margin-top:6px' }, el('label', {}, jsonMode, ' Ask for JSON output (if the API supports it)'), el('span', { class: 'grow' }), status, save));
}
const cleanErr = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

async function openSettings() {
  await refreshProviders();
  const s = state.settings;
  const list = el('div');
  if (!s.providers.length) list.append(el('p', { class: 'note', text: 'No AI connected yet. Click "Detect AI on this PC" or add one below.' }));
  for (const p of s.providers) {
    const res = el('span', { class: 'note' });
    list.append(el('div', { class: 'card row' },
      el('input', { type: 'radio', name: 'active', checked: p.id === s.activeProviderId, onchange: async () => { await aib.invoke('providers:setActive', p.id); refreshProviders(); } }),
      el('b', { text: p.name }), el('span', { class: 'muted', text: `${p.type} · ${p.baseUrl || '-'} · ${p.model || 'no model'}${p.hasKey ? ' · key saved 🔒' : ''}` }), el('span', { class: 'grow' }), res,
      el('button', { text: 'Test', onclick: async () => { res.textContent = 'Testing…'; try { const r = await aib.invoke('providers:test', p.id); res.textContent = `OK in ${r.ms} ms: "${r.reply}"`; res.className = 'ok'; } catch (e) { res.textContent = cleanErr(e); res.className = 'bad'; } } }),
      el('button', { text: 'Edit', onclick: () => { formBox.textContent = ''; formBox.append(providerForm(p)); } }),
      el('button', { class: 'danger', text: 'Remove', onclick: async () => { await aib.invoke('providers:delete', p.id); openSettings(); } })));
  }
  const formBox = el('div');
  const detBox = el('div');
  const detBtn = el('button', { class: 'primary', text: '🔍 Detect AI on this PC', onclick: () => runDetect(detBox) });
  const share = el('input', { type: 'checkbox', checked: s.shareProfileWithCloud, onchange: (e) => aib.invoke('settings:save', { shareProfileWithCloud: e.target.checked }) });
  const research = el('input', { type: 'checkbox', checked: s.startupResearch.enabled, onchange: (e) => aib.invoke('settings:save', { startupResearch: { ...s.startupResearch, asked: true, enabled: e.target.checked } }) });
  const detect = el('input', { type: 'checkbox', checked: s.startupDetect, onchange: (e) => aib.invoke('settings:save', { startupDetect: e.target.checked }) });
  const autoscan = el('input', { type: 'checkbox', checked: s.autoScanOnNavigate, onchange: (e) => aib.invoke('settings:save', { autoScanOnNavigate: e.target.checked }) });
  const kbStats = await aib.invoke('kb:stats');
  openModal('Settings', el('div', {},
    el('h3', { text: 'AI providers' }), el('div', { class: 'row' }, detBtn, el('button', { text: '+ Add provider', onclick: () => { formBox.textContent = ''; formBox.append(providerForm(null)); } })),
    detBox, list, formBox,
    el('h3', { text: 'Privacy' }),
    el('label', {}, share, ' Send my profile values (passport no., DOB, phone…) to CLOUD AI providers. Off = the AI only sees field labels and chooses profile keys; the app inserts the real values locally. Local AIs always get values.'),
    el('h3', { text: 'On launch' }),
    el('div', {}, el('label', {}, detect, ' Detect local AI servers when the app opens')),
    el('div', {}, el('label', {}, research, ' Check official visa pages for updates when the app opens (read-only, at most once a day)'), ' ', el('button', { text: 'Check now', onclick: () => { closeModal(); runResearch(); } })),
    el('div', {}, el('label', {}, autoscan, ' Tell me when a page with a form loads')),
    el('h3', { text: 'About' }),
    el('p', { class: 'note', text: `Version ${s.version} · Key/profile encryption: ${s.encryptionMode === 'os' ? 'Windows DPAPI / OS keychain (safeStorage)' : 'FALLBACK (OS encryption unavailable, key stored next to data: weaker)'} · Knowledge base: ${kbStats.countries} countries, ${kbStats.documents} document rows, ${kbStats.guides} form guides (built ${kbStats.builtAt})` }),
  ));
}
$('#btn-settings').onclick = openSettings;

async function runDetect(box, silent) {
  if (box) box.textContent = 'Scanning ports 11434, 1234, 1337, 4891, 8080, 8000, 5001, 5000 and installed programs…';
  const d = await aib.invoke('detect:run');
  if (box) { box.textContent = ''; box.append(detectView(d)); }
  return d;
}
function detectView(d) {
  const wrap = el('div', { class: 'card' });
  if (!d.found.length) { wrap.append(el('p', { text: 'No local AI found. Install Ollama (ollama.com) or LM Studio (lmstudio.ai), start it, then detect again. You can also add a cloud API key.' })); return wrap; }
  for (const f of d.found) {
    wrap.append(el('div', { class: 'row', style: 'margin:4px 0' },
      el('b', { text: f.name }), el('span', { class: f.running ? 'ok' : 'muted', text: f.running ? `running at ${f.baseUrl} · ${f.models.length} model(s)` : 'installed, not running' }),
      el('span', { class: 'note grow', text: f.running ? f.models.slice(0, 6).join(', ') : (f.hint || (f.evidence || []).join('; ')) }),
      f.running && el('button', { class: 'primary', text: 'Use this', onclick: async () => {
        const pr = state.presets.find((x) => x.id === f.presetId) || state.presets.find((x) => x.id === 'custom');
        const prov = { presetId: pr.id, type: f.type || pr.type, name: f.name, baseUrl: f.baseUrl, model: f.models[0] || '' };
        const saved = await aib.invoke('providers:save', { provider: prov, apiKey: null }); await aib.invoke('providers:setActive', saved.id); await refreshProviders();
        sys(`Connected to ${f.name}${prov.model ? ' using ' + prov.model : ''}.`); if (!$('#modal').hidden) openSettings();
      } })));
  }
  return wrap;
}

// ---------- profile ----------
async function openProfile() {
  const [groups, profile] = await Promise.all([aib.invoke('profile:schema'), aib.invoke('profile:get')]);
  const inputs = {};
  const body = el('div', {}, el('p', { class: 'note', text: 'Fill this once. It is stored encrypted on this PC only and used to fill forms. Dates: pick from the calendar. Enter names exactly as in your passport.' }));
  for (const g of groups) {
    const grid = el('div', { class: 'grid' });
    for (const [key, label, t] of g.fields) {
      let inp;
      if (Array.isArray(t)) inp = el('select', {}, el('option', { value: '', text: '-' }), t.map((o) => el('option', { value: o, selected: profile[key] === o, text: o })));
      else inp = el('input', { type: t === 'date' ? 'date' : 'text', value: profile[key] || '' });
      inputs[key] = inp; grid.append(el('label', {}, label, inp));
    }
    body.append(el('h3', { text: g.title }), grid);
  }
  const status = el('span', { class: 'note' });
  body.append(el('div', { class: 'row', style: 'margin-top:12px' },
    el('button', { class: 'primary', text: 'Save profile', onclick: async () => { const p = {}; for (const [k, i] of Object.entries(inputs)) if (i.value.trim()) p[k] = i.value.trim(); await aib.invoke('profile:save', p); status.textContent = 'Saved (encrypted).'; } }),
    el('button', { class: 'danger', text: 'Delete my profile', onclick: async () => { if (confirm('Delete your saved profile from this PC?')) { await aib.invoke('profile:delete'); closeModal(); sys('Profile deleted.'); } } }), status));
  openModal('My profile', body);
}
$('#btn-profile').onclick = openProfile;

// ---------- portals ----------
$('#btn-guides').onclick = async () => {
  const guides = await aib.invoke('kb:guides');
  const body = el('div', {}, el('p', { class: 'note', text: 'Official portals from the bundled research. Look-alike sites charge extra and may steal data.' }));
  for (const g of guides) {
    body.append(el('div', { class: 'card' }, el('b', { text: g.title }), el('div', { class: 'note', text: (g.overview || '').slice(0, 300) }),
      el('div', { class: 'row', style: 'margin-top:6px' }, g.sources.slice(0, 5).map((s) => el('button', { text: s.label.slice(0, 50), title: s.url, onclick: () => { closeModal(); navigate(s.url); } })))));
  }
  openModal('Official visa portals', body);
};

// ---------- fill flow ----------
async function startFill(instruction, mode) {
  if (state.busy) return; state.busy = true;
  const thinking = sys(mode === 'quick' ? 'Matching fields with your profile…' : 'Reading the form and asking the AI to map fields…');
  try {
    const r = await aib.invoke('agent:plan', { instruction, mode });
    thinking.remove();
    showReview(r);
  } catch (e) { thinking.remove(); sys('Could not plan: ' + cleanErr(e) + (mode === 'quick' ? '' : ' · Falling back to built-in matching.'), true); if (mode !== 'quick') { state.busy = false; return startFill(instruction, 'quick'); } } finally { state.busy = false; }
}
$('#btn-fill').onclick = () => startFill();

function showReview(r) {
  state.lastPlan = r;
  const box = $('#review'); box.textContent = ''; box.hidden = false;
  const head = el('div', { class: 'rev-bar' }, el('b', { text: `Review ${r.plan.length} proposed value(s)` }), el('span', { class: 'note', text: `${r.provider}${r.usedAI ? '' : ' (no AI used)'} · ${r.page.title || r.page.url}` }));
  box.append(head);
  for (const w of r.warnings || []) box.append(el('div', { class: 'warnbox', text: '⚠ ' + w }));
  if (r.page.hasCaptcha) box.append(el('div', { class: 'warnbox', text: '⚠ This page has a CAPTCHA. Solve it yourself; the assistant will not touch it.' }));
  if (r.notes) box.append(el('div', { class: 'note', text: '💡 ' + r.notes }));
  const rows = [];
  const tbl = el('table', {}, el('tr', {}, el('th', { text: '✓' }), el('th', { text: 'Field' }), el('th', { text: 'Value' }), el('th', { text: 'Conf.' }), el('th', { text: 'Why' })));
  for (const p of r.plan) {
    const cb = el('input', { type: 'checkbox', checked: (p.confidence ?? 1) >= 0.5 });
    let val;
    if (p.options && p.options.length) val = el('select', {}, p.options.map((o) => el('option', { value: o.value, selected: o.value === p.value || o.label === p.value, text: o.label || o.value })));
    else val = el('input', { type: 'text', value: p.value });
    const c = p.confidence ?? 1; const cl = c >= 0.75 ? 'hi' : c >= 0.5 ? 'mid' : 'lo';
    const lab = el('a', { href: '#', text: p.label || p.fid, onclick: (e) => { e.preventDefault(); aib.invoke('agent:focus', p.fid); } });
    tbl.append(el('tr', {}, el('td', {}, cb), el('td', {}, lab), el('td', {}, val), el('td', {}, el('span', { class: 'conf ' + cl, text: Math.round(c * 100) + '%' })), el('td', { class: 'note', text: `${p.source}${p.profileKey || p.key ? ' · ' + (p.profileKey || p.key) : ''}${p.reason ? ' · ' + p.reason : ''}` })));
    rows.push({ p, cb, val });
  }
  box.append(tbl);
  if (r.questions && r.questions.length) box.append(el('div', { class: 'note' }, el('b', { text: 'The AI needs your input: ' }), r.questions.map((q) => q.question).join(' · ')));
  const unf = (r.unfilled || []).filter((u) => !u.blocked);
  if (unf.length) box.append(el('div', { class: 'note', text: `Not filled (${unf.length}): ${unf.map((u) => u.label || u.fid).slice(0, 15).join(', ')}` }));
  const blocked = (r.unfilled || []).filter((u) => u.blocked);
  if (blocked.length) box.append(el('div', { class: 'note', text: `🔒 You must fill these yourself: ${blocked.map((u) => `${u.label || u.fid} (${u.blocked})`).join(', ')}` }));
  const bar = el('div', { class: 'rev-bar' },
    el('button', { class: 'primary', text: 'Fill selected', onclick: async () => {
      const items = rows.filter((x) => x.cb.checked).map((x) => ({ ...x.p, value: x.val.value, confidence: x.p.confidence }));
      const res = await aib.invoke('agent:fill', items);
      const ok = res.results.filter((x) => x.ok).length; const bad = res.results.filter((x) => !x.ok);
      box.hidden = true;
      const acts = r.page.navButtons.slice(0, 2).map((b) => el('button', { text: `Go: ${b.text}`, onclick: () => clickNav(b.bid) }));
      addMsg('assistant', `Filled ${ok} field(s) (green = filled, amber = please double-check${bad.length ? ', red = failed' : ''}).${bad.length ? `\nCould not fill: ${bad.map((b) => b.fid + ' (' + b.error + ')').join(', ')}` : ''}${res.rejected.length ? `\nRejected by safety checks: ${res.rejected.map((x) => x.reason).join('; ')}` : ''}\n\nPlease review every value on the page.${r.page.finalButtons.length ? ` When you are sure, click "${r.page.finalButtons[0]}" yourself. I never submit or pay.` : ''}`, { actions: acts });
    } }),
    el('button', { text: 'Select all', onclick: () => rows.forEach((x) => { x.cb.checked = true; }) }),
    el('button', { text: 'Clear highlights', onclick: () => aib.invoke('agent:clear') }),
    el('button', { text: 'Close', onclick: () => { box.hidden = true; } }));
  box.append(bar);
}

async function clickNav(bid) {
  const r = await aib.invoke('agent:click', { bid, confirmed: false });
  if (r.needsConfirm) {
    if (!confirm(`Click "${r.text}" on the page?`)) return;
    const r2 = await aib.invoke('agent:click', { bid, confirmed: true });
    if (!r2.ok) sys(r2.error || 'Click failed', true);
  } else if (!r.ok) sys(r.error, true);
}

// ---------- chat ----------
async function sendChat(text) {
  text = String(text || '').trim(); if (!text) return;
  if (text === '__fill') return startFill();
  addMsg('user', text); state.history.push({ role: 'user', content: text });
  $('#input').value = '';
  const wait = addMsg('assistant', '…');
  try {
    const r = await aib.invoke('chat:send', { text, history: state.history.slice(0, -1) });
    wait.remove();
    const acts = (r.actions || []).map((a) => {
      if (a.type === 'fill_form') return el('button', { class: 'primary', text: '✨ Fill this form', onclick: () => startFill(text) });
      if (a.type === 'scan') return el('button', { text: 'Scan page', onclick: () => startFill(text) });
      if (a.type === 'navigate') return el('button', { text: `Open ${a.url.slice(0, 60)}`, onclick: () => navigate(a.url) });
      if (a.type === 'click') return el('button', { text: `Click button ${a.bid}`, onclick: () => clickNav(a.bid) });
      return null;
    }).filter(Boolean);
    addMsg('assistant', r.text || '(empty reply)', { actions: acts });
    if (r.warning) sys(r.warning, true);
    state.history.push({ role: 'assistant', content: r.text || '' });
  } catch (e) { wait.remove(); sys('AI error: ' + cleanErr(e), true); }
}
$('#send').onclick = () => sendChat($('#input').value);
$('#input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(e.target.value); } });
document.querySelectorAll('#quick button').forEach((b) => { b.onclick = () => sendChat(b.dataset.q); });

// ---------- events ----------
aib.on('notice', (n) => sys(n.text, n.level === 'warn'));
aib.on('page:loaded', async (p) => {
  $('#page-info').textContent = p.title || p.url;
  if (p.domain && p.domain.level === 'danger') sys('⛔ ' + p.domain.message, true);
  else if (p.domain && p.domain.level === 'warn') sys('⚠ ' + p.domain.message, true);
  if (!state.settings || !state.settings.autoScanOnNavigate || !/^https?:|^file:/.test(p.url)) return;
  try {
    const s = await aib.invoke('agent:scan');
    if (s.fields >= 3) sys(`This page has a form with ${s.fields} fields${s.guide ? ` (${s.guide} guide available)` : ''}. Click ✨ Fill form or ask me about it.${s.hasCaptcha ? ' It has a CAPTCHA, which you must solve yourself.' : ''}`);
  } catch { /* ignore */ }
});
aib.on('detect:done', (d) => {
  const running = d.found.filter((f) => f.running);
  if (!running.length) return;
  const configured = new Set((state.settings?.providers || []).map((p) => p.baseUrl));
  const fresh = running.filter((f) => !configured.has(f.baseUrl));
  if (fresh.length) addMsg('assistant', `I found AI running on this PC: ${fresh.map((f) => `${f.name} (${f.models.length} models)`).join(', ')}.`, { actions: [detectView({ found: fresh })] });
});
aib.on('research:progress', (p) => { $('#page-info').textContent = p.text; });
aib.on('research:done', (r) => {
  const ch = r.results.filter((x) => x.status === 'changed'); const err = r.results.filter((x) => x.status === 'error'); const base = r.results.filter((x) => x.status === 'new-baseline');
  let t = `Update check of ${r.results.length} official page(s): ${ch.length} changed, ${base.length} saved as baseline, ${r.results.length - ch.length - err.length - base.length} unchanged, ${err.length} unreachable.`;
  for (const c of ch) t += `\n\n**${c.guide}: ${c.label}** ${c.url}\n${c.summary || (c.added || []).slice(0, 5).map((l) => '+ ' + l).join('\n')}`;
  addMsg('assistant', t); $('#page-info').textContent = '';
});
async function runResearch() { try { await aib.invoke('research:run'); } catch (e) { sys('Update check failed: ' + cleanErr(e), true); } }
aib.on('startup', (s) => {
  addMsg('assistant', `Welcome! I can read the page you are on, fill visa forms from your saved profile and answer questions using a built-in knowledge base (${s.kb.countries} countries, ${s.kb.guides} form guides). I will never click a final Submit or Pay button, and I don't solve CAPTCHAs.`);
  if (s.encryptionMode !== 'os') sys('Note: OS encryption is unavailable, so keys and profile use a weaker fallback encryption.', true);
  if (s.profileEmpty) addMsg('assistant', 'Start by filling your profile once (it stays encrypted on this PC).', { actions: [el('button', { class: 'primary', text: '👤 Fill my profile', onclick: openProfile })] });
  if (s.needsResearchConsent) {
    addMsg('assistant', 'Should I check the official visa websites for changes (fees, requirements) each time you open the browser? This only downloads public pages (at most once a day) and nothing about you is sent.', { actions: [
      el('button', { class: 'primary', text: 'Yes, check on launch', onclick: async (e) => { e.target.parentElement.remove(); await aib.invoke('settings:save', { startupResearch: { asked: true, enabled: true, guides: [] } }); runResearch(); } }),
      el('button', { text: 'No thanks', onclick: async (e) => { e.target.parentElement.remove(); await aib.invoke('settings:save', { startupResearch: { asked: true, enabled: false, guides: [] } }); } })] });
  }
  if (!s.hasProvider) addMsg('assistant', 'No AI is connected yet. I am scanning this PC for local AI. You can also add an API key in Settings.', { actions: [el('button', { text: '⚙ Open Settings', onclick: openSettings })] });
});

(async () => {
  state.presets = await aib.invoke('providers:presets');
  await refreshProviders();
  renderTabs(await aib.invoke('tabs:list'));
  reportViewport();
})();
