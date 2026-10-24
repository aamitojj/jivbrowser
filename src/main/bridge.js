'use strict';
/** Request/response bridge between the main process and the page content script in every frame. */
const { ipcMain } = require('electron');

let nextId = 1;
const pending = new Map(); // reqId -> {results:[], expected, resolve, timer}

ipcMain.on('aib:res', (e, msg) => {
  const p = pending.get(msg && msg.reqId);
  if (!p) return;
  p.results.push({ ...msg, frame: e.senderFrame });
  if (p.results.length >= p.expected) finish(msg.reqId);
});

function finish(reqId) {
  const p = pending.get(reqId); if (!p) return;
  clearTimeout(p.timer); pending.delete(reqId); p.resolve(p.results);
}

/** Send a command to every frame of a webContents and collect replies (frames that don't answer are skipped). */
function broadcast(wc, cmd, args = {}, timeoutMs = 4000) {
  const frames = wc.mainFrame ? wc.mainFrame.framesInSubtree.filter((f) => !f.isDestroyed || !f.isDestroyed()) : [];
  const reqId = nextId++;
  return new Promise((resolve) => {
    pending.set(reqId, { results: [], expected: frames.length, resolve, timer: setTimeout(() => finish(reqId), timeoutMs) });
    let sent = 0;
    for (const f of frames) { try { f.send('aib:cmd', { reqId, cmd, args }); sent++; } catch { /* frame gone */ } }
    const p = pending.get(reqId); if (p) p.expected = sent;
    if (!sent) finish(reqId);
  });
}

async function extractPage(wc) {
  const replies = await broadcast(wc, 'extract');
  const top = replies.find((r) => r.result && r.result.isTop) || replies[0];
  const page = { url: wc.getURL(), title: wc.getTitle(), fields: [], buttons: [], headings: '', textSample: '', hasCaptcha: false, frames: [] };
  for (const r of replies) {
    if (!r.result) continue;
    let origin = ''; try { origin = new URL(r.result.url).origin; } catch { /* ignore */ }
    const sameOrigin = top && top.result && (() => { try { return new URL(top.result.url).origin === origin; } catch { return false; } })();
    page.frames.push({ token: r.result.frameToken, url: r.result.url, isTop: r.result.isTop, sameOrigin });
    // Skip cross-origin child frames (ads, payment widgets, captcha) for safety
    if (!r.result.isTop && !sameOrigin) { if (r.result.hasCaptcha) page.hasCaptcha = true; if (/captcha|turnstile/i.test(r.result.url)) page.hasCaptcha = true; continue; }
    page.fields.push(...r.result.fields.map((f) => ({ ...f, frameUrl: r.result.isTop ? undefined : r.result.url })));
    page.buttons.push(...r.result.buttons);
    page.headings += (page.headings ? ' | ' : '') + r.result.headings;
    if (r.result.isTop) page.textSample = r.result.textSample;
    page.hasCaptcha = page.hasCaptcha || r.result.hasCaptcha;
  }
  return page;
}

async function fillPage(wc, items) {
  const replies = await broadcast(wc, 'fill', { items }, 30000);
  return replies.flatMap((r) => (Array.isArray(r.result) ? r.result : []));
}
async function clickButton(wc, bid) {
  const replies = await broadcast(wc, 'click', { bid });
  return (replies.find((r) => r.result) || {}).result || { ok: false, error: 'button not found' };
}
async function clearHighlights(wc) { await broadcast(wc, 'clear'); }
async function focusField(wc, fid) { await broadcast(wc, 'focus', { fid }); }

module.exports = { broadcast, extractPage, fillPage, clickButton, clearHighlights, focusField };
