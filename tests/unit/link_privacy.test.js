'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { stripTrackingParams } = require('../../src/shared/linkPrivacy');

test('removes known trackers and preserves unrelated query bytes and the fragment', () => {
  assert.equal(
    stripTrackingParams('https://example.com/?a=a%20b&utm_medium=referral&a=2&FBCLID=random#section'),
    'https://example.com/?a=a%20b&a=2#section',
  );
  assert.equal(stripTrackingParams('https://example.com/?%75tm_source=news'), 'https://example.com/');
  assert.equal(stripTrackingParams('https://example.com/?q=normal'), null);
});

test('leaves recognizable signed and sign-in URLs intact', () => {
  for (const query of ['X-Amz-Signature=abc', 'X-Goog-Credential=abc', 'authToken=abc', 'access_token=abc', 'code=abc', 'key-pair-id=abc', 'state=abc', 'malformed%ZZ=abc']) {
    assert.equal(stripTrackingParams('https://example.com/?utm_source=test&' + query), null);
  }
  assert.equal(stripTrackingParams('file:///downloads/?utm_source=test'), null);
});
