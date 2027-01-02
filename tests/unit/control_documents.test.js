'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createDocumentRegistry, placeDocuments, uploadNodes } = require('../../src/main/controlDocuments');
const { createControlBrowser } = require('../../src/main/controlBrowser');
const { createControlBridge } = require('../../src/main/controlBridge');

async function files(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jiv-docs-'));
  t.after(() => fs.rm(dir, { force: true, recursive: true }));
  const cv = path.join(dir, 'CV.pdf'), cover = path.join(dir, 'cover letter.docx');
  await fs.writeFile(cv, '%PDF-1.7\nTest CV');
  await fs.writeFile(cover, 'PK\x03\x04Test cover letter');
  return { dir, cv, cover };
}
const scope = { interactive: true, origins: ['https://jobs.example.com'], check() {}, checkUrl(url) { assert.equal(new URL(url).origin, 'https://jobs.example.com'); return url; } };
const field = { fid: 'f1', label: 'Upload CV', accept: '.pdf', multiple: false, kind: 'file', required: true, files: [] };
const root = children => ({ nodeType: 9, documentURL: 'https://jobs.example.com/apply', children });
const input = token => ({ nodeName: 'INPUT', nodeId: 11, attributes: ['type', 'file', 'data-jiv-upload', token] });

test('native-picker registry exposes only metadata, prevents arbitrary paths and mismatched files, checks changed files, clears grants', async t => {
  const { cv, cover } = await files(t);
  const registry = createDocumentRegistry(async () => [cv, cover]);
  const { documents } = await registry.pick(scope);
  assert.equal(documents[0].docType, 'resume');
  assert.equal(documents[1].docType, 'cover_letter');
  assert.ok(!JSON.stringify(documents).includes(path.dirname(cv)));
  const [a,b] = documents.map(d => d.id);
  assert.throws(() => registry.resolve([cv], field), /not found/);
  assert.throws(() => registry.resolve([a, b], field), /only one/);
  assert.throws(() => registry.resolve([b], field), /format/);
  assert.throws(() => registry.resolve([a], { ...field, accept: 'application/octet-stream' }), /format/);
  assert.throws(() => registry.resolve([a], { ...field, hint: 'Max 0.001 KB' }), /size limit/);
  const chosen = registry.resolve([a], field);
  await registry.unchanged(chosen, scope.check);
  await fs.writeFile(cv, '%PDF-1.7\nNew CV!');
  await assert.rejects(registry.unchanged(chosen, scope.check), /changed/);
  registry.clear();
  assert.deepEqual(registry.list(), []);
  assert.throws(() => registry.resolve([a], field), /not found/);
});

test('scoped CDP discovery ignores cross-origin and closed shadow roots, detects duplicate fields', () => {
  const token = 'x';
  const tree = root([
    input(token), { nodeName: 'IFRAME', contentDocument: { nodeType: 9, documentURL: 'https://evil.example/', children: [input(token)] } },
    { nodeName: 'DIV', shadowRoots: [{ shadowRootType: 'closed', children: [input(token)] }] },
    { nodeName: 'DIV', shadowRoots: [{ shadowRootType: 'open', children: [input(token)] }] }
  ]);
  assert.equal(uploadNodes(tree, token, 'https://jobs.example.com').length, 2);
  assert.deepEqual(uploadNodes(tree, token, 'https://elsewhere.example'), []);
});

function fakeBrowser({ chosen = [], autoClear = false, duplicate = false } = {}) {
  let token; let selected = []; let calls = 0; let attached = false; let approve = true; let approvalCount = 0;
  const wc = Object.assign(new EventEmitter(), {
    getURL: () => 'https://jobs.example.com/apply', getTitle: () => 'Job application', isDestroyed: () => false, isLoading: () => false,
    debugger: { isAttached: () => attached, attach() { attached = true; }, detach() { attached = false; }, async sendCommand(cmd, args) {
      if (cmd === 'DOM.getDocument') return { root: root(duplicate ? [input(token), input(token)] : [input(token)]) };
      assert.equal(cmd, 'DOM.setFileInputFiles'); assert.equal(args.nodeId, 11); calls++;
      selected = await Promise.all(args.files.map(async p => ({ name: path.basename(p), size: (await fs.stat(p)).size })));
      return {};
    } }
  });
  const page = { url: wc.getURL(), textSample: 'Please upload your CV.', fields: [{ ...field }, { fid: 'name', kind: 'text', required: true, label: 'First name', value: '' }, { fid: 'password', kind: 'password', label: 'Password', value: 'secret-password-value' }], buttons: [] };
  const bridge = {
    extractPage: async () => page,
    broadcast: async (_wc, cmd, args, _timeout, sameOrigin) => {
      assert.equal(sameOrigin, true);
      if (cmd === 'markUpload') { token = args.token; return [{ result: { ok: true, label: field.label, accept: field.accept, multiple: false } }]; }
      assert.equal(cmd, 'uploadStatus');
      return [{ result: { ok: !autoClear, files: autoClear ? [] : selected } }];
    }
  };
  const adapter = createControlBrowser({ bridge, getWc: () => wc, activeTab: () => ({ id: 1 }), danger: () => false, challenge: () => false, pickFiles: async () => chosen,
    approve: async () => { approvalCount++; return typeof approve === 'function' ? approve() : approve; } });
  return { wc, bridge, page, adapter, run: (name, args = {}) => adapter.execute(name,args,scope), setApproval: value => { approve = value; }, calls: () => calls, approvalCount: () => approvalCount, attached: () => attached };
}

test('existing tab share, form review, exact upload approval, verification, revocation and manual submission boundary', async t => {
  const { cv, cover } = await files(t);
  const f = fakeBrowser({ chosen: [cv, cover] });
  f.setApproval(false);
  await assert.rejects(f.run('jiv_attach_active'), /declined/);
  f.setApproval(true);
  await f.run('jiv_attach_active');
  await assert.rejects(f.run('jiv_close', { tabId: 1 }), /existing tab/);
  const picked = await f.run('jiv_documents_pick');
  const r = await f.run('jiv_read', { tabId: 1, limit: 1 });
  assert.equal(r.fields[0].upload.documentType, 'resume'); assert.equal(r.nextOffset, 1);
  assert.equal(r.review.missing, 1); assert.deepEqual(r.review.fileFieldsNeedingReview, ['Upload CV']);
  assert.ok(!JSON.stringify(r).includes('secret-password-value'));
  const args = { tabId: 1, revision: r.revision, fid: field.fid, documentIds: [picked.documents[0].id] };
  const prior = f.approvalCount();
  await assert.rejects(f.run('jiv_upload', { ...args, documentIds: [picked.documents[1].id] }), /format/);
  assert.equal(f.approvalCount(), prior);
  f.setApproval(false); await assert.rejects(f.run('jiv_upload', args), /declined/); assert.equal(f.calls(), 0);
  f.setApproval(true);
  const result = await f.run('jiv_upload', args);
  assert.equal(result.status, 'files-selected'); assert.equal(result.serverVerified, false);
  assert.equal(result.selected[0].name, 'CV.pdf'); assert.equal(f.calls(), 1); assert.equal(f.attached(), false);
  await assert.rejects(f.run('jiv_upload', args), /read/i);
  f.adapter.stop(); assert.deepEqual(await f.run('jiv_documents_list'), []);
  assert.deepEqual(await f.run('jiv_tabs'), []);
});

test('auto-cleared upload remains unverified; ambiguous DOM never dispatches a file', async t => {
  const { cv } = await files(t);
  for (const duplicate of [false, true]) {
    const f = fakeBrowser({ chosen: [cv], autoClear: true, duplicate });
    await f.run('jiv_attach_active');
    const { documents } = await f.run('jiv_documents_pick');
    const read = await f.run('jiv_read', { tabId: 1 });
    const pending = f.run('jiv_upload', { tabId: 1, revision: read.revision, fid: field.fid, documentIds: [documents[0].id] });
    if (duplicate) { await assert.rejects(pending, /not reachable/); assert.equal(f.calls(), 0); }
    else { assert.equal((await pending).status, 'portal-confirmation-required'); assert.equal(f.calls(), 1); }
    assert.equal(f.attached(), false);
  }
});

test('upload executor rejects changed pages just before dispatch', async t => {
  const { cv } = await files(t);
  const f = fakeBrowser({ chosen: [cv] });
  let changed = false;
  await assert.rejects(placeDocuments({ wc: f.wc, bridge: f.bridge, field, docs: [{ name: 'CV.pdf', filePath: cv }], check: () => { if (changed) throw new Error('Page changed; read again.'); }, unchanged: async () => { changed = true; } }), /Page changed/);
  assert.equal(f.calls(), 0); assert.equal(f.attached(), false);
});

test('MCP document tools are interactive-only; cannot pass local paths or extra arguments', async () => {
  const bridge = createControlBridge({ port: 0, execute: async () => ({ ok: true }) });
  try {
    let s = await bridge.start({ origins: 'https://jobs.example.com' });
    const rpc = async (method, params) => (await (await fetch(s.endpoint, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
    assert.ok(!(await rpc('tools/list')).result.tools.some(t => t.name === 'jiv_upload'));
    await assert.rejects(bridge.runLocal('jiv_documents_pick'), /interactive/);
    bridge.stop();
    s = await bridge.start({ origins: 'https://jobs.example.com', interactive: true });
    assert.ok((await rpc('tools/list')).result.tools.some(t => t.name === 'jiv_upload'));
    const r = await rpc('tools/call', { name: 'jiv_documents_pick', arguments: { path: '/arbitrary/file' } });
    assert.equal(r.error.code, -32602);
    assert.deepEqual(await bridge.runLocal('jiv_documents_list'), { ok: true });
  } finally { bridge.stop(); }
});
