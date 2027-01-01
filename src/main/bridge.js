'use strict';
/** Request/response bridge between the main process and the page content script in every frame. */
const { ipcMain } = require('electron');
const { isChallengeUrl } = require('../shared/botBlock');

const frameUrl = (f) => { try { return f.url || ''; } catch { return ''; } };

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
function broadcast(wc, cmd, args = {}, timeoutMs = 4000, sameOriginOnly = false) {
  // Human-verification frames (Cloudflare Turnstile etc.) have no Jiv content script and are never sent commands.
  const frames = wc.mainFrame ? wc.mainFrame.framesInSubtree.filter((f) => (!f.isDestroyed || !f.isDestroyed()) && (f === wc.mainFrame || (!isChallengeUrl(frameUrl(f)) && (!sameOriginOnly || originOf(frameUrl(f)) === originOf(wc.getURL()))))) : [];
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
  const replies = await broadcast(wc, 'fill', { items }, 30000, true);
  const results = replies.flatMap((r) => (Array.isArray(r.result) ? r.result : []));
  const seen = new Set(results.map(r => r.fid));
  return [...results, ...items.filter(i => !seen.has(i.fid)).map(i => ({ fid: i.fid, ok: false, error: 'field frame unavailable; scan again' }))];
}
async function clickButton(wc, bid) {
  const replies = await broadcast(wc, 'click', { bid });
  return (replies.find((r) => r.result) || {}).result || { ok: false, error: 'button not found' };
}
async function clearHighlights(wc) { await broadcast(wc, 'clear'); }
async function focusField(wc, fid) { await broadcast(wc, 'focus', { fid }); }


function originOf(u) { try { return new URL(u).origin; } catch { return ''; } }
/** v0.3: capture live values from the top frame and same-origin frames (cross-origin frames are skipped). */
async function capturePage(wc) {
  const replies = await broadcast(wc, 'capture', {}, 6000);
  const topOrigin = originOf(wc.getURL());
  const out = { url: wc.getURL(), title: wc.getTitle(), headings: [], fields: [], pairs: [], capturedAt: new Date().toISOString() };
  for (const r of replies) {
    if (!r.result) continue;
    const isTop = r.result.frame === 'top';
    if (!isTop && originOf(r.result.url) !== topOrigin) continue;
    if (isTop) out.headings = r.result.headings;
    out.fields.push(...r.result.fields.map((f) => ({ ...f, frame: isTop ? 'top' : r.result.url })));
    out.pairs.push(...r.result.pairs);
  }
  return out;
}
async function syncAttrs(wc) { await broadcast(wc, 'syncAttrs', {}, 4000); }
async function probe(wc, { sameOriginOnly = false } = {}) {
  const replies = await broadcast(wc, 'probe', { slotOnly: sameOriginOnly }, 4000, sameOriginOnly);
  const res = replies.map((r) => r.result).filter(Boolean);
  const primary = sameOriginOnly ? replies.find((r) => r.frame === wc.mainFrame && r.result?.isTop)?.result : res.find((r) => r.isTop);
  const top = primary || (!sameOriginOnly && res[0]) || { url: wc.getURL(), text: '', hasCaptcha: false };
  return { ...top, readable: !!primary, hasCaptcha: res.some((r) => r.hasCaptcha) || replies.some((r) => r.result && !r.result.isTop && /captcha|turnstile/i.test(r.result.url)), appId: res.map((r) => r.appId).find(Boolean) || null };
}
async function slotScan(wc) {
  const replies = await broadcast(wc, 'slotScan', {}, 4000, true);
  const primary = replies.find(r => r.frame === wc.mainFrame && Array.isArray(r.result?.calendars));
  if (!primary) return { calendars: [], noSlots: false, readable: false };
  const cals = []; let noSlots = false; let readable = false;
  for (const r of replies) if (r.result && Array.isArray(r.result.calendars)) {
    readable = true;
    cals.push(...r.result.calendars); noSlots = noSlots || r.result.noSlots;
  }
  return { calendars: cals, noSlots, readable };
}
async function slotSelect(wc, ref) {
  const replies = await broadcast(wc, 'slotSelect', { ref }, 6000, true);
  return (replies.find((r) => r.result?.ok) || replies.find((r) => r.result) || {}).result || { ok: false, error: 'slot not found' };
}
async function scrollPage(wc, dy) { const r = await broadcast(wc, 'scroll', { dy }); return (r.find((x) => x.result) || {}).result || null; }

module.exports = { broadcast, extractPage, fillPage, clickButton, clearHighlights, focusField, capturePage, syncAttrs, probe, slotScan, slotSelect, scrollPage };
