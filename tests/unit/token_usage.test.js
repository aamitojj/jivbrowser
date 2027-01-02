'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTokenUsage, normalizeUsage } = require('../../src/shared/tokenUsage');
const { chat, setUsageTracker } = require('../../src/shared/providers');
test('normalizes OpenAI, Anthropic cached input, Gemini thinking, Ollama metadata without double counting', () => {
  assert.deepEqual(normalizeUsage({ prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 }), { input: 8, output: 3, total: 11 });
  assert.deepEqual(normalizeUsage({ input_tokens: 4, cache_read_input_tokens: 20, cache_creation_input_tokens: 2, output_tokens: 3 }), { input: 26, output: 3, total: 29 });
  assert.deepEqual(normalizeUsage({ promptTokenCount: 10, candidatesTokenCount: 3, thoughtsTokenCount: 2, totalTokenCount: 15 }), { input: 10, output: 5, total: 15 });
  assert.equal(normalizeUsage({ prompt_tokens: -1, completion_tokens: '5' }).total, null);
});
test('durable count per provider/model/feature, distinguishes reported, estimated, partial and failed unknown; no prompt or key persisted', async () => {
  let saved = []; const now = () => Date.parse('2027-01-02T12:00:00Z');
  const ledger = createTokenUsage({ load: () => saved, save: rows => { saved = JSON.parse(JSON.stringify(rows)); }, now });
  const p = { id: 'o', name: 'OpenAI', type: 'openai', model: 'm' };
  const msgs = [{ role: 'user', content: 'PRIVATE_TEXT' }];
  await ledger.track(async () => ({ text: 'PRIVATE_REPLY', usage: { prompt_tokens: 10, completion_tokens: 5 } }), p, 'PRIVATE_KEY', msgs, { usageFeature: 'trade' });
  await ledger.track(async () => ({ text: 'abcd' }), p, 'PRIVATE_KEY', msgs, { usageFeature: 'trade' });
  await assert.rejects(ledger.track(async () => { throw Object.assign(new Error('network'), { partial: 'abcd' }); }, p, '', msgs, { usageFeature: 'trade' }));
  await assert.rejects(ledger.track(async () => { throw new Error('network'); }, p, '', msgs, { usageFeature: 'trade' }));
  await ledger.track(async () => ({ text: 'x' }), { ...p, model: 'other' }, '', msgs);
  await ledger.track(async () => ({ text: 'mock' }), { type: 'mock' }, '', msgs);
  const st = createTokenUsage({ load: () => saved, now }).status();
  assert.equal(st.rows.length, 2);
  const r = st.rows.find(r => r.feature === 'trade');
  assert.equal(r.requests, 4); assert.equal(r.failed, 2); assert.equal(r.reportedTotal, 15); assert.equal(r.estimatedRequests, 2); assert.equal(r.unknownRequests, 1);
  assert.ok(r.estimatedInput > 0 && r.estimatedOutput > 0);
  assert.ok(!JSON.stringify(saved).includes('PRIVATE_'));
});
test('streaming Anthropic retains input and final output counts; OpenAI requests exact streaming metadata', async () => {
  const stream = (lines) => new Response(lines.map(x => 'data: ' + JSON.stringify(x) + '\n\n').join(''), { status: 200 });
  const a = await chat({ type: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude' }, 'key', [{ role: 'user', content: 'hi' }], { onToken() {}, fetch: async () => stream([
    { type: 'message_start', message: { usage: { input_tokens: 20 } } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } },
    { type: 'message_delta', usage: { output_tokens: 7 } },
    { type: 'message_stop' }
  ]) });
  assert.equal(normalizeUsage(a.usage).total, 27);
  const o = await chat({ type: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'x' }, 'key', [{ role: 'user', content: 'hi' }], { onToken() {}, fetch: async (_u, req) => {
    assert.deepEqual(JSON.parse(req.body).stream_options, { include_usage: true });
    return stream([{ choices: [{ delta: { content: 'ok' } }] }, { choices: [], usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 } }]);
  } });
  assert.equal(normalizeUsage(o.usage).total, 8);
});

test('provider boundary tracks one attempt and exposes provisional stream estimate without double counting', async () => {
  const usage = createTokenUsage();
  const p = { id: 'a', name: 'A', model: 'model', type: 'openai', baseUrl: 'https://api.openai.com/v1' };
  setUsageTracker(usage);
  let inFlight = [];
  try {
    const r = await chat(p, 'key', [{ role: 'user', content: 'hi' }], { usageFeature: 'browser', onToken: () => {
      inFlight = usage.status().active;
    }, fetch: async () => new Response('data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}\n\ndata: [DONE]\n\n') });
    assert.equal(r.text, 'hello'); assert.equal(inFlight.length, 1); assert.ok(inFlight[0].estimatedOutput > 0); assert.equal(usage.status().active.length, 0);
    assert.equal(usage.status().rows[0].requests, 1); assert.equal(usage.status().rows[0].reportedTotal, 7);
  } finally { setUsageTracker(null); }
});
