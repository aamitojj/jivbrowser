'use strict';
/**
 * Local persistence:
 *  - settings.json        : non-secret settings (providers without keys, consent flags)
 *  - secrets.bin          : API keys, encrypted with Electron safeStorage (Windows DPAPI / macOS Keychain / libsecret)
 *  - profile.bin          : the user's applicant profile, encrypted the same way
 *  - research-cache.json  : snapshots of official pages for the launch-time update check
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
      startupDetect: true, autoScanOnNavigate: true, homepage: 'about:blank',
      ...this.readJson('settings.json', {}),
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
  getProfile() { return this.readSecretJson('profile.bin', {}); }
  saveProfile(p) { this.writeSecretJson('profile.bin', p || {}); }
  deleteProfile() { try { fs.unlinkSync(this.p('profile.bin')); } catch { /* ignore */ } }
}

module.exports = { Store };
