'use strict';
// v0.13 HUD redesign: default theme + one-time migration, local OFL fonts (no CDN), contrast, reduced motion,
// jiv:// hud.css served only in the HUD theme, Tor keeps its violet identity, new icon set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..', '..'); const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const BS = require('../../src/shared/browserSettings');

test('theme: HUD is the default; older profiles move to HUD once, a later choice sticks', () => {
  assert.equal(BS.defaults().theme, 'hud'); assert.ok(BS.THEMES.includes('hud'));
  assert.equal(BS.merge({ theme: 'light' }).theme, 'hud', 'pre-0.13 profile (no themeV) → HUD once');
  const s = BS.merge(BS.merge({ theme: 'light' }), { theme: 'dark' }); assert.equal(s.theme, 'dark'); assert.equal(BS.merge(s).theme, 'dark', 'the user\'s later choice is kept');
  assert.equal(BS.merge(s, { theme: 'neon' }).theme, 'dark');
});

const lum = (hex) => { const c = hex.replace('#', '').match(/../g).map((x) => parseInt(x, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
test('contrast: HUD text tokens reach WCAG AA (4.5:1) on the darkest and lightest panels', () => {
  const css = read('src/renderer/theme/hud.css'); const v = (n) => (css.match(new RegExp(`--${n}:\\s*(#[0-9a-f]{6})`, 'i')) || [])[1];
  for (const bg of ['hud-bg', 'hud-panel', 'hud-panel2']) for (const fg of ['hud-ink', 'hud-mut', 'hud-acc-2', 'hud-pos', 'hud-neg']) {
    const r = ratio(v(fg), v(bg)); assert.ok(r >= 4.5, `${fg} on ${bg}: ${r.toFixed(2)}`);
  }
  const ic = read('src/renderer/theme/hud-internal.css'); const iv = (n) => (ic.match(new RegExp(`--${n}:\\s*(#[0-9a-f]{6})`, 'i')) || [])[1];
  for (const fg of ['fg', 'muted', 'ok', 'danger']) assert.ok(ratio(iv(fg), iv('card')) >= 4.5, fg);
});

test('fonts: local OFL woff2 only (no CDN/@import), licences shipped, CSPs allow self fonts', () => {
  const dir = path.join(ROOT, 'src/renderer/theme/fonts'); const files = fs.readdirSync(dir);
  for (const f of ['orbitron-latin-900-normal.woff2', 'rajdhani-latin-600-normal.woff2', 'jiv-hud-mono-latin-400-normal.woff2', 'OFL-Orbitron.txt', 'OFL-Rajdhani.txt', 'OFL-ShareTechMono.txt']) assert.ok(files.includes(f), f);
  for (const f of files.filter((x) => x.endsWith('.txt'))) assert.match(fs.readFileSync(path.join(dir, f), 'utf8'), /SIL Open Font License/);
  for (const f of ['src/renderer/theme/hud.css', 'src/renderer/theme/hud-internal.css', 'src/renderer/splash.css']) { const c = read(f); assert.ok(!/https?:\/\/|@import/.test(c), f + ' has no remote URL'); }
  assert.match(read('src/main/internal.js'), /font-src 'self'/); assert.match(read('src/renderer/popup.html'), /font-src 'self'/); assert.match(read('src/renderer/splash.html'), /font-src 'self'/);
});

test('HUD: reduced motion honoured, no backdrop blur, profit has a distinct colour plus arrows', () => {
  for (const f of ['src/renderer/theme/hud.css', 'src/renderer/theme/hud-internal.css']) { const c = read(f); assert.match(c, /prefers-reduced-motion:\s*reduce/); assert.ok(!/backdrop-filter/.test(c), f); }
  const c = read('src/renderer/theme/hud.css'); assert.match(c, /--hud-pos:\s*#27e6c4/); assert.match(c, /content: '▲ '/); assert.match(c, /content: '▼ '/);
  assert.match(c, /body\.hud\.tor \{ --hud-acc: #b07cf0/, 'Tor windows keep a violet accent');
});

test('jiv:// pages: hud.css is the HUD sheet in the HUD theme, empty otherwise; fonts served by basename only', async () => {
  const Module = require('module'); const orig = Module._load; let handler = null;
  Module._load = function (req, ...rest) { if (req === 'electron') return { ipcMain: { handle() {} } }; return orig.call(this, req, ...rest); };
  delete require.cache[require.resolve('../../src/main/internal')];
  let I; try { I = require('../../src/main/internal'); } finally { Module._load = orig; }
  I.registerProtocol({ protocol: { isProtocolHandled: () => false, handle: (_s, fn) => { handler = fn; } } });
  let theme = 'light'; I.setThemeGetter(() => theme);
  assert.equal(await (await handler({ url: 'jiv://settings/hud.css' })).text(), '');
  theme = 'hud'; const css = await (await handler({ url: 'jiv://settings/hud.css' })).text(); assert.match(css, /--hud-acc: #ff1a1a/);
  theme = 'hud-tor'; assert.match(await (await handler({ url: 'jiv://tor/hud.css' })).text(), /--hud-acc: #b07cf0; --hud-acc-2/);
  const f = await handler({ url: 'jiv://settings/orbitron-latin-900-normal.woff2' }); assert.equal(f.status, 200); assert.equal(f.headers.get('content-type'), 'font/woff2');
  assert.equal((await handler({ url: 'jiv://settings/..%2F..%2Fmain%2Fmain.woff2' })).status, 404);
  for (const p of I.PAGES) assert.match(read(`src/renderer/internal/${p}.html`), /href="hud\.css"/, p);
});

test('icons: original HUD mark (no third-party logos), SVG line-icon set, installer art, generator scripts', () => {
  const m = require('../../src/renderer/theme/jiv-mark.js'); const svg = m.markSvg();
  assert.match(svg, /#ff1a1a/); assert.match(svg, /<polygon points="14,4 86,4/); assert.ok(!/<image|href=/.test(svg), 'pure vector, no embedded art');
  assert.equal(read('build/icon-source.svg'), svg, 'build/icon-source.svg is the generated master');
  const icons = fs.readdirSync(path.join(ROOT, 'src/renderer/theme/icons')); assert.ok(icons.length >= 20);
  for (const f of icons) assert.match(fs.readFileSync(path.join(ROOT, 'src/renderer/theme/icons', f), 'utf8'), /stroke="currentColor"/);
  for (const f of ['installer-sidebar.bmp', 'installer-header.bmp']) { const b = fs.readFileSync(path.join(ROOT, 'build', f)); assert.equal(b.toString('latin1', 0, 2), 'BM'); assert.equal(b.readUInt16LE(28), 24); }
  const nsi = read('build/installer.nsi'); assert.match(nsi, /MUI_WELCOMEFINISHPAGE_BITMAP/); assert.match(nsi, /MUI_HEADERIMAGE_BITMAP/);
  assert.match(read('src/renderer/logo/logo3d.js'), /JivMark/);
});

test('HUD covers new-tab shortcuts, schedule time fields, checksum and download chips (no leftover light look)', () => {
  const chrome = read('src/renderer/theme/hud.css');
  assert.match(chrome, /body\.hud #ntp-shortcuts/);
  assert.match(chrome, /body\.hud \.ntp-shortcut \{[^}]*border-radius: 0/);
  assert.match(chrome, /body\.hud #modal-body input/);
  const ic = read('src/renderer/theme/hud-internal.css');
  assert.match(ic, /input\[type=time\]/);
  assert.match(ic, /\.checksum-card/);
  assert.match(ic, /#checksum-value[^}]*Jiv HUD Mono/);
  assert.match(ic, /\.queue-pill \{[^}]*color: #f3dfb6/);
  assert.match(ic, /\.chip \{[^}]*border-radius: 0/);
  assert.equal(BS.defaults().theme, 'hud');
  assert.equal(BS.defaults().newTabShortcuts.mode, 'custom');
});
