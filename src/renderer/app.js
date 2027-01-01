'use strict';
/* global aib */
// Jiv Browser chrome UI. Everything from pages, files and the AI is inserted as text (never innerHTML).
const $ = (s) => document.querySelector(s);
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
const state = { tabs: [], history: [], settings: null, presets: [], lastPlan: null, busy: false, attached: [], interview: null, fields: new Map(), update: null, alertsShown: new Set() };
const cleanErr = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ---------- rich text (safe) ----------
function richText(text) {
  const frag = document.createDocumentFragment();
  const re = /(\*\*[^*]+\*\*|https?:\/\/[^\s)<>"']+)/g;
  let last = 0; let m;
  const s = String(text || '');
  while ((m = re.exec(s))) {
    frag.append(s.slice(last, m.index));
    if (m[0].startsWith('**')) frag.append(el('b', { text: m[0].slice(2, -2) }));
    else { const u = m[0].replace(/[.,;:]+$/, ''); frag.append(el('a', { href: '#', onclick: (e) => { e.preventDefault(); navigate(u); }, text: u })); frag.append(m[0].slice(u.length)); }
    last = m.index + m[0].length;
  }
  frag.append(s.slice(last));
  return frag;
}
function addMsg(role, text, opts = {}) {
  const m = el('div', { class: `msg ${role}${opts.warn ? ' warn' : ''}` }, richText(text));
  if (opts.actions && opts.actions.length) m.append(el('div', { class: 'actions' }, opts.actions));
  $('#messages').append(m); $('#messages').scrollTop = 1e9;
  if (role !== 'system' && $('#dock').classList.contains('collapsed') && opts.expand !== false) setCollapsed(false, { focus: false });
  return m;
}
const sys = (t, warn) => addMsg('system', t, { warn, expand: false });
function typing() { const m = el('div', { class: 'msg assistant typing' }, el('span'), el('span'), el('span')); $('#messages').append(m); $('#messages').scrollTop = 1e9; return m; }

// ---------- layout ----------
// The chat lives in ONE panel (#dock): a right-hand side panel (default) or the classic bottom dock. The page is a
// native view placed at #viewport's rectangle, so the panel never covers it; the main process scales by UI zoom.
const DOCK = { pref: 'side', open: true, sideW: 380, fs: false, lastFocus: null };
function reportViewport() {
  const r = $('#viewport').getBoundingClientRect();
  aib.viewport({ x: r.left, y: r.top, width: r.width, height: r.height });
}
function applyDock() {
  const L = window.JivDockLayout.compute({ pref: DOCK.pref, open: DOCK.open, fullscreen: DOCK.fs, winW: window.innerWidth, winH: window.innerHeight, sideW: DOCK.sideW, bottomH: $('#dock').offsetHeight, chromeH: $('#top').offsetHeight });
  const side = L.layout === 'side';
  document.body.classList.toggle('dock-side', side);
  document.body.classList.toggle('dock-closed', !DOCK.open);
  $('#dock').classList.toggle('collapsed', !DOCK.open);
  if (side && L.sideW) document.body.style.setProperty('--side-w', L.sideW + 'px');
  if (!side) $('#dock').style.width = '';
  $('#btn-collapse').title = DOCK.open ? 'Hide Jiv panel (Alt+J)' : 'Show Jiv panel (Alt+J)';
  $('#btn-bot').setAttribute('aria-expanded', String(DOCK.open));
  $('#btn-bot').title = DOCK.open ? 'Hide Jiv panel (Alt+J)' : 'Show Jiv panel (Alt+J)';
  $('#btn-bot').setAttribute('aria-label', DOCK.open ? 'Hide Jiv panel' : 'Show Jiv panel');
  const pos = $('#btn-dockpos'); pos.textContent = DOCK.pref === 'side' ? '⇩' : '⇨';
  pos.title = DOCK.pref === 'side' ? 'Move panel to the bottom' : 'Move panel to the right side'; pos.setAttribute('aria-label', pos.title);
  $('#dock').dataset.layout = L.layout; $('#dock').dataset.reason = L.reason || '';
  setTimeout(reportViewport, 0); setTimeout(reportViewport, 300);
}
new ResizeObserver(reportViewport).observe($('#viewport'));
window.addEventListener('resize', () => { applyDock(); reportViewport(); });
$('#dock').addEventListener('transitionend', reportViewport);
function setCollapsed(v, { save = true, focus = true } = {}) {
  if (document.body.classList.contains('tor')) return; // Tor windows: no Jiv panel (no AI, no sidebot)
  const was = DOCK.open; DOCK.open = !v;
  if (DOCK.open && !was) DOCK.lastFocus = document.activeElement;
  applyDock();
  if (focus) {
    if (DOCK.open && !was) setTimeout(() => { const i = $('#composer').hidden ? $('#ag-goal') : $('#input'); if (i) i.focus(); }, 30);
    else if (!DOCK.open && was) { const f = DOCK.lastFocus; DOCK.lastFocus = null; if (f && document.contains(f) && f !== document.body) f.focus(); else $('#btn-bot').focus(); }
  }
  if (save) aib.invoke('settings:save', { dockCollapsed: !!v }).catch(() => {});
}
function toggleDock() { setCollapsed(DOCK.open); }
function setDockPref(pref) { DOCK.pref = pref === 'bottom' ? 'bottom' : 'side'; applyDock(); aib.invoke('settings:save', { dockLayout: DOCK.pref }).catch(() => {}); }
function initDock(s) {
  DOCK.pref = s && s.dockLayout === 'bottom' ? 'bottom' : 'side';
  DOCK.sideW = (s && Number(s.dockSideW)) || 380;
  DOCK.open = !(s && s.dockCollapsed);
  applyDock();
}
(() => {
  const dock = $('#dock'); let start = 0; let startS = 0;
  const mv = (e) => {
    dock.style.transition = 'none';
    if (document.body.classList.contains('dock-side')) { DOCK.sideW = startS + (start - e.clientX); applyDock(); } else dock.style.height = Math.max(140, Math.min(window.innerHeight - 180, startS + (start - e.clientY))) + 'px';
    reportViewport();
  };
  $('#resizer').addEventListener('mousedown', (e) => {
    if (!DOCK.open) setCollapsed(false);
    const side = document.body.classList.contains('dock-side');
    start = side ? e.clientX : e.clientY; startS = side ? dock.offsetWidth : dock.offsetHeight;
    document.addEventListener('mousemove', mv);
    document.addEventListener('mouseup', () => { dock.style.transition = ''; document.removeEventListener('mousemove', mv); if (side) aib.invoke('settings:save', { dockSideW: Math.round(dock.offsetWidth) }).catch(() => {}); }, { once: true });
  });
  $('#btn-collapse').onclick = () => toggleDock();
  $('#btn-bot').onclick = () => toggleDock();
  $('#btn-dockpos').onclick = () => setDockPref(DOCK.pref === 'side' ? 'bottom' : 'side');
  aib.on('dock:toggle', () => toggleDock());
  // Alt+J is an application-menu accelerator (menus.js), so it works from the address bar and from web pages too.
  aib.on('fullscreen', (p) => { DOCK.fsState = { ...(DOCK.fsState || {}), ...(p || {}) }; DOCK.fs = !!(DOCK.fsState.html || DOCK.fsState.window); applyDock(); });
  $('#input').addEventListener('focus', () => { if (!DOCK.open && $('#messages').querySelector('.msg')) setCollapsed(false, { focus: false }); });
  $('#input').addEventListener('input', (e) => { e.target.style.height = 'auto'; e.target.style.height = Math.min(120, e.target.scrollHeight) + 'px'; });
})();

// ---------- Normal / AI-assisted mode (enforced in the main process; this is only the switch and the explanation) ----------
const MODE = { mode: 'normal' };
function renderMode(m) {
  MODE.mode = m && m.mode === 'assisted' ? 'assisted' : 'normal';
  const on = MODE.mode === 'assisted'; const b = $('#btn-mode');
  b.className = 'pill ' + (on ? 'mode-assisted' : 'mode-normal');
  b.textContent = on ? '✨ AI on' : '◯ Normal';
  b.setAttribute('aria-pressed', String(on));
  b.title = on ? 'AI-assisted: Jiv answers when you ask. Click to switch to Normal (stops the agent, scans and the slot watcher).' : 'Normal browsing: Jiv AI is off. Click to turn on AI-assisted mode.';
  b.setAttribute('aria-label', on ? 'AI mode: AI-assisted. Click to switch to Normal.' : 'AI mode: Normal. Click to turn on AI-assisted mode.');
  document.body.classList.toggle('ai-normal', !on);
  $('#ai-off').hidden = on;
  for (const id of ['#btn-fill']) { const x = $(id); if (x) { x.disabled = !on; x.title = on ? x.dataset.t || x.title : 'AI is off (Normal mode)'; } }
}
async function setMode(mode) {
  try { renderMode(await aib.invoke('aimode:set', { mode })); } catch (e) { sys(cleanErr(e), true); }
}
$('#btn-fill').dataset.t = $('#btn-fill').title; $('#btn-agent').dataset.t = $('#btn-agent').title;
$('#btn-mode').onclick = () => setMode(MODE.mode === 'assisted' ? 'normal' : 'assisted');
$('#ai-off-enable').onclick = () => setMode('assisted');
aib.on('aimode:changed', (m) => { const was = MODE.mode; renderMode(m); if (was !== MODE.mode) sys(MODE.mode === 'assisted' ? 'AI-assisted mode is on. Jiv answers when you ask; nothing runs on every page by itself.' : 'Normal mode: Jiv AI is off. The agent, form scanning, auto capture and the slot watcher were stopped. Jiv Trade orders and risk settings were not changed.'); });
aib.invoke('aimode:get').then(renderMode).catch(() => renderMode({ mode: 'normal' }));

// ---------- tabs ----------
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }
function renderTabs(list) {
  state.tabs = list;
  if (window.jivChrome) { window.jivChrome.renderTabs(list); return; }
  const box = $('#tabs'); box.textContent = '';
  for (const t of list) {
    const h = hostOf(t.url);
    box.append(el('div', { class: 'tab' + (t.active ? ' active' : ''), role: 'tab', title: `${t.title || ''}\n${t.url}`, onclick: () => aib.invoke('tabs:activate', t.id), onauxclick: (e) => { if (e.button === 1) aib.invoke('tabs:close', t.id); } },
      (!t.loading && (!t.url || t.url === 'about:blank')) ? el('img', { class: 'fav brandfav', src: 'assets/favicon.png', alt: '' }) : el('span', { class: 'fav' + (t.loading ? ' loading' : ''), text: t.loading ? '' : (h[0] || 'J').toUpperCase() }),
      el('span', { class: 't', text: t.title && t.title !== t.url ? t.title : (h || 'New tab') }),
      el('button', { class: 'x', title: 'Close tab', onclick: (e) => { e.stopPropagation(); aib.invoke('tabs:close', t.id); }, text: '✕' })));
  }
  const a = list.find((t) => t.active);
  if (a) {
    if (document.activeElement !== $('#address')) $('#address').value = a.url === 'about:blank' ? '' : a.url;
    $('#back').disabled = !a.canBack; $('#fwd').disabled = !a.canForward;
    const lvl = a.domain ? a.domain.level : 'none';
    const b = $('#badge'); b.className = 'badge ' + lvl; b.title = (a.domain && a.domain.message) || 'No domain information';
    b.textContent = lvl === 'official' ? '🔒' : lvl === 'danger' ? '⛔' : lvl === 'warn' ? '⚠' : '●';
    $('#blank').style.display = a.url && a.url !== 'about:blank' ? 'none' : 'flex';
  }
}
function navigate(url) { aib.invoke('tabs:navigate', url); }
$('#address').addEventListener('keydown', (e) => { if (window.jivChrome) return; if (e.key === 'Enter') { navigate(e.target.value); e.target.blur(); } });
// v0.10 Jiv Search toggle: when pressed (or with Alt+Enter / a leading ?), search text opens jiv://search (no AI)
function ntpJivOn() { return $('#ntp-jiv').getAttribute('aria-pressed') === 'true'; }
function setNtpJiv(on) { $('#ntp-jiv').setAttribute('aria-pressed', String(!!on)); $('#ntp-jiv-hint').hidden = !on; }
$('#ntp-jiv').addEventListener('click', () => { setNtpJiv(!ntpJivOn()); $('#ntp-search').focus(); });
$('#ntp-search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.value.trim()) return;
  const v = e.target.value.trim(); const urlish = !/\s/.test(v) && (/^[a-z][\w+.-]*:/i.test(v) || /^[\w-]+(\.[\w-]+)+([/:?#]|$)/.test(v));
  navigate((ntpJivOn() || e.altKey) && !urlish && !v.startsWith('?') ? '?' + v : v); e.target.value = '';
});
$('#back').onclick = () => aib.invoke('tabs:back');
$('#fwd').onclick = () => aib.invoke('tabs:forward');
$('#reload').onclick = () => aib.invoke('tabs:reload');
$('#newtab').onclick = () => aib.invoke('tabs:new', 'about:blank');
aib.on('tabs:update', renderTabs);

// ---------- modal + menu ----------
function openModal(title, body) {
  $('#modal-title').textContent = title; const b = $('#modal-body'); b.textContent = ''; b.append(body);
  $('#modal').hidden = false; aib.invoke('overlay:set', true);
}
function closeModal() { $('#modal').hidden = true; aib.invoke('overlay:set', false); refreshProviders(); }
$('#modal-close').onclick = closeModal;
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!$('#modal').hidden) closeModal(); hideMenu(); } });
function hideMenu() { if (!$('#menu').hidden) { $('#menu').hidden = true; aib.invoke('overlay:set', !$('#modal').hidden); } }
$('#btn-jiv').onclick = (e) => { e.stopPropagation(); const m = $('#menu'); m.hidden = !m.hidden; aib.invoke('overlay:set', !m.hidden || !$('#modal').hidden); };
document.addEventListener('click', (e) => { if (!e.target.closest('.menuwrap')) hideMenu(); });
const ROUTES = { import: () => importFromFile(), interview: () => startInterview(), checklist: () => openChecklist(), reminders: () => openReminders(), updates: () => openUpdates(), settings: () => openSettings(), portals: () => openPortals() };
// ---------- branding: animated 3D logo (toolbar, new-tab page, About) ----------
if (window.JivLogo) { window.JivLogo.mount($('#brand'), { size: 24, mode: 'mini' }); window.JivLogo.mount($('#ntp-logo'), { size: 84 }); }
async function openAbout() {
  const info = await aib.invoke('app:info').catch(() => ({ version: '' }));
  const logo = el('div', { class: 'about-logo' });
  if (window.JivLogo) window.JivLogo.mount(logo, { size: 150 });
  openModal('About Jiv Browser', el('div', { class: 'about' }, logo,
    el('h3', { text: `Jiv Browser ${info.version || ''}` }),
    el('p', { text: 'AI-guided browsing and visa-form help, specialised for US & Canada.' }),
    el('p', { class: 'note', text: 'Jiv never submits, pays or books anything for you. Web page content is treated as untrusted. Your AI keys and profile are encrypted on this PC.' }),
    el('p', { class: 'note', text: 'The animated logo follows your system\'s "reduce motion" setting. Animated taskbar icon: Settings → Appearance (off by default).' })));
}
ROUTES.about = openAbout;
$('#btn-connect-ai').onclick = $('#chat-ai-settings').onclick = () => {
  $('#chat-model').open = false;
  ROUTES.connectAI();
};
document.addEventListener('click', (e) => { if (!e.target.closest('#chat-model')) $('#chat-model').open = false; });
$('#chat-model').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !$('#chat-model').open) return;
  $('#chat-model').open = false;
  $('#ai-status').focus();
  e.stopPropagation();
});
ROUTES.connectAI = async (arg) => { await openSettings(); const c = document.getElementById('connect-ai'); if (c) { document.getElementById('connect-ai-h').scrollIntoView({ block: 'start' }); if (arg && c.openTile) c.openTile(arg); } };
ROUTES.trading = () => aib.invoke('trading:open').catch((e) => alert(String(e.message || e)));
$('#brand').onclick = openAbout;
if ($('#btn-trade')) $('#btn-trade').onclick = () => ROUTES.trading();
aib.on('menu:about', openAbout);
document.querySelectorAll('#menu button').forEach((b) => { b.onclick = () => { hideMenu(); ROUTES[b.dataset.m](); }; });
document.querySelectorAll('#tiles button').forEach((b) => { b.onclick = () => ROUTES[b.dataset.t](); });

// ---------- providers / settings ----------
async function refreshProviders() {
  state.settings = await aib.invoke('settings:get');
  const priv = !!state.settings.privateWindow; // Private / Tor windows never have keys: only AIs on this PC can answer
  const usable = priv ? state.settings.providers.filter(isLocal) : state.settings.providers;
  const bs = usable.length ? await aib.invoke('aiBackup:status').catch(() => null) : null;
  const act = (bs && bs.activeId && usable.find((p) => p.id === bs.activeId)) || usable.find((p) => p.id === state.settings.activeProviderId) || (priv ? usable[0] : null); // the AI answering now (skips ones at their limit)
  const sel = $('#provider-select'); sel.textContent = '';
  sel.append(el('option', { value: '', text: priv ? 'Local AI only' : 'No AI (built-in only)' }));
  for (const p of usable) sel.append(el('option', { value: p.id, selected: !!act && p.id === act.id, text: `${p.name}${p.model ? ' · ' + p.model : ''}` }));
  $('#ai-status').textContent = act ? `AI: ${act.name.replace(/^Google /, '').replace(/ \(this PC\)$/, '')}${isLocal(act) ? ' (local)' : ''}` : priv ? 'Local AI only' : 'AI: none';
  $('#ai-status').title = act ? `${act.name} answers first${usable.length > 1 ? '; the next AI in your backup list takes over when it reaches its limit' : ''}. Open to switch providers or manage AI settings.` : priv ? 'Private and Tor windows have no AI keys: only AIs running on this PC can answer here.' : 'Connect an AI';
  $('#ai-status').classList.toggle('on', !!act);
  if ($('#btn-connect-ai')) $('#btn-connect-ai').hidden = !!act || priv;
  if ($('#chat-ai-settings')) $('#chat-ai-settings').hidden = !act && !priv;
}
function isLocal(p) { return p.type === 'mock' || /^https?:\/\/(localhost|127\.|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(p.baseUrl || ''); }
$('#provider-select').onchange = async (e) => { await aib.invoke('providers:setActive', e.target.value || null); refreshProviders(); };

function providerForm(existing, prefill, opts = {}) {
  const p = { ...(prefill || {}), ...(existing || {}) };
  const presets = state.settings.privateWindow ? state.presets.filter((x) => x.local) : state.presets;
  const presetId = presets.some((x) => x.id === p.presetId)
    ? p.presetId : (presets.find((x) => x.type === p.type) || {}).id || 'ollama';
  const presetSel = el('select', { disabled: !!(existing || prefill) }, presets.map((x) => el('option', { value: x.id, selected: x.id === presetId, text: x.name })));
  const name = el('input', { value: p.name || '' }); const baseUrl = el('input', { value: p.baseUrl || '', class: 'grow' });
  const model = el('input', { value: p.model || '', list: 'models-dl', placeholder: 'Choose automatically' });
  const dl = el('datalist', { id: 'models-dl' }, (p.models || []).map((m) => el('option', { value: m })));
  const key = el('input', { type: 'password', placeholder: p.hasKey ? `${p.keyMask || '••••••'} saved (leave blank to keep)` : 'API key (stored encrypted on this PC)', autocomplete: 'off', disabled: !!state.settings.privateWindow });
  const tier = el('select', { class: 'ai-tier-pick', title: 'Free or Paid key (used for "Free first" / "Paid first")' }, [['free', 'Free'], ['paid', 'Paid']].map(([v, t]) => el('option', { value: v, selected: v === (p.tier === 'local' ? 'paid' : p.tier || (state.presets.find((x) => x.id === (p.presetId || 'ollama')) || {}).tier || 'paid'), text: t })));
  const deployment = el('input', { value: p.deployment || '', placeholder: 'Azure deployment name' });
  const apiVersion = el('input', { value: p.apiVersion || '', placeholder: 'Azure api-version' });
  const jsonMode = el('input', { type: 'checkbox', checked: !!p.jsonMode });
  const status = el('span', { class: 'note', role: 'status' });
  const result = el('div', { class: 'ai-result', hidden: true, role: 'status' });
  const keyLink = el('a', { href: '#', class: 'keylink', text: 'Get API key ↗', onclick: (e) => { e.preventDefault(); const pr = presets.find((x) => x.id === presetSel.value); if (pr && pr.keyUrl) { closeModal(); navigate(pr.keyUrl); } } });
  const modelSel = el('select', { class: 'model-pick', hidden: true, onchange: () => { model.value = modelSel.value; } });
  const azureRow = el('div', { class: 'row' }, 'Deployment', deployment, 'API version', apiVersion);
  const applyPreset = (force) => {
    const pr = state.presets.find((x) => x.id === presetSel.value); if (!pr) return;
    if (force || !name.value) name.value = pr.name; if (force || !baseUrl.value) baseUrl.value = pr.baseUrl;
    if (force || !existing) { jsonMode.checked = !!pr.jsonMode; apiVersion.value = pr.apiVersion || ''; if (pr.tier) tier.value = force ? pr.tier : p.tier || pr.tier; }
    tier.hidden = !!pr.local;
    azureRow.style.display = (existing ? existing.type : pr.type) === 'azure' ? '' : 'none';
    key.disabled = state.settings.privateWindow || pr.type === 'mock';
    keyLink.hidden = state.settings.privateWindow || !pr.keyUrl; keyLink.title = pr.keyUrl || '';
  };
  presetSel.onchange = () => {
    model.value = ''; deployment.value = ''; key.value = '';
    dl.textContent = ''; modelSel.textContent = ''; modelSel.hidden = true;
    status.textContent = '';
    applyPreset(true);
  };
  applyPreset(!existing && !prefill);
  const collect = () => { const pr = state.presets.find((x) => x.id === presetSel.value); return { id: p.id, presetId: pr.id, type: existing ? existing.type : pr.type, ctxTokens: p.ctxTokens, name: name.value, baseUrl: baseUrl.value, model: model.value, deployment: deployment.value, apiVersion: apiVersion.value, jsonMode: jsonMode.checked, tier: pr.local ? 'local' : tier.value }; };
  const loadBtn = el('button', { text: 'Load models', onclick: async () => {
    if (loadBtn.disabled || save.disabled) return;
    loadBtn.disabled = true; save.disabled = true; presetSel.disabled = true;
    status.textContent = 'Loading models…';
    try { const ms = await aib.invoke('providers:listModels', { provider: collect(), apiKey: key.value || '__keep__' }); dl.textContent = ''; ms.forEach((m) => dl.append(el('option', { value: m }))); if (!model.value && ms[0]) model.value = ms[0];
      modelSel.textContent = ''; ms.forEach((m) => modelSel.append(el('option', { value: m, selected: m === model.value, text: m }))); modelSel.hidden = !ms.length;
      status.textContent = ms.length ? `${ms.length} models found: pick one` : 'No models listed: type the model id'; } catch (e) { status.textContent = 'Could not load models: ' + cleanErr(e); }
    finally { loadBtn.disabled = false; save.disabled = false; presetSel.disabled = !!(p.id || prefill); }
  } });
  const runTest = async () => {
    result.hidden = false;
    result.textContent = 'Provider saved. Testing…';
    const tested = await testAi(p.id);
    await refreshProviders();
    const current = state.settings.providers.find((provider) => provider.id === p.id);
    if (!model.value && current && current.model) model.value = current.model;
    showTestResult(result, tested, retry);
    if (opts.onSaved) await opts.onSaved();
  };
  const retry = async () => {
    if (save.disabled) return;
    save.disabled = true;
    try { await runTest(); }
    catch (e) { result.textContent = 'Could not finish the test. ' + cleanErr(e); }
    finally { save.disabled = false; }
  };
  const save = el('button', { class: 'primary', text: 'Save & test', onclick: async () => {
    if (save.disabled) return;
    const apiKey = key.value.trim();
    const pr = presets.find((x) => x.id === presetSel.value);
    if (pr && pr.needsKey && !state.settings.privateWindow && !apiKey && !p.hasKey) {
      status.textContent = 'Enter your API key to continue.';
      key.focus();
      return;
    }
    save.disabled = true; presetSel.disabled = true; status.textContent = '';
    try {
      const saved = await aib.invoke('providers:save', { provider: collect(), apiKey: apiKey || '__keep__' });
      p.id = saved.id;
      p.hasKey = p.hasKey || !!apiKey;
      key.value = '';
      if (p.hasKey) key.placeholder = 'Key saved. Leave blank to keep it.';
      await runTest();
    } catch (e) { status.textContent = cleanErr(e); }
    finally { save.disabled = false; presetSel.disabled = !!(p.id || prefill); }
  } });
  const advanced = el('details', { class: 'ai-disclosure', open: !opts.wizard },
    el('summary', { text: 'Provider details' }),
    el('div', { class: 'row' }, el('label', {}, 'Provider ', presetSel), el('label', {}, 'Name ', name)),
    el('div', { class: 'row' }, el('label', {}, 'Base URL ', baseUrl)),
    el('div', { class: 'row' }, el('label', {}, 'Model ', model), dl, modelSel, loadBtn),
    azureRow,
    el('div', { class: 'row' }, el('label', {}, tier),
      el('label', {}, jsonMode, ' Request JSON output')));
  const pr = presets.find((x) => x.id === presetSel.value);
  const form = el('div', { class: 'card ai-provider-form' + (opts.wizard ? ' ai-wizard' : '') },
    el('b', { text: p.name || (pr && pr.name) || 'Add a provider' }),
    el('div', { class: 'row' }, el('label', { hidden: !!state.settings.privateWindow }, 'API key ', key), keyLink),
    advanced,
    el('div', { class: 'row' }, save, status),
    result);
  return form;
}

// ---------- v0.7.1 Zerodha (Kite Connect) card: keys go renderer → main only; main replies with a masked status ----------
function copyText(t, btn) {
  const done = () => { if (btn) { const o = btn.textContent; btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = o; }, 1500); } };
  const fallback = () => { const ta = el('textarea', { style: 'position:fixed;left:-9999px' }); ta.value = t; document.body.append(ta); ta.select(); try { document.execCommand('copy'); } catch { /* ignore */ } ta.remove(); done(); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, fallback); else fallback();
}
async function kiteCard() {
  // v0.11 QA fix: inputs are built ONCE; a redraw only updates labels/buttons/status, so typed characters are never lost or
  // moved to another field and a failed Save keeps what you typed (the error is shown below).
  const box = el('div', { class: 'card kite-card', id: 'kite-card' });
  const key = el('input', { id: 'kite-key', type: 'password', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', placeholder: 'API key', style: 'width:230px' });
  const sec = el('input', { id: 'kite-secret', type: 'password', autocomplete: 'new-password', spellcheck: 'false', autocapitalize: 'off', placeholder: 'API secret', style: 'width:250px' });
  const show = el('button', { id: 'kite-show', type: 'button', text: 'Show', title: 'Show/hide what you typed (check it before saving)', onclick: () => mask(sec.type !== 'password') });
  const mask = (on) => { key.type = sec.type = on ? 'password' : 'text'; show.textContent = on ? 'Show' : 'Hide'; };
  const res = el('div', { id: 'kite-result', class: 'note' }); res.hidden = true;
  const say = (msg, kind) => { res.hidden = !msg; res.className = kind === 'bad' ? 'badbox' : kind === 'ok' ? 'okbox' : 'note'; res.textContent = msg || ''; };
  const ipVal = el('input', { id: 'kite-ip', readonly: true, placeholder: 'click "Get my public IP"', style: 'width:200px' });
  const ipCopy = el('button', { text: 'Copy', disabled: true, onclick: () => copyText(ipVal.value, ipCopy) });
  const redir = el('input', { id: 'kite-redirect', readonly: true, style: 'width:320px' });
  const stateEl = el('span', { id: 'kite-state', class: 'kite-pill muted', text: '…' });
  const status = el('div', { id: 'kite-status', class: 'note', text: 'Reading Kite status…' });
  const guide = el('ol', { class: 'kite-guide' });
  const foot = el('div', { class: 'note', id: 'kite-foot' });
  let busy = false;
  const run = async (fn, busyText) => { if (busy) return; busy = true; say(busyText, 'note'); try { await fn(); } catch (e) { say(cleanErr(e), 'bad'); await draw(); } finally { busy = false; } };
  const B = {
    save: el('button', { id: 'kite-save', class: 'primary', text: 'Save keys', onclick: () => run(async () => { await aib.invoke('trading:kiteSaveKeys', { apiKey: key.value.trim(), apiSecret: sec.value.trim() || '__keep__' }); key.value = ''; sec.value = ''; mask(true); await draw('Keys saved – encrypted on this PC. Now click "Connect / Login with Kite".', 'ok'); }, 'Saving…') }),
    login: el('button', { id: 'kite-login', text: 'Connect / Login with Kite', onclick: () => run(async () => { const s2 = await aib.invoke('trading:kiteLogin'); await draw(`Logged in${s2.userName ? ' as ' + s2.userName : ''}.`, 'ok'); }, 'A Kite login window is open – log in there (you can close it to cancel)…') }),
    test: el('button', { id: 'kite-test', text: 'Test connection', onclick: () => run(async () => { const r = await aib.invoke('trading:kiteTest'); if (r.ok) await draw(`✓ Kite works: ${r.userName || r.userId}${r.userId ? ' (' + r.userId + ')' : ''} · available margin ₹${r.available != null ? Number(r.available).toLocaleString('en-IN') : '–'}`, 'ok'); else await draw(r.error, 'bad'); }, 'Testing…') }),
    logout: el('button', { id: 'kite-logout', text: 'Disconnect', title: 'Log out of Kite on this PC (keys stay saved)', onclick: () => run(async () => { await aib.invoke('trading:kiteLogout'); await draw('Disconnected from Kite. Your keys are still saved.', 'ok'); }, 'Disconnecting…') }),
    clear: el('button', { class: 'danger', text: 'Remove keys', onclick: () => { if (confirm('Delete the Kite API key, secret and session from this PC?')) run(async () => { await aib.invoke('trading:kiteClearKeys'); key.value = ''; sec.value = ''; await draw('Keys removed from this PC.', 'ok'); }, 'Removing…'); } }),
  };
  let devUrl = '';
  box.append(
    el('div', { class: 'row' }, el('b', { text: '🔑 Connect your Zerodha account' }), stateEl, el('span', { class: 'grow' }),
      el('a', { href: '#', text: 'developers.kite.trade ↗', onclick: (e) => { e.preventDefault(); if (!devUrl) return; closeModal(); navigate(devUrl); } })),
    status, guide,
    el('div', { class: 'row' }, el('label', {}, 'API key ', key), el('label', {}, 'API secret ', sec), show),
    el('div', { class: 'row' }, el('label', {}, 'Redirect URL ', redir), (() => { const b = el('button', { text: 'Copy', onclick: () => copyText(redir.value, b) }); return b; })(), el('span', { class: 'note', text: 'paste this as the Redirect URL of your Kite app' })),
    el('div', { class: 'row' }, el('label', {}, 'Your public IP ', ipVal), el('button', { id: 'kite-ip-btn', text: 'Get my public IP', onclick: async () => { ipVal.value = 'checking…'; try { const r = await aib.invoke('trading:kitePublicIp'); ipVal.value = r.ip; ipCopy.disabled = false; } catch (e) { ipVal.value = ''; say(cleanErr(e), 'bad'); } } }), ipCopy,
      el('span', { class: 'note', text: 'register this as your static IP in the Kite developer console' })),
    el('div', { class: 'row', style: 'margin-top:6px' }, B.save, B.login, B.test, B.logout, el('span', { class: 'grow' }), B.clear,
      el('button', { text: '📈 Open Jiv Trade', onclick: () => { closeModal(); ROUTES.trading(); } })),
    res, foot);
  let seq = 0;
  async function draw(msg, kind) {
    const my = ++seq; let st;
    try { st = await aib.invoke('trading:kiteStatus'); } catch (e) { if (my === seq) { status.className = 'bad'; status.textContent = 'Trading module unavailable: ' + cleanErr(e); } return; }
    if (my !== seq) return; // a newer redraw owns the card
    const pill = { none: ['Not set', 'muted'], keys: ['Keys saved', 'muted'], connected: ['Connected ✓', 'ok'], expired: ['Session expired', 'bad'] }[st.state] || ['?', 'muted'];
    stateEl.className = 'kite-pill ' + pill[1]; stateEl.dataset.state = st.state; stateEl.textContent = pill[0];
    status.className = st.state === 'connected' ? 'ok' : st.state === 'expired' ? 'bad' : 'note'; status.textContent = st.text || '';
    guide.replaceChildren(...(st.guide || []).map((g) => el('li', { text: g })));
    key.placeholder = st.apiKeyHint ? `saved: ${st.apiKeyHint} (leave blank to keep)` : 'API key';
    sec.placeholder = st.hasSecret ? '•••••• saved (leave blank to keep)' : 'API secret';
    if (redir.value !== st.redirectUrl) redir.value = st.redirectUrl || '';
    devUrl = st.devUrl || '';
    B.login.disabled = !st.hasKeys; B.test.disabled = !st.hasKeys; B.logout.disabled = !st.loggedIn; B.clear.disabled = !st.hasKeys;
    const where = (st.secretStore && st.secretStore.label) || 'the OS key store (Electron safeStorage)';
    foot.textContent = `Your secret and the daily access token are encrypted with ${where}, never shown again, never logged and never sent to any AI. All Kite calls run in Jiv's main process. Jiv Trade starts in PAPER mode; LIVE needs a typed confirmation in Jiv Trade → Settings.${st.mock ? ' (Local MOCK Kite is active – QA build only.)' : ''}`;
    if (msg !== undefined) say(msg, kind);
  }
  await draw();
  return box;
}

const check = (val, onchange) => el('input', { type: 'checkbox', checked: !!val, onchange: (e) => onchange(e.target.checked) });
// ---------- v0.7.2 "Connect AI" card (top of Settings): one-click tiles → prefilled form → auto models → Save & test ----------
// Keys go renderer → main once (providers:save) and are stored encrypted; settings:get only ever returns hasKey.
function aiChips(p, active) {
  const local = isLocal(p);
  return [el('span', { class: 'aichip ' + (local ? 'aichip-local' : 'aichip-cloud'), text: local ? '🖥 on this PC' : '☁ cloud' }),
    el('span', { class: 'aichip aichip-tier aichip-' + (p.tier || (local ? 'local' : 'paid')), title: 'Free / Paid label (changes how "Free first" and "Paid first" order your AIs)', text: { free: 'FREE', paid: 'PAID', local: 'LOCAL' }[p.tier || (local ? 'local' : 'paid')] }),
    p.model ? el('span', { class: 'aichip', text: p.model }) : el('span', { class: 'aichip aichip-warn', text: 'no model – press Test' }),
    !local && p.type !== 'mock' ? el('span', { class: 'aichip ai-keymask ' + (p.hasKey ? 'aichip-ok' : 'aichip-warn'), text: p.hasKey ? '🔒 ' + (p.keyMask || 'key saved') : 'no key' }) : null,
    active ? el('span', { class: 'aichip aichip-ok', text: '✓ in use' }) : null];
}
/** Normal mode refuses AI calls in main (ipcGate). Tests keep that gate; this only recognises the refusal and offers the normal switch. */
const isModeOff = (e) => /AI is off \(Normal mode\)/.test(String((e && e.message) || e));
/** One Test call through the existing gate: never throws, tells the caller when the gate said "AI is off". */
async function testAi(id) {
  try { return await aib.invoke('providers:testPlain', id); } catch (e) { return isModeOff(e) ? { ok: false, modeOff: true, message: 'AI is off (Normal mode). A test sends one short message to the provider, so AI mode has to be on.' } : { ok: false, message: cleanErr(e) }; }
}
/** Result text for a Test; when the gate refused, add a button that uses the normal Normal→AI switch (its consent dialog included) and then retries. */
function showTestResult(out, t, retry) {
  out.textContent = t.message; out.className = 'ai-test-res ' + (t.ok ? 'ok' : t.modeOff ? 'warn' : 'bad');
  if (!t.modeOff) return;
  out.append(' ', el('button', { class: 'primary ai-modeoff-btn', text: 'Switch to AI mode and test', onclick: async () => {
    await setMode('assisted'); // aimode:set → main shows the consent dialog the first time; declining leaves Normal mode on
    if (MODE.mode === 'assisted') await retry(); else out.textContent = 'Staying in Normal mode – nothing was sent to the AI.';
  } }));
}
/** Show: asks main for the key (only the Jiv window can; never in Private/Tor windows) and hides it again after 15 s. */
function keyShowButton(p, out) {
  let timer = null;
  const b = el('button', { class: 'ai-show', text: 'Show', title: 'Show the full key for 15 seconds', onclick: async () => {
    if (timer) { clearTimeout(timer); timer = null; out.textContent = ''; b.textContent = 'Show'; return; }
    try {
      const k = await aib.invoke('providers:revealKey', p.id);
      out.textContent = k; out.className = 'note ai-test-res ai-revealed'; b.textContent = 'Hide';
      timer = setTimeout(() => { timer = null; out.textContent = ''; out.className = 'note ai-test-res'; b.textContent = 'Show'; }, 15000);
    } catch (e) { out.textContent = cleanErr(e); out.className = 'ai-test-res bad'; }
  } });
  return b;
}
const TIER_WORDS = { free: 'Free', paid: 'Paid' };
/** Paste several keys (one per line): the provider is detected from each key. Lines it cannot place get a provider drop-down. */
function bulkKeysPanel(onDone) {
  const ta = el('textarea', { id: 'ai-bulk-text', class: 'ai-bulk-text', rows: 5, spellcheck: 'false', autocomplete: 'off', placeholder: 'One key per line. The provider is recognised from the key.\ngsk_…\nsk-ant-…\nAIza… free\ngroq: gsk_…   (name the provider if a key has no clear prefix)\nOPENAI_API_KEY=sk-proj-…' });
  const out = el('div', { id: 'ai-bulk-out', class: 'ai-bulk-out' });
  let choices = {};
  // keyboard and mouse picks both land here ('change' and 'input'); Add keys also reads every drop-down straight from the page, so a pick is never lost
  const pickChoice = (e) => { const t = e && e.target; if (t && t.getAttribute) { const line = t.getAttribute('data-line'); if (line) choices[line] = t.value; } };
  const readPicks = () => { for (const sel of (out.querySelectorAll ? out.querySelectorAll('select.ai-bulk-pick') : [])) { const line = sel.getAttribute('data-line'); if (line && sel.value) choices[line] = sel.value; } };
  const run = async () => {
    readPicks();
    out.textContent = ''; const text = ta.value;
    if (!text.trim()) { out.append(el('p', { class: 'note', text: 'Paste at least one key first.' })); return; }
    let r; try { r = await aib.invoke('providers:bulkAdd', { text, choices }); } catch (e) { out.append(el('p', { class: 'bad', text: cleanErr(e) })); return; }
    const lines = [];
    if (r.added.length) lines.push(el('p', { class: 'okbox' }, `Added ${r.added.length} key${r.added.length > 1 ? 's' : ''} 🔒: `, r.added.map((a, i) => el('span', { class: 'aichip aichip-' + a.tier, text: `${a.name} · ${TIER_WORDS[a.tier] || a.tier} · ${a.masked}`, style: i ? 'margin-left:4px' : '' })), ' – press ', el('b', { text: 'Test all' }), ' to check them and pick models.'));
    if (r.skipped.length) lines.push(el('p', { class: 'note', text: `Skipped ${r.skipped.length}: ${r.skipped.map((x) => `${x.masked} (${x.reason})`).join(', ')}` }));
    if (r.ignored) lines.push(el('p', { class: 'note', text: `${r.ignored} line${r.ignored > 1 ? 's' : ''} ignored (blank, duplicate or not a key).` }));
    if (r.needsChoice.length) {
      const names = Object.fromEntries(state.presets.map((x) => [x.id, x.name]));
      lines.push(el('p', { class: 'warnbox', text: 'These keys could not be matched to a provider. Pick one for each, then press Add keys again:' }));
      for (const n of r.needsChoice) lines.push(el('div', { class: 'row' }, el('span', { class: 'aichip aichip-warn', text: `line ${n.line} · ${n.masked}` }),
        el('select', { class: 'ai-bulk-pick', 'data-line': String(n.line), onchange: pickChoice, oninput: pickChoice }, [el('option', { value: '', text: 'Choose provider…' }), ...n.candidates.map((id) => el('option', { value: id, text: names[id] || id }))])));
    } else { ta.value = ''; choices = {}; }
    out.append(...lines);
    if (r.added.length) { await refreshProviders(); if (onDone) onDone(); }
  };
  return el('div', { class: 'card ai-bulk', id: 'ai-bulk' },
    el('div', { class: 'row' }, el('b', { text: '📋 Add several keys at once' }), el('span', { class: 'note grow', text: 'Keys are encrypted on this PC. You can add many, even several for the same provider: when one reaches its limit Jiv moves to the next and carries on where it stopped.' })),
    ta, el('div', { class: 'row' }, el('button', { class: 'primary', id: 'ai-bulk-add', text: 'Add keys', onclick: run }), el('span', { class: 'note', text: 'Free / paid: add the word free or paid after a key, or change it later in the list.' })), out);
}
/** Default AI, model and fallback order for Browser AI and Jiv Trade AI. */
async function aiFeaturesPanel() {
  const box = el('div', { class: 'card ai-features', id: 'ai-features' });
  const advanced = el('details', { class: 'ai-disclosure' });
  let drawing = 0;
  const draw = async () => {
    const request = ++drawing;
    const f = await aib.invoke('aiFeatures:get');
    if (request !== drawing) return;
    const priv = state.settings.privateWindow;
    const provs = state.settings.providers.filter((p) => !priv || isLocal(p));
    box.textContent = '';
    advanced.textContent = '';
    advanced.append(el('summary', { text: 'Model and fallback options' }));
    const status = el('p', { class: 'note', role: 'status' });
    const save = async (control, patch) => {
      control.disabled = true;
      status.textContent = '';
      try {
        await aib.invoke('aiFeatures:save', patch);
        await draw();
      } catch (e) {
        status.textContent = cleanErr(e);
      } finally {
        control.disabled = false;
      }
    };
    box.append(el('b', { text: 'Use AI in' }));
    for (const key of Object.keys(f.labels)) {
      const c = f.features[key];
      const providerId = provs.some((p) => p.id === c.providerId) ? c.providerId : '';
      const change = (control, patch) => save(control, { [key]: patch });
      box.append(el('label', { class: 'ai-feat-row', 'data-feature': key },
        el('span', { class: 'ai-feat-name', text: f.labels[key] }),
        el('select', { class: 'ai-feat-prov', onchange: (e) => change(e.target, { providerId: e.target.value, model: '' }) }, [el('option', { value: '', text: 'Automatic (backup order)' }), ...provs.map((p) => el('option', { value: p.id, selected: p.id === providerId, text: p.name }))])));
      advanced.append(el('div', { class: 'row ai-route-options' },
        el('b', { text: f.labels[key] }),
        el('input', { class: 'ai-feat-model', 'aria-label': f.labels[key] + ' model', value: providerId ? c.model || '' : '', placeholder: 'Optional model override', disabled: !providerId, onchange: (e) => change(e.target, { model: e.target.value.trim() }) }),
        el('select', { class: 'ai-feat-policy', 'aria-label': f.labels[key] + ' fallback order', onchange: (e) => change(e.target, { policy: e.target.value }) }, [['list', 'Backup order'], ['freeFirst', 'Free first'], ['paidFirst', 'Paid first']].map(([v, t]) => el('option', { value: v, selected: v === c.policy, text: t }))),
        el('label', {}, el('input', { type: 'checkbox', class: 'ai-feat-fb', checked: c.fallback, onchange: (e) => change(e.target, { fallback: e.target.checked }) }), ' Switch when limit reached')));
    }
    advanced.append(el('label', { class: 'note', title: '0 uses the default limits' }, 'Max requests per minute per key ',
      el('input', { type: 'number', min: 0, max: 600, id: 'ai-limit-pm', value: String(f.limits.perMinute || 0), onchange: (e) => save(e.target, { limits: { perMinute: Number(e.target.value) || 0 } }) })));
    box.append(advanced, status);
  };
  await draw(); box.redraw = draw; return box;
}
async function connectAiCard() {
  const tiles = (await aib.invoke('ai:tiles')).filter((t) => !state.settings.privateWindow || t.local);
  const wrap = el('div', { class: 'card connect-ai', id: 'connect-ai' });
  const saved = el('div', { id: 'ai-saved' }); const formBox = el('div', { id: 'ai-form' }); const localBox = el('div', { id: 'ai-local' });
  const add = el('details', { class: 'ai-disclosure', id: 'ai-add-provider', open: !state.settings.providers.length });
  const routing = await aiFeaturesPanel();
  const testPending = new Set();
  const testResults = new Map();
  const refreshSettings = async () => {
    await refreshProviders();
    await Promise.all([drawSaved(), routing.redraw()]);
  };
  let drawing = 0;
  const drawSaved = async () => {
    const my = ++drawing;
    const s = state.settings;
    const st = s.providers.length ? await aib.invoke('aiBackup:status').catch(() => null) : null;
    if (my !== drawing) return;
    saved.textContent = '';
    if (!s.providers.length) return;
    const rows = st ? st.rows.filter((row) => s.providers.some((p) => p.id === row.id)) : s.providers.map((p, i) => ({ id: p.id, name: p.name, position: i + 1, enabled: true, state: 'untested', text: '', active: p.id === s.activeProviderId }));
    const byId = new Map(s.providers.map((p) => [p.id, p]));
    const redraw = refreshSettings;
    const allNote = el('span', { class: 'note ai-test-res ai-testall-note' });
    const testAll = el('button', { id: 'ai-test-all', text: '🧪 Test all', title: 'Sends a one-word test message to every AI that is switched on', onclick: async () => {
      testAll.disabled = true; testAll.textContent = 'Testing all…';
      allNote.textContent = '';
      try { await aib.invoke('aiBackup:testAll'); } catch (e) {
        if (isModeOff(e)) showTestResult(allNote, { ok: false, modeOff: true, message: 'AI is off (Normal mode), so nothing was tested.' }, () => testAll.click());
        else sys('Test all failed: ' + cleanErr(e), true);
      }
      testAll.disabled = false; testAll.textContent = 'Test all'; if (!allNote.textContent) redraw();
    } });
    const strategy = rows.length > 1 ? el('label', { class: 'note' }, 'Provider selection ',
      el('select', { onchange: async (e) => {
        try { await aib.invoke('aiBackup:save', { adaptive: e.target.value === 'adaptive', spread: e.target.value === 'spread' }); }
        catch (error) { sys(cleanErr(error), true); }
        redraw();
      } }, [['ordered', 'Preferred first'], ['spread', 'Share requests across providers'], ['adaptive', 'Adaptive by speed and reliability']].map(([value, text]) =>
        el('option', { value, text, selected: value === (st?.adaptive ? 'adaptive' : st?.spread ? 'spread' : 'ordered') })))) : null;
    saved.append(el('div', { class: 'row ai-backup-head' },
      el('b', { class: 'grow', text: 'Saved providers' }), strategy, rows.length > 1 ? testAll : null, allNote));
    const list = el('div', { id: 'ai-backup-list', class: 'ai-backup-list' });
    let dragId = null;
    const resOf = (id) => saved.querySelector(`.ai-saved-row[data-id="${id}"] .ai-test-res`);
    const testById = async (id) => {
      if (testPending.has(id)) return;
      testPending.add(id);
      testResults.delete(id);
      const o = resOf(id);
      if (o) { o.textContent = 'Testing…'; o.className = 'note ai-test-res'; }
      const t = await testAi(id);
      testPending.delete(id);
      testResults.set(id, t);
      await refreshSettings().catch((e) => {
        if (o) o.textContent = cleanErr(e);
      });
    };
    for (const row of rows) {
      const p = byId.get(row.id); if (!p) continue;
      const res = el('div', { class: 'note ai-test-res', role: 'status', text: testPending.has(p.id) ? 'Testing…' : '' });
      if (testResults.has(p.id)) showTestResult(res, testResults.get(p.id), () => testById(p.id));
      const revealed = el('span', { class: 'note' });
      const stateCls = { ok: 'ok', limit: 'warn', error: 'bad', key: 'bad', nokey: 'warn' }[row.state] || 'muted';
      const act = !!row.active;
      const r = el('div', { class: 'row ai-saved-row' + (act ? ' active' : '') + (row.enabled ? '' : ' off'), 'data-id': p.id, draggable: 'true',
        ondragstart: (e) => { dragId = p.id; e.dataTransfer.effectAllowed = 'move'; r.classList.add('dragging'); },
        ondragend: () => r.classList.remove('dragging'),
        ondragover: (e) => { if (dragId && dragId !== p.id) { e.preventDefault(); r.classList.add('dropto'); } },
        ondragleave: () => r.classList.remove('dropto'),
        ondrop: async (e) => { e.preventDefault(); r.classList.remove('dropto'); if (!dragId || dragId === p.id) return;
          const order = rows.map((x) => x.id).filter((id) => id !== dragId); order.splice(order.indexOf(p.id) + (rows.findIndex((x) => x.id === dragId) < rows.findIndex((x) => x.id === p.id) ? 1 : 0), 0, dragId);
          dragId = null; await aib.invoke('aiBackup:save', { order }); redraw(); } },
        el('div', { class: 'row ai-provider-summary' },
        el('span', { class: 'ai-grip', title: 'Drag to change the order', text: '⋮⋮' }),
        el('span', { class: 'ai-pos', text: `${row.position}.` }),
        el('div', { class: 'ai-provider-name grow' }, el('b', { text: p.name }),
          el('span', { class: 'note', text: p.model || 'Model selected on test' })),
        el('span', { class: 'ai-row-status ' + stateCls, title: row.detail || '', text: row.enabled ? row.text || 'Untested' : 'Switched off' }),
        el('button', { text: 'Test', disabled: testPending.has(p.id), onclick: () => testById(p.id) })),
        res,
        el('span', { class: 'note', 'data-ai-usage': p.id, text: aiUsageText(row) }),
        el('details', { class: 'ai-disclosure ai-manage' }, el('summary', { text: 'Manage' }),
        el('div', { class: 'row ai-provider-actions' },
        aiChips(p, act),
        el('label', { class: 'note' }, 'Daily token budget (UTC) ', el('input', { type: 'number', min: '0', max: '1000000000', step: '1',
          value: row.tokens?.cap || 0, title: '0 means no budget. Usage may include estimates.', onchange: async (e) => {
            try { await aib.invoke('aiBackup:save', { tokenCaps: { [p.id]: Number(e.target.value) } }); redraw(); }
            catch (error) { sys(cleanErr(error), true); }
          } })),

        el('label', { class: 'use-ai', title: 'Make this the first AI Jiv tries' }, el('input', { type: 'radio', name: 'use-ai', checked: act, onchange: async () => { await aib.invoke('providers:setActive', p.id); redraw(); } }), ' Use this AI'),
        el('label', { class: 'note ai-on', title: 'Switch off to keep the key but never use this AI' }, el('input', { type: 'checkbox', class: 'ai-toggle', checked: row.enabled, onchange: async (e) => { await aib.invoke('aiBackup:toggle', { id: p.id, on: e.target.checked }); redraw(); } }), ' On'),
        el('button', { class: 'ai-up', text: '▲', title: 'Move up', disabled: row.position === 1, onclick: async () => { await aib.invoke('aiBackup:move', { id: p.id, delta: -1 }); redraw(); } }),
        el('button', { class: 'ai-down', text: '▼', title: 'Move down', disabled: row.position === rows.length, onclick: async () => { await aib.invoke('aiBackup:move', { id: p.id, delta: 1 }); redraw(); } }),
        !isLocal(p) && p.type !== 'mock' ? el('select', { class: 'ai-tier-sel', title: 'Label this key Free or Paid', onchange: async (e) => { await aib.invoke('providers:setTier', { id: p.id, tier: e.target.value }); redraw(); } }, ['free', 'paid'].map((t) => el('option', { value: t, selected: (p.tier || 'paid') === t, text: t === 'free' ? 'Free' : 'Paid' }))) : null,
        !s.privateWindow && p.hasKey ? keyShowButton(p, revealed) : null,
        el('button', { text: 'Edit', onclick: () => openForm(p, null) }),
        el('button', { class: 'danger ai-del', text: 'Delete', title: p.hasKey ? 'Delete this key and AI from this PC' : 'Remove this AI', onclick: async () => { if (!confirm(`Delete ${p.name}${p.hasKey ? ' and its saved key' : ''} from this PC?`)) return; await aib.invoke('providers:delete', p.id); redraw(); } }),
        revealed)));
      list.append(r);
    }
    saved.append(list);
  };
  const openForm = (existing, prefill, tile) => {
    if (existing) testResults.delete(existing.id);
    wrap.querySelectorAll('.ai-tile').forEach((b) => b.classList.toggle('sel', b.dataset.id === tile));
    add.open = true;
    formBox.textContent = '';
    formBox.append(providerForm(existing, prefill, { wizard: !!tile, onSaved: async () => {
      await Promise.all([drawSaved(), routing.redraw()]);
    } }));
    const k = formBox.querySelector('input[type=password]');
    if (k && !k.disabled) k.focus();
    formBox.scrollIntoView({ block: 'nearest' });
  };
  const openTile = (t) => {
    const existing = t.local ? state.settings.providers.find((p) => p.presetId === t.presetId) : null;
    const same = state.settings.providers.filter((p) => p.presetId === t.presetId).length;
    openForm(existing, existing ? null : { presetId: t.presetId, tier: t.tier, model: t.model || '', name: same && !t.local ? `${t.label} · key ${same + 1}` : t.label }, t.id);
  };
  add.append(el('summary', { text: 'Add or edit a provider' }),
    el('div', { class: 'ai-tiles' }, tiles.map((t) => el('button', { class: 'ai-tile' + (t.local ? ' local' : ''), 'data-id': t.id, title: t.blurb, onclick: () => openTile(t) },
      el('span', { class: 'ai-ico', text: t.icon }), el('span', { class: 'ai-name', text: t.label })))),
    el('button', { text: 'Custom provider…', onclick: () => openForm(null, null) }),
    formBox);
  const detectBox = el('div');
  const local = el('details', { class: 'ai-disclosure', id: 'ai-local-options' }, el('summary', { text: 'Local AI' }),
    el('div', { class: 'row' },
      el('button', { id: 'ai-recommend-btn', text: 'Recommend & install local AI', onclick: () => localAiPanel(localBox, refreshSettings) }),
      el('button', { text: 'Detect AI on this PC', onclick: () => runDetect(detectBox).catch((e) => { detectBox.textContent = cleanErr(e); }) })),
    detectBox, localBox);
  wrap.append(el('p', { class: 'note ai-intro', text: state.settings.privateWindow
    ? 'Private and Tor windows use local AI only.'
    : 'Choose a provider, enter your API key, then save and test it.' }),
    saved, add, routing, local,
    state.settings.privateWindow ? null : el('details', { class: 'ai-disclosure' }, el('summary', { text: 'Add several API keys' }), bulkKeysPanel(refreshSettings)));
  await drawSaved();
  wrap.redraw = refreshSettings;
  wrap.openTile = (id) => { const t = tiles.find((item) => item.id === id); if (t) openTile(t); };
  return wrap;
}
let pullListener = null;
aib.on('ai:pullProgress', (p) => { if (pullListener) pullListener(p); });
async function localAiPanel(box, onDone, options = {}) {
  box.textContent = ''; box.append(el('p', { class: 'note', text: 'Checking memory, graphics card and Ollama…' }));
  let info; try { info = await aib.invoke('ai:localInfo', options); } catch (e) { box.textContent = 'Could not check this PC: ' + cleanErr(e); return; }
  const { hardware: hw, recommendation: r, ollama } = info;
  const gpuTxt = hw.gpus.length ? hw.gpus.map((g) => `${g.name}${g.vramGB ? ` (${g.vramGB} GB)` : ''}${g.dedicated ? '' : ' · integrated'}`).join(', ') : 'none detected';
  const bar = el('div', { class: 'pbar' }, el('div', { class: 'pfill', style: 'width:0%' })); const ptxt = el('span', { class: 'note', id: 'ai-pull-txt' });
  const prog = el('div', { class: 'pull', hidden: true }, bar, ptxt);
  const msg = el('div', { class: 'ai-result', hidden: true });
  const candidates = options.agent
    ? info.agentModels.filter((m) => m.availability !== 'missing' && m.availability !== 'disk')
    : [r.model, r.alt].filter(Boolean).map((model) => ({ model }));
  const pick = el('select', { id: 'ai-model-pick', 'aria-label': 'Local model' }, candidates.map((m, i) => el('option', {
    value: m.model, text: options.agent
      ? `${m.model} · ${m.installed ? 'installed' : '~' + m.sizeGB + ' GB' + (m.availability === 'unknown' ? ' · availability unchecked' : '')}${i === 0 ? ' · recommended' : ''}`
      : `${m.model}${i === 0 ? ' (recommended)' : ' (lighter / alternative)'}`,
  })));
  const have = (m) => !!m && ollama.models.some((x) => x.replace(/:latest$/, '') === m.replace(/:latest$/, ''));
  const installBtn = el('button', { class: 'primary', id: 'ai-install-btn', text: '⬇ Install & use', onclick: async () => {
    const m = pick.value; if (!m) return;
    if (pullListener) {
      msg.hidden = false; msg.className = 'ai-result badbox';
      msg.textContent = 'A model download or activation is already in progress.';
      return;
    }
    ptxt.textContent = ''; bar.firstChild.style.width = '0%';
    const useInstalled = options.agent === true && have(m);
    installBtn.disabled = true; pick.disabled = true; cancel.hidden = useInstalled; prog.hidden = useInstalled; msg.hidden = true;
    pullListener = (p) => { if (p.model !== m) return; if (p.pct != null) bar.firstChild.style.width = p.pct + '%'; ptxt.textContent = p.error ? p.error : `${p.status}${p.pct != null ? ` · ${p.pct}%` : ''}`; };
    const res = await aib.invoke('ai:pull', m, { useInstalled }).catch((e) => ({ ok: false, message: cleanErr(e) }));
    pullListener = null; installBtn.disabled = false; pick.disabled = false; cancel.hidden = true;
    msg.hidden = false; msg.className = 'ai-result ' + (res.ok ? 'okbox' : 'badbox');
    msg.textContent = res.ok ? `✓ ${m} is installed and is now the AI Jiv uses (runs on this PC, free, private).` : res.message;
    if (res.ok) {
      bar.firstChild.style.width = '100%';
      if (!have(m)) ollama.models.push(m);
      if (options.agent) {
        const opt = pick.selectedOptions[0];
        if (opt && opt.value === m) opt.textContent = `${m} · installed${opt.index === 0 ? ' · recommended' : ''}`;
        pick.dispatchEvent(new Event('change'));
      }
      await refreshProviders(); if (onDone) onDone();
    }
  } });
  const cancel = el('button', { text: 'Cancel', hidden: true, onclick: () => aib.invoke('ai:pullCancel') });
  if (options.agent) {
    const updateButton = () => { installBtn.textContent = have(pick.value) ? 'Use this model' : 'Download & use'; };
    pick.addEventListener('change', updateButton);
    updateButton();
  }
  box.textContent = '';
  box.append(el('div', { class: 'card ai-local', id: 'ai-local-card' },
    el('div', { class: 'row' }, el('b', { text: '💡 Local AI for this PC' })),
    el('div', { class: 'hw' }, el('span', { class: 'aichip', text: `RAM ${hw.ramGB} GB` }), el('span', { class: 'aichip', text: `GPU: ${gpuTxt}` }), hw.cpu ? el('span', { class: 'aichip', text: hw.cpu }) : null),
    options.agent ? el('p', { id: 'ai-rec', class: 'note', text: candidates.length
      ? `Model fit is estimated from your hardware. ${info.freeGB == null ? 'Model drive space unavailable.' : Math.floor(info.freeGB) + ' GB free on the detected model drive.'}`
      : 'No recommended Agent model is available for the detected hardware or free disk space.' }) : el('p', { id: 'ai-rec' }, el('b', { text: `Recommended: ${r.label} (${r.model}, ~${r.sizeGB} GB download)` }), el('br'), el('span', { class: 'note', text: r.reason })),
    ollama.running
      ? el('div', { class: 'row' }, el('span', { class: 'ok', text: `Ollama ${ollama.version || ''} is running ✓` }), candidates.length ? pick : null, !options.agent && have(pick.value) ? el('span', { class: 'note', text: 'already downloaded' }) : null, candidates.length ? installBtn : null, cancel)
      : el('div', { class: 'row' }, options.agent ? el('button', { text: 'Recheck Ollama', onclick: () => localAiPanel(box, onDone, options) }) : null, el('span', { class: 'bad', text: ollama.installed ? 'Ollama is installed but not running. Start it from the Start menu, then click Recommend again.' : 'Ollama is not installed.' }),
        el('a', { href: '#', id: 'ollama-dl', text: 'Download Ollama for Windows ↗', onclick: (e) => { e.preventDefault(); closeModal(); navigate(info.downloadUrl); } }),
        el('span', { class: 'note', text: 'After installing, come back here and click Install & use.' })),
    prog, msg));
}
async function openSettings() {
  await refreshProviders();
  const s = state.settings;
  const save = (o) => aib.invoke('settings:save', o);
  const [kbStats, tplCount] = await Promise.all([aib.invoke('kb:stats'), aib.invoke('templates:count')]);
  const tplNote = el('span', { class: 'note', text: `${tplCount} portal page(s) remembered` });
  openModal('Settings', el('div', {},
    el('h3', { id: 'connect-ai-h', text: '🤖 Connect AI' }), await connectAiCard(),
    el('h3', { id: 'kite-h', text: 'Zerodha (Kite Connect)' }), await kiteCard(),
    el('h3', { text: 'Privacy' }),
    el('label', {}, check(s.shareProfileWithCloud, (v) => save({ shareProfileWithCloud: v })), ' Send my profile values (passport no., DOB, phone…) to CLOUD AI providers. Off = the AI only sees field labels and chooses profile keys; the app inserts the real values locally. Local AIs always get values. Attached files are only sent to a cloud AI after you allow it each time.'),
    el('h3', { text: 'Form filling' }),
    el('div', {}, el('label', {}, check(s.useTemplates !== false, (v) => save({ useTemplates: v })), ' Remember which profile field goes where on each portal page (saved templates; no personal values stored)'), ' ', tplNote, ' ', el('button', { text: 'Forget templates', onclick: async () => { await aib.invoke('templates:clear'); tplNote.textContent = '0 portal pages remembered'; } })),
    el('div', {}, el('label', {}, check(s.continueAfterNext !== false, (v) => save({ continueAfterNext: v })), ' After I confirm a "Next" click, scan the next page and show a new review (multi-step forms)')),
    el('div', {}, el('label', {}, check(s.autoScanOnNavigate, (v) => save({ autoScanOnNavigate: v })), ' Tell me when a page with a form loads')),
    el('h3', { text: 'Documents & OCR' }),
    el('div', {}, 'Text recognition for photos and scanned PDFs (offline, on this PC): ', (() => { const sel = el('select', { onchange: () => save({ ocrLangs: sel.value }) }, el('option', { value: 'eng', text: 'English' }), el('option', { value: 'eng+hin', text: 'English + Hindi (slower)' })); sel.value = s.ocrLangs === 'eng+hin' ? 'eng+hin' : 'eng'; return sel; })()),
    el('h3', { text: 'Appearance' }),
    el('div', {}, el('label', {}, check(!!s.animatedTaskbarIcon, (v) => save({ animatedTaskbarIcon: v })), ' Animated taskbar icon (cycles a few frames slowly while Jiv is open; the .exe and shortcut icons always stay still)')),
    el('h3', { text: 'On launch' }),
    el('div', {}, el('label', {}, check(s.startupDetect, (v) => save({ startupDetect: v })), ' Detect local AI servers when the app opens')),
    el('div', {}, el('label', {}, check(s.startupResearch.enabled, (v) => save({ startupResearch: { ...s.startupResearch, asked: true, enabled: v } })), ' Check official visa pages for changes when the app opens (read-only, at most once a day)'), ' ', el('button', { text: 'Check now', onclick: () => { closeModal(); runResearch(); } })),
    el('div', {}, el('label', {}, check(s.update.checkOnLaunch, (v) => save({ update: { checkOnLaunch: v } })), ' Check for Jiv Browser updates when the app opens'), ' ', el('button', { text: 'Updates…', onclick: openUpdates })),
    el('h3', { text: 'About' }),
    el('p', { class: 'note', text: `Jiv Browser ${s.version} · Key/profile encryption: ${s.encryptionMode === 'os' ? ((s.secretStore && s.secretStore.label) || 'OS key store') + ' (safeStorage)' : 'FALLBACK (OS encryption unavailable, key stored next to data: weaker)'} · Knowledge base: ${kbStats.countries} countries, ${kbStats.documents} document rows, ${kbStats.guides} form guides (built ${kbStats.builtAt})` }),
  ));
}

async function runDetect(box) {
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
        sys(`Connected to ${f.name}${prov.model ? ' using ' + prov.model : ''}.`);
        const card = document.getElementById('connect-ai');
        if (card) await card.redraw();
      } })));
  }
  return wrap;
}

// ---------- profile ----------
async function loadSchema() {
  const groups = await aib.invoke('profile:schema');
  for (const g of groups) for (const [key, label, t] of g.fields) state.fields.set(key, { key, label, options: Array.isArray(t) ? t : null, type: t, group: g.title });
  return groups;
}
async function openProfile() {
  const [groups, profile] = await Promise.all([loadSchema(), aib.invoke('profile:get')]);
  const inputs = {};
  const body = el('div', {},
    el('div', { class: 'row' }, el('p', { class: 'note grow', text: 'Stored encrypted on this PC only and used to fill forms. Enter names exactly as in your passport.' }),
      el('button', { text: '📥 Import from file…', onclick: importFromFile }), el('button', { text: '💬 Ask me what is missing', onclick: () => { closeModal(); startInterview(); } })));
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
async function openPortals() {
  const guides = await aib.invoke('kb:guides');
  const body = el('div', {}, el('p', { class: 'note', text: 'Official portals from the bundled research. Look-alike sites charge extra and may steal data.' }));
  for (const g of guides) {
    body.append(el('div', { class: 'card' }, el('b', { text: g.title }), el('div', { class: 'note', text: (g.overview || '').slice(0, 300) }),
      el('div', { class: 'row', style: 'margin-top:6px' }, g.sources.slice(0, 5).map((s) => el('button', { text: s.label.slice(0, 50), title: s.url, onclick: () => { closeModal(); navigate(s.url); } })))));
  }
  openModal('Official visa portals', body);
}
$('#btn-guides').onclick = openPortals;

// ---------- fill flow ----------
async function startFill(instruction, mode) {
  if (state.busy) return; state.busy = true;
  const thinking = sys(mode === 'quick' ? 'Matching fields with your profile…' : 'Reading the form and mapping fields…');
  try {
    const r = await aib.invoke('agent:plan', { instruction, mode });
    thinking.remove();
    if ($('#dock').classList.contains('collapsed')) setCollapsed(false);
    showReview(r);
  } catch (e) { thinking.remove(); sys('Could not plan: ' + cleanErr(e) + (mode === 'quick' || mode === 'job' ? '' : ' · Falling back to built-in matching.'), true); if (mode !== 'quick' && mode !== 'job') { state.busy = false; return startFill(instruction, 'quick'); } } finally { state.busy = false; }
}
$('#btn-fill').onclick = () => startFill();
$('#btn-job-fill').onclick = () => startFill(undefined, 'job');
$('#btn-job-apply').onclick = () => aib.invoke('tabs:new', { url: 'jiv://apply' }).catch(e => sys(cleanErr(e), true));

function showReview(r) {
  state.lastPlan = r;
  const box = $('#review'); box.textContent = ''; box.hidden = false;
  box.append(el('div', { class: 'rev-bar' }, el('b', { text: `Review ${r.plan.length} proposed value(s)` }), el('span', { class: 'note', text: `${r.provider}${r.usedAI ? '' : ' (no AI used)'} · ${r.page.title || r.page.url}` })));
  for (const w of r.warnings || []) box.append(el('div', { class: 'warnbox', text: '⚠ ' + w }));
  if (r.page.hasCaptcha) box.append(el('div', { class: 'warnbox', text: '⚠ This page has a CAPTCHA. Solve it yourself; the assistant will not touch it.' }));
  if (r.notes) box.append(el('div', { class: 'note', text: '💡 ' + r.notes }));
  const rows = [];
  const tbl = el('table', {}, el('tr', {}, el('th', { text: '✓' }), el('th', { text: 'Field' }), el('th', { text: 'Value' }), el('th', { text: 'Conf.' }), el('th', { text: 'Why' })));
  for (const p of r.plan) {
    const cb = el('input', { type: 'checkbox', checked: !r.jobMode && (p.confidence ?? 1) >= 0.5 });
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
  if (unf.length && !r.jobMode) box.append(el('div', { class: 'note' }, `Not filled (${unf.length}): ${unf.map((u) => u.label || u.fid).slice(0, 15).join(', ')} `, el('button', { text: 'Ask me for missing details', onclick: () => startInterview() })));
  const blocked = (r.unfilled || []).filter((u) => u.blocked && u.kind !== 'file');
  if (blocked.length) box.append(el('div', { class: 'note', text: `🔒 You must fill these yourself: ${blocked.map((u) => `${u.label || u.fid} (${u.blocked})`).join(', ')}` }));
  const uploads = (r.unfilled || []).filter((u) => u.kind === 'file');
  if (uploads.length) box.append(el('div', { class: 'uploads' }, el('b', { text: '📎 File uploads (you choose each file and approve each upload):' }),
    uploads.map((u) => uploadRow(u))));
  box.append(el('div', { class: 'rev-bar' },
    el('button', { class: 'primary', text: 'Fill selected', onclick: async () => {
      const items = rows.filter((x) => x.cb.checked).map((x) => ({ ...x.p, value: x.val.value, confidence: x.p.confidence }));
      if (!items.length) { sys('Select at least one proposed field first.'); return; }
      let res; try { res = await aib.invoke('agent:fill', items); } catch (e) { sys(cleanErr(e), true); return; }
      const ok = res.results.filter((x) => x.ok).length; const bad = res.results.filter((x) => !x.ok);
      box.hidden = true;
      const acts = r.page.navButtons.slice(0, 2).map((b) => el('button', { text: `Go: ${b.text}`, onclick: () => clickNav(b.bid) }));
      addMsg('assistant', `Filled ${ok} field(s) (green = filled, amber = please double-check${bad.length ? ', red = failed' : ''}).${bad.length ? `\nCould not fill: ${bad.map((b) => b.fid + ' (' + b.error + ')').join(', ')}` : ''}${res.rejected.length ? `\nRejected by safety checks: ${res.rejected.map((x) => x.reason).join('; ')}` : ''}\n\nPlease review every value on the page.${r.page.finalButtons.length ? ` When you are sure, click "${r.page.finalButtons[0]}" yourself. I never submit or pay.` : ' I never submit or pay.'}`, { actions: acts });
    } }),
    el('button', { text: 'Select all', onclick: () => rows.forEach((x) => { x.cb.checked = true; }) }),
    el('button', { text: 'Clear highlights', onclick: () => aib.invoke('agent:clear') }),
    el('button', { text: 'Close', onclick: () => { box.hidden = true; } })));
}

function uploadRow(u) {
  const info = el('span', { class: 'note' });
  const row = el('div', { class: 'uprow', 'data-fid': u.fid }, el('span', { class: 'uplabel', text: u.label || u.fid }), info);
  const go = async (docId) => {
    info.textContent = 'Waiting for your choice…';
    try {
      const res = await aib.invoke('upload:pick', { fid: u.fid, docId });
      info.textContent = res.ok ? `✅ ${res.file}` : (res.cancelled ? '' : `⚠ ${res.message || 'not uploaded'}`);
      if (res.ok) sys(res.message + (res.problems && res.problems.length ? ' ⚠ ' + res.problems.join(' ') : ''));
    } catch (e) { info.textContent = '⚠ ' + cleanErr(e); }
  };
  const btn = el('button', { text: 'Prepare upload', onclick: async () => {
    btn.disabled = true;
    try {
      const p = await aib.invoke('upload:prepare', u.fid);
      info.textContent = `Accepts: ${p.types}${p.max ? ` · max ${p.max}` : ''}${p.docType ? ` · looks like: ${p.docType.replace('_', ' ')}` : ''}. The field is highlighted on the page.`;
      btn.remove();
      row.append(el('button', { class: 'primary', text: 'Choose file…', onclick: () => go() }),
        ...p.suggestions.map((sg) => el('button', { text: `Use ${sg.name}${sg.problems.length ? ' ⚠' : ''}`, title: sg.problems.join(' ') || 'One of the files you attached in the chat', onclick: () => go(sg.docId) })));
    } catch (e) { btn.disabled = false; info.textContent = '⚠ ' + cleanErr(e); }
  } });
  row.append(btn);
  return row;
}

async function clickNav(bid) {
  const r = await aib.invoke('agent:click', { bid, confirmed: false });
  if (r.needsConfirm) {
    if (!confirm(`Click "${r.text}" on the page?`)) return;
    const r2 = await aib.invoke('agent:click', { bid, confirmed: true });
    if (!r2.ok) return sys(r2.error || 'Click failed', true);
    if (state.settings && state.settings.continueAfterNext !== false) {
      sys('Moving to the next step. I will scan it and show a new review.');
      setTimeout(() => startFill(), 1200);
    }
  } else if (!r.ok) sys(r.error, true);
}

// ---------- attachments / file analysis ----------
$('#btn-page-export').onclick = async () => {
  const button = $('#btn-page-export');
  button.disabled = true;
  const status = el('p', { role: 'status', text: 'Scanning page…' });
  const body = el('div', {}, status);
  openModal('Scan and export page', body);
  try {
    const page = await aib.invoke('pageExport:scan');
    status.textContent = page.title + ' · ' + page.blocks + ' text blocks · ' + page.tables + ' tables' + (page.truncated ? ' · Capture limit reached' : '');
    const feedback = el('p', { role: 'status' });
    const choices = el('div', { class: 'row' });
    const buttons = [['docx', 'Word'], ['pdf', 'PDF'], ['xlsx', 'Excel'], ['chat', 'Attach to AI chat']].map(([format, label]) => el('button', { text: label, onclick: async () => {
      buttons.forEach((b) => { b.disabled = true; });
      feedback.textContent = format === 'chat' ? 'Attaching…' : 'Exporting…';
      try {
        const result = await aib.invoke('pageExport:use', { id: page.id, format });
        if (format === 'chat') {
          state.attached.push(result);
          renderAttachments();
          closeModal();
          setCollapsed(false);
          $('#input').focus();
        } else feedback.textContent = result ? 'Saved ' + result : 'Save cancelled.';
      } catch (e) { feedback.textContent = cleanErr(e); }
      finally { buttons.forEach((b) => { b.disabled = false; }); }
    } }));
    choices.append(...buttons);
    body.append(choices, el('p', { class: 'note', text: 'Captures text and tables loaded in the main page. Long attachments may be shortened to fit the AI context.' }), feedback);
  } catch (e) { status.textContent = cleanErr(e); }
  finally { button.disabled = false; }
};

function renderAttachments() {
  const box = $('#attachments'); box.textContent = '';
  for (const a of state.attached) {
    box.append(el('span', { class: 'chip' + (a.busy ? ' busy' : '') + (a.error ? ' err' : ''), title: a.error || (a.warnings || []).join(' ') || a.preview || '' },
      el('span', { text: a.busy ? '⏳' : a.error ? '⚠' : a.kind === 'image' ? '🖼' : a.kind === 'pdf' ? '📕' : '📄' }),
      el('span', { class: 'n', text: a.name }),
      a.busy && a.progress && el('span', { class: 'k prog', text: a.progress }),
      a.busy && a.pct != null && el('span', { class: 'bar' }, (() => { const i = el('i'); i.style.width = `${Math.max(4, Math.min(100, a.pct))}%`; return i; })()),
      !a.busy && !a.error && a.ocrPages && el('span', { class: 'k ocr', title: `Scanned pages read with OCR (confidence ${a.ocrConfidence}%)`, text: `OCR ${a.ocrPages}p` }),
      !a.busy && !a.error && el('span', { class: 'k', text: a.docType && a.docType !== 'details' ? a.docType.replace('_', ' ') : `${Math.round(a.chars / 100) / 10}k chars` }),
      !a.busy && el('button', { title: 'Remove', text: '✕', onclick: () => { state.attached = state.attached.filter((x) => x !== a); if (a.id) aib.invoke('files:remove', a.id); renderAttachments(); } })));
  }
 
}
// OCR / extraction progress (scanned PDFs: render page -> OCR page), shown on the file chip
const STAGE = { read: 'Reading…', render: 'Rendering', ocr: 'OCR', done: '' };
function progressText(p) { return p.stage === 'read' ? STAGE.read : p.of ? `${STAGE[p.stage] || p.stage} page ${p.page}/${p.of}${p.stage === 'ocr' && p.pct != null ? ' · ' + p.pct + '%' : ''}` : (STAGE[p.stage] || ''); }
aib.on('files:progress', (p) => {
  if (!p || p.stage === 'done') return;
  let a = state.attached.find((x) => x.busy && x.token === p.token);
  if (!a && String(p.token).startsWith('pick:')) { a = { name: p.name, busy: true, token: p.token, pick: true }; state.attached.push(a); }
  if (!a) return;
  a.progress = progressText(p); a.pct = p.pct; renderAttachments();
});
let tokenN = 0;
async function ingestFile(file) {
  const ph = { name: file.name, busy: true, token: `drop:${Date.now()}:${tokenN++}` }; state.attached.push(ph); renderAttachments();
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    const r = await aib.invoke('files:ingest', { name: file.name, bytes: buf, token: ph.token });
    Object.assign(ph, r, { busy: false, progress: null, pct: null });
  } catch (e) { Object.assign(ph, { busy: false, error: cleanErr(e) }); sys(`Could not read ${file.name}: ${cleanErr(e)}`, true); }
  renderAttachments();
  return ph;
}
async function afterAttach(list) {
  const ok = list.filter((x) => x.id);
  if (!ok.length) return;
  const pass = ok.filter((x) => x.docType === 'passport');
  addMsg('assistant', `Read ${ok.length} file(s): ${ok.map((x) => `**${x.name}**${x.docType && x.docType !== 'details' ? ' (' + x.docType.replace('_', ' ') + ')' : ''}`).join(', ')}.${pass.some((p) => p.mrzValid) ? ' The passport MRZ was read and its check digits are valid.' : ''}${ok.some((x) => x.warnings && x.warnings.length) ? '\n⚠ ' + ok.flatMap((x) => x.warnings).join(' ') : ''}\nAsk me anything about them, or add the details to your profile.`, {
    actions: [el('button', { class: 'primary', text: '📥 Add to my profile (review first)', onclick: () => runImport(ok.map((x) => x.id)) }), el('button', { text: 'Summarise', onclick: () => sendChat('Summarise the attached file(s) and list the key facts.') }), el('button', { text: 'Check my documents', onclick: openChecklist })],
  });
}
$('#attach').onclick = async () => {
  const r = await aib.invoke('files:pick');
  state.attached = state.attached.filter((x) => !x.pick);
  const before = state.attached.length;
  for (const x of r) state.attached.push(x.error ? { name: x.name, error: x.error } : x);
  renderAttachments();
  if (state.attached.length > before) afterAttach(r);
};
(() => {
  let depth = 0;
  const dz = $('#dropzone');
  document.addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { depth++; dz.hidden = false; if ($('#dock').classList.contains('collapsed')) setCollapsed(false); } });
  document.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) dz.hidden = true; });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', async (e) => {
    e.preventDefault(); depth = 0; dz.hidden = true;
    const fl = [...(e.dataTransfer && e.dataTransfer.files || [])].slice(0, 10);
    const out = []; for (const f of fl) out.push(await ingestFile(f));
    afterAttach(out);
  });
})();

// ---------- import review (files -> profile) ----------
async function importFromFile() {
  const r = await aib.invoke('files:pick');
  state.attached = state.attached.filter((x) => !x.pick);
  const ok = r.filter((x) => x.id);
  for (const x of r) state.attached.push(x.error ? { name: x.name, error: x.error } : x);
  renderAttachments();
  if (ok.length) runImport(ok.map((x) => x.id));
}
async function runImport(fileIds) {
  if (!fileIds.length) return sys('Attach a file first (📎).', true);
  const t = sys('Reading your details and matching them to the profile…');
  try {
    const r = await aib.invoke('import:propose', { fileIds, useAI: true });
    t.remove();
    showProposalReview(r.proposals, { title: 'Review imported details', notes: r.notes, aiUsed: r.aiUsed, files: r.files, missing: r.missing });
  } catch (e) { t.remove(); sys('Import failed: ' + cleanErr(e), true); }
}
function showProposalReview(proposals, { title, notes = [], aiUsed, files = [], missing = [] }) {
  const rows = [];
  const body = el('div', {},
    el('p', { class: 'note', text: `${proposals.length} value(s) found${files.length ? ' in ' + files.map((f) => f.name).join(', ') : ''}. ${aiUsed ? 'AI clean-up was used; ' : ''}Nothing is saved until you click Save. Ticked rows replace the current value.` }),
    notes.map((n) => el('div', { class: 'warnbox', text: n })));
  if (!proposals.length) body.append(el('div', { class: 'warnbox', text: 'No profile values were recognised. Try a clearer scan, a different file or let the assistant ask you.' }));
  const tbl = el('table', {}, el('tr', {}, el('th', { text: '✓' }), el('th', { text: 'Field' }), el('th', { text: 'New value' }), el('th', { text: 'Current' }), el('th', { text: 'Conf.' }), el('th', { text: 'Source' })));
  for (const p of proposals) {
    const cb = el('input', { type: 'checkbox', checked: !p.same && (p.confidence >= 0.6) });
    const val = p.options ? el('select', {}, p.options.map((o) => el('option', { value: o, selected: o === p.value, text: o })), p.options.includes(p.value) ? null : el('option', { value: p.value, selected: true, text: p.value })) : el('input', { type: 'text', value: p.value });
    const c = p.confidence; const cl = c >= 0.8 ? 'hi' : c >= 0.6 ? 'mid' : 'lo';
    tbl.append(el('tr', { class: p.same ? 'same' : '' }, el('td', {}, cb), el('td', {}, el('div', { text: p.label }), el('div', { class: 'note', text: p.group + (p.sensitive ? ' · 🔒 sensitive' : '') })), el('td', {}, val, p.alternatives && p.alternatives.length ? el('div', { class: 'note', text: 'also seen: ' + p.alternatives.slice(0, 3).join(' | ') }) : null, p.note ? el('div', { class: 'note', text: p.note }) : null),
      el('td', { class: 'note', text: p.current || '—' }), el('td', {}, el('span', { class: 'conf ' + cl, text: Math.round(c * 100) + '%' })), el('td', { class: 'note', text: p.source })));
    rows.push({ p, cb, val });
  }
  body.append(tbl);
  if (missing.length) body.append(el('div', { class: 'note', style: 'margin-top:8px', text: `Still missing after this import: ${missing.map((k) => (state.fields.get(k) || { label: k }).label).join(', ')}` }));
  const status = el('span', { class: 'note' });
  body.append(el('div', { class: 'row', style: 'margin-top:12px' },
    el('button', { class: 'primary', text: 'Save selected to my profile', onclick: async () => {
      const values = {}; for (const x of rows) if (x.cb.checked && x.val.value.trim()) values[x.p.key] = x.val.value.trim();
      const r = await aib.invoke('profile:merge', values);
      closeModal();
      addMsg('assistant', `Saved ${r.saved} value(s) to your profile (encrypted on this PC).${missing.length ? ` ${missing.length} important field(s) are still empty.` : ''}`, { actions: missing.length ? [el('button', { class: 'primary', text: '💬 Ask me for the missing ones', onclick: () => startInterview() })] : [] });
    } }),
    el('button', { text: 'Select all', onclick: () => rows.forEach((x) => { x.cb.checked = true; }) }),
    el('button', { text: 'Select none', onclick: () => rows.forEach((x) => { x.cb.checked = false; }) }),
    el('button', { text: 'Cancel', onclick: closeModal }), status));
  openModal(title, body);
}

// ---------- interview: the assistant asks for missing fields ----------
async function startInterview() {
  if (!state.fields.size) await loadSchema();
  state.interview = { collected: [], skip: [] };
  addMsg('assistant', 'I will ask for the details your profile is missing, one at a time. Answer in the box below, or press Skip. Nothing is saved until you review it.');
  askNext();
}
async function askNext() {
  const iv = state.interview; if (!iv) return;
  const q = await aib.invoke('interview:next', { skip: [...iv.skip, ...iv.collected.map((c) => c.key)] });
  if (q.done || iv.collected.length >= 40) return finishInterview();
  iv.current = q;
  const acts = [];
  if (q.options) for (const o of q.options.slice(0, 8)) acts.push(el('button', { text: o, onclick: () => answerInterview(o) }));
  acts.push(el('button', { text: 'Skip', onclick: () => { iv.skip.push(q.key); askNext(); } }));
  acts.push(el('button', { class: 'primary', text: `Review & save (${iv.collected.length})`, onclick: finishInterview }));
  addMsg('assistant', `${q.question}  (${q.remaining} left)`, { actions: acts });
  $('#input').placeholder = `Answer: ${q.label}`; $('#input').focus();
}
async function answerInterview(text) {
  const iv = state.interview; const q = iv.current; if (!q) return;
  addMsg('user', text);
  const r = await aib.invoke('interview:answer', { key: q.key, text });
  if (!r.ok) { sys(r.error, true); return; }
  iv.collected.push({ key: q.key, value: r.value, label: q.label, group: q.group, options: q.options, source: 'You (chat)', confidence: 1, note: r.note, current: '' });
  iv.current = null; askNext();
}
function finishInterview() {
  const iv = state.interview; state.interview = null; $('#input').placeholder = 'Message Jiv';
  if (!iv || !iv.collected.length) return addMsg('assistant', 'Okay, stopped. Nothing was changed.');
  showProposalReview(iv.collected, { title: 'Review your answers' });
}

// ---------- updates ----------
function updateLine(u) {
  if (!u) return '';
  const s = { idle: 'Not checked yet', checking: 'Checking…', 'up-to-date': 'You have the latest version', available: `Version ${u.available && u.available.version} is available`, downloading: `Downloading… ${u.percent || 0}%`, ready: 'Downloaded and verified: ready to install', error: 'Error: ' + (u.error || '') }[u.status] || u.status;
  return s;
}
aib.on('update:status', (u) => {
  const prev = state.update; state.update = u;
  $('#update-dot').hidden = !(u.status === 'available' || u.status === 'ready');
  if (u.status === 'available' && (!prev || prev.status !== 'available')) addMsg('assistant', `Jiv Browser ${u.available.version} is available (you have ${u.currentVersion}). I can show the release notes; nothing is installed without your confirmation.`, { expand: false, actions: [el('button', { class: 'primary', text: 'Review update', onclick: openUpdates })] });
  if (!$('#modal').hidden && $('#upd-status')) renderUpdateStatus();
});
function renderUpdateStatus() {
  const u = state.update; const box = $('#upd-status'); if (!box || !u) return;
  box.textContent = '';
  box.append(el('div', { class: 'row' }, el('b', { text: `Installed: ${u.currentVersion}` }), el('span', { class: 'note', text: u.feed ? `Feed: ${u.feed.provider === 'github' ? 'GitHub ' + u.feed.owner + '/' + u.feed.repo : u.feed.url}` : 'No feed configured' }), el('span', { class: 'grow' }), el('span', { class: u.status === 'error' ? 'bad' : u.status === 'ready' || u.status === 'up-to-date' ? 'ok' : '', text: updateLine(u) })));
  if (u.status === 'downloading') box.append(el('div', { class: 'progress', style: 'margin-top:6px' }, el('div', { style: `width:${u.percent || 0}%` })));
  if (u.available) box.append(el('div', { class: 'card' }, el('b', { text: `${u.available.releaseName || 'Version ' + u.available.version}${u.available.releaseDate ? ' · ' + String(u.available.releaseDate).slice(0, 10) : ''}` }), el('div', { class: 'note', style: 'white-space:pre-wrap', text: u.available.notes || '(no release notes)' })));
  const btns = el('div', { class: 'row', style: 'margin-top:6px' },
    el('button', { text: 'Check for updates', disabled: !u.feed || u.status === 'checking' || u.status === 'downloading', onclick: () => aib.invoke('update:check').catch((e) => sys(cleanErr(e), true)) }),
    u.status === 'available' && el('button', { class: 'primary', text: 'Download & verify', onclick: () => aib.invoke('update:download').catch((e) => sys(cleanErr(e), true)) }),
    u.status === 'ready' && el('button', { class: 'primary', text: 'Install and restart…', onclick: async () => { const r = await aib.invoke('update:install'); if (r.cancelled) sys('Update not installed.'); } }),
    !u.signingKeys && el('span', { class: 'bad note', text: 'No release signing key is embedded in this build.' }));
  box.append(btns);
  if (u.downloaded) box.append(el('div', { class: 'note mono', text: `SHA-256 ${u.downloaded.sha256} · ${u.downloaded.signature}` }));
}
async function openUpdates() {
  state.update = await aib.invoke('update:status');
  await refreshProviders();
  const c = state.update.config;
  const prov = el('select', {}, [['none', 'Not configured'], ['github', 'GitHub Releases'], ['generic', 'Generic HTTPS URL']].map(([v, t]) => el('option', { value: v, selected: c.provider === v, text: t })));
  const owner = el('input', { value: c.owner, placeholder: 'owner' }); const repo = el('input', { value: c.repo, placeholder: 'repository' });
  const url = el('input', { value: c.url, placeholder: 'https://updates.example.com/jiv/', class: 'grow' });
  const reqSig = el('input', { type: 'checkbox', checked: c.requireSignature !== false });
  const onLaunch = el('input', { type: 'checkbox', checked: c.checkOnLaunch !== false });
  const ghRow = el('div', { class: 'row' }, 'Owner', owner, 'Repo', repo); const urlRow = el('div', { class: 'row' }, 'Feed URL', url);
  const sync = () => { ghRow.style.display = prov.value === 'github' ? '' : 'none'; urlRow.style.display = prov.value === 'generic' ? '' : 'none'; };
  prov.onchange = sync; sync();
  const saved = el('span', { class: 'note' });
  const sum = el('input', { placeholder: 'Optional: SHA-256 or SHA-512 from the official release page', class: 'grow mono' });
  const vres = el('div');
  openModal('Update Jiv Browser', el('div', {},
    el('div', { id: 'upd-status', class: 'card' }),
    el('h3', { text: '1 · Automatic update (from the update feed)' }),
    el('p', { class: 'note', text: 'Jiv Browser checks the feed, shows you the release notes, downloads only when you click, verifies the SHA-512 and the Jiv release signature, and asks before installing. Your profile and settings are kept.' }),
    el('div', { class: 'card' }, el('div', { class: 'row' }, 'Source', prov), ghRow, urlRow,
      el('div', {}, el('label', {}, onLaunch, ' Check when Jiv Browser starts')),
      el('div', {}, el('label', {}, reqSig, ' Require a valid Jiv release signature (recommended)')),
      el('div', { class: 'row' }, el('button', { class: 'primary', text: 'Save feed', onclick: async () => { await aib.invoke('settings:save', { update: { provider: prov.value, owner: owner.value, repo: repo.value, url: url.value, requireSignature: reqSig.checked, checkOnLaunch: onLaunch.checked } }); state.update = await aib.invoke('update:status'); renderUpdateStatus(); saved.textContent = state.update.feed ? 'Saved.' : 'Saved, but the feed is incomplete (GitHub owner/repo or an https:// URL).'; } }), saved)),
    el('h3', { text: '2 · Install update from a file' }),
    el('p', { class: 'note', text: 'Pick a Jiv Browser installer (.exe) you downloaded. It is installed only if it is verified: a matching .sig.json signature file next to it, the SHA-512 listed in the official update feed, or a checksum you paste from the official release page. Older versions are refused.' }),
    el('div', { class: 'card' }, el('div', { class: 'row' }, sum, el('button', { class: 'primary', text: 'Choose installer & verify…', onclick: async () => {
      vres.textContent = 'Verifying…';
      try { const r = await aib.invoke('update:verifyFile', { checksum: sum.value.trim() || undefined }); renderVerify(vres, r); } catch (e) { vres.textContent = ''; vres.append(el('div', { class: 'badbox', text: cleanErr(e) })); }
    } })), vres),
    el('h3', { text: '3 · Reinstall (download and run the installer)' }),
    el('p', { class: 'note', text: 'You can always download "Jiv-Browser-Setup-<version>.exe" from the official release page and run it. It installs over the existing copy and keeps your data in %APPDATA%\\Jiv Browser (profile, keys, settings). Close Jiv Browser first.' }),
    el('h3', { text: 'Ask the assistant' }),
    el('p', { class: 'note', text: 'Type "check for updates" or "what is new?" in the chat. The assistant can check the feed and explain the release notes, but only you can start an install, and the app itself verifies every package.' }),
  ));
  renderUpdateStatus();
}
function renderVerify(box, r) {
  box.textContent = '';
  if (r.cancelled) return;
  box.append(el('div', { class: r.ok ? 'okbox' : 'badbox', text: r.ok ? `✔ Verified ${r.file} (version ${r.version || '?'}) by ${r.method === 'ed25519' ? 'Jiv release signature' : r.method === 'feed' ? 'the update feed SHA-512' : 'your checksum'}.` : `✖ Not verified: ${r.file}. It will not be installed.` }));
  for (const x of r.reasons || []) box.append(el('div', { class: 'note bad', text: '• ' + x }));
  for (const x of r.warnings || []) box.append(el('div', { class: 'note', text: '⚠ ' + x }));
  box.append(el('div', { class: 'note mono', text: `SHA-256 ${r.sha256}` }));
  if (r.ok && r.token) box.append(el('button', { class: 'primary', text: 'Install this update…', onclick: async () => { try { const x = await aib.invoke('update:installFile', r.token); if (x.cancelled) sys('Update not installed.'); } catch (e) { sys(cleanErr(e), true); } } }));
}
$('#btn-update').onclick = openUpdates;

// ---------- checklist ----------
async function openChecklist(opts = {}) {
  const r = await aib.invoke('checklist:get', opts);
  const countrySel = el('select', {}, el('option', { value: '', text: 'Choose destination…' }), r.countries.map((c) => el('option', { value: c, selected: c === r.country, text: c })));
  countrySel.onchange = () => openChecklist({ country: countrySel.value });
  const body = el('div', {}, el('div', { class: 'row' }, 'Destination', countrySel,
    r.categories && el('select', { onchange: (e) => openChecklist({ country: r.country, category: e.target.value }) }, r.categories.map((c) => el('option', { value: c, selected: c === r.category, text: c }))),
    el('span', { class: 'grow' }), el('button', { text: '📎 Attach documents', onclick: () => { closeModal(); $('#attach').click(); } })));
  if (r.needCountry) body.append(el('p', { class: 'note', text: 'Pick a destination (or set it in your profile).' }));
  if (r.error) body.append(el('div', { class: 'warnbox', text: r.error }));
  if (r.items) {
    body.append(el('div', { class: 'row', style: 'margin:10px 0' }, el('b', { text: `${r.summary.done} of ${r.summary.required} required documents covered` }), el('div', { class: 'progress grow' }, el('div', { style: `width:${r.summary.required ? Math.round(100 * r.summary.done / r.summary.required) : 0}%` }))));
    for (const c of r.checks) body.append(el('div', { class: c.level === 'ok' ? 'okbox' : c.level === 'danger' ? 'badbox' : 'warnbox', text: c.text }));
    for (const it of r.items) {
      const cb = el('input', { type: 'checkbox', checked: it.status === 'done', title: 'I have this', onchange: async (e) => { await aib.invoke('checklist:tick', { country: r.country, category: r.category, id: it.id, value: e.target.checked }); openChecklist({ country: r.country, category: r.category }); } });
      body.append(el('div', { class: 'cl-item' }, el('span', { class: 'st ' + it.status, text: it.status === 'missing' ? '○' : '✓' }),
        el('div', { class: 'grow' }, el('div', { text: it.text + (it.conditional ? ' (if applicable)' : '') }), it.matchedFiles.length ? el('div', { class: 'note ok', text: 'Found in: ' + it.matchedFiles.join(', ') }) : null), el('label', { class: 'note' }, cb, ' I have it')));
    }
    if (r.photo) body.append(el('p', { class: 'note', text: '📷 Photo: ' + r.photo }));
    body.append(el('p', { class: 'note' }, `Source: ${r.sourceType || 'research'} (checked ${r.lastChecked || '?'}). The official checklist always wins: `, el('a', { href: '#', text: r.source, onclick: (e) => { e.preventDefault(); closeModal(); navigate(r.source); } })));
  }
  openModal('Document checklist', body);
}
$('#btn-checklist').onclick = () => openChecklist();

// ---------- reminders ----------
async function openReminders() {
  const list = await aib.invoke('reminders:list');
  const alerts = await aib.invoke('alerts:get');
  const title = el('input', { placeholder: 'e.g. Biometrics appointment', class: 'grow' }); const date = el('input', { type: 'date' }); const note = el('input', { placeholder: 'note (optional)' });
  const body = el('div', {}, alerts.map((a) => el('div', { class: a.level === 'danger' ? 'badbox' : a.level === 'warn' ? 'warnbox' : 'okbox', text: a.text })),
    el('div', { class: 'row card' }, title, date, note, el('button', { class: 'primary', text: 'Add reminder', onclick: async () => { try { await aib.invoke('reminders:add', { title: title.value, date: date.value, note: note.value }); openReminders(); } catch (e) { sys(cleanErr(e), true); } } })));
  if (!list.length) body.append(el('p', { class: 'note', text: 'No reminders yet. You can also type "remind me to book biometrics on 2026-11-05" in the chat.' }));
  for (const r of list.sort((a, b) => a.date.localeCompare(b.date))) {
    body.append(el('div', { class: 'cl-item' }, el('input', { type: 'checkbox', checked: r.done, onchange: async () => { await aib.invoke('reminders:toggle', r.id); openReminders(); } }),
      el('div', { class: 'grow', style: r.done ? 'text-decoration:line-through;opacity:.6' : '' }, el('b', { text: r.date.replace('T', ' ') }), ' ', r.title, r.note ? el('div', { class: 'note', text: r.note }) : null),
      el('button', { class: 'danger', text: 'Delete', onclick: async () => { await aib.invoke('reminders:remove', r.id); openReminders(); } })));
  }
  body.append(el('p', { class: 'note', text: 'Reminders are stored encrypted on this PC. Windows notifications appear while Jiv Browser is running.' }));
  openModal('Reminders', body);
}
aib.on('alerts', (alerts) => {
  for (const a of alerts) { if (state.alertsShown.has(a.id)) continue; state.alertsShown.add(a.id); sys('⏰ ' + a.text, a.level !== 'info'); }
});

// ---------- chat ----------
function actionButtons(actions, text) {
  return (actions || []).map((a) => {
    if (a.type === 'fill_form') return el('button', { class: 'primary', text: '✨ Fill this form', onclick: () => startFill(text) });
    if (a.type === 'scan') return el('button', { text: 'Scan page', onclick: () => startFill(text) });
    if (a.type === 'navigate') return el('button', { text: `Open ${a.url.slice(0, 60)}`, onclick: () => navigate(a.url) });
    if (a.type === 'click') return el('button', { text: `Click button ${a.bid}`, onclick: () => clickNav(a.bid) });
    if (a.type === 'import_files') return el('button', { class: 'primary', text: '📥 Add file details to my profile', onclick: () => runImport(state.attached.filter((x) => x.id).map((x) => x.id)) });
    if (a.type === 'ask_missing') return el('button', { text: '💬 Ask me for missing details', onclick: () => startInterview() });
    if (a.type === 'open_checklist') return el('button', { text: '☑ Open checklist', onclick: () => openChecklist() });
    if (a.type === 'add_reminder') return el('button', { text: `⏰ Add reminder: ${a.title} (${a.date})`, onclick: async (e) => { try { await aib.invoke('reminders:add', { title: a.title, date: a.date }); e.target.disabled = true; e.target.textContent = '✔ Reminder added'; } catch (err) { sys(cleanErr(err), true); } } });
    if (a.type === 'check_update') return el('button', { class: 'primary', text: '⇧ Check for updates', onclick: () => aiCheckUpdate() });
    if (a.type === 'open_updates') return el('button', { text: 'Open Updates', onclick: openUpdates });
    return null;
  }).filter(Boolean);
}
async function aiCheckUpdate() {
  const t = typing();
  try {
    const u = await aib.invoke('update:check');
    t.remove();
    if (u.status === 'available') addMsg('assistant', `Version ${u.available.version} is available (you have ${u.currentVersion}).\n\nRelease notes:\n${u.available.notes || '(none)'}\n\nI recommend updating if the notes include fixes you need. Download and install happen in the Updates panel, with verification and your confirmation.`, { actions: [el('button', { class: 'primary', text: 'Review & update', onclick: openUpdates })] });
    else addMsg('assistant', u.status === 'up-to-date' ? `You are on the latest version (${u.currentVersion}).` : `Could not check: ${u.error || u.status}.`, { actions: [el('button', { text: 'Open Updates', onclick: openUpdates })] });
  } catch (e) { t.remove(); addMsg('assistant', `I could not check for updates: ${cleanErr(e)}`, { actions: [el('button', { text: 'Set up updates', onclick: openUpdates })] }); }
}
// ---------- Jiv ITR (Indian income-tax return): deterministic, no AI call; main enforces every limit ----------
const ITR_FILL_RE = /\b(fill|auto-?fill|enter|type)\b[^.?!\n]{0,30}\b(itr|income[- ]?tax return|tax return)\b|\b(itr|income[- ]?tax return)\b[^.?!\n]{0,20}\b(fill|auto-?fill)\b/i;
const ITR_OPEN_RE = /^(open |start |show )?(jiv )?(itr|income[- ]?tax return)( (page|assistant|wizard|helper))?[.!]?$|^(help me )?file (my )?(itr|income[- ]?tax( return)?)\b/i;
function openItrPage() { aib.invoke('tabs:new', { url: 'jiv://itr' }).catch((e) => sys(cleanErr(e), true)); }
async function startItrFill() {
  const wait = typing();
  try {
    const r = await aib.invoke('itr:fill'); wait.remove();
    const L = [];
    L.push(`🧾 ${r.form || 'ITR'} – ${r.regime === 'old' ? 'old' : 'new'} regime${r.section ? ` – “${r.section}”` : ''}`);
    L.push(`Filled ${r.filled.length} box(es) (highlighted on the page):`); for (const f of r.filled) L.push(`• ${f.label}: ₹${f.value}`);
    if (r.needsUser.length) { L.push('', 'Needs you:'); for (const f of r.needsUser) L.push(`• ${f.label} – ${f.reason}`); }
    if (r.skipped.length) { L.push('', 'Skipped:'); for (const f of r.skipped) L.push(`• ${f.label} – ${f.reason}`); }
    if (r.guide.length) { L.push('', 'Do these yourself:'); for (const g of r.guide) L.push(`• ${g}`); }
    if (r.notClicked.length) L.push('', `Jiv did not press and never presses: ${r.notClicked.join(', ')}.`);
    if (r.fieldMapWarning) L.push('', '⚠ ' + r.fieldMapWarning);
    L.push('', 'Open the next section and press 🧾 ITR again. Before submitting, go through the checklist on jiv://itr. ' + r.disclaimer);
    addMsg('assistant', L.join('\n'), { actions: [el('button', { text: 'Open Jiv ITR', onclick: openItrPage })], warn: !!r.fieldMapWarning });
  } catch (e) { wait.remove(); addMsg('assistant', cleanErr(e), { warn: true, actions: [el('button', { text: 'Open Jiv ITR', onclick: openItrPage })] }); }
}
async function itrQuick() {
  let onPortal = false;
  try { const t = (await aib.invoke('tabs:list')) || []; const a = (Array.isArray(t) ? t : t.tabs || []).find((x) => x.active); onPortal = !!(a && /^https:\/\/([\w-]+\.)*incometax\.gov\.in\//i.test(a.url || '') || (a && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/[^?#]*jiv-itr-fixture\//i.test(a.url || ''))); } catch { /* ignore */ }
  if (onPortal) return startItrFill();
  addMsg('assistant', 'Jiv ITR prepares your income-tax return (AY 2026-27): guided questions, form recommendation and old-vs-new regime comparison. When your return is open on incometax.gov.in (you log in yourself), press 🧾 ITR or say “fill my ITR” to fill the open section. Jiv never submits, verifies or pays.', { actions: [el('button', { class: 'primary', text: 'Open Jiv ITR', onclick: openItrPage })] });
}
// ---------- Jiv Search in the panel ("search: …"): web search + summary made on this device; no AI, works in Normal mode ----------
const JIV_SEARCH_RE = /^\s*(?:jiv\s+)?search\s*:\s*(\S[\s\S]{0,398})$/i;
function citeLinks(item, sources) {
  const p = el('p');
  p.append(String(item.text || '') + ' ');
  for (const n of item.cites || []) { const s = sources.find((x) => x.n === n); if (s) p.append(el('a', { href: '#', class: 'cite', title: `${s.title} – ${s.domain}`, text: `[${n}]`, onclick: (e) => { e.preventDefault(); navigate(s.url); } })); }
  return p;
}
async function jivSearchChat(q) {
  addMsg('user', `search: ${q}`); $('#input').value = '';
  const m = addMsg('assistant', '🔎 Jiv Search: Searching…'); m.classList.add('jivsearch');
  const setText = (t) => { m.textContent = ''; m.append(t); };
  try {
    const job = await aib.invoke('jivsearch:start', { q });
    let p;
    for (;;) {
      p = await aib.invoke('jivsearch:poll', job.id);
      if (p.done) break;
      setText(`🔎 Jiv Search: ${p.status || 'Searching…'}`); await new Promise((r) => setTimeout(r, 200));
    }
    if (p.error) { setText(`Jiv Search: ${p.error.message}`); m.classList.add('warn'); return; }
    const r = p.result; const src = r.sources || [];
    m.textContent = '';
    m.append(el('b', { text: r.ok ? `🔎 ${r.query}` : `Jiv Search: ${r.query}` }));
    if (!r.ok) { m.classList.add('warn'); m.append(el('p', { text: r.message })); }
    if (r.instant && r.instant.text) m.append(citeLinks({ text: r.instant.text, cites: r.instant.cite ? [r.instant.cite] : [] }, src));
    for (const it of r.summary || []) m.append(citeLinks(it, src));
    if (r.note) m.append(el('p', { text: r.note }));
    if ((r.keyPoints || []).length) { const ul = el('ul'); for (const it of r.keyPoints) { const li = el('li'); li.append(...citeLinks(it, src).childNodes); ul.append(li); } m.append(el('div', { text: 'Key points:' }), ul); }
    if (src.length) { const ol = el('ol', { class: 'jsrc' }); for (const s of src) ol.append(el('li', {}, el('a', { href: '#', text: s.title, onclick: (e) => { e.preventDefault(); navigate(s.url); } }), el('span', { class: 'dom', text: ` – ${s.domain}` }))); m.append(el('div', { text: 'Sources:' }), ol); }
    m.append(el('div', { class: 'sub', text: 'Quoted from the sources and picked on this device (no AI). Check the sources.' }));
    const acts = [el('button', { text: 'Open in Jiv Search', onclick: () => aib.invoke('tabs:new', { url: 'jiv://search?q=' + encodeURIComponent(r.query) }) })];
    if (!r.ok && r.engineUrl) acts.push(el('button', { text: 'Search in your search engine', onclick: () => navigate(r.engineUrl) }));
    for (const f of r.followUps || []) acts.push(el('button', { text: f, onclick: () => jivSearchChat(f) }));
    m.append(el('div', { class: 'actions' }, acts));
    $('#messages').scrollTop = 1e9;
  } catch (e) { setText(`Jiv Search: ${cleanErr(e)}`); m.classList.add('warn'); }
}
const chatState = { pending: false, guide: null };

async function openChatGuides() {
  const search = el('input', { class: 'chat-guide-search', type: 'search', 'aria-label': 'Search guides', placeholder: 'Search guides' });
  const result = el('div', { class: 'chat-guide-sections', text: 'Loading guides…' });
  openModal('Jiv guides', el('div', {}, search, result));
  search.focus();
  try {
    const guides = await aib.invoke('help:guide', {});
    const render = () => {
      const query = search.value.trim().toLowerCase();
      const matches = guides.filter((g) => [g.group, g.title, ...g.steps].join(' ').toLowerCase().includes(query));
      const groups = new Map();
      for (const guide of matches) {
        if (!groups.has(guide.group)) groups.set(guide.group, []);
        groups.get(guide.group).push(el('details', {},
          el('summary', { text: guide.title }), el('ol', {}, guide.steps.map((line) => el('li', { text: line })))));
      }
      result.replaceChildren(...[...groups].map(([title, items]) => el('section', {},
        el('h3', { text: title }), items)));
      if (!matches.length) result.textContent = 'No matching guides.';
    };
    search.addEventListener('input', render);
    render();
  } catch (err) { result.textContent = cleanErr(err); }
}
$('#chat-guides').onclick = openChatGuides;

function chatHelpActions({ retry, enable = false, provider = false } = {}) {
  return [
    enable ? el('button', { text: 'Turn on AI…', onclick: () => setMode('assisted') }) : null,
    provider ? el('button', { text: 'AI settings', onclick: () => ROUTES.connectAI() }) : null,
    retry ? el('button', { text: 'Retry', onclick: (e) => {
      if (chatState.pending) return;
      e.currentTarget.closest('.msg').remove();
      retry();
    } }) : null,
    el('button', { text: 'Browse guides', onclick: openChatGuides }),
  ].filter(Boolean);
}

function showChatGuide(guide) {
  if (guide.choices) {
    chatState.guide = null;
    const actions = guide.choices.map((choice) => el('button', { text: choice.title, onclick: () => {
      if (!chatState.pending) showChatGuide(choice);
    } }));
    addMsg('assistant', 'Which guide would you like first?', { actions });
    return;
  }
  chatState.guide = { previousId: guide.id, previousStep: guide.step || 0 };
  const answer = guide.finished ? 'You’ve reached the last step. Ask for a step number to review it, or browse Guides.'
    : '**' + guide.title + '**\n\n' + guide.steps.map((line, i) => (guide.step || i + 1) + '. ' + line).join('\n\n');
  const actions = chatHelpActions();
  if (guide.id === 'kite') actions.unshift(el('button', { text: 'Open Zerodha setup', onclick: async () => {
    try { openModal('Zerodha (Kite Connect)', await kiteCard()); }
    catch (err) { sys('Could not open Zerodha setup: ' + cleanErr(err), true); }
  } }));
  addMsg('assistant', answer, { actions });
  state.history.push({ role: 'assistant', content: answer });
}

async function sendChat(text, opts = {}) {
  if (chatState.pending) return;
  text = String(text || '').trim(); if (!text) return;
  if (text === '__fill') { chatState.guide = null; return startFill(); }
  if (!state.interview || !state.interview.current || opts.force) {
    if (ITR_FILL_RE.test(text)) { chatState.guide = null; addMsg('user', text); $('#input').value = ''; return startItrFill(); }
    if (ITR_OPEN_RE.test(text)) { chatState.guide = null; addMsg('user', text); $('#input').value = ''; return itrQuick(); }
    const js = JIV_SEARCH_RE.exec(text); if (js && !state.attached.length) { chatState.guide = null; return jivSearchChat(js[1].trim()); }
  }
  if (state.interview && state.interview.current && !opts.force) { chatState.guide = null; $('#input').value = ''; return answerInterview(text); }
  const history = opts.history || state.history.slice();
  const fileIds = opts.fileIds || state.attached.filter((x) => x.id).map((x) => x.id);
  const retry = () => sendChat(text, { ...opts, history, fileIds, resend: true });
  if (!opts.resend) { addMsg('user', text); state.history.push({ role: 'user', content: text }); }
  $('#input').value = ''; $('#input').style.height = '';
  chatState.pending = true;
  $('#send').disabled = true;
  const wait = typing();
  try {
    if (!fileIds.length && !opts.screenshot && !opts.translateTo) {
      const guide = await aib.invoke('help:guide', { query: text, ...chatState.guide });
      if (guide) { showChatGuide(guide); return; }
    }
    chatState.guide = null;
    if (MODE.mode !== 'assisted') {
      addMsg('assistant', 'General questions need AI-assisted mode. Jiv’s feature guides are available now.', { actions: chatHelpActions({ enable: true, retry }) });
      return;
    }
    const r = await aib.invoke('chat:send', { text, history, fileIds, allowCloudFiles: !!opts.allowCloud, screenshot: !!opts.screenshot, translateTo: opts.translateTo || null });
    if (r.needsCloudConsent) {
      return addMsg('assistant', r.text, { actions: [el('button', { class: 'primary', text: 'Allow once', onclick: (e) => {
        if (chatState.pending) return;
        e.target.parentElement.remove();
        sendChat(text, { ...opts, history, fileIds, allowCloud: true, resend: true });
      } }), el('button', { text: 'Cancel', onclick: (e) => { e.target.parentElement.remove(); sys('Nothing was sent.'); } })] });
    }
    if (r.trade) { showTradeReply(r); state.history.push({ role: 'assistant', content: r.text || '' }); return; }
    addMsg('assistant', r.text, { actions: [...actionButtons(r.actions, text), ...(r.needsProvider ? chatHelpActions({ provider: true, retry }) : [])] });
    if (r.warning) sys(r.warning, true);
    if (!r.needsProvider) state.history.push({ role: 'assistant', content: r.text });
  } catch (e) {
    const changedMode = /^AI is off \(Normal mode\)/.test(cleanErr(e));
    addMsg('assistant', changedMode
      ? 'AI-assisted mode is off. You can turn it on or browse the built-in guides.'
      : 'Jiv couldn’t get a reply. Retry, or open AI settings to test your provider or switch to another one.',
    { actions: chatHelpActions({ enable: changedMode, provider: !changedMode, retry }) });
  } finally {
    wait.remove();
    chatState.pending = false;
    $('#send').disabled = false;
  }
}
$('#send').onclick = () => sendChat($('#input').value);
$('#input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(e.target.value); } });

// ---------- chat trading (ideas / order tickets; Confirm needs a real click, main re-checks it) ----------
const tradeCtx = {
  send: (t) => sendChat(t),
  confirm: (o) => aib.invoke('trading:chatConfirm', o),
  cancel: (o) => aib.invoke('trading:chatCancel', o),
  onReply: (r) => { if (r) showTradeReply(r); },
};
function showTradeReply(r) {
  const card = window.JivChatCards && r.trade ? window.JivChatCards.render(r.trade, tradeCtx) : null;
  const acts = r.trade && r.trade.openTrading ? [el('button', { class: 'primary', text: 'Open 💹 Trading', onclick: () => ROUTES.trading() })] : [];
  if (!card) return addMsg('assistant', r.text || '(empty reply)', { actions: acts, warn: r.trade && r.trade.kind === 'error' });
  const lead = r.trade.kind === 'ideas' ? String(r.text || '').split('\n\n')[0] : '';
  const m = addMsg('assistant', lead && r.trade.kind === 'ideas' && /^In short:/.test(lead) ? lead : (r.trade.kind === 'ticket' ? 'Here is your order ticket – check it, then Confirm:' : r.trade.kind === 'result' ? 'Done:' : 'Here are some ideas (in simple words):'), {});
  m.classList.add('trade'); m.append(card); $('#messages').scrollTop = 1e9; return m;
}

$('#chat-tools').onclick = () => {
  const menu = el('div', { class: 'chat-tool-list' });
  const tool = (label, run) => el('button', { text: label, onclick: () => { closeModal(); run(); } });
  const group = (label, ...buttons) => menu.append(el('section', {},
    el('h3', { text: label }), el('div', { class: 'chat-tool-grid' }, buttons)));
  const attachments = state.attached.filter((item) => item.id);
  if (attachments.length) {
    const documents = attachments.filter((item) => item.kind !== 'page');
    group('Attachments',
      tool('Summarise files', () => sendChat('Summarise the attached files and list the key facts.')),
      documents.length ? tool('Add to my profile', () => runImport(documents.map((item) => item.id))) : null,
      tool('Check visa requirements', () => sendChat('Check the attached documents against the visa requirements for my destination and tell me what is missing.')));
  }
  group('Current page',
    tool('Explain page', () => sendChat('Explain this page and what each section asks for.')),
    tool('Translate page', () => sendChat('Translate this page into English.', { translateTo: 'English' })),
    tool('Ask about a screenshot', () => sendChat('Look at this screenshot of the page and tell me what it shows.', { screenshot: true })),
    tool('Check if site is official', () => sendChat('Is this the official government site?')),
    tool('Fill form', startFill),
    tool('Scan and export page', () => $('#btn-page-export').click()));
  group('Browser and profile',
    tool('Browse guides', openChatGuides),
    tool('Jiv Search', () => { const input = $('#input'); input.value = 'search: '; input.focus(); }),
    tool('Manage profile', openProfile),
    tool('Import details file', importFromFile),
    tool('Complete profile by chat', startInterview),
    tool('Check for updates', aiCheckUpdate));
  group('Visas and tax',
    tool('Visa documents', () => sendChat('What documents do I need for this visa?')),
    tool('Documents checklist', openChecklist),
    tool('Visa update settings', openSettings),
    tool('ITR', itrQuick));
  group('Trade',
    tool('Ideas for today', () => sendChat('What should I buy today?')),
    tool('Ideas for tomorrow', () => sendChat('Trade ideas for tomorrow stocks')));
  openModal('Chat tools', menu);
  menu.querySelector('button')?.focus();
};

// ---------- events ----------
aib.on('notice', (n) => sys(n.text, n.level === 'warn'));
function aiUsageText(row) {
  const tokens = row.tokens || {};
  const timing = Object.entries(row.performance || {}).filter(([, stats]) => stats.samples > 0 && stats.ms > 0 && stats.model === row.model)
    .map(([feature, stats]) => feature + ' ' + (stats.ms / 1000).toFixed(1) + ' s');
  return `Today (UTC) · ${(tokens.reported || 0).toLocaleString()} reported + ${(tokens.estimated || 0).toLocaleString()} estimated tokens${tokens.cap ? ' / ' + tokens.cap.toLocaleString() + ' budget' : ''}${timing.length ? ' · Recent response ' + timing.join(', ') : ''}`;
}
const assistantActivity = document.createElement('div');
assistantActivity.hidden = true;
assistantActivity.setAttribute('role', 'status');
assistantActivity.style.cssText = 'position:fixed;bottom:12px;right:12px;max-width:calc(100vw - 24px);padding:8px 12px;border-radius:8px;background:#202534;color:white;z-index:200;pointer-events:none';
const assistantActivityText = document.createElement('div');
const assistantProgress = document.createElement('progress');
assistantProgress.setAttribute('aria-label', 'AI work in progress');
assistantProgress.style.width = '100%';
assistantActivity.append(assistantActivityText, assistantProgress);
document.body.append(assistantActivity);
aib.on('ai:activity', async (tasks) => {
  assistantActivity.hidden = !tasks.length;
  assistantActivityText.textContent = tasks.length ? `${tasks.length} AI request${tasks.length === 1 ? '' : 's'} · ${[...new Set(tasks.map((t) => t.provider ? t.provider + (t.phase === 'retrying' ? ' (retrying)' : '') : 'Choosing provider'))].join(', ')}` : '';
  if (tasks.length) return;
  const nodes = [...document.querySelectorAll('[data-ai-usage]')];
  if (!nodes.length) return;
  try {
    const result = await aib.invoke('aiBackup:status');
    for (const node of nodes) {
      const row = result.rows.find((r) => r.id === node.dataset.aiUsage);
      if (row) node.textContent = aiUsageText(row);
    }
  } catch { /* settings will refresh when reopened */ }
});
aib.on('ai:switched', async (n) => {
  sys('🔁 ' + n.text);
  await refreshProviders();
  const c = document.getElementById('connect-ai'); if (c && c.redraw) c.redraw();
  if (window.agentSwitchNotice) window.agentSwitchNotice(n);
});
aib.on('page:loaded', async (p) => {
  $('#page-info').textContent = p.title || p.url;
  if (p.domain && p.domain.level === 'danger') sys('⛔ ' + p.domain.message, true);
  else if (p.domain && p.domain.level === 'warn') sys('⚠ ' + p.domain.message, true);
  // never automatic on the US visa portals (state.gov, usvisascheduling.com, ais.usvisa-info.com, ustraveldocs.com)
  if (!state.settings || !state.settings.autoScanOnNavigate || p.noAutoScan || !/^https?:|^file:/.test(p.url)) return;
  try {
    const s = await aib.invoke('agent:scan', { auto: true });
    if (!s || s.skipped) return;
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
  let t = `Checked ${r.results.length} official page(s): ${ch.length} changed, ${base.length} saved as baseline, ${r.results.length - ch.length - err.length - base.length} unchanged, ${err.length} unreachable.`;
  for (const c of ch) t += `\n\n**${c.guide}: ${c.label}** ${c.url}\n${c.summary || (c.added || []).slice(0, 5).map((l) => '+ ' + l).join('\n')}`;
  addMsg('assistant', t, { expand: false }); $('#page-info').textContent = '';
});
async function runResearch() { try { await aib.invoke('research:run'); } catch (e) { sys('Research check failed: ' + cleanErr(e), true); } }
aib.on('startup', (s) => {
  if (s.migrated && s.migrated.length) sys(`Moved your settings and profile from Visa AI Browser v0.1 (${s.migrated.join(', ')}).`);
});

(async () => {
  state.presets = await aib.invoke('providers:presets');
  await refreshProviders();
  loadSchema().catch(() => {});
  initDock(state.settings);
 
  renderTabs(await aib.invoke('tabs:list'));
  state.update = await aib.invoke('update:status');
  reportViewport();
})();
