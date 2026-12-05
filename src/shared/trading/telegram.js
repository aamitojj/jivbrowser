'use strict';
/**
 * Telegram alerts – OUTBOUND ONLY. Uses the user's own bot token (stored encrypted by the host with safeStorage).
 * Only `sendMessage` is ever called. There is deliberately no getUpdates / webhook / polling, so nothing typed in
 * Telegram can reach Jiv – orders can never be placed from Telegram. `handleInbound` exists only to make that explicit.
 */
const ALLOWED_METHODS = Object.freeze(['sendMessage']);
const TOKEN_RE = /^\d{5,12}:[A-Za-z0-9_-]{30,50}$/;
const CHAT_RE = /^(-?\d{3,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/;
const validToken = (t) => TOKEN_RE.test(String(t || '').trim());
const validChat = (c) => CHAT_RE.test(String(c || '').trim());
/** never print a token: 123456:ABC…xyz → 123456:••••xyz */
const mask = (t) => { const s = String(t || ''); const i = s.indexOf(':'); return i < 0 ? '••••' : `${s.slice(0, i)}:••••${s.slice(-3)}`; };
/** scrub a token out of any string (errors from fetch may include the URL) */
const scrub = (s, token) => { let x = String(s || ''); if (token) x = x.split(token).join(mask(token)); return x.replace(/bot\d{5,12}:[A-Za-z0-9_-]{30,50}/g, 'bot••••'); };
function buildRequest(token, chatId, text) {
  if (!validToken(token)) throw new Error('Invalid Telegram bot token');
  if (!validChat(chatId)) throw new Error('Invalid Telegram chat id');
  const body = { chat_id: String(chatId).trim(), text: String(text || '').slice(0, 3900), disable_web_page_preview: true };
  return { url: `https://api.telegram.org/bot${String(token).trim()}/sendMessage`, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}
function assertMethod(url) { const m = String(url).match(/\/bot[^/]+\/([A-Za-z]+)/); if (!m || !ALLOWED_METHODS.includes(m[1])) throw new Error('Telegram method not allowed: outbound sendMessage only'); return m[1]; }
/** fetchImpl(url, init) → Response-like. Returns {ok, error?}. Never throws the token. */
async function send({ token, chatId, text, fetchImpl }) {
  let req; try { req = buildRequest(token, chatId, text); assertMethod(req.url); } catch (e) { return { ok: false, error: e.message }; }
  try {
    const r = await fetchImpl(req.url, { method: req.method, headers: req.headers, body: req.body });
    let j = null; try { j = await r.json(); } catch { /* ignore */ }
    if (!r.ok || (j && j.ok === false)) return { ok: false, error: scrub((j && j.description) || `HTTP ${r.status}`, token) };
    return { ok: true };
  } catch (e) { return { ok: false, error: scrub(e && e.message, token) }; }
}
/** Inbound messages/commands are ALWAYS refused – Jiv never reads Telegram. */
function handleInbound() { return { accepted: false, reason: 'Jiv Telegram alerts are outbound-only. Orders and commands are never accepted from Telegram.' }; }
module.exports = { ALLOWED_METHODS, validToken, validChat, mask, scrub, buildRequest, assertMethod, send, handleInbound };
