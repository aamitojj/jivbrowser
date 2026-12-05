'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const { pageOffice, plainText, pdfHtml } = require('../../src/main/pageExport');

test('page export writes native Office files and keeps untrusted spreadsheet data as text', async () => {
  const page = { title: 'Page & title', url: 'https://example.test/', blocks: ['Text below the fold'], tables: [[['=1+2', '<script>']]], truncated: true };
  const word = await JSZip.loadAsync(await pageOffice(page, 'docx'));
  const sheet = await JSZip.loadAsync(await pageOffice(page, 'xlsx'));
  const document = await word.file('word/document.xml').async('string');
  const table = await sheet.file('xl/worksheets/sheet2.xml').async('string');
  assert.match(document, /Page &amp; title/);
  assert.match(document, /<w:tblGrid>/);
  assert.match(table, /t="inlineStr".*?=1\+2/);
  assert.doesNotMatch(table, /<f>/);
  assert.match(plainText(page), /exceeded the capture limit/);
  assert.match(pdfHtml(page), /&lt;script&gt;/);
  assert.doesNotMatch(pdfHtml(page), /<script>/);
});
