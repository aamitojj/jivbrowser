'use strict';

const JSZip = require('jszip');

// This function is serialized and runs in the web page's isolated world.
/* global document, getComputedStyle, NodeFilter */
function readPage() {
  const root = document.body;
  if (!root) return { blocks: [], tables: [], truncated: false };
  const excluded = 'script,style,noscript,template,input,textarea,select,[contenteditable]:not([contenteditable="false"]),[hidden]';
  const visibility = new WeakMap();
  const visible = (el) => {
    if (!visibility.has(el)) {
      const style = getComputedStyle(el);
      visibility.set(el, style.visibility === 'visible' && el.getClientRects().length > 0 && !el.closest(excluded));
    }
    return visibility.get(el);
  };
  let remaining = 1500000;
  let truncated = false;
  const limit = (value) => {
    const text = value.slice(0, remaining);
    if (text.length < value.length) truncated = true;
    remaining -= text.length;
    return text;
  };
  const blocks = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  let lastBlock;
  while ((node = walker.nextNode())) {
    const el = node.parentElement;
    if (!el || el.closest('table') || !visible(el)) continue;
    const value = node.nodeValue.replace(/\s+/g, ' ');
    if (!value.trim()) continue;
    if (!remaining || blocks.length === 20000) { truncated = true; break; }
    const block = el.closest('p,li,div,h1,h2,h3,h4,h5,h6,pre,section,article,blockquote,dt,dd') || el;
    if (block === lastBlock) blocks[blocks.length - 1] += limit(value);
    else blocks.push(limit(value.trimStart()));
    lastBlock = block;
  }
  const tables = [];
  let cells = 0;
  for (const table of root.querySelectorAll('table')) {
    if (!visible(table)) continue;
    if (tables.length === 50 || !remaining || cells === 50000) { truncated = true; break; }
    const rows = [];
    const spans = [];
    for (const row of table.rows) {
      if (!visible(row)) continue;
      if (!remaining || cells === 50000) { truncated = true; break; }
      const values = [];
      let column = 0;
      for (const cell of row.cells) {
        if (!visible(cell)) continue;
        while (column < 200 && spans[column] > rows.length) column++;
        if (column === 200 || cells === 50000 || !remaining) { truncated = true; break; }
        const textNodes = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        const fragments = [];
        let size = 0;
        let textNode;
        while ((textNode = textNodes.nextNode())) {
          const parent = textNode.parentElement;
          if (!visible(parent) || parent.closest('table') !== table) continue;
          const value = textNode.nodeValue.replace(/\s+/g, ' ');
          fragments.push(value.slice(0, remaining - size));
          size += value.length;
          if (size > remaining) { truncated = true; break; }
        }
        const input = fragments.join('').trim();
        if (input.length > 32767) truncated = true;
        values[column] = limit(input.slice(0, 32767));
        cells++;
        const width = Math.min(cell.colSpan, 200 - column);
        for (let i = 0; i < width; i++) spans[column + i] = rows.length + Math.max(1, cell.rowSpan);
        column += width;
      }
      if (values.length) rows.push(Array.from(values, (value) => value || ''));
    }
    if (rows.length) tables.push(rows);
  }
  return { blocks, tables, truncated };
}

// eslint-disable-next-line no-control-regex -- XML 1.0 allows only tab, LF and CR among ASCII control characters.
const xml = (value) => String(value).replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const header = '<?xml version="1.0" encoding="UTF-8"?>';
const pkg = 'http://schemas.openxmlformats.org/package/2006';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const office = 'application/vnd.openxmlformats-officedocument';
const notice = 'Part of the page exceeded the capture limit.';
const heading = (page) => [page.title, page.url, ...(page.truncated ? [notice] : [])];
function plainText(page) {
  return [...heading(page), ...page.blocks, ...page.tables.map((rows, i) => ['Table ' + (i + 1), ...rows.map((row) => row.join('\t'))].join('\n'))].join('\n');
}

function pdfHtml(page) {
  return '<!doctype html><meta charset="utf-8"><style>body{font:11pt sans-serif;overflow-wrap:anywhere}h1{font-size:18pt}p,td{white-space:pre-wrap}table{border-collapse:collapse;width:100%;table-layout:fixed}td{border:1px solid #bbb;padding:4px}</style>' +
    '<h1>' + xml(page.title) + '</h1>' + [...heading(page).slice(1), ...page.blocks].map((p) => '<p>' + xml(p) + '</p>').join('') +
    page.tables.map((rows, i) => '<h2>Table ' + (i + 1) + '</h2><table>' + rows.map((row) => '<tr>' + row.map((c) => '<td>' + xml(c) + '</td>').join('') + '</tr>').join('') + '</table>').join('');
}

const relationships = (items) => header + '<Relationships xmlns="' + pkg + '/relationships">' + items.map(([type, target], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/' + type + '" Target="' + target + '"/>').join('') + '</Relationships>';

function wordTable(rows, paragraph) {
  const width = Math.max(...rows.map((row) => row.length));
  const grid = '<w:tblGrid>' + '<w:gridCol/>'.repeat(width) + '</w:tblGrid>';
  return '<w:tbl>' + grid + rows.map((row) => '<w:tr>' +
    Array.from({ length: width }, (_, i) => '<w:tc>' + (row[i] || '').split('\n').map(paragraph).join('') + '</w:tc>').join('') +
    '</w:tr>').join('') + '</w:tbl>';
}

function pageOffice(page, format) {
  const zip = new JSZip();
  const parts = [];
  const add = (name, type, content) => { parts.push('<Override PartName="/' + name + '" ContentType="' + office + type + '+xml"/>'); zip.file(name, header + content); };
  if (format === 'docx') {
    const p = (v) => '<w:p><w:r><w:t xml:space="preserve">' + xml(v) + '</w:t></w:r></w:p>';
    const body = [...heading(page), ...page.blocks].flatMap((line) => line.split('\n').map(p)).join('') +
      page.tables.map((rows, i) => p('Table ' + (i + 1)) + wordTable(rows, p)).join('');
    add('word/document.xml', '.wordprocessingml.document.main', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + '</w:body></w:document>');
  } else if (format === 'xlsx') {
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const textRows = [...heading(page), ...page.blocks].flatMap((line) => {
      const chars = Array.from(line);
      const rows = [];
      for (let i = 0; i < chars.length; i += 16000) rows.push([chars.slice(i, i + 16000).join('')]);
      return rows;
    });
    const sheets = [textRows, ...page.tables];
    add('xl/workbook.xml', '.spreadsheetml.sheet.main', '<workbook xmlns="' + ns + '" xmlns:r="' + rel + '"><sheets>' + sheets.map((_, i) => '<sheet name="' + (i ? 'Table ' + i : 'Page text') + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>');
    sheets.forEach((rows, i) => {
      const data = rows.map((row) => '<row>' + row.map((value) => '<c t="inlineStr"><is><t xml:space="preserve">' + xml(Array.from(value).slice(0, 32767).join('')) + '</t></is></c>').join('') + '</row>').join('');
      add('xl/worksheets/sheet' + (i + 1) + '.xml', '.spreadsheetml.worksheet', '<worksheet xmlns="' + ns + '"><sheetData>' + data + '</sheetData></worksheet>');
    });
    zip.file('xl/_rels/workbook.xml.rels', relationships(sheets.map((_, i) => ['worksheet', 'worksheets/sheet' + (i + 1) + '.xml'])));
  } else throw new Error('Unsupported page export format.');
  zip.file('_rels/.rels', relationships([['officeDocument', format === 'docx' ? 'word/document.xml' : 'xl/workbook.xml']]));
  zip.file('[Content_Types].xml', header + '<Types xmlns="' + pkg + '/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' + parts.join('') + '</Types>');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { readPage, plainText, pdfHtml, pageOffice };
