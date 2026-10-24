'use strict';
// Runs in an Electron utilityProcess: parses untrusted user files away from the main process.
const { extractFile } = require('../shared/fileExtract');

process.parentPort.on('message', async (e) => {
  const { id, name, bytes, langPath } = e.data || {};
  try {
    const r = await extractFile({ name, bytes }, { langPath });
    process.parentPort.postMessage({ id, ok: true, result: r });
  } catch (err) {
    process.parentPort.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
});
