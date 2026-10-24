'use strict';
// Runs in an Electron utilityProcess: parses untrusted user files away from the main process.
// Messages: {id, type:'extract', name, bytes, langPath, langs} | {id, type:'ocr', images:[png bytes], langPath, langs}
// Replies: {id, ok, result|error} and progress updates {id, progress:{page, of, pct}}.
const { extractFile, ocrPages } = require('../shared/fileExtract');

process.parentPort.on('message', async (e) => {
  const { id, type, name, bytes, images, langPath, langs } = e.data || {};
  const onProgress = (p) => process.parentPort.postMessage({ id, progress: p });
  try {
    const result = type === 'ocr'
      ? await ocrPages((images || []).slice(0, 20), { langPath, langs, onProgress })
      : await extractFile({ name, bytes }, { langPath, langs });
    process.parentPort.postMessage({ id, ok: true, result });
  } catch (err) {
    process.parentPort.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
});
