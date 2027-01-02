'use strict';
// Adapter to JIV's existing sandboxed page bridge. Separate from the built-in AI mode.
const crypto = require('node:crypto');
const safety = require('../shared/safety');
const guard = require('../shared/guard');

function createControlBrowser(ctx) {
  const tabs = new Map();
  const clean = (s, n = 160) => String(s || '').slice(0, n);
  function stop() {
    for (const t of tabs.values()) {
      if (!t.wc.isDestroyed()) {
        for (const [event, fn] of t.listeners) t.wc.removeListener(event, fn);
        if (t.wc.isLoading()) t.wc.stop();
      }
    }
    tabs.clear();
  }
  function checkSite(url, scope) {
    const target = scope.checkUrl(url);
    if (guard.isNoActHost(target) || ctx.danger(target)) throw new Error('This website is protected or unsafe. Open it manually.');
    return target;
  }
  function ensure(tab, scope, { loading = false } = {}) {
    scope.check();
    if (!tab || tabs.get(tab.id) !== tab || tab.wc.isDestroyed() || ctx.getWc(tab.id) !== tab.wc) throw new Error('Controlled tab no longer exists.');
    checkSite(tab.wc.getURL(), scope);
    if (ctx.challenge(tab.id, tab.wc)) throw new Error('Human verification required. Complete it yourself.');
    if (!loading && tab.wc.isLoading()) throw new Error('Page is loading; retry when ready.');
  }
  function describe(t) { return { tabId: t.id, url: t.wc.getURL(), title: clean(t.wc.getTitle()) }; }
  async function snapshot(t, scope) {
    ensure(t, scope);
    const epoch = t.epoch;
    const page = await ctx.bridge.extractPage(t.wc);
    ensure(t, scope);
    if (epoch !== t.epoch || page.url !== t.wc.getURL()) throw new Error('Page changed; read it again.');
    if (page.hasCaptcha) throw new Error('Human verification required. Complete it yourself.');
    return page;
  }
  async function load(t, url, scope) {
    scope.check();
    // The browser still enforces its normal network/SSL/safe-browsing rules.
    const dest = checkSite(url, scope);
    t.revision = null;
    let timer;
    try {
      await Promise.race([t.wc.loadURL(dest), new Promise((_, reject) => { timer = setTimeout(() => { if (!t.wc.isDestroyed()) t.wc.stop(); reject(new Error('Navigation timed out.')); }, 20000); })]);
    } finally { clearTimeout(timer); }
    ensure(t, scope, { loading: true });
    return describe(t);
  }
  function bind(t, scope) {
    const wc = ctx.getWc(t.id);
    const entry = { id: t.id, wc, epoch: 0, revision: null, listeners: [] };
    const invalidate = () => { entry.epoch++; entry.revision = null; };
    const restrict = (event, value, _same, main = true) => {
      // Electron passes a details object in newer versions, or a URL in older versions.
      const url = typeof value === 'string' ? value : value?.url || event.url;
      if (event.isMainFrame === false || (typeof value === 'object' && value?.isMainFrame === false) || main === false) return;
      try { checkSite(url, scope); } catch { event.preventDefault(); invalidate(); }
    };
    entry.listeners = [['did-start-navigation', invalidate], ['did-navigate-in-page', invalidate], ['will-redirect', restrict], ['will-navigate', restrict]];
    for (const [event, fn] of entry.listeners) wc.on(event, fn);
    tabs.set(t.id, entry);
    return entry;
  }
  async function execute(name, args, scope) {
    scope.check();
    if (name === 'jiv_tabs') {
      const result = [];
      for (const t of tabs.values()) { try { ensure(t, scope, { loading: true }); result.push(describe(t)); } catch { /* out-of-scope or closed tabs are not disclosed */ } }
      return result;
    }
    if (name === 'jiv_open') {
      const url = checkSite(args.url, scope);
      if (tabs.size >= 12) throw new Error('Controlled tab limit reached.');
      const t = bind(ctx.createTab(), scope);
      return load(t, url, scope);
    }
    const t = tabs.get(args.tabId);
    ensure(t, scope);
    if (name === 'jiv_navigate') return load(t, args.url, scope);
    if (name === 'jiv_focus') { ctx.focus(t.id); return describe(t); }
    if (name === 'jiv_close') { tabs.delete(t.id); ctx.close(t.id); return { ok: true }; }
    if (name === 'jiv_scroll') {
      await ctx.bridge.scrollPage(t.wc, args.dy);
      ensure(t, scope); t.revision = null; return { ok: true };
    }
    const page = await snapshot(t, scope);
    if (name === 'jiv_read') {
      t.revision = { id: crypto.randomUUID(), epoch: t.epoch, url: page.url };
      return { ...describe(t), revision: t.revision.id,
        text: safety.wrapUntrusted('page-text', page.textSample || '', 8000),
        fields: page.fields.slice(0, 80).filter(f => !safety.isSecretField(f)).map(f => ({ fid: f.fid, label: clean(f.label), kind: f.kind, required: !!f.required, blocked: safety.fieldBlockedReason(f) || undefined, options: f.options?.slice(0, 25).map(o => ({ label: clean(o.label), value: clean(o.value) })) })),
        buttons: page.buttons.slice(0, 80).map(b => ({ bid: b.bid, text: clean(b.text), kind: safety.classifyButton(b) })) };
    }
    if (!t.revision || t.revision.id !== args.revision || t.revision.epoch !== t.epoch || t.revision.url !== page.url) throw new Error('Read the current page again before acting.');
    const revision = t.revision;
    const recheck = async () => {
      const fresh = await snapshot(t, scope);
      if (t.revision !== revision) throw new Error('Page changed while awaiting approval.');
      return fresh;
    };
    if (name === 'jiv_screenshot') {
      const permitted = p => { if (p.fields.some(f => safety.isSecretField(f)) || p.frames?.some(f => !f.isTop && !f.sameOrigin)) throw new Error('Screenshot unavailable on pages with credential/payment fields or cross-origin frames.'); };
      permitted(page);
      if (!await ctx.approve('Share page screenshot', page.url, 'The visible contents of this approved page will be shared with the external client.')) throw new Error('User declined.');
      permitted(await recheck());
      scope.check();
      const image = await ctx.capture(t.wc);
      ensure(t, scope);
      if (t.revision !== revision) throw new Error('Page changed during screenshot.');
      return { image };
    }
    if (name === 'jiv_fill') {
      const items = args.items.map(i => ({ fid: i.fid, value: i.value }));
      const validate = p => {
        const v = safety.validatePlan(items, p.fields);
        if (v.rejected.length || v.ok.length !== items.length) throw new Error('A requested field is blocked, duplicated or invalid.');
        return v.ok.map(i => ({ fid: i.fid, value: i.value, label: clean(p.fields.find(f => f.fid === i.fid)?.label), state: 'filled' }));
      };
      const plan = validate(page);
      if (!await ctx.approve('Fill fields (no submission)', page.url, plan.map(i => i.label + ': ' + i.value).join('\n'))) throw new Error('User declined.');
      const fresh = validate(await recheck());
      if (JSON.stringify(plan) !== JSON.stringify(fresh)) throw new Error('Fields changed; read the page again.');
      scope.check(); t.revision = null;
      const results = await ctx.bridge.fillPage(t.wc, fresh.map(({ fid, value, state }) => ({ fid, value, state })));
      ensure(t, scope);
      return { filled: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).map(r => r.fid) };
    }
    if (name === 'jiv_click') {
      const validate = p => {
        const b = p.buttons.find(b => b.bid === args.bid);
        if (!b || ['final', 'submit'].includes(safety.classifyButton(b))) throw new Error('Final actions and form submission must be performed manually.');
        return { text: clean(b.text), type: b.type, kind: safety.classifyButton(b), bid: b.bid };
      };
      const button = validate(page);
      if (!await ctx.approve('Click page button', page.url, button.text)) throw new Error('User declined.');
      if (JSON.stringify(button) !== JSON.stringify(validate(await recheck()))) throw new Error('Button changed; read again.');
      scope.check(); t.revision = null;
      const result = await ctx.bridge.clickButton(t.wc, button.bid);
      scope.check();
      return { ok: result?.ok === true };
    }
    throw new Error('Unknown browser operation.');
  }
  return { execute, stop };
}
module.exports = { createControlBrowser };
