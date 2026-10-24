'use strict';
(() => {
/* Shared helpers for jiv:// pages. Everything is built with createElement/textContent (no innerHTML of data). */
const api = (ch, args) => window.jivInternal.invoke(ch, args);
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
let toastTimer = null;
function toast(msg) {
  let t = $('.toast'); if (!t) { t = h('div', { class: 'toast', role: 'status' }); document.body.append(t); }
  t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 3200);
}
async function safe(p, okMsg) { try { const r = await p; if (okMsg) toast(okMsg); return r; } catch (e) { toast(String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); return undefined; } }
function fmtBytes(n) { n = Number(n) || 0; if (n < 1024) return n + ' B'; const u = ['KB', 'MB', 'GB', 'TB']; let i = -1; do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1); return n.toFixed(n < 10 ? 1 : 0) + ' ' + u[i]; }
function fmtTime(ts) { return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
function fmtDay(ts) {
  const d = new Date(ts); const today = new Date(); const y = new Date(Date.now() - 86400e3);
  const same = (a, b) => a.toDateString() === b.toDateString();
  const s = d.toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  return same(d, today) ? 'Today - ' + s : same(d, y) ? 'Yesterday - ' + s : s;
}
function hostOf(u) { try { return new URL(u).hostname; } catch { return ''; } }
function favicon(url) {
  const i = h('span', { class: 'fav' });
  i.textContent = ''; const host = hostOf(url);
  if (host) { const letter = host.replace(/^www\./, '')[0] || '?'; i.textContent = letter.toUpperCase(); i.classList.add('letter'); }
  return i;
}
function switchEl(checked, onchange, label) { const s = h('input', { type: 'checkbox', class: 'switch', 'aria-label': label || '' }); s.checked = !!checked; s.addEventListener('change', () => onchange(s.checked, s)); return s; }
function dialog(title, fields, okText = 'Save') {
  return new Promise((resolve) => {
    const inputs = {};
    const body = fields.map((f) => {
      let inp;
      if (f.options) { inp = h('select', {}, f.options.map((o) => h('option', { value: o.value, text: o.label }))); inp.value = f.value || f.options[0].value; } else { inp = h('input', { type: 'text', value: f.value || '', placeholder: f.placeholder || '' }); }
      inputs[f.name] = inp;
      return h('label', { class: 'field' }, h('span', { class: 'sub', text: f.label }), inp);
    });
    const close = (v) => { back.remove(); resolve(v); };
    const ok = h('button', { class: 'primary', text: okText, onclick: () => { const out = {}; for (const [k, i] of Object.entries(inputs)) out[k] = i.value; close(out); } });
    const back = h('div', { class: 'dlg-back', onclick: (e) => { if (e.target === back) close(null); } },
      h('div', { class: 'dlg', role: 'dialog', 'aria-label': title }, h('h3', { text: title }), body, h('div', { class: 'actions' }, h('button', { text: 'Cancel', onclick: () => close(null) }), ok)));
    back.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null); if (e.key === 'Enter' && e.target.tagName === 'INPUT') ok.click(); });
    document.body.append(back);
    const first = back.querySelector('input,select'); if (first) first.focus();
  });
}
function confirmDlg(title, text, okText = 'OK') {
  return new Promise((resolve) => {
    const close = (v) => { back.remove(); resolve(v); };
    const back = h('div', { class: 'dlg-back' }, h('div', { class: 'dlg', role: 'dialog' }, h('h3', { text: title }), h('div', { text }), h('div', { class: 'actions' }, h('button', { text: 'Cancel', onclick: () => close(false) }), h('button', { class: 'primary', text: okText, onclick: () => close(true) }))));
    document.body.append(back);
  });
}
const events = {};
if (window.jivInternal) window.jivInternal.on((m) => { for (const cb of events[m.ch] || []) cb(m.data); });
function onEvent(ch, cb) { (events[ch] = events[ch] || []).push(cb); }
window.jiv = { api, $, $$, h, toast, safe, fmtBytes, fmtTime, fmtDay, hostOf, favicon, switchEl, dialog, confirmDlg, onEvent };
})();
