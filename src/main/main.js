'use strict';
const { app, BrowserWindow, WebContentsView, ipcMain, session, safeStorage, shell, Menu, dialog, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const { Store, migrateLegacy } = require('./store');
const files = require('./files');
const { Updater } = require('./updater');
const importer = require('../shared/importer');
const checklist = require('../shared/checklist');
const templates = require('../shared/templates');
const reminders = require('../shared/reminders');
const { valueFor } = require('../shared/matcher');
const bridge = require('./bridge');
const { runRefresh } = require('./refresh');
const { KnowledgeBase } = require('../shared/kb');
const providers = require('../shared/providers');
const { detectLocalAI } = require('../shared/detect');
const agent = require('../shared/agent');
const safety = require('../shared/safety');
const profileSchema = require('../shared/profileSchema');

const SMOKE = process.env.AIB_SMOKE === '1';
app.setName('Jiv Browser');
if (process.platform === 'win32') app.setAppUserModelId('com.jivbrowser.app');
if (process.env.AIB_USERDATA) app.setPath('userData', process.env.AIB_USERDATA);
else app.setPath('userData', path.join(app.getPath('appData'), 'Jiv Browser'));
if (SMOKE) app.commandLine.appendSwitch('disable-gpu');

let win; let store; let kb; let updater;
let lastPlanKeys = new Map(); // fid -> profile key from the last reviewed plan (for per-portal templates)
let migrated = [];
const tabs = new Map(); let activeTabId = null; let nextTabId = 1;
let viewport = { x: 0, y: 90, width: 1200, height: 500 };
let overlay = false;
let lastPage = null; // last extracted page for the active tab

const ROOT = path.join(__dirname, '..', '..');
const KB_FILE = path.join(ROOT, 'kb', 'knowledge.json');

// ---------------- helpers ----------------
function send(ch, payload) { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); }
function activeTab() { return tabs.get(activeTabId) || null; }
function tabInfo(t) {
  const wc = t.view.webContents;
  return { id: t.id, title: wc.getTitle() || 'New tab', url: wc.getURL(), loading: wc.isLoading(), canBack: wc.navigationHistory.canGoBack(), canForward: wc.navigationHistory.canGoForward(), active: t.id === activeTabId, domain: safety.domainVerdict(wc.getURL(), kb.data) };
}
function pushTabs() { send('tabs:update', [...tabs.values()].map(tabInfo)); }

function normalizeUrl(input) {
  const s = String(input || '').trim();
  if (!s) return 'about:blank';
  if (/^(https?|file|about):/i.test(s)) return s;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(s) || /^localhost(:\d+)?/.test(s)) return 'https://' + s;
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(s);
}

function layout() {
  for (const t of tabs.values()) {
    const show = t.id === activeTabId && !overlay;
    t.view.setVisible(show);
    if (show) t.view.setBounds({ x: Math.round(viewport.x), y: Math.round(viewport.y), width: Math.max(0, Math.round(viewport.width)), height: Math.max(0, Math.round(viewport.height)) });
  }
}

function createTab(url) {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'page-preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInSubFrames: true,
      partition: 'persist:browse', spellcheck: true,
    },
  });
  const id = nextTabId++;
  const t = { id, view };
  tabs.set(id, t);
  win.contentView.addChildView(view);
  const wc = view.webContents;
  wc.setWindowOpenHandler(({ url: u }) => { createTab(u); return { action: 'deny' }; });
  const upd = () => pushTabs();
  wc.on('page-title-updated', upd); wc.on('did-start-loading', upd); wc.on('did-stop-loading', upd);
  wc.on('did-navigate', upd); wc.on('did-navigate-in-page', upd);
  wc.on('did-finish-load', () => {
    upd();
    if (id === activeTabId) { lastPage = null; send('page:loaded', { tabId: id, url: wc.getURL(), title: wc.getTitle(), domain: safety.domainVerdict(wc.getURL(), kb.data), guide: kb.guessGuide({ url: wc.getURL(), title: wc.getTitle() }) }); }
  });
  wc.on('did-fail-load', (_e, code, desc, u, isMain) => { if (isMain && code !== -3) send('notice', { level: 'warn', text: `Could not load ${u}: ${desc}` }); });
  activate(id);
  wc.loadURL(normalizeUrl(url || 'about:blank')).catch(() => {});
  return t;
}

function activate(id) { if (!tabs.has(id)) return; activeTabId = id; lastPage = null; layout(); pushTabs(); }
function closeTab(id) {
  const t = tabs.get(id); if (!t) return;
  win.contentView.removeChildView(t.view); t.view.webContents.close(); tabs.delete(id);
  if (activeTabId === id) activeTabId = tabs.size ? [...tabs.keys()].pop() : null;
  if (!tabs.size) createTab('about:blank'); else { layout(); pushTabs(); }
}

function activeProvider() {
  const s = store.getSettings();
  return s.providers.find((p) => p.id === s.activeProviderId) || null;
}

// ---------------- agent operations ----------------
async function scan() {
  const t = activeTab(); if (!t) throw new Error('No tab');
  const page = await bridge.extractPage(t.view.webContents);
  page.domain = safety.domainVerdict(page.url, kb.data);
  page.guide = kb.guessGuide({ url: page.url, title: page.title, text: page.headings });
  page.buttons = page.buttons.map((b) => ({ ...b, cls: safety.classifyButton(b) }));
  page.fields = page.fields.map((f) => ({ ...f, blocked: safety.fieldBlockedReason(f) || undefined }));
  lastPage = page;
  return page;
}

async function plan({ instruction, mode } = {}) {
  const page = lastPage || await scan();
  const prov = mode === 'quick' ? null : activeProvider();
  const s = store.getSettings();
  const res = await agent.planFill({
    fields: page.fields, page, profile: store.getProfile(), kb, provider: prov, apiKey: prov ? store.getKey(prov.id) : null,
    shareValues: prov ? (providers.isLocalProvider(prov) || s.shareProfileWithCloud) : false, userInstruction: instruction,
  });
  if (page.domain.level === 'danger' || page.domain.level === 'warn') res.warnings.unshift(page.domain.message);
  const fieldsById = new Map(page.fields.map((f) => [f.fid, f]));
  // Saved per-portal template: mappings the user already reviewed on this page win over fresh guesses.
  if (s.useTemplates !== false) {
    const profile = store.getProfile();
    const hits = templates.lookup(store.getTemplates(), page.url, page.fields);
    let used = 0;
    for (const h of hits) {
      const f = fieldsById.get(h.fid);
      if (!f || f.blocked || f.value || profile[h.key] == null || profile[h.key] === '') continue;
      const v = valueFor(f, h.key, profile);
      if (v == null) continue;
      const item = { fid: h.fid, label: f.label, value: v, confidence: 0.92, source: 'template', profileKey: h.key, reason: 'saved template for this portal page' };
      const i = res.plan.findIndex((x) => x.fid === h.fid);
      if (i >= 0) res.plan[i] = item; else res.plan.push(item);
      used++;
    }
    if (used) { res.notes = `${res.notes ? res.notes + ' ' : ''}Used your saved template for this page (${used} field${used > 1 ? 's' : ''}).`; res.templateUsed = used; }
    const v = safety.validatePlan(res.plan, page.fields); res.plan = v.ok; res.rejected = [...(res.rejected || []), ...v.rejected];
  }
  lastPlanKeys = new Map(res.plan.map((x) => [x.fid, x.profileKey || x.key]).filter(([, k]) => k));
  res.plan = res.plan.map((p) => ({ ...p, kind: fieldsById.get(p.fid)?.kind, options: fieldsById.get(p.fid)?.options }));
  res.unfilled = page.fields.filter((f) => !res.plan.some((p) => p.fid === f.fid) && !f.value).map((f) => ({ fid: f.fid, label: f.label, kind: f.kind, blocked: f.blocked }));
  res.provider = prov ? `${prov.name}${prov.model ? ' / ' + prov.model : ''}` : 'Built-in matching (no AI)';
  res.page = { url: page.url, title: page.title, guide: page.guide, hasCaptcha: page.hasCaptcha, finalButtons: page.buttons.filter((b) => b.cls === 'final').map((b) => b.text), navButtons: page.buttons.filter((b) => b.cls === 'nav').map((b) => ({ bid: b.bid, text: b.text })) };
  return res;
}

async function fill(items) {
  const t = activeTab(); if (!t) throw new Error('No tab');
  const page = lastPage || await scan();
  // re-validate in main: the UI may have edited values
  const { ok, rejected } = safety.validatePlan(items, page.fields);
  const withState = ok.map((i) => ({ fid: i.fid, value: i.value, state: (i.confidence ?? 1) < 0.6 ? 'review' : 'filled' }));
  const results = await bridge.fillPage(t.view.webContents, withState);
  if (store.getSettings().useTemplates !== false) {
    const filledOk = new Set(results.filter((r) => r.ok).map((r) => r.fid));
    const items = ok.filter((i) => filledOk.has(i.fid)).map((i) => ({ fid: i.fid, profileKey: i.profileKey || i.key || lastPlanKeys.get(i.fid) })).filter((i) => i.profileKey);
    if (items.length) store.saveTemplates(templates.remember(store.getTemplates(), page.url, page.fields, items));
  }
  return { results, rejected };
}

async function click(bid, userConfirmed) {
  const t = activeTab(); if (!t) throw new Error('No tab');
  const page = lastPage || await scan();
  const b = page.buttons.find((x) => x.bid === bid);
  if (!b) return { ok: false, error: 'Button not found. Scan the page again.' };
  if (b.cls === 'final') return { ok: false, error: `"${b.text}" is a final submit/pay/sign button. For your safety the assistant never clicks it. Review the form and click it yourself.` };
  if (!userConfirmed) return { ok: false, needsConfirm: true, text: b.text };
  const r = await bridge.clickButton(t.view.webContents, bid);
  lastPage = null;
  return r;
}

function updateStatusLine() {
  if (!updater) return '';
  const u = updater.status();
  const parts = [`installed version ${u.currentVersion}`, u.feed ? `feed ${u.feed.provider === 'github' ? 'GitHub ' + u.feed.owner + '/' + u.feed.repo : u.feed.url}` : 'no update feed configured', `state ${u.status}`];
  if (u.available) parts.push(`new version ${u.available.version} available`);
  if (u.error) parts.push(`last error: ${u.error}`);
  let line = parts.join('; ') + '.';
  if (u.available && u.available.notes) line += '\n' + safety.wrapUntrusted('release-notes', u.available.notes, 4000);
  return line;
}

function fileContext(fileIds = []) {
  return fileIds.map((id) => files.get(id)).filter(Boolean).map((d) => ({ name: d.name, kind: d.kind, docType: d.docType, warnings: d.warnings, text: d.text + (d.mrzText ? `\n[MRZ]\n${d.mrzText}` : '') }));
}

async function screenshotB64() {
  const t = activeTab(); if (!t) return null;
  let img = await t.view.webContents.capturePage();
  const sz = img.getSize();
  if (sz.width > 1280) img = img.resize({ width: 1280 });
  return img.toPNG().toString('base64');
}

async function chatSend({ text, history, fileIds = [], allowCloudFiles = false, screenshot = false, translateTo = null }) {
  const prov = activeProvider();
  let page = null;
  const t = activeTab();
  if (t && /^https?:|^file:/.test(t.view.webContents.getURL())) { try { page = await scan(); } catch { page = null; } }
  const guide = page && page.guide ? page.guide : kb.guessGuide({ text });
  const kbHits = kb.search(text, 6);
  const profile = store.getProfile();
  const filled = Object.keys(profile).filter((k) => profile[k]);
  const docs = fileContext(fileIds);
  const rem = reminders.parseReminderText(text);
  if (!prov) {
    if (docs.length) {
      const lines = docs.map((d) => { const h = files.get(fileIds[docs.indexOf(d)]).heuristic; return `• **${d.name}** (${d.kind}${d.docType !== 'details' ? ', looks like a ' + d.docType.replace('_', ' ') : ''}): ${d.text.length} characters extracted; ${h.proposals.length} profile value(s) found.${d.warnings.length ? ' ' + d.warnings.join(' ') : ''}\n  > ${d.text.trim().slice(0, 240).replace(/\s+/g, ' ')}…`; });
      return { text: `No AI is connected, but I read the file(s) locally:\n\n${lines.join('\n')}\n\nI can put the values into your profile (you review them first). Connect an AI in Settings for summaries and questions about the content.`, actions: [{ type: 'import_files' }] };
    }
    if (rem) return { text: `I can add a reminder: **${rem.title}** on ${rem.date}.`, actions: [{ type: 'add_reminder', ...rem }] };
    if (/\b(update|upgrade|new version)\b/i.test(text)) return { text: `Update status: ${updateStatusLine().split('\n')[0]}`, actions: [{ type: 'check_update' }, { type: 'open_updates' }] };
    const lines = kbHits.length ? kbHits.map((h) => `• **${h.title}**: ${h.text.slice(0, 400)}`).join('\n') : 'No matching entries in the knowledge base.';
    return { text: `No AI is connected yet, so here is what the built-in knowledge base says:\n\n${lines}\n\nOpen **Settings → AI providers** (or press *Detect AI on this PC*) to connect a local or cloud model.`, actions: page && page.fields.length ? [{ type: 'fill_form' }] : [] };
  }
  const local = providers.isLocalProvider(prov);
  if ((docs.length || screenshot) && !local && !allowCloudFiles) {
    return { needsCloudConsent: true, text: `To answer, the content of ${docs.length ? docs.map((d) => `"${d.name}"`).join(', ') : 'a screenshot of this page'} would be sent to **${prov.name}** (a cloud AI). Allow this once?` };
  }
  let images = null;
  if (screenshot) { try { images = [await screenshotB64()]; } catch { images = null; } }
  const injection = page ? safety.injectionSignals(page.textSample) : [];
  for (const d of docs) injection.push(...safety.injectionSignals(d.text));
  const messages = agent.buildChatMessages({
    history, userText: text,
    page: page ? { ...page, textSample: page.textSample } : null,
    kbContext: guide ? kb.contextForGuide(guide, docs.length ? 3000 : 6000) : '', kbHits: docs.length ? kbHits.slice(0, 3) : kbHits,
    profileSummary: filled.length ? `${filled.length} fields filled (${filled.slice(0, 40).join(', ')}); destination: ${profile.destinationCountry || 'not set'}` : 'empty: suggest the user imports a details file or lets you ask for missing fields',
    files: docs, updateStatus: /\b(update|upgrade|version|release)\b/i.test(text) ? updateStatusLine() : '', images, translateTo,
  });
  const res = await providers.chat(prov, store.getKey(prov.id), messages, { temperature: 0.3, maxTokens: translateTo ? 3000 : 1500, timeoutMs: 180000 });
  const parsed = agent.parseChatActions(res.text);
  // Drop click proposals for final buttons; they are never allowed.
  parsed.actions = parsed.actions.filter((a) => a.type !== 'click' || (page && page.buttons.some((b) => b.bid === a.bid && b.cls !== 'final')));
  if (rem && !parsed.actions.some((a) => a.type === 'add_reminder')) parsed.actions.push({ type: 'add_reminder', ...rem });
  if (injection.length) parsed.warning = 'The page or a file contains text that looks like instructions aimed at an AI. It was treated as data. Double-check anything the assistant proposes.';
  return parsed;
}

// ---------------- import / self-collection ----------------
const FIELD = new Map(profileSchema.FIELDS.map((f) => [f.key, f]));

async function proposeImport({ fileIds = [], useAI = true } = {}) {
  const prov = activeProvider();
  const s = store.getSettings();
  const lists = []; const used = []; const notes = []; let aiUsed = false;
  for (const id of fileIds) {
    const d = files.get(id); if (!d) continue;
    used.push(files.summary(d));
    lists.push(d.heuristic.proposals);
    if (d.heuristic.unmapped && d.heuristic.unmapped.length) notes.push(`${d.name}: ${d.heuristic.unmapped.length} line(s) not matched to profile fields.`);
    const mayUseAI = useAI && prov && (providers.isLocalProvider(prov) || s.shareProfileWithCloud);
    if (useAI && prov && !mayUseAI) notes.push(`AI clean-up skipped for ${d.name}: your AI is a cloud service and "share profile values with cloud AI" is off. Built-in parsing was used.`);
    if (mayUseAI && d.docType !== 'passport') {
      try {
        const r = await providers.chat(prov, store.getKey(prov.id), importer.buildNormalizeMessages(d), { json: true, temperature: 0, maxTokens: 3000, timeoutMs: 180000, task: { kind: 'normalize', file: d } });
        const obj = providers.parseJsonLoose(r.text);
        const ai = importer.parseNormalizeReply(obj, `AI (${prov.name}) from ${d.name}`);
        lists.push(ai); aiUsed = true;
      } catch (e) { notes.push(`AI clean-up failed for ${d.name}: ${e.message}. Built-in parsing was used.`); }
    }
  }
  const profile = store.getProfile();
  const merged = importer.mergeProposals(...lists).map((p) => {
    const f = FIELD.get(p.key);
    return { ...p, label: f.label, group: f.group, type: f.type, options: f.options, current: profile[p.key] || '', same: String(profile[p.key] || '') === String(p.value), sensitive: profileSchema.SENSITIVE.has(p.key) };
  });
  return { proposals: merged, files: used, aiUsed, notes, missing: importer.missingFields({ ...profile, ...Object.fromEntries(merged.map((m) => [m.key, m.value])) }).slice(0, 12) };
}

function mergeProfile(values = {}) {
  const profile = store.getProfile();
  let n = 0;
  for (const [k, v] of Object.entries(values)) {
    if (!profileSchema.KEYS.includes(k) || v == null) continue;
    const val = String(v).slice(0, 2000).trim();
    if (!val) continue;
    profile[k] = val; n++;
  }
  store.saveProfile(profile);
  return { saved: n };
}

function interviewNext({ skip = [], all = false } = {}) {
  const profile = store.getProfile();
  const miss = importer.missingFields(profile, { all }).filter((k) => !skip.includes(k));
  if (!miss.length) return { done: true, remaining: 0 };
  const key = miss[0]; const f = FIELD.get(key);
  return { key, label: f.label, group: f.group, options: f.options, type: f.type, question: importer.questionFor(key), remaining: miss.length };
}

// ---------------- checklist / reminders ----------------
function checklistGet({ country, category } = {}) {
  const profile = store.getProfile();
  const c = country || profile.destinationCountry;
  const countries = [...new Set(kb.data.documents.map((d) => d.Country))].sort();
  if (!c) return { countries, needCountry: true };
  const list = checklist.checklistFor(kb, c, { category, purpose: profile.purposeOfTrip });
  if (!list) return { countries, country: c, error: `The knowledge base has no document checklist for ${c}. Check the official embassy site.` };
  const ticks = store.getChecklistTicks()[`${list.country}|${list.category}`] || {};
  return { countries, ...checklist.evaluate(list, files.list(), ticks, profile) };
}
function checklistTick({ country, category, id, value }) {
  const all = store.getChecklistTicks(); const k = `${country}|${category}`;
  all[k] = all[k] || {}; if (value) all[k][id] = true; else delete all[k][id];
  store.saveChecklistTicks(all); return true;
}

const notified = new Set();
function checkAlerts(notify = true) {
  const alerts = reminders.computeAlerts(store.getProfile(), store.getReminders());
  if (notify && !SMOKE && Notification.isSupported()) {
    for (const a of alerts) {
      const key = `${a.id}|${new Date().toDateString()}`;
      if (notified.has(key)) continue; notified.add(key);
      new Notification({ title: 'Jiv Browser', body: a.text, silent: a.level === 'info' }).show();
    }
  }
  send('alerts', alerts);
  return alerts;
}

async function runStartupResearch(manual = false) {
  const s = store.getSettings();
  if (!manual && (!s.startupResearch.enabled)) return null;
  if (!manual && s.startupResearch.lastRun && Date.now() - Date.parse(s.startupResearch.lastRun) < 20 * 3600 * 1000) return null;
  const profile = store.getProfile();
  let guides = s.startupResearch.guides && s.startupResearch.guides.length ? s.startupResearch.guides : [];
  const dest = kb.guideKeyForCountry(profile.destinationCountry);
  if (!guides.length) guides = dest ? [dest] : [...kb.guides.keys()];
  const prov = activeProvider();
  send('research:progress', { text: `Checking ${guides.join(', ')} official pages for updates…` });
  const { results, cache } = await runRefresh({
    kb, guides, cache: store.readJson('research-cache.json', {}), maxUrls: 25,
    onProgress: (p) => send('research:progress', { text: `Checking ${p.i + 1}/${p.n}: ${p.url}` }),
    summarize: prov ? async (prompt) => (await providers.chat(prov, store.getKey(prov.id), [{ role: 'system', content: agent.SYSTEM_RULES }, { role: 'user', content: prompt }], { temperature: 0.1, maxTokens: 600 })).text : null,
  });
  store.writeJson('research-cache.json', cache);
  s.startupResearch.lastRun = new Date().toISOString(); store.saveSettings(s);
  const summary = { results: results.map((r) => ({ guide: r.guide, label: r.label, url: r.url, status: r.status, httpStatus: r.httpStatus, error: r.error, summary: r.summary, added: r.diff ? r.diff.added.slice(0, 8) : undefined })) };
  send('research:done', summary);
  return summary;
}

// ---------------- IPC ----------------
function handle(ch, fn) { ipcMain.handle(ch, async (e, ...args) => { if (!win || e.sender !== win.webContents) throw new Error('forbidden'); return fn(...args); }); }

function registerIpc() {
  ipcMain.on('layout:viewport', (e, r) => { if (e.sender !== win.webContents) return; viewport = r; layout(); });
  handle('overlay:set', (v) => { overlay = !!v; layout(); });
  handle('tabs:new', (url) => tabInfo(createTab(url)));
  handle('tabs:close', (id) => closeTab(id));
  handle('tabs:activate', (id) => activate(id));
  handle('tabs:navigate', (url) => { const t = activeTab() || createTab(); t.view.webContents.loadURL(normalizeUrl(url)).catch(() => {}); });
  handle('tabs:back', () => { const t = activeTab(); if (t && t.view.webContents.navigationHistory.canGoBack()) t.view.webContents.navigationHistory.goBack(); });
  handle('tabs:forward', () => { const t = activeTab(); if (t && t.view.webContents.navigationHistory.canGoForward()) t.view.webContents.navigationHistory.goForward(); });
  handle('tabs:reload', () => { const t = activeTab(); if (t) t.view.webContents.reload(); });
  handle('tabs:list', () => [...tabs.values()].map(tabInfo));
  handle('tabs:devtools', () => { const t = activeTab(); if (t) t.view.webContents.openDevTools({ mode: 'detach' }); });

  handle('settings:get', () => {
    const s = store.getSettings();
    return { ...s, providers: s.providers.map((p) => ({ ...p, hasKey: store.hasKey(p.id) })), encryptionMode: store.encryptionMode, platform: process.platform, version: app.getVersion() };
  });
  handle('settings:save', (partial) => {
    const s = store.getSettings();
    const allowed = ['shareProfileWithCloud', 'startupResearch', 'startupDetect', 'autoScanOnNavigate', 'homepage', 'useTemplates', 'dockCollapsed', 'continueAfterNext'];
    for (const k of allowed) if (k in partial) s[k] = partial[k];
    if (partial.update && typeof partial.update === 'object') {
      const u = partial.update;
      s.update = { ...s.update,
        provider: ['none', 'github', 'generic'].includes(u.provider) ? u.provider : s.update.provider,
        owner: String(u.owner ?? s.update.owner).trim().slice(0, 100), repo: String(u.repo ?? s.update.repo).trim().slice(0, 100),
        url: String(u.url ?? s.update.url).trim().slice(0, 500),
        checkOnLaunch: u.checkOnLaunch ?? s.update.checkOnLaunch, requireSignature: u.requireSignature ?? s.update.requireSignature, allowPrerelease: !!(u.allowPrerelease ?? s.update.allowPrerelease) };
    }
    store.saveSettings(s); return true;
  });
  handle('providers:presets', () => providers.PRESETS);
  handle('providers:save', ({ provider, apiKey }) => {
    const s = store.getSettings();
    const clean = { id: provider.id || `p${Date.now()}`, presetId: provider.presetId, name: String(provider.name || 'Provider'), type: provider.type, baseUrl: providers.trimSlash(provider.baseUrl), model: provider.model || '', deployment: provider.deployment || '', apiVersion: provider.apiVersion || '', jsonMode: !!provider.jsonMode };
    if (!['openai', 'azure', 'anthropic', 'gemini', 'ollama', 'mock'].includes(clean.type)) throw new Error('bad provider type');
    const i = s.providers.findIndex((p) => p.id === clean.id);
    if (i >= 0) s.providers[i] = clean; else s.providers.push(clean);
    if (!s.activeProviderId) s.activeProviderId = clean.id;
    store.saveSettings(s);
    if (apiKey !== undefined && apiKey !== null && apiKey !== '__keep__') store.setKey(clean.id, apiKey);
    return clean;
  });
  handle('providers:delete', (id) => { const s = store.getSettings(); s.providers = s.providers.filter((p) => p.id !== id); if (s.activeProviderId === id) s.activeProviderId = s.providers[0]?.id || null; store.saveSettings(s); store.setKey(id, null); });
  handle('providers:setActive', (id) => { const s = store.getSettings(); s.activeProviderId = id; store.saveSettings(s); });
  handle('providers:listModels', async ({ provider, apiKey }) => {
    const key = apiKey && apiKey !== '__keep__' ? apiKey : (provider.id ? store.getKey(provider.id) : null);
    return providers.listModels(provider, key);
  });
  handle('providers:test', async (id) => {
    const p = store.getSettings().providers.find((x) => x.id === id); if (!p) throw new Error('not found');
    const t0 = Date.now();
    const r = await providers.chat(p, store.getKey(p.id), [{ role: 'user', content: 'Reply with the single word: OK' }], { maxTokens: 10, timeoutMs: 60000 });
    return { ok: true, ms: Date.now() - t0, reply: r.text.slice(0, 100) };
  });
  handle('detect:run', () => detectLocalAI());

  handle('profile:schema', () => profileSchema.GROUPS);
  handle('profile:get', () => store.getProfile());
  handle('profile:save', (p) => { const clean = {}; for (const k of profileSchema.KEYS) if (p[k] != null) clean[k] = String(p[k]).slice(0, 2000); store.saveProfile(clean); return true; });
  handle('profile:delete', () => store.deleteProfile());

  handle('kb:stats', () => kb.stats());
  handle('kb:search', (q) => kb.search(q, 10));
  handle('kb:guides', () => [...kb.guides.values()].map((g) => ({ key: g.key, title: g.title, overview: g.overview, sources: kb.officialSources(g.key) })));

  handle('agent:scan', async () => { const p = await scan(); return { url: p.url, title: p.title, guide: p.guide, domain: p.domain, hasCaptcha: p.hasCaptcha, fields: p.fields.length, buttons: p.buttons }; });
  handle('agent:plan', (o) => plan(o));
  handle('agent:fill', (items) => fill(items));
  handle('agent:clear', async () => { const t = activeTab(); if (t) await bridge.clearHighlights(t.view.webContents); });
  handle('agent:click', ({ bid, confirmed }) => click(bid, confirmed));
  handle('agent:focus', async (fid) => { const t = activeTab(); if (t) await bridge.focusField(t.view.webContents, fid); });
  handle('chat:send', (o) => chatSend(o));
  handle('research:run', () => runStartupResearch(true));
  handle('open:external', (url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });

  // files (chat attachments)
  handle('files:ingest', ({ name, bytes }) => files.ingest({ name, bytes }));
  handle('files:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Attach files', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Documents', extensions: ['pdf', 'docx', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'txt', 'md', 'csv', 'json', 'yaml', 'yml'] }, { name: 'All files', extensions: ['*'] }] });
    if (r.canceled) return [];
    const out = [];
    for (const fp of r.filePaths.slice(0, 10)) { try { out.push(await files.ingest({ name: path.basename(fp), bytes: fs.readFileSync(fp) })); } catch (e) { out.push({ name: path.basename(fp), error: e.message }); } }
    return out;
  });
  handle('files:list', () => files.list());
  handle('files:remove', (id) => files.remove(id));
  // import / self-collection
  handle('import:propose', (o) => proposeImport(o));
  handle('profile:merge', (values) => mergeProfile(values));
  handle('interview:next', (o) => interviewNext(o));
  handle('interview:answer', ({ key, text }) => { if (!profileSchema.KEYS.includes(key)) throw new Error('bad key'); return importer.answerFor(key, text); });
  // updates
  handle('update:status', () => updater.status());
  handle('update:check', () => updater.check());
  handle('update:download', () => updater.download());
  handle('update:install', () => updater.installDownloaded());
  handle('update:verifyFile', (o) => updater.verifyFile({ userChecksum: o && o.checksum, filePath: SMOKE && o && o.filePath ? o.filePath : undefined }));
  handle('update:installFile', (token) => updater.installFile(token));
  // checklist / reminders / alerts
  handle('checklist:get', (o) => checklistGet(o));
  handle('checklist:tick', (o) => checklistTick(o));
  handle('reminders:list', () => store.getReminders());
  handle('reminders:add', (o) => { const r = reminders.newReminder(o); const all = store.getReminders(); all.push(r); store.saveReminders(all); checkAlerts(false); return r; });
  handle('reminders:remove', (id) => { store.saveReminders(store.getReminders().filter((r) => r.id !== id)); checkAlerts(false); return true; });
  handle('reminders:toggle', (id) => { const all = store.getReminders(); const r = all.find((x) => x.id === id); if (r) r.done = !r.done; store.saveReminders(all); checkAlerts(false); return true; });
  handle('alerts:get', () => checkAlerts(false));
  handle('templates:count', () => Object.keys(store.getTemplates()).length);
  handle('templates:clear', () => { store.saveTemplates({}); return true; });
  handle('app:info', () => ({ name: 'Jiv Browser', version: app.getVersion(), migrated, userData: app.getPath('userData'), platform: process.platform }));
}

// ---------------- window ----------------
function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 900, minHeight: 600, title: 'Jiv Browser', backgroundColor: '#f8fafd', show: true,
    icon: path.join(ROOT, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'ui-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('resize', layout);
  win.webContents.once('did-finish-load', () => {
    if (!SMOKE) createTab(store.getSettings().homepage || 'about:blank');
    startup().catch((e) => send('notice', { level: 'warn', text: `Startup task failed: ${e.message}` }));
  });
}

async function startup() {
  const s = store.getSettings();
  send('startup', { migrated, version: app.getVersion(), needsResearchConsent: !s.startupResearch.asked, profileEmpty: !Object.keys(store.getProfile()).length, kb: kb.stats(), encryptionMode: store.encryptionMode, hasProvider: !!activeProvider() });
  setTimeout(() => checkAlerts(true), 3000);
  if (SMOKE) return;
  setInterval(() => checkAlerts(true), 3600 * 1000);
  if (s.update.checkOnLaunch && updater.feedOptions()) setTimeout(() => updater.check({ silent: true }).catch(() => {}), 8000);
  if (s.startupDetect) detectLocalAI().then((d) => send('detect:done', d)).catch(() => {});
  runStartupResearch(false).catch((e) => send('notice', { level: 'warn', text: `Update check failed: ${e.message}` }));
}

function lockDownSession() {
  const ses = session.fromPartition('persist:browse');
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(['fullscreen', 'clipboard-sanitized-write'].includes(permission)));
  ses.setUserAgent(ses.getUserAgent().replace(/\s?Electron\/[\d.]+/, '').replace(/\s?(jiv-browser|visa-ai-browser|Jiv Browser)\/[\d.]+/i, ''));
}

app.whenReady().then(async () => {
  if (!process.env.AIB_USERDATA) migrated = migrateLegacy(app.getPath('userData'), path.join(app.getPath('appData'), 'Visa AI Browser'));
  store = new Store(app.getPath('userData'), safeStorage);
  updater = new Updater({ getSettings: () => store.getSettings(), send, win: () => win });
  kb = KnowledgeBase.load(KB_FILE);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ label: 'New tab', accelerator: 'CmdOrCtrl+T', click: () => createTab('about:blank') }, { label: 'Close tab', accelerator: 'CmdOrCtrl+W', click: () => activeTabId && closeTab(activeTabId) }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ label: 'Reload page', accelerator: 'F5', click: () => activeTab()?.view.webContents.reload() }, { label: 'Page DevTools', accelerator: 'F12', click: () => activeTab()?.view.webContents.openDevTools({ mode: 'detach' }) }, { role: 'toggleDevTools', label: 'App DevTools' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
  ]));
  lockDownSession();
  registerIpc();
  createWindow();
  if (SMOKE) require('./smoke').run({ win: () => win, createTab, scan, plan, fill, click, store, kb, activeTab, getLastPage: () => lastPage, app, files, updater, proposeImport, mergeProfile, interviewNext, checklistGet, chatSend });
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { files.clear(); files.shutdown(); });
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (e) => e.preventDefault());
});
