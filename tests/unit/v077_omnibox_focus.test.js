'use strict';
// Address bar regressions: first-click selection and suggestion popover focus.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const OF = require('../../src/renderer/omniboxFocus');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');

function fakeInput(value) {
  const L = {}; const doc = { activeElement: null };
  const input = {
    value, selectionStart: value.length, selectionEnd: value.length,
    addEventListener: (t, f) => { (L[t] = L[t] || []).push(f); },
    select() { this.selectionStart = 0; this.selectionEnd = this.value.length; },
    fire(t, e = {}) { let prevented = false; const ev = { preventDefault: () => { prevented = true; }, ...e }; (L[t] || []).forEach((f) => f(ev)); return prevented; },
    // Chromium default for a click: mousedown focuses (focus handler selects), mouseup collapses the caret unless prevented
    click() { this.fire('mousedown'); if (doc.activeElement !== this) { doc.activeElement = this; this.fire('focus'); } const p = this.fire('mouseup'); if (!p) { this.selectionStart = this.selectionEnd = this.value.length; } },
    type(s) { this.value = this.value.slice(0, this.selectionStart) + s + this.value.slice(this.selectionEnd); this.selectionStart = this.selectionEnd = this.selectionStart + s.length; },
  };
  return { input, doc };
}

test('omnibox: without the fix a re-click keeps the stray "h" and typing appends (the reported hhttps:// symptom)', () => {
  const { input, doc } = fakeInput('h');
  input.addEventListener('focus', () => input.select()); // the old wiring: focus → select() only
  void doc; input.click(); input.type('https://example.com/');
  assert.strictEqual(input.value, 'hhttps://example.com/');
});

test('omnibox: first click selects all, so typing replaces the old text', () => {
  const { input, doc } = fakeInput('h');
  OF.attach(input, doc);
  input.click(); input.type('https://example.com/');
  assert.strictEqual(input.value, 'https://example.com/');
  // second click while focused places the caret normally (no forced select)
  input.selectionStart = input.selectionEnd = 3; assert.strictEqual(input.fire('mousedown'), false); assert.strictEqual(input.fire('mouseup'), false);
  // a drag-selection made on the first click is kept
  const b = fakeInput('abcdef'); OF.attach(b.input, b.doc);
  b.input.fire('mousedown', { clientX: 10, clientY: 5 }); b.doc.activeElement = b.input; b.input.fire('focus'); b.input.selectionStart = 1; b.input.selectionEnd = 3;
  assert.strictEqual(b.input.fire('mouseup', { clientX: 60, clientY: 5 }), false); assert.deepStrictEqual([b.input.selectionStart, b.input.selectionEnd], [1, 3]);
  assert.match(read('src/renderer/browser.js'), /JivOmniboxFocus\.attach\(addr, document\)/);
  assert.doesNotMatch(read('src/renderer/app.js'), /'#address'\)\.addEventListener\('focus'/);
  const html = read('src/renderer/index.html'); assert.ok(html.indexOf('omniboxFocus.js') < html.indexOf('browser.js'));
});

function loadPopupWithFakeElectron() {
  const handlers = {};
  const fake = {
    ipcMain: { on: (ch, f) => { handlers[ch] = f; } },
    WebContentsView: class {
      constructor() { const self = this; this.visible = false; this.webContents = { focused: false, once: (ev, f) => { if (ev === 'did-finish-load') setImmediate(f); }, on: () => {}, setWindowOpenHandler: () => {}, loadFile: () => {}, send: () => {}, focus() { self.webContents.focused = true; ui.focused = false; } }; }
      setBackgroundColor() {} setVisible(v) { this.visible = v; if (v && stealOnShow) this.webContents.focus(); } setBounds(b) { this.b = b; } getBounds() { return this.b; }
    },
  };
  let stealOnShow = true;
  const ui = { focused: true, isFocused() { return ui.focused; }, focus() { ui.focused = true; } };
  const win = { isDestroyed: () => false, webContents: ui, contentView: { addChildView() {}, removeChildView() {} }, getContentSize: () => [1200, 800] };
  const orig = Module._load;
  Module._load = function (req, ...rest) { return req === 'electron' ? fake : orig.call(this, req, ...rest); };
  const p = path.join(__dirname, '..', '..', 'src', 'main', 'popup.js');
  delete require.cache[p];
  try { return { popup: require(p).createPopup({ win: () => win, send: () => {}, onAction: () => {} }), ui, setSteal: (v) => { stealOnShow = v; } }; } finally { Module._load = orig; }
}

test('popup: a suggestion popover that grabs focus on show hands it straight back to the address bar', async () => {
  const { popup, ui } = loadPopupWithFakeElectron();
  await popup.show({ kind: 'suggest', rect: { x: 10, y: 40, width: 400, height: 200 }, data: {}, focus: false });
  assert.strictEqual(ui.focused, true, 'UI (address bar) keeps keyboard focus');
  // focus-taking popovers (downloads bubble, tab search) still get focus
  await popup.show({ kind: 'tabsearch', rect: { x: 10, y: 40, width: 400, height: 200 }, data: {}, focus: true });
  assert.strictEqual(ui.focused, false);
  // if the UI did not have focus before, Jiv does not grab it
  const b = loadPopupWithFakeElectron(); b.ui.focused = false; b.setSteal(false);
  await b.popup.show({ kind: 'suggest', rect: { x: 0, y: 0, width: 1, height: 1 }, data: {}, focus: false });
  assert.strictEqual(b.ui.focused, false);
});

test('shortcuts: Alt+J is a menu accelerator (works with the address bar or a page focused)', () => {
  assert.match(read('src/main/menus.js'), /accelerator: 'Alt\+J', click: \(\) => A\.toggleDock/);
  assert.match(read('src/main/main.js'), /toggleDock: \(\) => (\{ if \(!TOR\) )?send\('dock:toggle'/);
  assert.doesNotMatch(read('src/renderer/app.js'), /e\.altKey && !e\.ctrlKey && !e\.shiftKey && \(e\.key === 'j'/, 'no double toggle from a second renderer handler');
  assert.match(read('src/shared/shortcuts.js'), /'Show \/ hide Jiv panel', 'Alt\+J'/);
});

test('polish: grey mascot in Normal, plain AI-off chat note, chat tools kept behind a single composer button', () => {
  assert.match(read('src/renderer/mascot.js'), /wrap\.className = st \+ \(off \? ' ai-off' : ''\)/);
  assert.match(read('src/renderer/mascot.html'), /\.ai-off svg\{filter:grayscale\(1\)\}/);
  assert.match(read('src/renderer/app.js'), /\/\^AI is off \\\(Normal mode\\\)\/\.test\(m\)\) sys\(m\)/);
  assert.match(read('src/renderer/index.html'), /id="chat-tools"/);
  assert.doesNotMatch(read('src/renderer/index.html'), /id="quick"/);
  assert.match(read('src/renderer/app.js'), /openModal\('Chat tools', menu\)/);
});

test('focus: overlay views never take focus on load; Ctrl+L / new tab focus the UI webContents natively first', () => {
  const popup = read('src/main/popup.js'); const main = read('src/main/main.js');
  assert.match(popup, /popup-preload\.js'\), contextIsolation: true, sandbox: true, nodeIntegration: false, focusOnNavigation: false/);
  assert.match(main, /mascot-preload\.js'\), contextIsolation: true, sandbox: true, nodeIntegration: false, focusOnNavigation: false/);
  assert.match(require('fs').readFileSync(require.resolve('electron/electron.d.ts'), 'utf8'), /focusOnNavigation\?: boolean/, 'installed Electron supports the option');
  for (const a of ["focusOmnibox: () => { focusUi(); send('omnibox:focus'", "focusSearch: () => { focusUi(); send('omnibox:focus'", "newTab: () => { createTab('about:blank'); focusUi(); send('omnibox:focus'"]) assert.ok(main.includes(a), a);
  assert.match(main, /function focusUi\(\) \{[^\n]*win\.webContents\.focus\(\)/);
});

test('omnibox: click after the page had keyboard focus (DOM focus still on the input) selects all', () => {
  const L = {}; const doc = { activeElement: null, hasFocus: () => false };
  const input = { value: 'https://old.example/', selectionStart: 5, selectionEnd: 5, addEventListener: (t, f) => { (L[t] = L[t] || []).push(f); }, select() { this.selectionStart = 0; this.selectionEnd = this.value.length; } };
  OF.attach(input, doc); doc.activeElement = input; // DOM focus kept from before; the page view has native focus
  let prevented = false; L.mousedown.forEach((f) => f({ clientX: 1, clientY: 1 })); doc.hasFocus = () => true;
  L.mouseup.forEach((f) => f({ clientX: 1, clientY: 1, preventDefault: () => { prevented = true; } }));
  assert.ok(prevented); assert.deepStrictEqual([input.selectionStart, input.selectionEnd], [0, input.value.length]);
});

test('settings: Mouse gestures reachable from the sidebar; shortcut list shows Alt+J', () => {
  const html = read('src/renderer/internal/settings.html'); const js = read('src/renderer/internal/settings.js');
  assert.match(html, /<a href="#gestures" data-s="gestures">[^<]*Mouse gestures<\/a>/);
  assert.match(js, /section\('gestures', 'Gestures'/);
  assert.match(js, /gesturesSection\(\), (itrSection\(\), )?resetSection\(\)/, 'gestures section is built');
  assert.match(js, /const KEYS = \[\['Show \/ hide Jiv panel', 'Alt\+J'\]/);
  // every sidebar link has a section
  for (const m of html.matchAll(/data-s="([a-z]+)"/g)) assert.match(js, new RegExp(`section\\('${m[1]}'`), m[1]);
});
