'use strict';
/* Jiv Trade – "Connect Zerodha" card (v0.7.1). Same card in: Dashboard banner → modal, the 🔑 header pill, Trading → Settings.
   Keys go renderer → main only (trd:saveKeys); main answers with a masked status – the secret/token never come back. */
(function () {
  const { h, call, toast, openModal, closeModal } = window.J;
  const PILL = { none: ['🔑 Connect Zerodha', 'bad'], keys: ['🔑 Log in to Kite', 'bad'], expired: ['🔑 Kite session expired', 'bad'], connected: ['Connected ✓', 'ok'] };
  function copy(text, btn) {
    const done = () => { const o = btn.textContent; btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = o; }, 1500); };
    const fb = () => { const ta = h('textarea', { style: 'position:fixed;left:-9999px' }); ta.value = text; document.body.append(ta); ta.select(); try { document.execCommand('copy'); } catch { /* ignore */ } ta.remove(); done(); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fb); else fb();
  }
  /** Returns a node that draws (and re-draws) itself. opts.onChange(status) is called after every action. */
  function connectCard(opts = {}) {
    const box = h('div', { class: 'card kite-card', id: opts.id || 'kiteCard' });
    const draw = async (msg, kind) => {
      let st; try { st = await window.J.T.invoke('connStatus'); } catch (e) { box.replaceChildren(h('div', { class: 'dn' }, 'Could not read the Kite status: ' + window.J.errText(e))); return; }
      const key = h('input', { type: 'password', class: 'kc-key', autocomplete: 'off', spellcheck: 'false', placeholder: st.apiKeyHint ? `saved: ${st.apiKeyHint} (blank = keep)` : 'API key', style: 'width:220px' });
      const sec = h('input', { type: 'password', class: 'kc-secret', autocomplete: 'off', spellcheck: 'false', placeholder: st.hasSecret ? '•••••• saved (blank = keep)' : 'API secret', style: 'width:240px' });
      const ip = h('input', { readonly: true, class: 'kc-ip', placeholder: 'click "Get my public IP"', style: 'width:180px' });
      const ipCopy = h('button', { disabled: true, onclick: () => copy(ip.value, ipCopy) }, 'Copy');
      const res = h('div', { class: 'kc-res ' + (kind === 'bad' ? 'kc-bad' : kind === 'ok' ? 'kc-ok' : 'mut') }, msg || ''); if (!msg) res.hidden = true;
      const act = async (fn, busy) => { res.hidden = false; res.className = 'kc-res mut'; res.textContent = busy; try { await fn(); } catch (e) { await draw(window.J.errText(e), 'bad'); } if (opts.onChange) opts.onChange(); };
      const [pl, pc] = PILL[st.state] || PILL.none; const redirCopy = h('button', { onclick: () => copy(st.redirectUrl, redirCopy) }, 'Copy');
      box.replaceChildren(
        h('div', { class: 'row' }, h('b', { style: 'font-size:14px;color:var(--strong)' }, 'Zerodha (Kite Connect)'), h('span', { class: 'pill ' + pc, 'data-state': st.state }, pl), h('span', { class: 'grow' }), h('a', { href: '#', onclick: (e) => { e.preventDefault(); window.J.T.invoke('openKiteDev'); } }, 'developers.kite.trade ↗')),
        h('div', { class: 'kc-status ' + (st.state === 'connected' ? 'up' : st.state === 'expired' ? 'dn' : 'mut') }, st.text),
        opts.compact ? null : h('ol', { class: 'kc-guide' }, (st.guide || []).map((g) => h('li', {}, g))),
        h('div', { class: 'row' }, h('label', {}, 'API key', key), h('label', {}, 'API secret', sec)),
        h('div', { class: 'row' }, h('label', {}, 'Redirect URL', h('input', { readonly: true, value: st.redirectUrl, style: 'width:270px' })), redirCopy, h('span', { class: 'mut' }, 'set this in your Kite app')),
        h('div', { class: 'row' }, h('label', {}, 'Your public IP', ip), h('button', { onclick: async () => { ip.value = 'checking…'; try { const r = await window.J.T.invoke('publicIp'); ip.value = r.ip; ipCopy.disabled = false; } catch (e) { ip.value = ''; toast(window.J.errText(e), 'err'); } } }, 'Get my public IP'), ipCopy, h('span', { class: 'mut' }, 'register this as your static IP in the Kite developer console')),
        h('div', { class: 'row', style: 'margin-top:4px' },
          h('button', { class: 'pri kc-save', onclick: () => act(async () => { await call('saveKeys', { apiKey: key.value.trim(), apiSecret: sec.value.trim() || '__keep__' }); await draw('Keys saved (encrypted on this PC). Next: "Connect / Login with Kite".', 'ok'); }, 'Saving…') }, 'Save keys'),
          h('button', { class: 'kc-login', disabled: !st.hasKeys, onclick: () => act(async () => { const s2 = await call('login', {}); await draw(`Logged in${s2 && s2.userName ? ' as ' + s2.userName : ''}.`, 'ok'); }, 'A Kite login window is open – log in there…') }, st.loggedIn ? 'Re-login with Kite' : 'Connect / Login with Kite'),
          h('button', { class: 'kc-test', disabled: !st.hasKeys, onclick: () => act(async () => { const r = await window.J.T.invoke('kiteTest'); await (r.ok ? draw(`✓ Kite works: ${r.userName || r.userId}${r.userId ? ' (' + r.userId + ')' : ''} · available margin ${r.available != null ? window.J.inr(r.available) : '–'}`, 'ok') : draw(r.error, 'bad')); }, 'Testing…') }, 'Test connection'),
          h('button', { class: 'kc-logout', disabled: !st.loggedIn, title: 'Log out of Kite (keys stay saved)', onclick: () => act(async () => { await call('logout', {}); await draw('Disconnected. Keys are still saved.', 'ok'); }, 'Disconnecting…') }, 'Disconnect'),
          h('span', { class: 'grow' }),
          h('button', { class: 'danger', disabled: !st.hasKeys, onclick: () => { if (confirm('Delete the Kite API key, secret and session from this PC?')) act(async () => { await call('clearKeys', {}); await draw('Keys removed from this PC.', 'ok'); }, 'Removing…'); } }, 'Remove keys')),
        res,
        h('div', { class: 'mut', style: 'font-size:11px;margin-top:6px' }, 'Secret and access token are encrypted with Windows DPAPI (Electron safeStorage), never shown again, never logged and never sent to any AI. All Kite calls run in the main process. Without keys Jiv Trade runs on demo data in PAPER mode.'));
    };
    draw();
    return box;
  }
  function openConnect() { openModal(h('div', { class: 'modal', style: 'width:820px;max-width:96vw' }, h('h3', { class: 'row' }, '🔑 Connect Zerodha', h('span', { class: 'grow' }), h('button', { onclick: closeModal }, 'Close')), connectCard({ id: 'kiteModalCard', onChange: () => window.J.refresh() }))); }
  function banner(session) {
    if (!session || session.state === 'connected') return null;
    const txt = { none: 'Not connected. Jiv Trade shows no sample prices: add your Zerodha Kite Connect API key and log in to see your account and live prices. You stay in PAPER mode until you choose LIVE yourself.', keys: 'Your Kite keys are saved – log in with Kite to connect today\'s session.', expired: 'Your Kite session has expired (Kite logins end daily at ~06:00 IST). Log in again to reconnect.' }[session.state];
    return h('div', { class: 'kc-banner', id: 'kiteBanner' }, h('div', { class: 'kc-banner-t' }, h('b', {}, '🔑 Connect Zerodha'), h('span', {}, txt)), h('button', { class: 'pri', id: 'kiteBannerBtn', onclick: openConnect }, session.state === 'none' ? 'Connect Zerodha' : 'Log in to Kite'));
  }
  function pill(session) { const [t, c] = PILL[(session && session.state) || 'none'] || PILL.none; return { text: t, cls: c }; }
  Object.assign(window.J, { connectCard, openConnect, kiteBanner: banner, kitePill: pill });
})();
