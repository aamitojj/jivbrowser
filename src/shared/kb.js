'use strict';
/** Bundled visa knowledge base: lookup, retrieval and compact prompt context. */
const fs = require('fs');
const path = require('path');
const { hostOf } = require('./safety');

const GUIDE_COUNTRIES = {
  US: ['United States'], UK: ['United Kingdom'], Canada: ['Canada'], Australia: ['Australia'],
  Schengen: ['France', 'Germany'], Japan: ['Japan'], China: ['China'], India: ['India'],
  UAE: ['United Arab Emirates'], Thailand: ['Thailand'],
};
// Extra hostnames of the real application systems (in addition to officialDomains from the guides)
const GUIDE_HOSTS = {
  US: ['ceac.state.gov', 'esta.cbp.dhs.gov', 'travel.state.gov'],
  UK: ['visas-immigration.service.gov.uk', 'apply-to-visit-or-stay-in-the-uk.homeoffice.gov.uk', 'gov.uk'],
  Canada: ['canada.ca', 'onlineservices-servicesenligne.cic.gc.ca', 'ircc.canada.ca', 'cic.gc.ca'],
  Australia: ['immi.homeaffairs.gov.au', 'online.immi.gov.au'],
  Schengen: ['france-visas.gouv.fr', 'videx.diplo.de', 'auswaertiges-amt.de', 'home-affairs.ec.europa.eu'],
  Japan: ['evisa.mofa.go.jp', 'mofa.go.jp'],
  China: ['cova.mfa.gov.cn', 'consular.mfa.gov.cn', 'visaforchina.cn'],
  India: ['indianvisaonline.gov.in'],
  UAE: ['smartservices.icp.gov.ae', 'gdrfad.gov.ae', 'u.ae'],
  Thailand: ['thaievisa.go.th', 'tdac.immigration.go.th'],
};
const ALIASES = {
  US: /\b(us|usa|u\.s\.|united states|america|ds-?160|esta|b-?1|b-?2)\b/i,
  UK: /\b(uk|united kingdom|britain|england|gov\.uk|standard visitor)\b/i,
  Canada: /\b(canada|ircc|trv|eta canada|imm ?5257)\b/i,
  Australia: /\b(australia|immiaccount|subclass 600|visitor visa 600)\b/i,
  Schengen: /\b(schengen|france-visas|videx|france|germany|europe|eu)\b/i,
  Japan: /\b(japan|evisa japan)\b/i,
  China: /\b(china|cova|prc)\b/i,
  India: /\b(india|indian e-?visa)\b/i,
  UAE: /\b(uae|dubai|abu dhabi|emirates)\b/i,
  Thailand: /\b(thailand|thai|tdac)\b/i,
};

class KnowledgeBase {
  constructor(data) {
    this.data = data;
    this.guides = new Map((data.formGuides || []).map((g) => [g.key, g]));
  }

  static load(file) {
    const p = file || path.join(__dirname, '..', '..', 'kb', 'knowledge.json');
    return new KnowledgeBase(JSON.parse(fs.readFileSync(p, 'utf8')));
  }

  stats() {
    return { countries: this.data.countries.length, documents: this.data.documents.length, guides: this.guides.size, builtAt: this.data.builtAt };
  }

  /** Which guide applies to this page/user text? Uses hostname first, then keywords. */
  guessGuide({ url, title, text } = {}) {
    const h = hostOf(url || '');
    if (h) {
      for (const [key, hosts] of Object.entries(GUIDE_HOSTS)) {
        const all = hosts.concat((this.guides.get(key) || {}).officialDomains || []).map((d) => d.replace(/^www\./, ''));
        if (all.some((d) => h === d || h.endsWith('.' + d))) return key;
      }
    }
    const t = `${title || ''} ${text || ''}`;
    for (const [key, re] of Object.entries(ALIASES)) if (re.test(t)) return key;
    return null;
  }

  guideKeyForCountry(country) {
    if (!country) return null;
    for (const [k, names] of Object.entries(GUIDE_COUNTRIES)) if (names.some((n) => n.toLowerCase() === String(country).toLowerCase())) return k;
    for (const [k, re] of Object.entries(ALIASES)) if (re.test(country)) return k;
    return null;
  }

  country(name) {
    const n = String(name || '').toLowerCase();
    return this.data.countries.find((c) => c.Country.toLowerCase() === n) || null;
  }

  documentsFor(name) {
    const n = String(name || '').toLowerCase();
    return this.data.documents.filter((d) => d.Country.toLowerCase() === n);
  }

  /** Official source URLs listed in a guide's "Sources" section. */
  officialSources(key) {
    const g = this.guides.get(key); if (!g) return [];
    const src = (g.sections.find((s) => /sources/i.test(s.heading)) || { items: [] }).items;
    return src.filter((s) => /^\[O\]/.test(s)).map((s) => ({ label: s.replace(/^\[O\]\s*/, '').replace(/:\s*https?:.*$/, ''), url: (/(https?:\/\/\S+)/.exec(s) || [])[1] })).filter((x) => x.url);
  }

  /** Compact text block for the model (bounded size). */
  contextForGuide(key, maxChars = 9000) {
    const g = this.guides.get(key);
    if (!g) return '';
    const lines = [`FORM GUIDE: ${g.title}`, ...g.meta];
    for (const [k, v] of Object.entries(g.overview || {})) lines.push(`- ${k}: ${v}`);
    lines.push('FIELDS (section | field | what to enter | format | tips):');
    for (const f of g.fields || []) lines.push(`- ${f.Section} | ${f.Field} | ${f['What to enter']} | ${f['Format / example'] || ''} | ${f['Tips / common mistakes'] || ''}`);
    for (const s of g.sections) if (/refusal|pitfall|scam/i.test(s.heading)) { lines.push(s.heading.toUpperCase()); s.items.forEach((i) => lines.push(`- ${i}`)); }
    for (const c of GUIDE_COUNTRIES[key] || []) {
      const row = this.country(c);
      if (row) lines.push(`COUNTRY TABLE (${c}): categories=${row['Main visa categories']}; e-visa=${row['e-Visa / ETA']}; VOA=${row['Visa on arrival']}; stay=${row['Typical max visitor stay']}; fees=${row['Fees (if stated)']}; official=${row['Official source URL']}; last checked ${row['Last checked']}`);
      for (const d of this.documentsFor(c).slice(0, 3)) lines.push(`DOCUMENTS (${c}, ${d['Visa category']}): ${d['Required documents'].replace(/\s*\n\s*/g, ' ')} | photo: ${d['Photo/format specs']}`);
    }
    return lines.join('\n').slice(0, maxChars);
  }

  /** Tiny keyword retrieval over every KB row. Returns top-k text snippets. */
  search(query, k = 6) {
    const STOP = new Set(['what', 'which', 'the', 'and', 'for', 'need', 'needs', 'do', 'does', 'how', 'can', 'are', 'you', 'your', 'with', 'from', 'about', 'this', 'that', 'there', 'please', 'tell', 'me', 'get', 'have']);
    const terms = String(query || '').toLowerCase().split(/[^a-z0-9\u00c0-\uffff]+/).filter((t) => (t.length > 2 || ['us', 'uk', 'eu'].includes(t)) && !STOP.has(t));
    const bigrams = terms.slice(1).map((t, i) => `${terms[i]} ${t}`);
    if (!terms.length) return [];
    const docs = [];
    for (const c of this.data.countries) docs.push({ kind: 'country', title: c.Country, text: `${c.Country} (${c.Region}): ${c['Main visa categories']}. e-Visa/ETA: ${c['e-Visa / ETA']}. Visa on arrival: ${c['Visa on arrival']}. Max stay: ${c['Typical max visitor stay']}. Fees: ${c['Fees (if stated)']}. Official: ${c['Official source URL']}. Last checked ${c['Last checked']}.` });
    for (const d of this.data.documents) docs.push({ kind: 'documents', title: `${d.Country} - ${d['Visa category']}`, text: `${d.Country} ${d['Visa category']}: ${d['Required documents']} ${d.Conditional} Photo: ${d['Photo/format specs']} Source: ${d.URL}` });
    for (const g of this.guides.values()) {
      for (const f of g.fields) docs.push({ kind: 'form-field', title: `${g.key} form: ${f.Field}`, text: `${g.title} | ${f.Section} | ${f.Field}: ${f['What to enter']} ${f['Format / example']} ${f['Tips / common mistakes']}` });
      for (const s of g.sections) if (s.items.length) docs.push({ kind: 'guide', title: `${g.key}: ${s.heading}`, text: `${g.title} - ${s.heading}: ${s.items.join(' ')}` });
    }
    try { // built-in US & Canada programmes (v0.3), from official sources
      const usca = require('./usca');
      for (const p of usca.PROGRAMS) docs.push({ kind: 'usca', title: `${p.country === 'United States' ? 'US United States' : p.country} - ${p.title}`, text: `${p.title}: ${typeof p.india === 'string' ? p.india : ''} Fee: ${p.fee || ''}. Steps: ${(p.steps || []).join(' ')} Official: ${p.url}`, url: p.url });
      for (const [name, items] of Object.entries(usca.CHECKLISTS || {})) if (Array.isArray(items)) docs.push({ kind: 'usca', title: `Documents checklist - ${name}`, text: `${name} documents checklist: ${items.map((i) => (typeof i === 'string' ? i : i.text)).join('; ')}` });
    } catch { /* optional */ }
    const scored = docs.map((d) => {
      const title = ` ${d.title.toLowerCase()} `; const text = ` ${d.text.toLowerCase()} `;
      let s = 0; for (const t of terms) { const w = t.length <= 2 ? ` ${t} ` : t; if (title.includes(w)) s += 3; if (text.includes(w)) s += 1; }
      for (const b of bigrams) { if (title.includes(b)) s += 4; else if (text.includes(b)) s += 2; }
      return { d, s };
    }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
    return scored.slice(0, k).map((x) => ({ ...x.d, text: x.d.text.slice(0, 1200), score: x.s }));
  }
}

module.exports = { KnowledgeBase, GUIDE_COUNTRIES, GUIDE_HOSTS };
