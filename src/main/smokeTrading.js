'use strict';
// Smoke test for the Trading window (AIB_SMOKE_ONLY=trading): opens it, accepts the disclaimer, visits every tab
// in paper mode, records renderer errors and saves screenshots. Never logs in or places a live order.
const fs = require('fs'); const path = require('path');

async function runTrading(ctx, { step, outDir }) {
  const trading = global.__trading; step('trading host created', !!trading);
  if (!trading) return;
  const tw = trading.open(); const errors = [];
  tw.webContents.on('console-message', (...a) => { const e = a[0] && typeof a[0] === 'object' && 'level' in a[0] ? a[0] : { level: a[1], message: a[2] }; if (e.level === 'error' || e.level === 3) errors.push(String(e.message).slice(0, 300)); });
  await new Promise((r) => (tw.webContents.isLoading() ? tw.webContents.once('did-finish-load', r) : r()));
  const js = (code) => tw.webContents.executeJavaScript(code, true);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(1200);
  const gate = await js("[...document.querySelectorAll('button')].some(b => /I understand and accept/.test(b.textContent))");
  step('trading disclaimer gate shown', gate);
  await js("[...document.querySelectorAll('button')].find(b => /I understand and accept/.test(b.textContent)).click()");
  await wait(1200);
  const st = await trading.H.state({});
  step('trading starts in paper mode', st.mode === 'paper', { mode: st.mode });
  const tabs = await js("[...document.querySelectorAll('#tabs button')].map(b => b.textContent)");
  step('trading tabs rendered', tabs.length >= 15, tabs);
  for (let i = 0; i < tabs.length; i++) {
    await js(`document.querySelectorAll('#tabs button')[${i}].click()`);
    await wait(i === 0 || i === 1 ? 2500 : 900);
    const txt = await js("document.querySelector('#view').innerText.length");
    step(`trading tab "${tabs[i]}" renders`, txt > 20, { chars: txt });
    if (i < 2) { try { const img = await tw.webContents.capturePage(); fs.writeFileSync(path.join(outDir, `trading-${i}.png`), img.toPNG()); } catch { /* ignore */ } }
  }
  const leak = await js("typeof window.require === 'undefined' && typeof window.process === 'undefined' && !!window.trd && Object.keys(window.trd).join(',')");
  step('trading renderer is sandboxed (no node, narrow bridge)', leak === 'invoke,on', leak);
  const forbid = await js("window.trd.invoke('../x').then(() => 'allowed', (e) => 'blocked')");
  step('trading bridge rejects bad channel names', forbid === 'blocked');
  step('no renderer errors in trading window', errors.length === 0, errors.slice(0, 5));
  tw.close();
}
module.exports = { runTrading };
