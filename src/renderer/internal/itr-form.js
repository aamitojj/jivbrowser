'use strict';
/* Pure helpers for jiv://itr (loaded as a page script → window.JivItrForm; also require()-able for unit tests). */
(function (root) {
  /** inputs: [{ name, kind: 'secret'|'select'|'text', value }] → edit object for itr:save. Empty secret = keep the stored one. */
  function collectEdits(inputs) {
    const out = {};
    for (const i of inputs || []) {
      if (!i || !i.name) continue;
      const v = String(i.value == null ? '' : i.value);
      if (i.kind === 'secret' && !v.trim()) continue;
      out[i.name] = v;
    }
    return out;
  }
  /** What the UI shows for a secret after it has been saved (masked value from main – never the raw value). */
  function secretStatus(saved, key) {
    if (saved && saved['has_' + key]) return { text: 'Saved: ' + String(saved[key] || '••••'), placeholder: 'Type to replace' };
    return { text: 'Not saved', placeholder: 'Not saved' };
  }
  /**
   * Autosave: every change/blur calls touch(); the edits are saved after `delay` ms. flush() saves now and resolves
   * once every pending save is done (used before switching section and before compare). Saves never overlap.
   */
  function createAutosaver({ collect, save, delay = 400, schedule = (f, ms) => setTimeout(f, ms), unschedule = (h) => clearTimeout(h), onSaved = () => {}, onError = () => {} }) {
    let timer = null; let dirty = false; let chain = Promise.resolve(true);
    const run = () => {
      timer = null; if (!dirty) return chain;
      dirty = false; const edits = collect();
      chain = chain.then(() => save(edits)).then((r) => { onSaved(r, edits); return true; }, (e) => { dirty = true; onError(e); return false; });
      return chain;
    };
    return {
      touch() { dirty = true; if (timer) unschedule(timer); timer = schedule(run, delay); },
      flush() { if (timer) { unschedule(timer); timer = null; } dirty = true; return run(); },
      get pending() { return dirty || !!timer; },
    };
  }
  const api = { collectEdits, secretStatus, createAutosaver };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.JivItrForm = api;
})(typeof window !== 'undefined' ? window : globalThis);
