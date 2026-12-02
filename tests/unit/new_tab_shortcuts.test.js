'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { merge } = require('../../src/shared/browserSettings');

test('validates shortcuts and keeps them when the display mode changes', () => {
  const { newTabShortcuts } = merge({}, {
    newTabShortcuts: {
      mode: 'visited',
      items: [
        { url: 'https://example.com', title: ' Example ' },
        { url: 'https://example.org/news' },
        { url: 'https://example.com/', title: 'Duplicate' },
        { url: 'https://name:pass@example.net' },
        { url: 'file:///example.txt' },
        null,
      ],
      dismissed: ['https://example.net/path', 'https://example.net/other', 'jiv://downloads'],
    },
  });
  assert.deepEqual(newTabShortcuts, {
    mode: 'visited',
    items: [
      { url: 'https://example.com/', title: 'Example' },
      { url: 'https://example.org/news', title: 'example.org' },
    ],
    dismissed: ['https://example.net'],
  });
  assert.deepEqual(merge({ newTabShortcuts }, { newTabShortcuts: { mode: 'hidden' } }).newTabShortcuts, {
    ...newTabShortcuts, mode: 'hidden',
  });
  assert.equal(merge({}).newTabShortcuts.mode, 'custom');
});
