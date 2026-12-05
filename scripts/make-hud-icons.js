// v0.13: build Jiv's HUD icon set from the vector mark (src/renderer/theme/jiv-mark.js) with Electron (offline).
//   xvfb/DISPLAY + `npx electron scripts/make-hud-icons.js`
// Writes: build/icon.png (1024), build/icons/icon-<16..512>.png, build/icons/icon-shadow-512.png, build/icon.ico
// (16,24,32,48,64,128,256 – PNG entries), build/taskbar/frame-<0..7>-<32|64>.png (eye glow pulse),
// build/installer-sidebar.bmp (164x314) + build/installer-header.bmp (150x57) for NSIS, src/renderer/assets/logo.png +
// favicon.png, src/renderer/internal/logo.png, build/icon-source.svg (master).
const { app, BrowserWindow } = require('electron');
const fs = require('fs'); const path = require('path'); const os = require('os');
const M = require('../src/renderer/theme/jiv-mark.js');
const ROOT = path.join(__dirname, '..'); const B = (...p) => path.join(ROOT, 'build', ...p);
const FONT = path.join(ROOT, 'src', 'renderer', 'theme', 'fonts');
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jiv-icons-'));
async function render(html, w, h, transparent = true) {
  const f = path.join(tmp, `p${Math.random().toString(36).slice(2)}.html`); fs.writeFileSync(f, html);
  const win = new BrowserWindow({ width: w, height: h, show: false, frame: false, transparent, backgroundColor: transparent ? '#00000000' : '#0b0c0e', useContentSize: true, webPreferences: { offscreen: true, sandbox: true } });
  await win.loadFile(f); await new Promise((r) => setTimeout(r, 350));
  const img = await win.webContents.capturePage(); win.destroy(); return img;
}
const page = (svg, s) => `<!doctype html><html><head><style>html,body{margin:0;background:transparent;width:${s}px;height:${s}px;overflow:hidden}svg{display:block;width:${s}px;height:${s}px}</style></head><body>${svg}</body></html>`;
const fit = (img, s) => (img.getSize().width === s ? img : img.resize({ width: s, height: s, quality: 'best' }));
function ico(entries) { // PNG-compressed ICO entries (Vista+)
  const head = Buffer.alloc(6 + 16 * entries.length); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(entries.length, 4);
  let off = head.length; const bufs = [];
  entries.forEach(({ size, png }, i) => { const e = 6 + 16 * i; head[e] = size >= 256 ? 0 : size; head[e + 1] = size >= 256 ? 0 : size; head[e + 2] = 0; head[e + 3] = 0; head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6); head.writeUInt32LE(png.length, e + 8); head.writeUInt32LE(off, e + 12); off += png.length; bufs.push(png); });
  return Buffer.concat([head, ...bufs]);
}
function bmp24(img) { // NSIS wants 24-bit BMP
  const { width: w, height: h } = img.getSize(); const bgra = img.toBitmap(); const row = Math.ceil((w * 3) / 4) * 4; const data = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const s = (y * w + x) * 4; const d = (h - 1 - y) * row + x * 3; data[d] = bgra[s]; data[d + 1] = bgra[s + 1]; data[d + 2] = bgra[s + 2]; }
  const hd = Buffer.alloc(54); hd.write('BM', 0); hd.writeUInt32LE(54 + data.length, 2); hd.writeUInt32LE(54, 10); hd.writeUInt32LE(40, 14); hd.writeInt32LE(w, 18); hd.writeInt32LE(h, 22); hd.writeUInt16LE(1, 26); hd.writeUInt16LE(24, 28); hd.writeUInt32LE(data.length, 34); hd.writeInt32LE(2835, 38); hd.writeInt32LE(2835, 42);
  return Buffer.concat([hd, data]);
}
const fontCss = `@font-face{font-family:Orbitron;font-weight:900;src:url("file://${FONT}/orbitron-latin-900-normal.woff2")}@font-face{font-family:Rajdhani;font-weight:600;src:url("file://${FONT}/rajdhani-latin-600-normal.woff2")}`;
app.whenReady().then(async () => {
  fs.mkdirSync(B('icons'), { recursive: true }); fs.mkdirSync(B('taskbar'), { recursive: true });
  fs.writeFileSync(B('icon-source.svg'), M.markSvg());
  const full = await render(page(M.markSvg(), 1024), 1024, 1024);
  const small = await render(page(M.markSvg({ small: true }), 256), 256, 256);
  fs.writeFileSync(B('icon.png'), full.toPNG());
  const out = {};
  for (const s of [512, 256, 128, 64, 48]) out[s] = fit(full, s);
  for (const s of [32, 24, 16]) out[s] = fit(small, s);
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512]) fs.writeFileSync(B('icons', `icon-${s}.png`), out[s].toPNG());
  const shadow = await render(page(`<div style="width:512px;height:512px;filter:drop-shadow(0 14px 22px rgba(255,26,26,.35)) drop-shadow(0 6px 10px rgba(0,0,0,.6))"><div style="transform:scale(.86);transform-origin:50% 45%">${M.markSvg()}</div></div>`, 512), 512, 512);
  fs.writeFileSync(B('icons', 'icon-shadow-512.png'), shadow.toPNG());
  fs.writeFileSync(B('icon.ico'), ico([16, 24, 32, 48, 64, 128, 256].map((s) => ({ size: s, png: out[s].toPNG() }))));
  for (let f = 0; f < 8; f++) {
    const glow = 0.35 + 0.65 * (0.5 + 0.5 * Math.cos((f / 8) * Math.PI * 2));
    const a = await render(page(M.markSvg({ glow, id: 'f' + f }), 256), 256, 256); const b = await render(page(M.markSvg({ small: true, glow, id: 's' + f }), 128), 128, 128);
    fs.writeFileSync(B('taskbar', `frame-${f}-64.png`), fit(a, 64).toPNG()); fs.writeFileSync(B('taskbar', `frame-${f}-32.png`), fit(b, 32).toPNG());
  }
  const scan = 'repeating-linear-gradient(0deg, rgba(255,255,255,.035) 0 1px, transparent 1px 3px)';
  const side = await render(`<!doctype html><html><head><style>${fontCss}html,body{margin:0;width:164px;height:314px;overflow:hidden;background:linear-gradient(180deg,#1b1e23,#08090b);font-family:Rajdhani}
    .s{position:absolute;inset:0;background:${scan}}.g{position:absolute;left:-40px;right:-40px;top:40px;height:160px;background:radial-gradient(closest-side,rgba(255,26,26,.28),transparent)}
    .m{position:absolute;left:30px;top:44px;width:104px;height:104px}.t{position:absolute;left:0;right:0;top:170px;text-align:center;color:#f2f4f6;font:900 17px Orbitron;letter-spacing:2px}
    .u{position:absolute;left:20px;right:20px;top:198px;height:2px;background:#ff1a1a;box-shadow:0 0 8px #ff1a1a}.v{position:absolute;left:0;right:0;top:210px;text-align:center;color:#ff5a5a;font:600 12px Rajdhani;letter-spacing:3px}
    .c{position:absolute;width:14px;height:14px;border:2px solid #ff1a1a}.c1{left:8px;top:8px;border-right:0;border-bottom:0}.c2{right:8px;bottom:8px;border-left:0;border-top:0}</style></head>
    <body><div class="g"></div><div class="s"></div><div class="m">${M.markSvg()}</div><div class="t">JIV</div><div class="u"></div><div class="v">BROWSER · TRADE</div><i class="c c1"></i><i class="c c2"></i></body></html>`, 164, 314, false);
  fs.writeFileSync(B('installer-sidebar.bmp'), bmp24(side));
  const header = await render(`<!doctype html><html><head><style>${fontCss}html,body{margin:0;width:150px;height:57px;overflow:hidden;background:linear-gradient(90deg,#0b0c0e,#1d2025)}
    .m{position:absolute;right:8px;top:6px;width:45px;height:45px}.t{position:absolute;left:10px;top:20px;color:#f2f4f6;font:900 13px Orbitron;letter-spacing:1.5px}.u{position:absolute;left:10px;top:38px;width:60px;height:2px;background:#ff1a1a;box-shadow:0 0 6px #ff1a1a}</style></head>
    <body><div class="t">JIV</div><div class="u"></div><div class="m">${M.markSvg()}</div></body></html>`, 150, 57, false);
  fs.writeFileSync(B('installer-header.bmp'), bmp24(header));
  const R = (...p) => path.join(ROOT, 'src', 'renderer', ...p);
  fs.writeFileSync(R('assets', 'logo.png'), out[256].toPNG()); fs.writeFileSync(R('internal', 'logo.png'), out[256].toPNG()); fs.writeFileSync(R('assets', 'favicon.png'), out[32].toPNG());
  // preview sheet (dark + light backgrounds) for review
  const sheet = await render(`<!doctype html><html><head><style>body{margin:0;width:900px;height:300px;display:flex;font-family:sans-serif}.p{flex:1;display:flex;align-items:center;justify-content:space-evenly}.d{background:#0b0c0e}.l{background:#f3f4f6}img{image-rendering:auto}</style></head><body>
    <div class="p d">${[256, 64, 48, 32, 24, 16].map((s) => `<img src="data:image/png;base64,${out[s].toPNG().toString('base64')}" width="${s}" height="${s}">`).join('')}</div>
    <div class="p l">${[128, 32, 16].map((s) => `<img src="data:image/png;base64,${out[s].toPNG().toString('base64')}" width="${s}" height="${s}">`).join('')}</div></body></html>`, 900, 300, false);
  const prev = process.env.JIV_ICON_PREVIEW; if (prev) { fs.writeFileSync(prev, sheet.toPNG()); fs.writeFileSync(prev.replace(/\.png$/, '-side.png'), side.toPNG()); fs.writeFileSync(prev.replace(/\.png$/, '-header.png'), header.toPNG()); }
  console.log('icons written');
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
