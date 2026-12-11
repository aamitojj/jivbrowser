'use strict';
/**
 * Local persistence:
 *  - settings.json        : non-secret settings (providers without keys, consent flags)
 *  - secrets.bin          : API keys (many, also several per provider), encrypted with Electron safeStorage (Windows DPAPI / macOS Keychain / libsecret)
 *  - profile.bin          : the user's applicant profile, encrypted the same way
 *  - research-cache.json  : snapshots of official pages for the launch-time update check
 *  - reminders.bin        : deadlines / appointments (encrypted)
 *  - checklist.bin        : document-checklist ticks (encrypted)
 *  - templates.json       : per-portal field->profile-key mappings (no personal values)
 *  - audit.bin            : Jiv Agent audit log (encrypted; actions, decisions, no field values)
 *  - capture-record.bin   : the current page-capture record (encrypted)
 *  - ds160.bin            : the last DS-160 Application ID seen (encrypted)
 * If OS encryption is unavailable (e.g. headless Linux without a keyring) we fall back to
 * AES-256-GCM with a random key stored next to the data and flag it as "weak" in the UI.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class Store {
  constructor(dir, safeStorage) {
    this.dir = dir; this.safe = safeStorage;
    fs.mkdirSync(dir, { recursive: true });
  }
  p(name) { return path.join(this.dir, name); }

  get encryptionMode() {
    try { if (this.safe && this.safe.isEncryptionAvailable()) return 'os'; } catch { /* ignore */ }
    return 'fallback';
  }

  _fallbackKey() {
    const f = this.p('.localkey');
    if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32), { mode: 0o600 });
    return fs.readFileSync(f);
  }

  encrypt(str) {
    if (this.encryptionMode === 'os') return Buffer.concat([Buffer.from('OS1'), this.safe.encryptString(str)]);
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this._fallbackKey(), iv);
    const enc = Buffer.concat([c.update(str, 'utf8'), c.final()]);
    return Buffer.concat([Buffer.from('FB1'), iv, c.getAuthTag(), enc]);
  }

  decrypt(buf) {
    const tag = buf.subarray(0, 3).toString();
    if (tag === 'OS1') return this.safe.decryptString(buf.subarray(3));
    if (tag === 'FB1') {
      const iv = buf.subarray(3, 15); const at = buf.subarray(15, 31); const data = buf.subarray(31);
      const d = crypto.createDecipheriv('aes-256-gcm', this._fallbackKey(), iv); d.setAuthTag(at);
      return Buffer.concat([d.update(data), d.final()]).toString('utf8');
    }
    throw new Error('unknown encryption format');
  }

  readJson(name, def) { try { return JSON.parse(fs.readFileSync(this.p(name), 'utf8')); } catch { return def; } }
  writeJson(name, obj) { const tmp = this.p(name + '.tmp'); fs.writeFileSync(tmp, JSON.stringify(obj, null, 2)); fs.renameSync(tmp, this.p(name)); }

  readSecretJson(name, def) {
    try { return JSON.parse(this.decrypt(fs.readFileSync(this.p(name)))); } catch { return def; }
  }
  writeSecretJson(name, obj) { const tmp = this.p(name + '.tmp'); fs.writeFileSync(tmp, this.encrypt(JSON.stringify(obj)), { mode: 0o600 }); fs.renameSync(tmp, this.p(name)); }

  // ---- settings ----
  getSettings() {
    return {
      providers: [], activeProviderId: null, shareProfileWithCloud: false,
      startupResearch: { asked: false, enabled: false, lastRun: null, guides: [] },
      startupDetect: true, autoScanOnNavigate: false, animatedTaskbarIcon: false, homepage: 'about:blank', useTemplates: true, dockCollapsed: false,
      ...this.readJson('settings.json', {}),
      update: { ...require('./update-feed.json'), owner: '', repo: '', checkOnLaunch: true, requireSignature: true, allowPrerelease: false, ...(this.readJson('settings.json', {}).update || {}) },
    };
  }
  saveSettings(s) { this.writeJson('settings.json', s); }

  // ---- API keys ----
  getKey(providerId) { return this.readSecretJson('secrets.bin', {})[providerId] || null; }
  hasKey(providerId) { return !!this.getKey(providerId); }
  setKey(providerId, key) {
    const all = this.readSecretJson('secrets.bin', {});
    if (key) all[providerId] = key; else delete all[providerId];
    this.writeSecretJson('secrets.bin', all);
  }

  // ---- profile ----
  getProfile() { if (this.locked) throw new Error('Profile is locked. Unlock it with your PIN (Settings → Security).'); return this.readSecretJson('profile.bin', {}); }
  saveProfile(p) { if (this.locked) throw new Error('Profile is locked. Unlock it with your PIN (Settings → Security).'); this.writeSecretJson('profile.bin', p || {}); }

  // ---- audit log (encrypted, capped) ----
  getAudit() { return this.readSecretJson('audit.bin', []); }
  appendAudit(entry) {
    const all = this.getAudit(); all.push({ t: Date.now(), ...entry });
    this.writeSecretJson('audit.bin', all.slice(-2000)); return all.length;
  }
  clearAudit() { this.writeSecretJson('audit.bin', []); }
  deleteProfile() { try { fs.unlinkSync(this.p('profile.bin')); } catch { /* ignore */ } }

  getReminders() { return this.readSecretJson('reminders.bin', []); }
  saveReminders(r) { this.writeSecretJson('reminders.bin', r || []); }
  getChecklistTicks() { return this.readSecretJson('checklist.bin', {}); }
  saveChecklistTicks(t) { this.writeSecretJson('checklist.bin', t || {}); }
  getTemplates() { return this.readJson('templates.json', {}); }
  saveTemplates(t) { this.writeJson('templates.json', t || {}); }
}

/**
 * Incognito store: shares Jiv settings and API keys with the normal profile (like Chrome shares
 * settings), but EVERYTHING else written during the session (audit log, captures, reminders,
 * templates, profile edits …) stays in memory and is gone when the window closes.
 * The saved Jiv profile is hidden unless the user turns on "Use my Jiv profile in this window".
 */
class IncognitoStore extends Store {
  constructor(dir, safeStorage) { super(dir, safeStorage); this.mem = new Map(); this.profileShared = false; }
  static passthrough(name) { return name === 'settings.json' || name === 'secrets.bin' || name === '.localkey'; }
  readJson(name, def) { if (this.mem.has(name)) return JSON.parse(this.mem.get(name)); return super.readJson(name, def); }
  writeJson(name, obj) { if (IncognitoStore.passthrough(name)) return super.writeJson(name, obj); this.mem.set(name, JSON.stringify(obj)); }
  readSecretJson(name, def) { if (this.mem.has(name)) return JSON.parse(this.mem.get(name)); return super.readSecretJson(name, def); }
  writeSecretJson(name, obj) { if (IncognitoStore.passthrough(name)) return super.writeSecretJson(name, obj); this.mem.set(name, JSON.stringify(obj)); }
  getProfile() {
    if (this.locked) throw new Error('Profile is locked. Unlock it with your PIN (Settings → Security).');
    if (this.mem.has('profile.bin')) return JSON.parse(this.mem.get('profile.bin'));
    return this.profileShared ? super.readSecretJson('profile.bin', {}) : {};
  }
  deleteProfile() { this.mem.set('profile.bin', '{}'); }
  get incognito() { return true; }
  // v0.13.0: private windows (Incognito and Tor) never read or write AI API keys; cloud AIs show "no key" there and only local AIs answer.
  getKey() { return null; }
  hasKey() { return false; }
  setKey() { throw new Error('AI keys cannot be added or changed in a Private or Tor window. Open Settings in a normal Jiv window.'); }
}

/** One-time copy of v0.1 data ("Visa AI Browser" folder) into the new "Jiv Browser" folder. Never deletes the old copy. */
function migrateLegacy(newDir, oldDir) {
  try {
    if (!fs.existsSync(oldDir) || path.resolve(oldDir) === path.resolve(newDir)) return [];
    fs.mkdirSync(newDir, { recursive: true });
    if (['settings.json', 'secrets.bin', 'profile.bin'].some((f) => fs.existsSync(path.join(newDir, f)))) return [];
    const copied = [];
    for (const f of ['settings.json', 'secrets.bin', 'profile.bin', '.localkey', 'research-cache.json']) {
      const src = path.join(oldDir, f);
      if (fs.existsSync(src)) { fs.copyFileSync(src, path.join(newDir, f)); copied.push(f); }
    }
    return copied;
  } catch { return []; }
}

module.exports = { Store, IncognitoStore, migrateLegacy };
