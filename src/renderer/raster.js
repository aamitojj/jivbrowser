// Jiv PDF rasteriser: runs in a hidden, sandboxed window with no preload and no network (main blocks all
// non-file requests). Renders PDF pages that have no text layer to PNG so they can be OCR'd. Rendering only:
// no scripting, no forms, no links, no annotations are executed.
import * as pdfjs from '../../node_modules/pdfjs-dist/legacy/build/pdf.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../../node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url).href;
let doc = null;

window.jivOpen = async (b64) => {
  if (doc) { await doc.destroy(); doc = null; }
  const bin = atob(b64); const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  doc = await pdfjs.getDocument({ data, isEvalSupported: false, enableXfa: false, disableFontFace: false, verbosity: 0, stopAtErrors: false }).promise;
  return doc.numPages;
};

window.jivRender = async (pageNo, maxWidth = 2000) => {
  const page = await doc.getPage(pageNo);
  const v1 = page.getViewport({ scale: 1 });
  const scale = Math.max(1, Math.min(4, maxWidth / v1.width));
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: false });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
  page.cleanup();
  return { page: pageNo, width: canvas.width, height: canvas.height, png: canvas.toDataURL('image/png') };
};

window.jivClose = async () => { if (doc) { await doc.destroy(); doc = null; } return true; };
window.jivReady = true;
