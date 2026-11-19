'use strict';
/* Jiv Trade – "Connect Zerodha" card (v0.7.1). Same card in: Dashboard banner → modal, the 🔑 header pill, Trading → Settings.
   Keys go renderer → main only (trd:saveKeys); main answers with a masked status – the secret/token never come back. */
(function () {
  const { h, toast, openModal, closeModal } = window.J;
  const PILL = { none: ['🔑 Connect Zerodha', 'bad'], keys: ['🔑 Log in to Kite', 'bad'], expired: ['🔑 Kite session expired', 'bad'], connected: ['Connected ✓', 'ok'] };
  function copy(text, btn) {
    const done = () => { const o = btn.textContent; btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = o; }, 1500); };
    const fb = () => { const ta = h('textarea', { style: 'position:fixed;left:-9999px' }); ta.value = text; document.body.append(ta); ta.select(); try { document.execCommand('copy'); } catch { /* ignore */ } ta.remove(); done(); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fb); else fb();
  }
  /** Returns a node that draws (and re-draws) itself. opts.onChange(status) is called after every action.
   *  v0.11 QA fix: the inputs are built ONCE and never re-created – a redraw only updates labels/buttons/status, so typing is
   *  never lost, never moved to another field, focus is never stolen, and a failed Save keeps what you typed (error shown below). */
  function connectCard(opts = {}) {
    const box = h('div', { class: 'card kite-card', id: opts.id || 'kiteCard' });
    const key = h('input', { type: 'password', class: 'kc-key', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', placeholder: 'API key', style: 'width:220px' });
    const sec = h('input', { type: 'password', class: 'kc-secret', autocomplete: 'new-password', spellcheck: 'false', autocapitalize: 'off', placeholder: 'API secret', style: 'width:240px' });
    const show = h('button', { class: 'kc-show', type: 'button', title: 'Show/hide what you typed (check it before saving)', onclick: () => mask(sec.type !== 'password') }, 'Show');
    const mask = (on) => { key.type = sec.type = on ? 'password' : 'text'; show.textContent = on ? 'Show' : 'Hide'; };
    const ip = h('input', { readonly: true, class: 'kc-ip', placeholder: 'click "Get my public IP"', style: 'width:180px' });
    const ipCopy = h('button', { disabled: true, onclick: () => copy(ip.value, ipCopy) }, 'Copy');
    const redir = h('input', { readonly: true, class: 'kc-redir', style: 'width:270px' });
    const redirCopy = h('button', { onclick: () => copy(redir.value, redirCopy) }, 'Copy');
    const pillEl = h('span', { class: 'pill bad' }, '…'); const status = h('div', { class: 'kc-status mut' }, 'Reading Kite status…');
    const guide = h('ol', { class: 'kc-guide' }); const res = h('div', { class: 'kc-res mut' }); res.hidden = true;
    const foot = h('div', { class: 'mut kc-foot', style: 'font-size:11px;margin-top:6px' });
    const say = (msg, kind) => { res.hidden = !msg; res.className = 'kc-res ' + (kind === 'bad' ? 'kc-bad' : kind === 'ok' ? 'kc-ok' : 'mut'); res.textContent = msg || ''; };
    let busy = false;
    const act = async (fn, busyText) => {
      if (busy) return; busy = true; say(busyText, 'mut');
      try { await fn(); } catch (e) { say(window.J.errText(e), 'bad'); await draw(); } // keep the typed values on failure
      finally { busy = false; } if (opts.onChange) opts.onChange();
    };
    const B = {
      save: h('button', { class: 'pri kc-save', onclick: () => act(async () => {
        const apiKey = key.value.trim(); const apiSecret = sec.value.trim();
        await window.J.T.invoke('saveKeys', { apiKey, apiSecret: apiSecret || '__keep__' });
        key.value = ''; sec.value = ''; mask(true);
        await draw('Keys saved (encrypted on this PC). Next: "Connect / Login with Kite".', 'ok');
      }, 'Saving…') }, 'Save keys'),
      login: h('button', { class: 'kc-login', onclick: () => act(async () => { const s2 = await window.J.T.invoke('login', {}); await draw(`Logged in${s2 && s2.userName ? ' as ' + s2.userName : ''}.`, 'ok'); }, 'A Kite login window is open – log in there…') }, 'Connect / Login with Kite'),
      test: h('button', { class: 'kc-test', onclick: () => act(async () => { const r = await window.J.T.invoke('kiteTest'); await (r.ok ? draw(`✓ Kite works: ${r.userName || r.userId}${r.userId ? ' (' + r.userId + ')' : ''} · available margin ${r.available != null ? window.J.inr(r.available) : '–'}`, 'ok') : draw(r.error, 'bad')); }, 'Testing…') }, 'Test connection'),
      logout: h('button', { class: 'kc-logout', title: 'Log out of Kite (keys stay saved)', onclick: () => act(async () => { await window.J.T.invoke('logout', {}); await draw('Disconnected. Keys are still saved.', 'ok'); }, 'Disconnecting…') }, 'Disconnect'),
      clear: h('button', { class: 'danger', onclick: () => { if (confirm('Delete the Kite API key, secret and session from this PC?')) act(async () => { await window.J.T.invoke('clearKeys', {}); key.value = ''; sec.value = ''; await draw('Keys removed from this PC.', 'ok'); }, 'Removing…'); } }, 'Remove keys'),
    };
    box.append(
      h('div', { class: 'row' }, h('b', { style: 'font-size:14px;color:var(--strong)' }, 'Zerodha (Kite Connect)'), pillEl, h('span', { class: 'grow' }), h('a', { href: '#', onclick: (e) => { e.preventDefault(); window.J.T.invoke('openKiteDev'); } }, 'developers.kite.trade ↗')),
      status, opts.compact ? null : guide,
      h('div', { class: 'row' }, h('label', {}, 'API key', key), h('label', {}, 'API secret', sec), show),
      h('div', { class: 'row' }, h('label', {}, 'Redirect URL', redir), redirCopy, h('span', { class: 'mut' }, 'set this in your Kite app')),
      h('div', { class: 'row' }, h('label', {}, 'Your public IP', ip), h('button', { onclick: async () => { ip.value = 'checking…'; try { const r = await window.J.T.invoke('publicIp'); ip.value = r.ip; ipCopy.disabled = false; } catch (e) { ip.value = ''; toast(window.J.errText(e), 'err'); } } }, 'Get my public IP'), ipCopy, h('span', { class: 'mut' }, 'register this as your static IP in the Kite developer console')),
      h('div', { class: 'row', style: 'margin-top:4px' }, B.save, B.login, B.test, B.logout, h('span', { class: 'grow' }), B.clear),
      res, foot);
    let seq = 0;
    async function draw(msg, kind) {
      const my = ++seq; let st;
      try { st = await window.J.T.invoke('connStatus'); } catch (e) { if (my === seq) { status.className = 'kc-status dn'; status.textContent = 'Could not read the Kite status: ' + window.J.errText(e); } return; }
      if (my !== seq) return; // a newer redraw owns the card
      const [pl, pc] = PILL[st.state] || PILL.none; pillEl.className = 'pill ' + pc; pillEl.dataset.state = st.state; pillEl.textContent = pl;
      status.className = 'kc-status ' + (st.state === 'connected' ? 'up' : st.state === 'expired' ? 'dn' : 'mut'); status.textContent = st.text || '';
      guide.replaceChildren(...(st.guide || []).map((g) => h('li', {}, g)));
      key.placeholder = st.apiKeyHint ? `saved: ${st.apiKeyHint} (blank = keep)` : 'API key';
      sec.placeholder = st.hasSecret ? '•••••• saved (blank = keep)' : 'API secret';
      if (redir.value !== st.redirectUrl) redir.value = st.redirectUrl || '';
      B.login.disabled = !st.hasKeys; B.login.textContent = st.loggedIn ? 'Re-login with Kite' : 'Connect / Login with Kite';
      B.test.disabled = !st.hasKeys; B.logout.disabled = !st.loggedIn; B.clear.disabled = !st.hasKeys;
      foot.textContent = secretNote(st);
      if (msg !== undefined) say(msg, kind);
    }
    draw();
    return box;
  }
  /** Platform-accurate storage note (main decides: Windows DPAPI / macOS Keychain / Linux libsecret / weaker fallback). */
  function secretNote(st) {
    const where = (st.secretStore && st.secretStore.label) || 'the OS key store (Electron safeStorage)';
    return `Your secret and the daily access token are encrypted with ${where}, never shown again, never logged and never sent to any AI. All Kite calls run in Jiv's main process. Until you connect, Jiv Trade shows no prices or account data and stays in PAPER mode.${st.mock ? ' (Local MOCK Kite is active – QA build only.)' : ''}`;
  }
  function openConnect() { openModal(h('div', { class: 'modal', style: 'width:820px;max-width:96vw' }, h('h3', { class: 'row' }, '🔑 Connect Zerodha', h('span', { class: 'grow' }), h('button', { onclick: closeModal }, 'Close')), connectCard({ id: 'kiteModalCard', onChange: () => window.J.refresh() }))); }
  function banner(session) {
    if (!session || session.state === 'connected') return null;
    const txt = { none: 'Not connected. Jiv Trade shows no sample prices: add your Zerodha Kite Connect API key and log in to see your account and live prices. You stay in PAPER mode until you choose LIVE yourself.', keys: 'Your Kite keys are saved – log in with Kite to connect today\'s session.', expired: 'Your Kite session has expired (Kite logins end daily at ~06:00 IST). Log in again to reconnect.' }[session.state];
    return h('div', { class: 'kc-banner', id: 'kiteBanner', 'data-state': session.state }, h('div', { class: 'kc-banner-t' }, h('b', {}, '🔑 Connect Zerodha'), h('span', {}, txt)), h('button', { class: 'pri', id: 'kiteBannerBtn', onclick: openConnect }, session.state === 'none' ? 'Connect Zerodha' : 'Log in to Kite'));
  }
  function pill(session) { const [t, c] = PILL[(session && session.state) || 'none'] || PILL.none; return { text: t, cls: c }; }
  Object.assign(window.J, { connectCard, openConnect, kiteBanner: banner, kitePill: pill, kiteSecretNote: secretNote });
})();
