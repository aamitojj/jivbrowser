'use strict';
/**
 * Import passwords from a Chrome / Edge / Firefox CSV export (main process).
 *
 * Invariants (unit-tested):
 *  - Parsed plaintext stays in this module's memory until the user saves or cancels; then it is dropped.
 *  - The renderer only ever receives masked reviews (review()/commit() results contain no password values).
 *  - Nothing here logs, sends to the Jiv Agent / AI, or touches the network.
 *  - Saving goes only into the encrypted password store (BrowserData.importPasswords → passwords.bin).
 *  - The CSV is deleted only when the user clicks "Delete the CSV file", and only the file that was imported.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pwcsv = require('../shared/pwcsv');

const TTL_MS = 15 * 60 * 1000;

function createPwImport({ data, now = () => Date.now() }) {
  const sessions = new Map(); // id -> {file, vis, skipped, format, at, saved}

  const sweep = () => { for (const [id, s] of sessions) if (now() - s.at > TTL_MS) sessions.delete(id); };
  const get = (id) => { sweep(); const s = sessions.get(String(id || '')); if (!s) throw new Error('This import has expired. Choose the file again.'); return s; };

  /** Read and parse a file; returns the masked review. */
  function load(file) {
    sweep();
    const f = path.resolve(String(file || ''));
    const st = fs.statSync(f);
    if (!st.isFile()) throw new Error('Choose a .csv file.');
    if (st.size > pwcsv.MAX_BYTES) throw new Error('The file is too large for a password export.');
    return loadText(fs.readFileSync(f, 'utf8'), f);
  }
  function loadText(text, file = null) {
    if (data.ephemeral) throw new Error('Passwords cannot be imported in an incognito window.');
    const parsed = pwcsv.parseExport(text);
    const items = pwcsv.classify(parsed.entries, (o, u) => data._pwLookup(o, u));
    const vis = items.filter((i) => i.status !== 'filedup');
    const id = crypto.randomBytes(12).toString('hex');
    sessions.set(id, { file, vis, skipped: parsed.skipped, format: parsed.format, at: now(), saved: false });
    return { id, file: file ? path.basename(file) : null, ...pwcsv.maskedReview(items, parsed.skipped, parsed.format) };
  }

  /**
   * Save. choices: {[key]: 'replace'|'keep'} for conflicts; conflictDefault applies to the rest ('keep' unless told).
   * New entries are always saved; identical ones are left alone.
   */
  function commit({ id, choices = {}, conflictDefault = 'keep' } = {}) {
    const s = get(id);
    if (s.saved) throw new Error('Already saved.');
    const list = []; let kept = 0;
    s.vis.forEach((it, key) => {
      if (it.status === 'new') list.push(it);
      else if (it.status === 'conflict') { const c = choices[key] || choices[String(key)] || conflictDefault; if (c === 'replace') list.push(it); else kept++; }
    });
    const r = data.importPasswords(list.map((i) => ({ origin: i.origin, username: i.username, password: i.password })));
    const same = s.vis.filter((i) => i.status === 'same').length;
    s.vis = []; s.saved = true; s.at = now(); // drop plaintext; keep only the file path for the delete offer
    return { ok: true, added: r.added, replaced: r.replaced, kept, same, skipped: s.skipped.length, canDeleteFile: !!s.file, file: s.file ? path.basename(s.file) : null };
  }

  function cancel({ id } = {}) { sessions.delete(String(id || '')); return true; }

  /** Overwrite the imported CSV with random bytes, flush, then delete it. Only on the user's click. */
  function deleteFile({ id } = {}) {
    const s = get(id);
    if (!s.file) throw new Error('No file to delete.');
    const f = s.file;
    if (fs.existsSync(f)) {
      const size = fs.statSync(f).size;
      const fd = fs.openSync(f, 'r+');
      try {
        const chunk = 64 * 1024;
        for (let off = 0; off < size; off += chunk) { const n = Math.min(chunk, size - off); fs.writeSync(fd, crypto.randomBytes(n), 0, n, off); }
        fs.fsyncSync(fd);
        fs.ftruncateSync(fd, 0); fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      fs.unlinkSync(f);
    }
    sessions.delete(String(id));
    return { ok: true, deleted: path.basename(f) };
  }

  return { load, loadText, commit, cancel, deleteFile, _sessions: sessions };
}

module.exports = { createPwImport };
