'use strict';
/**
 * Import bookmarks and history from Chrome, Edge and Firefox on this PC (read-only; files are copied to a temp
 * folder first so the other browser can stay open). Passwords and cookies are never imported.
 * SQLite files are read with sql.js (WebAssembly, no native modules).
 */
const fs = require('fs'); const path = require('path'); const os = require('os');
const BM = require('../shared/bookmarks');

let SQLp = null;
function sql() {
  if (!SQLp) {
    const dir = path.dirname(require.resolve('sql.js/dist/sql-wasm.js'));
    SQLp = require('sql.js/dist/sql-wasm.js')({ locateFile: (f) => path.join(dir, f) });
  }
  return SQLp;
}

function sources(env = process.env) {
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const roaming = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return [
    { id: 'chrome', name: 'Google Chrome', kind: 'chromium', dir: path.join(local, 'Google', 'Chrome', 'User Data') },
    { id: 'edge', name: 'Microsoft Edge', kind: 'chromium', dir: path.join(local, 'Microsoft', 'Edge', 'User Data') },
    { id: 'firefox', name: 'Mozilla Firefox', kind: 'firefox', dir: path.join(roaming, 'Mozilla', 'Firefox') },
  ];
}
function chromiumProfile(dir) {
  try { const ls = JSON.parse(fs.readFileSync(path.join(dir, 'Local State'), 'utf8')); const last = ls.profile && ls.profile.last_used; if (last && fs.existsSync(path.join(dir, last))) return path.join(dir, last); } catch { /* ignore */ }
  return path.join(dir, 'Default');
}
function firefoxProfile(dir) {
  try {
    const ini = fs.readFileSync(path.join(dir, 'profiles.ini'), 'utf8');
    const install = ini.match(/\[Install[^\]]*\][^[]*?Default=([^\r\n]+)/);
    const pick = install ? install[1] : (ini.match(/\[Profile\d+\][^[]*?Path=([^\r\n]+)[^[]*?Default=1/) || [])[1];
    if (pick) { const p = path.isAbsolute(pick) ? pick : path.join(dir, pick); if (fs.existsSync(path.join(p, 'places.sqlite'))) return p; }
  } catch { /* ignore */ }
  try {
    const pd = path.join(dir, 'Profiles');
    const c = fs.readdirSync(pd).map((n) => path.join(pd, n)).filter((p) => fs.existsSync(path.join(p, 'places.sqlite')));
    c.sort((a, b) => fs.statSync(path.join(b, 'places.sqlite')).mtimeMs - fs.statSync(path.join(a, 'places.sqlite')).mtimeMs);
    return c[0] || null;
  } catch { return null; }
}
/** Which browsers have importable data on this PC. */
function detect(env) {
  return sources(env).map((s) => {
    if (s.kind === 'chromium') { const p = chromiumProfile(s.dir); return { ...s, profile: p, bookmarks: fs.existsSync(path.join(p, 'Bookmarks')), history: fs.existsSync(path.join(p, 'History')) }; }
    const p = firefoxProfile(s.dir); return { ...s, profile: p, bookmarks: !!p, history: !!p };
  }).map((s) => ({ ...s, available: !!(s.bookmarks || s.history) }));
}

async function openCopy(file) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-import-'));
  const dst = path.join(tmp, 'db.sqlite');
  try {
    fs.copyFileSync(file, dst);
    const SQL = await sql();
    return { db: new SQL.Database(fs.readFileSync(dst)), done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
  } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
}
function rows(db, q, params) { const st = db.prepare(q); if (params) st.bind(params); const out = []; while (st.step()) out.push(st.getAsObject()); st.free(); return out; }

const CHROME_EPOCH_US = 11644473600000000n;
function chromeTime(us) { try { const v = BigInt(Math.round(Number(us))); return Number((v - CHROME_EPOCH_US) / 1000n); } catch { return 0; } }

async function chromiumHistory(profile, limit) {
  const f = path.join(profile, 'History'); if (!fs.existsSync(f)) return [];
  const { db, done } = await openCopy(f);
  try { return rows(db, 'SELECT url, title, visit_count, last_visit_time FROM urls WHERE hidden = 0 ORDER BY last_visit_time DESC LIMIT ?', [limit]).map((r) => ({ url: r.url, title: r.title || '', ts: chromeTime(r.last_visit_time), visits: r.visit_count })); } finally { db.close(); done(); }
}
async function firefoxData(profile, limit) {
  const { db, done } = await openCopy(path.join(profile, 'places.sqlite'));
  try {
    const history = rows(db, 'SELECT url, title, visit_count, last_visit_date FROM moz_places WHERE last_visit_date IS NOT NULL AND hidden = 0 ORDER BY last_visit_date DESC LIMIT ?', [limit]).map((r) => ({ url: r.url, title: r.title || '', ts: Math.round(Number(r.last_visit_date) / 1000), visits: r.visit_count }));
    const all = rows(db, 'SELECT b.id, b.type, b.parent, b.position, b.title, b.guid, p.url FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk ORDER BY b.parent, b.position');
    const kids = new Map(); for (const b of all) { if (!kids.has(b.parent)) kids.set(b.parent, []); kids.get(b.parent).push(b); }
    const conv = (b) => (b.type === 2 ? { type: 'folder', title: b.title || 'Folder', children: (kids.get(b.id) || []).map(conv).filter(Boolean) } : b.type === 1 && BM.okUrl(b.url) ? { type: 'url', title: b.title || b.url, url: b.url } : null);
    const byGuid = (g) => all.find((b) => b.guid === g);
    const tree = { type: 'folder', title: 'Imported', children: [] };
    for (const [g, t] of [['toolbar_____', 'Bookmarks Toolbar'], ['menu________', 'Bookmarks Menu'], ['unfiled_____', 'Other Bookmarks'], ['mobile______', 'Mobile Bookmarks']]) {
      const r = byGuid(g); if (r) { const c = conv(r); if (c && c.children.length) tree.children.push({ ...c, title: t }); }
    }
    return { history, tree };
  } finally { db.close(); done(); }
}

/** Read a browser's bookmarks + history. Returns { tree, history }. */
async function read(sourceId, { env, limit = 5000 } = {}) {
  const s = detect(env).find((x) => x.id === sourceId);
  if (!s || !s.available) throw new Error(`${s ? s.name : sourceId}: no data found on this PC.`);
  if (s.kind === 'chromium') {
    const bf = path.join(s.profile, 'Bookmarks');
    const tree = fs.existsSync(bf) ? BM.fromChromeJson(fs.readFileSync(bf, 'utf8')) : { type: 'folder', title: 'Imported', children: [] };
    return { source: s, tree, history: await chromiumHistory(s.profile, limit) };
  }
  const r = await firefoxData(s.profile, limit);
  return { source: s, ...r };
}

/** Import into BrowserData. */
async function importInto(data, sourceId, { bookmarks = true, history = true, env } = {}) {
  const r = await read(sourceId, { env });
  let nb = 0; let nh = 0;
  if (bookmarks) nb = data.bookmarkOp('importTree', { tree: r.tree, title: `Imported from ${r.source.name}` }).count;
  if (history) {
    const have = new Set(data.visits.map((v) => v.url + '|' + v.ts));
    const add = r.history.filter((h) => /^https?:/i.test(h.url) && !have.has(h.url + '|' + h.ts)).sort((a, b) => a.ts - b.ts);
    for (const h of add) { data.visits.push({ id: data.nextVisit++, url: h.url, title: h.title, ts: h.ts, imported: r.source.id }); nh++; }
    data.visits.sort((a, b) => a.ts - b.ts);
    if (data.visits.length > 20000) data.visits.splice(0, data.visits.length - 20000);
    data._save('history.json', () => ({ visits: data.visits }), 50);
  }
  return { source: r.source.name, bookmarks: nb, history: nh };
}

module.exports = { detect, read, importInto, sources, chromeTime };
