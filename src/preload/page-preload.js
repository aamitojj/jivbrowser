'use strict';
/**
 * Content script for every tab frame. Runs in Electron's ISOLATED world (contextIsolation),
 * so page JavaScript cannot see or tamper with it, and nothing is exposed to the page.
 * Commands arrive from the main process over IPC; results go back the same way.
 */
const { ipcRenderer } = require('electron');

const FRAME_TOKEN = Math.random().toString(36).slice(2, 7);
const elToId = new WeakMap();
const idToEl = new Map();
let seq = 0;
let filling = false;

function idFor(el, prefix) {
  let id = elToId.get(el);
  if (!id) { id = `${FRAME_TOKEN}:${prefix}${++seq}`; elToId.set(el, id); idToEl.set(id, el); }
  return id;
}

// ---------- DOM walking (incl. open shadow roots) ----------
function* walk(root) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if (node.nodeType === 1) {
      yield node;
      if (node.shadowRoot) stack.push(node.shadowRoot);
    }
    const kids = node.children || [];
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

function isVisible(el) {
  if (!el.isConnected) return false;
  const st = getComputedStyle(el);
  if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/[*:]\s*$/, '').trim().slice(0, 300);

function textOfIds(ids, root) {
  return ids.split(/\s+/).map((id) => { const n = (root.getElementById ? root : document).getElementById(id); return n ? n.textContent : ''; }).join(' ');
}

function labelFor(el) {
  const root = el.getRootNode();
  if (el.getAttribute('aria-labelledby')) { const t = clean(textOfIds(el.getAttribute('aria-labelledby'), root)); if (t) return t; }
  if (el.labels && el.labels.length) { const t = clean([...el.labels].map((l) => l.textContent).join(' ')); if (t) return t; }
  if (el.id) {
    try { const l = root.querySelector && root.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l && clean(l.textContent)) return clean(l.textContent); } catch { /* ignore */ }
  }
  if (el.getAttribute('aria-label')) return clean(el.getAttribute('aria-label'));
  // table layouts: previous cell / row header
  const td = el.closest('td,th');
  if (td && td.previousElementSibling && clean(td.previousElementSibling.textContent)) return clean(td.previousElementSibling.textContent);
  // preceding sibling text or parent's leading text
  let p = el.previousElementSibling;
  for (let i = 0; p && i < 3; i++, p = p.previousElementSibling) { const t = clean(p.textContent); if (t && t.length < 200) return t; }
  const parent = el.parentElement;
  if (parent) {
    const t = clean([...parent.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '));
    if (t) return t;
    const pp = parent.previousElementSibling; if (pp && clean(pp.textContent).length < 200 && clean(pp.textContent)) return clean(pp.textContent);
  }
  return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.name || el.id || '');
}

function sectionFor(el) {
  const fs = el.closest('fieldset');
  if (fs) { const lg = fs.querySelector('legend'); if (lg && clean(lg.textContent)) return clean(lg.textContent); }
  // nearest preceding heading
  let n = el;
  for (let depth = 0; n && depth < 8; depth++, n = n.parentElement) {
    let s = n.previousElementSibling;
    for (let i = 0; s && i < 6; i++, s = s.previousElementSibling) {
      if (/^H[1-6]$/.test(s.tagName) || s.getAttribute('role') === 'heading') return clean(s.textContent);
      const h = s.querySelector && s.querySelector('h1,h2,h3,h4,h5,h6,[role=heading]');
      if (h) return clean(h.textContent);
    }
  }
  return '';
}

const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image']);

function kindOf(el) {
  const tag = el.tagName;
  if (tag === 'SELECT') return 'select';
  if (tag === 'TEXTAREA') return 'textarea';
  if (tag === 'INPUT') {
    const t = (el.type || 'text').toLowerCase();
    if (t === 'radio') return 'radio';
    if (t === 'checkbox') return 'checkbox';
    if (t === 'file') return 'file';
    if (t === 'password') return 'password';
    if (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') === 'list') return 'combobox';
    return 'text';
  }
  if (el.getAttribute('role') === 'combobox') return 'combobox';
  if (el.isContentEditable) return 'contenteditable';
  return null;
}

function extract() {
  const fields = []; const radios = new Map(); const buttons = [];
  for (const el of walk(document)) {
    const tag = el.tagName;
    const isBtn = tag === 'BUTTON' || (tag === 'INPUT' && ['submit', 'button', 'image'].includes((el.type || '').toLowerCase())) || el.getAttribute('role') === 'button' || (tag === 'A' && /next|continue|save|submit|pay/i.test(el.textContent || ''));
    if (isBtn) {
      if (!isVisible(el)) continue;
      buttons.push({ bid: idFor(el, 'b'), text: clean(el.innerText || el.value || el.getAttribute('aria-label') || ''), type: (el.getAttribute('type') || (tag === 'BUTTON' && el.form ? 'submit' : '')).toLowerCase(), id: el.id, name: el.getAttribute('name') || '', ariaLabel: el.getAttribute('aria-label') || '' });
      continue;
    }
    if (!['INPUT', 'SELECT', 'TEXTAREA'].includes(tag) && el.getAttribute('role') !== 'combobox' && !(el.isContentEditable && el.getAttribute('contenteditable') !== null)) continue;
    if (tag === 'INPUT' && SKIP_TYPES.has((el.type || '').toLowerCase())) continue;
    const kind = kindOf(el);
    if (!kind) continue;
    if (!isVisible(el) && kind !== 'radio' && kind !== 'checkbox') continue;
    if (kind === 'radio') {
      const key = (el.form ? 'form' : '') + (el.name || idFor(el, 'r'));
      let g = radios.get(key);
      if (!g) {
        const legend = sectionFor(el);
        const group = el.closest('[role=radiogroup],fieldset');
        let glabel = '';
        if (group) {
          const lb = group.getAttribute('aria-labelledby');
          const lbText = lb ? lb.split(/\s+/).map((i) => { const n = (group.getRootNode() || document).getElementById ? group.getRootNode().getElementById(i) : document.getElementById(i); return n ? n.textContent : ''; }).join(' ') : '';
          const lg = group.tagName === 'FIELDSET' ? group.querySelector(':scope > legend') : null;
          glabel = clean(lbText || group.getAttribute('aria-label') || (lg && lg.textContent) || '');
        }
        g = { fid: idFor(el, 'g'), kind: 'radio', name: el.name, label: glabel || legend || el.name, section: legend, options: [], value: '', required: el.required, _els: [] };
        radios.set(key, g); fields.push(g);
      }
      g.options.push({ value: el.value, label: labelFor(el) || el.value });
      g._els.push(idFor(el, 'r'));
      if (el.checked) g.value = el.value;
      continue;
    }
    const f = {
      fid: idFor(el, 'f'), kind, type: (el.type || '').toLowerCase() || undefined, label: labelFor(el), name: el.getAttribute('name') || '', id: el.id || '',
      placeholder: el.getAttribute('placeholder') || '', title: el.getAttribute('title') || '', ariaLabel: el.getAttribute('aria-label') || '',
      autocomplete: el.getAttribute('autocomplete') || '', required: !!el.required || el.getAttribute('aria-required') === 'true',
      disabled: !!el.disabled, readOnly: !!el.readOnly, maxLength: el.maxLength > 0 ? el.maxLength : undefined, pattern: el.getAttribute('pattern') || '',
      section: sectionFor(el), value: kind === 'checkbox' ? String(el.checked) : kind === 'contenteditable' ? clean(el.textContent) : (kind === 'password' ? '' : String(el.value || '').slice(0, 300)),
    };
    if (kind === 'select') f.options = [...el.options].map((o) => ({ value: o.value, label: clean(o.textContent) })).filter((o) => o.label || o.value);
    fields.push(f);
  }
  const headings = [...document.querySelectorAll('h1,h2,h3,legend')].map((h) => clean(h.textContent)).filter(Boolean).slice(0, 30).join(' | ');
  const hasCaptcha = !!document.querySelector('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],.g-recaptcha,.h-captcha,.cf-turnstile,[data-sitekey]');
  return {
    url: location.href, title: document.title, frameToken: FRAME_TOKEN, isTop: window === window.top,
    fields: fields.map((f) => { const c = { ...f }; delete c._els; return c; }), buttons,
    headings, hasCaptcha, textSample: clean(document.body ? document.body.innerText : '').slice(0, 6000),
  };
}

// ---------- filling ----------
function nativeSet(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  desc.set.call(el, value);
}
function fire(el, type, Ctor = Event) { el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, composed: true })); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fillOne(item) {
  const el = idToEl.get(item.fid);
  if (!el || !el.isConnected) {
    // radio group?
    return { fid: item.fid, ok: false, error: 'element not found (page changed?) - scan again' };
  }
  const kind = kindOf(el);
  try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch { /* ignore */ }
  if (kind === 'radio') {
    const name = el.name; const scope = el.form || el.getRootNode();
    const group = name ? [...scope.querySelectorAll(`input[type=radio][name="${CSS.escape(name)}"]`)] : [el];
    const target = group.find((r) => r.value === item.value) || group.find((r) => clean(labelFor(r)).toLowerCase() === String(item.value).toLowerCase());
    if (!target) return { fid: item.fid, ok: false, error: 'option not found' };
    if (!target.checked) target.click();
    highlight(target.closest('label') || target, item.state || 'filled');
    return { fid: item.fid, ok: target.checked };
  }
  if (kind === 'checkbox') {
    const want = item.value === 'true';
    if (el.checked !== want) el.click();
    highlight(el, item.state || 'filled');
    return { fid: item.fid, ok: el.checked === want };
  }
  el.focus();
  fire(el, 'focus', FocusEvent); fire(el, 'focusin', FocusEvent);
  if (kind === 'select') {
    const opt = [...el.options].find((o) => o.value === item.value) || [...el.options].find((o) => clean(o.textContent) === item.value);
    if (!opt) { highlight(el, 'failed'); return { fid: item.fid, ok: false, error: 'option not found' }; }
    nativeSet(el, opt.value);
    fire(el, 'input'); fire(el, 'change');
  } else if (kind === 'contenteditable') {
    el.textContent = item.value; fire(el, 'input', InputEvent);
  } else {
    nativeSet(el, '');
    fire(el, 'input', InputEvent);
    nativeSet(el, item.value);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, composed: true, data: item.value, inputType: 'insertText' }));
    fire(el, 'change');
    if (kind === 'combobox') {
      await sleep(350);
      const want = String(item.value).toLowerCase();
      const opts = [...document.querySelectorAll('[role=option],[role=listbox] li,.autocomplete-suggestion,.ui-menu-item')].filter(isVisible);
      const pick = opts.find((o) => clean(o.textContent).toLowerCase() === want) || opts.find((o) => clean(o.textContent).toLowerCase().startsWith(want));
      if (pick) { pick.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); pick.click(); }
    }
  }
  fire(el, 'blur', FocusEvent); fire(el, 'focusout', FocusEvent);
  const got = kind === 'contenteditable' ? el.textContent : el.value;
  const ok = kind === 'combobox' ? true : String(got) === String(item.value) || (kind === 'select');
  highlight(el, ok ? (item.state || 'filled') : 'failed');
  return { fid: item.fid, ok, actual: kind === 'select' ? el.value : undefined, error: ok ? undefined : `page changed the value to "${String(got).slice(0, 60)}" (format?)` };
}

const STYLE = { filled: '#16a34a', review: '#f59e0b', failed: '#dc2626', focus: '#2563eb' };
const saved = new WeakMap();
const highlighted = new Set();
function highlight(el, state) {
  if (!saved.has(el)) saved.set(el, { outline: el.style.outline, boxShadow: el.style.boxShadow });
  el.style.outline = `3px solid ${STYLE[state] || STYLE.filled}`;
  el.style.boxShadow = `0 0 0 5px ${STYLE[state] || STYLE.filled}33`;
  el.setAttribute('data-aib-state', state);
  highlighted.add(el);
}
function clearHighlights() {
  for (const el of highlighted) { const s = saved.get(el); if (s) { el.style.outline = s.outline; el.style.boxShadow = s.boxShadow; } el.removeAttribute('data-aib-state'); }
  highlighted.clear();
}

async function fill(items) {
  filling = true;
  const results = [];
  try {
    for (const it of items) { results.push(await fillOne(it)); await sleep(40); }
  } finally { setTimeout(() => { filling = false; }, 500); }
  return results;
}

// Never let a synthetic (script-generated) submit happen while the assistant is filling.
window.addEventListener('submit', (e) => { if (filling && !e.isTrusted) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);

const FINAL = /\b(submit|send|pay|payment|purchase|buy|checkout|place order|confirm|finali[sz]e|sign|declare|book now|apply now|lodge)\b/i;
function clickNav(bid) {
  const el = idToEl.get(bid);
  if (!el || !el.isConnected) return { ok: false, error: 'button not found - scan again' };
  const text = clean(el.innerText || el.value || el.getAttribute('aria-label') || '');
  if (FINAL.test(text) && !/^(next|continue|save( and continue)?)$/i.test(text)) return { ok: false, error: `Refused: "${text}" looks like a final submit/pay button. Please click it yourself.` };
  highlight(el, 'focus');
  el.click();
  return { ok: true, text };
}

function focusField(fid) {
  const el = idToEl.get(fid);
  if (!el) return { ok: false };
  el.scrollIntoView({ block: 'center' }); highlight(el, 'focus'); return { ok: true };
}


// ---------- v0.3: page capture (live values), attribute sync for PDF, probes, slot calendars ----------
const SENSITIVE = /(password|passcode|\bpin\b|otp|one[- ]?time|cvv|cvc|card.?number|cc-?(number|csc)|security.?code)/i;
function displayOf(el, kind) {
  if (kind === 'select') { const o = el.selectedOptions && el.selectedOptions[0]; return o ? clean(o.textContent) : ''; }
  if (kind === 'checkbox') return el.checked ? 'Yes' : 'No';
  if (kind === 'contenteditable') return clean(el.textContent);
  return String(el.value || '');
}
function capture() {
  const fields = []; const radios = new Map();
  for (const el of walk(document)) {
    const tag = el.tagName;
    if (!['INPUT', 'SELECT', 'TEXTAREA'].includes(tag) && !(el.isContentEditable && el.getAttribute('contenteditable') !== null)) continue;
    if (tag === 'INPUT' && SKIP_TYPES.has((el.type || '').toLowerCase())) continue;
    const kind = kindOf(el); if (!kind) continue;
    if (kind !== 'radio' && kind !== 'checkbox' && !isVisible(el)) continue;
    const ac = el.getAttribute('autocomplete') || '';
    const sens = kind === 'password' || /cc-|one-time-code/.test(ac) || SENSITIVE.test(`${el.name} ${el.id} ${labelFor(el)}`);
    if (kind === 'radio') {
      const key = el.name || idFor(el, 'r');
      let g = radios.get(key);
      if (!g) {
        const grp = el.closest('[role=radiogroup],fieldset'); const lg = grp && grp.tagName === 'FIELDSET' ? grp.querySelector(':scope > legend') : null;
        g = { kind: 'radio', name: el.name, id: '', label: clean((grp && grp.getAttribute('aria-label')) || (lg && lg.textContent) || sectionFor(el) || el.name), section: sectionFor(el), value: '', display: '', required: el.required };
        radios.set(key, g); fields.push(g);
      }
      if (el.checked) { g.value = el.value; g.display = labelFor(el) || el.value; }
      continue;
    }
    fields.push({ kind, type: (el.type || '').toLowerCase(), label: labelFor(el), name: el.getAttribute('name') || '', id: el.id || '', section: sectionFor(el), required: !!el.required || el.getAttribute('aria-required') === 'true',
      value: sens ? '' : kind === 'checkbox' ? String(el.checked) : kind === 'contenteditable' ? clean(el.textContent) : String(el.value || '').slice(0, 4000),
      display: sens ? '' : displayOf(el, kind).slice(0, 4000), masked: sens || undefined });
  }
  // read-only label/value pairs (review / confirmation pages)
  const pairs = [];
  for (const dt of document.querySelectorAll('dl > dt')) { const dd = dt.nextElementSibling; if (dd && dd.tagName === 'DD') pairs.push({ section: sectionFor(dt), label: clean(dt.textContent), value: clean(dd.textContent) }); }
  for (const tr of document.querySelectorAll('table tr')) {
    const c = tr.children; if (c.length !== 2 || tr.querySelector('input,select,textarea,button')) continue;
    const l = clean(c[0].textContent); const v = clean(c[1].textContent);
    if (l && v && l.length < 120) pairs.push({ section: sectionFor(tr.closest('table')), label: l, value: v });
  }
  const headings = [...document.querySelectorAll('h1,h2,h3')].map((h) => clean(h.textContent)).filter(Boolean).slice(0, 20);
  return { url: location.href, title: document.title, headings, fields, pairs: pairs.filter((p) => !SENSITIVE.test(p.label)).slice(0, 400), capturedAt: new Date().toISOString(), frame: window === window.top ? 'top' : location.href };
}
/** Copy live values into attributes so printToPDF / saved HTML show what the user typed. */
function syncAttrs() {
  let n = 0;
  for (const el of walk(document)) {
    const kind = kindOf(el);
    if (!kind || kind === 'password' || kind === 'file') continue;
    if (SENSITIVE.test(`${el.name} ${el.id}`)) continue;
    if (kind === 'checkbox' || kind === 'radio') { if (el.checked) el.setAttribute('checked', ''); else el.removeAttribute('checked'); n++; } else if (kind === 'select') { for (const o of el.options) { if (o.selected) o.setAttribute('selected', ''); else o.removeAttribute('selected'); } n++; } else if (el.tagName === 'TEXTAREA') { el.textContent = el.value; n++; } else if (el.tagName === 'INPUT') { el.setAttribute('value', el.value); n++; }
  }
  return { synced: n };
}
const APP_ID = /\b(AA00[A-Z0-9]{6})\b/;
function probe() {
  const text = clean(document.body ? document.body.innerText : '').slice(0, 5000);
  const hasCaptcha = !!document.querySelector('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],.g-recaptcha,.h-captcha,.cf-turnstile,[data-sitekey],img[id*="captcha" i],input[name*="captcha" i]');
  const pw = [...document.querySelectorAll('input[type=password]')].some(isVisible);
  const m = APP_ID.exec(text);
  return { url: location.href, title: document.title, text, hasCaptcha, hasLogin: pw, appId: m ? m[1] : null, isTop: window === window.top };
}
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function isoOf(y, m0, d) { return `${y}-${String(m0 + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
function calKind(box) {
  let t = '';
  for (let n = box, i = 0; n && i < 6 && !t; n = n.parentElement, i++) { const h = n.querySelector && n.querySelector('h1,h2,h3,h4,legend,label,[data-kind]'); if (h) t = (n.getAttribute('data-kind') || '') + ' ' + h.textContent; }
  t = t.toLowerCase();
  if (/\bofc\b|biometric|applicant service|asc\b/.test(t)) return 'ofc';
  if (/consular|interview|consulate|embassy/.test(t)) return 'interview';
  return 'unknown';
}
function calLocation(box) {
  for (let n = box, i = 0; n && i < 6; n = n.parentElement, i++) {
    const sel = n.querySelector && n.querySelector('select');
    if (sel && sel.selectedOptions && sel.selectedOptions[0] && sel.value) return clean(sel.selectedOptions[0].textContent);
  }
  const m = /(new delhi|mumbai|chennai|hyderabad|kolkata)/i.exec(document.body.innerText || ''); return m ? m[1] : '';
}
/** Read visible, selectable dates from date-picker calendars on the page (read-only). */
function slotScan() {
  const cals = new Map();
  const add = (cell, iso) => {
    const box = cell.closest('.ui-datepicker,[role=grid],table,.calendar,[data-calendar]') || document.body;
    let c = cals.get(box); if (!c) { c = { id: idFor(box, 'c'), kind: calKind(box), location: calLocation(box), dates: [] }; cals.set(box, c); }
    if (!c.dates.some((d) => d.date === iso)) c.dates.push({ date: iso, ref: idFor(cell, 's') });
  };
  for (const td of document.querySelectorAll('td[data-handler="selectDay"]')) {
    if (td.classList.contains('ui-state-disabled') || td.classList.contains('ui-datepicker-unselectable')) continue;
    const y = Number(td.getAttribute('data-year')); const m = Number(td.getAttribute('data-month')); const d = Number(clean(td.textContent));
    if (y && m >= 0 && d) add(td.querySelector('a') || td, isoOf(y, m, d));
  }
  for (const g of document.querySelectorAll('[role=gridcell][data-date],[data-date].available,button[data-date]')) {
    if (g.getAttribute('aria-disabled') === 'true' || g.disabled) continue;
    const v = g.getAttribute('data-date'); if (/^\d{4}-\d{2}-\d{2}$/.test(v)) add(g, v);
  }
  for (const g of document.querySelectorAll('[role=gridcell][aria-label]')) {
    if (g.getAttribute('aria-disabled') === 'true' || g.getAttribute('data-date')) continue;
    const m = /(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})|([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/.exec(g.getAttribute('aria-label'));
    if (!m) continue;
    const mon = MONTHS.indexOf(String(m[2] || m[4]).toLowerCase()); if (mon < 0) continue;
    add(g, isoOf(Number(m[3] || m[6]), mon, Number(m[1] || m[5])));
  }
  const noSlots = /no (available )?appointments? (are )?available|there are no available|currently no (dates|appointments)/i.test(document.body ? document.body.innerText : '');
  return { url: location.href, calendars: [...cals.values()], noSlots };
}
/** Pre-select a date (and the first time option nearby) so the user only has to confirm. Never clicks a final button. */
async function slotSelect(ref) {
  const el = idToEl.get(ref);
  if (!el || !el.isConnected) return { ok: false, error: 'slot cell not found - rescan' };
  el.scrollIntoView({ block: 'center' }); el.click(); highlight(el, 'review');
  await sleep(600);
  let time = null;
  const sels = [...document.querySelectorAll('select')].filter((s) => isVisible(s) && /time/i.test(`${s.id} ${s.name} ${labelFor(s)}`));
  for (const s of sels) {
    const o = [...s.options].find((x) => x.value && !x.disabled);
    if (o) { nativeSet(s, o.value); fire(s, 'input'); fire(s, 'change'); highlight(s, 'review'); time = clean(o.textContent); break; }
  }
  return { ok: true, time };
}
function scrollBy(dy) { window.scrollBy({ top: Number(dy) || 600, behavior: 'instant' }); return { y: window.scrollY, max: document.documentElement.scrollHeight - innerHeight }; }

// Tell the main process (debounced) that the user changed a field, for "auto-record" capture.
let changeTimer = null;
window.addEventListener('change', (e) => { if (!e.isTrusted || filling) return; clearTimeout(changeTimer); changeTimer = setTimeout(() => ipcRenderer.send('aib:changed', { url: location.href }), 1500); }, true);

ipcRenderer.on('aib:cmd', async (_e, msg) => {
  let result; let error;
  try {
    switch (msg.cmd) {
      case 'extract': result = extract(); break;
      case 'fill': result = await fill(msg.args.items.filter((i) => i.fid.startsWith(FRAME_TOKEN + ':'))); break;
      case 'clear': clearHighlights(); result = true; break;
      case 'click': result = msg.args.bid.startsWith(FRAME_TOKEN + ':') ? clickNav(msg.args.bid) : null; break;
      case 'focus': result = msg.args.fid.startsWith(FRAME_TOKEN + ':') ? focusField(msg.args.fid) : null; break;
      case 'capture': result = capture(); break;
      case 'syncAttrs': result = syncAttrs(); break;
      case 'probe': result = probe(); break;
      case 'slotScan': result = slotScan(); break;
      case 'slotSelect': result = msg.args.ref.startsWith(FRAME_TOKEN + ':') ? await slotSelect(msg.args.ref) : null; break;
      case 'scroll': result = window === window.top ? scrollBy(msg.args && msg.args.dy) : null; break;
      case 'ping': result = { frameToken: FRAME_TOKEN, url: location.href }; break;
      default: error = 'unknown command';
    }
  } catch (e) { error = String(e && e.message || e); }
  ipcRenderer.send('aib:res', { reqId: msg.reqId, frameToken: FRAME_TOKEN, result, error });
});
