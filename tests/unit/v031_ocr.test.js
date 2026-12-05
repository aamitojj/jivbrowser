'use strict';
// v0.3.1: scanned-PDF OCR (pure parts + real tesseract on rendered fixture pages) and screenshot pixel helpers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const fx = require('../../src/shared/fileExtract');
const { proposeFromFile } = require('../../src/shared/importer');
const px = require('../../src/shared/pixels');

const FIX = path.join(__dirname, '..', 'fixtures', 'files');
let hasPdftoppm = true;
try { execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' }); } catch { hasPdftoppm = false; }
/** Render a fixture page to PNG with poppler (test-only; the app renders with pdf.js inside Chromium). */
function renderPage(file, page = 1) {
  const out = path.join(os.tmpdir(), `jivocr-${process.pid}-${path.basename(file, '.pdf')}-${page}`);
  execFileSync('pdftoppm', ['-r', '150', '-png', '-singlefile', '-f', String(page), '-l', String(page), path.join(FIX, file), out]);
  return fs.readFileSync(out + '.png');
}

test('scanned PDF fixtures have no text layer -> every page reported as scanPage', async () => {
  const r = await fx.extractFile({ name: 'bank_statement_scanned.pdf', bytes: fs.readFileSync(path.join(FIX, 'bank_statement_scanned.pdf')) });
  assert.strictEqual(r.kind, 'pdf');
  assert.deepStrictEqual(r.scanPages, [1, 2]);
  assert.strictEqual(r.pageTexts.length, 2);
  const v = await fx.extractFile({ name: 'previous_visa_scanned.pdf', bytes: fs.readFileSync(path.join(FIX, 'previous_visa_scanned.pdf')) });
  assert.deepStrictEqual(v.scanPages, [1]);
});

test('isScanPage / normLangs', () => {
  assert.ok(fx.isScanPage(''));
  assert.ok(fx.isScanPage('  12  3 '));
  assert.ok(!fx.isScanPage('Account holder: Jane Doe'));
  assert.strictEqual(fx.normLangs('eng+hin'), 'eng+hin');
  assert.strictEqual(fx.normLangs('hin+eng+hin'), 'hin+eng');
  assert.strictEqual(fx.normLangs('fra'), 'eng');
  assert.strictEqual(fx.normLangs(undefined), 'eng');
});

test('mergePdfOcr: inserts OCR text per scanned page, keeps text pages, warns', () => {
  const r = { kind: 'pdf', pageTexts: ['Real text page one with words', ''], scanPages: [2], warnings: [] };
  const m = fx.mergePdfOcr(r, [{ text: 'Closing balance: 1,000.00\n', confidence: 88 }]);
  assert.match(m.text, /Real text page one/);
  assert.match(m.text, /\[OCR page 2\]\nClosing balance: 1,000.00/);
  assert.strictEqual(m.ocrPages, 1);
  assert.strictEqual(Math.round(m.ocrConfidence), 88);
  assert.ok(m.warnings.some((w) => /Page\(s\) 2 are scanned images.*OCR \(confidence 88%\)/.test(w)));
  const all = fx.mergePdfOcr({ pageTexts: ['', ''], scanPages: [1, 2], warnings: [] }, [{ text: 'a', confidence: 40 }, { text: 'b', confidence: 50 }]);
  assert.ok(all.warnings.some((w) => /^This PDF is a scan/.test(w)));
  assert.ok(all.warnings.some((w) => /OCR confidence is low \(45%\)/.test(w)));
});

test('makeWorker fails fast (no hang) when a language file is missing', async () => {
  await assert.rejects(fx.ocrPages([Buffer.alloc(10)], { langPath: os.tmpdir(), langs: 'eng+hin' }), /OCR language data "eng" is missing/);
});

test('files.langPath: eng uses bundled dir; eng+hin copies both bundled models into one folder (no download)', () => {
  const files = require('../../src/main/files');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jivtess-'));
  files.configure({ cacheDir: tmp });
  assert.ok(fs.existsSync(path.join(files.langPath('eng'), 'eng.traineddata.gz')));
  const d = files.langPath('eng+hin');
  assert.ok(fs.existsSync(path.join(d, 'eng.traineddata.gz')));
  assert.ok(fs.existsSync(path.join(d, 'hin.traineddata.gz')));
  files.configure({ cacheDir: null });
});

test('OCR of scanned bank statement + previous visa -> docType + profile proposals', { skip: !hasPdftoppm && 'pdftoppm not installed', timeout: 120000 }, async () => {
  const progress = [];
  const pages = await fx.ocrPages([renderPage('bank_statement_scanned.pdf', 1), renderPage('bank_statement_scanned.pdf', 2)], { langs: 'eng', onProgress: (p) => progress.push(p) });
  assert.strictEqual(pages.length, 2);
  assert.ok(pages.every((p) => p.confidence > 70), 'confidence > 70');
  assert.ok(progress.some((p) => p.page === 2 && p.of === 2), 'progress reports page 2/2');
  const merged = fx.mergePdfOcr({ name: 'bank_statement_scanned.pdf', kind: 'pdf', pageTexts: ['', ''], scanPages: [1, 2], warnings: [] }, pages);
  assert.match(merged.text, /Jane Marie Doe/);
  assert.match(merged.text, /652,340\.50/);
  const p = proposeFromFile(merged);
  assert.strictEqual(p.docType, 'bank_statement');
  const bal = p.proposals.find((x) => x.key === 'bankBalance');
  assert.ok(bal, 'bankBalance proposed');
  assert.match(String(bal.value), /652,?340/);

  const v = await fx.ocrPages([renderPage('previous_visa_scanned.pdf', 1)], { langs: 'eng' });
  const vm = fx.mergePdfOcr({ name: 'previous_visa_scanned.pdf', kind: 'pdf', pageTexts: [''], scanPages: [1], warnings: [] }, v);
  assert.strictEqual(proposeFromFile(vm).docType, 'previous_visa');
});

test('eng+hin OCR reads Devanagari on the bilingual scanned fixture (eng alone cannot)', { skip: !hasPdftoppm && 'pdftoppm not installed', timeout: 120000 }, async () => {
  const files = require('../../src/main/files');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jivtess-'));
  files.configure({ cacheDir: tmp });
  const img = renderPage('hindi_english_scanned.pdf', 1);
  const [hi] = await fx.ocrPages([img], { langPath: files.langPath('eng+hin'), langs: 'eng+hin' });
  files.configure({ cacheDir: null });
  assert.match(hi.text, /आवेदक/);
  assert.match(hi.text, /भारत/);
  assert.match(hi.text, /Jane Marie Doe/);
  assert.match(hi.text, /Z1234567/);
  const [en] = await fx.ocrPages([img], { langs: 'eng' });
  assert.doesNotMatch(en.text, /आवेदक/);
});

test('pixels: blend straight + premultiplied alpha, countNear, regionStats, hexToRgb', () => {
  const W = 4; const H = 2;
  const dst = Buffer.alloc(W * H * 4, 255); // white BGRA
  // src 2x1: opaque blue (#1a73e8 -> B=e8 G=73 R=1a), and 50% black (straight alpha)
  const src = Buffer.from([0xe8, 0x73, 0x1a, 255, 0, 0, 0, 128]);
  px.blend(dst, W, H, src, 2, 1, 1, 0, { premultiplied: false });
  assert.deepStrictEqual([...dst.subarray(4, 8)], [0xe8, 0x73, 0x1a, 255]);
  assert.ok(Math.abs(dst[8] - 127) <= 1);
  assert.strictEqual(px.countNear(dst, W, H, { x: 0, y: 0, width: 4, height: 2 }, px.hexToRgb('#1a73e8'), 4), 1);
  assert.strictEqual(px.isPremultiplied(Buffer.from([10, 10, 10, 20])), true);
  assert.strictEqual(px.isPremultiplied(Buffer.from([200, 10, 10, 20])), false);
  const st = px.regionStats(dst, W, H, { x: -5, y: -5, width: 100, height: 100 });
  assert.strictEqual(st.total, 8);
  assert.ok(st.distinct >= 3);
  assert.ok(st.whiteRatio > 0.5 && st.whiteRatio < 1);
  assert.deepStrictEqual(px.clampRect({ x: 3.5, y: -1, width: 10, height: 2 }, 4, 2), { x: 3, y: 0, width: 1, height: 1 });
  assert.strictEqual(px.hexToRgb('nope'), null);
});
