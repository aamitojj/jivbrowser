'use strict';
/**
 * Session document store for files the user attaches/drops into the chat.
 * Extraction runs in a separate utilityProcess (extract-worker.js) with a timeout; text stays in memory only
 * (not written to disk) and is cleared when the app quits or the user removes the file.
 */
const path = require('path');
const { utilityProcess } = require('electron');
const { proposeFromFile } = require('../shared/importer');
const { docTags } = require('../shared/checklist');
const { defaultLangPath, MAX_BYTES } = require('../shared/fileExtract');

const docs = new Map();
let nextId = 1;
let worker = null; const pending = new Map(); let reqId = 1;

function langPath() {
  const p = defaultLangPath();
  return p ? p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`) : null;
}

function getWorker() {
  if (worker) return worker;
  worker = utilityProcess.fork(path.join(__dirname, 'extract-worker.js'), [], { serviceName: 'Jiv file extractor', stdio: 'ignore' });
  worker.on('message', (m) => { const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.t); m.ok ? p.resolve(m.result) : p.reject(new Error(m.error)); } });
  worker.on('exit', () => { worker = null; for (const p of pending.values()) { clearTimeout(p.t); p.reject(new Error('File extractor stopped unexpectedly.')); } pending.clear(); });
  return worker;
}

function extractInWorker(name, bytes, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const id = reqId++;
    const t = setTimeout(() => { pending.delete(id); try { worker && worker.kill(); } catch { /* ignore */ } reject(new Error('File analysis timed out.')); }, timeoutMs);
    pending.set(id, { resolve, reject, t });
    getWorker().postMessage({ id, name, bytes, langPath: langPath() });
  });
}

function summary(d) {
  return { id: d.id, name: d.name, kind: d.kind, docType: d.docType, size: d.size, chars: d.text.length, warnings: d.warnings, preview: d.text.slice(0, 280), mrzValid: d.mrz ? d.mrz.valid : undefined, tags: d.tags };
}

async function ingest({ name, bytes }) {
  if (!bytes || !bytes.length) throw new Error('Empty file.');
  if (bytes.length > MAX_BYTES) throw new Error('File is larger than 25 MB.');
  const r = await extractInWorker(String(name || 'file'), Buffer.from(bytes));
  const heur = proposeFromFile(r);
  const d = { ...r, id: `f${nextId++}`, docType: heur.docType, mrz: heur.mrz, heuristic: heur, addedAt: Date.now() };
  d.tags = docTags(d);
  docs.set(d.id, d);
  return summary(d);
}

function list() { return [...docs.values()].map(summary); }
function get(id) { return docs.get(id) || null; }
function remove(id) { return docs.delete(id); }
function clear() { docs.clear(); }
function shutdown() { try { worker && worker.kill(); } catch { /* ignore */ } }

module.exports = { ingest, list, get, remove, clear, shutdown, summary, extractInWorker };
