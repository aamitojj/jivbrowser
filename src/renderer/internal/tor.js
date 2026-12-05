'use strict';
/* jiv://tor — status of this window's Tor connection, New identity, circuit, first-run note. Text via textContent only. */
(() => {
  const { api, $, h, toast } = window.jiv;
  const DDG_ONION = 'https://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion';
  const params = new URLSearchParams(location.search);
  const next = (() => { const n = params.get('next') || ''; return /^https?:\/\//i.test(n) ? n : ''; })();
  let ready = false; let leftForNext = false;
  const show = (id, on) => $('#' + id).classList.toggle('hidden', !on);
  const msg = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  function paint(st) {
    if (!st) return;
    if (!st.tor) {
      $('#lead').textContent = 'This is a normal window – it never uses Tor.';
      $('#state').textContent = 'Open a Tor window (Ctrl+Alt+N) to browse through Tor.';
      show('openTor', true); show('bar', false); $('#goBtn').disabled = true; return;
    }
    const p = Math.max(0, Math.min(100, Number(st.progress) || 0));
    const bar = $('#bar'); bar.className = 'bar w' + Math.round(p / 10) * 10; bar.setAttribute('aria-valuenow', String(p));
    ready = st.state === 'ready';
    $('#state').textContent = ready ? 'Connected to Tor.' : st.state === 'error' ? 'Tor could not connect.' : st.state === 'stopped' ? 'Tor is stopped.' : `Connecting to Tor… ${p}%`;
    const bad = st.state === 'error';
    $('#phase').textContent = ready || bad ? '' : [st.summary, st.warning].filter(Boolean).join(' – ');
    show('error', bad); $('#error').textContent = bad ? `${st.summary || 'Tor stopped.'} Close this window and open a new Tor window to try again${st.bridges === 'none' ? ', or set up a bridge in Settings → Tor if Tor is blocked where you are' : ''}.` : '';
    $('#newid').disabled = !ready; $('#circuit').disabled = !ready; $('#goBtn').disabled = !ready;
    if (ready && next && !leftForNext) { leftForNext = true; location.assign(next); }
  }
  async function poll() { try { paint(await api('tor:status')); } catch (e) { $('#state').textContent = msg(e); } if (!ready) setTimeout(poll, 500); else setTimeout(poll, 4000); }

  $('#newid').addEventListener('click', () => api('tor:newIdentity').catch((e) => toast(msg(e))));
  $('#openTor').addEventListener('click', () => api('tor:open').catch((e) => toast(msg(e))));
  $('#circuit').addEventListener('click', async () => {
    try {
      const c = await api('tor:circuit'); const ol = $('#hops'); ol.textContent = '';
      const hops = (c && c.path) || [];
      if (!hops.length) { ol.append(h('li', { text: 'No circuit yet – open a site first.' })); }
      else hops.forEach((x, i) => ol.append(h('li', { text: `${i === 0 ? 'Guard' : i === hops.length - 1 ? 'Exit' : 'Middle'} relay ${x.name || ''}${x.country ? ' · ' + x.country.toUpperCase() : ''}` })));
      show('hops', true);
    } catch (e) { toast(msg(e)); }
  });
  $('#go').addEventListener('submit', (e) => {
    e.preventDefault(); if (!ready) return;
    const v = $('#url').value.trim(); if (!v) return;
    let url;
    if (/^https?:\/\//i.test(v)) url = v;
    else if (/^[^\s/?#]+\.[a-z0-9-]{2,}([/?#:].*)?$/i.test(v)) url = (/\.onion([/?#:]|$)/i.test(v) ? 'http://' : 'https://') + v;
    else url = `${DDG_ONION}/?q=${encodeURIComponent(v)}`;
    location.assign(url);
  });
  $('#check').addEventListener('click', (e) => { e.preventDefault(); if (ready) location.assign('https://check.torproject.org/'); });
  api('tor:config').then((c) => { if (c && c.firstRunSeen) show('note', false); }).catch(() => {});
  $('#gotIt').addEventListener('click', () => { api('tor:setConfig', { firstRunSeen: true }).catch(() => {}); show('note', false); });
  if (params.get('newid')) toast('New identity – new circuits, site data cleared.');
  poll();
})();
