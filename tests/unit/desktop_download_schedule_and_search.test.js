'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { canStartDownload, normalizeSchedule } = require('../../src/shared/downloadSchedule');
const { downloadCategory } = require('../../src/shared/downloadTools');
const { searchQuickAnswer } = require('../../src/shared/searchQuickAnswer');

const at = (hour, minute) => new Date(2026, 11, 2, hour, minute);

test('download windows honor local boundaries, including windows that cross midnight', () => {
  const overnight = normalizeSchedule(null, { enabled: true, start: '23:00', end: '07:00' });
  assert.equal(canStartDownload(overnight, at(22, 59)), false);
  assert.equal(canStartDownload(overnight, at(23, 0)), true);
  assert.equal(canStartDownload(overnight, at(0, 0)), true);
  assert.equal(canStartDownload(overnight, at(6, 59)), true);
  assert.equal(canStartDownload(overnight, at(7, 0)), false);
  const day = normalizeSchedule(overnight, { start: '08:20', end: '15:30' });
  assert.equal(canStartDownload(day, at(8, 20)), true);
  assert.equal(canStartDownload(day, at(15, 30)), false);
  assert.equal(canStartDownload(normalizeSchedule(day, { enabled: false }), at(15, 30)), true);
  assert.equal(normalizeSchedule(day, { start: '24:00' }).start, '08:20');
  assert.equal(normalizeSchedule(day, { start: day.end }).enabled, false);
});

test('instant answers convert compatible units and leave ordinary queries to web search', () => {
  assert.equal(searchQuickAnswer('2 km to miles').text, '2 km = 1.242742384 mi');
  assert.equal(searchQuickAnswer('Convert 12 in in ft?').text, '12 in = 1 ft');
  assert.equal(searchQuickAnswer('2 acres to square feet').text, '2 acres = 87,120 ft²');
  assert.equal(searchQuickAnswer('3 kg to miles'), null);
  assert.equal(searchQuickAnswer('how do I convert 3 kg to grams'), null);
});

test('category folders are picked only for known file extensions', () => {
  assert.equal(downloadCategory('Photo.JPG'), 'Images');
  assert.equal(downloadCategory('archive.tar.gz'), 'Archives');
  assert.equal(downloadCategory('invoice.pdf'), 'Documents');
  assert.equal(downloadCategory('invoice.pdf.exe'), null);
  assert.equal(downloadCategory('README'), null);
});
