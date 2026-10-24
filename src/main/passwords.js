'use strict';
/**
 * Password manager + address autofill IPC (from the page preload's isolated world only).
 *  - Saving: the preload reports a trusted form submit with a password; main keeps the value in
 *    memory and asks the user in an infobar (Save / Never / ×). The UI never receives the password.
 *  - Autofill: the frame's own origin (from Chromium, not from the page) picks the credentials;
 *    a password is only released to a frame whose origin equals the saved origin, after a trusted click.
 *  - The Jiv Agent has no route to any of this (no tool, no context function, fill skips passwords).
 *  - Address autofill uses the Jiv profile only when the user switched it on (consent), and never in
 *    Incognito unless the profile was shared with that window.
 */
const { ipcMain } = require('electron');

const ADDR = {
  'name': (p) => [p.givenNames, p.surname].filter(Boolean).join(' '), 'given-name': (p) => p.givenNames, 'family-name': (p) => p.surname,
  'email': (p) => p.email, 'tel': (p) => p.phone, 'street-address': (p) => [p.addressLine1, p.addressLine2].filter(Boolean).join(', '),
  'address-line1': (p) => p.addressLine1, 'address-line2': (p) => p.addressLine2, 'address-level2': (p) => p.city, 'address-level1': (p) => p.stateProvince,
  'postal-code': (p) => p.postalCode, 'country': (p) => p.country, 'country-name': (p) => p.country, 'organization': (p) => p.employerName,
};

function createPasswords({ data, isTab, tabIdOf, getSettings, getProfile, onPrompt, incognito }) {
  const pending = new Map(); // promptId -> {origin, username, password, tabId}
  let seq = 1;
  const frameOrigin = (e) => {
    const f = e.senderFrame; if (!f) return null;
    const o = f.origin; return /^https?:\/\//.test(o || '') ? o : null; // never for jiv:, file:, data:, opaque origins
  };
  const guard = (e) => isTab(e.sender) && frameOrigin(e);

  ipcMain.on('pw:candidate', (e, c) => {
    const origin = guard(e); if (!origin || !c) return;
    const st = getSettings();
    if (incognito || !st.passwords.offer) return;
    const username = String(c.username || '').slice(0, 300); const password = String(c.password || '');
    if (!password || password.length > 1000) return;
    if (data.isNeverSave(origin) || data.hasSavedPassword(origin, username, password)) return;
    const update = data.usernamesFor(origin).some((u) => u.username === username);
    const id = 'pw' + (seq++);
    const tabId = tabIdOf(e.sender);
    for (const [k, v] of pending) if (v.tabId === tabId) pending.delete(k); // one prompt per tab
    pending.set(id, { origin, username, password, tabId });
    setTimeout(() => pending.delete(id), 10 * 60000);
    onPrompt(tabId, { id, origin, username, update });
  });
  ipcMain.handle('pw:query', (e) => {
    const origin = guard(e); if (!origin || !getSettings().passwords.autofill) return { items: [] };
    return { items: data.usernamesFor(origin) };
  });
  ipcMain.handle('pw:fill', (e, { id } = {}) => {
    const origin = guard(e); if (!origin || !getSettings().passwords.autofill) return null;
    return data.passwordFor(String(id || ''), origin);
  });
  ipcMain.handle('addr:query', (e) => {
    if (!guard(e) || !getSettings().addressAutofill) return { available: false };
    let p = {}; try { p = getProfile() || {}; } catch { p = {}; }
    if (!p.addressLine1 && !p.city && !p.email) return { available: false };
    return { available: true, summary: [p.givenNames, p.addressLine1, p.city, p.country].filter(Boolean).join(', ').slice(0, 120) };
  });
  ipcMain.handle('addr:fill', (e, { tokens } = {}) => {
    if (!guard(e) || !getSettings().addressAutofill) return {};
    let p = {}; try { p = getProfile() || {}; } catch { p = {}; }
    const out = {};
    for (const t of (Array.isArray(tokens) ? tokens : []).slice(0, 40)) { const f = ADDR[t]; if (f) { const v = f(p); if (v) out[t] = String(v).slice(0, 300); } }
    return out;
  });

  return {
    /** User answered the save-password infobar. */
    respond({ id, action }) {
      const p = pending.get(id); if (!p) return false;
      pending.delete(id);
      if (action === 'save') { data.savePassword(p); return true; }
      if (action === 'never') { data.neverSave(p.origin); return true; }
      return true;
    },
    pendingCount: () => pending.size,
    ADDR_TOKENS: Object.keys(ADDR),
  };
}

module.exports = { createPasswords, ADDR };
