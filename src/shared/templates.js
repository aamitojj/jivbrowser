'use strict';
/**
 * Saved per-portal form templates: after the user reviews and fills a form, Jiv Browser remembers which
 * profile key went into which field on that page (field signature -> key). Values are NOT stored.
 * Next time the same portal page is planned, remembered mappings are applied first (no AI call needed).
 */
const { normalize } = require('./matcher');
const { KEYS } = require('./profileSchema');

function pageKey(url) {
  try {
    const u = new URL(url);
    const p = u.pathname.replace(/\/\d+(?=\/|$)/g, '/*').replace(/[0-9a-f]{16,}/gi, '*').replace(/\/+$/, '') || '/';
    return `${u.protocol}//${u.host}${p}`;
  } catch { return null; }
}

function fieldSig(f) {
  return [f.kind || '', normalize(f.name || ''), normalize(f.id || ''), normalize(f.label || '').slice(0, 80)].join('|');
}

/** templates: {[pageKey]: {updated, fields: {[sig]: key}}} */
function remember(templates, url, fields, items) {
  const k = pageKey(url); if (!k) return templates;
  const byFid = new Map(fields.map((f) => [f.fid, f]));
  const t = templates[k] || { fields: {} };
  for (const it of items) {
    const f = byFid.get(it.fid);
    if (f && it.profileKey && KEYS.includes(it.profileKey)) t.fields[fieldSig(f)] = it.profileKey;
  }
  t.updated = new Date().toISOString();
  templates[k] = t;
  const keys = Object.keys(templates);
  if (keys.length > 300) delete templates[keys.sort((a, b) => String(templates[a].updated).localeCompare(String(templates[b].updated)))[0]];
  return templates;
}

/** Returns [{fid, key}] for fields whose signature is remembered for this page. */
function lookup(templates, url, fields) {
  const t = templates[pageKey(url)];
  if (!t) return [];
  const out = [];
  for (const f of fields) { const key = t.fields[fieldSig(f)]; if (key) out.push({ fid: f.fid, key }); }
  return out;
}

module.exports = { pageKey, fieldSig, remember, lookup };
