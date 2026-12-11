'use strict';
/**
 * v0.4 smoke block: the everyday-browser features (search engines, bookmarks, history, downloads,
 * find, zoom, tabs, session restore, pop-up blocker, password isolation) plus the Incognito pass.
 * Everything runs against the localhost fixture server; nothing leaves the machine.
 */
const fs = require('fs');
const path = require('path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitLoad(wc) { return new Promise((r) => { if (!wc.isLoading()) r(); else wc.once('did-finish-load', r); }); }
async function until(fn, ms = 8000, every = 100) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(every); } return v; }
const baseUrl = () => { try { return new URL(process.env.AIB_SMOKE_URL).origin; } catch { return 'http://127.0.0.1'; } };

async function openTab(ctx, url, opts) { const t = ctx.createTab(url, opts); await waitLoad(t.view.webContents); await sleep(300); return t; }
const ui = (ctx, js) => ctx.win().webContents.executeJavaScript(js, true);

const consoleErrs = [];
async function runBrowser(ctx, { step, shot }) {
  ctx.app.on('web-contents-created', (_e, wc) => wc.on('console-message', (ev) => { if (ev.level === 'error' || ev.level === 3) consoleErrs.push(`${wc.getURL().slice(0, 30)} ${ev.message}`.slice(0, 300)); }));
  const B = ctx.browser; const H = B.H; const data = B.data(); const A = B.A();
  const searchLib = require('../shared/search');
  const base = baseUrl(); const pageUrl = `${base}/browser.html`;

  // ---- search engines ----
  H['search:setDefault']('google');
  await sleep(300);
  const g = B.normalizeUrl('jiv browser test');
  const ag = searchLib.agentSearchUrls(B.bset().search, 'visa fees');
  const ph = await ui(ctx, "document.getElementById('address').placeholder");
  step('search: switching the default engine to Google changes omnibox + agent web_search (DDG HTML fallback kept)', /^https:\/\/www\.google\.com\/search\?q=jiv\+browser\+test|^https:\/\/www\.google\.com\/search\?q=jiv%20browser%20test/.test(g) && /google\.com/.test(ag.primary) && /html\.duckduckgo\.com/.test(ag.fallback) && /Google/.test(ph), { g, ag, ph });
  H['search:setDefault']('bing');
  const bg = B.normalizeUrl('hello');
  H['search:save']({ name: 'Example Search', keyword: 'ex', url: 'https://search.example.com/?q=%s' });
  const kw = B.normalizeUrl('ex hello world');
  H['search:setDefault']('duckduckgo');
  const dd = B.normalizeUrl('hello');
  const engines = H['search:get']().engines.map((e) => e.id);
  step('search: Bing, custom %s engine via keyword, back to DuckDuckGo; all 7 built-ins listed', /bing\.com\/search\?q=hello/.test(bg) && /search\.example\.com\/\?q=hello/.test(kw) && /duckduckgo\.com\/\?q=hello/.test(dd) && ['google', 'bing', 'duckduckgo', 'brave', 'yahoo', 'ecosia', 'startpage'].every((x) => engines.includes(x)), { bg, kw, dd, engines });
  step('HTTPS-first: a typed public host opens on https; localhost stays http', /^https:\/\/example\.com/.test(B.normalizeUrl('example.com')) && /^http:\/\/localhost/.test(B.normalizeUrl('localhost:8080')), [B.normalizeUrl('example.com'), B.normalizeUrl('localhost:8080')]);
  const info = H['browser:info']();
  step('user agent reports the real Chromium major version (reduced UA, like Chromium)', info.userAgent.includes(`Chrome/${process.versions.chrome.split('.')[0]}.0.0.0`) && !/Electron/i.test(info.userAgent), info.userAgent);

  // ---- history ----
  const tP = await openTab(ctx, pageUrl);
  const wcP = tP.view.webContents;
  await sleep(300);
  const h1 = data.searchHistory('browser test page', { limit: 20 });
  const sug = await B.omniboxSuggest('browser.html');
  step('history: visit recorded with title and searchable; omnibox suggests it', h1.some((v) => v.url === pageUrl) && sug.items.some((i) => i.type === 'history' && i.url === pageUrl), { hits: h1.length, sug: sug.items.map((i) => `${i.type}:${i.url || i.text}`) });
  data.addVisit(`${base}/deleteme.html`, 'Delete me');
  H['history:deleteUrl'](`${base}/deleteme.html`);
  const del = data.searchHistory('deleteme', { limit: 5 });
  step('history: delete a URL', del.length === 0, del);


  // ---- More tools through the actual chrome menu and popup IPC ----
  const menuPopup = B.popup();
  const openMenuGroup = async (group) => {
    menuPopup.hide();
    ctx.activate(tP.id);
    await sleep(425);
    await ui(ctx, "document.getElementById('btn-menu').click()");
    if (!await until(() => menuPopup.kind() === 'appmenu' && menuPopup.view()?.getVisible(), 3500)) throw new Error('Menu did not open. Popup kind: ' + menuPopup.kind());
    const popup = menuPopup.view().webContents;
    const click = (text) => popup.executeJavaScript(`(() => {
      const item = [...document.querySelectorAll('.mi .mt')].find((row) => row.textContent === ${JSON.stringify(text)});
      if (!item) return false;
      item.closest('.mi').click();
      return true;
    })()`, true);
    if (!await until(() => click(group), 3500)) throw new Error(group + ' did not open.');
    return { popup, click };
  };
  const pickTool = async (label, group = 'More tools') => {
    const { click } = await openMenuGroup(group);
    if (!await until(() => click(label), 3500)) throw new Error(label + ' missing from ' + group);
    return true;
  };
  const checkTool = async (label, verify) => {
    try { step('More tools: ' + label, await pickTool(label) && await verify()); }
    catch (e) { step('More tools: ' + label, false, e.message); }
    finally { menuPopup.hide(); }
  };
  await checkTool('Search tabs', async () => {
    if (!await until(() => menuPopup.kind() === 'tabsearch' && menuPopup.view()?.getVisible())) return false;
    return !!await until(() => menuPopup.view().webContents.executeJavaScript(
      "!!document.querySelector('input') && /browser test page/i.test(document.body.innerText)", true));
  });
  await checkTool('View page source', async () => {
    const tab = await until(() => [...B.tabs.values()].find((t) => t !== tP && t.view.webContents.getURL() === 'view-source:' + pageUrl));
    if (!tab) return false;
    const shown = await until(() => tab.view.webContents.executeJavaScript("/jivfind/i.test(document.body.innerText)", true).catch(() => false));
    B.closeTab(tab.id);
    return !!shown;
  });
  await checkTool('Developer tools', async () => {
    const shown = await until(() => wcP.isDevToolsOpened());
    if (shown) wcP.closeDevTools();
    return !!shown;
  });
  const reloadIgnoringCache = wcP.reloadIgnoringCache;
  let hardReloads = 0;
  let finishedReload = false;
  const markReload = () => { finishedReload = true; };
  wcP.on('did-finish-load', markReload);
  wcP.reloadIgnoringCache = function () {
    hardReloads++;
    return reloadIgnoringCache.call(this);
  };
  try {
    await checkTool('Hard reload', () => until(() => hardReloads === 1 && finishedReload && wcP.getURL() === pageUrl));
  } finally {
    wcP.reloadIgnoringCache = reloadIgnoringCache;
    wcP.removeListener('did-finish-load', markReload);
  }

  const menuGroups = [
    ['Passwords and autofill', 'Password manager'], ['History', 'Reopen closed tab'],
    ['Bookmarks and lists', 'Bookmark manager'], ['Extensions', 'Manage extensions'],
    ['Zoom  100 %', 'Full screen'], ['Find and edit', 'Find…'], ['Cast, save and share', 'Copy link'],
    ['Jiv AI', 'Ask Jiv (chat)'], ['Help', 'Keyboard shortcuts'],
  ];
  for (const [group, child] of menuGroups) {
    try {
      const { popup } = await openMenuGroup(group);
      const renders = await until(() => popup.executeJavaScript(`(() => {
        const labels = [...document.querySelectorAll('.mi .mt')].map((e) => e.textContent);
        return labels.includes(${JSON.stringify(child)}) && !document.body.textContent.includes('[object HTMLDivElement]');
      })()`, true), 3500);
      step('Nested menu renders: ' + group, renders);
    } catch (e) { step('Nested menu renders: ' + group, false, e.message); }
    finally { menuPopup.hide(); }
  }
  try {
    await ui(ctx, "setDockTab('agent'); setCollapsed(true, { save: false, focus: false })");
    await pickTool('Ask Jiv (chat)', 'Jiv AI');
    step('Jiv AI submenu opens collapsed dock in Chat and focuses the composer', await until(() => ui(ctx,
      "!document.querySelector('#dock').classList.contains('collapsed') && !document.querySelector('#composer').hidden && document.activeElement?.id === 'input'"), 3500));
  } catch (e) { step('Jiv AI submenu runs Ask Jiv', false, e.message); }
  finally { menuPopup.hide(); }

  // ---- bookmarks ----
  const r = H['bookmarks:toggle']({ url: pageUrl, title: 'Jiv test page' });
  const f = H['bookmarks:op']({ op: 'addFolder', parentId: 'bar', title: 'Visa sites' });
  H['bookmarks:op']({ op: 'add', parentId: f.id, title: 'IRCC', url: 'https://www.canada.ca/en/immigration-refugees-citizenship.html' });
  H['bookmarks:op']({ op: 'add', parentId: 'bar', title: 'Travel.State.Gov', url: 'https://travel.state.gov/' });
  await sleep(500);
  const bar = await ui(ctx, "[...document.querySelectorAll('#bmbar .bm')].map(b => b.textContent.trim())");
  const barShown = await ui(ctx, "!document.getElementById('bmbar').hidden");
  const star = B.tabInfo(tP).bookmarked;
  step('bookmarks: star adds the page; bar shows it, a folder and a link', r && star && barShown && bar.some((x) => /Jiv test page/.test(x)) && bar.some((x) => /Visa sites/.test(x)), { bar, star });
  const html = H['bookmarks:op']({ op: 'exportHtml' });
  step('bookmarks: export as Netscape HTML (Chrome-compatible)', /NETSCAPE-Bookmark-file-1/.test(html) && html.includes(pageUrl), html.length);
  await shot('ui-bookmarks-bar.png');

  // ---- find in page ----
  ctx.activate(tP.id);
  const found = new Promise((res) => { const on = (_e, rr) => { if (rr.finalUpdate) { wcP.removeListener('found-in-page', on); res(rr); } }; wcP.on('found-in-page', on); setTimeout(() => res(null), 5000); });
  B.startFind({ text: 'jivfind' });
  const fr = await found;
  step('find in page: counts matches (Ctrl+F)', fr && fr.matches === 3, fr);
  B.stopFind();

  // ---- per-site zoom ----
  const z = B.zoom(1);
  const t2 = await openTab(ctx, `${base}/popup.html?zoomcheck=1`, { background: true });
  await sleep(400);
  const z2 = t2.view.webContents.getZoomFactor();
  step('zoom: per-site zoom is saved and applied to other tabs on the same site', z === 1.1 && Math.abs(data.getZoom(pageUrl) - 1.1) < 0.01 && Math.abs(z2 - 1.1) < 0.01, { z, saved: data.getZoom(pageUrl), other: z2 });
  ctx.activate(tP.id); B.zoom(0);
  step('zoom: reset to 100%', Math.abs(wcP.getZoomFactor() - 1) < 0.01 && Math.abs(data.getZoom(pageUrl) - 1) < 0.01, wcP.getZoomFactor());

  // ---- pop-up blocker ----
  await sleep(600);
  const pu = await t2.view.webContents.executeJavaScript('window.__opened', true);
  step('pop-up blocker: a pop-up without a click is blocked and reported', pu === false && (t2.blockedPopups || []).length >= 1 && B.tabs.size >= 2, { opened: pu, blocked: t2.blockedPopups });

  // ---- tabs: pin, mute, duplicate, move, groups ----
  A.pin(t2.id, true);
  const pinnedFirst = B.ordered()[0] === t2;
  A.mute(t2.id, true);
  const muted = t2.view.webContents.isAudioMuted();
  A.pin(t2.id, false); A.mute(t2.id, false);
  const before = B.tabs.size;
  A.duplicate(tP.id); await sleep(800);
  const dup = B.ordered().find((x) => x !== tP && x.view.webContents.getURL() === pageUrl);
  step('tabs: pin (moves first), mute, duplicate', pinnedFirst && muted && B.tabs.size === before + 1 && !!dup, { pinnedFirst, muted, n: B.tabs.size });
  const grp = B.newGroupFor([tP.id, dup.id], { title: 'Visa', color: 'green' });
  await sleep(400);
  const chip = await ui(ctx, "(() => { const c = document.querySelector('.gchip'); return c ? c.textContent.trim() : null; })()");
  step('tab groups: named, coloured group shown as a chip in the tab strip', B.groups.has(grp.id) && grp.color === 'green' && /Visa/.test(chip || ''), { chip, grp });
  const order0 = B.ordered().map((x) => x.id);
  const last = order0.length - 1;
  const target = order0[last] === t2.id ? 0 : last;
  B.moveTab(t2.id, target);
  const order1 = B.ordered().map((x) => x.id);
  step('tabs: drag-to-reorder moves a tab', order1[target] === t2.id && order0[target] !== t2.id, { order0, order1 });

  // ---- reopen closed tab ----
  const closedUrl = dup.view.webContents.getURL();
  B.closeTab(dup.id);
  const re = B.reopenClosed();
  await waitLoad(re.view.webContents); await sleep(500);
  step('reopen closed tab (Ctrl+Shift+T) restores the page', re.view.webContents.getURL() === closedUrl, re.view.webContents.getURL());

  // ---- session restore ----
  B.saveSessionNow();
  const { BrowserData } = require('./browserData');
  const fresh = new BrowserData(ctx.store);
  const sess = fresh.lastSession;
  const snap = sess && sess.tabs.find((s) => s.url === pageUrl);
  let restored = null;
  if (snap) { restored = ctx.createTab(null, { restore: snap, background: true }); await until(() => restored.view.webContents.getURL() === pageUrl, 6000); }
  step('session restore: open tabs (with groups) saved and restored after restart', !!snap && sess.tabs.length >= 3 && (sess.groups || []).some((x) => x.title === 'Visa') && restored && restored.view.webContents.getURL() === pageUrl, { tabs: sess && sess.tabs.length, groups: sess && sess.groups });
  if (restored) B.closeTab(restored.id, { noRestore: true });

  // ---- password isolation ----
  ctx.activate(tP.id); await sleep(300);
  const page = await ctx.scan();
  const pwField = page.fields.find((x) => x.kind === 'password');
  step('passwords: the agent page scan never sees a password value', pwField && pwField.value === '' && !JSON.stringify(page).includes('S3cret-Smoke-Pw!'), pwField);
  const fr2 = await ctx.fill([{ fid: pwField.fid, value: 'typed-by-agent', confidence: 1 }]);
  const pwNow = await wcP.executeJavaScript("document.getElementById('pw').value", true);
  step('passwords: the agent cannot type into a password field', pwNow === 'S3cret-Smoke-Pw!' && fr2.rejected.length >= 1, { rejected: fr2.rejected });
  const origin = new URL(base).origin;
  data.savePassword({ origin, username: 'jane@example.com', password: 'S3cret-Smoke-Pw!' });
  const list = data.listPasswords();
  const item = list.find((x) => x.origin === origin);
  const onDisk = fs.readFileSync(path.join(ctx.app.getPath('userData'), 'passwords.bin')).toString('latin1');
  step('passwords: saved encrypted; listings never include the password', item && !('password' in item) && !JSON.stringify(H['passwords:list']()).includes('S3cret') && !onDisk.includes('S3cret'), { item, mode: ctx.store.encryptionMode });
  step('passwords: released only to the same origin', data.passwordFor(item.id, 'https://evil.example') == null && (data.passwordFor(item.id, origin) || {}).password === 'S3cret-Smoke-Pw!');
  const uiPre = fs.readFileSync(path.join(__dirname, '..', 'preload', 'ui-preload.js'), 'utf8');
  const agentSrc = ['agentHost.js'].map((x) => fs.readFileSync(path.join(__dirname, x), 'utf8')).join('\n') + fs.readFileSync(path.join(__dirname, '..', 'shared', 'agentTools.js'), 'utf8');
  step('passwords: no route from the Jiv UI or the agent to password values', !/passwords:reveal/.test(uiPre) && !/passwordFor|revealPassword|pw:fill/.test(agentSrc));

  // ---- internal pages (jiv://) ----
  const tH = B.openInternal('history'); await waitLoad(tH.view.webContents); await sleep(900);
  const hText = await tH.view.webContents.executeJavaScript('document.body.innerText', true);
  step('jiv://history lists visits', /Jiv browser test page/.test(hText), { text: hText.slice(0, 200), errs: consoleErrs.slice(-5) });
  let scanErr = ''; try { await ctx.scan(); } catch (e) { scanErr = e.message; }
  step('agent refuses to read or act on jiv:// browser pages', /Jiv Browser page/.test(scanErr), scanErr);
  const deny = await tH.view.webContents.executeJavaScript("window.jivInternal.invoke('passwords:reveal', 'x').then(() => 'ALLOWED', (e) => String(e.message || e))", true);
  step('jiv://history cannot call password channels (per-page allow list)', /not allowed/.test(deny), deny);
  await shot('ui-history.png');

  // ---- downloads ----
  const dlBy = (name) => data.listDownloads().filter((d) => d.filename === name || d.filename.startsWith(name.replace(/\.[^.]+$/, ''))).pop();
  ctx.activate(tP.id);
  wcP.downloadURL(`${base}/dl/slow.bin`);
  const d1 = await until(() => { const d = dlBy('slow.bin'); return d && d.state === 'progressing' && d.received > 0 ? d : null; }, 6000);
  if (d1) H['downloads:pause'](d1.id);
  await sleep(700);
  const pr = d1 && data.listDownloads().find((x) => x.id === d1.id);
  const pausedRec = pr && { state: pr.state, received: pr.received }; // snapshot (the record is live)
  const recvAtPause = pausedRec && pausedRec.received;
  await sleep(600);
  const still = d1 && data.listDownloads().find((x) => x.id === d1.id).received;
  if (d1) H['downloads:resume'](d1.id);
  const done1 = d1 && await until(() => { const d = data.listDownloads().find((x) => x.id === d1.id); return d && d.state === 'completed' ? d : null; }, 12000);
  step('downloads: pause, resume and complete', !!d1 && pausedRec && pausedRec.state === 'paused' && still === recvAtPause && done1 && fs.existsSync(done1.path) && fs.statSync(done1.path).size === 64 * 1024 * 20, { paused: pausedRec && pausedRec.state, recvAtPause, still, done: done1 && done1.state });
  wcP.downloadURL(`${base}/dl/slow.bin?2`);
  const d2 = await until(() => data.listDownloads().find((d) => d.id !== (d1 && d1.id) && /^slow/.test(d.filename) && d.state === 'progressing' && d.received > 0), 6000);
  if (d2) H['downloads:cancel'](d2.id);
  const c2 = d2 && await until(() => { const d = data.listDownloads().find((x) => x.id === d2.id); return d && d.state === 'cancelled' ? d : null; }, 5000);
  step('downloads: cancel removes the partial file', c2 && !fs.existsSync(c2.path), c2 && { state: c2.state });
  wcP.downloadURL(`${base}/dl/setup.exe`);
  const d3 = await until(() => { const d = dlBy('setup.exe'); return d && d.state === 'dangerous' ? d : null; }, 6000);
  step('downloads: a dangerous .exe is flagged and kept as .unconfirmed until the user decides', d3 && /\.exe files can harm/.test(d3.danger) && fs.existsSync(d3.path + '.unconfirmed') && !fs.existsSync(d3.path), d3 && { danger: d3.danger, file: path.basename(d3.path) });
  wcP.downloadURL(`${base}/dl/notes.txt`);
  await until(() => { const d = dlBy('notes.txt'); return d && d.state === 'completed'; }, 5000);
  const ring = await ui(ctx, "!document.getElementById('btn-dl').hidden");
  step('downloads: toolbar download button appears', ring);
  {
    const P = B.popup(); const pv = P.view && P.view();
    await ui(ctx, "document.getElementById('btn-dl').click()"); await sleep(700);
    const pb = pv ? pv.getBounds() : null; const vis = pv ? pv.getVisible() : false;
    const ptext = pv ? await pv.webContents.executeJavaScript("document.getElementById('root').innerText + '|' + document.getElementById('root').getBoundingClientRect().height", true) : '';
    step('downloads bubble opens from the toolbar and lists the files', P.kind() === 'downloads' && vis && /setup\.exe/.test(ptext) && pb && pb.height > 150, { pb, ptext: ptext.slice(-200) });
    await shot('ui-downloads-bubble.png');
    P.hide();
  }
  const tD = B.openInternal('downloads'); await waitLoad(tD.view.webContents); await sleep(900);
  const dText = await tD.view.webContents.executeJavaScript('document.body.innerText', true);
  step('jiv://downloads lists files with the dangerous-file warning', /setup\.exe/.test(dText) && /notes\.txt/.test(dText) && /harm|Keep|Discard/i.test(dText), dText.slice(0, 240));
  await shot('ui-downloads.png');

  // ---- settings page ----
  const tS = B.openInternal('settings'); await waitLoad(tS.view.webContents); await sleep(1000);
  const hasImport = await tS.view.webContents.executeJavaScript("!!document.querySelector('[data-anchor=import]')", true);
  let sText = await tS.view.webContents.executeJavaScript('document.body.innerText', true);
  await tS.view.webContents.executeJavaScript("location.hash = '#search'", true); await sleep(600);
  sText += '\n' + await tS.view.webContents.executeJavaScript('document.body.innerText', true);
  step('jiv://settings: search engine, on startup, appearance, privacy, passwords sections', ['Search engine', 'On startup', 'Appearance', 'Privacy', 'passwords'].every((k) => sText.includes(k)), sText.slice(0, 200));
  await shot('ui-settings.png');

  // ---- v0.14 Settings sections + Privacy Shield in a real page ----
  const v14 = await tS.view.webContents.executeJavaScript(`(() => {
    const t = (id) => (document.getElementById('s-' + id) || {}).textContent || '';
    return { ready: document.body.dataset.ready === '1', shield: t('shield'), sleep: t('sleep'), dl: t('downloads'), g: t('gestures') };
  })()`, true);
  step('v0.14 settings: Privacy Shield, Sleeping tabs, download engine and gesture editors render',
    v14.ready && /Fingerprinting protection/.test(v14.shield) && /Sites where the shield is off/.test(v14.shield) && /Filter lists/.test(v14.shield)
    && /Sleep after/.test(v14.sleep) && /Zerodha \/ Kite and Jiv Trade/.test(v14.sleep)
    && /Jiv download engine/.test(v14.dl) && /Connections per file/.test(v14.dl) && /Daily download window|Organize downloads/.test(v14.dl)
    && /Rocker gestures/.test(v14.g) && /Show the gesture trail/.test(v14.g) && /Add a gesture/.test(v14.g), { ready: v14.ready, shield: v14.shield.length, sleep: v14.sleep.length, dl: v14.dl.length, g: v14.g.length });
  const prevShield = B.bset().privacyShield; const prevAdblock = B.bset().adblock;
  const si = H['shield:set']({ level: 'strict' });
  const tShield = await openTab(ctx, pageUrl); await sleep(500);
  const fp = await tShield.view.webContents.executeJavaScript("Object.getOwnPropertyNames(window).some((n) => n.startsWith('__jiv_')) && /\\[native code\\]/.test(HTMLCanvasElement.prototype.toDataURL.toString())", true).catch(() => false);
  step('v0.14 Privacy Shield: Strict injects fingerprint protection into pages (native-looking functions) via shield:frameConfig', si.effective.level === 'strict' && si.effective.fingerprint === true && fp === true, { level: si.effective.level, fp });
  const off = H['shield:siteAdd'](pageUrl);
  tShield.view.webContents.reload(); await waitLoad(tShield.view.webContents); await sleep(500);
  const fpOff = await tShield.view.webContents.executeJavaScript("Object.getOwnPropertyNames(window).some((n) => n.startsWith('__jiv_'))", true).catch(() => null);
  step('v0.14 Privacy Shield: a site exception turns the shield off for that site', off.exceptions.length === 1 && fpOff === false, { exceptions: off.exceptions, fpOff });
  H['shield:siteClear']();
  B.saveBset ? B.saveBset({ privacyShield: prevShield, adblock: prevAdblock }) : H['shield:set']({ level: prevShield.level });
  B.closeTab(tShield.id);
  const tB = B.openInternal('bookmarks'); await waitLoad(tB.view.webContents); await sleep(900);
  const bText = await tB.view.webContents.executeJavaScript('document.body.innerText', true);
  step('jiv://bookmarks manager lists the bar folder and its links', /Visa sites/.test(bText) && /Travel\.State\.Gov/.test(bText), bText.slice(0, 200));
  const engineNames = await tS.view.webContents.executeJavaScript("[...document.querySelectorAll('#default-engine option')].map((option) => option.textContent.toLowerCase())", true);
  const sMain = hasImport && ['duckduckgo', 'ecosia'].every((name) => engineNames.includes(name));
  const jErrs = consoleErrs.filter((e) => e.startsWith('jiv://'));
  step('jiv:// pages render their content with no script errors', sMain && jErrs.length === 0, { hasImport, engineNames, jErrs });

  // ---- incognito launcher ----
  global.__incognitoSpawn = null;
  A.newIncognito();
  step('incognito: Ctrl+Shift+N starts a separate Incognito process', Array.isArray(global.__incognitoSpawn) && global.__incognitoSpawn.includes('--jiv-incognito'), global.__incognitoSpawn);

  // tidy: leave only the original form tab active (later steps read it)
  for (const t of [tH, tS, tD, tB, t2, re]) { try { if (t && B.tabs.has(t.id)) B.closeTab(t.id, { noRestore: true }); } catch { /* ignore */ } }
  try { if (B.tabs.has(tP.id)) B.closeTab(tP.id, { noRestore: true }); } catch { /* ignore */ }
}

/** Runs inside the Incognito process (second smoke pass, same profile folder as the first pass). */
async function runIncognito(ctx, { step, shot }) {
  const { session } = require('electron');
  const B = ctx.browser; const data = B.data();
  const base = baseUrl(); const ud = ctx.app.getPath('userData');
  const histFile = path.join(ud, 'history.json');
  const before = fs.existsSync(histFile) ? fs.readFileSync(histFile, 'utf8') : null;
  step('incognito: runs in its own in-memory partition', B.INCOGNITO === true && B.PARTITION === 'jiv-incognito' && session.fromPartition(B.PARTITION).isPersistent() === false, { partition: B.PARTITION });
  const t = await openTab(ctx, `${base}/browser.html?incognito=1`);
  await sleep(1200);
  data.flush && data.flush();
  const after = fs.existsSync(histFile) ? fs.readFileSync(histFile, 'utf8') : null;
  step('incognito: no history is saved (in memory or on disk)', data.visits.length === 0 && before === after && !String(after || '').includes('incognito=1'), { visits: data.visits.length, diskUnchanged: before === after });
  step('incognito: tab uses the incognito session, not the saved profile session', t.view.webContents.session === session.fromPartition('jiv-incognito'));
  const diskProfile = fs.existsSync(path.join(ud, 'profile.bin'));
  let prof = {}; try { prof = ctx.store.getProfile(); } catch { prof = { locked: true }; }
  step('incognito: the saved Jiv profile is hidden from the agent by default', diskProfile && Object.keys(prof).length === 0 && ctx.store.profileShared === false, { diskProfile, keys: Object.keys(prof).length });
  const bms = data.bookmarkOp('list');
  step('incognito: bookmarks are visible (read-only copy, like Chrome)', bms.length > 0, { bookmarks: bms.length });
  const cls = await ui(ctx, "document.body.classList.contains('incognito') && !document.getElementById('incog-badge').hidden");
  step('incognito: Incognito look with the badge', cls === true);
  const hud = await ui(ctx, "document.body.classList.contains('hud') && !document.body.classList.contains('tor')");
  step('incognito: red HUD theme like normal windows (Tor stays violet)', hud === true);
  await shot('ui-incognito.png');
}

module.exports = { runBrowser, runIncognito };
