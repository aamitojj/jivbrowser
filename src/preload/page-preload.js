'use strict';
/**
 * Content script for every tab frame. Runs in Electron's ISOLATED world (contextIsolation),
 * so page JavaScript cannot see or tamper with it, and nothing is exposed to the page.
 * Commands arrive from the main process over IPC; results go back the same way.
 */
const { ipcRenderer, contextBridge } = require('electron');

// Human-verification frames (Cloudflare Turnstile "Verify you are human", hCaptcha, reCAPTCHA): Jiv adds NOTHING
// here — no listeners, no autofill UI, no agent commands — so the check runs exactly as in any other browser and the
// person completes it themselves. (Keep in sync with isChallengeUrl in src/shared/botBlock.js.)
const IS_CHALLENGE_FRAME = (() => {
  try {
    const h = location.hostname.toLowerCase();
    return window !== window.top && /^https?:$/.test(location.protocol) && (h === 'challenges.cloudflare.com' || h === 'hcaptcha.com' || h.endsWith('.hcaptcha.com') || h === 'recaptcha.net' || h.endsWith('.recaptcha.net') || ((h === 'www.google.com' || h === 'www.gstatic.com') && location.pathname.startsWith('/recaptcha/')));
  } catch { return false; }
})();
if (IS_CHALLENGE_FRAME) return; // preload scripts run inside a function wrapper, so a top-level return ends this one

// jiv:// browser pages (settings, history, …): a narrow bridge for the top frame only. The Jiv Agent
// commands below are refused on these pages; web pages can never reach this bridge (they can't load jiv:).
const IS_JIV = location.protocol === 'jiv:';
if (IS_JIV && window === window.top) {
  const listeners = [];
  ipcRenderer.on('jiv:event', (_e, m) => { for (const cb of listeners) { try { cb(m); } catch { /* ignore */ } } });
  contextBridge.exposeInMainWorld('jivInternal', {
    invoke: (ch, args) => ipcRenderer.invoke('jiv:internal', String(ch), args),
    on: (cb) => { if (typeof cb === 'function') listeners.push(cb); },
  });
}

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

// ---------- v0.3.1: custom widgets ----------
/** Which custom widget a control belongs to (null for plain controls). */
function widgetOf(el, kind) {
  const cls = typeof el.className === 'string' ? el.className : '';
  if (kind === 'select' && (el.classList.contains('select2-hidden-accessible') || el.hasAttribute('data-select2-id'))) return 'select2';
  if (el.tagName === 'MAT-SELECT' || el.classList.contains('mat-mdc-select') || el.classList.contains('mat-select')) return 'mat-select';
  if (el.tagName === 'INPUT' && (/^react-select-/.test(el.id) || reactSelectRoot(el))) return 'react-select';
  if (kind === 'combobox' && el.tagName !== 'INPUT') return 'aria-combobox';
  if (kind === 'combobox') return 'autocomplete';
  if (kind === 'text' && (el.classList.contains('hasDatepicker') || /(^|\s)(datepicker|date-picker|mat-datepicker-input|flatpickr-input)/i.test(cls) || el.getAttribute('data-provide') === 'datepicker' || el.hasAttribute('data-datepicker') ||
    (/dialog|grid/.test(el.getAttribute('aria-haspopup') || '') && /date|dob|birth/i.test(`${el.id} ${el.name} ${labelFor(el)}`)) ||
    (el.readOnly && calendarButtonFor(el)))) return 'datepicker';
  return null;
}
function reactSelectRoot(el) {
  for (let n = el.parentElement, i = 0; n && i < 6; n = n.parentElement, i++) {
    const c = typeof n.className === 'string' ? n.className : '';
    if (/(^|\s|-)container(\s|$)/.test(c) && n.querySelector('[class*="indicatorContainer"],[class*="indicator-container"],[class*="__indicators"],[class*="IndicatorsContainer"],[class*="indicatorsContainer"]')) return n;
  }
  return null;
}
function calendarButtonFor(el) {
  const scope = el.parentElement && el.parentElement.parentElement ? el.parentElement.parentElement : el.parentElement;
  if (!scope) return null;
  return [...scope.querySelectorAll('button,[role=button],.ui-datepicker-trigger,img[alt]')].find((b) => /calendar|choose date|pick a date|open date|date picker|select date/i.test(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.getAttribute('alt') || ''} ${b.textContent || ''} ${b.className || ''}`)) || null;
}
function hintOf(el) {
  const root = el.getRootNode();
  let t = el.getAttribute('aria-describedby') ? clean(textOfIds(el.getAttribute('aria-describedby'), root)) : '';
  if (!t) {
    const box = el.closest('.govuk-form-group,.form-group,.field,fieldset') || el.parentElement;
    const h = box && box.querySelector('.govuk-hint,.hint,.help-block,.form-text,small,[class*="hint"]');
    if (h) t = clean(h.textContent);
  }
  return t.slice(0, 200);
}
function listboxFor(el) {
  const ids = `${el.getAttribute('aria-controls') || ''} ${el.getAttribute('aria-owns') || ''}`.trim();
  if (!ids) return null;
  const root = el.getRootNode();
  for (const id of ids.split(/\s+/)) { const n = (root.getElementById ? root : document).getElementById(id); if (n) return n.getAttribute('role') === 'listbox' ? n : (n.querySelector('[role=listbox]') || n); }
  return null;
}
function displayText(el) {
  const v = el.querySelector && el.querySelector('.mat-mdc-select-value-text,.mat-select-value-text,[class*="value-text"],[class*="singleValue"],[class*="single-value"]');
  return v ? v.textContent : el.textContent;
}
// eslint-disable-next-line no-misleading-character-class -- whole Devanagari block (incl. combining marks) on purpose
const normT = (s) => clean(s).toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, ' ').trim();
function bestOption(opts, want) {
  const w = normT(want); if (!w) return null;
  const by = (fn) => opts.find((o) => fn(normT(o.textContent), normT(o.getAttribute('data-value') || o.getAttribute('value') || '')));
  return by((l, v) => l === w || v === w) || by((l) => l.startsWith(w) || (l.length > 2 && w.startsWith(l))) || by((l) => w.length > 3 && l.includes(w)) || null;
}
function mouseClick(el) {
  for (const t of ['pointerdown', 'mousedown']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, composed: true, view: window, button: 0 }));
  for (const t of ['pointerup', 'mouseup']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, composed: true, view: window, button: 0 }));
  el.click();
}
function key(el, k, extra = {}) {
  const init = { key: k, code: k, bubbles: true, cancelable: true, composed: true, keyCode: { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38 }[k] || 0, ...extra };
  el.dispatchEvent(new KeyboardEvent('keydown', init)); el.dispatchEvent(new KeyboardEvent('keyup', init));
}
function visibleOptions(el) {
  const lb = listboxFor(el);
  let opts = lb ? [...lb.querySelectorAll('[role=option],mat-option')].filter(isVisible) : [];
  if (!opts.length) opts = [...document.querySelectorAll('.cdk-overlay-container [role=option],.cdk-overlay-container mat-option,[role=listbox] [role=option]')].filter(isVisible);
  return opts.filter((o) => o.getAttribute('aria-disabled') !== 'true');
}
async function waitFor(fn, ms = 1200, step = 40) { const end = Date.now() + ms; let v; while (!(v = fn()) && Date.now() < end) await sleep(step); return v; }

/** Non-input ARIA combobox / Angular Material mat-select: open it, click the matching option, verify the shown text. */
async function fillAriaCombobox(el, item) {
  el.focus();
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, view: window, button: 0 }));
  let opts = await waitFor(() => { const o = visibleOptions(el); return o.length ? o : null; }, 200);
  if (!opts) { el.click(); opts = await waitFor(() => { const o = visibleOptions(el); return o.length ? o : null; }, 1200); }
  if (!opts) { key(el, 'ArrowDown'); opts = await waitFor(() => { const o = visibleOptions(el); return o.length ? o : null; }, 800); }
  if (!opts) return { fid: item.fid, ok: false, error: 'the dropdown did not open' };
  const o = bestOption(opts, item.value);
  if (!o) { key(el, 'Escape'); return { fid: item.fid, ok: false, error: `no option like "${String(item.value).slice(0, 40)}"` }; }
  const label = clean(o.textContent);
  try { o.scrollIntoView({ block: 'nearest' }); } catch { /* ignore */ }
  mouseClick(o);
  const shown = await waitFor(() => { const t = normT(displayText(el)); return t.includes(normT(label)) ? t : null; }, 1200);
  return { fid: item.fid, ok: !!shown, actual: clean(displayText(el)).slice(0, 80), error: shown ? undefined : `picked "${label}" but the control shows "${clean(displayText(el)).slice(0, 60)}"` };
}

/** react-select: type into its input, click the matching menu option (Enter as fallback), verify the single-value text. */
async function fillReactSelect(el, item) {
  const root = reactSelectRoot(el) || el.closest('[class*="container"]') || el.parentElement;
  const shownText = () => { const v = root.querySelector('[class*="singleValue"],[class*="single-value"],[class*="multiValue"],[class*="multi-value"]'); return v ? clean(v.textContent) : ''; };
  el.focus(); fire(el, 'focus', FocusEvent);
  const ctl = root.querySelector('[class*="control"]'); if (ctl) ctl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  nativeSet(el, String(item.value));
  el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, composed: true, data: String(item.value), inputType: 'insertText' }));
  const opts = await waitFor(() => { const o = [...document.querySelectorAll('[id^="react-select-"][id*="-option-"],[class*="__option"],[role=option]')].filter(isVisible); return o.length ? o : null; }, 1500);
  let o = opts && bestOption(opts, item.value);
  if (o) mouseClick(o); else if (opts) key(el, 'Enter');
  const shown = await waitFor(() => { const t = shownText(); return t && (!o || normT(t) === normT(o.textContent)) ? t : null; }, 1200);
  if (!shown && o) { key(el, 'Enter'); await sleep(150); }
  const t = shownText();
  const ok = !!t && normT(t).startsWith(normT(o ? o.textContent : item.value).slice(0, 3));
  return { fid: item.fid, ok, actual: t, error: ok ? undefined : (opts ? 'option click did not stick' : 'no matching options appeared') };
}

/** select2: set the underlying <select> (select2 listens to its change event); open the widget only as a fallback. */
async function fillSelect2(el, item) {
  const container = el.nextElementSibling && el.nextElementSibling.classList.contains('select2') ? el.nextElementSibling : null;
  const rendered = () => clean((container && container.querySelector('.select2-selection__rendered') || {}).textContent || '');
  const opt = [...el.options].find((o) => o.value === item.value) || [...el.options].find((o) => clean(o.textContent) === item.value);
  if (!opt || opt.disabled || opt.closest('optgroup[disabled]')) return { fid: item.fid, ok: false, error: 'option not found' };
  const label = clean(opt.textContent);
  nativeSet(el, opt.value); fire(el, 'input'); fire(el, 'change');
  let ok = await waitFor(() => !container || normT(rendered()).includes(normT(label)), 600);
  if (!ok && container) {
    const sel = container.querySelector('.select2-selection');
    mouseClick(sel);
    const search = await waitFor(() => document.querySelector('.select2-container--open .select2-search__field'), 800);
    if (search) { search.focus(); nativeSet(search, label); fire(search, 'input', InputEvent); search.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' })); }
    const o = await waitFor(() => bestOption([...document.querySelectorAll('.select2-container--open .select2-results__option')].filter(isVisible), label), 1200);
    if (o) { o.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true })); mouseClick(o); }
    ok = await waitFor(() => normT(rendered()).includes(normT(label)), 800);
  }
  return { fid: item.fid, ok: !!ok && el.value === opt.value, actual: rendered() || el.value, error: ok ? undefined : 'select2 did not show the chosen option' };
}

// ----- calendars -----
const MONTH_RE = /(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.?\s+(\d{4})/i;
const MONTH_IDX = (t) => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(String(t).slice(0, 3).toLowerCase());
function openCalendar() {
  const jq = document.getElementById('ui-datepicker-div');
  if (jq && isVisible(jq)) return jq;
  const c = [...document.querySelectorAll('[role=dialog],.datepicker,.datepicker-dropdown,.flatpickr-calendar.open,.mat-datepicker-content,.calendar,[data-calendar]')].find((n) => isVisible(n) && n.querySelector('[role=grid],table,[role=gridcell],button[data-date]'));
  return c || null;
}
function shownMonth(cal) {
  const head = cal.querySelector('.ui-datepicker-title,[aria-live],h2,h3,.datepicker-switch,.flatpickr-current-month,.mat-calendar-period-button') || cal;
  const m = MONTH_RE.exec(head.textContent) || MONTH_RE.exec(cal.textContent);
  return m ? { y: Number(m[2]), m0: MONTH_IDX(m[1]) } : null;
}
function dayCell(cal, iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const jq = [...cal.querySelectorAll(`td[data-handler="selectDay"][data-year="${y}"][data-month="${m - 1}"]`)].find((td) => clean(td.textContent) === String(d));
  if (jq) return jq.querySelector('a') || jq;
  const byData = cal.querySelector(`[data-date="${iso}"]:not([aria-disabled="true"]):not([disabled])`);
  if (byData) return byData;
  for (const g of cal.querySelectorAll('[role=gridcell],button[aria-label],td[aria-label]')) {
    if (g.getAttribute('aria-disabled') === 'true' || g.disabled) continue;
    const a = g.getAttribute('aria-label') || '';
    const mm = /(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+),?\s+(\d{4})|([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/.exec(a);
    if (!mm) continue;
    const mi = MONTH_IDX(mm[2] || mm[4]); if (mi < 0) continue;
    if (Number(mm[3] || mm[6]) === y && mi === m - 1 && Number(mm[1] || mm[5]) === d) return g.querySelector('button') || g;
  }
  return null;
}
function navButton(cal, dir) {
  const sel = dir > 0 ? '.ui-datepicker-next,.next,[aria-label*="next month" i],[aria-label="Next" i],[title*="next" i],.mat-calendar-next-button,.flatpickr-next-month'
    : '.ui-datepicker-prev,.prev,[aria-label*="previous month" i],[aria-label="Previous" i],[title*="prev" i],.mat-calendar-previous-button,.flatpickr-prev-month';
  return [...cal.querySelectorAll(sel)].find((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.classList.contains('ui-state-disabled')) || null;
}
/** Pick a date in a calendar widget. Uses month/year dropdowns when the widget has them, otherwise next/prev (bounded). */
async function pickCalendarDate(el, iso) {
  const [y, m] = iso.split('-').map(Number);
  el.focus(); fire(el, 'focus', FocusEvent); fire(el, 'focusin', FocusEvent); mouseClick(el);
  let cal = await waitFor(openCalendar, 500);
  if (!cal) { const b = calendarButtonFor(el); if (b) { mouseClick(b); cal = await waitFor(openCalendar, 1200); } }
  if (!cal) return 'the calendar did not open';
  for (let step = 0; step < 600; step++) {
    cal = openCalendar(); if (!cal) return 'the calendar closed unexpectedly';
    const ys = cal.querySelector('select.ui-datepicker-year,select[aria-label*="year" i],select[class*="year"]');
    if (ys && ys.value !== String(y) && [...ys.options].some((o) => o.value === String(y))) { nativeSet(ys, String(y)); fire(ys, 'change'); await sleep(40); continue; }
    const ms = cal.querySelector('select.ui-datepicker-month,select[aria-label*="month" i],select[class*="month"]');
    if (ms && ms.value !== String(m - 1) && [...ms.options].some((o) => o.value === String(m - 1))) { nativeSet(ms, String(m - 1)); fire(ms, 'change'); await sleep(40); continue; }
    const cell = dayCell(cal, iso);
    if (cell) { try { cell.scrollIntoView({ block: 'nearest' }); } catch { /* ignore */ } mouseClick(cell); await sleep(120); return null; }
    const cur = shownMonth(cal); if (!cur) return 'could not read the calendar month';
    const diff = (y * 12 + m - 1) - (cur.y * 12 + cur.m0);
    if (diff === 0) return 'that day is not selectable in the calendar';
    const b = navButton(cal, diff); if (!b) return 'the calendar cannot go to that month';
    mouseClick(b); await sleep(25);
  }
  return 'gave up after 600 calendar steps';
}
async function fillDatepicker(el, item) {
  if (!el.readOnly) {
    nativeSet(el, ''); fire(el, 'input', InputEvent); nativeSet(el, item.value);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, composed: true, data: item.value, inputType: 'insertText' }));
    fire(el, 'change'); key(el, 'Escape'); fire(el, 'blur', FocusEvent);
    if (String(el.value) === String(item.value)) return { fid: item.fid, ok: true, actual: el.value };
    if (!item.iso) return { fid: item.fid, ok: false, error: `the date picker changed the value to "${el.value}"` };
  }
  if (!item.iso) return { fid: item.fid, ok: false, error: 'no date to pick' };
  const err = await pickCalendarDate(el, item.iso);
  const ok = !err && String(el.value) === String(item.value);
  return { fid: item.fid, ok, actual: el.value, error: err || (ok ? undefined : `calendar wrote "${el.value}" (expected "${item.value}")`) };
}

// ----- file uploads (main sets files via the debugger after the user picks and approves; never from page/AI) -----
function markUpload(fid, token) {
  const el = idToEl.get(fid);
  if (!el || !el.isConnected || el.tagName !== 'INPUT' || (el.type || '').toLowerCase() !== 'file') return { ok: false, error: 'upload field not found - scan again' };
  for (const o of document.querySelectorAll('[data-jiv-upload]')) o.removeAttribute('data-jiv-upload');
  el.setAttribute('data-jiv-upload', token);
  const vis = isVisible(el) ? el : ((el.labels && [...el.labels].find(isVisible)) || el.closest('label') || calendarButtonFor(el) || el.parentElement);
  try { vis.scrollIntoView({ block: 'center' }); } catch { /* ignore */ }
  highlight(vis, 'review');
  return { ok: true, label: labelFor(el), accept: el.getAttribute('accept') || '', multiple: !!el.multiple };
}
function uploadStatus(fid) {
  const el = idToEl.get(fid);
  if (!el) return { ok: false, error: 'upload field not found' };
  el.removeAttribute('data-jiv-upload');
  const files = [...(el.files || [])].map((f) => ({ name: f.name, size: f.size, type: f.type }));
  const vis = isVisible(el) ? el : ((el.labels && [...el.labels].find(isVisible)) || el.parentElement);
  if (files.length) highlight(vis, 'filled');
  return { ok: files.length > 0, files };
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
    if (el.closest('.select2-container')) continue; // select2's own rendering: the underlying <select> is the field
    const kind = kindOf(el);
    if (!kind) continue;
    const widget = widgetOf(el, kind);
    // select2 hides the real <select>; sites often hide <input type=file> behind a styled button
    if (!isVisible(el) && kind !== 'radio' && kind !== 'checkbox' && kind !== 'file' && widget !== 'select2') continue;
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
      g.options.push({ value: el.value, label: labelFor(el) || el.value, disabled: el.disabled || el.matches(':disabled') });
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
    if (kind === 'select') f.options = [...el.options].map((o) => ({ value: o.value, label: clean(o.textContent), disabled: o.disabled || !!o.closest('optgroup[disabled]') })).filter((o) => o.label || o.value);
    if (widget) f.widget = widget;
    if (kind === 'combobox' && el.tagName !== 'INPUT') {
      f.value = clean(displayText(el)).slice(0, 300);
      const lb = listboxFor(el);
      if (lb) { const o = [...lb.querySelectorAll('[role=option]')].map((x) => ({ value: x.getAttribute('data-value') || clean(x.textContent), label: clean(x.textContent) })).filter((x) => x.label); if (o.length) f.options = o; }
    }
    if (kind === 'text' || kind === 'combobox' || kind === 'file') { const h = hintOf(el); if (h) { if (kind === 'file') f.hint = h; else f.dateHint = h; } }
    if (kind === 'file') { f.accept = el.getAttribute('accept') || ''; f.multiple = !!el.multiple; f.hidden = !isVisible(el) || undefined; f.files = [...(el.files || [])].map((x) => x.name); }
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
  const widget = widgetOf(el, kind);
  const unavailable = (node) => node.disabled || node.matches(':disabled') || !!node.closest('[aria-disabled="true"],[inert]');
  if (!kind || ['password', 'file'].includes(kind) || el.type === 'hidden' || (kind !== 'radio' && unavailable(el)) || (el.readOnly && widget !== 'datepicker')) {
    return { fid: item.fid, ok: false, error: 'field is now protected, disabled or read-only; scan again' };
  }
  if (!isVisible(el) && !['radio', 'checkbox'].includes(kind) && widget !== 'select2') return { fid: item.fid, ok: false, error: 'field is no longer visible; scan again' };
  let expected = String(item.value);
  try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch { /* ignore */ }
  if (kind === 'radio') {
    const name = el.name; const scope = el.form || el.getRootNode();
    const group = name ? [...scope.querySelectorAll(`input[type=radio][name="${CSS.escape(name)}"]`)] : [el];
    const target = group.find((r) => r.value === item.value) || group.find((r) => clean(labelFor(r)).toLowerCase() === String(item.value).toLowerCase());
    if (!target || unavailable(target)) return { fid: item.fid, ok: false, error: 'option unavailable' };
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
  if (widget === 'select2') { const r = await fillSelect2(el, item); highlight(el.nextElementSibling || el, r.ok ? (item.state || 'filled') : 'failed'); return r; }
  if (widget === 'aria-combobox' || widget === 'mat-select') { const r = await fillAriaCombobox(el, item); highlight(el, r.ok ? (item.state || 'filled') : 'failed'); return r; }
  if (widget === 'react-select') { const r = await fillReactSelect(el, item); highlight(reactSelectRoot(el) || el, r.ok ? (item.state || 'filled') : 'failed'); return r; }
  if (widget === 'datepicker') { const r = await fillDatepicker(el, item); highlight(el, r.ok ? (item.state || 'filled') : 'failed'); return r; }
  el.focus();
  fire(el, 'focus', FocusEvent); fire(el, 'focusin', FocusEvent);
  if (kind === 'select') {
    const opt = [...el.options].find((o) => o.value === item.value) || [...el.options].find((o) => clean(o.textContent) === item.value);
    if (!opt || opt.disabled || opt.closest('optgroup[disabled]')) { highlight(el, 'failed'); return { fid: item.fid, ok: false, error: 'option not found' }; }
    expected = String(opt.value);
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
  const ok = el.isConnected && String(got) === expected;
  highlight(el, ok ? (item.state || 'filled') : 'failed');
  return { fid: item.fid, ok, actual: kind === 'select' ? el.value : undefined, error: ok ? undefined : 'page did not retain the requested value; review and scan again' };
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
    for (const it of items) { if (!String(it.fid).startsWith(FRAME_TOKEN + ':')) continue;
      try { results.push(await fillOne(it)); } catch { results.push({ fid: it.fid, ok: false, error: 'field could not be filled; review and scan again' }); } await sleep(40); }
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
function probe({ slotOnly = false } = {}) {
  const bodyText = document.body ? document.body.innerText : '';
  const text = slotOnly ? String(bodyText).replace(/\s+/g, ' ').trim().slice(0, 5000) : clean(bodyText);
  const hasCaptcha = !!document.querySelector('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],.g-recaptcha,.h-captcha,.cf-turnstile,[data-sitekey],img[id*="captcha" i],input[name*="captcha" i]');
  const pw = [...document.querySelectorAll('input[type=password]')].some(isVisible);
  const m = APP_ID.exec(text);
  return { url: location.href, title: document.title, text, hasCaptcha, hasLogin: pw, appId: m ? m[1] : null, isTop: window === window.top };
}
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function isoOf(y, m0, d) { return `${y}-${String(m0 + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
function calKind(box) {
  for (let n = box, i = 0; n && i < 6; n = n.parentElement, i++) {
    const h = n.querySelector && n.querySelector('h1,h2,h3,h4,legend,label');
    const t = [n.getAttribute('data-kind'), n.getAttribute('aria-label'), h?.textContent].filter(Boolean).join(' ').toLowerCase();
    const ofc = /\bofc\b|biometric|applicant service|asc\b/.test(t);
    const interview = /consular|interview|consulate|embassy/.test(t);
    if (ofc !== interview) return ofc ? 'ofc' : 'interview';
  }
  return 'unknown';
}
function calLocation(box) {
  const city = /\b(new\s*delhi|delhi|mumbai|bombay|chennai|madras|hyderabad|kolkata|calcutta)\b/i;
  for (let n = box, i = 0; n && i < 6; n = n.parentElement, i++) {
    const direct = n.getAttribute('data-location');
    if (direct && city.test(direct)) return clean(direct);
    const names = [...(n.querySelectorAll ? n.querySelectorAll('select') : [])].filter(isVisible)
      .map((s) => s.value && s.selectedOptions?.[0]?.textContent).filter((t) => t && city.test(t));
    const recognized = [...new Set(names.map((t) => city.exec(t)[0].toLowerCase().replace(/\s/g, '')))];
    if (recognized.length === 1) return clean(names[0]);
    if (recognized.length > 1) return '';
    const h = n.querySelector && n.querySelector('h1,h2,h3,h4,legend');
    if (h && city.test(h.textContent)) return clean(city.exec(h.textContent)[0]);
  }
  // Never infer the active city from an arbitrary mention elsewhere on the page.
  return '';
}
function slotCandidate(cell) {
  for (let n = cell; n; n = n.parentElement) {
    if (Number(getComputedStyle(n).opacity) === 0) return false;
  }
  const disabled = '[disabled],[aria-disabled="true"],[aria-hidden="true"],[hidden],[inert],.ui-state-disabled,.ui-datepicker-unselectable,.ui-datepicker-other-month,.disabled,.unavailable,.booked,.sold-out,[data-available="false"]';
  return isVisible(cell) && !cell.closest(disabled) && !cell.closest('button[type="submit"],input[type="submit"]') &&
    !/\b(unavailable|not available|no appointments|sold out|fully booked|disabled)\b/i.test(cell.getAttribute('aria-label') || '');
}
/** Read visible selectable calendar dates, never network endpoints or hidden data. */
function slotScan() {
  const cals = new Map();
  const add = (cell, iso) => {
    if (!slotCandidate(cell) || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
    const date = new Date(iso + 'T00:00:00Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return;
    const box = cell.closest('.ui-datepicker,[role=grid],table,.calendar,[data-calendar]');
    if (!box || !isVisible(box)) return;
    let c = cals.get(box);
    if (!c) { c = { id: idFor(box, 'c'), kind: calKind(box), location: calLocation(box), dates: [] }; cals.set(box, c); }
    if (!c.dates.some((d) => d.date === iso)) c.dates.push({ date: iso, ref: idFor(cell, 's') });
  };
  for (const td of document.querySelectorAll('td[data-handler="selectDay"]')) {
    if (!td.hasAttribute('data-year') || !td.hasAttribute('data-month')) continue;
    const y = Number(td.getAttribute('data-year')); const m = Number(td.getAttribute('data-month')); const d = Number(clean(td.textContent));
    if (y && m >= 0 && m <= 11 && d >= 1 && d <= 31) add(td.querySelector('a,button') || td, isoOf(y, m, d));
  }
  for (const g of document.querySelectorAll('[role=gridcell][data-date],[data-date].available,button[data-date],[data-date][data-available="true"]')) {
    const control = g.querySelector('button,a,[role=button]') || g;
    const selectable = control.matches('button,a,[role=button],[tabindex="0"],.available,[data-available="true"]') || g.matches('.available,[data-available="true"]');
    if (selectable) add(control, g.getAttribute('data-date'));
  }
  for (const g of document.querySelectorAll('[role=gridcell][aria-label],button[aria-label]')) {
    if (g.getAttribute('data-date') || !g.closest('.ui-datepicker,[role=grid],table,.calendar,[data-calendar]')) continue;
    const control = g.querySelector('button,a,[role=button]') || g;
    if (!control.matches('button,a,[role=button],[tabindex="0"],.available,[data-available="true"]')) continue;
    const m = /(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})|([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/.exec(g.getAttribute('aria-label'));
    if (!m) continue;
    const mon = MONTHS.findIndex((x) => x === String(m[2] || m[4]).toLowerCase() || x.slice(0, 3) === String(m[2] || m[4]).toLowerCase());
    if (mon >= 0 && slotCandidate(g)) add(control, isoOf(Number(m[3] || m[6]), mon, Number(m[1] || m[5])));
  }
  const noSlots = /no (available )?appointments? (are )?available|there are no available|currently no (dates|appointments)/i.test(document.body ? document.body.innerText : '');
  return { url: location.href, calendars: [...cals.values()], noSlots };
}
/** Only preselect a date that is still visible and selectable in a fresh scan. Never confirms. */
async function slotSelect(ref) {
  const match = slotScan().calendars.flatMap((c) => c.dates).find((d) => d.ref === ref);
  const el = idToEl.get(ref);
  if (!match || !el || !slotCandidate(el)) return { ok: false, error: 'Date is no longer selectable; check the calendar again.' };
  el.scrollIntoView({ block: 'center' }); el.click(); highlight(el, 'review');
  await sleep(600);
  let time = null;
  const sels = [...document.querySelectorAll('select')].filter((s) => isVisible(s) && !s.disabled && /time/i.test(`${s.id} ${s.name} ${labelFor(s)}`));
  for (const s of sels) {
    const o = [...s.options].find((x) => x.value && !x.disabled && /\d{1,2}:\d{2}/.test(x.textContent));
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
  if (IS_JIV) { ipcRenderer.send('aib:res', { reqId: msg.reqId, frameToken: FRAME_TOKEN, result: null, error: 'Jiv browser pages are off-limits to the Jiv Agent.' }); return; }
  try {
    switch (msg.cmd) {
      case 'extract': result = extract(); break;
      case 'fill': result = await fill(msg.args.items.filter((i) => i.fid.startsWith(FRAME_TOKEN + ':'))); break;
      case 'clear': clearHighlights(); result = true; break;
      case 'click': result = msg.args.bid.startsWith(FRAME_TOKEN + ':') ? clickNav(msg.args.bid) : null; break;
      case 'focus': result = msg.args.fid.startsWith(FRAME_TOKEN + ':') ? focusField(msg.args.fid) : null; break;
      case 'capture': result = capture(); break;
      case 'syncAttrs': result = syncAttrs(); break;
      case 'probe': result = probe(msg.args); break;
      case 'slotScan': result = slotScan(); break;
      case 'slotSelect': result = msg.args.ref.startsWith(FRAME_TOKEN + ':') ? await slotSelect(msg.args.ref) : null; break;
      case 'scroll': result = window === window.top ? scrollBy(msg.args && msg.args.dy) : null; break;
      case 'markUpload': result = msg.args.fid.startsWith(FRAME_TOKEN + ':') ? markUpload(msg.args.fid, msg.args.token) : null; break;
      case 'uploadStatus': result = msg.args.fid.startsWith(FRAME_TOKEN + ':') ? uploadStatus(msg.args.fid) : null; break;
      case 'ping': result = { frameToken: FRAME_TOKEN, url: location.href }; break;
      default: error = 'unknown command';
    }
  } catch (e) { error = String(e && e.message || e); }
  ipcRenderer.send('aib:res', { reqId: msg.reqId, frameToken: FRAME_TOKEN, result, error });
});

// ---------------- everyday-browser helpers (v0.4) ----------------
// Pop-up blocker: tell main about real (trusted) user gestures, at most once a second.
let lastGestureSent = 0;
function gesture(e) { if (!e.isTrusted) return; const n = Date.now(); if (n - lastGestureSent > 1000) { lastGestureSent = n; ipcRenderer.send('aib:gesture'); } }
window.addEventListener('pointerdown', gesture, true);
window.addEventListener('keydown', gesture, true);

// ---------------- password manager & address autofill (isolated world; the agent has no route here) ----------------
const WEB = /^https?:$/.test(location.protocol);
const isPw = (el) => el && el.tagName === 'INPUT' && el.type === 'password';
const isTextLike = (el) => el && el.tagName === 'INPUT' && ['text', 'email', 'tel', ''].includes(el.type || '') ;
function userFieldFor(pw) {
  const scope = pw.form || document;
  const inputs = [...scope.querySelectorAll('input')].filter((i) => isTextLike(i) && isVisible(i));
  const before = inputs.filter((i) => i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING);
  const ac = (i) => (i.autocomplete || '').toLowerCase();
  return before.reverse().find((i) => /username|email/.test(ac(i)) || /user|email|login|account/i.test(`${i.name} ${i.id}`)) || before[0] || null;
}
function setNative(el, v) {
  const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  d.set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
}
// 1) offer to save after a trusted submit / sign-in click
let lastOffered = '';
function offerSave(root) {
  if (!WEB) return;
  const pws = [...(root || document).querySelectorAll('input[type=password]')].filter((p) => p.value);
  if (!pws.length) return;
  const pw = pws[pws.length - 1]; // sign-up / change forms: the last one is the new password
  const u = userFieldFor(pws[0]);
  const key = `${u ? u.value : ''}\u0001${pw.value}`;
  if (key === lastOffered) return;
  lastOffered = key;
  ipcRenderer.send('pw:candidate', { username: u ? u.value : '', password: pw.value });
}
window.addEventListener('submit', (e) => { if (e.isTrusted || e.submitter) offerSave(e.target); }, true);
window.addEventListener('click', (e) => {
  if (!e.isTrusted) return;
  const b = e.target && e.target.closest && e.target.closest('button,input[type=submit],[role=button]');
  if (!b) return;
  const scope = b.form || b.closest('form') || document;
  if (/sign.?in|log.?in|continue|next|submit|create|register|sign.?up|save/i.test(`${b.textContent} ${b.value || ''} ${b.getAttribute('aria-label') || ''}`) || b.type === 'submit') setTimeout(() => offerSave(scope), 0);
}, true);
window.addEventListener('keydown', (e) => { if (e.isTrusted && e.key === 'Enter' && isPw(e.target)) setTimeout(() => offerSave(e.target.form || document), 0); }, true);

// 2) autofill dropdown in a CLOSED shadow root (page scripts and the agent's page reader can't see or click it)
let dd = null; let ddRoot = null; let ddFor = null;
function dropdown() {
  if (dd) return ddRoot;
  dd = document.createElement('jiv-autofill');
  ddRoot = dd.attachShadow({ mode: 'closed' });
  const s = dd.style; s.all = 'initial'; s.position = 'fixed'; s.zIndex = '2147483647'; s.display = 'none';
  document.documentElement.appendChild(dd);
  return ddRoot;
}
function hideDropdown() { if (dd) dd.style.display = 'none'; ddFor = null; }
function showDropdown(field, items) {
  const root = dropdown(); root.textContent = '';
  const box = document.createElement('div');
  Object.assign(box.style, { font: '13px/1.35 system-ui, "Segoe UI", sans-serif', background: '#fff', color: '#1f1f1f', border: '1px solid #dadce0', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,.18)', padding: '4px 0', minWidth: '240px', maxWidth: '360px' });
  const head = document.createElement('div'); head.textContent = items.head; Object.assign(head.style, { padding: '4px 12px', fontSize: '11px', color: '#5f6368' }); box.appendChild(head);
  for (const it of items.rows) {
    const row = document.createElement('div'); row.textContent = it.label;
    Object.assign(row.style, { padding: '7px 12px', cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
    row.addEventListener('mouseenter', () => { row.style.background = '#e8f0fe'; });
    row.addEventListener('mouseleave', () => { row.style.background = ''; });
    row.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); if (!e.isTrusted) return; it.pick(); hideDropdown(); });
    box.appendChild(row);
  }
  root.appendChild(box);
  const r = field.getBoundingClientRect();
  dd.style.left = Math.round(r.left) + 'px'; dd.style.top = Math.round(r.bottom + 2) + 'px'; dd.style.display = 'block';
  ddFor = field;
}
let pwItems = null;
async function pwQuery() { if (pwItems) return pwItems; try { pwItems = (await ipcRenderer.invoke('pw:query')).items || []; } catch { pwItems = []; } return pwItems; }
const ADDR_GUESS = [[/e-?mail/i, 'email'], [/phone|mobile|tel/i, 'tel'], [/zip|postal|post.?code|pin.?code/i, 'postal-code'], [/city|town/i, 'address-level2'], [/state|province|region/i, 'address-level1'], [/country/i, 'country-name'], [/address.?(line)?.?2|apt|suite/i, 'address-line2'], [/address|street/i, 'address-line1'], [/first.?name|given/i, 'given-name'], [/last.?name|surname|family/i, 'family-name'], [/full.?name|^name$/i, 'name']];
const ADDR_OK = new Set(['name', 'given-name', 'family-name', 'email', 'tel', 'street-address', 'address-line1', 'address-line2', 'address-level2', 'address-level1', 'postal-code', 'country', 'country-name', 'organization']);
function addrToken(el) {
  if (!el || !['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) || isPw(el) || ['hidden', 'checkbox', 'radio', 'file', 'submit', 'button', 'password'].includes(el.type)) return null;
  const ac = String(el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).filter((x) => !/^(section-|shipping|billing|home|work)/.test(x)).pop();
  if (ac && ADDR_OK.has(ac)) return ac;
  if (ac === 'off' || /cc-|one-time|password/.test(ac || '')) return null;
  const k = `${el.name} ${el.id}`; for (const [re, t] of ADDR_GUESS) if (re.test(k)) return t;
  return null;
}
let addrInfo = null;
window.addEventListener('focusin', async (e) => {
  if (!WEB) return;
  const el = e.target;
  if (isPw(el) || (isTextLike(el) && el.form && el.form.querySelector('input[type=password]') && userFieldFor(el.form.querySelector('input[type=password]')) === el)) {
    const items = await pwQuery();
    if (!items.length || document.activeElement !== el) return;
    const pw = isPw(el) ? el : el.form.querySelector('input[type=password]');
    const user = isPw(el) ? userFieldFor(el) : el;
    showDropdown(el, { head: 'Saved passwords (Jiv Browser)', rows: items.map((it) => ({ label: `${it.username || '(no username)'}  ••••••••`, pick: async () => { const c = await ipcRenderer.invoke('pw:fill', { id: it.id }); if (!c) return; filling = true; try { if (user && c.username) setNative(user, c.username); setNative(pw, c.password); } finally { filling = false; } } })) });
    return;
  }
  const tok = addrToken(el); if (!tok) return;
  const scope = el.form || document;
  const fields = [...scope.querySelectorAll('input,select,textarea')].filter((f) => isVisible(f) && addrToken(f));
  if (fields.length < 2) return;
  if (!addrInfo) { try { addrInfo = await ipcRenderer.invoke('addr:query'); } catch { addrInfo = { available: false }; } }
  if (!addrInfo.available || document.activeElement !== el) return;
  showDropdown(el, { head: 'Fill address from your Jiv profile', rows: [{ label: addrInfo.summary || 'Your address', pick: async () => {
    const vals = await ipcRenderer.invoke('addr:fill', { tokens: [...new Set(fields.map(addrToken))] });
    filling = true;
    try {
      for (const f of fields) {
        const v = vals[addrToken(f)]; if (!v || f.value) continue;
        if (f.tagName === 'SELECT') { const o = [...f.options].find((x) => x.value.toLowerCase() === v.toLowerCase() || x.textContent.trim().toLowerCase() === v.toLowerCase()); if (o) { f.value = o.value; f.dispatchEvent(new Event('change', { bubbles: true })); } } else if (f.tagName === 'TEXTAREA') { f.value = v; f.dispatchEvent(new Event('input', { bubbles: true })); } else setNative(f, v);
      }
    } finally { filling = false; }
  } }] });
}, true);
window.addEventListener('focusout', () => setTimeout(() => { if (ddFor && document.activeElement !== ddFor) hideDropdown(); }, 150), true);
window.addEventListener('scroll', () => { if (ddFor) hideDropdown(); }, true);
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ddFor) hideDropdown(); }, true);

// ---------- Optional mouse gestures + mouse buttons 4/5 (Back / Forward) ----------
// Isolated world only; actions go through an allowlisted main-process handler.
// Off by default; never runs on challenge frames (early return above), jiv://, visa,
// Google sign-in, checkout paths, editable fields, or while text is selected.
(() => {
  if (IS_CHALLENGE_FRAME) return;
  if (IS_JIV) return;
  if (window !== window.top) return;

  let G;
  try { G = require('../shared/gestures'); } catch { return; }

  let cfg = G.defaults();
  let allowed = false;
  let menuLatchUntil = 0;

  const refresh = async () => {
    try {
      const c = await ipcRenderer.invoke('gesture:config');
      if (c && typeof c === 'object') { cfg = c; allowed = !!c.allowed; }
    } catch { allowed = false; }
  };
  refresh();
  ipcRenderer.on('jiv:gestures', (_e, c) => { if (c && typeof c === 'object') { cfg = c; allowed = !!c.allowed; } });

  const preferReduced = () => {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { return false; }
  };

  // v0.14: gesture trail (HUD red line on a transparent canvas) + direction arrows in the tip
  const ARROWS = { up: '↑', down: '↓', left: '←', right: '→' };
  const arrowPath = (key) => String(key || '').split('-').filter(Boolean).map((d) => ARROWS[d] || d).join(' ');
  function directionString(points, thr) {
    const r = G.recognize([...points, { x: points[points.length - 1].x + 0.01, y: points[points.length - 1].y }], { thresholdPx: thr, map: { up: 'none', down: 'none', left: 'none', right: 'none' } });
    return r && r.key ? r.key : '';
  }
  function drawTrail(tr, x, y) {
    if (!tr.trail) {
      const c = document.createElement('canvas');
      c.setAttribute('data-jiv-gesture-trail', '1');
      const dpr = window.devicePixelRatio || 1;
      Object.assign(c.style, { position: 'fixed', inset: '0', width: '100vw', height: '100vh', zIndex: '2147483645', pointerEvents: 'none' });
      c.width = Math.round(innerWidth * dpr); c.height = Math.round(innerHeight * dpr);
      const ctx = c.getContext('2d');
      ctx.scale(dpr, dpr);
      ctx.strokeStyle = '#ff1a1a'; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.shadowColor = 'rgba(255,26,26,.7)'; ctx.shadowBlur = 8;
      ctx.beginPath(); ctx.moveTo(tr.points[0].x, tr.points[0].y);
      for (const p of tr.points) ctx.lineTo(p.x, p.y);
      (document.documentElement || document.body).appendChild(c);
      tr.trail = { c, ctx };
    }
    tr.trail.ctx.lineTo(x, y); tr.trail.ctx.stroke();
  }
  const endTrail = (tr) => { if (tr && tr.trail) { tr.trail.c.remove(); tr.trail = null; } };

  // v0.14: rocker gestures — hold the left button and click the right (default Forward), or hold right and click left (default Back)
  const buttons = { left: false, right: false };
  let rockerFired = false;
  const rockerAction = (which) => {
    const rk = cfg && cfg.rocker;
    if (!rk || !rk.enabled || !allowed) return null;
    const a = G.validateAction(rk[which]);
    return a && a !== 'none' ? a : null;
  };
  window.addEventListener('mousedown', (e) => {
    if (!e.isTrusted) return;
    if (e.button === 0) {
      if (buttons.right && tracking && !tracking.trail) {
        const a = rockerAction('rightThenLeft');
        if (a) { e.preventDefault(); e.stopImmediatePropagation(); rockerFired = true; menuLatchUntil = Date.now() + 600; runAction(a); return; }
      }
      buttons.left = true;
    } else if (e.button === 2) {
      if (buttons.left) {
        const a = rockerAction('leftThenRight');
        if (a && !G.hasTextSelection()) { e.preventDefault(); e.stopImmediatePropagation(); rockerFired = true; menuLatchUntil = Date.now() + 600; runAction(a); return; }
      }
      buttons.right = true;
    }
  }, true);
  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) buttons.left = false;
    if (e.button === 2) buttons.right = false;
  }, true);
  window.addEventListener('blur', () => { buttons.left = buttons.right = false; });

  // Mouse buttons 4 / 5 (Back / Forward) — independent of the gesture toggle
  window.addEventListener('mouseup', (e) => {
    if (!e.isTrusted) return;
    if (e.button !== 3 && e.button !== 4) return;
    if (G.isEditableTarget(e.target)) return;
    e.preventDefault();
    ipcRenderer.invoke('gesture:action', e.button === 3 ? 'back' : 'forward').catch(() => {});
  }, true);

  let tracking = null;
  let tipEl = null;
  const showTip = (label) => {
    if (!label) { if (tipEl) { tipEl.remove(); tipEl = null; } return; }
    if (preferReduced()) return;
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.setAttribute('data-jiv-gesture', '1');
      Object.assign(tipEl.style, {
        position: 'fixed', zIndex: '2147483646', left: '50%', top: '18%', transform: 'translate(-50%, -50%)',
        background: 'rgba(32,33,36,.92)', color: '#fff', padding: '10px 16px', borderRadius: '8px',
        font: '600 14px/1.3 system-ui,Segoe UI,sans-serif', pointerEvents: 'none',
        boxShadow: '0 4px 16px rgba(0,0,0,.25)',
      });
      document.documentElement.appendChild(tipEl);
    }
    tipEl.textContent = label;
  };

  window.addEventListener('pointerdown', (e) => {
    if (!e.isTrusted || e.button !== 2) return;
    if (!allowed || !cfg.enabled) return;
    if (G.isEditableTarget(e.target)) return;
    if (G.hasTextSelection()) return;
    tracking = { points: [{ x: e.clientX, y: e.clientY }] };
  }, true);

  window.addEventListener('pointermove', (e) => {
    if (!tracking || !e.isTrusted) return;
    tracking.points.push({ x: e.clientX, y: e.clientY });
    if (tracking.points.length > 400) tracking.points = [tracking.points[0], ...tracking.points.slice(-300)];
    const moved = Math.hypot(e.clientX - tracking.points[0].x, e.clientY - tracking.points[0].y);
    if (cfg.trail !== false && (tracking.trail || moved >= 12)) drawTrail(tracking, e.clientX, e.clientY);
    const hit = G.recognize(tracking.points, { thresholdPx: cfg.thresholdPx, map: cfg.map || G.DEFAULT_MAP });
    if (hit && tracking.trail) showTip(arrowPath(hit.key) + '  ' + hit.label);
    else if (tracking.trail) showTip(arrowPath(directionString(tracking.points, cfg.thresholdPx)));
  }, true);

  const endTrack = async (e) => {
    if (!tracking) return;
    const pts = tracking.points;
    tracking = null;
    const hit = G.recognize(pts, { thresholdPx: cfg.thresholdPx, map: cfg.map || G.DEFAULT_MAP });
    showTip(null);
    if (!hit || hit.action === 'none') return;
    menuLatchUntil = Date.now() + 600;
    if (e) { try { e.preventDefault(); e.stopPropagation(); } catch { /* ignore */ } }
    try {
      const r = await ipcRenderer.invoke('gesture:action', hit.action);
      if (r && (r.local || r.ok) && (hit.action === 'scrollTop' || hit.action === 'scrollBottom')) {
        const top = hit.action === 'scrollTop' ? 0 : Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
        window.scrollTo({ top, behavior: preferReduced() ? 'auto' : 'smooth' });
      }
    } catch { /* ignore */ }
  };

  const runAction = (action) => { ipcRenderer.invoke('gesture:action', action).catch(() => {}); };
  // a rocker click must not also start a right-drag gesture
  window.addEventListener('pointerdown', (e) => { if (e.button === 2 && rockerFired) { tracking = null; } }, true);

  window.addEventListener('pointerup', (e) => { if (e.button === 2) { if (tracking) endTrail(tracking); endTrack(e); } }, true);
  window.addEventListener('pointercancel', () => { tracking = null; showTip(null); }, true);
  window.addEventListener('contextmenu', (e) => {
    if (!e.isTrusted) return;
    if (rockerFired || Date.now() < menuLatchUntil) { e.preventDefault(); e.stopPropagation(); rockerFired = false; }
  }, true);

  // ---------- Two-finger touchpad swipe → Back / Forward (on by default; Settings → Gestures) ----------
  let SW = null; try { SW = require('../shared/swipeNav'); } catch { SW = null; }
  if (SW) {
    const rec = SW.createRecognizer();
    let hist = { back: false, forward: false }; let arrow = null;
    const swipeOn = () => !!(cfg && cfg.swipe && cfg.swipe.allowed);
    // JIV_DEBUG_SWIPE=1 (read in main, delivered with the config): log recognizer steps to this tab's DevTools console.
    const dbg = (what, info) => { if (cfg && cfg.swipe && cfg.swipe.debug) { try { console.debug('[jiv swipe]', what, JSON.stringify(info), 'allowed=' + swipeOn()); } catch { /* ignore */ } } };
    const getStyle = (el) => { try { return getComputedStyle(el); } catch { return {}; } };
    const hideArrow = () => { if (arrow) { arrow.remove(); arrow = null; } };
    const showArrow = (dir, progress) => {
      if (!(dir === 'back' ? hist.back : hist.forward)) { hideArrow(); return; }
      if (!arrow) {
        arrow = document.createElement('div'); arrow.setAttribute('data-jiv-swipe', '1'); arrow.setAttribute('aria-hidden', 'true');
        arrow.style.cssText = 'position:fixed;top:50%;z-index:2147483647;width:44px;height:44px;margin-top:-22px;border-radius:50%;background:#1a73e8;color:#fff;font:bold 24px/44px system-ui,sans-serif;text-align:center;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.3);transition:opacity .08s';
        document.documentElement.appendChild(arrow);
      }
      arrow.textContent = dir === 'back' ? '←' : '→';
      arrow.style.left = dir === 'back' ? '12px' : ''; arrow.style.right = dir === 'back' ? '' : '12px';
      arrow.style.opacity = String(0.25 + 0.75 * progress);
      arrow.style.transform = `scale(${progress >= 1 ? 1.1 : 0.7 + 0.3 * progress})`;
    };
    const pipe = SW.createWheelPipeline({
      rec, isAllowed: swipeOn,
      classify: (target, sign) => SW.classifyTarget(target, sign, { getStyle, root: document.scrollingElement || document.documentElement, isEditable: (el) => G.isEditableTarget(el), hasSelection: () => G.hasTextSelection() }),
      onBurstStart: () => { ipcRenderer.invoke('gesture:swipeHistory').then((x) => { if (x) hist = x; }).catch(() => {}); },
      onPreview: showArrow, onHide: hideArrow,
      // Always ask main on fire: main checks this tab's real history (the cached `hist` only gates the arrow, and may
      // still be in flight for a quick burst).
      onFire: (dir) => { ipcRenderer.invoke('gesture:swipe', dir).then((r) => dbg('fired', r)).catch(() => {}); },
      pageSize: () => ({ w: window.innerWidth || 800, h: window.innerHeight || 600 }),
      debug: dbg,
    });
    // Passive: never blocks scrolling. Decisions are deferred to the next task (see createWheelPipeline).
    window.addEventListener('wheel', (e) => pipe.handle(e, performance.now()), { passive: true });
    window.addEventListener('blur', () => pipe.cancel());
    ipcRenderer.on('jiv:gestures', (_e, c) => { if (!(c && c.swipe && c.swipe.allowed)) pipe.cancel(); }); // checkbox turned off: drop a pending swipe now
  }

})();

// ---------- v0.14 Privacy Shield in pages: cosmetic hiding + fingerprinting protection ----------
// Isolated world. Cosmetic CSS is fetched from main (filter lists stay in the main process) and applied as a <style>.
// Fingerprinting protection is injected into the page's main world before page scripts run.
(() => {
  if (IS_CHALLENGE_FRAME) return;
  if (!/^https?:$/.test(location.protocol)) return;
  const { contextBridge: cb, webFrame } = require('electron');
  let FPS = null;
  try { FPS = require('../shared/fingerprintShield').jivFingerprintShield; } catch { FPS = null; }
  let cfg = null;
  const shieldedDocs = new WeakSet();

  const injectFingerprint = (c) => {
    if (!FPS || !c || !c.fingerprint) return;
    const o = { seed: c.seed, level: c.fingerprintLevel, mark: c.mark, evt: c.evt };
    try {
      if (cb && typeof cb.executeInMainWorld === 'function') cb.executeInMainWorld({ func: FPS, args: [o] });
      else webFrame.executeJavaScript(`(${FPS.toString()})(${JSON.stringify(o)})`);
    } catch { /* never break the page */ }
  };
  let styleEl = null;
  const applyCss = (css) => {
    const root = document.documentElement;
    if (!root) { document.addEventListener('readystatechange', () => applyCss(css), { once: true }); return; }
    if (!css) { if (styleEl) { styleEl.remove(); styleEl = null; } return; }
    if (!styleEl) { styleEl = document.createElement('style'); styleEl.setAttribute('data-jiv-shield', '1'); }
    styleEl.textContent = css;
    if (!styleEl.isConnected) (document.head || root).appendChild(styleEl);
    void shieldedDocs;
  };
  const refresh = async (sync) => {
    try {
      cfg = sync ? ipcRenderer.sendSync('shield:frameConfig') : await ipcRenderer.invoke('shield:frameConfig');
    } catch { cfg = null; }
    if (!cfg) return;
    injectFingerprint(cfg);
    if (cfg.cosmetic) {
      try { applyCss(sync ? ipcRenderer.sendSync('shield:cosmetic', { url: location.href }) : await ipcRenderer.invoke('shield:cosmetic', { url: location.href })); } catch { /* */ }
    } else applyCss('');
  };
  refresh(true).then(() => { // synchronous at document start, so the main-world patches land before page scripts
    if (cfg && cfg.evt) document.addEventListener(cfg.evt, (e) => { try { ipcRenderer.send('shield:fpAttempt', String(e.detail || '').slice(0, 20)); } catch { /* */ } }, true);
  });
  ipcRenderer.on('jiv:shield', () => { refresh(false); });
})();

// ---------- v0.14 Sleeping tabs: report unsaved form input, playing media and scroll position ----------
(() => {
  if (IS_CHALLENGE_FRAME) return;
  if (window !== window.top) return;
  let dirty = false;
  const markDirty = (e) => {
    if (!e.isTrusted || dirty) return;
    const t = e.target;
    if (!t) return;
    const tag = (t.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || t.isContentEditable) { dirty = true; ipcRenderer.send('sleep:state', { dirtyForm: true }); }
  };
  window.addEventListener('input', markDirty, true);
  window.addEventListener('change', markDirty, true);
  let mediaPlaying = false;
  const checkMedia = () => {
    let playing = false;
    try { for (const m of document.querySelectorAll('video,audio')) if (!m.paused && !m.ended && m.readyState > 2) { playing = true; break; } } catch { /* */ }
    if (playing !== mediaPlaying) { mediaPlaying = playing; ipcRenderer.send('sleep:state', { mediaPlaying }); }
  };
  for (const ev of ['play', 'playing', 'pause', 'ended']) window.addEventListener(ev, () => setTimeout(checkMedia, 0), true);
  ipcRenderer.on('sleep:capture', (_e, token) => {
    let beforeUnload = false;
    try { beforeUnload = typeof window.onbeforeunload === 'function'; } catch { /* */ }
    ipcRenderer.send('sleep:captured', { token, x: window.scrollX || 0, y: window.scrollY || 0, dirtyForm: dirty, mediaPlaying, beforeUnload });
  });
  ipcRenderer.on('sleep:restoreScroll', (_e, pos) => {
    if (!pos) return;
    const go = () => { try { window.scrollTo(Number(pos.x) || 0, Number(pos.y) || 0); } catch { /* */ } };
    go();
    // pages that lay out late (images, lazy lists): try again a few times
    let n = 0; const t = setInterval(() => { go(); if (++n >= 6) clearInterval(t); }, 250);
  });
})();
