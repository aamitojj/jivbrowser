'use strict';
/**
 * Jiv Agent wiring in the main process: tools → browser operations, guard context, approvals via the UI,
 * redaction for cloud AIs, encrypted audit log, pause/stop.
 */
const guard = require('../shared/guard');
const safety = require('../shared/safety');
const { JivAgent } = require('../shared/jivAgent');
const mockAgent = require('../shared/mockAgent');
const bridge = require('./bridge');
const localAi = require('./localAi');

function createAgentHost(ctx) {
  // ctx: {store, kb, providers, files, send, activeTab(), createTab(url), scan(), plan(o), fill(items), click(bid, ok),
  //       capture, slots, checklistGet(o), addReminder(o), activeProvider(), SMOKE, autoApprove?}
  let agent = null; let pending = new Map(); let seq = 0;
  let lastInfo = { state: 'idle', steps: [] };
  const audit = (e) => { try { ctx.store.appendAudit(e); ctx.send('audit:changed', null); } catch { /* ignore */ } };
  const publish = (extra = {}) => { lastInfo = { ...lastInfo, ...extra, running: !!(agent && ['thinking', 'working', 'needs-you', 'paused'].includes(agent.state)) }; ctx.send('agent:update', lastInfo); ctx.onState && ctx.onState(lastInfo); };
  const profile = () => { try { return ctx.store.getProfile(); } catch { return null; } };

  function waitLoad(wc, ms = 20000) {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); wc.removeListener('did-stop-loading', done); setTimeout(resolve, 300); };
      const t = setTimeout(done, ms);
      wc.once('did-stop-loading', done);
    });
  }
  const tabUrl = () => { const t = ctx.activeTab(); return t ? t.view.webContents.getURL() : ''; };

  async function context() {
    const s = ctx.store.getSettings();
    let page = {};
    if (/^(https?|file):/i.test(tabUrl()) && !guard.isNoActHost(tabUrl())) { try { page = await ctx.scan(); } catch { page = { url: tabUrl() }; } } else if (guard.isNoActHost(tabUrl())) page = { url: tabUrl() }; // Google sign-in: never read
    const text = page.textSample || '';
    page.injection = safety.injectionSignals(text);
    const inj = guard.injectedUrls(text);
    return { page, profile: profile() || {}, kbData: ctx.kb.data, settings: s, injectedUrls: inj };
  }

  function compactPage(p) {
    const inj = [...guard.injectedUrls(p.textSample || '')];
    return {
      url: p.url, title: p.title, sig: `${p.url}#${(p.headings || [])[0] || ''}`, headings: (p.headings || []).slice(0, 6), site: guard.siteVerdict(p.url || '', ctx.kb.data, ctx.store.getSettings()).level,
      hasCaptcha: !!p.hasCaptcha,
      fields: (p.fields || []).slice(0, 80).map((f) => ({ fid: f.fid, label: String(f.label || '').slice(0, 80), kind: f.kind, value: f.blocked ? '' : String(f.value ?? '').slice(0, 80), required: !!f.required, blocked: f.blocked || undefined, options: f.options ? f.options.slice(0, 25).map((o) => o.label || o.value) : undefined })),
      buttons: (p.buttons || []).slice(0, 25).map((b) => ({ bid: b.bid, text: String(b.text || '').slice(0, 50), cls: b.cls })),
      injection: (p.injection || []).length ? p.injection : undefined, injectedUrls: inj.length ? inj : undefined,
      page_text: safety.wrapUntrusted('page-text', p.textSample || '', 2500),
    };
  }

  const exec = {
    async prepare(tool, args, c) {
      if (!allowed()) throw new Error(OFF);
      if (tool === 'fill_from_profile') {
        if (!profile()) throw new Error('Your profile is locked. Unlock it first.');
        const r = await ctx.plan({ mode: 'quick' });
        return { items: r.plan.map((p) => ({ fid: p.fid, value: p.value, profileKey: p.profileKey || p.key, confidence: p.confidence })) };
      }
      if (tool === 'fill_fields') {
        const pr = profile() || {};
        return { items: (Array.isArray(args.items) ? args.items : []).slice(0, 80).map((i) => { const r = guard.resolvePlaceholders(i.value, pr); return { fid: String(i.fid), value: r.value, profileKey: r.profileKey || undefined, profileKeys: r.profileKeys }; }) };
      }
      return args;
    },
    async run(tool, args, c) {
      if (!allowed()) return { ok: false, error: OFF };
      const t = ctx.activeTab();
      switch (tool) {
        case 'plan': publish({ plan: (args.steps || []).slice(0, 10) }); return { ok: true, note: (args.steps || []).join(' → ').slice(0, 300) };
        case 'open_tab': { const nt = ctx.createTab(args.url); await waitLoad(nt.view.webContents); return { ok: true, url: nt.view.webContents.getURL(), title: nt.view.webContents.getTitle() }; }
        case 'navigate': { const tt = t || ctx.createTab('about:blank'); const wc = tt.view.webContents; wc.loadURL(args.url).catch(() => {}); await waitLoad(wc); return { ok: true, url: wc.getURL(), title: wc.getTitle() }; }
        case 'read_page': { if (!/^(https?|file):/i.test(tabUrl())) return { ok: false, error: 'No web page is open.' }; if (guard.isNoActHost(tabUrl())) return { ok: false, error: 'The Jiv Agent never reads Google\'s sign-in page.' }; const p = await ctx.scan(); p.injection = safety.injectionSignals(p.textSample); return { ok: true, data: compactPage(p) }; }
        case 'fill_from_profile': case 'fill_fields': {
          const items = args.items || [];
          if (!items.length) return { ok: true, filled: 0, sig: c.page && `${c.page.url}#${(c.page.headings || [])[0] || ''}`, note: 'Nothing to fill from the profile on this page.' };
          const r = await ctx.fill(items);
          const okN = r.results.filter((x) => x.ok).length;
          if (ctx.capture) ctx.capture.afterFill();
          return { ok: true, filled: okN, failed: r.results.filter((x) => !x.ok).map((x) => x.fid).slice(0, 20), rejected: (r.rejected || []).length, sig: c.page && `${c.page.url}#${(c.page.headings || [])[0] || ''}`, note: `Filled ${okN} field(s).` };
        }
        case 'click': { const r = await ctx.click(args.bid, true); if (t) await Promise.race([waitLoad(t.view.webContents, 8000), new Promise((res) => setTimeout(res, 1200))]); return { ok: r && r.ok !== false, ...r }; }
        case 'scroll': { if (!t) return { ok: false }; await bridge.scrollPage(t.view.webContents, Number(args.dy) || 600); return { ok: true }; }
        case 'search_kb': return { ok: true, hits: ctx.kb.search(String(args.query || ''), 5).map((h) => ({ title: h.title, text: String(h.text).slice(0, 500), source: h.url || h.source || undefined })) };
        case 'web_search': {
          // the search engine chosen in Settings → Search engine; DuckDuckGo's HTML page if that one is unusable
          const q = String(args.query || '').slice(0, 500);
          const urls = ctx.searchUrls ? ctx.searchUrls(q) : { primary: 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), fallback: null, name: 'DuckDuckGo' };
          const nt = ctx.createTab(urls.primary);
          await waitLoad(nt.view.webContents, 15000);
          let p = null; try { p = await ctx.scan(); } catch { p = null; }
          let engine = urls.name;
          if (urls.fallback && urls.fallback !== urls.primary && (!p || p.hasCaptcha || (p.textSample || '').length < 200)) {
            await nt.view.webContents.loadURL(urls.fallback).catch(() => {});
            await waitLoad(nt.view.webContents, 15000);
            p = await ctx.scan(); engine = 'DuckDuckGo (fallback)';
          }
          return { ok: true, url: p.url, engine, results: safety.wrapUntrusted('web-search', p.textSample || '', 3000) };
        }
        case 'read_files': return { ok: true, files: ctx.files.list().slice(0, 5).map((f) => { const d = ctx.files.get(f.id); return { name: f.name, kind: f.kind, text: safety.wrapUntrusted(`file:${f.name}`, d ? d.text : '', 2500) }; }) };
        case 'save_capture': { const r = await ctx.capture.exportFiles({ formats: ['pdf', 'json'], scope: 'page', folder: ctx.SMOKE ? process.env.AIB_SMOKE_OUT && require('path').join(process.env.AIB_SMOKE_OUT, 'agent') : undefined }); return r.canceled ? { ok: false, error: 'You cancelled the folder choice.' } : { ok: true, files: r.files.map((f) => require('path').basename(f)), note: `Saved ${r.files.length} file(s) in ${r.folder}` }; }
        case 'get_profile': { const pr = profile(); if (!pr) return { ok: false, error: 'Profile is locked.' }; const keys = Object.keys(pr).filter((k) => pr[k]); return { ok: true, filled: keys, count: keys.length, destination: pr.destinationCountry || null }; }
        case 'slot_watch': { if (args.action === 'stop') return { ok: true, status: ctx.slots.stop('Stopped by Jiv Agent.') }; if (args.action === 'start') return ctx.slots.start({ mode: 'passive' }); const s = ctx.slots.status(); return { ok: true, running: s.running, lastResult: s.lastResult, stoppedReason: s.stoppedReason, matches: s.matches }; }
        case 'checklist': { const r = ctx.checklistGet({ country: args.country }); return { ok: !r.error, country: r.country, items: (r.items || []).slice(0, 30).map((i) => ({ title: i.title || i.name || i.document, done: !!(i.done || i.ticked) })), error: r.error }; }
        case 'add_reminder': { const r = ctx.addReminder({ title: String(args.title || '').slice(0, 200), date: String(args.date || '') }); return { ok: true, id: r.id }; }
        case 'propose_trade': { if (!ctx.trading) return { ok: false, error: 'Trading is not available.' }; let r; try { r = ctx.trading.propose(args, 'agent'); } catch (e) { return { ok: false, error: String(e.message || e) }; } return { ok: true, id: r.id, note: 'Queued for the user to review in Trading → Proposals. Nothing was ordered.' }; }
        default: return { ok: false, error: `Unknown tool ${tool}` };
      }
    },
  };

  const allowed = () => (typeof ctx.allowed === 'function' ? ctx.allowed() : true);
  const OFF = 'Jiv AI is off (Normal mode) or this page is showing a verification check, so this step was not run.';
  async function llm(messages, { native, signal }) {
    if (!allowed()) throw Object.assign(new Error(OFF), { code: 'AI_MODE_OFF' });
    const prov = ctx.activeProvider();
    if (ctx.SMOKE && (!prov || prov.type === 'mock')) return mockAgent.next(messages);
    if (!prov || prov.type === 'mock') throw new Error('No AI model is available. Open Local AI setup or switch providers.');
    const local = ctx.providers.isLocalProvider(prov);
    const share = local || ctx.store.getSettings().shareProfileWithCloud;
    const pr = profile() || {};
    const msgs = share ? messages : messages.map((m) => ({ ...m, content: guard.redact(m.content, pr).text }));
    return ctx.providers.chat(prov, null, msgs, // the AI backup list picks the key for whichever AI answers
      { tools: native, temperature: 0, maxTokens: 1200, timeoutMs: 120000, signal, task: { kind: 'agent' } });
  }

  function request(kind, payload) {
    const id = `${kind}-${++seq}`;
    if (ctx.SMOKE && ctx.autoApprove) return Promise.resolve(ctx.autoApprove(kind, payload));
    return new Promise((resolve) => { pending.set(id, resolve); ctx.send(`agent:${kind}`, { id, ...payload }); });
  }
  function respond(id, value) { const r = pending.get(id); if (r) { pending.delete(id); r(value); return true; } return false; }

  async function start({ goal }) {
    if (!allowed()) throw new Error(OFF);
    if (agent && ['thinking', 'working', 'needs-you', 'paused'].includes(agent.state)) throw new Error('Jiv is already working. Stop it first.');
    const prov = ctx.activeProvider();
    if (!ctx.SMOKE && (!prov || !prov.model || prov.type === 'mock')) return { needsModel: true, message: 'Choose an AI model to start the Agent.' };
    if (!ctx.SMOKE && prov?.type === 'ollama' && /^http:\/\/(?:localhost|127\.0\.0\.1):11434\/?$/.test(prov.baseUrl || '')) {
      const local = await localAi.ollamaStatus(fetch, prov.baseUrl.replace(/\/$/, ''));
      if (!local.running || (local.modelsKnown && !localAi.hasModel(local.models, prov.model))) {
        return { needsModel: true, message: !local.running ? 'Ollama is not running. Open Local AI setup to reconnect.' : 'The selected Ollama model is missing. Open Local AI setup to download or choose a model.' };
      }
      if (!allowed()) throw new Error(OFF);
      if (running()) throw new Error('Jiv is already working. Stop it first.');
    }
    const nativeOk = prov && prov.type !== 'mock' && !(ctx.store.getSettings().agent || {}).noNativeTools?.includes(prov.id);
    const runAgent = new JivAgent({ llm, exec, context, audit, parseJsonLoose: ctx.providers.parseJsonLoose, native: !!nativeOk || !prov || prov.type === 'mock',
      approve: (req) => request('approve', req), ask: (q) => request('ask', { question: q }) });
    agent = runAgent;
    const brain = !prov ? 'Built-in rule-based agent (no AI connected)' : prov.type === 'mock' ? 'Mock provider (offline test agent)' : `${prov.name}${prov.model ? ' / ' + prov.model : ''}`;
    lastInfo = { state: 'thinking', steps: [], goal: String(goal).slice(0, 300), brain, plan: [], answer: null };
    runAgent.on('state', (s) => { if (agent === runAgent) publish({ state: s.state, note: s.note, steps: runAgent.steps }); });
    runAgent.on('step', () => { if (agent === runAgent) publish({ steps: runAgent.steps }); });
    publish();
    const run = runAgent.run(goal).then((r) => {
      if (agent !== runAgent) return r;
      if (!runAgent.native && nativeOk) { const s = ctx.store.getSettings(); s.agent = s.agent || {}; s.agent.noNativeTools = [...new Set([...(s.agent.noNativeTools || []), prov.id])]; ctx.store.saveSettings(s); }
      for (const [id] of pending) respond(id, null);
      publish({ answer: r.answer || (r.stopped ? 'Stopped.' : r.error), result: r.ok ? 'done' : (r.stopped ? 'stopped' : 'error') });
      return r;
    });
    return ctx.SMOKE ? run : { started: true, brain };
  }

  function stop() { if (agent) agent.stop(); for (const [id] of pending) respond(id, null); return true; }
  function pause() { if (agent) agent.pause(); return true; }
  function resume() { if (!allowed()) throw new Error(OFF); if (agent) { agent.resume(); } return true; }
  const running = () => !!(agent && ['thinking', 'working', 'needs-you', 'paused'].includes(agent.state));
  return { start, stop, pause, resume, respond, running, status: () => lastInfo, audit };
}

module.exports = { createAgentHost };
