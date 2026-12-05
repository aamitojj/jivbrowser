'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..', '..');

function icoSizes(buf) {
  assert.strictEqual(buf.readUInt16LE(2), 1, 'ICO type');
  const n = buf.readUInt16LE(4); const out = [];
  for (let i = 0; i < n; i++) { const w = buf[6 + i * 16]; out.push(w === 0 ? 256 : w); }
  return out.sort((a, b) => a - b);
}
function pngInfo(buf) {
  assert.strictEqual(buf.toString('latin1', 1, 4), 'PNG');
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), colorType: buf[25] };
}

test('app icon .ico carries 16-256 px', () => {
  const sizes = icoSizes(fs.readFileSync(path.join(root, 'build', 'icon.ico')));
  for (const s of [16, 24, 32, 48, 64, 128, 256]) assert.ok(sizes.includes(s), `missing ${s}`);
});

test('icon PNGs are square RGBA', () => {
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512]) {
    const i = pngInfo(fs.readFileSync(path.join(root, 'build', 'icons', `icon-${s}.png`)));
    assert.deepStrictEqual([i.w, i.h, i.colorType], [s, s, 6]);
  }
});

test('taskbar animation frames exist (8 frames, 32 + 64 px)', () => {
  for (let f = 0; f < 8; f++) for (const s of [32, 64]) {
    const i = pngInfo(fs.readFileSync(path.join(root, 'build', 'taskbar', `frame-${f}-${s}.png`)));
    assert.strictEqual(i.w, s);
  }
});

test('animated logo honours prefers-reduced-motion and animates only transform/opacity', () => {
  const css = fs.readFileSync(path.join(root, 'src', 'renderer', 'logo', 'logo3d.css'), 'utf8');
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  const frames = css.split('\n').filter((l) => l.startsWith('@keyframes'));
  assert.ok(frames.length >= 4);
  for (const k of frames) {
    const props = [...k.matchAll(/\{\s*([a-z-]+)\s*:/g), ...k.matchAll(/;\s*([a-z-]+)\s*:/g)].map((m) => m[1]);
    for (const p of props) assert.ok(['transform', 'opacity'].includes(p), `keyframes animate ${p}`);
  }
});

test('animated taskbar icon is off by default and packaged', () => {
  const src = fs.readFileSync(path.join(root, 'src', 'main', 'store.js'), 'utf8');
  assert.match(src, /animatedTaskbarIcon:\s*false/);
  const files = require(path.join(root, 'package.json')).build.files;
  for (const f of ['build/icon.ico', 'build/icons/*.png', 'build/taskbar/*.png']) assert.ok(files.includes(f), f);
});
