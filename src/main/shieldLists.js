'use strict';
/**
 * Privacy Shield filter lists (v0.14.0).
 *  - The app ships a prebuilt EasyList + EasyPrivacy engine with cosmetic rules (assets/adblock), so blocking works offline.
 *  - Optional updates: only when the user turns them on (and never in Tor windows). Downloaded through the browsing
 *    session (its proxy applies), parsed, sanity-checked (size, rule count) and stored atomically in userData.
 *  - A stored engine that fails to load is ignored and the bundled one is used.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LISTS = [
  { name: 'EasyList', url: 'https://easylist.to/easylist/easylist.txt', license: 'GPLv3 / CC BY-SA 3.0' },
  { name: 'EasyPrivacy', url: 'https://easylist.to/easylist/easyprivacy.txt', license: 'GPLv3 / CC BY-SA 3.0' },
];
const MIN_RULES = 20000;
const MAX_BYTES = 12 * 1024 * 1024;
const UPDATE_EVERY_MS = 4 * 24 * 3600 * 1000;

function createShieldLists({ bundledDir, storeDir, fetchText, now = () => Date.now() }) {
  let engine = null; let engineErr = null; let source = null; let updating = null;

  const readMeta = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'lists.json'), 'utf8')); } catch { return null; } };
  const loadFrom = (dir) => {
    const { FiltersEngine } = require('@ghostery/adblocker');
    return FiltersEngine.deserialize(new Uint8Array(fs.readFileSync(path.join(dir, 'engine.bin'))));
  };

  function load() {
    if (engine) return engine;
    if (storeDir && fs.existsSync(path.join(storeDir, 'engine.bin'))) {
      try { engine = loadFrom(storeDir); source = 'updated'; return engine; } catch { /* fall back to bundled */ }
    }
    try { engine = loadFrom(bundledDir); source = 'bundled'; } catch (e) { engineErr = e; }
    return engine;
  }

  function info() {
    load();
    const meta = (source === 'updated' && readMeta(storeDir)) || readMeta(bundledDir);
    return { available: !!engine, error: engineErr ? String(engineErr.message) : null, lists: meta, source, cosmetic: !!(meta && meta.cosmetic) };
  }

  async function update() {
    if (updating) return updating;
    updating = (async () => {
      const texts = []; const meta = [];
      for (const l of LISTS) {
        const t = await fetchText(l.url);
        if (typeof t !== 'string' || t.length < 1000 || t.length > MAX_BYTES) throw new Error(`${l.name}: unexpected response`);
        if (!/^\[Adblock/m.test(t.slice(0, 200))) throw new Error(`${l.name}: not a filter list`);
        texts.push(t);
        const ver = (t.match(/^! Version: (.+)$/m) || [])[1] || '';
        meta.push({ ...l, version: ver, sha256: crypto.createHash('sha256').update(t).digest('hex'), lines: t.split('\n').length });
      }
      const rules = texts.join('\n').split('\n').filter((l) => l && !l.startsWith('!')).length;
      if (rules < MIN_RULES) throw new Error('Filter lists look incomplete; kept the current lists.');
      const { FiltersEngine } = require('@ghostery/adblocker');
      const next = FiltersEngine.parse(texts.join('\n'), { loadCosmeticFilters: true, enableCompression: true });
      const bin = Buffer.from(next.serialize());
      fs.mkdirSync(storeDir, { recursive: true });
      fs.writeFileSync(path.join(storeDir, 'engine.bin.tmp'), bin);
      fs.renameSync(path.join(storeDir, 'engine.bin.tmp'), path.join(storeDir, 'engine.bin'));
      const m = { builtAt: new Date(now()).toISOString(), engineBytes: bin.length, cosmetic: true, lists: meta };
      fs.writeFileSync(path.join(storeDir, 'lists.json'), JSON.stringify(m, null, 2));
      engine = next; source = 'updated'; engineErr = null;
      return info();
    })().finally(() => { updating = null; });
    return updating;
  }

  function updateDue() {
    const m = readMeta(storeDir) || readMeta(bundledDir);
    const t = m && Date.parse(m.builtAt);
    return !t || now() - t > UPDATE_EVERY_MS;
  }

  /** Drop the updated lists and go back to the bundled ones. */
  function resetToBundled() {
    for (const f of ['engine.bin', 'lists.json']) { try { fs.unlinkSync(path.join(storeDir, f)); } catch { /* */ } }
    engine = null; source = null; engineErr = null;
    return info();
  }

  return { load, info, update, updateDue, resetToBundled };
}

module.exports = { createShieldLists, LISTS, UPDATE_EVERY_MS };
