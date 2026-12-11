'use strict';
// Dev-time: download EasyList + EasyPrivacy (public filter lists) and serialise a @ghostery/adblocker
// engine into assets/adblock/. The app ships this file and never downloads lists by itself.
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const { FiltersEngine } = require('@ghostery/adblocker');
const LISTS = [
  { name: 'EasyList', url: 'https://easylist.to/easylist/easylist.txt', license: 'GPLv3 / CC BY-SA 3.0' },
  { name: 'EasyPrivacy', url: 'https://easylist.to/easylist/easyprivacy.txt', license: 'GPLv3 / CC BY-SA 3.0' },
];
(async () => {
  const out = path.join(__dirname, '..', 'assets', 'adblock'); fs.mkdirSync(out, { recursive: true });
  const texts = []; const meta = [];
  for (const l of LISTS) {
    const r = await fetch(l.url); if (!r.ok) throw new Error(`${l.url}: HTTP ${r.status}`);
    const t = await r.text(); texts.push(t);
    const ver = (t.match(/^! Version: (.+)$/m) || [])[1] || '';
    meta.push({ ...l, version: ver, sha256: crypto.createHash('sha256').update(t).digest('hex'), lines: t.split('\n').length });
  }
  const engine = FiltersEngine.parse(texts.join('\n'), { loadCosmeticFilters: true, enableCompression: true }); // v0.14: cosmetic rules for Privacy Shield
  const bin = Buffer.from(engine.serialize());
  fs.writeFileSync(path.join(out, 'engine.bin'), bin);
  fs.writeFileSync(path.join(out, 'lists.json'), JSON.stringify({ builtAt: new Date().toISOString(), engineBytes: bin.length, cosmetic: true, lists: meta }, null, 2));
  console.log('adblock engine', bin.length, 'bytes', meta.map((m) => `${m.name} ${m.version}`).join(', '));
})().catch((e) => { console.error(e); process.exit(1); });
