'use strict';
/**
 * Jiv Browser self-update. Three paths, all ending in a native confirmation dialog shown by the main process
 * (the page and the AI cannot click it):
 *   (a) Feed update via electron-updater (NsisUpdater) from GitHub Releases or a generic HTTPS URL.
 *       autoDownload=false, autoInstallOnAppQuit=false. electron-updater checks the SHA-512 from latest.yml;
 *       we additionally require the detached Ed25519 signature (<installer>.sig.json) when requireSignature=true.
 *   (b) Install from file: the user picks an installer; it is copied to a private temp folder, verified
 *       (Ed25519 signature / feed SHA-512 / pasted checksum, see shared/updateVerify.js) and only then run.
 *   (c) Normal reinstall: running the NSIS installer over the top keeps %APPDATA%\Jiv Browser (user data).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, dialog } = require('electron');
const { spawn } = require('child_process');
const V = require('../shared/updateVerify');

const PUBLIC_KEYS_FILE = path.join(__dirname, 'update-public-keys.json');
function publicKeys() { try { return JSON.parse(fs.readFileSync(PUBLIC_KEYS_FILE, 'utf8')).keys.map((k) => k.pem); } catch { return []; } }

const DEFAULTS = { ...require('./update-feed.json'), owner: '', repo: '', checkOnLaunch: true, requireSignature: true, allowPrerelease: false };

class Updater {
  constructor({ getSettings, send, win }) {
    this.getSettings = getSettings; this.send = send; this.win = win;
    this.state = { status: 'idle', currentVersion: app.getVersion() };
    this.u = null; this.verified = new Map();
  }
  config() { return { ...DEFAULTS, ...(this.getSettings().update || {}) }; }

  feedOptions(c = this.config()) {
    if (c.provider === 'github' && /^[\w.-]+$/.test(c.owner) && /^[\w.-]+$/.test(c.repo)) return { provider: 'github', owner: c.owner, repo: c.repo };
    if (c.provider === 'generic' && /^https:\/\//i.test(c.url)) return { provider: 'generic', url: c.url.replace(/\/+$/, '') };
    if (c.provider === 'generic' && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(c.url) && process.env.AIB_SMOKE === '1') return { provider: 'generic', url: c.url.replace(/\/+$/, '') };
    return null;
  }
  feedBase(c = this.config(), version) {
    const o = this.feedOptions(c); if (!o) return null;
    return o.provider === 'generic' ? o.url : `https://github.com/${o.owner}/${o.repo}/releases/download/v${version}`;
  }

  set(patch) { this.state = { ...this.state, ...patch }; this.send('update:status', this.status()); }
  status() { const c = this.config(); return { ...this.state, feed: this.feedOptions(c), config: c, signingKeys: publicKeys().length, platform: process.platform }; }

  client() {
    const opts = this.feedOptions();
    if (!opts) throw new Error('No update feed configured. Open Settings → Updates and set a GitHub repository or an https:// URL.');
    const key = JSON.stringify(opts);
    if (this.u && this.uKey === key) return this.u;
    const { NsisUpdater } = require('electron-updater');
    const u = new NsisUpdater(opts);
    u.autoDownload = false; u.autoInstallOnAppQuit = false; u.allowDowngrade = false;
    u.allowPrerelease = !!this.config().allowPrerelease;
    // electron-builder only writes resources/app-update.yml when a publish target is configured at build time.
    // The feed is chosen by the user at runtime instead, so write the equivalent config ourselves (no secrets in it).
    const cfgPath = path.join(app.getPath('userData'), 'update-config.yml');
    const yml = Object.entries({ ...opts, updaterCacheDirName: 'jiv-browser-updater' }).map(([k, v]) => `${k}: ${JSON.stringify(String(v))}`).join('\n') + '\n';
    try { fs.writeFileSync(cfgPath, yml); u.updateConfigPath = cfgPath; } catch { /* electron-updater falls back to its default */ }
    if (!app.isPackaged) u.forceDevUpdateConfig = true;
    u.logger = null;
    u.on('download-progress', (p) => this.set({ status: 'downloading', percent: Math.round(p.percent) }));
    u.on('error', (e) => this.set({ status: 'error', error: String(e && e.message || e).slice(0, 300) }));
    this.u = u; this.uKey = key;
    return u;
  }

  async check({ silent = false } = {}) {
    this.set({ status: 'checking', error: null });
    try {
      const r = await this.client().checkForUpdates();
      const info = r && r.updateInfo;
      if (!info) { this.set({ status: 'idle', lastChecked: new Date().toISOString() }); return this.status(); }
      const newer = V.cmpVersion(info.version, app.getVersion()) > 0;
      const notes = Array.isArray(info.releaseNotes) ? info.releaseNotes.map((n) => `${n.version}: ${n.note}`).join('\n') : String(info.releaseNotes || '');
      this.set({ status: newer ? 'available' : 'up-to-date', lastChecked: new Date().toISOString(), available: newer ? { version: info.version, releaseDate: info.releaseDate, releaseName: info.releaseName || '', notes: notes.replace(/<[^>]+>/g, '').slice(0, 8000), files: (info.files || []).map((f) => ({ url: f.url, size: f.size })) } : null });
    } catch (e) {
      this.set({ status: 'error', error: String(e.message || e).slice(0, 300), lastChecked: new Date().toISOString() });
      if (!silent) throw e;
    }
    return this.status();
  }

  async fetchSig(fileName, version) {
    const base = this.feedBase(undefined, version); if (!base) return null;
    try {
      const r = await fetch(`${base}/${encodeURIComponent(fileName)}.sig.json`, { redirect: 'follow', signal: AbortSignal.timeout(20000) });
      if (!r.ok) return null;
      return JSON.parse((await r.text()).slice(0, 20000));
    } catch { return null; }
  }

  async download() {
    if (this.state.status !== 'available') throw new Error('No update available. Check for updates first.');
    this.set({ status: 'downloading', percent: 0 });
    const files = await this.client().downloadUpdate();
    const file = files && files.find((f) => /\.exe$/i.test(f)) || files && files[0];
    if (!file) throw new Error('Download produced no installer.');
    const buf = fs.readFileSync(file);
    const sig = await this.fetchSig(path.basename(this.state.available.files[0]?.url || file), this.state.available.version);
    const v = V.verifyUpdatePackage({ buf, fileName: path.basename(file), currentVersion: app.getVersion(), sigManifest: sig, publicKeys: publicKeys() });
    const sigOk = v.ok && v.method === 'ed25519';
    if (this.config().requireSignature && !sigOk) {
      this.set({ status: 'error', error: `Downloaded update was not installed: no valid Jiv Browser signature (${v.reasons.join(' ') || 'signature file missing'}). The SHA-512 from the feed matched, but signatures are required in Settings → Updates.` });
      return this.status();
    }
    this.set({ status: 'ready', downloaded: { file, sha256: v.sha256, signature: sigOk ? 'valid Ed25519 signature' : 'not signed (feed SHA-512 only)' } });
    return this.status();
  }

  async confirm(message, detail) {
    if (process.env.AIB_SMOKE === '1') return false; // never run installers in tests
    const r = await dialog.showMessageBox(this.win(), { type: 'question', buttons: ['Install and restart', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Install update', message, detail, noLink: true });
    return r.response === 0;
  }

  async installDownloaded() {
    if (this.state.status !== 'ready') throw new Error('No verified update is ready.');
    const ok = await this.confirm(`Install Jiv Browser ${this.state.available.version} now?`, `Jiv Browser will close, run the installer and restart. Your profile, settings and keys are kept.\n\nVerification: ${this.state.downloaded.signature}\nSHA-256: ${this.state.downloaded.sha256}`);
    if (!ok) return { ok: false, cancelled: true };
    setImmediate(() => this.client().quitAndInstall(false, true));
    return { ok: true };
  }

  // ---- (b) install from file ----
  async pickFile() {
    const r = await dialog.showOpenDialog(this.win(), { title: 'Choose a Jiv Browser update installer', properties: ['openFile'], filters: [{ name: 'Jiv Browser installer', extensions: ['exe'] }, { name: 'All files', extensions: ['*'] }] });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  }

  async fetchFeedYml() {
    const base = this.feedBase(undefined, 'latest');
    const o = this.feedOptions(); if (!o) return null;
    const url = o.provider === 'generic' ? `${base}/latest.yml` : `https://github.com/${o.owner}/${o.repo}/releases/latest/download/latest.yml`;
    try { const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000) }); return r.ok ? V.parseLatestYml((await r.text()).slice(0, 100000)) : null; } catch { return null; }
  }

  /** Verify a user-chosen package. Copies it to a private folder first so the verified bytes are the bytes we run. */
  async verifyFile({ filePath, userChecksum } = {}) {
    const src = filePath || await this.pickFile();
    if (!src) return { cancelled: true };
    const st = fs.statSync(src);
    if (!st.isFile() || st.size > 600 * 1024 * 1024) throw new Error('Not a file or larger than 600 MB.');
    const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'jiv-update-'));
    const dest = path.join(dir, path.basename(src));
    fs.copyFileSync(src, dest);
    const buf = fs.readFileSync(dest);
    let sigManifest = null;
    for (const cand of [src + '.sig.json', src.replace(/\.exe$/i, '') + '.sig.json']) if (fs.existsSync(cand)) { try { sigManifest = JSON.parse(fs.readFileSync(cand, 'utf8').slice(0, 20000)); } catch { /* ignore */ } break; }
    const feed = !sigManifest ? await this.fetchFeedYml() : null;
    const v = V.verifyUpdatePackage({ buf, fileName: path.basename(src), currentVersion: app.getVersion(), sigManifest, publicKeys: publicKeys(), feed, userChecksum });
    const token = crypto.randomBytes(12).toString('hex');
    if (v.ok) this.verified.set(token, { dest, sha256: v.sha256, version: v.version, method: v.method });
    return { file: path.basename(src), size: st.size, hasSignatureFile: !!sigManifest, checkedFeed: !!feed, token: v.ok ? token : null, ...v };
  }

  async installFile(token) {
    const it = this.verified.get(token);
    if (!it) throw new Error('This package has not been verified in this session.');
    if (process.platform !== 'win32') throw new Error('Installers can only be run on Windows. Verification succeeded; copy the file to the Windows PC.');
    const buf = fs.readFileSync(it.dest);
    if (V.sha256Hex(buf) !== it.sha256) throw new Error('The package changed after verification. Aborted.');
    const ok = await this.confirm(`Install Jiv Browser ${it.version || ''} from file?`, `Verified by: ${it.method}\nSHA-256: ${it.sha256}\n\nJiv Browser will close and the installer will run. Your profile, settings and keys are kept.`);
    if (!ok) return { ok: false, cancelled: true };
    spawn(it.dest, ['--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => app.quit(), 500);
    return { ok: true };
  }
}

module.exports = { Updater, publicKeys, DEFAULTS };
