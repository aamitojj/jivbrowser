'use strict';
// Real Chromium/Electron smoke using a local synthetic job portal, not the user's files.
const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const bridge = require('../src/main/bridge');
const { createControlBrowser } = require('../src/main/controlBrowser');

async function run() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jiv-upload-smoke-'));
  const cv = path.join(dir, 'CV.pdf');
  const bytes = '%PDF-1.7\nSynthetic test document';
  await fs.writeFile(cv, bytes);
  let received = null;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/upload') {
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => { received = Buffer.concat(chunks).toString(); res.end('accepted'); });
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><html><body><h1>Test application</h1>
      <label for="cv">Upload CV (PDF, max 2 MB)</label><input id="cv" type="file" accept=".pdf" required hidden>
      <p id="result">No document</p><script>
      document.getElementById('cv').addEventListener('change', async e => {
        const data = new FormData(); data.append('cv', e.target.files[0]);
        const response = await fetch('/upload', { method: 'POST', body: data });
        document.getElementById('result').textContent = await response.text() === 'accepted' ? 'Document accepted by test portal' : 'Upload failed';
      });</script></body></html>`);
  });
  let win; let adapter;
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const origin = 'http://127.0.0.1:' + server.address().port;
    win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, '../src/preload/page-preload.bundle.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: true } });
    await win.loadURL(origin);
    const wc = win.webContents;
    adapter = createControlBrowser({ bridge, getWc: () => wc, activeTab: () => ({ id: 1 }), danger: () => false, challenge: () => false, pickFiles: async () => [cv], approve: async () => true });
    const scope = { origins: [origin], interactive: true, check() {}, checkUrl(url) { assert.equal(new URL(url).origin, origin); return url; } };
    const execute = (name, args = {}) => adapter.execute(name, args, scope);
    await execute('jiv_attach_active');
    const { documents } = await execute('jiv_documents_pick');
    const page = await execute('jiv_read', { tabId: 1 });
    const f = page.fields.find(f => f.kind === 'file');
    assert.ok(f, 'Hidden CV field was discovered through the real sandboxed preload');
    assert.equal(f.upload.documentType, 'resume');
    const selected = await execute('jiv_upload', { tabId: 1, revision: page.revision, fid: f.fid, documentIds: [documents[0].id] });
    assert.equal(selected.status, 'files-selected');
    assert.equal(selected.serverVerified, false);
    let status;
    for (let i = 0; i < 20; i++) {
      status = await execute('jiv_upload_status', { tabId: 1, fid: f.fid });
      if (status.text.includes('Document accepted by test portal')) break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(received?.includes(bytes), 'The actual HTTP server received the selected file bytes');
    assert.ok(status.text.includes('Document accepted by test portal'));
    assert.equal(wc.debugger.isAttached(), false);
    console.log('Real Electron document upload smoke passed');
  } finally {
    adapter?.stop();
    if (win && !win.isDestroyed()) win.destroy();
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
    await fs.rm(dir, { recursive: true, force: true });
  }
}
app.whenReady().then(run).then(() => app.exit(0), e => { console.error(e); app.exit(1); });
