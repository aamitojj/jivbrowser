'use strict';
/* jiv://search — Jiv Search page. Search + local extractive summary (main process); no AI. All page text is
   untrusted and is inserted with textContent only; links are http(s) only and open through main. */
(() => {
  const { api, $, h } = window.jiv; const V = window.JivSearchView;
  const q0 = new URLSearchParams(location.search).get('q') || '';
  const show = (id, on) => $('#' + id).classList.toggle('hidden', !on);
  const setStatus = (t, busy) => { const s = $('#status'); s.textContent = t || ''; s.classList.toggle('busy', !!busy); };
  let sources = [];

  function open(url, e) { const u = V.safeHref(url); if (!u) return; api('jivsearch:open', { url: u, newTab: !!(e && (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1)) }).catch(() => {}); }
  function link(url, text, cls) {
    const u = V.safeHref(url);
    const a = h('a', { href: u || '#', class: cls || '', text, rel: 'noreferrer' });
    a.addEventListener('click', (e) => { e.preventDefault(); open(u, e); });
    a.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); open(u, e); } });
    return a;
  }
  function cite(n) {
    const s = sources.find((x) => x.n === n);
    const a = link(s && s.url, `[${n}]`, 'cite'); a.title = s ? `${s.title} – ${s.domain}` : '';
    a.setAttribute('aria-label', `Source ${n}${s ? ': ' + s.title : ''}`);
    a.addEventListener('focus', () => { const li = document.getElementById('src-' + n); if (li) li.classList.add('flash'); });
    a.addEventListener('blur', () => { const li = document.getElementById('src-' + n); if (li) li.classList.remove('flash'); });
    return a;
  }
  const rich = (tag, item) => h(tag, {}, V.parts(item, sources).map((p) => (p.cite ? cite(p.cite) : p.text + ' ')));
  const search = (q) => { location.href = V.pageUrl(q); };

  function renderResults(results) {
    const box = $('#results'); box.textContent = '';
    for (const r of results || []) box.append(h('div', { class: 'res' }, link(r.url, r.title, 't'), h('span', { class: 'dom', text: r.domain }), r.snippet ? h('div', { class: 'snip', text: r.snippet }) : null));
    show('resultsCard', (results || []).length > 0);
  }
  function render(r) {
    sources = r.sources || [];
    if (r.instant && r.instant.text) { const p = $('#instant'); p.textContent = ''; p.append(r.instant.text + ' '); if (r.instant.cite) p.append(cite(r.instant.cite)); show('instantCard', true); }
    $('#summary').textContent = '';
    for (const it of r.summary || []) $('#summary').append(rich('p', it));
    if (r.note && !(r.summary || []).length) $('#summary').append(h('p', { class: 'sub', text: r.note }));
    $('#keyPoints').textContent = '';
    for (const it of r.keyPoints || []) $('#keyPoints').append(rich('li', it));
    show('kpH', (r.keyPoints || []).length > 0);
    show('summaryCard', (r.summary || []).length > 0 || !!r.note);
    const ol = $('#sources'); ol.textContent = '';
    for (const s of sources) ol.append(h('li', { id: 'src-' + s.n }, h('span', { class: 'num', text: `[${s.n}]` }), h('div', { class: 'grow' }, link(s.url, s.title), h('span', { class: 'dom', text: s.domain }), s.note ? h('div', { class: 'sub', text: s.note }) : null)));
    show('sourcesCard', sources.length > 0);
    const fu = $('#followUps'); fu.textContent = '';
    for (const f of r.followUps || []) fu.append(h('button', { type: 'button', text: f, onclick: () => search(f) }));
    show('followCard', (r.followUps || []).length > 0);
    renderResults(r.results);
    if (!r.ok) {
      const e = $('#error'); e.textContent = ''; e.append(h('div', { text: r.message }));
      if (r.tried && r.tried.length) e.append(h('div', { class: 'sub', text: 'Tried: ' + r.tried.map((t) => `${t.source}${t.note ? ' (' + t.note + ')' : ''}`).join(', ') }));
      const acts = h('div', { class: 'chips' });
      if (r.engineUrl) acts.append(h('button', { type: 'button', class: 'primary', text: 'Search in your normal search engine', onclick: (ev) => open(r.engineUrl, ev) }));
      acts.append(h('button', { type: 'button', text: 'Try again', onclick: () => run(r.query, true) }));
      e.append(acts); show('error', true);
    }
  }
  async function run(q, refresh) {
    ['error', 'instantCard', 'summaryCard', 'sourcesCard', 'followCard', 'resultsCard', 'recentCard', 'intro'].forEach((id) => show(id, false));
    setStatus('Searching…', true);
    let job;
    try { job = await api('jivsearch:start', { q, refresh: !!refresh }); } catch (e) { setStatus(''); $('#error').textContent = String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); show('error', true); return; }
    for (;;) {
      const p = await api('jivsearch:poll', job.id).catch((e) => ({ done: true, error: { message: String(e && e.message || e) } }));
      setStatus(V.statusText(p), !p.done);
      if (!p.done && p.results && !$('#results').childElementCount) renderResults(p.results);
      if (p.done) { if (p.result) render(p.result); else if (p.error) { $('#error').textContent = p.error.message; show('error', true); } return; }
      await new Promise((res) => setTimeout(res, 150));
    }
  }
  $('#form').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#q').value.trim(); if (v) search(v); });
  $('#q').value = q0;
  if (q0) { document.title = `${q0} – Jiv Search`; run(q0); } else {
    show('intro', true); $('#q').focus();
    api('jivsearch:history').then((list) => { const box = $('#recent'); for (const x of list || []) box.append(h('button', { type: 'button', text: x.q, onclick: () => search(x.q) })); show('recentCard', (list || []).length > 0); }).catch(() => {});
  }
})();
