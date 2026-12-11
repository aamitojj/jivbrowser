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

test('paraphrases, punctuation, contractions, and common typos preserve the intent', () => {
  const cases = {
    export: ['Can I turn this web page into a spread-sheet?', 'I want to copy a table into Excel.', 'Can you save the current tab as a Word doc?'],
    'ai-repair': ['Jiv won’t answer me.', 'The chatbot is broken and I am getting no reply from Jiv.', 'Jiv has stopped replying.'],
    'ai-setup': ['Where do I paste the Groq API key?', 'HOW DO I CONNECT GROQ?!'],
    'trade-ai': ['I would like to use Groq for Trade.', 'How do I choose the provider for Jiv Trade?'],
    watchlists: ['Jiv, where is my wathclist?', 'Please tell me how to add symbols to my watch-list.'],
    tabs: ['I closed a tab by accident. Can I get it back?', 'How can I bring back a closed tab?'],
    bookmarks: ['Is there a way to save this site for later?'],
    downloads: ['Where did the file I downloaded go?', 'Where do my dowloads go?'],
  };
  for (const [id, queries] of Object.entries(cases)) {
    for (const q of queries) assert.equal(findGuide(q)?.id, id, q);
  }
});

test('short follow-ups use only a known previous guide and track the next step', () => {
  assert.equal(findGuide('What should I do next?'), null);
  assert.equal(findGuide('What should I do next?', 'missing', 0), null);
  const one = findGuide('What should I do next?', 'export', 0);
  assert.equal(one.step, 1);
  const two = findGuide('Then what?', one.id, one.step);
  assert.equal(two.step, 2);
  assert.match(two.steps[0], /save location/);
  assert.equal(findGuide('Please explain step three.', two.id).step, 3);
  assert.equal(findGuide('Next step', two.id, 3).finished, true);
  assert.equal(findGuide('How do tides work?', two.id, two.step), null);
});

test('two different help questions ask for a topic and ordinary conversation stays with AI', () => {
  const mixed = findGuide('Can I export this page to PDF? And how do I make a watchlist in Trade?');
  assert.deepEqual(mixed?.choices?.map((item) => item.id), ['export', 'watchlists']);
  for (const q of [
    'Write a short story about opening a private window.',
    'Translate the following sentence: open the watchlist.',
    'What stocks should I buy with this watchlist?',
    'Buy INFY in paper mode and show me the watchlist.',
    'I do not want to export a page. I just want to bookmark it.',
    'How do I export this page to PDF? What is the temperature on Mars?',
  ]) assert.equal(findGuide(q), null, q);
});

test('Zerodha setup follow-ups stay with the setup guide and keep keys out of chat', () => {
  const setup = findGuide('how to connect zerodha API');
  assert.equal(setup.id, 'kite');
  for (const query of ['can you add it', 'Could you set it up for me?', 'Where do I paste the API secret?']) {
    const result = findGuide(query, setup.id);
    assert.equal(result?.id, 'kite', query);
    assert.match(result.steps.join(' '), /Open Zerodha setup.*Keep both out of chat/);
  }
  assert.equal(findGuide('can you add it'), null);
  assert.equal(findGuide('can you add it', 'export'), null);
  assert.equal(findGuide('Can you add it to my visa application?', setup.id), null);
  assert.equal(findGuide('Buy 1 INFY in paper mode', setup.id), null);
  assert.equal(findGuide('How do I connect Groq?', setup.id)?.id, 'ai-setup');
});
