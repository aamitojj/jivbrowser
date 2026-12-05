'use strict';
/**
 * v0.3.1 guided file uploads.
 *
 * Flow (per upload, always user-driven):
 *   1. prepare(fid): highlight the page's upload field, read its hints (accepted types, size limit, which
 *      document it wants) and suggest matching files the user already attached in the chat.
 *   2. pick({fid, docId}): the USER chooses the file (native file dialog, or one of their own attached files),
 *      Jiv checks type/size against the page's hints, then asks for explicit approval for THIS upload.
 *   3. Only after approval, the file is put into the <input type=file> with Electron's sanctioned debugger
 *      API (Chrome DevTools Protocol DOM.setFileInputFiles), then the debugger is detached again.
 * Nothing is submitted: the user still presses the site's own Upload / Next button.
 * The AI agent has no tool that reaches this module; page content cannot trigger it either.
 */
const { dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const widgets = require('../shared/widgets');

function createUploader(ctx) {
  // ctx: { win(), activeTab(), getLastPage(), scan(), files, audit(entry), smoke }
  const fieldOf = async (fid) => {
    let page = ctx.getLastPage();
    if (!page || !page.fields.some((f) => f.fid === fid)) page = await ctx.scan();
    const f = page.fields.find((x) => x.fid === fid);
    if (!f) throw new Error('Upload field not found. Scan the page again.');
    if (f.kind !== 'file') throw new Error('That field is not a file upload.');
    return { f, page };
  };
  const wcOf = () => { const t = ctx.activeTab(); if (!t) throw new Error('No tab'); return t.view.webContents; };
  async function frameCmd(cmd, args) {
    const replies = await require('./bridge').broadcast(wcOf(), cmd, args, 4000);
    return (replies.find((r) => r.result) || {}).result || null;
  }
  function describe(h) {
    const types = [...new Set([...h.accept.exts, ...h.accept.mimes])].join(', ');
    return { types: types || 'any', max: h.maxBytes ? widgets.fmtBytes(h.maxBytes) : null, docType: h.docType };
  }

  async function prepare(fid) {
    const { f } = await fieldOf(fid);
    const h = widgets.fileHints(f);
    const mark = await frameCmd('markUpload', { fid, token: 'prep-' + crypto.randomBytes(6).toString('hex') });
    if (!mark || !mark.ok) throw new Error((mark && mark.error) || 'Upload field not found on the page.');
    const attached = ctx.files.list().map((d) => { const full = ctx.files.get(d.id) || {}; let size = 0; try { size = full.filePath ? fs.statSync(full.filePath).size : 0; } catch { /* moved */ } return { id: d.id, name: d.name, size, docType: d.docType, kind: d.kind, filePath: full.filePath }; });
    const suggestions = widgets.suggestFiles(h, attached).slice(0, 4).map((s) => ({ docId: s.id, name: s.name, docType: s.docType, problems: s.check.problems }));
    return { fid, label: f.label, ...describe(h), multiple: h.multiple, suggestions, frameUrl: f.frameUrl || null };
  }

  async function chooseFile(f, h, docId) {
    if (docId) {
      const d = ctx.files.get(docId);
      if (!d || !d.filePath) throw new Error('That attached file has no path on disk (it was dropped or pasted). Use "Choose file…" instead.');
      return d.filePath;
    }
    if (ctx.smoke && typeof global.__smokePickFile === 'function') return global.__smokePickFile(f);
    const r = await dialog.showOpenDialog(ctx.win(), { title: `Choose the file for "${(f.label || 'upload').slice(0, 80)}"`, properties: ['openFile'], filters: widgets.dialogFilters(h) });
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
  }

  async function approve(info) {
    if (ctx.smoke && typeof global.__smokeApprove === 'function') return !!(await global.__smokeApprove(info));
    const r = await dialog.showMessageBox(ctx.win(), {
      type: info.problems.length ? 'warning' : 'question', buttons: ['Upload this file', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
      title: 'Approve this upload', message: `Put "${info.name}" into the upload field on ${info.host}?`,
      detail: `Field: ${info.label}\nFile: ${info.path} (${info.sizeText})\n${info.problems.length ? '\n⚠ ' + info.problems.join('\n⚠ ') + '\n' : ''}\nJiv only places the file in the page's field. Nothing is submitted - you still press the site's own Upload / Next button.`,
    });
    return r.response === 0;
  }

  /** Put the file into the input via CDP DOM.setFileInputFiles (Electron's sanctioned webContents.debugger). */
  async function setFiles(wc, token, filePath) {
    const dbg = wc.debugger;
    if (dbg.isAttached()) throw new Error('Developer tools are attached to this tab; close them and try again.');
    dbg.attach('1.3');
    try {
      await dbg.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
      const s = await dbg.sendCommand('DOM.performSearch', { query: `input[type="file"][data-jiv-upload="${token}"]`, includeUserAgentShadowDOM: false });
      try {
        if (s.resultCount !== 1) throw new Error(s.resultCount ? 'More than one matching upload field.' : 'The upload field is not reachable (cross-site frame?). Please choose the file on the page yourself.');
        const { nodeIds } = await dbg.sendCommand('DOM.getSearchResults', { searchId: s.searchId, fromIndex: 0, toIndex: 1 });
        if (!nodeIds || !nodeIds[0]) throw new Error('The upload field is not reachable. Please choose the file on the page yourself.');
        await dbg.sendCommand('DOM.setFileInputFiles', { files: [filePath], nodeId: nodeIds[0] });
      } finally { await dbg.sendCommand('DOM.discardSearchResults', { searchId: s.searchId }).catch(() => {}); }
    } finally { try { dbg.detach(); } catch { /* ignore */ } }
  }

  async function pick({ fid, docId } = {}) {
    const { f, page } = await fieldOf(fid);
    const h = widgets.fileHints(f);
    const host = (() => { try { return new URL(f.frameUrl || page.url).hostname || 'this page'; } catch { return 'this page'; } })();
    const token = crypto.randomBytes(12).toString('hex');
    const mark = await frameCmd('markUpload', { fid, token });
    if (!mark || !mark.ok) throw new Error((mark && mark.error) || 'Upload field not found on the page.');
    const filePath = await chooseFile(f, h, docId);
    if (!filePath) return { ok: false, cancelled: true, message: 'No file chosen.' };
    let st; try { st = fs.statSync(filePath); } catch { throw new Error('Cannot read that file.'); }
    if (!st.isFile()) throw new Error('That is not a file.');
    const name = path.basename(filePath);
    const check = widgets.checkFile({ name, size: st.size }, h);
    if (check.blocked) { ctx.audit({ type: 'upload', ok: false, host, field: f.label, file: name, reason: 'blocked: executable' }); return { ok: false, blocked: true, problems: check.problems, message: check.problems.join(' ') }; }
    const info = { name, path: filePath, size: st.size, sizeText: widgets.fmtBytes(st.size), host, label: f.label || 'upload', problems: check.problems };
    if (!(await approve(info))) {
      await frameCmd('uploadStatus', { fid });
      ctx.audit({ type: 'upload', ok: false, host, field: info.label, file: name, reason: 'declined by user' });
      return { ok: false, declined: true, message: 'Upload cancelled. Nothing was put into the page.' };
    }
    const wc = wcOf();
    try { await setFiles(wc, token, filePath); } catch (e) {
      ctx.audit({ type: 'upload', ok: false, host, field: info.label, file: name, reason: String(e.message || e) });
      return { ok: false, message: String(e.message || e) };
    }
    const st2 = await frameCmd('uploadStatus', { fid });
    const ok = !!(st2 && st2.ok && st2.files.some((x) => x.name === name));
    ctx.audit({ type: 'upload', ok, host, field: info.label, file: name, size: st.size, warnings: check.problems.length ? check.problems : undefined });
    return { ok, file: name, size: st.size, problems: check.problems, pageFiles: st2 ? st2.files : [], message: ok ? `Placed "${name}" in "${info.label}". Press the site's own Upload/Next button when ready.` : 'The page did not accept the file.' };
  }

  return { prepare, pick };
}

module.exports = { createUploader };
