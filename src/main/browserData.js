'use strict';
/**
 * Everyday-browser data: history, bookmarks, closed tabs, session, per-site settings, zoom, downloads list,
 * and the password vault. In incognito ("ephemeral") mode nothing is written to disk.
 *
 * Files (in the profile folder):
 *   history.json      visits (url, title, time) - capped
 *   bookmarks.json    bookmark tree
 *   session.json      open tabs + recently closed tabs (for "Continue where you left off")
 *   sites.json        per-site permissions, zoom, HTTPS-only exceptions
 *   downloads.json    download list (metadata only)
 *   passwords.bin     saved passwords, encrypted with safeStorage (Windows DPAPI)
 * The Jiv Agent never gets access to this module's password functions.
 */
const crypto = require('crypto');
const BM = require('../shared/bookmarks');

const MAX_VISITS = 20000;
const MAX_CLOSED = 25;
const PERMS = ['media', 'camera', 'microphone', 'geolocation', 'notifications', 'popups', 'clipboard', 'midi', 'sensors', 'ads', 'shield'];

class BrowserData {
  constructor(store, { ephemeral = false } = {}) {
    this.store = store; this.ephemeral = ephemeral; this.timers = {};
    const r = (name, def) => (ephemeral ? def : store.readJson(name, def));
    this.visits = r('history.json', { visits: [] }).visits || [];
    this.bm = BM.normalize(ephemeral && store ? store.readJson('bookmarks.json', null) : r('bookmarks.json', null)); // incognito still SEES bookmarks (read-only copy, like Chrome)
    const s = r('session.json', {});
    this.lastSession = Array.isArray(s.tabs) ? s : null;
    this.closed = Array.isArray(s.closed) ? s.closed : [];
    this.sites = r('sites.json', { perms: {}, zoom: {}, httpOk: {}, popups: {} });
    for (const k of ['perms', 'zoom', 'httpOk', 'popups']) this.sites[k] = this.sites[k] || {};
    this.downloads = (r('downloads.json', { items: [] }).items || []).slice(-200);
    this.pwCache = null;
    this.nextVisit = this.visits.reduce((m, v) => Math.max(m, v.id || 0), 0) + 1;
  }
  _save(name, fn, delay = 400) {
    if (this.ephemeral || !this.store) return;
    clearTimeout(this.timers[name]);
    this.timers[name] = setTimeout(() => { try { this.store.writeJson(name, fn()); } catch { /* ignore */ } }, delay);
  }
  flush() {
    if (this.ephemeral || !this.store) return;
    for (const t of Object.values(this.timers)) clearTimeout(t);
    this.store.writeJson('history.json', { visits: this.visits });
    this.store.writeJson('bookmarks.json', this.bm);
    this.store.writeJson('sites.json', this.sites);
    this.store.writeJson('downloads.json', { items: this.downloads });
  }

  // ---------------- history ----------------
  static recordable(url) { return /^https?:|^file:/i.test(String(url || '')); }
  addVisit(url, title, { typed = false, ts = Date.now() } = {}) {
    if (this.ephemeral || !BrowserData.recordable(url)) return null;
    const last = this.visits[this.visits.length - 1];
    if (last && last.url === url && ts - last.ts < 3000) { if (title) last.title = title; this._save('history.json', () => ({ visits: this.visits })); return last; }
    const v = { id: this.nextVisit++, url: String(url).slice(0, 4096), title: String(title || '').slice(0, 300), ts, typed: typed || undefined };
    this.visits.push(v);
    if (this.visits.length > MAX_VISITS) this.visits.splice(0, this.visits.length - MAX_VISITS);
    this._save('history.json', () => ({ visits: this.visits }));
    return v;
  }
  setTitle(url, title) {
    for (let i = this.visits.length - 1; i >= Math.max(0, this.visits.length - 30); i--) if (this.visits[i].url === url) { this.visits[i].title = String(title || '').slice(0, 300); break; }
    this._save('history.json', () => ({ visits: this.visits }));
  }
  searchHistory(q = '', { limit = 150, before = Infinity } = {}) {
    const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
    const out = [];
    for (let i = this.visits.length - 1; i >= 0 && out.length < limit; i--) {
      const v = this.visits[i]; if (v.ts >= before) continue;
      const hay = (v.url + ' ' + v.title).toLowerCase();
      if (words.every((w) => hay.includes(w))) out.push(v);
    }
    return out;
  }
  /** Aggregated by URL for omnibox suggestions. */
  historyAggregate(max = 3000) {
    const m = new Map();
    for (let i = this.visits.length - 1; i >= 0 && m.size < max; i--) {
      const v = this.visits[i]; const a = m.get(v.url);
      if (a) { a.visits++; a.typed = a.typed || !!v.typed; } else m.set(v.url, { url: v.url, title: v.title, lastVisit: v.ts, visits: 1, typed: !!v.typed });
    }
    return [...m.values()];
  }
  deleteVisits(ids) { const s = new Set((ids || []).map(Number)); const n = this.visits.length; this.visits = this.visits.filter((v) => !s.has(v.id)); this._save('history.json', () => ({ visits: this.visits })); return n - this.visits.length; }
  deleteUrl(url) { const n = this.visits.length; this.visits = this.visits.filter((v) => v.url !== url); this._save('history.json', () => ({ visits: this.visits })); return n - this.visits.length; }
  clearHistory(since = 0) { const n = this.visits.length; this.visits = this.visits.filter((v) => v.ts < since); if (!since) this.closed = []; this._save('history.json', () => ({ visits: this.visits })); return n - this.visits.length; }

  // ---------------- bookmarks ----------------
  bookmarks() { return this.bm; }
  bookmarkOp(op, a = {}) {
    if (this.ephemeral && op !== 'list' && op !== 'tree' && op !== 'find' && op !== 'folders') throw new Error('Bookmarks can\'t be changed in an incognito window.');
    let r;
    switch (op) {
      case 'tree': return this.bm;
      case 'list': return BM.list(this.bm);
      case 'folders': return BM.folders(this.bm);
      case 'find': { const n = BM.findByUrl(this.bm, a.url); if (!n) return null; const x = BM.find(this.bm, n.id); return { id: n.id, type: n.type, title: n.title, url: n.url, parentId: x && x.parent ? x.parent.id : 'bar' }; }
      case 'add': r = BM.add(this.bm, a); break;
      case 'addFolder': r = BM.addFolder(this.bm, a); break;
      case 'update': r = BM.update(this.bm, a.id, a); break;
      case 'remove': r = BM.remove(this.bm, a.id); break;
      case 'move': r = BM.move(this.bm, a.id, a.parentId, a.index); break;
      case 'toggle': { const ex = BM.findByUrl(this.bm, a.url); r = ex ? (BM.remove(this.bm, ex.id), null) : BM.add(this.bm, { parentId: 'bar', title: a.title, url: a.url }); break; }
      case 'importHtml': r = BM.importTree(this.bm, BM.fromHtml(a.html), a.title || 'Imported'); break;
      case 'importTree': r = BM.importTree(this.bm, a.tree, a.title || 'Imported'); break;
      case 'exportHtml': return BM.toHtml(this.bm);
      default: throw new Error('bad bookmark op');
    }
    this._save('bookmarks.json', () => this.bm, 100);
    return r;
  }

  // ---------------- tabs: session + recently closed ----------------
  pushClosed(entry) {
    if (this.ephemeral && !entry) return;
    if (!entry || !entry.entries || !entry.entries.length) return;
    this.closed.push({ ...entry, closedAt: Date.now() });
    if (this.closed.length > MAX_CLOSED) this.closed.shift();
  }
  popClosed() { return this.closed.pop() || null; }
  saveSession(tabs, extra = {}) {
    if (this.ephemeral) return;
    const data = { savedAt: Date.now(), tabs, closed: this.closed.slice(-MAX_CLOSED), ...extra };
    this._save('session.json', () => data, 250);
  }
  saveSessionNow(tabs, extra = {}) { if (this.ephemeral || !this.store) return; clearTimeout(this.timers['session.json']); this.store.writeJson('session.json', { savedAt: Date.now(), tabs, closed: this.closed.slice(-MAX_CLOSED), ...extra }); }

  // ---------------- site settings ----------------
  static originOf(url) { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : ''; } catch { return ''; } }
  static hostOf(url) { try { return new URL(url).host; } catch { return ''; } }
  getPerm(origin, perm) { return (this.sites.perms[origin] || {})[perm] || null; }
  setPerm(origin, perm, value) {
    if (!origin || !PERMS.includes(perm)) throw new Error('bad permission');
    const o = this.sites.perms[origin] = this.sites.perms[origin] || {};
    if (value === 'allow' || value === 'block') o[perm] = value; else delete o[perm];
    if (!Object.keys(o).length) delete this.sites.perms[origin];
    this._save('sites.json', () => this.sites);
  }
  resetSite(origin) { delete this.sites.perms[origin]; delete this.sites.zoom[BrowserData.hostOf(origin)]; delete this.sites.httpOk[BrowserData.hostOf(origin)]; this._save('sites.json', () => this.sites); }
  listSites() {
    const hosts = new Set([...Object.keys(this.sites.perms), ...Object.keys(this.sites.zoom).map((h) => 'zoom:' + h), ...Object.keys(this.sites.httpOk).map((h) => 'http:' + h)]);
    return { perms: this.sites.perms, zoom: this.sites.zoom, httpOk: this.sites.httpOk, count: hosts.size };
  }
  /** Zoom factor per host (1 = 100 %), like Chrome's per-site zoom. */
  getZoom(url) { return this.sites.zoom[BrowserData.hostOf(url)] || 1; }
  setZoom(url, factor) {
    const h = BrowserData.hostOf(url); if (!h) return 1;
    const f = Math.max(0.25, Math.min(5, Math.round((Number(factor) || 1) * 100) / 100));
    if (Math.abs(f - 1) > 0.001) this.sites.zoom[h] = f; else delete this.sites.zoom[h];
    this._save('sites.json', () => this.sites); return f;
  }
  allowHttp(host) { if (host) { this.sites.httpOk[host] = Date.now(); this._save('sites.json', () => this.sites); } }
  httpAllowed(host) { return !!this.sites.httpOk[host]; }
  clearSites() { this.sites = { perms: {}, zoom: {}, httpOk: {}, popups: {} }; this._save('sites.json', () => this.sites); }

  // ---------------- downloads list ----------------
  upsertDownload(d) {
    if (this.ephemeral) { this._memDl = this._memDl || []; const i = this._memDl.findIndex((x) => x.id === d.id); if (i >= 0) this._memDl[i] = d; else this._memDl.push(d); return; }
    const i = this.downloads.findIndex((x) => x.id === d.id);
    if (i >= 0) this.downloads[i] = d; else this.downloads.push(d);
    if (this.downloads.length > 200) this.downloads.shift();
    this._save('downloads.json', () => ({ items: this.downloads }), 600);
  }
  listDownloads() { return (this.ephemeral ? this._memDl || [] : this.downloads).slice().reverse(); }
  removeDownload(id) { const f = (a) => a.filter((x) => x.id !== id); if (this.ephemeral) this._memDl = f(this._memDl || []); else { this.downloads = f(this.downloads); this._save('downloads.json', () => ({ items: this.downloads })); } }
  clearDownloads(since = 0) { const keep = (x) => x.state === 'progressing' || (x.start || 0) < since; if (this.ephemeral) this._memDl = (this._memDl || []).filter(keep); else { this.downloads = this.downloads.filter(keep); this._save('downloads.json', () => ({ items: this.downloads })); } }

  // ---------------- passwords (never exposed to the Jiv Agent) ----------------
  _pw() { if (!this.pwCache) this.pwCache = this.ephemeral ? { items: [], never: [] } : this.store.readSecretJson('passwords.bin', { items: [], never: [] }); return this.pwCache; }
  _pwSave() { if (!this.ephemeral) this.store.writeSecretJson('passwords.bin', this.pwCache); }
  /** List for the Passwords settings page: no password values. */
  listPasswords() { return this._pw().items.map((p) => ({ id: p.id, origin: p.origin, username: p.username, created: p.created, lastUsed: p.lastUsed })); }
  neverSaveList() { return this._pw().never.slice(); }
  isNeverSave(origin) { return this._pw().never.includes(origin); }
  /** Save (or update) a credential. Incognito never saves. */
  savePassword({ origin, username, password }) {
    if (this.ephemeral) return null;
    if (!/^https?:\/\/[^/]+$/.test(String(origin || '')) || !password || String(password).length > 1000) throw new Error('bad credential');
    const pw = this._pw(); username = String(username || '').slice(0, 300);
    let it = pw.items.find((p) => p.origin === origin && p.username === username);
    if (it) { it.password = String(password); it.updated = Date.now(); } else { it = { id: crypto.randomBytes(8).toString('hex'), origin, username, password: String(password), created: Date.now() }; pw.items.push(it); }
    this._pwSave(); return { id: it.id, origin, username };
  }
  /** Main-process only (password import conflict check): the saved password for origin+username, or null. */
  _pwLookup(origin, username) { const it = this._pw().items.find((p) => p.origin === origin && p.username === String(username || '')); return it ? it.password : null; }
  /** Bulk save for the CSV import: one encrypted write. Returns {added, replaced}. Incognito never saves. */
  importPasswords(list) {
    if (this.ephemeral) throw new Error('Passwords cannot be imported in an incognito window.');
    const pw = this._pw(); let added = 0; let replaced = 0;
    for (const e of list || []) {
      const origin = String(e.origin || ''); const password = String(e.password || ''); const username = String(e.username || '').slice(0, 300);
      if (!/^https?:\/\/[^/]+$/.test(origin) || !password || password.length > 1000) continue;
      const it = pw.items.find((p) => p.origin === origin && p.username === username);
      if (it) { if (it.password !== password) { it.password = password; it.updated = Date.now(); replaced++; } } else { pw.items.push({ id: crypto.randomBytes(8).toString('hex'), origin, username, password, created: Date.now(), imported: true }); added++; }
    }
    this._pwSave(); return { added, replaced };
  }
  neverSave(origin) { const pw = this._pw(); if (!pw.never.includes(origin)) pw.never.push(origin); this._pwSave(); }
  removeNeverSave(origin) { const pw = this._pw(); pw.never = pw.never.filter((o) => o !== origin); this._pwSave(); }
  hasSavedPassword(origin, username, password) { return this._pw().items.some((p) => p.origin === origin && p.username === String(username || '') && p.password === password); }
  /** Usernames saved for an origin (for the autofill dropdown). */
  usernamesFor(origin) { return this._pw().items.filter((p) => p.origin === origin).map((p) => ({ id: p.id, username: p.username })); }
  /** Password for one credential, only if the requesting frame's origin matches the saved origin. */
  passwordFor(id, requestingOrigin) {
    const it = this._pw().items.find((p) => p.id === id);
    if (!it || it.origin !== requestingOrigin) return null;
    it.lastUsed = Date.now(); this._pwSave();
    return { username: it.username, password: it.password };
  }
  /** Reveal for the Passwords page (user clicked the eye icon). */
  revealPassword(id) { const it = this._pw().items.find((p) => p.id === id); return it ? it.password : null; }
  deletePassword(id) { const pw = this._pw(); pw.items = pw.items.filter((p) => p.id !== id); this._pwSave(); }
  clearPasswords() { this.pwCache = { items: [], never: [] }; this._pwSave(); }
}

module.exports = { BrowserData, PERMS };
