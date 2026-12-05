// Render the animated Jiv logo with Electron (offline, deterministic: animations are paused and seeked per frame).
//   npx electron scripts/render-logo.js preview            -> dist/smoke/logo-compare.png (raster vs 3D vector)
//   npx electron scripts/render-logo.js video              -> dist/smoke/jiv-logo-animated.mp4 + .gif + frame stills
//   npx electron scripts/render-logo.js taskbar            -> build/taskbar/frame-<i>-<size>.png (prerendered taskbar frames)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist', 'smoke');
const PAGE = path.join(ROOT, 'src', 'renderer', 'logo', 'preview.html');
const mode = process.argv[process.argv.length - 1];
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {}); // keep running between render windows

async function open(w, h, hash, transparent) {
  const win = new BrowserWindow({ width: w, height: h, show: false, frame: false, transparent: !!transparent, backgroundColor: transparent ? '#00000000' : '#ffffff', useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, offscreen: false } });
  await win.loadFile(PAGE, { hash });
  await new Promise((r) => setTimeout(r, 400));
  return win;
}
const seek = (win, t) => win.webContents.executeJavaScript(`window.__seek(${t})`).then(() => new Promise((r) => setTimeout(r, 60)));

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  try {
    if (mode === 'preview') {
      const win = await open(760, 380, 'size=320&compare=1&bg=light&mode=flat');
      await seek(win, 0);
      fs.writeFileSync(path.join(OUT, 'logo-compare.png'), (await win.webContents.capturePage()).toPNG());
    } else if (mode === 'video') {
      const S = 480; const FPS = 30; const SECS = 12; // 12 s covers float (6 s alternate), spin and two sweeps
      const win = await open(S, S, `size=300&bg=light&mode=full`);
      const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'jivlogo-'));
      for (let i = 0; i < FPS * SECS; i++) {
        await seek(win, (i * 1000) / FPS);
        fs.writeFileSync(path.join(dir, `f${String(i).padStart(4, '0')}.png`), (await win.webContents.capturePage()).toPNG());
      }
      for (const [i, t] of [[1, 0], [2, 2900], [3, 6000]]) fs.copyFileSync(path.join(dir, `f${String(Math.round(t * FPS / 1000)).padStart(4, '0')}.png`), path.join(OUT, `logo-anim-${i}.png`));
      const mp4 = path.join(OUT, 'jiv-logo-animated.mp4'); const gif = path.join(OUT, 'jiv-logo-animated.gif');
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%04d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', mp4]);
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%04d.png'), '-vf', 'fps=20,scale=320:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', '-loop', '0', gif]);
      fs.rmSync(dir, { recursive: true, force: true });
      console.log('wrote', mp4, gif);
    } else if (mode === 'taskbar') {
      const dir = path.join(ROOT, 'build', 'taskbar'); fs.mkdirSync(dir, { recursive: true });
      const N = 8; // 8 frames over the 7 s orbit period, cycled at ~4 fps by the app
      for (const sz of [32, 64]) {
        const win = await open(sz * 4, sz * 4, `size=${sz * 4}&mode=flat`, true);
        for (let i = 0; i < N; i++) {
          await seek(win, (i * 7000) / N);
          const img = (await win.webContents.capturePage()).resize({ width: sz, height: sz, quality: 'best' });
          fs.writeFileSync(path.join(dir, `frame-${i}-${sz}.png`), img.toPNG());
        }
        win.destroy();
      }
      console.log('wrote taskbar frames to', dir);
    }
  } catch (e) { console.error(e); process.exitCode = 1; }
  app.quit();
});
