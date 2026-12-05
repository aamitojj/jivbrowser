'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const S = require('../../src/shared/search');
const BM = require('../../src/shared/bookmarks');
const { BrowserData } = require('../../src/main/browserData');
const imp = require('../../src/main/browserImport');
const { Store } = require('../../src/main/store');

const tmpStore = () => new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-bd-')), null);

// ---------------- search engines ----------------
test('search: built-in engines, DuckDuckGo default, switching changes the URL', () => {
  const ids = S.BUILTIN.map((e) => e.id);
  for (const id of ['google', 'bing', 'duckduckgo', 'brave', 'yahoo', 'ecosia', 'startpage']) assert.ok(ids.includes(id), id);
  assert.strictEqual(S.defaults().defaultId, 'duckduckgo');
  assert.strictEqual(S.resolveInput('visa fees', null).url, 'https://duckduckgo.com/?q=visa%20fees');
  const cfg = { ...S.defaults(), defaultId: 'google' };
  assert.strictEqual(S.resolveInput('visa fees', cfg).url, 'https://www.google.com/search?q=visa%20fees');
  assert.strictEqual(S.resolveInput('a&b', { ...cfg, defaultId: 'bing' }).url, 'https://www.bing.com/search?q=a%26b');
  assert.match(S.resolveInput('x', { ...cfg, defaultId: 'yahoo' }).url, /search\.yahoo\.com\/search\?p=x/);
  assert.strictEqual(S.normalizeConfig({ defaultId: 'nope' }).defaultId, 'duckduckgo', 'unknown default falls back');
});
test('search: URLs, schemes, localhost, https-first for typed hosts, javascript: blocked', () => {
  assert.strictEqual(S.resolveInput('example.com').url, 'https://example.com');
  assert.strictEqual(S.resolveInput('example.com/a?b=1').url, 'https://example.com/a?b=1');
  assert.strictEqual(S.resolveInput('localhost:3000/x').url, 'http://localhost:3000/x');
  assert.strictEqual(S.resolveInput('192.168.1.1').url, 'http://192.168.1.1');
  assert.strictEqual(S.resolveInput('http://example.com').url, 'http://example.com');
  assert.strictEqual(S.resolveInput('jiv://settings').url, 'jiv://settings');
  assert.strictEqual(S.resolveInput('javascript:alert(1)').kind, 'blocked');
  assert.strictEqual(S.resolveInput('   ').url, 'about:blank');
  assert.strictEqual(S.resolveInput('what is a visa').kind, 'search');
});
test('search: omnibox keywords and custom %s engines (https only)', () => {
  let cfg = S.defaults();
  assert.match(S.resolveInput('bing.com cats', cfg).url, /bing\.com\/search\?q=cats/);
  assert.match(S.resolveInput('google dogs', cfg).url, /google\.com\/search\?q=dogs/, 'engine id works as keyword too');
  const c = S.sanitizeEngine({ name: 'Wiki', keyword: 'w', url: 'https://en.wikipedia.org/w/index.php?search=%s' });
  assert.ok(c && c.id.startsWith('c_'));
  assert.strictEqual(S.sanitizeEngine({ name: 'x', url: 'http://evil.example/?q=%s' }), null, 'http rejected');
  assert.strictEqual(S.sanitizeEngine({ name: 'x', url: 'https://nos.example/' }), null, 'needs %s');
  assert.strictEqual(S.sanitizeEngine({ name: 'x', url: 'javascript:%s' }), null);
  cfg = S.normalizeConfig({ engines: [...cfg.engines, c], defaultId: c.id });
  assert.strictEqual(S.resolveInput('w Visa', cfg).url, 'https://en.wikipedia.org/w/index.php?search=Visa');
  assert.strictEqual(S.resolveInput('hello', cfg).url, 'https://en.wikipedia.org/w/index.php?search=hello', 'custom default');
  assert.strictEqual(S.normalizeConfig(cfg).engines.length, S.BUILTIN.length + 1);
});
test('search: agent web_search uses chosen engine and keeps the DuckDuckGo HTML fallback', () => {
  const a = S.agentSearchUrls({ ...S.defaults(), defaultId: 'brave' }, 'eta canada');
  assert.strictEqual(a.engine, 'brave');
  assert.match(a.primary, /^https:\/\/search\.brave\.com\/search\?q=eta%20canada$/);
  assert.match(a.fallback, /^https:\/\/html\.duckduckgo\.com\/html\/\?q=eta%20canada$/);
});
test('search: suggestions rank bookmarks and history; remote suggestion parsing', () => {
  const now = Date.now();
  const r = S.suggest('exa', { history: [{ url: 'https://example.com/', title: 'Example', lastVisit: now, visits: 5 }, { url: 'https://other.org/', title: 'Other', lastVisit: now }], bookmarks: [{ url: 'https://exam.example/', title: 'Exams' }] });
  assert.deepStrictEqual(r.map((x) => x.url).sort(), ['https://exam.example/', 'https://example.com/']);
  assert.ok(S.suggest('', {}).length === 0);
  assert.deepStrictEqual(S.parseRemoteSuggestions('["vi",["visa","visit"]]'), ['visa', 'visit']);
  assert.deepStrictEqual(S.parseRemoteSuggestions([{ phrase: 'a' }, { phrase: 'b' }]), ['a', 'b']);
  assert.deepStrictEqual(S.parseRemoteSuggestions('not json'), []);
});

// ---------------- bookmarks ----------------
test('bookmarks: add/folder/move/remove + Netscape HTML round trip', () => {
  const t = BM.empty();
  const a = BM.add(t, { title: 'Ex', url: 'https://example.com/' });
  const f = BM.addFolder(t, { title: 'Travel' });
  BM.add(t, { parentId: f.id, title: 'State <Dept>', url: 'https://travel.state.gov/?a=1&b=2' });
  assert.throws(() => BM.add(t, { url: 'javascript:alert(1)' }));
  assert.throws(() => BM.move(t, f.id, f.id));
  BM.move(t, a.id, 'other');
  assert.strictEqual(t.roots.other.children[0].id, a.id);
  assert.strictEqual(BM.count(t), 2);
  const html = BM.toHtml(t);
  assert.match(html, /NETSCAPE-Bookmark-file-1/); assert.match(html, /PERSONAL_TOOLBAR_FOLDER/); assert.match(html, /State &lt;Dept&gt;/);
  const back = BM.fromHtml(html);
  const t2 = BM.empty(); const r = BM.importTree(t2, back, 'Imported');
  assert.strictEqual(r.count, 2);
  assert.ok(BM.list(t2).some((b) => b.url === 'https://travel.state.gov/?a=1&b=2' && b.title === 'State <Dept>'));
  assert.ok(BM.remove(t, a.id)); assert.strictEqual(BM.count(t), 1);
  assert.throws(() => BM.remove(t, 'bar'));
});
test('bookmarks: imports a real-world style HTML file and drops javascript: links', () => {
  const html = '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n<DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Favorites bar</H3>\n<DL><p>\n<DT><A HREF="https://a.example/">A</A>\n<DT><A HREF="javascript:void(0)">JS</A>\n<DT><H3>Sub</H3>\n<DL><p>\n<DT><A HREF="https://b.example/">B &amp; C</A>\n</DL><p>\n</DL><p>\n<DT><A HREF="https://c.example/">C</A>\n</DL><p>';
  const tree = BM.fromHtml(html); const t = BM.empty(); const r = BM.importTree(t, tree);
  assert.strictEqual(r.count, 3);
  assert.ok(BM.list(t).find((b) => b.title === 'B & C').path.includes('Sub'));
});

// ---------------- history / data ----------------
test('history: visits recorded, searched, deleted, cleared by time range; non-web URLs skipped', () => {
  const bd = new BrowserData(tmpStore());
  bd.addVisit('https://example.com/', 'Example', { ts: 1000 });
  bd.addVisit('https://visa.example/apply', 'Visa apply', { ts: 5000 });
  bd.addVisit('jiv://settings', 'Settings'); bd.addVisit('about:blank', '');
  assert.strictEqual(bd.visits.length, 2);
  assert.deepStrictEqual(bd.searchHistory('visa').map((v) => v.title), ['Visa apply']);
  assert.strictEqual(bd.clearHistory(4000), 1);
  assert.deepStrictEqual(bd.visits.map((v) => v.url), ['https://example.com/']);
  assert.strictEqual(bd.deleteVisits([bd.visits[0].id]), 1);
});
test('data: persisted to disk and reloaded; zoom per site; closed tab stack', () => {
  const st = tmpStore(); const bd = new BrowserData(st);
  bd.addVisit('https://example.com/', 'E'); bd.bookmarkOp('add', { title: 'E', url: 'https://example.com/' });
  assert.strictEqual(bd.setZoom('https://example.com/x', 1.5), 1.5);
  assert.strictEqual(bd.getZoom('https://example.com/other'), 1.5); assert.strictEqual(bd.getZoom('https://b.example/'), 1);
  assert.strictEqual(bd.setZoom('https://c.example/', 1), 1); assert.ok(!('c.example' in bd.sites.zoom), '100 % is not stored');
  bd.pushClosed({ entries: [{ url: 'https://a.example/' }], index: 0 }); bd.pushClosed({ entries: [{ url: 'https://b.example/' }], index: 0 });
  bd.saveSessionNow([{ url: 'https://example.com/', entries: [{ url: 'https://example.com/' }], index: 0 }]);
  bd.flush();
  const bd2 = new BrowserData(st);
  assert.strictEqual(bd2.visits.length, 1); assert.strictEqual(bd2.bookmarkOp('list').length, 1);
  assert.strictEqual(bd2.getZoom('https://example.com/'), 1.5);
  assert.strictEqual(bd2.lastSession.tabs[0].url, 'https://example.com/');
  assert.strictEqual(bd2.popClosed().entries[0].url, 'https://b.example/', 'most recently closed first');
  assert.strictEqual(bd2.popClosed().entries[0].url, 'https://a.example/');
});
test('incognito (ephemeral) data writes nothing to disk', () => {
  const st = tmpStore(); const main = new BrowserData(st); main.bookmarkOp('add', { title: 'B', url: 'https://bm.example/' });
  main.flush();
  const before = fs.readdirSync(st.dir).sort();
  const inc = new BrowserData(st, { ephemeral: true });
  assert.strictEqual(inc.addVisit('https://secret.example/', 'Secret'), null);
  assert.strictEqual(inc.savePassword({ origin: 'https://secret.example', username: 'u', password: 'p' }), null);
  inc.saveSessionNow([{ url: 'https://secret.example/' }]); inc.setZoom('https://secret.example/', 2); inc.upsertDownload({ id: 'd1', url: 'https://secret.example/f' }); inc.flush();
  assert.deepStrictEqual(fs.readdirSync(st.dir).sort(), before);
  assert.ok(!fs.readdirSync(st.dir).some((f) => /session|password/.test(f)));
  for (const f of fs.readdirSync(st.dir)) assert.ok(!fs.readFileSync(path.join(st.dir, f), 'latin1').includes('secret.example'), f);
  assert.strictEqual(inc.bookmarkOp('list').length, 1, 'bookmarks are visible read-only');
  assert.throws(() => inc.bookmarkOp('add', { url: 'https://x.example/' }));
});
test('passwords: encrypted on disk, listing has no values, origin-bound retrieval', () => {
  const st = tmpStore(); const bd = new BrowserData(st);
  const r = bd.savePassword({ origin: 'https://login.example', username: 'jane', password: 'S3cret-pass!' });
  assert.ok(!fs.readFileSync(path.join(st.dir, 'passwords.bin')).toString('latin1').includes('S3cret-pass!'), 'not plaintext');
  assert.ok(!JSON.stringify(bd.listPasswords()).includes('S3cret'));
  assert.strictEqual(bd.passwordFor(r.id, 'https://evil.example'), null, 'other origin cannot read it');
  assert.strictEqual(bd.passwordFor(r.id, 'https://login.example').password, 'S3cret-pass!');
  assert.throws(() => bd.savePassword({ origin: 'javascript:x', username: 'a', password: 'b' }));
  const bd2 = new BrowserData(st); assert.strictEqual(bd2.listPasswords().length, 1);
  bd2.deletePassword(r.id); assert.strictEqual(new BrowserData(st).listPasswords().length, 0);
});
test('site permissions: allow/block/reset per origin', () => {
  const bd = new BrowserData(tmpStore());
  bd.setPerm('https://a.example', 'camera', 'allow'); bd.setPerm('https://a.example', 'notifications', 'block');
  assert.strictEqual(bd.getPerm('https://a.example', 'camera'), 'allow'); assert.strictEqual(bd.getPerm('https://b.example', 'camera'), null);
  assert.throws(() => bd.setPerm('https://a.example', 'rootkit', 'allow'));
  bd.setPerm('https://a.example', 'camera', 'ask'); assert.strictEqual(bd.getPerm('https://a.example', 'camera'), null);
  bd.resetSite('https://a.example'); assert.deepStrictEqual(bd.listSites().perms, {});
});

// ---------------- import from other browsers ----------------
const FX = path.join(__dirname, '..', 'fixtures', 'import');
const env = { LOCALAPPDATA: path.join(FX, 'Local'), APPDATA: path.join(FX, 'Roaming') };
test('import: detects Chrome, Edge and Firefox profiles', () => {
  const d = imp.detect(env);
  for (const id of ['chrome', 'edge', 'firefox']) assert.ok(d.find((x) => x.id === id).available, id);
  assert.ok(!imp.detect({ LOCALAPPDATA: '/nonexistent', APPDATA: '/nonexistent' }).some((x) => x.available));
});
test('import: Chrome bookmarks + history (hidden skipped, javascript: dropped, no passwords)', async () => {
  const bd = new BrowserData(tmpStore());
  const r = await imp.importInto(bd, 'chrome', { env });
  assert.strictEqual(r.bookmarks, 3); assert.strictEqual(r.history, 2);
  const urls = bd.bookmarkOp('list').map((b) => b.url);
  assert.ok(urls.includes('https://travel.state.gov/') && !urls.some((u) => u.startsWith('javascript')));
  assert.ok(bd.visits.every((v) => !v.url.includes('hidden')));
  assert.strictEqual(new Date(bd.visits[0].ts).getUTCFullYear(), 2025);
  assert.ok(!JSON.stringify([bd.visits, bd.bm]).includes('bank.example'), 'logins table never read');
  const again = await imp.importInto(bd, 'chrome', { env, bookmarks: false });
  assert.strictEqual(again.history, 0, 'no duplicate history on re-import');
});
test('import: Edge and Firefox', async () => {
  const bd = new BrowserData(tmpStore());
  assert.strictEqual((await imp.importInto(bd, 'edge', { env })).bookmarks, 3);
  const f = await imp.importInto(bd, 'firefox', { env });
  assert.strictEqual(f.history, 2); assert.strictEqual(f.bookmarks, 3);
  assert.ok(bd.bookmarkOp('list').some((b) => b.url === 'https://firefox.example/news' && /Other Bookmarks/.test(b.path)));
});
