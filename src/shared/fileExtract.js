'use strict';
/**
 * Text extraction for user-supplied files (PDF, DOCX, images via OCR, TXT/MD, CSV, JSON, YAML).
 * Runs inside an Electron utilityProcess in the app (see src/main/extract-worker.js) so that a
 * malformed or hostile file cannot crash or block the main process. Also runs in plain Node for tests.
 *
 * Security: files are treated as untrusted DATA. Nothing here executes file content. pdf.js runs with
 * isEvalSupported:false (mitigates CVE-2024-4367 class issues); output size is capped.
 */
const path = require('path');

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_TEXT = 200000;
const MAX_PDF_PAGES = 60;
const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.yaml', '.yml', '.log', '.text']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tif', '.tiff']);

function sniff(name, buf) {
  const ext = path.extname(String(name || '')).toLowerCase();
  const b = buf.subarray(0, 8);
  const hex = Buffer.from(b).toString('hex');
  if (hex.startsWith('25504446')) return 'pdf';
  if (hex.startsWith('504b0304')) return ext === '.docx' || Buffer.from(buf).includes('word/document.xml') ? 'docx' : 'zip';
  if (hex.startsWith('89504e47') || hex.startsWith('ffd8ff') || hex.startsWith('47494638') || hex.startsWith('424d') ||
      hex.startsWith('49492a00') || hex.startsWith('4d4d002a') || (hex.startsWith('52494646') && Buffer.from(buf.subarray(8, 12)).toString() === 'WEBP')) return 'image';
  if (hex.startsWith('4d5a')) return 'executable';
  if (ext === '.csv' || ext === '.tsv') return 'csv';
  if (ext === '.json') return 'json';
  if (ext === '.yaml' || ext === '.yml') return 'yaml';
  if (TEXT_EXT.has(ext) || IMAGE_EXT.has(ext) === false) {
    // Heuristic: treat as text if it decodes without many control characters.
    const sample = Buffer.from(buf.subarray(0, 4096)).toString('utf8');
    const bad = (sample.match(/[\u0000-\u0008\u000e-\u001f]/g) || []).length; // eslint-disable-line no-control-regex
    if (bad < 4) {
      const t = sample.trim();
      if (/^[[{]/.test(t)) return 'json';
      if (/^[\w ."-]+:\s/m.test(t) && /^\s{2,}[\w-]+:/m.test(t) && !/[.!?]\s*$/.test(t.split('\n')[0])) return 'yaml';
      return 'text';
    }
  }
  return 'unknown';
}

function cap(text) {
  const t = String(text || '').replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) + '\n[...truncated]' : t;
}

/** Minimal RFC-4180-ish CSV parser (quotes, commas/semicolons/tabs). */
function parseCsv(text) {
  const first = text.split('\n', 1)[0];
  const delim = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}

// pdf.js (legacy build) expects DOMMatrix, which Node/Electron utility processes lack. pdf.js would try the
// native @napi-rs/canvas package, which is platform-specific and not shipped, so text extraction gets a
// small 2-D affine DOMMatrix instead (no rendering is done).
class MiniDOMMatrix {
  constructor(init) { const [a, b, c, d, e, f] = Array.isArray(init) && init.length >= 6 ? init : [1, 0, 0, 1, 0, 0]; Object.assign(this, { a, b, c, d, e, f }); }
  get m11() { return this.a; } get m12() { return this.b; } get m21() { return this.c; } get m22() { return this.d; } get m41() { return this.e; } get m42() { return this.f; }
  get is2D() { return true; } get isIdentity() { return this.a === 1 && !this.b && !this.c && this.d === 1 && !this.e && !this.f; }
  multiplySelf(o) { const { a, b, c, d, e, f } = this; o = o || {}; const [A, B, C, D, E, F] = [o.a ?? 1, o.b ?? 0, o.c ?? 0, o.d ?? 1, o.e ?? 0, o.f ?? 0];
    Object.assign(this, { a: a * A + c * B, b: b * A + d * B, c: a * C + c * D, d: b * C + d * D, e: a * E + c * F + e, f: b * E + d * F + f }); return this; }
  preMultiplySelf(o) { const m = new MiniDOMMatrix([o.a ?? 1, o.b ?? 0, o.c ?? 0, o.d ?? 1, o.e ?? 0, o.f ?? 0]).multiplySelf(this); Object.assign(this, { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f }); return this; }
  multiply(o) { return new MiniDOMMatrix([this.a, this.b, this.c, this.d, this.e, this.f]).multiplySelf(o); }
  translateSelf(x = 0, y = 0) { return this.multiplySelf({ a: 1, b: 0, c: 0, d: 1, e: x, f: y }); }
  translate(x, y) { return this.multiply({ a: 1, b: 0, c: 0, d: 1, e: x || 0, f: y || 0 }); }
  scaleSelf(sx = 1, sy = sx) { return this.multiplySelf({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 }); }
  scale(sx = 1, sy = sx) { return this.multiply({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 }); }
  invertSelf() { const { a, b, c, d, e, f } = this; const det = a * d - b * c; if (!det) { Object.assign(this, { a: NaN, b: NaN, c: NaN, d: NaN, e: NaN, f: NaN }); return this; }
    Object.assign(this, { a: d / det, b: -b / det, c: -c / det, d: a / det, e: (c * f - d * e) / det, f: (b * e - a * f) / det }); return this; }
  inverse() { return new MiniDOMMatrix([this.a, this.b, this.c, this.d, this.e, this.f]).invertSelf(); }
  transformPoint(p = {}) { const x = p.x || 0; const y = p.y || 0; return { x: this.a * x + this.c * y + this.e, y: this.b * x + this.d * y + this.f, z: 0, w: 1 }; }
}

async function extractPdf(buf, warnings) {
  if (!globalThis.DOMMatrix) globalThis.DOMMatrix = MiniDOMMatrix;
  // Electron utility processes are not detected as Node by pdf.js, so it would look for a Web Worker. Load the
  // worker module in-process instead ("fake worker"); parsing still happens inside our isolated utility process.
  if (!globalThis.pdfjsWorker) globalThis.pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0, stopAtErrors: false }).promise;
  const n = Math.min(doc.numPages, MAX_PDF_PAGES);
  if (doc.numPages > n) warnings.push(`Only the first ${n} of ${doc.numPages} pages were read.`);
  const parts = []; const scanPages = [];
  for (let i = 1; i <= n; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    const t = tc.items.map((it) => (it.str || '') + (it.hasEOL ? '\n' : ' ')).join('');
    parts.push(t);
    if (isScanPage(t)) scanPages.push(i);
  }
  await doc.destroy();
  const text = joinPages(parts);
  // Pages without a text layer are rasterised + OCR'd by the caller (main/files.js -> pdfRaster + ocr in this worker).
  return { text, pages: doc.numPages, pageTexts: parts, scanPages };
}

/** A page "has no text layer" when it yields almost no characters (scanned image, or only a page number). */
function isScanPage(t) { return String(t || '').replace(/[\s\d\-–.|]/g, '').length < 12; }
function joinPages(parts) { return parts.join('\n\n--- page break ---\n\n'); }

async function extractDocx(buf) {
  const mammoth = require('mammoth');
  const r = await mammoth.extractRawText({ buffer: Buffer.from(buf) });
  return { text: r.value };
}

function defaultLangPath() {
  try { return path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int'); } catch { return null; }
}

const OCR_LANGS = ['eng', 'hin'];
function normLangs(l) { const a = String(l || 'eng').split('+').filter((x) => OCR_LANGS.includes(x)); return (a.length ? [...new Set(a)] : ['eng']).join('+'); }
function resolveLangPath(langPath) {
  const lp = (langPath || defaultLangPath() || '').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  if (!lp) throw new Error('OCR language data not found.');
  return lp;
}

async function makeWorker({ langPath, langs, onProgress } = {}) {
  const T = require('tesseract.js');
  const lp = resolveLangPath(langPath);
  // tesseract.js 7 hangs (never rejects) when a language file is missing, so check first.
  const fs = require('fs');
  for (const l of normLangs(langs).split('+')) if (!fs.existsSync(path.join(lp, `${l}.traineddata.gz`))) throw new Error(`OCR language data "${l}" is missing (looked in ${lp}).`);
  const logger = onProgress ? (m) => { if (m && m.status === 'recognizing text') onProgress(m.progress); } : () => {};
  // errorHandler: report load errors through the rejected promise instead of an uncaught throw in the worker.
  return T.createWorker(normLangs(langs).split('+'), 1, { langPath: lp, cacheMethod: 'none', gzip: true, logger, errorHandler: () => {} });
}

async function ocrImage(buf, { langPath, langs, mrz = true, onProgress } = {}) {
  const worker = await makeWorker({ langPath, langs, onProgress });
  try {
    const r = await worker.recognize(Buffer.from(buf));
    let text = r.data.text || '';
    let mrzText = null;
    if (mrz && /<{3,}|^P[<A-Z]/m.test(text)) {
      // Second pass restricted to the MRZ alphabet improves accuracy on passport scans.
      await worker.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<' });
      mrzText = (await worker.recognize(Buffer.from(buf))).data.text;
    }
    return { text, mrzText, confidence: r.data.confidence };
  } finally {
    await worker.terminate();
  }
}

/** OCR several page images with one tesseract worker. onProgress({page, of, pct}). */
async function ocrPages(images, { langPath, langs, onProgress } = {}) {
  let cur = 0;
  const worker = await makeWorker({ langPath, langs, onProgress: onProgress ? (p) => onProgress({ page: cur + 1, of: images.length, pct: Math.round(((cur + (p || 0)) / images.length) * 100) }) : null });
  const out = [];
  try {
    for (cur = 0; cur < images.length; cur++) {
      const r = await worker.recognize(Buffer.from(images[cur]));
      out.push({ text: r.data.text || '', confidence: r.data.confidence });
    }
  } finally { await worker.terminate(); }
  return out;
}

/** Merge OCR text into a PDF extraction result for the scanned pages (pure; used by main/files.js). */
function mergePdfOcr(r, pagesOcr) {
  const parts = [...(r.pageTexts || [])];
  const conf = [];
  (r.scanPages || []).forEach((pg, i) => { const o = pagesOcr[i]; if (!o) return; parts[pg - 1] = `${parts[pg - 1] ? parts[pg - 1].trim() + '\n' : ''}[OCR page ${pg}]\n${o.text.trim()}`; conf.push(o.confidence); });
  const avg = conf.length ? conf.reduce((a, b) => a + b, 0) / conf.length : 0;
  const warnings = (r.warnings || []).slice();
  if (conf.length) {
    warnings.push(`${conf.length === (r.pageTexts || []).length ? 'This PDF is a scan' : `Page(s) ${r.scanPages.slice(0, conf.length).join(', ')} are scanned images`}: text was read with OCR (confidence ${Math.round(avg)}%). Check every value carefully.`);
    if (avg < 60) warnings.push(`OCR confidence is low (${Math.round(avg)}%).`);
  }
  return { ...r, text: cap(joinPages(parts)), ocrPages: conf.length, ocrConfidence: conf.length ? avg : undefined, warnings };
}

/**
 * Extract text from a file.
 * @param {{name:string, bytes:Uint8Array|Buffer}} file
 * @returns {Promise<{name, kind, text, structured?, pages?, mrzText?, warnings:string[]}>}
 */
async function extractFile(file, opts = {}) {
  const buf = Buffer.from(file.bytes);
  const name = String(file.name || 'file').slice(0, 200);
  const warnings = [];
  if (buf.length > MAX_BYTES) throw new Error(`File is too large (${Math.round(buf.length / 1e6)} MB; limit 25 MB).`);
  const kind = sniff(name, buf);
  const out = { name, kind, size: buf.length, warnings };
  switch (kind) {
    case 'pdf': Object.assign(out, await extractPdf(buf, warnings)); break;
    case 'docx': Object.assign(out, await extractDocx(buf)); break;
    case 'image': {
      if (opts.ocr === false) { out.text = ''; warnings.push('OCR disabled.'); break; }
      const r = await ocrImage(buf, opts);
      out.text = r.text; out.mrzText = r.mrzText; out.ocrConfidence = r.confidence;
      if (r.confidence < 60) warnings.push(`OCR confidence is low (${Math.round(r.confidence)}%). Check every value carefully.`);
      break;
    }
    case 'json': {
      out.text = buf.toString('utf8');
      try { out.structured = JSON.parse(out.text); } catch (e) { warnings.push('JSON did not parse; treated as plain text.'); }
      break;
    }
    case 'yaml': {
      out.text = buf.toString('utf8');
      try { out.structured = require('js-yaml').load(out.text, { schema: require('js-yaml').JSON_SCHEMA }); } catch (e) { warnings.push('YAML did not parse; treated as plain text.'); }
      if (typeof out.structured !== 'object') delete out.structured;
      break;
    }
    case 'csv': { out.text = buf.toString('utf8'); out.structured = { rows: parseCsv(out.text) }; break; }
    case 'text': out.text = buf.toString('utf8'); break;
    case 'executable': throw new Error('Executable files are not analysed.');
    default: throw new Error('Unsupported file type. Use PDF, DOCX, an image, TXT, CSV, JSON or YAML.');
  }
  out.text = cap(out.text);
  return out;
}

module.exports = { extractFile, sniff, parseCsv, ocrImage, ocrPages, mergePdfOcr, isScanPage, normLangs, OCR_LANGS, defaultLangPath, MAX_BYTES };
