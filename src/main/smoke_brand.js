'use strict';
/**
 * v0.3.1 smoke block: app icon + animated 3D logo (splash, toolbar, new-tab page, About), reduced motion,
 * frame rate / CPU while animating, mascot brand colours, and the optional animated taskbar icon.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function waitLoad(wc) { return new Promise((r) => { if (!wc.isLoading()) r(); else wc.once('did-finish-load', r); }); }

function icoSizes(buf) { // ICONDIR: reserved(2) type(2) count(2), then 16-byte entries (width 0 == 256)
  const n = buf.readUInt16LE(4); const out = [];
  for (let i = 0; i < n; i++) out.push(buf[6 + i * 16] || 256);
  return out.sort((a, b) => a - b);
}
function tealCount(img) { // pixels in the logo's brand range (v0.13: HUD red visor + steel J; name kept for history)
  const { width, height } = img.getSize(); const bm = img.toBitmap(); let n = 0; // BGRA
  for (let i = 0; i < width * height * 4; i += 4) { const b = bm[i], g = bm[i + 1], r = bm[i + 2]; if ((r > 180 && g < 90 && b < 90) || (r > 150 && Math.abs(r - g) < 18 && Math.abs(g - b) < 18 && r < 240)) n++; }
  return n;
}

const byType = (pid) => { const o = {}; for (const m of require('electron').app.getAppMetrics()) { const v = m.cpu.percentCPUUsage; o[m.type] = Math.round(((o[m.type] || 0) + v) * 10) / 10; if (m.pid === pid) o.uiRenderer = Math.round(v * 10) / 10; } return o; };

async function runBrand(ctx, { step, shot, outDir }) {
  const { nativeImage } = require('electron');
  // 1) icon files
  const ico = fs.readFileSync(path.join(ROOT, 'build', 'icon.ico'));
  const sizes = icoSizes(ico);
  step('icon: build/icon.ico has 16/24/32/48/64/128/256', [16, 24, 32, 48, 64, 128, 256].every((s) => sizes.includes(s)), { sizes });
  const png = nativeImage.createFromPath(path.join(ROOT, 'build', 'icon.png'));
  const bm = png.toBitmap(); const { width } = png.getSize();
  const alphaAt = (x, y) => bm[(y * width + x) * 4 + 3];
  step('icon: background removed (transparent corners, opaque centre)', alphaAt(2, 2) === 0 && alphaAt(width - 3, width - 3) === 0 && alphaAt(width >> 1, width >> 1) === 255, { size: png.getSize(), corner: alphaAt(2, 2), centre: alphaAt(width >> 1, width >> 1) });

  // 2) splash (captured by main.js while it was showing)
  for (let i = 0; i < 40 && !global.__splashPng; i++) await sleep(100);
  const sp = global.__splashPng;
  if (sp) fs.writeFileSync(path.join(outDir, 'ui-splash.png'), sp);
  const spTeal = sp ? tealCount(nativeImage.createFromBuffer(sp)) : 0;
  step('splash: shown at startup with the animated logo', !!sp && spTeal > 1500, { tealPx: spTeal });

  // 3) new-tab page + toolbar logo, animating
  const ui = ctx.win().webContents;
  const tb = ctx.createTab('about:blank'); await waitLoad(tb.view.webContents); await sleep(900);
  const dom = await ui.executeJavaScript(`(() => { const b = document.querySelector('#brand .jl'); const n = document.querySelector('#ntp-logo .jl');
    const vis = (e) => !!e && e.getBoundingClientRect().width > 0 && getComputedStyle(document.getElementById('blank')).display !== 'none';
    return { brand: !!b, brandW: b ? Math.round(b.getBoundingClientRect().width) : 0, ntp: vis(n), anims: document.getAnimations().filter((a) => a.playState === 'running').length }; })()`);
  dom.blankTabViewHidden = !tb.view.getVisible(); dom.tabUrl = tb.view.webContents.getURL();
  step('logo: animated logo in the toolbar (top-left) and on the new-tab page', dom.brand && dom.ntp && dom.anims >= 5 && dom.blankTabViewHidden, dom);
  const tr = () => ui.executeJavaScript(`getComputedStyle(document.querySelector('#ntp-logo .jl-orb')).transform + '|' + getComputedStyle(document.querySelector('#ntp-logo .jl-rig')).transform`);
  const t1 = await tr(); await sleep(350); const t2 = await tr();
  step('logo: orbit rotation and float/tilt advance over time', t1 !== t2 && t1.split('|')[0] !== t2.split('|')[0], { t1, t2 });
  // frame rate + CPU while the logo animates on the new-tab page
  const pid = ui.getOSProcessId();
  byType();
  const fps = await ui.executeJavaScript(`new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 2000) requestAnimationFrame(f); else res(Math.round(n / ((performance.now() - t0) / 1000))); }; requestAnimationFrame(f); })`);
  const animCpu = byType(pid); const uiCpu = animCpu.uiRenderer;
  step('logo: animation frame rate and CPU measured (compositor-only transforms/opacity)', fps >= 30, { fps, uiRendererCpuPct: Math.round(uiCpu * 10) / 10, cpuPctByProcessType: animCpu });
  ctx.report.logoPerf = { fps, uiRendererCpuPct: uiCpu, animatedCpuPctByType: animCpu };
  await shot('ui-newtab-logo.png');
  // close-up of the toolbar logo
  try { const r = await ui.executeJavaScript(`(() => { const b = document.getElementById('brand').getBoundingClientRect(); return { x: Math.max(0, Math.round(b.x) - 4), y: Math.max(0, Math.round(b.y) - 4), width: 260, height: Math.round(b.height) + 8 }; })()`);
    const img = await ui.capturePage(r); fs.writeFileSync(path.join(outDir, 'ui-toolbar-logo.png'), img.resize({ width: r.width * 3, quality: 'best' }).toPNG()); } catch (e) { step('toolbar close-up', false, e.message); }

  // 4) prefers-reduced-motion
  const dbg = ui.debugger; let rm = null;
  try {
    dbg.attach('1.3');
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await sleep(200);
    rm = await ui.executeJavaScript(`(() => { const q = (s) => getComputedStyle(document.querySelector('#ntp-logo ' + s)).animationName; return { orb: q('.jl-orb'), rig: q('.jl-rig'), dot: q('.jl-dot'), sweep: q('.jl-sweep'), mq: matchMedia('(prefers-reduced-motion: reduce)').matches }; })()`);
    byType(); await sleep(2000); rm.stillCpuPctByType = byType(pid); ctx.report.logoPerf.stillCpuPctByType = rm.stillCpuPctByType;
    await dbg.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] });
  } catch (e) { rm = { error: e.message }; } finally { try { dbg.detach(); } catch { /* */ } }
  step('logo: prefers-reduced-motion stops every logo animation', rm && rm.mq && ['orb', 'rig', 'dot', 'sweep'].every((k) => rm[k] === 'none'), rm);

  // 5) About dialog
  await ui.executeJavaScript(`document.getElementById('brand').click()`); await sleep(700);
  const about = await ui.executeJavaScript(`({ open: !document.getElementById('modal').hidden, title: document.getElementById('modal-title').textContent, logo: !!document.querySelector('#modal-body .about .jl'), text: document.querySelector('#modal-body .about h3') ? document.querySelector('#modal-body .about h3').textContent : '' })`);
  step('About dialog shows the animated logo and version', about.open && about.logo && /Jiv Browser \d+\.\d+\.\d+/.test(about.text), about);
  await shot('ui-about.png');
  await ui.executeJavaScript(`document.getElementById('modal-close').click()`); await sleep(200);

  // 6) mascot uses the brand teal
  const mwc = ctx.mascot && ctx.mascot() && ctx.mascot().webContents;
  const mc = mwc ? await mwc.executeJavaScript(`[...document.querySelectorAll('svg [stroke]')].map((e) => e.getAttribute('stroke')).filter((c) => /0c9aa6/i.test(c)).length + ':' + !!document.getElementById('atom')`) : '0:false';
  step('mascot: outline and chest emblem match the logo (teal + atom)', parseInt(mc, 10) >= 3 && mc.endsWith('true'), mc);

  // 7) optional animated taskbar icon: default off, toggled from Settings, cycles prerendered frames
  const ta = global.__taskbarAnim;
  const def = ctx.store.getSettings().animatedTaskbarIcon;
  await ui.executeJavaScript(`aib.invoke('settings:save', { animatedTaskbarIcon: true })`); await sleep(1300);
  const on = ta.status();
  await ui.executeJavaScript(`aib.invoke('settings:save', { animatedTaskbarIcon: false })`); await sleep(300);
  const off = ta.status();
  step('taskbar: animated icon is off by default, cycles frames when enabled, stops when disabled', def === false && on.running && on.frames >= 8 && on.ticks >= 3 && !off.running && ctx.store.getSettings().animatedTaskbarIcon === false, { def, on, off });
}

module.exports = { runBrand };
