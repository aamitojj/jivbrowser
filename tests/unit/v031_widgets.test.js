'use strict';
const test = require('node:test');
const assert = require('node:assert');
const w = require('../../src/shared/widgets');
const m = require('../../src/shared/matcher');
const safety = require('../../src/shared/safety');

test('portal date formats by host', () => {
  assert.strictEqual(w.portalDateFormat('https://indianvisaonline.gov.in/evisa/'), 'DD/MM/YYYY');
  assert.strictEqual(w.portalDateFormat('https://ceac.state.gov/GenNIV/'), 'DD-MMM-YYYY');
  assert.strictEqual(w.portalDateFormat('https://www.canada.ca/en/x'), 'YYYY-MM-DD');
  assert.strictEqual(w.portalDateFormat('https://www.gov.uk/apply'), 'SPLIT');
  assert.strictEqual(w.portalDateFormat('https://example.com/'), null);
});

test('format from hints (placeholders, examples, other languages)', () => {
  assert.strictEqual(w.formatFromHint('dd/mm/yyyy'), 'DD/MM/YYYY');
  assert.strictEqual(w.formatFromHint('Format: DD.MM.YYYY'), 'DD.MM.YYYY');
  assert.strictEqual(w.formatFromHint('JJ/MM/AAAA'), 'DD/MM/YYYY');
  assert.strictEqual(w.formatFromHint('For example, 27 3 2007'), 'SPLIT');
  assert.strictEqual(w.formatFromHint('For example, 10 Dec 2026'), 'DD MMM YYYY');
  assert.strictEqual(w.formatFromHint('mm/dd/yyyy'), 'MM/DD/YYYY');
});

test('formatDate / parseDate round-trip', () => {
  for (const f of ['DD/MM/YYYY', 'MM/DD/YYYY', 'DD.MM.YYYY', 'DD MMM YYYY', 'DD-MMM-YYYY', 'YYYY-MM-DD']) {
    const s = w.formatDate('1990-03-14', f);
    assert.strictEqual(w.parseDate(s, f), '1990-03-14', `${f} -> ${s}`);
  }
  assert.strictEqual(w.formatDate('2026-12-10', 'DD MMM YYYY'), '10 Dec 2026');
});

test('date part options match numbers or month names', () => {
  const months = ['Jan', 'Feb', 'Mar'].map((t, i) => ({ value: String(i + 1), text: t }));
  assert.strictEqual(w.datePartOption(months, 'MM', '2019-03-05').value, '3');
  const days = [1, 2, 3, 4, 5].map((d) => ({ value: String(d), text: String(d) }));
  assert.strictEqual(w.datePartOption(days, 'DD', '2019-03-05').value, '5');
  const full = ['January', 'February', 'March'].map((t) => ({ value: t.toUpperCase(), text: t }));
  assert.strictEqual(w.datePartOption(full, 'MM', '2019-03-05').value, 'MARCH');
});

test('dateFormatFor: hint beats portal, split parts, readonly datepicker allowed', () => {
  assert.strictEqual(m.dateFormatFor({ kind: 'text', label: 'Arrival', dateHint: 'For example, 10 Dec 2026' }), 'DD MMM YYYY');
  assert.strictEqual(m.dateFormatFor({ kind: 'text', label: 'Arrival', portalDate: 'DD/MM/YYYY' }), 'DD/MM/YYYY');
  assert.strictEqual(m.dateFormatFor({ kind: 'text', label: 'Day', id: 'passport-expiry-day' }), 'DD');
  assert.strictEqual(m.dateFormatFor({ kind: 'text', type: 'date' }), 'YYYY-MM-DD');
  const issueMonth = { kind: 'select', label: 'Month', id: 'issueMonth', name: 'issueMonth', options: ['Jan', 'Feb', 'Mar', 'Apr'].map((t, i) => ({ value: String(i + 1), text: t })) };
  assert.strictEqual(m.valueFor(issueMonth, 'passportIssueDate', { passportIssueDate: '2019-03-05' }), '3');
  assert.strictEqual(safety.fieldBlockedReason({ kind: 'text', readOnly: true, widget: 'datepicker' }), null);
  assert.ok(safety.fieldBlockedReason({ kind: 'text', readOnly: true }));
  assert.ok(/chosen by you/.test(safety.fieldBlockedReason({ kind: 'file' })));
  const plan = m.heuristicPlan([{ fid: 'a', kind: 'text', label: 'Date of birth', readOnly: true, widget: 'datepicker', placeholder: 'dd/mm/yyyy' }, { fid: 'b', kind: 'text', label: 'Surname', readOnly: true }], { dateOfBirth: '1990-03-14', surname: 'DOE' });
  assert.deepStrictEqual(plan.map((p) => [p.fid, p.value]), [['a', '14/03/1990']]);
});

test('file hints, checks, dialog filters and suggestions', () => {
  assert.strictEqual(w.sizeLimitFrom('Upload (PDF, max 2 MB)'), 2 * 1048576);
  assert.strictEqual(w.sizeLimitFrom('JPEG up to 240 KB'), 240 * 1024);
  assert.strictEqual(w.sizeLimitFrom('Upload a photo'), null);
  assert.deepStrictEqual(w.parseAccept('.pdf, image/jpeg'), { exts: ['pdf'], mimes: ['image/jpeg'] });
  const h = w.fileHints({ label: 'Upload bank statement (PDF, max 2 MB)', accept: '.pdf' });
  assert.strictEqual(h.docType, 'bank_statement');
  assert.strictEqual(h.maxBytes, 2097152);
  assert.ok(w.checkFile({ name: 'a.pdf', size: 1000 }, h).ok);
  assert.ok(!w.checkFile({ name: 'a.pdf', size: 3e6 }, h).ok);
  assert.ok(w.checkFile({ name: 'a.exe', size: 10 }, h).blocked);
  assert.ok(/accepts/.test(w.checkFile({ name: 'a.png', size: 10 }, h).problems[0]));
  const ph = w.fileHints({ label: 'Passport photo', accept: 'image/jpeg' });
  assert.deepStrictEqual(w.dialogFilters(ph)[0].extensions.sort(), ['jpeg', 'jpg']);
  const sug = w.suggestFiles(h, [
    { id: '1', name: 'stmt.pdf', size: 900, docType: 'bank_statement', filePath: '/x/stmt.pdf' },
    { id: '2', name: 'tool.exe', size: 9, docType: 'other', filePath: '/x/tool.exe' },
    { id: '3', name: 'pasted.pdf', size: 9, docType: 'bank_statement' },
  ]);
  assert.deepStrictEqual(sug.map((s) => s.id), ['1']);
});
