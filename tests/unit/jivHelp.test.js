'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findGuide, guideDirectory } = require('../../src/shared/jivHelp');
const { assertChannelAllowed } = require('../../src/main/ipcGate');

test('product help can answer in Normal mode while general AI chat is still gated', () => {
  const mode = { isAssisted: () => false };
  assert.doesNotThrow(() => assertChannelAllowed(mode, 'help:guide', []));
  assert.throws(() => assertChannelAllowed(mode, 'chat:send', []), { code: 'AI_MODE_OFF' });
  for (const [query, id] of [
    ['Where is the watchlist in Jiv Trade?', 'watchlists'],
    ['How do I connect Groq?', 'ai-setup'],
    ['The Jiv bot is not answering', 'ai-repair'],
    ['How do I export this page to PDF?', 'export'],
    ['How to open Jiv ITR?', 'itr'],
  ]) assert.equal(findGuide(query)?.id, id, query);
});

test('guide directory is readable and leaves unrelated requests and order commands alone', () => {
  const guides = guideDirectory();
  assert.ok(guides.length >= 15 && guides.every((g) => g.steps.length && !('match' in g)));
  for (const query of ['Buy 1 INFY in paper mode', 'What should I buy today?', 'What documents do I need for a Canada visa?', 'Explain how tides work.']) {
    assert.equal(findGuide(query), null, query);
  }
});
