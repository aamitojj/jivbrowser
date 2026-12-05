'use strict';
// v0.13.0 desktop QA round 2 – #1: Trade hotkeys must never fire while typing, a re-render must never take focus from a field,
// and picking an autocomplete suggestion must never steal focus later. Behavioural tests on a tiny fake DOM (no GUI, no jsdom).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const G = require('../../src/renderer/trading/guard.js');

// ---------- fake DOM (just enough of Element for guard.js and ui.js acInput) ----------
class Ev { constructor(type, init = {}) { Object.assign(this, { type, bubbles: false, defaultPrevented: false }, init); } preventDefault() { this.defaultPrevented = true; } stopPropagation() { this.stopped = true; } }
class Node_ { }
class Text extends Node_ { constructor(t) { super(); this.nodeType = 3; this.textContent = t; this.parentElement = null; } }
class El extends Node_ {
  constructor(tag, doc) { super(); this.nodeType = 1; this.tagName = tag.toUpperCase(); this.doc = doc; this.children = []; this.attrs = {}; this.listeners = {}; this.parentElement = null; this.className = ''; this.value = ''; this.hidden = false; this.type = ''; }
  get isConnected() { let n = this; while (n.parentElement) n = n.parentElement; return n === this.doc.body; }
  get textContent() { return this.children.map((c) => c.textContent).join(''); }
  get isContentEditable() { return this.attrs.contenteditable === 'true' || this.attrs.contenteditable === ''; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'type') this.type = String(v); if (k === 'role') this.role = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  dispatchEvent(e) { e.target = e.target || this; for (let n = this; n; n = e.bubbles ? n.parentElement : null) { for (const f of n.listeners[e.type] || []) f.call(n, e); if (!e.bubbles) break; } return !e.defaultPrevented; }
  append(...k) { for (const c of k.flat(9)) { const n = c instanceof Node_ ? c : new Text(String(c)); if (n.parentElement) n.parentElement.children = n.parentElement.children.filter((x) => x !== n); n.parentElement = this; this.children.push(n); } }
  replaceChildren(...k) { for (const c of this.children) c.parentElement = null; this.children = []; this.append(...k); }
  remove() { if (this.parentElement) { if (this.doc.activeElement === this || this.contains(this.doc.activeElement)) this.doc.activeElement = this.doc.body; this.parentElement.children = this.parentElement.children.filter((x) => x !== this); this.parentElement = null; } }
  contains(n) { for (let x = n; x; x = x.parentElement) if (x === this) return true; return false; }
  focus() { if (!this.isConnected) return; this.doc.activeElement = this; this.dispatchEvent(new Ev('focus')); }
  blur() { if (this.doc.activeElement === this) { this.doc.activeElement = this.doc.body; this.dispatchEvent(new Ev('blur')); } }
  closest(sel) { const parts = sel.split(',').map((s) => s.trim()); for (let n = this; n; n = n.parentElement) for (const p of parts) { if (/^[a-z]+$/i.test(p) && n.tagName === p.toUpperCase()) return n; const m = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(p); if (m && n.attrs && (m[1] in n.attrs && (m[2] === undefined || n.attrs[m[1]] === m[2]))) return n; } return null; }
  setSelectionRange() {}
}
function makeDoc() { const doc = { activeElement: null, listeners: {} }; doc.body = new El('body', doc); doc.documentElement = new El('html', doc); doc.activeElement = doc.body; doc.createElement = (t) => new El(t, doc); doc.createTextNode = (t) => new Text(t); return doc; }
const key = (target, k, extra = {}) => new Ev('keydown', { key: k, target, bubbles: true, ctrlKey: false, metaKey: false, altKey: false, isTrusted: true, ...extra });

test('isTypingTarget: inputs, selects, textareas, contenteditable and combobox/textbox roles count; buttons and checkboxes do not', () => {
  const d = makeDoc(); const mk = (tag, o = {}) => { const e = d.createElement(tag); for (const [k, v] of Object.entries(o)) e.setAttribute(k, v); d.body.append(e); return e; };
  assert.equal(G.isTypingTarget(mk('input', { type: 'text' })), true);
  assert.equal(G.isTypingTarget(mk('input', { type: 'number' })), true);
  assert.equal(G.isTypingTarget(mk('textarea')), true);
  assert.equal(G.isTypingTarget(mk('select')), true);
  assert.equal(G.isTypingTarget(mk('div', { contenteditable: 'true' })), true);
  assert.equal(G.isTypingTarget(mk('div', { role: 'combobox' })), true);
  assert.equal(G.isTypingTarget(mk('input', { type: 'checkbox' })), false);
  assert.equal(G.isTypingTarget(mk('button')), false);
  assert.equal(G.isTypingTarget(d.body), false); assert.equal(G.isTypingTarget(null), false);
});

test('hotkey gate: S / B are blocked when the key target OR document.activeElement is editable, and while composing', () => {
  const d = makeDoc(); const inp = d.createElement('input'); inp.setAttribute('type', 'text'); d.body.append(inp);
  let t = 1000; const g = G.createHotkeyGuard({ now: () => t });
  assert.equal(g.allow(key(d.body, 's'), d.body), true, 'plain body: hotkey allowed');
  assert.equal(g.allow(key(inp, 's'), inp), false, 'target editable');
  assert.equal(g.allow(key(d.body, 's'), inp), false, 'target is body but the focused element is editable (focus race)');
  assert.equal(g.allow(key(d.body, 's', { isComposing: true }), d.body), false, 'IME composition');
  assert.equal(g.allow(key(d.body, 'Process', { keyCode: 229 }), d.body), false);
});

test('REGRESSION: focus falls to <body> mid-typing (view rebuilt) → the next "S"/"B" of the symbol does NOT open a ticket', () => {
  const d = makeDoc(); const inp = d.createElement('input'); inp.setAttribute('type', 'text'); d.body.append(inp);
  let t = 5000; const g = G.createHotkeyGuard({ now: () => t, quietMs: 1500 });
  const press = (target, k) => { g.note(key(target, k)); t += 60; return g.allow(key(target, k), d.activeElement); };
  inp.focus();
  assert.equal(press(inp, 'T'), false); assert.equal(press(inp, 'C'), false);
  inp.remove(); // the view is re-rendered between keystrokes: focus drops to <body>
  assert.equal(d.activeElement, d.body);
  assert.equal(press(d.body, 'S'), false, 'the S of "TCS" must not open Sell');
  for (const c of 'HARTIARTL') assert.equal(press(d.body, c), false);
  assert.equal(press(d.body, 'B'), false, 'a burst of typing keeps the gate shut');
  t += 3000; assert.equal(press(d.body, 'b'), true, '…and it reopens once the burst is over');
});

test('hotkey gate: a deliberate click elsewhere (pointerdown) ends the typing session at once; Escape / Enter too', () => {
  const d = makeDoc(); const inp = d.createElement('input'); inp.setAttribute('type', 'text'); d.body.append(inp);
  let t = 1; const g = G.createHotkeyGuard({ now: () => t });
  g.note(key(inp, 'A')); t += 10; assert.equal(g.allow(key(d.body, 'b'), d.body), false);
  g.pointer(); assert.equal(g.allow(key(d.body, 'b'), d.body), true);
  g.note(key(inp, 'A')); g.note(key(inp, 'Escape')); assert.equal(g.allow(key(d.body, 'b'), d.body), true);
  g.note(key(inp, 'A')); g.note(key(inp, 'Enter')); assert.equal(g.allow(key(d.body, 's'), d.body), true);
  // Ctrl+S etc. never counts as typing
  g.note(key(inp, 's', { ctrlKey: true })); assert.equal(g.typedAt, 0);
});

test('captureFocus / restoreFocus: the same field gets focus back only when focus fell to <body>; never steals from another field', () => {
  const d = makeDoc(); const a = d.createElement('input'); a.setAttribute('type', 'text'); const b = d.createElement('input'); b.setAttribute('type', 'text'); const view = d.createElement('div'); d.body.append(view); view.append(a, b);
  a.focus(); const snap = G.captureFocus(view, d); assert.equal(snap.el, a);
  d.activeElement = d.body; assert.equal(G.restoreFocus(snap, d), true); assert.equal(d.activeElement, a);
  d.activeElement = b; assert.equal(G.restoreFocus(snap, d), false); assert.equal(d.activeElement, b, 'the user moved to another field: left alone');
  const detached = { el: (() => { const x = d.createElement('input'); return x; })() }; assert.equal(G.restoreFocus(detached, d), false);
  assert.equal(G.captureFocus(view, d) && G.captureFocus(view, d).el, b);
  view.remove(); assert.equal(G.captureFocus(view, d), null, 'focus outside the container is not captured');
});

// ---------- acInput (ui.js) in a vm with the fake DOM ----------
function loadUi() {
  const doc = makeDoc(); const timers = [];
  const win = { trd: {}, JGuard: G, addEventListener() {}, innerWidth: 1200 };
  const ctx = { window: win, document: doc, Element: El, DocumentFragment: class DF extends Node_ {}, Node: Node_, Event: Ev, location: { hash: '' }, requestAnimationFrame: (f) => f(), setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout() {}, console, localStorage: { getItem: () => null }, performance: { now: () => 0 }, Intl };
  ctx.globalThis = ctx; vm.createContext(ctx);
  // $() is only used for #toasts etc.; acInput does not need it
  vm.runInContext(read('src/renderer/trading/ui.js'), ctx);
  return { J: win.J, doc, timers, flush: () => { while (timers.length) timers.shift()(); } };
}
test('REGRESSION acInput: picking a suggestion hides the list for good, never re-opens it over the next field, and never re-focuses later', () => {
  const { J, doc, timers, flush } = loadUi();
  const symAc = J.acInput({ className: 'qs-in', value: '', placeholder: 'SAIL', getItems: () => ['SAIL', 'SBIN', 'SAILX'], ariaLabel: 'Symbol' });
  const qty = doc.createElement('input'); qty.setAttribute('type', 'number');
  doc.body.append(symAc, qty);
  const inp = symAc.input; const list = symAc.children[1];
  inp.focus(); inp.value = 'SAI'; inp.dispatchEvent(new Ev('input', { bubbles: true }));
  assert.equal(list.hidden, false, 'suggestions shown while typing');
  const li = list.children.find((x) => x.textContent === 'SAIL'); assert.ok(li);
  const md = new Ev('mousedown', { target: li, bubbles: true }); li.dispatchEvent(md); assert.equal(md.defaultPrevented, true, 'mousedown is prevented so focus never leaves the field');
  assert.equal(inp.value, 'SAIL'); assert.equal(list.hidden, true, 'list closed after the pick (the synthetic input event must not re-open it)');
  // the user now clicks Qty and types 100
  qty.focus(); assert.equal(doc.activeElement, qty);
  flush(); // nothing asynchronous may move focus back to Symbol
  assert.equal(doc.activeElement, qty, 'focus stays in Qty');
  assert.equal(list.hidden, true);
  assert.equal(timers.length, 0, 'no pending timers left behind');
});
test('acInput: a pick while focus fell to <body> reclaims focus once (sync), but never while another field has it', () => {
  const { J, doc } = loadUi();
  const ac = J.acInput({ getItems: () => ['SBIN'] }); const other = doc.createElement('input'); other.setAttribute('type', 'text'); doc.body.append(ac, other);
  const inp = ac.input; inp.value = 'SB'; inp.dispatchEvent(new Ev('input', { bubbles: true }));
  const li = ac.children[1].children[0]; other.focus(); li.dispatchEvent(new Ev('mousedown', { target: li, bubbles: true }));
  assert.equal(doc.activeElement, other, 'does not steal focus from the field the user is in');
  doc.activeElement = doc.body; inp.value = 'SB'; inp.dispatchEvent(new Ev('input', { bubbles: true }));
  ac.children[1].children[0].dispatchEvent(new Ev('mousedown', { target: ac.children[1].children[0], bubbles: true }));
  assert.equal(doc.activeElement, inp);
});
test('acInput blur closes the list at once (no 150 ms window in which a click can land on a stale suggestion)', () => {
  const { J, doc, timers } = loadUi(); const ac = J.acInput({ getItems: () => ['SBIN'] }); doc.body.append(ac); const inp = ac.input;
  inp.focus(); inp.value = 'S'; inp.dispatchEvent(new Ev('input', { bubbles: true })); assert.equal(ac.children[1].hidden, false);
  inp.blur(); assert.equal(ac.children[1].hidden, true); assert.equal(timers.length, 0);
});

// ---------- wiring (source) ----------
test('trading.js wiring: capture-phase keydown/pointerdown feed the gate; every hotkey asks J.hotkeyOK; scalp re-render keeps the mounted form', () => {
  const TR = read('src/renderer/trading/trading.js'); const html = read('src/renderer/trading/index.html'); const scalp = read('src/renderer/trading/scalp.js'); const pro = read('src/renderer/trading/pro.js');
  assert.ok(html.indexOf('guard.js') > 0 && html.indexOf('guard.js') < html.indexOf('ui.js'), 'guard.js loads before ui.js');
  assert.match(TR, /document\.addEventListener\('keydown', \(e\) => hotGuard\.note\(e\), true\)/); assert.match(TR, /document\.addEventListener\('pointerdown', \(\) => hotGuard\.pointer\(\), true\)/);
  assert.match(TR, /J\.hotkeyOK = \(e\) => hotGuard\.allow\(e, document\.activeElement\)/);
  assert.match(TR, /!J\.hotkeyOK\(e\)\) return;/);
  assert.match(pro, /hotkeyOK/, 'Shift+X (exit all) goes through the same gate');
  assert.match(TR, /const keepRoot = tab === 'scalp' && !entering && focusSnap/); assert.match(TR, /if \(!keepRoot\) \{ put\(view, skeleton\(\), root\); view\.scrollTop = 0; \}/);
  assert.match(TR, /restoreFocus\(focusSnap, document\)/);
  assert.match(scalp, /never rebuild the form/);
  assert.doesNotMatch(read('src/renderer/trading/ui.js'), /inp\.focus\(\);\s*\n\s*\};/, 'pick() no longer calls focus() unconditionally');
});

test('floating chat controls own their shortcuts even when focus is on a button', () => {
  const d = makeDoc();
  const region = d.createElement('section');
  region.setAttribute('data-local-hotkeys', '');
  const button = d.createElement('button');
  region.append(button); d.body.append(region);
  const guard = G.createHotkeyGuard();
  assert.equal(guard.allow(key(button, 'b'), d.body), false);
  assert.equal(guard.allow(key(d.body, 's'), button), false);
  assert.equal(guard.allow(key(d.body, 'b'), d.body), true);
});
