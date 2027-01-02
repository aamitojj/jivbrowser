'use strict';
// Session-only document capabilities. Only native-picker paths enter this module.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const widgets = require('../shared/widgets');

const EXTENSIONS = ['pdf', 'doc', 'docx', 'rtf', 'txt', 'png', 'jpg', 'jpeg', 'csv', 'xlsx'];
const MIMES = {
  pdf: ['application/pdf'], doc: ['application/msword'], docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  rtf: ['application/rtf', 'text/rtf'], txt: ['text/plain'], png: ['image/png'], jpg: ['image/jpeg'], jpeg: ['image/jpeg'],
  csv: ['text/csv'], xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
};
const MAX_BYTES = 30 * 1024 * 1024;
const MAX_DOCS = 20;
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const origin = u => { try { return new URL(u).origin; } catch { return null; } };
const extOf = name => path.extname(name).slice(1).toLowerCase();

async function fingerprint(filePath) {
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile() || !st.size || st.size > MAX_BYTES) throw new Error();
    const file = await fs.open(filePath, 'r');
    try {
      const before = await file.stat();
      if (!before.isFile() || !before.size || before.size > MAX_BYTES) throw new Error();
      const bytes = Buffer.alloc(before.size);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      const after = await file.stat();
      if (bytesRead !== bytes.length || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error();
      return { size: before.size, sha: hash(bytes) };
    } finally { await file.close(); }
  } catch { throw new Error('Document is unreadable, empty, changed, or larger than 30 MB. Select it again.'); }
}

function createDocumentRegistry(pickFiles) {
  const records = new Map();
  const list = () => [...records.values()].map(({ id, name, size, docType }) => ({ id, name, size, docType }));
  async function pick(scope) {
    if (!pickFiles) throw new Error('Native file picker unavailable.');
    const chosen = await pickFiles();
    scope.check();
    if (!Array.isArray(chosen) || !chosen.length) return { cancelled: true, documents: list() };
    if (chosen.length > MAX_DOCS || records.size + chosen.length > MAX_DOCS) throw new Error('Select at most 20 documents per session; clear the tray to replace them.');
    const added = [];
    for (const selected of chosen) {
      scope.check();
      const name = path.basename(selected);
      if (/[\r\n\t]/.test(name) || !EXTENSIONS.includes(extOf(name))) throw new Error('Unsupported document format. Choose a PDF, Word document, text, image or spreadsheet.');
      let filePath; try { filePath = await fs.realpath(selected); } catch { throw new Error('Document no longer exists. Select it again.'); }
      if (path.basename(filePath) !== name) throw new Error('Document link points to a different file type.');
      const stamp = await fingerprint(filePath);
      added.push({ id: crypto.randomUUID(), name: path.basename(filePath), filePath, ...stamp, docType: widgets.fileHints({ label: name }).docType });
    }
    scope.check();
    for (const d of added) records.set(d.id, d);
    return { documents: list() };
  }
  function resolve(ids, field) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 5 || new Set(ids).size !== ids.length) throw new Error('Select 1–5 distinct document IDs.');
    if (!field.multiple && ids.length > 1) throw new Error('This field accepts only one file.');
    const hints = widgets.fileHints(field);
    return ids.map(id => {
      const d = records.get(id);
      if (!d) throw new Error('Document ID not found in this session. Choose documents first.');
      const { exts, mimes } = hints.accept;
      const ext = extOf(d.name);
      if ((exts.length || mimes.length) && !exts.includes(ext) && !mimes.some(m => m === '*/*' || MIMES[ext]?.some(type => m === type || (m.endsWith('/*') && type.startsWith(m.slice(0, -1)))))) {
        throw new Error('Document format does not match the file field requirements.');
      }
      if (hints.maxBytes && d.size > hints.maxBytes) throw new Error('Document exceeds the portal size limit of ' + widgets.fmtBytes(hints.maxBytes) + '.');
      return d;
    });
  }
  async function unchanged(docs, check) {
    for (const d of docs) {
      check();
      const stamp = await fingerprint(d.filePath);
      if (stamp.sha !== d.sha || stamp.size !== d.size) throw new Error('A selected document changed. Clear it and select the updated file.');
    }
    check();
  }
  return { pick, list, resolve, unchanged, clear: () => records.clear() };
}

// Traverse only the authorized origin, including same-origin frames and open shadow roots.
function uploadNodes(root, token, allowedOrigin) {
  const nodes = [];
  function visit(n, documentAllowed) {
    if (!n || !documentAllowed) return;
    if (n.nodeType === 9 && origin(n.documentURL) !== allowedOrigin) return;
    const attrs = new Map();
    for (let i = 0; i < (n.attributes || []).length; i += 2) attrs.set(n.attributes[i], n.attributes[i + 1]);
    if (n.nodeName === 'INPUT' && attrs.get('type')?.toLowerCase() === 'file' && attrs.get('data-jiv-upload') === token && !attrs.has('disabled')) nodes.push(n);
    for (const child of n.children || []) visit(child, true);
    for (const shadow of n.shadowRoots || []) if (shadow.shadowRootType === 'open') visit(shadow, true);
    if (n.contentDocument) visit(n.contentDocument, origin(n.contentDocument.documentURL) === allowedOrigin);
  }
  visit(root, origin(root?.documentURL) === allowedOrigin);
  return nodes;
}

async function placeDocuments({ wc, bridge, field, docs, check, unchanged }) {
  const url = wc.getURL();
  const token = crypto.randomBytes(16).toString('hex');
  const current = () => { check(); if (wc.getURL() !== url) throw new Error('Page changed; read again.'); };
  const command = async (cmd, args) => {
    current();
    const responses = await bridge.broadcast(wc, cmd, args, 4000, true);
    current();
    return responses.map(r => r.result).filter(r => r?.ok);
  };
  let dispatched = false; let cleaned = false;
  try {
    const marks = await command('markUpload', { fid: field.fid, token });
    if (marks.length !== 1 || marks[0].label !== field.label || marks[0].accept !== (field.accept || '') || !!marks[0].multiple !== !!field.multiple) throw new Error('Upload field changed or is unavailable. Read again.');
    const dbg = wc.debugger;
    if (dbg.isAttached()) throw new Error('Developer tools are attached. Close them before uploading.');
    dbg.attach('1.3');
    try {
      await unchanged(docs, current);
      const { root } = await dbg.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
      current();
      const nodes = uploadNodes(root, token, origin(url));
      if (nodes.length !== 1 || !nodes[0].nodeId) throw new Error('The exact upload field is not reachable. Use the website’s native picker.');
      current();
      dispatched = true;
      await dbg.sendCommand('DOM.setFileInputFiles', { nodeId: nodes[0].nodeId, files: docs.map(d => d.filePath) });
    } finally { try { dbg.detach(); } catch { /* already detached */ } }
    const statuses = await command('uploadStatus', { fid: field.fid }); cleaned = true;
    const actual = statuses.length === 1 ? statuses[0].files || [] : [];
    const key = f => JSON.stringify([f.name, f.size]);
    const verified = actual.map(key).sort().join('|') === docs.map(key).sort().join('|');
    return { status: verified ? 'files-selected' : 'portal-confirmation-required', selected: actual.map(f => ({ name: f.name, size: f.size })), serverVerified: false,
      message: verified ? 'Files are selected in the browser. Read the portal for upload confirmation; some portals still require Upload or Next.' : 'The field no longer shows all files. The portal may have uploaded them automatically; inspect its status before retrying.' };
  } catch (e) {
    if (dispatched) { return { status: 'portal-confirmation-required', serverVerified: false, message: 'File selection was attempted but could not be verified. Inspect the portal before retrying.' }; }
    // CDP/native errors may include filesystem paths: do not expose them to the client.
    if (/^(Upload field changed|Developer tools are attached|The exact upload field|A selected document changed|Document is unreadable|Page changed)/.test(e.message)) throw e;
    check();
    throw new Error('Could not access the upload field. Read again or choose the file manually.');
  } finally {
    try { if (!cleaned) await command('uploadStatus', { fid: field.fid }); } catch { /* revoked or navigated */ }
  }
}
module.exports = { createDocumentRegistry, placeDocuments, uploadNodes, EXTENSIONS };
