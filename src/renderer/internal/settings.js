'use strict';
/* jiv://settings — chrome://settings-like page. Talks only to the allow-listed channels via jivInternal. */
const { api, $, $$, h, toast, safe, switchEl, dialog, confirmDlg } = window.jiv;
let B = null; // public browser settings
const main = $('#main');
const save = async (partial, msg) => { const r = await safe(api('browser:save', partial), msg); if (r) B = r; return r; };

const card = (...rows) => h('div', { class: 'card' }, rows);
const row = (title, sub, ...right) => h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { text: title }), sub ? h('div', { class: 'sub', text: sub }) : null), right);
const toggleRow = (title, sub, get, set) => row(title, sub, switchEl(get(), set, title));
const section = (id, title, ...kids) => h('section', { class: 'page', id: 's-' + id, 'data-s': id }, h('h1', { text: title }), kids);


// ---------------- Google account (like Chrome's "You and Google") ----------------
function googleCard() {
  const box = h('div', { class: 'card gacct', id: 'google-card' });
  const checksBox = h('div', { class: 'gchecks' });
  async function render() {
    const st = await safe(api('google:status')) || { signedIn: false };
    box.textContent = '';
    box.dataset.signedIn = st.signedIn ? '1' : '0';
    const avatar = h('div', { class: 'gavatar', 'aria-hidden': 'true', text: 'G' });
    const head = h('div', { class: 'row ghead' }, avatar,
      h('div', { class: 'grow' },
        h('div', { class: 'gtitle', text: st.signedIn ? 'Signed in to Google' : 'Sign in to Google websites' }),
        h('div', { class: 'sub', text: st.signedIn ? 'Gmail, YouTube, Drive and other Google sites open signed in. Only the presence of Google’s sign-in cookies is checked; Jiv never reads them.' : 'Sign in once to use Gmail, YouTube, Drive and other Google websites in Jiv.' })),
      st.signedIn
        ? [h('button', { text: 'Manage your Google Account', onclick: () => api('tabs:open', { url: 'https://myaccount.google.com/' }) }),
          h('button', { id: 'google-signout', text: 'Sign out of Google', onclick: async () => {
            if (!await confirmDlg('Sign out of Google?', 'This removes all google.com and youtube.com cookies from Jiv, so you are signed out of Gmail, YouTube, Drive and other Google sites in this browser. Your Google Account itself is not changed.', 'Sign out')) return;
            const r = await safe(api('google:signout')); if (r) { toast('Signed out of Google'); render(); }
          } })]
        : h('button', { class: 'primary', id: 'google-signin', text: 'Sign in with Google', onclick: () => safe(api('google:signin')) }));
    box.append(head,
      h('div', { class: 'row' }, h('div', { class: 'grow sub', text: 'This signs you in to Google websites only. It does not sync Chrome bookmarks, passwords, history or extensions — use Import below to bring those over. Jiv does not see your Google password: you type it on Google’s own page, and the Jiv Agent is never allowed on Google’s sign-in page.' })),
      h('details', { class: 'row gdetails' }, h('summary', { text: 'If Google says “This browser or app may not be secure”' }),
        h('div', { class: 'sub' },
          h('p', { text: 'Google blocks sign-in from browsers it cannot verify, especially apps built on embedded browser frameworks — Jiv is built on Electron (Chromium). This is Google’s decision, not a problem with your account. Jiv does not try to get around it.' }),
          h('p', { text: 'What you can do: try again (Jiv clears Google’s “rejected” marker first), sign in with a passkey, or use the “Sign in with Google” button on individual websites. Gmail and YouTube also work in your regular browser.' }),
          h('p', {}, 'Google’s explanation: ', h('a', { href: '#', text: 'Sign in with a supported browser', onclick: (e) => { e.preventDefault(); api('tabs:open', { url: 'https://support.google.com/accounts/answer/7675428' }); } })),
          checksBox)));
    const c = await safe(api('google:checks'));
    checksBox.textContent = '';
    if (c) {
      const ok = (b) => (b ? '✓' : '✗');
      checksBox.append(h('div', { class: 'gcheck-title', text: 'What Jiv shows Google’s sign-in page' }), h('ul', { class: 'gchecks-list' },
        h('li', { text: `${ok(c.uaOk)} Standard Chromium ${String(c.chromium).split('.')[0]} user agent, the same one every Chromium browser sends (no “Electron” token, never “Google Chrome”)` }),
        h('li', { text: `${ok(c.clientHints && /Chromium/.test(c.clientHints['sec-ch-ua'] || ''))} Client hints match the built-in Chromium: ${c.clientHints ? c.clientHints['sec-ch-ua'] : '—'}` }),
        h('li', { text: `${ok(!c.automation && !c.remoteDebugging)} No automation flags, remote debugging off` }),
        h('li', { text: `${ok(c.javascript)} JavaScript on` }),
        h('li', { text: `${ok(c.thirdPartyCookiesForGoogleSignIn)} Third-party cookies allowed for accounts.google.com` })));
    }
  }
  render();
  window.addEventListener('focus', render);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
  return box;
}

// ---------------- Import passwords (CSV) ----------------
const PW_HOWTO = [
  ['Chrome', ['Open Chrome and go to chrome://password-manager/settings (or ⋮ → Passwords and autofill → Google Password Manager → Settings).', 'Next to “Export passwords”, click Download file.', 'Enter your Windows / Mac password if asked. Chrome saves “Chrome Passwords.csv”.', 'Come back here and click Choose CSV file.']],
  ['Edge', ['Open Edge and go to edge://wallet/passwords (or ⋯ → Settings → Passwords).', 'Click ⋯ (More actions) next to Saved passwords → Export passwords → Export passwords.', 'Confirm with your Windows PIN or password. Edge saves “Microsoft Edge Passwords.csv”.', 'Come back here and click Choose CSV file.']],
  ['Firefox', ['Open Firefox and go to about:logins (or ☰ → Passwords).', 'Click ⋯ (top right) → Export passwords… → Export.', 'Confirm with your system password. Firefox saves “logins.csv”.', 'Come back here and click Choose CSV file.']],
];
function pwHowto() {
  return h('div', { class: 'pwhowto' }, PW_HOWTO.map(([name, steps]) => h('details', { class: 'howto', 'data-browser': name.toLowerCase() }, h('summary', { text: `How to export from ${name}` }), h('ol', {}, steps.map((t) => h('li', { text: t }))))));
}
const STATUS_TEXT = { new: 'New', same: 'Already saved', conflict: 'Different password saved' };
/** Review screen: the main process sends only masked values. */
function pwReviewDialog(rv) {
  return new Promise((resolve) => {
    const choices = {};
    const conflicts = rv.items.filter((i) => i.status === 'conflict');
    const close = (v) => { back.remove(); resolve(v); };
    const c = rv.counts;
    const saveN = () => c.new + conflicts.filter((i) => choices[i.key] === 'replace').length;
    const saveBtn = h('button', { class: 'primary', id: 'pwimport-save', text: '', onclick: () => close({ choices }) });
    const upd = () => { saveBtn.textContent = saveN() ? `Save ${saveN()} password${saveN() === 1 ? '' : 's'}` : 'Done'; };
    const conflictRows = conflicts.map((i) => {
      choices[i.key] = 'keep';
      const sel = h('select', { 'aria-label': `What to do with ${i.username} on ${i.host}`, 'data-key': i.key }, h('option', { value: 'keep', text: 'Keep existing' }), h('option', { value: 'replace', text: 'Replace with imported' }));
      sel.onchange = () => { choices[i.key] = sel.value; upd(); };
      return h('tr', { class: 'conflict' }, h('td', { class: 'ell', text: i.host }), h('td', { class: 'ell', text: i.username || '(no username)' }), h('td', { class: 'pwm', text: i.password }), h('td', {}, sel));
    });
    const setAll = (v) => { for (const i of conflicts) choices[i.key] = v; for (const sel of back.querySelectorAll('tr.conflict select')) sel.value = v; upd(); };
    const listRows = rv.items.filter((i) => i.status !== 'conflict').slice(0, 500).map((i) => h('tr', { class: i.status }, h('td', { class: 'ell', text: i.host }), h('td', { class: 'ell', text: i.username || '(no username)' }), h('td', { class: 'pwm', text: i.password }), h('td', { class: 'st', text: STATUS_TEXT[i.status] || i.status })));
    const chip = (n, t, cls) => h('span', { class: 'chip ' + (cls || '') }, h('b', { text: String(n) }), ' ' + t);
    const back = h('div', { class: 'dlg-back' }, h('div', { class: 'dlg wide pwreview', role: 'dialog', 'aria-label': 'Review imported passwords' },
      h('h3', { text: `Review ${c.total} row${c.total === 1 ? '' : 's'} from ${rv.formatName}${rv.file ? ` (${rv.file})` : ''}` }),
      h('div', { class: 'chips' }, chip(c.new, 'new'), chip(c.same, 'already saved'), chip(c.conflict, 'conflict' + (c.conflict === 1 ? '' : 's'), c.conflict ? 'warn' : ''), chip(c.skipped, 'skipped'), c.fileDup ? chip(c.fileDup, 'repeated in the file') : null),
      h('div', { class: 'sub', text: 'Passwords stay hidden here. Nothing is saved until you click Save. Saved passwords are encrypted on this PC and only ever filled into the website they belong to — the Jiv Agent can never read them.' }),
      conflicts.length ? [h('h4', { text: 'Same site and username, different password' }),
        h('div', { class: 'bulk' }, h('button', { text: 'Keep all existing', onclick: () => setAll('keep') }), h('button', { text: 'Replace all with imported', onclick: () => setAll('replace') })),
        h('table', { class: 'pwtable' }, h('tr', {}, h('th', { text: 'Site' }), h('th', { text: 'Username' }), h('th', { text: 'Imported password' }), h('th', { text: '' })), conflictRows)] : null,
      listRows.length ? [h('h4', { text: 'Passwords in the file' }), h('table', { class: 'pwtable' }, h('tr', {}, h('th', { text: 'Site' }), h('th', { text: 'Username' }), h('th', { text: 'Password' }), h('th', { text: '' })), listRows)] : null,
      rv.skipped.length ? [h('h4', { text: `Skipped (${rv.skipped.length})` }), h('ul', { class: 'skipped' }, rv.skipped.slice(0, 200).map((x) => h('li', { text: `Row ${x.line}: ${x.url || '(no address)'}${x.username ? ` · ${x.username}` : ''} — ${x.why}` })))] : null,
      h('div', { class: 'actions' }, h('button', { text: 'Cancel', onclick: () => close(null) }), saveBtn)));
    upd();
    document.body.append(back);
  });
}
function pwDoneDialog(r) {
  return new Promise((resolve) => {
    const close = (v) => { back.remove(); resolve(v); };
    const back = h('div', { class: 'dlg-back' }, h('div', { class: 'dlg pwdone', role: 'dialog', 'aria-label': 'Passwords imported' },
      h('h3', { text: 'Passwords imported' }),
      h('div', { text: `Saved ${r.added} new password${r.added === 1 ? '' : 's'}${r.replaced ? `, replaced ${r.replaced}` : ''}${r.kept ? `, kept ${r.kept} existing` : ''}${r.skipped ? `; ${r.skipped} row${r.skipped === 1 ? '' : 's'} skipped` : ''}.` }),
      r.canDeleteFile ? h('div', { class: 'warnbox', text: `The file ${r.file || ''} still holds all these passwords in plain text. Anyone or any program that can open it can read them, and it may be backed up or synced. Delete the CSV file overwrites it with random data first and then deletes it, so it is not left in the Recycle Bin.` }) : null,
      h('div', { class: 'actions' }, h('button', { text: r.canDeleteFile ? 'Keep the file' : 'Close', onclick: () => close(false) }), r.canDeleteFile ? h('button', { class: 'primary', id: 'pwimport-delete', text: 'Delete the CSV file', onclick: () => close(true) }) : null)));
    document.body.append(back);
  });
}
async function runPwImport() {
  const rv = await safe(api('pwimport:pick'));
  if (!rv) return;
  const ans = await pwReviewDialog(rv);
  if (!ans) { await safe(api('pwimport:cancel', { id: rv.id })); toast('Import cancelled. Nothing was saved.'); return; }
  const r = await safe(api('pwimport:commit', { id: rv.id, choices: ans.choices }));
  if (!r) return;
  document.dispatchEvent(new Event('jiv:passwords-changed'));
  if (await pwDoneDialog(r)) { const d = await safe(api('pwimport:deleteFile', { id: rv.id })); if (d) toast(`Deleted ${d.deleted}`); }
}
function pwImportCard() {
  return h('div', {}, h('h2', { text: 'Import passwords', 'data-anchor': 'pwimport' }),
    card(row('Import passwords from Chrome, Edge or Firefox', 'Export your passwords to a CSV file in that browser (steps below), then choose the file. You review everything before anything is saved.', h('button', { class: 'primary', id: 'pwimport-pick', text: 'Choose CSV file…', disabled: !!(B && B.incognito), onclick: runPwImport })),
      h('div', { class: 'row' }, pwHowto())));
}

// ---------------- You and Jiv ----------------
async function youSection() {
  const imp = h('div');
  const s = section('you', 'You and Jiv',
    h('h2', { text: 'Google account', 'data-anchor': 'google' }), googleCard(),
    h('h2', { text: 'Jiv' }),
    card(row('Jiv AI assistant', 'Your Jiv profile, AI keys (kept in the OS keychain), research and agent settings', h('button', { text: 'Open', onclick: () => api('jiv:openAiSettings') }))),
    h('h2', { text: 'Import bookmarks and settings', 'data-anchor': 'import' }), imp);
  const det = await safe(api('importer:detect')) || [];
  const list = det.length ? det : [];
  const sel = h('select', { 'aria-label': 'Browser to import from' }, list.map((d) => h('option', { value: d.id, text: d.name + (d.available ? '' : ' (not found on this PC)'), disabled: !d.available })));
  const cbB = h('input', { type: 'checkbox', checked: true }); const cbH = h('input', { type: 'checkbox', checked: true });
  imp.append(card(
    row('Import from', 'Chrome, Edge and Firefox profiles on this PC are read from a copy; nothing is changed there. Passwords are imported separately from a CSV file (below).', sel),
    h('div', { class: 'row' }, h('label', {}, cbB, ' Bookmarks'), h('label', {}, cbH, ' Browsing history'), h('div', { class: 'grow' }),
      h('button', { class: 'primary', text: 'Import', disabled: !list.some((d) => d.available), onclick: async () => {
        const r = await safe(api('importer:run', { source: sel.value, bookmarks: cbB.checked, history: cbH.checked }));
        if (r) toast(`Imported ${r.bookmarks} bookmarks and ${r.history} history entries from ${r.source}.`);
      } })),
    row('Passwords', 'Import a CSV file exported from Chrome, Edge or Firefox. You review the list before anything is saved.', h('button', { id: 'import-passwords', text: 'Import passwords', disabled: !!B.incognito, onclick: () => { location.hash = '#pwimport'; runPwImport(); } })),
    row('Bookmarks HTML file', 'Import or export the standard Netscape bookmarks file (works with every browser).',
      h('button', { text: 'Import file', onclick: async () => { const r = await safe(api('bookmarks:import')); if (r) toast(`Imported ${r.count || 0} bookmarks.`); } }),
      h('button', { text: 'Export', onclick: async () => { const r = await safe(api('bookmarks:export')); if (r) toast('Saved to ' + r); } }))));
  return s;
}

// ---------------- Autofill and passwords ----------------
async function autofillSection() {
  const pwList = h('div', { class: 'card' }); const never = h('div');
  const info = await safe(api('browser:info')) || {};
  async function renderPw() {
    const r = await safe(api('passwords:list')) || { items: [], never: [] };
    pwList.textContent = '';
    if (!r.items.length) pwList.append(h('div', { class: 'row' }, h('div', { class: 'sub', text: 'Saved passwords will appear here.' })));
    for (const p of r.items) {
      const pw = h('span', { class: 'pw', text: '••••••••' }); let shown = false; let timer = null;
      pwList.append(h('div', { class: 'row pwrow' }, h('div', { class: 'grow ell' }, h('div', { text: p.origin }), h('div', { class: 'sub', text: p.username || '(no username)' })), pw,
        h('button', { class: 'icon', title: 'Show password', 'aria-label': 'Show password', text: '👁', onclick: async () => {
          if (shown) { pw.textContent = '••••••••'; shown = false; return; }
          const v = await safe(api('passwords:reveal', p.id)); if (v == null) return;
          pw.textContent = v; shown = true; clearTimeout(timer); timer = setTimeout(() => { pw.textContent = '••••••••'; shown = false; }, 30000);
        } }),
        h('button', { class: 'icon', title: 'Delete', 'aria-label': 'Delete password', text: '🗑', onclick: async () => { if (await confirmDlg('Delete password?', `${p.username || ''} on ${p.origin}`, 'Delete')) { await safe(api('passwords:delete', p.id), 'Password deleted'); renderPw(); } } })));
    }
    never.textContent = '';
    if (r.never.length) never.append(h('h2', { text: 'Never saved' }), card(...r.never.map((o) => row(o, null, h('button', { class: 'icon', text: '✕', title: 'Remove', onclick: async () => { await safe(api('passwords:removeNever', o)); renderPw(); } })))));
  }
  await renderPw();
  document.addEventListener('jiv:passwords-changed', () => renderPw());
  const s = section('autofill', 'Autofill and passwords',
    h('h2', { text: 'Password Manager', 'data-anchor': 'passwords' }),
    h('div', { class: 'warnbox', text: `Passwords are encrypted on this PC (${info.passwordsEncrypted === 'os' ? 'OS key store: Windows DPAPI / macOS Keychain / Linux libsecret' : 'OS encryption unavailable - stored with a local key'}). The Jiv Agent can never read, fill or type a password; only you can, by clicking a saved login in the page dropdown.` }),
    card(toggleRow('Offer to save passwords', null, () => B.passwords.offer, (v) => save({ passwords: { ...B.passwords, offer: v } }, 'Saved')),
      toggleRow('Show saved logins when you click a sign-in field', 'You still pick the login yourself; nothing is filled automatically.', () => B.passwords.autofill, (v) => save({ passwords: { ...B.passwords, autofill: v } }, 'Saved'))),
    h('h2', { text: 'Saved passwords' }), pwList, never,
    pwImportCard(),
    h('h2', { text: 'Addresses and more' }),
    card(toggleRow('Offer to fill addresses from my Jiv profile', 'Off by default. When on, address forms show a "Fill address" suggestion; fields are only filled after you click it.', () => B.addressAutofill, (v) => save({ addressAutofill: v }, v ? 'Address autofill is on' : 'Address autofill is off')),
      B.incognito ? toggleRow('Use my Jiv profile in this Incognito window', 'Off by default in Incognito (also for the Jiv Agent).', () => info.profileShared, async (v) => { await safe(api('incognito:shareProfile', v)); }) : null,
      row('Edit profile', 'Name, address, phone and documents live in your Jiv profile', h('button', { text: 'Open', onclick: () => api('jiv:openAiSettings') }))));
  return s;
}

// ---------------- Privacy and security ----------------
const PERM_LABEL = { camera: 'Camera', microphone: 'Microphone', geolocation: 'Location', notifications: 'Notifications', popups: 'Pop-ups and redirects', clipboard: 'Clipboard', midi: 'MIDI devices' };
async function privacySection() {
  const sitesBox = h('div');
  async function renderSites() {
    const r = await safe(api('sites:list')) || { perms: {}, zoom: {}, httpOk: {}, defaults: B.permDefaults };
    sitesBox.textContent = '';
    sitesBox.append(h('h2', { text: 'Default behaviour' }), card(...Object.keys(PERM_LABEL).map((k) => {
      const opts = k === 'popups' ? [['block', "Don't allow sites to send pop-ups"], ['allow', 'Sites can send pop-ups']] : [['ask', 'Sites can ask'], ['block', "Don't allow sites to ask"]];
      const sel = h('select', { 'aria-label': PERM_LABEL[k] }, opts.map(([v, l]) => h('option', { value: v, text: l })));
      sel.value = B.permDefaults[k] || opts[0][0];
      sel.addEventListener('change', () => save({ permDefaults: { [k]: sel.value } }, 'Saved'));
      return row(PERM_LABEL[k], null, sel);
    })));
    const origins = Object.keys(r.perms);
    sitesBox.append(h('h2', { text: 'Per-site permissions' }), card(...(origins.length ? origins.map((o) => h('div', { class: 'row' },
      h('div', { class: 'grow ell' }, h('div', { text: o }), h('div', { class: 'perm', text: Object.entries(r.perms[o]).map(([p, v]) => `${PERM_LABEL[p] || p}: ${v}`).join(' · ') })),
      h('button', { text: 'Reset', onclick: async () => { await safe(api('sites:reset', o), 'Reset'); renderSites(); } }))) : [row('No sites have special permissions', null)])));
    const zooms = Object.entries(r.zoom);
    sitesBox.append(h('h2', { text: 'Zoom levels' }), card(...(zooms.length ? zooms.map(([host, f]) => row(host, Math.round(f * 100) + '%', h('button', { class: 'icon', text: '✕', title: 'Remove', onclick: async () => { await safe(api('sites:reset', 'https://' + host)); renderSites(); } }))) : [row('No per-site zoom levels', null)])));
    const http = Object.keys(r.httpOk);
    if (http.length) sitesBox.append(h('h2', { text: 'Sites allowed to load over HTTP' }), card(...http.map((host) => row(host, null, h('button', { class: 'icon', text: '✕', onclick: async () => { await safe(api('sites:reset', 'http://' + host)); renderSites(); } })))));
    sitesBox.append(h('div', { class: 'row' }, h('button', { class: 'danger', text: 'Reset all site settings', onclick: async () => { if (await confirmDlg('Reset all site settings?', 'Permissions, zoom levels and HTTP exceptions for every site.', 'Reset')) { await safe(api('sites:clear'), 'Site settings reset'); renderSites(); } } })));
  }
  // clear browsing data panel
  const range = h('select', { 'aria-label': 'Time range' }, [['hour', 'Last hour'], ['day', 'Last 24 hours'], ['week', 'Last 7 days'], ['month', 'Last 4 weeks'], ['all', 'All time']].map(([v, l]) => h('option', { value: v, text: l })));
  const cb = {}; const item = (k, label, sub, on = true) => { cb[k] = h('input', { type: 'checkbox', checked: on, id: 'cb-' + k }); return h('label', { class: 'radio', for: 'cb-' + k }, cb[k], h('div', {}, h('div', { text: label }), sub ? h('div', { class: 'sub', text: sub }) : null)); };
  const clearCard = card(row('Time range', null, range), item('history', 'Browsing history', 'Clears history and the recently-closed list'), item('downloads', 'Download history', 'Files stay on disk'),
    item('cookies', 'Cookies and other site data', 'Signs you out of most sites (cleared for all time)'), item('cache', 'Cached images and files', '(cleared for all time)'),
    item('passwords', 'Passwords', null, false), item('sites', 'Site settings', null, false),
    h('div', { class: 'row' }, h('div', { class: 'grow' }), h('button', { class: 'primary', id: 'clear-run', text: 'Clear data', onclick: async () => {
      const o = { range: range.value }; for (const k of Object.keys(cb)) o[k] = cb[k].checked; o.closed = o.history;
      const r = await safe(api('clear:run', o)); if (r) toast(r.done.length ? 'Cleared: ' + r.done.join(', ') + (r.note ? '. ' + r.note : '') : 'Nothing selected');
    } })));
  range.value = 'hour';
  const cookieRadios = [['allow', 'Allow third-party cookies'], ['block3pIncognito', 'Block third-party cookies in Incognito'], ['block3p', 'Block third-party cookies'], ['blockAll', 'Block all cookies (not recommended)']].map(([v, l]) => {
    const r = h('input', { type: 'radio', name: 'cookies', value: v, checked: B.cookies === v }); r.addEventListener('change', () => save({ cookies: v }, 'Saved'));
    return h('label', { class: 'radio' }, r, h('span', { text: l }));
  });
  await renderSites();
  return section('privacy', 'Privacy and security',
    h('h2', { text: 'Clear browsing data', 'data-anchor': 'clear' }), clearCard,
    h('h2', { text: 'Third-party cookies' }), card(...cookieRadios),
    h('h2', { text: 'Security' }),
    card(toggleRow('Safe Browsing (look-alike & phishing warnings)', 'Warns before opening sites that imitate official or well-known sites. Runs on this PC; no URLs are sent anywhere.', () => B.safeBrowsing, (v) => save({ safeBrowsing: v }, 'Saved')),
      toggleRow('Always use secure connections (HTTPS-First)', 'Upgrades navigations to HTTPS and warns before loading a site that doesn\'t support it.', () => B.httpsFirst, (v) => save({ httpsFirst: v }, 'Saved')),
      toggleRow('Remove tracking parameters from links', 'Removes common tracking parameters from page links. Keeps recognizable sign-in, verification and signed links intact.', () => B.stripTrackingParams, (v) => save({ stripTrackingParams: v }, 'Saved')),
      toggleRow('Trim cross-site referrers', 'Shares the source website’s origin when you follow links to another site. The path and query stay private.', () => B.trimCrossSiteReferrer, (v) => save({ trimCrossSiteReferrer: v }, 'Saved')),
      toggleRow('Send a "Do Not Track" request', null, () => B.doNotTrack, (v) => save({ doNotTrack: v }, 'Saved'))),
    h('h2', { text: 'Site settings' }), sitesBox);
}

// ---------------- Appearance ----------------
function appearanceSection() {
  const theme = h('select', { 'aria-label': 'Theme' }, [['hud', 'Jiv HUD – red, techy (default)'], ['light', 'Light'], ['dark', 'Dark'], ['system', 'Use system setting']].map(([v, l]) => h('option', { value: v, text: l })));
  theme.value = B.theme; theme.addEventListener('change', async () => { const r = await safe(api('theme:set', theme.value), 'Theme changed'); if (r) { B = r; setTimeout(() => location.reload(), 250); } });
  const home = h('input', { type: 'url', placeholder: 'New tab page', value: B.homeUrl || '', 'aria-label': 'Home page URL' });
  home.addEventListener('change', () => save({ homeUrl: home.value }, home.value ? 'Home page saved' : 'Home button opens the new-tab page'));
  return section('appearance', 'Appearance',
    card(row('Theme', B.incognito ? 'Incognito windows always use the red HUD look (Tor adds violet)' : null, theme),
      toggleRow('Show home button', null, () => B.showHome, (v) => save({ showHome: v }, 'Saved')),
      row('Home page', 'Leave empty to use the new-tab page', home),
      toggleRow('Show bookmarks bar', 'Ctrl+Shift+B', () => B.showBookmarksBar, (v) => save({ showBookmarksBar: v }, 'Saved'))));
}

// ---------------- Search engine ----------------
async function searchSection() {
  const box = h('div');
  async function render() {
    const c = await safe(api('search:get')); if (!c) return;
    const def = h('select', { id: 'default-engine', 'aria-label': 'Search engine used in the address bar' }, c.engines.map((e) => h('option', { value: e.id, text: e.name })));
    def.value = c.defaultId;
    def.addEventListener('change', async () => { await safe(api('search:setDefault', def.value), 'Default search engine changed'); render(); });
    const tbl = h('table', { class: 'list engines' }, h('tr', {}, h('th', { text: 'Search engine' }), h('th', { text: 'Shortcut' }), h('th', { text: 'URL with %s in place of query' }), h('th', {})),
      c.engines.map((e) => h('tr', {}, h('td', {}, e.name, e.id === c.defaultId ? h('span', { class: 'pill', text: 'Default' }) : null), h('td', { class: 'k mono', text: e.keyword }), h('td', { class: 'u ell mono', text: e.url, title: e.url }),
        h('td', {}, e.id !== c.defaultId ? h('button', { class: 'icon', title: 'Make default', text: '★', onclick: async () => { await safe(api('search:setDefault', e.id), `${e.name} is now the default`); render(); } }) : null,
          h('button', { class: 'icon', title: 'Edit', text: '✎', onclick: async () => {
            const f = e.builtin ? [{ name: 'keyword', label: 'Shortcut (type it then a space in the address bar)', value: e.keyword }] : [{ name: 'name', label: 'Search engine', value: e.name }, { name: 'keyword', label: 'Shortcut', value: e.keyword }, { name: 'url', label: 'URL with %s in place of query', value: e.url }];
            const r = await dialog('Edit search engine', f); if (!r) return;
            await safe(api('search:save', { ...e, ...r }), 'Saved'); render();
          } }),
          !e.builtin && e.id !== c.defaultId ? h('button', { class: 'icon', title: 'Delete', text: '🗑', onclick: async () => { await safe(api('search:remove', e.id), 'Deleted'); render(); } }) : null))));
    box.textContent = '';
    box.append(card(row('Search engine used in the address bar', 'The Jiv Agent\'s web search uses it too (with a DuckDuckGo fallback).', def)),
      h('h2', { text: 'Manage search engines and site search' }),
      card(h('div', { class: 'row' }, h('div', { class: 'grow sub', text: 'Type a shortcut then Space or Tab in the address bar to search that site.' }),
        h('button', { text: 'Add', id: 'add-engine', onclick: async () => {
          const r = await dialog('Add search engine', [{ name: 'name', label: 'Search engine' }, { name: 'keyword', label: 'Shortcut' }, { name: 'url', label: 'URL with %s in place of query', placeholder: 'https://example.com/search?q=%s' }], 'Add');
          if (!r) return; await safe(api('search:save', r), 'Search engine added'); render();
        } })), h('div', { class: 'row' }, tbl)),
      card(toggleRow('Show search suggestions from the search engine', 'Off by default: what you type is sent to the engine as you type. History and bookmark suggestions always work offline.', () => c.remoteSuggest, async (v) => { await safe(api('search:remoteSuggest', v), 'Saved'); })));
  }
  await render();
  return section('search', 'Search engine', box);
}

// ---------------- Tor windows (v0.10) ----------------
async function torSection() {
  const box = h('div');
  const LABEL = { none: 'Connect directly (no bridge)', obfs4: 'Built-in obfs4 bridges', snowflake: 'Built-in Snowflake', meek: 'Built-in meek (Azure)', custom: 'Bridges I enter' };
  async function render(c) {
    c = c || await safe(api('tor:config')) || { bridges: 'none', custom: [], modes: ['none'] };
    box.textContent = '';
    const sel = h('select', { 'aria-label': 'Tor bridges' }, (c.modes || ['none']).map((m) => h('option', { value: m, text: LABEL[m] || m })));
    sel.value = c.bridges;
    const ta = h('textarea', { rows: 4, spellcheck: false, 'aria-label': 'Bridge lines, one per line', placeholder: 'obfs4 192.0.2.1:443 FINGERPRINT cert=… iat-mode=0' });
    ta.value = (c.custom || []).join('\n');
    const save = async () => { const n = await safe(api('tor:setConfig', { bridges: sel.value, custom: ta.value }), 'Saved'); if (n) { if (n.note) window.jiv.toast(n.note); render({ ...c, ...n }); } };
    sel.addEventListener('change', () => { if (sel.value !== 'custom') save(); else ta.focus(); });
    box.append(
      h('div', { class: 'note', text: 'A Tor window (Ctrl+Alt+N, or ⋮ → New Tor window) sends everything through the Tor network, with its own memory-only cookies, no history, no passwords, no extensions and no AI. Normal and Incognito windows never use Tor. It is not as strong as Tor Browser – if your safety depends on staying anonymous, use Tor Browser.' }),
      card(row('Open a Tor window', c.bundled ? `Tor ${c.version || ''} is included with Jiv.` : 'Tor is not included in this build, so Tor windows cannot connect.', h('button', { text: 'New Tor window', onclick: () => safe(api('tor:open')) }))),
      h('h2', { text: 'Bridges' }),
      card(row('If Tor is blocked where you are', 'Bridges are hidden relays that help you connect. Changes apply to the next Tor window you open.', sel),
        sel.value === 'custom' || (c.custom || []).length ? h('div', { class: 'pad' }, h('div', { class: 'sub', text: 'Get bridge lines from bridges.torproject.org or a friend; one per line.' }), ta, h('div', { class: 'row' }, h('button', { text: 'Save bridges', onclick: save }))) : null));
  }
  await render();
  return section('tor', 'Tor windows', box);
}

// ---------------- Jiv Search (v0.10; no AI) ----------------
async function jivSearchSection() {
  const box = h('div');
  async function render(c) {
    c = c || await safe(api('jivsearch:config')) || { apis: [] };
    box.textContent = '';
    const keyRows = c.apis.map((a) => row(`${a.name} key`, a.key ? `Saved: ${a.key}` : 'Not saved',
      h('button', { text: a.key ? 'Replace key' : 'Add key', onclick: async () => {
        const r = await dialog(`${a.name} key`, [{ name: 'key', label: 'Paste the API key (stored encrypted on this device; never shown again)' }], 'Save');
        if (!r) return; const n = await safe(api('jivsearch:setKey', { api: a.id, key: r.key }), 'Key saved'); if (n) render(n);
      } }),
      a.key ? h('button', { class: 'danger', text: 'Remove', onclick: async () => { const n = await safe(api('jivsearch:setKey', { api: a.id, key: '' }), 'Key removed'); if (n) render(n); } }) : null));
    const sel = h('select', { 'aria-label': 'Search source' }, [h('option', { value: 'none', text: 'Free sources, no key (DuckDuckGo, then Bing, then Wikipedia)' }), ...c.apis.map((a) => h('option', { value: a.id, text: `${a.name} (your key), then the free sources` }))]);
    sel.value = c.api; sel.addEventListener('change', async () => { const n = await safe(api('jivsearch:setConfig', { api: sel.value }), 'Saved'); if (n) render(n); });
    box.append(
      h('div', { class: 'note', text: 'Jiv Search searches the web, reads the top pages and writes a short summary from their own sentences, with numbered links to every source. It runs on this device: no AI and no key needed, and it works in Normal mode. Start with ? in the address bar or press Alt+Enter, or use the Jiv Search button on the new-tab page. In the Jiv panel, type “search: …”.' }),
      card(
        h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'jsdef', checked: !c.defaultJiv, onchange: async () => { const n = await safe(api('jivsearch:setConfig', { defaultJiv: false }), 'Saved'); if (n) render(n); } }), h('div', {}, h('div', { text: 'Address bar searches with your search engine (default)' }), h('div', { class: 'sub', text: 'A “Jiv Search” suggestion is offered under what you type; ? or Alt+Enter uses Jiv Search.' }))),
        h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'jsdef', checked: !!c.defaultJiv, onchange: async () => { const n = await safe(api('jivsearch:setConfig', { defaultJiv: true }), 'Saved'); if (n) render(n); } }), h('div', {}, h('div', { text: 'Address bar uses Jiv Search' }), h('div', { class: 'sub', text: 'Typed searches open a Jiv Search summary. Web addresses and site shortcuts (“wiki …”) still go to the site or engine.' })))),
      h('h2', { text: 'Search source' }),
      card(row('Where results come from', 'The free sources may ask for a human check or limit requests; Jiv never bypasses that. It tries the next source or offers your normal search engine. A search API key is optional.', sel), ...keyRows),
      h('h2', { text: 'Privacy' }),
      card(toggleRow('Remember my Jiv searches on this device', 'Off by default. When on, your last 50 Jiv searches are stored encrypted and shown on an empty Jiv Search page. Never in Incognito.', () => c.history, async (v) => { const n = await safe(api('jivsearch:setConfig', { history: v }), v ? 'Jiv Search history on' : 'Jiv Search history off and cleared'); if (n) render(n); }),
        row('Clear Jiv Search history and answers kept for this session', 'Answers are cached in memory for 30 minutes so going back is instant.', h('button', { text: 'Clear', onclick: async () => { await safe(api('jivsearch:clearHistory')); await safe(api('jivsearch:clearCache'), 'Cleared'); } }))));
  }
  await render();
  return section('jivsearch', 'Jiv Search', box);
}

// ---------------- Default browser ----------------
async function defaultSection() {
  const st = await safe(api('default:status')) || {};
  const msg = h('div', { class: 'sub' });
  return section('default', 'Default browser', card(row('Default browser', st.isDefault ? 'Jiv Browser is your default browser' : 'Make Jiv Browser the default browser', st.isDefault ? null : h('button', { class: 'primary', text: 'Make default', onclick: async () => { const r = await safe(api('default:set')); if (r) { msg.textContent = r.note; toast(r.note); } } })), h('div', { class: 'row' }, msg)));
}

// ---------------- On startup ----------------
function startupSection() {
  const pages = h('div');
  const renderPages = () => {
    pages.textContent = '';
    if (B.startup.mode !== 'pages') return;
    pages.append(...B.startup.pages.map((u, i) => row(u, null, h('button', { class: 'icon', text: '✕', title: 'Remove', onclick: async () => { const p = B.startup.pages.filter((_, j) => j !== i); await save({ startup: { mode: 'pages', pages: p } }); renderPages(); } }))),
      h('div', { class: 'row' }, h('button', { text: 'Add a new page', onclick: async () => { const r = await dialog('Add a new page', [{ name: 'url', label: 'Site URL', placeholder: 'https://' }], 'Add'); if (!r || !r.url) return; await save({ startup: { mode: 'pages', pages: [...B.startup.pages, /^\w+:/.test(r.url) ? r.url : 'https://' + r.url] } }); renderPages(); } }),
        h('button', { text: 'Use current pages', onclick: async () => { const r = await safe(api('startup:useCurrent')); if (r) B = r; renderPages(); } })));
  };
  const radios = [['newtab', 'Open the New Tab page'], ['continue', 'Continue where you left off'], ['pages', 'Open a specific page or set of pages']].map(([v, l]) => {
    const r = h('input', { type: 'radio', name: 'startup', value: v, checked: B.startup.mode === v });
    r.addEventListener('change', async () => { await save({ startup: { mode: v, pages: B.startup.pages } }, 'Saved'); renderPages(); });
    return h('label', { class: 'radio' }, r, h('span', { text: l }));
  });
  renderPages();
  return section('startup', 'On startup', card(...radios, pages), h('div', { class: 'note', text: 'Pinned tabs are always restored.' }));
}

// ---------------- Languages ----------------
function languagesSection() {
  const langs = h('input', { type: 'text', value: B.spellLangs.join(', '), 'aria-label': 'Spell-check languages' });
  langs.addEventListener('change', () => save({ spellLangs: langs.value.split(/[\s,]+/).filter(Boolean) }, 'Saved'));
  return section('languages', 'Languages', card(toggleRow('Spell check', 'Check for spelling errors when you type text on web pages. Suggestions appear in the right-click menu.', () => B.spellcheck, (v) => save({ spellcheck: v }, 'Saved')),
    row('Spell-check languages', 'Comma-separated, e.g. en-US, en-GB, fr, hi (Windows uses its own dictionaries)', langs)));
}

// ---------------- Downloads ----------------
async function downloadsSection() {
  const info = await safe(api('browser:info')) || {};
  const loc = h('div', { class: 'sub mono', text: B.downloads.dir || info.downloadsDir || '' });
  const conc = h('select', { 'aria-label': 'Maximum simultaneous downloads' },
    ...[1, 2, 3, 4, 5, 6, 8, 10].map((n) => h('option', { value: String(n), selected: (B.downloads.maxConcurrent || 3) === n, text: String(n) })));
  conc.addEventListener('change', () => save({ downloads: { ...B.downloads, maxConcurrent: Number(conc.value) || 3 } }, 'Saved'));
  const parConn = h('select', { 'aria-label': 'Connections per download' },
    ...[3, 4, 6, 8].map((n) => h('option', { value: String(n), selected: (B.downloads.parallelConnections || 3) === n, text: n === 3 ? '3 (Chromium default)' : String(n) })));
  const parStat = h('span', { class: 'sub', 'aria-live': 'polite', 'data-testid': 'parallel-status' });
  const drawPar = async () => { const st = await safe(api('downloads:parallelStatus')); if (st) parStat.textContent = st.text; };
  parConn.addEventListener('change', async () => { await save({ downloads: { ...B.downloads, parallelConnections: Number(parConn.value) || 3 } }, 'Saved — restart Jiv Browser to apply'); drawPar(); });
  drawPar();
  const schedule = B.downloads.schedule;
  const scheduleStart = h('input', { type: 'time', value: schedule.start, required: true, 'aria-label': 'Download window start' });
  const scheduleEnd = h('input', { type: 'time', value: schedule.end, required: true, 'aria-label': 'Download window end' });
  const scheduleEnabled = h('input', { type: 'checkbox', checked: schedule.enabled });
  const scheduleStatus = h('span', { role: 'status', class: 'sub' });
  const scheduleForm = h('form', { class: 'row', onsubmit: async (event) => {
    event.preventDefault();
    if (scheduleEnabled.checked && scheduleStart.value === scheduleEnd.value) {
      scheduleStatus.textContent = 'Choose different start and end times.';
      return;
    }
    await save({ downloads: { schedule: { enabled: scheduleEnabled.checked, start: scheduleStart.value, end: scheduleEnd.value } } }, 'Saved');
    scheduleStatus.textContent = '';
  } }, h('label', {}, scheduleEnabled, ' Enable'), h('label', {}, 'From ', scheduleStart), h('label', {}, 'To ', scheduleEnd),
  h('button', { type: 'submit', text: 'Save schedule' }), scheduleStatus);
  return section('downloads', 'Downloads', card(
    row('Location', null, loc, h('button', { text: 'Change', onclick: async () => { const r = await safe(api('downloads:pickDir')); if (r) { loc.textContent = r; B.downloads.dir = r; toast('Saved'); } } })),
    toggleRow('Ask where to save each file before downloading', null, () => B.downloads.ask, (v) => save({ downloads: { ...B.downloads, ask: v } }, 'Saved')),
    row('Maximum simultaneous downloads', 'Extra downloads wait in a queue. Pausing one frees a slot for the next.', conc),
    B.incognito || B.tor ? null : toggleRow('Organize downloads into folders', 'Puts common file types in Documents, Images, Video, Audio and Archives inside your download location.', () => B.downloads.categoryFolders, (v) => save({ downloads: { categoryFolders: v } }, 'Saved')),
    B.incognito || B.tor ? null : row('Daily download window', 'Starts queued downloads during these local hours while Jiv is running. Files already transferring can finish.', scheduleForm),
    toggleRow('Parallel downloads (faster when the server allows it)', 'Off by default — Chromium’s own ParallelDownloading (same as chrome://flags/#enable-parallel-downloading). Splits large files into a few HTTP Range requests. Needs a restart to apply. Helps only when the server supports ranges; single-stream, DRM and many protected files stay one connection. Not a custom downloader: Jiv does not spoof the browser or bypass server limits.', () => !!(B.downloads && B.downloads.parallelAccelerated), async (v) => {
      await save({ downloads: { ...B.downloads, parallelAccelerated: v } }, 'Saved — restart Jiv Browser to apply');
      await safe(api('downloads:parallelRestartHint'));
      drawPar();
    }),
    row('Connections per download', 'Used only when parallel downloads are on and the server allows it. 3 is Chromium’s default. More connections can help when a server limits each connection; it cannot go faster than your internet line, and some servers refuse or slow down many connections. Needs a restart.', parConn),
    row('Parallel downloads status', null, parStat)),
    engineCard(),
    card(
      toggleRow('Keep awake while downloading', 'Off by default. Asks the operating system to keep the computer from sleeping (no display wake lock) only while a file is actively transferring, so the screen can turn off but the PC may stay awake. Lid-close, hibernate, forced sleep and OS policy still win. Nothing downloads while the laptop is actually asleep or powered off.', () => !!(B.downloadPower && B.downloadPower.keepAwakeWhileDownloading), (v) => save({ downloadPower: { ...(B.downloadPower || {}), keepAwakeWhileDownloading: v } }, 'Saved')),
      toggleRow('Also keep awake on battery', 'Off by default. Only matters when “Keep awake while downloading” is on. Uses more battery; leave off unless you need it.', () => !!(B.downloadPower && B.downloadPower.keepAwakeOnBattery), (v) => save({ downloadPower: { ...(B.downloadPower || {}), keepAwakeOnBattery: v } }, 'Saved')),
      toggleRow('Keep downloading after closing the window', 'Off by default. Closing the window hides Jiv in the notification area (tray) so downloads can finish. Use Quit in the tray menu or ⋮ → Exit to leave fully. Jiv does not start itself with Windows.', () => !!(B.downloadPower && B.downloadPower.continueInTray), async (v) => {
        await save({ downloadPower: { ...(B.downloadPower || {}), continueInTray: v } }, 'Saved');
        if (v) await safe(api('downloads:trayExplain'));
      })),
    h('div', { class: 'note', text: `Executables, scripts and files from look-alike sites are held with a warning until you choose Keep. Clearing the list never deletes files on disk. ${B.downloads.segmentedEngine && !B.tor ? 'With the Jiv download engine, unfinished downloads continue where they stopped after a restart (when the server supports it); others show as Failed – use Retry.' : 'After a restart, unfinished downloads show as Failed — use Retry (a fresh download).'} SHA-256 checks, the daily window and category folders work with both engines. Speed depends on your network.` }));
}

/** v0.14 Jiv download engine: multi-connection segments, resume across restarts, speed limit, auto-retry. */
function engineCard() {
  const D = B.downloads;
  if (B.tor) return card(row('Jiv download engine', 'Off in Tor windows: files download over one Tor connection with Chromium’s own downloader.', h('span', { class: 'pill', text: 'Off in Tor' })));
  const setD = (patch) => save({ downloads: { ...B.downloads, ...patch } }, 'Saved');
  const limit = h('input', { type: 'number', min: '0', max: '10000000', step: '50', value: String(D.speedLimitKBps || 0), 'aria-label': 'Speed limit in KB/s (0 = unlimited)', class: 'speed-limit' });
  limit.addEventListener('change', () => { const n = Math.max(0, Math.min(10000000, Math.round(Number(limit.value) || 0))); limit.value = String(n); setD({ speedLimitKBps: n }); });
  return card(
    toggleRow('Jiv download engine (multi-connection, resumable)', 'On by default. Splits large files into several parts downloaded at once when the server allows it, and continues where it stopped after a crash, restart or lost connection (the file is re-checked first; a changed file starts again). Uses this window’s cookies and proxy. Small files and servers without range support use one connection.', () => D.segmentedEngine !== false, (v) => setD({ segmentedEngine: v })),
    row('Connections per file', '4 by default. More can help when a server limits each connection; some servers slow down or refuse many connections.', selectEl('Connections per file', [[2, '2'], [4, '4 (default)'], [6, '6'], [8, '8']], D.engineConnections || 4, (v) => setD({ engineConnections: Number(v) }))),
    row('Speed limit for all downloads', 'KB/s, 0 = unlimited. Applies at once to running engine downloads.', limit),
    toggleRow('Retry automatically', 'On by default. A dropped connection is retried a few times with a growing pause, trying mirror links if you added any, before the download is marked Failed.', () => D.autoRetry !== false, (v) => setD({ autoRetry: v })));
}

// ---------------- Extensions ----------------
async function extensionsSection() {
  const box = h('div');
  async function render(r) {
    r = r || await safe(api('extensions:list')) || { enabled: false, paths: [], loaded: [] };
    box.textContent = '';
    box.append(card(toggleRow('Allow unpacked extensions', 'Off by default. Loads extension folders you choose (developer-mode style).', () => r.enabled, async (v) => render(await safe(api('extensions:setEnabled', v)))),
      ...r.paths.map((p) => { const l = (r.loaded || []).find((e) => e.path === p); return row(l ? `${l.name} ${l.version || ''}` : p.split(/[\\/]/).pop(), p, l ? h('span', { class: 'pill', text: 'Loaded' }) : null, h('button', { text: 'Remove', onclick: async () => render(await safe(api('extensions:remove', p))) })); }),
      h('div', { class: 'row' }, h('button', { text: 'Load unpacked', disabled: r.incognito, onclick: async () => { const x = await safe(api('extensions:add')); if (x) render(x); } }))),
    h('div', { class: 'warnbox', text: 'Limits: the Chrome Web Store cannot install into Jiv Browser, and Electron supports only part of the Chrome extension APIs (content scripts, basic background service workers, some chrome.* APIs). Many extensions (password managers, VPNs, ones needing chrome.tabs UI or native messaging) will not work. Extensions can read the pages you visit - only load ones you trust.' }));
  }
  await render();
  return section('extensions', 'Extensions', box);
}

// ---------------- Privacy Shield (v0.14) ----------------
const selectEl = (label, options, value, onchange) => {
  const sel = h('select', { 'aria-label': label }, options.map(([v, l]) => h('option', { value: String(v), text: l, selected: String(v) === String(value) })));
  sel.addEventListener('change', () => onchange(sel.value, sel));
  return sel;
};
const LEVEL_TEXT = {
  off: 'Off – nothing is blocked. Pages load exactly as the site sends them.',
  standard: 'Standard – blocks ads and trackers (EasyList + EasyPrivacy), hides empty ad slots, skips click-tracking redirects. Works on almost every site.',
  strict: 'Strict – Standard plus fingerprinting protection, third-party cookie blocking, tracking-parameter removal, referrer trimming and generic ad hiding. Some sites may break; turn the shield off for those.',
};
async function shieldSection() {
  const box = h('div');
  async function render(r) {
    r = r || await safe(api('shield:info'));
    box.textContent = '';
    if (!r) { box.append(card(row('Privacy Shield', 'Status unavailable'))); return; }
    const S = r.settings; const E = r.effective;
    const set = async (patch, msg = 'Saved') => { const x = await safe(api('shield:set', patch), msg); if (x) { B = await api('browser:get'); render(x); } };
    const levelOpts = [['off', 'Off'], ['standard', 'Standard (recommended)'], ['strict', 'Strict']];
    const normalLevel = S.levelExplicit ? S.level : (B.adblock ? 'standard' : S.level);
    const mode = h('div', { class: 'card', 'data-testid': 'shield-mode' },
      row('Protection in normal windows', LEVEL_TEXT[normalLevel], selectEl('Privacy Shield level', levelOpts, normalLevel, (v) => set({ level: v }))),
      row('Protection in Incognito and Tor windows', `Strict by default. ${LEVEL_TEXT[S.privateLevel]}`, selectEl('Privacy Shield level in private windows', [['strict', 'Strict (default)'], ['standard', 'Standard']], S.privateLevel, (v) => set({ privateLevel: v }))),
      r.privateWindow ? h('div', { class: 'row' }, h('div', { class: 'grow sub', text: `This is a private window: it uses the ${E.level} level.` })) : null);
    const strictOnly = ' (Strict level)';
    const toggles = card(
      toggleRow('Fingerprinting protection' + strictOnly, 'Adds tiny, per-site noise to canvas, WebGL and audio readouts so sites can’t link your visits. A site sees stable values for the whole session; they change every time Jiv starts. Never applied on Zerodha / Kite, Google sign-in or human-verification checks.', () => S.fingerprint, (v) => set({ fingerprint: v })),
      toggleRow('Hide ad slots (cosmetic filtering)', 'Hides the empty boxes left where ads were blocked. Site-specific rules on Standard, also generic rules on Strict.', () => S.cosmetic, (v) => set({ cosmetic: v })),
      toggleRow('Block third-party cookies' + strictOnly, 'Cross-site cookies are dropped. Google sign-in and human-verification checks keep theirs so you can still sign in.', () => S.thirdPartyCookies, (v) => set({ thirdPartyCookies: v })),
      toggleRow('Skip tracking redirects and remove tracking parameters', 'Opens the real link behind Google, Facebook, Instagram, YouTube, Reddit, Outlook Safe Links and Slack redirect wrappers. On Strict it also removes utm_ / fbclid style parameters.', () => S.stripTrackers, (v) => set({ stripTrackers: v })));
    // site exceptions
    const siteIn = h('input', { type: 'text', placeholder: 'example.com', 'aria-label': 'Website to turn the shield off for', class: 'shield-site-input' });
    const addSite = async () => { const v = siteIn.value.trim(); if (!v) return; const x = await safe(api('shield:siteAdd', v), 'Shield turned off for that site'); if (x) render(); };
    siteIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') addSite(); });
    const exc = r.exceptions || [];
    const sites = card(
      row('Sites where the shield is off', 'Nothing is blocked or changed on these sites. You can also use the 🛡 button in the address bar.', siteIn, h('button', { text: 'Add', onclick: addSite })),
      ...(exc.length ? exc.map((o) => row(o.replace(/^https?:\/\//, ''), o, h('button', { text: 'Remove', 'aria-label': `Turn the shield back on for ${o}`, onclick: async () => { const x = await safe(api('shield:siteRemove', o), 'Shield back on for that site'); if (x) render(); } })))
        : [h('div', { class: 'row' }, h('div', { class: 'grow sub', text: 'No exceptions.' }))]),
      exc.length ? h('div', { class: 'row' }, h('button', { text: 'Remove all exceptions', onclick: async () => { if (!await confirmDlg('Remove all exceptions?', 'Privacy Shield will apply on every site again.', 'Remove all')) return; const x = await safe(api('shield:siteClear'), 'Exceptions removed'); if (x) render(); } })) : null);
    // filter lists
    const L = r.lists || {}; const meta = L.lists || {};
    const listText = !L.available ? 'Filter lists are missing from this build.' : `${(meta.lists || []).map((l) => `${l.name} ${l.version || ''}`).join(' · ')} – ${L.source === 'updated' ? 'updated' : 'bundled'} ${String(meta.builtAt || '').slice(0, 10)}${r.updateDue ? ' · update due' : ''}`;
    const lastTxt = r.lastUpdate && r.lastUpdate.at ? ` Last update attempt ${new Date(r.lastUpdate.at).toLocaleString()}: ${r.lastUpdate.ok ? 'OK' : `failed – ${r.lastUpdate.error}`}.` : '';
    const upd = h('button', { text: 'Update now', 'data-testid': 'shield-update', disabled: !r.canUpdate, onclick: async (e) => { e.target.disabled = true; e.target.textContent = 'Updating…'; const x = await safe(api('shield:updateLists'), 'Filter lists updated'); render(x || undefined); } });
    const lists = card(
      row('Filter lists', listText + lastTxt, upd, L.source === 'updated' && r.canUpdate ? h('button', { text: 'Use bundled lists', onclick: async () => { const x = await safe(api('shield:resetLists'), 'Using the bundled lists'); if (x) render(x); } }) : null),
      r.canUpdate ? toggleRow('Update filter lists automatically', 'Off by default. Checks every few hours and downloads EasyList + EasyPrivacy from easylist.to when the lists are more than 4 days old. Blocking always works offline with the bundled lists.', () => S.autoUpdateLists, (v) => set({ autoUpdateLists: v })) : h('div', { class: 'row' }, h('div', { class: 'grow sub', text: 'Lists are not downloaded in Incognito or Tor windows; update them from a normal window.' })));
    const st = r.stats; const statText = st ? `On the current tab: ${st.ads || 0} ads/trackers blocked, ${st.unwrapped || 0} redirects skipped, ${st.fp || 0} fingerprinting attempts noised, ${st.cookies || 0} cookies blocked.` : '';
    box.append(mode, h('h2', { text: 'Protections' }), toggles, h('h2', { text: 'Site exceptions' }), sites, h('h2', { text: 'Filter lists' }), lists,
      h('div', { class: 'note', text: `${statText} Changes apply to new pages; reload open tabs to apply fingerprinting protection. Privacy Shield never touches Jiv Trade, and AI mode settings are separate.` }));
  }
  await render();
  return section('shield', 'Privacy Shield', box);
}

// ---------------- Sleeping tabs (v0.14) ----------------
async function sleepSection() {
  const box = h('div');
  async function render() {
    const st = await safe(api('sleep:status')) || {};
    const C = (B && B.sleepingTabs) || { enabled: true, minutes: 30, memorySaver: true, neverSleepSites: [] };
    const set = async (patch) => { const r = await save({ sleepingTabs: { ...C, ...patch } }, 'Saved'); if (r) render(); };
    box.textContent = '';
    const siteIn = h('input', { type: 'text', placeholder: 'example.com', 'aria-label': 'Site that should never sleep', class: 'sleep-site-input' });
    const add = () => { const v = siteIn.value.trim(); if (v) set({ neverSleepSites: [...(C.neverSleepSites || []), v] }); };
    siteIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    const sites = C.neverSleepSites || [];
    const pressure = st.pressure ? ` Memory now: ${st.pressure.level}${st.pressure.browserMB ? `, Jiv uses about ${st.pressure.browserMB} MB` : ''}.` : '';
    box.append(card(
      toggleRow('Put inactive tabs to sleep', 'On by default. A background tab you haven’t used for a while is unloaded to free memory; its page, history and scroll position come back when you click it. Sleeping tabs show 💤 in the tab strip.', () => C.enabled, (v) => set({ enabled: v })),
      row('Sleep after', 'Time since you last used the tab.', selectEl('Sleep after', [[5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes (default)'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours']], C.minutes, (v) => set({ minutes: Number(v) }))),
      toggleRow('Sleep sooner when memory is low', 'On by default. When the PC is short of memory the wait is halved (or quartered when memory is critical, but never under 2 minutes).', () => C.memorySaver, (v) => set({ memorySaver: v })),
      row('Status', `${st.sleeping || 0} of ${st.total || 0} tabs sleeping.${pressure}`, h('button', { text: 'Wake all tabs', disabled: !st.sleeping, onclick: async () => { await safe(api('sleep:wakeAll'), 'All tabs awake'); render(); } }))),
    h('h2', { text: 'Never sleep' }),
    card(
      row('Always protected', 'Zerodha / Kite and Jiv Trade, Jiv pages, the active tab, pinned tabs, tabs playing audio or video, tabs with unsaved form input, tabs that are loading, and tabs with DevTools open never sleep.', h('span', { class: 'pill', text: 'Always' })),
      row('Sites that never sleep', 'Add sites you need kept live (chat, dashboards, live scores). Subdomains are included. You can also right-click a tab → Never put this tab to sleep.', siteIn, h('button', { text: 'Add', onclick: add })),
      ...(sites.length ? sites.map((s) => row(s, null, h('button', { text: 'Remove', 'aria-label': `Allow ${s} to sleep`, onclick: () => set({ neverSleepSites: sites.filter((x) => x !== s) }) })))
        : [h('div', { class: 'row' }, h('div', { class: 'grow sub', text: 'No sites added.' }))])));
  }
  await render();
  return section('sleep', 'Sleeping tabs', box);
}

// ---------------- Keyboard shortcuts ----------------
const KEYS = [['Show / hide Jiv panel', 'Alt+J'], ['New tab', 'Ctrl+T'], ['New Incognito window', 'Ctrl+Shift+N'], ['Reopen closed tab', 'Ctrl+Shift+T'], ['Close tab', 'Ctrl+W / Ctrl+F4'], ['Next / previous tab', 'Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PgDn / Ctrl+PgUp'], ['Go to tab 1–8 / last tab', 'Ctrl+1 … Ctrl+8 / Ctrl+9'],
  ['Search tabs', 'Ctrl+Shift+A'], ['Focus address bar', 'Ctrl+L / Alt+D / F6'], ['Search with default engine', 'Ctrl+K / Ctrl+E'], ['Back / forward', 'Alt+Left / Alt+Right · mouse buttons 4 / 5'], ['Home page', 'Alt+Home'], ['Reload / hard reload', 'F5, Ctrl+R / Ctrl+Shift+R, Shift+F5'],
  ['Find in page / next / previous', 'Ctrl+F / F3, Ctrl+G / Shift+F3, Ctrl+Shift+G'], ['Zoom in / out / reset', 'Ctrl+= / Ctrl+- / Ctrl+0 · also Ctrl and numpad + / − / 0 · Ctrl+mouse wheel'], ['Full screen', 'F11'], ['Print', 'Ctrl+P'], ['Save page', 'Ctrl+S'], ['Open file', 'Ctrl+O'],
  ['View source', 'Ctrl+U'], ['Developer tools', 'F12 / Ctrl+Shift+I / Ctrl+Shift+J'], ['Bookmark this tab / all tabs', 'Ctrl+D / Ctrl+Shift+D'], ['Show bookmarks bar', 'Ctrl+Shift+B'], ['Bookmark manager', 'Ctrl+Shift+O'], ['History', 'Ctrl+H'], ['Downloads', 'Ctrl+J'],
  ['Clear browsing data', 'Ctrl+Shift+Delete'], ['Settings', 'Ctrl+,'], ['Jiv Trade', 'Ctrl+Shift+Y'], ['New window', 'Ctrl+N (opens a new tab — Jiv Browser uses one window)']];
function shortcutsSection() {
  const q = h('input', { type: 'search', placeholder: 'Search shortcuts', 'aria-label': 'Search shortcuts', class: 'shortcuts-filter' });
  const box = h('div');
  const draw = () => {
    const s = q.value.trim().toLowerCase();
    const rows = KEYS.filter(([a, k]) => !s || (a + ' ' + k).toLowerCase().includes(s))
      .map(([a, k]) => row(a, null, h('span', { class: 'mono sub', text: k })));
    box.textContent = '';
    box.append(card(...(rows.length ? rows : [h('div', { class: 'empty', text: 'No matching shortcuts' })])));
  };
  q.addEventListener('input', draw); draw();
  return section('shortcuts', 'Keyboard shortcuts',
    h('div', { class: 'row shortcuts-filter-row' }, q),
    box,
    h('div', { class: 'note', text: 'Shortcuts use the standard Chrome bindings. Plain keys and typing in text fields are never stolen. Custom remapping is not available yet. Jiv Trade has its own hotkeys inside the trading window.' }));
}

// ---------------- Mouse gestures ----------------
const GESTURE_ACTIONS = [['back', 'Back'], ['forward', 'Forward'], ['reload', 'Reload'], ['stop', 'Stop loading'], ['scrollTop', 'Scroll to top'], ['scrollBottom', 'Scroll to bottom'],
  ['newTab', 'New tab'], ['closeTab', 'Close tab'], ['reopenTab', 'Reopen closed tab'], ['nextTab', 'Next tab'], ['prevTab', 'Previous tab'], ['duplicateTab', 'Duplicate tab'],
  ['zoomIn', 'Zoom in'], ['zoomOut', 'Zoom out'], ['fullscreen', 'Full screen'], ['downloads', 'Downloads'], ['none', 'Do nothing']];
const DIR_WORD = { up: 'Up', down: 'Down', left: 'Left', right: 'Right' };
const ARROW = { up: '↑', down: '↓', left: '←', right: '→' };
const DEFAULT_SHAPES = ['left', 'right', 'up', 'down', 'down-right', 'up-down'];
const shapeLabel = (k) => k.split('-').map((d) => DIR_WORD[d]).join(' then ');
const shapeArrows = (k) => k.split('-').map((d) => ARROW[d]).join('');
function gesturesSection() {
  const box = h('div');
  const render = () => {
    const G = B.mouseGestures || { enabled: false, thresholdPx: 40, trail: true, map: {}, rocker: { enabled: false } };
    const setG = (patch, msg = 'Saved') => save({ mouseGestures: { ...(B.mouseGestures || {}), ...patch } }, msg).then((r) => { if (r) render(); });
    const thr = h('input', { type: 'number', min: '16', max: '120', step: '1', value: String(G.thresholdPx || 40), 'aria-label': 'Gesture distance in pixels', class: 'gesture-distance' });
    thr.addEventListener('change', () => {
      const n = Math.max(16, Math.min(120, Math.round(Number(thr.value) || 40)));
      thr.value = String(n);
      setG({ thresholdPx: n });
    });
    const map = G.map || {};
    const mapRows = Object.keys(map).sort((a, b) => a.split('-').length - b.split('-').length || a.localeCompare(b)).map((k) => row(shapeLabel(k), null,
      h('span', { class: 'mono sub gesture-arrows', text: shapeArrows(k) }),
      selectEl(`Action for ${shapeLabel(k)}`, GESTURE_ACTIONS, map[k], (v) => setG({ map: { ...map, [k]: v } })),
      DEFAULT_SHAPES.includes(k) ? null : h('button', { text: 'Remove', 'aria-label': `Remove gesture ${shapeLabel(k)}`, onclick: () => { const m = { ...map }; delete m[k]; setG({ map: m }, 'Gesture removed'); } })));
    // add a new shape: up to three strokes
    const strokeSel = (label) => h('select', { 'aria-label': label }, [['', '—'], ['up', 'Up ↑'], ['down', 'Down ↓'], ['left', 'Left ←'], ['right', 'Right →']].map(([v, l]) => h('option', { value: v, text: l })));
    const s1 = strokeSel('First stroke'); const s2 = strokeSel('Second stroke'); const s3 = strokeSel('Third stroke');
    const act = selectEl('Action for the new gesture', GESTURE_ACTIONS, 'newTab', () => {});
    const addShape = () => {
      const k = [s1.value, s2.value, s3.value].filter(Boolean);
      const dup = k.some((d, i) => i && d === k[i - 1]);
      if (!k.length || dup) { toast(dup ? 'Two strokes in a row must go in different directions.' : 'Choose at least one stroke.'); return; }
      setG({ map: { ...map, [k.join('-')]: act.value } }, 'Gesture saved');
    };
    const R = G.rocker || { enabled: false, leftThenRight: 'forward', rightThenLeft: 'back' };
    box.textContent = '';
    box.append(
      card(toggleRow('Two-finger swipe to go Back / Forward', 'On by default. Swipe two fingers left or right on your touchpad, like Chrome. An arrow shows first; lift your fingers to go. Swiping back the other way or moving vertically cancels. It only works when the page cannot scroll further sideways, so carousels, tables and wide pages scroll normally. A mouse with a sideways-tilting wheel sends the same signal, so turn this off if that triggers it by accident.', () => !(B.touchpadSwipe && B.touchpadSwipe.enabled === false), (v) => save({ touchpadSwipe: { enabled: v } }, 'Saved'))),
      card(
        toggleRow('Enable mouse gestures', 'Off by default. Hold the right mouse button and drag. A short drag still opens the normal right-click menu.', () => !!G.enabled, (v) => setG({ enabled: v })),
        toggleRow('Show the gesture trail', 'Draws a thin red line and the recognised action while you drag.', () => G.trail !== false, (v) => setG({ trail: v })),
        row('Minimum drag distance', 'Pixels before a gesture counts (16–120). Smaller = more sensitive.', thr)),
      h('h2', { text: 'Gesture actions' }),
      card(...mapRows,
        h('div', { class: 'row gesture-add' }, h('div', { class: 'grow' }, h('div', { text: 'Add a gesture' }), h('div', { class: 'sub', text: 'Up to three strokes, e.g. Up then Left. Saving an existing shape changes its action.' })), s1, s2, s3, act, h('button', { text: 'Add', onclick: addShape })),
        h('div', { class: 'row' }, h('button', { text: 'Restore default gestures', onclick: () => setG({ map: {} }, 'Default gestures restored') }))),
      h('h2', { text: 'Rocker gestures' }),
      card(
        toggleRow('Enable rocker gestures', 'Off by default. Hold one mouse button and click the other. Holding the left button never fires while you are selecting text.', () => !!R.enabled, (v) => setG({ rocker: { ...R, enabled: v } })),
        row('Hold left, click right', null, selectEl('Action for hold left, click right', GESTURE_ACTIONS, R.leftThenRight, (v) => setG({ rocker: { ...R, leftThenRight: v } }))),
        row('Hold right, click left', null, selectEl('Action for hold right, click left', GESTURE_ACTIONS, R.rightThenLeft, (v) => setG({ rocker: { ...R, rightThenLeft: v } })))),
      h('div', { class: 'note', text: 'Gestures never run on Google sign-in, US visa portals, payment/checkout pages, captcha frames, jiv:// pages, in Incognito windows, or while you are typing or selecting text. They never submit a form or confirm a trade, and Jiv Trade hotkeys are separate. Mouse buttons 4 and 5 still go Back / Forward.' }));
  };
  render();
  return section('gestures', 'Gestures', box);
}

// ---------------- Income tax (Jiv ITR) ----------------
async function itrSection() {
  const st = await safe(api('itr:status')) || {};
  const info = h('div', { class: 'sub', text: st.ay ? `AY ${st.ay} under the ${st.act}. Rules verified on ${st.verifiedOn} (version ${st.rulesVersion}).${st.lastCheck ? ` Last official check: ${new Date(st.lastCheck.checkedAt).toLocaleString()}${(st.lastCheck.blocked || []).length ? ` – changes found, blocked: ${st.lastCheck.blocked.join(', ')}` : ''}.` : ''}` : '' });
  return section('itr', 'Income tax (ITR)', card(
    row('Jiv ITR', 'Guided questions, ITR form recommendation, old vs new regime comparison and filling of the return you have open on incometax.gov.in. Jiv never logs in, submits, e-verifies or pays. Assistant, not a CA.', h('button', { text: 'Open Jiv ITR', onclick: () => safe(api('tabs:open', { url: 'jiv://itr' })) })),
    toggleRow('Check official sources for tax-rule changes', 'At most once a day when you open Jiv ITR. Fetches two incometax.gov.in pages. Fetched pages never change Jiv\'s figures; a change blocks the affected calculations until a Jiv update.', () => !!(B.itr ? B.itr.autoCheckRules : true), (v) => save({ itr: { autoCheckRules: v } }, 'Saved')),
    row('Rules', null, info, h('button', { text: 'Check now', onclick: async (e) => { e.target.disabled = true; const r = await safe(api('itr:checkUpdates', { auto: false }), 'Checked'); e.target.disabled = false; if (r) info.textContent = `AY ${r.ay}. Rules verified ${r.verifiedOn}. Checked ${new Date(r.lastCheck.checkedAt).toLocaleString()}: ${r.lastCheck.changes.filter((c) => c.affects.length).length} relevant change(s)${r.lastCheck.errors.length ? `, ${r.lastCheck.errors.length} error(s)` : ''}.`; } }))),
    h('div', { class: 'note', text: 'Your ITR answers are stored encrypted on this device, per assessment year, and follow the PIN lock. PAN, Aadhaar and bank numbers are masked on screen and are never typed into the portal or sent to AI.' }));
}

// ---------------- Reset / About ----------------
function resetSection() {
  return section('reset', 'Reset settings', card(row('Restore settings to their original defaults', 'Resets search engines, startup pages, theme, cookies, site defaults and toggles. Bookmarks, history and saved passwords are kept.',
    h('button', { class: 'danger', text: 'Reset settings', onclick: async () => { if (await confirmDlg('Reset settings?', 'This resets browser settings to their defaults.', 'Reset settings')) { const r = await safe(api('browser:reset'), 'Settings reset'); if (r) { B = r; build(); } } } }))));
}
async function aboutSection() {
  const i = await safe(api('browser:info')) || {};
  return section('about', 'About Jiv Browser', card(row('Jiv Browser', `Version ${i.version} · Chromium ${i.chrome} · Electron ${i.electron} · V8 ${i.v8} · ${i.platform}/${i.arch}`),
    row('User agent', i.userAgent), row('Profile path', i.userData), row('Updates', 'Jiv Browser does not update itself. Install a new version to update Chromium.')));
}

// ---------------- External control and token accounting ----------------
function controlSection() {
  const statusLine = h('div', { class: 'sub', role: 'status', text: 'Checking session…' });
  const origins = h('input', { type: 'text', placeholder: 'https://example.com, https://your-site.com', 'aria-label': 'Approved website origins' });
  const interactive = h('input', { type: 'checkbox', checked: false });
  const credential = h('input', { type: 'text', readOnly: true, 'aria-label': 'Session pairing credential' });
  const secret = h('div', { class: 'row', hidden: true }, h('div', { class: 'grow' }, h('div', { text: 'Pairing credential (shown once)' }), credential,
    h('div', { class: 'sub', text: 'Use as an Authorization: Bearer credential in a trusted native MCP client. Select and copy it manually; do not share it in chat.' })));
  const start = h('button', { class: 'primary', text: 'Start 30-minute session', onclick: async () => {
    start.disabled = true;
    const r = await safe(api('control:start', { origins: origins.value, interactive: interactive.checked }));
    if (r?.token) { credential.value = r.token; secret.hidden = false; secret.style.removeProperty('display'); }
    await refresh();
  } });
  const stop = h('button', { text: 'Stop and revoke access', disabled: true, onclick: async () => {
    await safe(api('control:stop')); credential.value = ''; secret.hidden = true; await refresh();
  } });
  const docList = h('div', { class: 'sub', text: 'Start an interactive session to choose application documents.' });
  const pickDocs = h('button', { text: 'Choose documents…', disabled: true, onclick: async () => {
    pickDocs.disabled = true; await safe(api('control:pickDocuments')); await refresh();
  } });
  const clearDocs = h('button', { text: 'Clear document tray', disabled: true, onclick: async () => {
    await safe(api('control:clearDocuments')); await refresh();
  } });
  const usage = h('div', { class: 'card' });
  const range = h('select', { 'aria-label': 'Token accounting period' }, h('option', { value: 'today', text: 'Today (UTC)' }), h('option', { value: 'all', text: 'Last 90 days' }));
  range.onchange = () => refreshUsage();
  const fmt = n => Number(n || 0).toLocaleString();
  async function refresh() {
    const st = await safe(api('control:status'));
    if (!st) return;
    start.disabled = !!(st.enabled || st.busy || st.unavailable);
    stop.disabled = !st.enabled;
    pickDocs.disabled = clearDocs.disabled = !(st.enabled && st.interactive && !st.busy);
    if (!st.enabled || !st.interactive) docList.textContent = 'Start an interactive session to choose application documents.';
    else if (!st.busy) {
      const docs = await safe(api('control:documents'));
      if (Array.isArray(docs)) {
        docList.textContent = '';
        if (!docs.length) docList.textContent = 'No documents selected.';
        for (const doc of docs) docList.append(h('div', { text: doc.name + ' · ' + Math.ceil(doc.size / 1024) + ' KB' + (doc.docType ? ' · ' + doc.docType.replace(/_/g, ' ') : '') }));
      }
    }
    if (!st.enabled) { credential.value = ''; secret.hidden = true; }
    statusLine.textContent = st.unavailable ? 'Unavailable in Incognito, Tor or test windows.' : st.enabled
      ? 'Active · ' + st.endpoint + ' · expires ' + new Date(st.expiresAt).toLocaleTimeString() + ' · ' + st.calls + ' tool calls · ' + st.origins.join(', ')
      : 'Disconnected · no external client can control JIV.';
  }
  async function refreshUsage() {
    const st = await safe(api('usage:status'));
    if (!st) return;
    if (st.unavailable) { usage.textContent = 'Usage history is not available in private windows.'; return; }
    const rows = st.rows.filter(r => range.value === 'all' || r.day === st.today);
    const sum = (k) => rows.reduce((n, r) => n + (r[k] || 0), 0);
    const grouped = new Map();
    for (const r of rows) {
      const key = JSON.stringify([r.providerId, r.model, r.feature]);
      const item = grouped.get(key) || { provider: r.provider, model: r.model, feature: r.feature, requests: 0, reportedInput: 0, reportedOutput: 0, reportedTotal: 0, estimatedInput: 0, estimatedOutput: 0, unknownRequests: 0 };
      for (const k of ['requests', 'reportedInput', 'reportedOutput', 'reportedTotal', 'estimatedInput', 'estimatedOutput', 'unknownRequests']) item[k] += r[k] || 0;
      grouped.set(key, item);
    }
    usage.textContent = '';
    usage.append(row('Provider-reported tokens', fmt(sum('reportedTotal')) + ' total · ' + fmt(sum('reportedInput')) + ' known input · ' + fmt(sum('reportedOutput')) + ' known output'),
      row('Estimated tokens', fmt(sum('estimatedInput') + sum('estimatedOutput')) + ' total · separate from provider-reported counts'),
      row('Requests', fmt(sum('requests')) + ' attempts · ' + fmt(sum('failed')) + ' failed · ' + fmt(sum('unknownRequests')) + ' without usage data'));
    for (const r of st.active || []) usage.append(row('In progress: ' + r.provider + ' / ' + r.model, r.feature + ' · ~' + fmt(r.estimatedInput + r.estimatedOutput) + ' estimated tokens so far (not included in completed totals)'));
    if (st.storageError) usage.append(h('div', { class: 'warnbox', text: 'Usage is currently in memory; writing the local history failed.' }));
    for (const r of [...grouped.values()].sort((a, b) => (b.reportedTotal + b.estimatedInput + b.estimatedOutput) - (a.reportedTotal + a.estimatedInput + a.estimatedOutput)).slice(0, 100)) {
      usage.append(row(r.provider + ' / ' + r.model, r.feature + ' · ' + fmt(r.requests) + ' requests · reported ' + fmt(r.reportedTotal) + ' · estimated ' + fmt(r.estimatedInput + r.estimatedOutput) + ' · unknown ' + fmt(r.unknownRequests)));
    }
    if (!rows.length) usage.append(row('No usage recorded yet', 'Use a connected AI model to start counting.'));
  }
  const panel = section('control', 'External control and AI usage',
    card(row('External control session', 'Connect an approved MCP client without an AI provider key. Switch JIV to Normal mode first.'),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, h('label', { class: 'field' }, h('span', { class: 'sub', text: 'Approved website origins (comma-separated)' }), origins))),
      h('div', { class: 'row' }, h('label', {}, interactive, ' Allow application form actions, document uploads, existing-tab sharing and screenshots with local confirmation')),
      h('div', { class: 'row' }, statusLine), h('div', { class: 'row' }, start, stop), secret,
      h('div', { class: 'row sub', text: 'Only session-created or explicitly shared tabs are accessible. Press Escape to stop. The local endpoint is not public; connecting ChatGPT requires a separately configured, authorized MCP tunnel or connector.' })),
    h('h2', { text: 'Application documents' }), card(row('Session document tray', 'Choose your CV, cover letter and supporting files once. The external client sees names and sizes, never local paths or document contents. Each website upload requires approval. The tray is cleared when the session ends.'), docList, h('div', { class: 'row' }, pickDocs, clearDocs)),
    h('h2', { text: 'AI token usage' }), card(row('Period', 'Provider-reported and estimated counts are kept separately. External chat tokens are not supplied by MCP and cannot be measured by JIV.', range, h('button', { text: 'Refresh', onclick: refreshUsage }))), usage);
  refresh(); refreshUsage();
  const timer = setInterval(() => { if (!panel.isConnected) { clearInterval(timer); return; } if (!document.hidden && panel.classList.contains('on')) { refresh(); refreshUsage(); } }, 3000);
  return panel;
}

// ---------------- page plumbing ----------------
const ALIAS = { gestures: 'gestures', adblock: 'shield', fingerprint: 'shield', sleeping: 'sleep', engine: 'downloads', google: 'you', pwimport: 'autofill', passwords: 'autofill', clear: 'privacy', import: 'you', cookies: 'privacy', sites: 'privacy', security: 'privacy' };
function show(id) {
  const anchor = id; id = ALIAS[id] || id;
  if (!$('#s-' + id)) id = 'you';
  for (const s of $$('section.page')) s.classList.toggle('on', s.dataset.s === id);
  for (const a of $$('#nav a')) a.classList.toggle('on', a.dataset.s === id);
  window.scrollTo(0, 0);
  const target = document.querySelector(`[data-anchor="${anchor}"]`); if (target) target.scrollIntoView({ block: 'start' });
}
async function build() {
  B = await api('browser:get');
  const parts = await Promise.all([youSection(), controlSection(), autofillSection(), privacySection(), appearanceSection(), searchSection(), jivSearchSection(), torSection(), defaultSection(), startupSection(), languagesSection(), downloadsSection(), extensionsSection(), shieldSection(), sleepSection(), shortcutsSection(), gesturesSection(), itrSection(), resetSection(), aboutSection()]);
  main.textContent = '';
  if (B.tor) main.append(h('div', { class: 'warnbox incog-banner', text: 'You are in a Tor window. Browser settings changed here last only until this Tor window closes, and some are locked for privacy (no passwords, extensions, history or AI). Tor bridge settings are saved for the next Tor window.' }));
  else if (B.incognito) main.append(h('div', { class: 'warnbox incog-banner', text: 'You are in an Incognito window. Changes here also apply to normal windows, except the profile switch below.' }));
  main.append(...parts);
  show((location.hash || '#you').slice(1));
  document.title = 'Settings';
  document.body.dataset.ready = '1';
}
window.addEventListener('hashchange', () => show(location.hash.slice(1)));
$('#q').addEventListener('input', () => {
  const q = $('#q').value.trim().toLowerCase();
  for (const el of $$('.searchhit')) el.classList.remove('searchhit');
  if (!q) { show((location.hash || '#you').slice(1)); return; }
  for (const s of $$('section.page')) {
    let any = false;
    for (const r of $$('.row, label.radio', s)) { const hit = r.textContent.toLowerCase().includes(q); if (hit) { r.classList.add('searchhit'); any = true; } }
    s.classList.toggle('on', any || s.textContent.toLowerCase().includes(q));
  }
});
build().catch((e) => { main.textContent = 'Could not load settings: ' + e.message; });
