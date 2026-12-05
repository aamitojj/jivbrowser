'use strict';
// v0.13.0 desktop QA round 2 – #3 theme leftovers under the red HUD theme, #4 Settings opened only on the second click.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
const { appMenuTemplate, appMenuModel } = require('../../src/main/appMenu');

const calls = [];
const A = new Proxy({}, { get: (t, k) => (...a) => calls.push([String(k), ...a]) });
const ST = { zoom: 1, canReopen: true, recentlyClosed: [{ title: 'T', url: 'https://x.test', index: 0 }], googleSignedIn: false, http: true, extensions: [], bookmarksBar: true };
const find = (list, label) => { for (const i of list) { if (i.label === label) return i; if (i.children) { const r = find(i.children, label); if (r) return r; } } return null; };

// ---------------- #4 Settings: one click ----------------
test('⋮ menu model is plain JSON (no functions cross the IPC boundary) with ids, separators trimmed, nested entries kept', () => {
  const m = appMenuModel(A, ST);
  assert.deepEqual(JSON.parse(JSON.stringify(m.items)), m.items);
  assert.ok(m.items.length > 10); assert.ok(!m.items[0].sep && !m.items[m.items.length - 1].sep);
  for (let i = 1; i < m.items.length; i++) assert.ok(!(m.items[i].sep && m.items[i - 1].sep), 'no double separators');
  assert.ok(find(m.items, 'New Tor window')); assert.ok(find(m.items, 'Settings')); assert.ok(find(m.items, 'Passwords and autofill').children.length);
});
test('Settings runs openPage("settings") exactly once on ONE pick; unknown / repeated ids are inert after use of a different model', () => {
  calls.length = 0; const m = appMenuModel(A, ST); const s = find(m.items, 'Settings');
  assert.equal(m.run(s.id), true);
  assert.deepEqual(calls, [['openPage', 'settings']]);
  assert.equal(m.run('nope'), false); assert.equal(calls.length, 1);
  assert.equal(m.run(find(m.items, 'Passwords and autofill').id), false, 'submenu headers have no action');
});
test('Cut / Copy / Paste go through A.editRole; disabled rows are shown but never run', () => {
  calls.length = 0; const m = appMenuModel(A, ST);
  const cut = find(m.items, 'Cut'); assert.ok(cut); m.run(cut.id); assert.deepEqual(calls[0], ['editRole', 'cut']);
  const m2 = appMenuModel(A, { ...ST, canReopen: false });
  assert.ok(appMenuTemplate(A, ST).length);
  const allDisabled = []; const walk = (l) => l.forEach((i) => { if (i.enabled === false && !i.children) allDisabled.push(i); if (i.children) walk(i.children); }); walk(m2.items);
  calls.length = 0; for (const d of allDisabled) assert.equal(m2.run(d.id), false); assert.equal(calls.length, 0);
});
test('main wires ⋮ to the themed popover: pick hides it first, then runs the action once; re-click right after a blur-close does not re-open', () => {
  const main = read('src/main/main.js');
  assert.match(main, /handle\('menu:app'[\s\S]{0,900}popup\.show\(\{ kind: 'appmenu'/);
  assert.doesNotMatch(main, /handle\('menu:app'[\s\S]{0,900}\.popup\(\{/, 'no native popup any more');
  assert.match(main, /a\.kind === 'appmenu'[\s\S]{0,300}popup\.hide\(true\);[\s\S]{0,120}setImmediate/);
  assert.match(main, /lastHidden\(\)[\s\S]{0,160}return;/);
  assert.match(main, /editRole: \(role\)/);
  assert.match(read('src/main/popup.js'), /tor: !!tor/);
  assert.match(read('src/renderer/browser.js'), /inv\('menu:app', \{ x: r\.right - 310/);
  assert.match(read('src/renderer/popup.js'), /function renderAppMenu[\s\S]{0,1800}jp\.action\(\{ type: 'pick', id: it\.id \}\)/);
  assert.match(read('src/renderer/popup.js'), /m\.tor \? 'tor' : ''/);
});
test('the native appMenu is still built from the same template (smoke + non-HUD fallbacks)', () => {
  const menus = read('src/main/menus.js');
  assert.match(menus, /function appMenu\(A, st\) \{ return Menu\.buildFromTemplate\(appMenuTemplate\(A, st\)\); \}/);
  assert.match(menus, /appMenuTemplate, appMenuModel/);
  assert.doesNotMatch(read('src/main/appMenu.js'), /require\('electron'\)/, 'pure module');
});

// ---------------- #3 theme ----------------
const HUD = read('src/renderer/theme/hud.css'); const INT = read('src/renderer/theme/hud-internal.css'); const TRD = read('src/renderer/trading/trading.css');
const BLUES = /#(2563eb|2b8cff|2f8fff|3d7bf7|1a73e8|0b57d0|3b82f6|57a5ff|1a67d6|1f74db|2a63d6)\b/i;
const rule = (css, sel) => { const i = css.indexOf(sel + ' {'); assert.ok(i >= 0, 'rule ' + sel); return css.slice(i, css.indexOf('}', i) + 1); };
test('HUD: no stock blue anywhere in the HUD layers; buy is green, sell red', () => {
  assert.doesNotMatch(HUD, BLUES); assert.doesNotMatch(INT, BLUES);
  assert.match(HUD, /--buy: #12a56f/); assert.match(HUD, /--sell: #ff3b3b/);
  assert.match(rule(HUD, 'body.hud.trd .ow.BUY .hd'), /#11a56f/); assert.match(rule(HUD, 'body.hud.trd .ow.SELL .hd'), /#e32727/);
  assert.match(rule(HUD, 'body.hud.trd button.buy'), /#14b27a/);
  assert.match(rule(HUD, 'body.hud.trd .qs-sb.on.buy'), /rgba\(18, 165, 111/);
  assert.match(TRD, /\.qs-sb\.on\.buy \{ background: #2563eb/, 'light/dark themes keep their own colours');
});
test('HUD: "Start now" is an outlined red action, not blue', () => {
  const r = rule(HUD, 'body.hud.trd button.qs-go.buy');
  assert.match(r, /background: transparent/); assert.match(r, /var\(--hud-acc\)/);
});
test('HUD: checkboxes/radios are custom red boxes (accent-color + appearance:none) in chrome pages and in jiv:// pages; switches excluded', () => {
  for (const css of [HUD, INT]) {
    assert.match(css, /accent-color: var\(--hud-acc\)/);
    assert.match(css, /input\[type=checkbox\]:not\(\.switch\)[^{]*\{[^}]*appearance: none/);
    assert.match(css, /input\[type=checkbox\]:not\(\.switch\):checked \{ background: var\(--hud-acc\)/);
    assert.match(css, /input\[type=radio\]:checked::after \{[^}]*background: var\(--hud-acc\)/);
  }
});
test('HUD: OFF toggles are dark (not light grey), ON toggles are red – Settings switches and the ticket Buy/Sell switch', () => {
  assert.match(rule(INT, '.switch'), /background: #0b0d10/); assert.match(rule(INT, '.switch:checked'), /background: var\(--hud-acc\)/);
  assert.match(rule(HUD, 'body.hud.trd .switch'), /background: #0b0d10/); assert.match(rule(HUD, 'body.hud.trd .switch.on'), /background: var\(--hud-acc\)/);
  assert.match(TRD, /\.switch \{[^}]*rgba\(255,255,255,\.4\)/, 'the light-grey default is only the non-HUD base');
});
test('HUD: the ⋮ popover is themed (dark panel, red hover) and keeps violet in Tor windows', () => {
  assert.match(rule(HUD, 'body.hud.appmenu #root'), /background: var\(--hud-panel\)/);
  assert.match(HUD, /body\.hud\.appmenu \.mi:hover[^{]*\{[^}]*rgba\(255, 26, 26/);
  assert.match(HUD, /body\.hud\.tor\.appmenu \.mi:hover[^{]*\{[^}]*rgba\(176, 124, 240/);
  assert.match(HUD, /body\.hud\.tor \{[^}]*--hud-acc: #b07cf0/, 'Tor accent token is violet, so checkboxes / radios / switches follow it');
  assert.match(INT, /body\.torpage \{ --hud-acc: #b07cf0/);
  assert.match(read('src/renderer/popup.css'), /body\.appmenu #root/);
  assert.match(read('src/renderer/popup.html'), /hud\.css/);
});
