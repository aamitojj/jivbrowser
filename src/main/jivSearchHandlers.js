'use strict';
/**
 * IPC handlers for Jiv Search (shared by the browser UI and jiv://search / jiv://settings through internal.js).
 * None of these is an AI channel: Jiv Search works in Normal mode and never calls an AI provider.
 * API keys are write-only from the UI (only a masked tail is ever returned).
 */
const J = require('../shared/jivSearch');
const { API_IDS, API } = require('./jivSearchService');
const searchLib = require('../shared/search');

const HISTORY_FILE = 'jiv-search-history.bin';
const keyId = (api) => `jivsearch:${api}`;
const mask = (k) => (k ? `••••${String(k).slice(-4)}` : '');

function createJivSearchHandlers({ service, store, bset, saveBset, openUrl, incognito = false }) {
  const settings = () => { const s = (store.getSettings() || {}).jivSearch || {}; return { api: API_IDS.includes(s.api) ? s.api : 'none', history: s.history === true && !incognito }; };
  const saveSettings = (patch) => { const all = store.getSettings() || {}; all.jivSearch = { ...settings(), ...patch }; store.saveSettings(all); return config(); };
  function config() {
    const s = settings(); const search = searchLib.normalizeConfig(bset().search);
    return { defaultJiv: !!search.jivDefault, api: s.api, history: s.history, incognito, apis: API_IDS.map((id) => ({ id, name: API[id].name, key: mask(store.getKey(keyId(id))) })) };
  }
  function history() { if (!settings().history) return []; try { return store.readSecretJson(HISTORY_FILE, []).slice(0, 50); } catch { return []; } }
  function remember(q) {
    if (!settings().history) return;
    try { const h = store.readSecretJson(HISTORY_FILE, []).filter((x) => x.q.toLowerCase() !== q.toLowerCase()); h.unshift({ q: q.slice(0, 200), t: Date.now() }); store.writeSecretJson(HISTORY_FILE, h.slice(0, 50)); } catch { /* history is optional */ }
  }
  const H = {
    'jivsearch:start': (a) => { const q = String((a && (a.q ?? a.query)) ?? a ?? '').trim().slice(0, 400); if (!q) throw new Error('Type something to search for.'); remember(q); return service.start(q, { noCache: !!(a && a.refresh) }); },
    'jivsearch:poll': (id) => service.poll(id && id.id ? id.id : id),
    'jivsearch:cancel': (id) => service.cancel(id && id.id ? id.id : id),
    /** Open a result: http(s) only. From jiv://search it replaces that page (same tab) unless newTab. */
    'jivsearch:open': (a, ctx) => {
      const url = String((a && a.url) || '');
      let u; try { u = new URL(url); } catch { throw new Error('bad url'); }
      if (!/^https?:$/.test(u.protocol)) throw new Error('bad url');
      return openUrl(u.href, { newTab: !!(a && a.newTab), wc: ctx && ctx.wc });
    },
    'jivsearch:config': () => config(),
    'jivsearch:setConfig': (p = {}) => {
      if ('defaultJiv' in p) { const c = searchLib.normalizeConfig(bset().search); saveBset({ search: { ...c, jivDefault: p.defaultJiv === true } }); }
      const patch = {};
      if ('api' in p) patch.api = API_IDS.includes(p.api) ? p.api : 'none';
      if ('history' in p) { patch.history = p.history === true; if (!patch.history) { try { store.writeSecretJson(HISTORY_FILE, []); } catch { /* ignore */ } } }
      if (Object.keys(patch).length) saveSettings(patch);
      if ('api' in patch && service.clearCache) service.clearCache();
      return config();
    },
    'jivsearch:setKey': ({ api, key } = {}) => {
      if (!API_IDS.includes(api)) throw new Error('unknown search API');
      const k = String(key || '').replace(/[\s\u200b\ufeff]+/g, '');
      if (k && !/^[\w.-]{8,200}$/.test(k)) throw new Error('That does not look like an API key.');
      store.setKey(keyId(api), k || null);
      if (service.clearCache) service.clearCache();
      return config();
    },
    'jivsearch:history': () => history(),
    'jivsearch:clearHistory': () => { try { store.writeSecretJson(HISTORY_FILE, []); } catch { /* ignore */ } return []; },
    'jivsearch:clearCache': () => { if (service.clearCache) service.clearCache(); return true; },
  };
  return H;
}

module.exports = { createJivSearchHandlers, keyId, mask, HISTORY_FILE, J };
