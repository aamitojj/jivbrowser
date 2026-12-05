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
const fs = require('fs');
const { defaultLangPath, mergePdfOcr, normLangs, MAX_BYTES } = require('../shared/fileExtract');

const MAX_OCR_PAGES = 15;
let opts = { langs: 'eng', cacheDir: null, rasterize: null }; // set by main via configure()
function configure(o) { opts = { ...opts, ...o }; }

const docs = new Map();
let nextId = 1;
let worker = null; const pending = new Map(); let reqId = 1;

function unpacked(p) { return p ? p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`) : null; }
/**
 * tesseract.js loads every language from one folder. eng and hin ship in separate (bundled, offline) packages,
 * so for "eng+hin" both .traineddata.gz files are copied once into <userData>/tessdata. No downloads, ever.
 */
function langPath(langs = 'eng') {
  const eng = unpacked(defaultLangPath());
  if (normLangs(langs) === 'eng' || !opts.cacheDir) return eng;
  const dir = path.join(opts.cacheDir, 'tessdata');
  fs.mkdirSync(dir, { recursive: true });
  for (const l of normLangs(langs).split('+')) {
    const dst = path.join(dir, `${l}.traineddata.gz`);
    let src;
    try { src = path.join(unpacked(path.dirname(require.resolve(`@tesseract.js-data/${l}/package.json`))), '4.0.0_best_int', `${l}.traineddata.gz`); } catch { throw new Error(`OCR language data for "${l}" is not bundled.`); }
    if (!fs.existsSync(dst) || fs.statSync(dst).size !== fs.statSync(src).size) fs.copyFileSync(src, dst);
  }
  return dir;
}

function getWorker() {
  if (worker) return worker;
  worker = utilityProcess.fork(path.join(__dirname, 'extract-worker.js'), [], { serviceName: 'Jiv file extractor', stdio: process.env.JIV_WORKER_STDIO === 'inherit' ? 'inherit' : 'ignore' });
  worker.on('message', (m) => { const p = pending.get(m.id); if (p && m.progress) { if (p.onProgress) p.onProgress(m.progress); return; } if (p) { pending.delete(m.id); clearTimeout(p.t); m.ok ? p.resolve(m.result) : p.reject(new Error(m.error)); } });
  worker.on('exit', () => { worker = null; for (const p of pending.values()) { clearTimeout(p.t); p.reject(new Error('File extractor stopped unexpectedly.')); } pending.clear(); });
  return worker;
}

function workerCall(msg, { timeoutMs = 180000, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const id = reqId++;
    const t = setTimeout(() => { pending.delete(id); try { worker && worker.kill(); } catch { /* ignore */ } reject(new Error('File analysis timed out.')); }, timeoutMs);
    pending.set(id, { resolve, reject, t, onProgress });
    let lp; try { lp = langPath(msg.langs); } catch (e) { clearTimeout(t); pending.delete(id); return reject(e); }
    getWorker().postMessage({ id, ...msg, langPath: lp });
  });
}
function extractInWorker(name, bytes, timeoutMs = 180000) { return workerCall({ type: 'extract', name, bytes, langs: opts.langs }, { timeoutMs }); }

/** Scanned PDF pages: render to PNG in Chromium (pdfRaster), then OCR in the worker. progress({stage, page, of, pct}). */
async function ocrScannedPdf(r, bytes, progress = () => {}) {
  const pages = (r.scanPages || []).slice(0, MAX_OCR_PAGES);
  if (!pages.length) return r;
  if (!opts.rasterize) return { ...r, warnings: [...r.warnings, 'This PDF has no text layer and OCR is not available here.'] };
  const skipped = r.scanPages.length - pages.length;
  try {
    const imgs = await opts.rasterize(bytes, pages, { onProgress: (p) => progress({ stage: 'render', ...p, pct: Math.round(((p.page - 1) / p.of) * 100) }) });
    const res = await workerCall({ type: 'ocr', images: imgs.map((x) => x.png), langs: opts.langs }, { timeoutMs: 120000 + pages.length * 60000, onProgress: (p) => progress({ stage: 'ocr', ...p }) });
    const m = mergePdfOcr({ ...r, scanPages: pages }, res);
    if (skipped > 0) m.warnings.push(`Only the first ${pages.length} scanned pages were OCR'd (${skipped} more skipped).`);
    return m;
  } catch (e) {
    return { ...r, warnings: [...r.warnings, `This PDF has no text layer and OCR failed: ${e.message}`] };
  }
}

function summary(d) {
  return { id: d.id, name: d.name, kind: d.kind, docType: d.docType, size: d.size, chars: d.text.length, warnings: d.warnings, ocrPages: d.ocrPages, ocrConfidence: d.ocrConfidence != null ? Math.round(d.ocrConfidence) : undefined, preview: d.text.slice(0, 280), mrzValid: d.mrz ? d.mrz.valid : undefined, tags: d.tags };
}

async function ingest({ name, bytes, filePath }, onProgress) {
  if (!bytes || !bytes.length) throw new Error('Empty file.');
  if (bytes.length > MAX_BYTES) throw new Error('File is larger than 25 MB.');
  const progress = (p) => { try { onProgress && onProgress(p); } catch { /* ignore */ } };
  progress({ stage: 'read', pct: 0 });
  let r = await extractInWorker(String(name || 'file'), Buffer.from(bytes));
  if (r.kind === 'pdf' && r.scanPages && r.scanPages.length) r = await ocrScannedPdf(r, Buffer.from(bytes), progress);
  delete r.pageTexts;
  if (filePath) r.filePath = filePath; // only kept in memory, used to suggest the file for an upload field
  progress({ stage: 'done', pct: 100 });
  const heur = proposeFromFile(r);
  const d = { ...r, id: `f${nextId++}`, docType: heur.docType, mrz: heur.mrz, heuristic: heur, addedAt: Date.now() };
  d.tags = docTags(d);
  docs.set(d.id, d);
  return summary(d);
}

function attachPage(title, text) {
  const d = { id: `f${nextId++}`, name: title, kind: 'page', text, warnings: [], heuristic: { proposals: [] }, addedAt: Date.now() };
  docs.set(d.id, d);
  return summary(d);
}

function list() { return [...docs.values()].map(summary); }
function get(id) { return docs.get(id) || null; }
function remove(id) { return docs.delete(id); }
function clear() { docs.clear(); }
function shutdown() { try { worker && worker.kill(); } catch { /* ignore */ } }

module.exports = { configure, langPath, ocrScannedPdf, ingest, attachPage, list, get, remove, clear, shutdown, summary, extractInWorker };
