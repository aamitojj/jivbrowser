'use strict';
const test = require('node:test'); const assert = require('node:assert'); const http = require('node:http');
const P = require('../../src/shared/providers');

function server(handler) {
  return new Promise((res) => {
    const seen = [];
    const s = http.createServer((req, resp) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { const r = { method: req.method, url: req.url, headers: req.headers, body: b ? JSON.parse(b) : null }; seen.push(r); const out = handler(r); resp.writeHead(out.status || 200, { 'content-type': 'application/json' }); resp.end(JSON.stringify(out.body)); }); });
    s.listen(0, '127.0.0.1', () => res({ s, seen, url: `http://127.0.0.1:${s.address().port}` }));
  });
}
const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }];

test('openai-compatible chat + models', async () => {
  const srv = await server((r) => (r.url.endsWith('/models') ? { body: { data: [{ id: 'm1' }, { id: 'm2' }] } } : { body: { choices: [{ message: { content: 'hello' } }] } }));
  const prov = { type: 'openai', baseUrl: srv.url + '/v1', model: 'm1', jsonMode: true };
  const r = await P.chat(prov, 'sk-test', msgs, { json: true });
  assert.strictEqual(r.text, 'hello');
  const req = srv.seen[0];
  assert.strictEqual(req.url, '/v1/chat/completions'); assert.strictEqual(req.headers.authorization, 'Bearer sk-test');
  assert.deepStrictEqual(req.body.response_format, { type: 'json_object' });
  assert.deepStrictEqual(await P.listModels(prov, 'sk-test'), ['m1', 'm2']);
  srv.s.close();
});

test('anthropic shape', async () => {
  const srv = await server(() => ({ body: { content: [{ type: 'text', text: 'claude says' }] } }));
  const r = await P.chat({ type: 'anthropic', baseUrl: srv.url, model: 'claude-x' }, 'ak', msgs, {});
  assert.strictEqual(r.text, 'claude says');
  const q = srv.seen[0];
  assert.strictEqual(q.url, '/v1/messages'); assert.strictEqual(q.headers['x-api-key'], 'ak'); assert.strictEqual(q.headers['anthropic-version'], '2023-06-01');
  assert.strictEqual(q.body.system, 'sys'); assert.deepStrictEqual(q.body.messages, [{ role: 'user', content: 'hi' }]);
  srv.s.close();
});

test('gemini shape', async () => {
  const srv = await server(() => ({ body: { candidates: [{ content: { parts: [{ text: 'gem' }] } }] } }));
  const r = await P.chat({ type: 'gemini', baseUrl: srv.url, model: 'gemini-x' }, 'gk', msgs, { json: true });
  assert.strictEqual(r.text, 'gem');
  const q = srv.seen[0];
  assert.match(q.url, /\/v1beta\/models\/gemini-x:generateContent/); assert.strictEqual(q.headers['x-goog-api-key'], 'gk');
  assert.ok(q.body.systemInstruction); assert.strictEqual(q.body.contents[0].role, 'user');
  srv.s.close();
});

test('ollama shape', async () => {
  const srv = await server((r) => (r.url === '/api/tags' ? { body: { models: [{ name: 'llama3.2:3b' }] } } : { body: { message: { content: 'local' } } }));
  const prov = { type: 'ollama', baseUrl: srv.url, model: 'llama3.2:3b' };
  assert.strictEqual((await P.chat(prov, null, msgs, { json: true })).text, 'local');
  assert.strictEqual(srv.seen[0].url, '/api/chat'); assert.strictEqual(srv.seen[0].body.stream, false); assert.strictEqual(srv.seen[0].body.format, 'json');
  assert.deepStrictEqual(await P.listModels(prov), ['llama3.2:3b']);
  srv.s.close();
});

test('azure shape', async () => {
  const srv = await server(() => ({ body: { choices: [{ message: { content: 'az' } }] } }));
  await P.chat({ type: 'azure', baseUrl: srv.url, deployment: 'dep1', apiVersion: '2024-10-21' }, 'azk', msgs, {});
  assert.match(srv.seen[0].url, /^\/openai\/deployments\/dep1\/chat\/completions\?api-version=2024-10-21/);
  assert.strictEqual(srv.seen[0].headers['api-key'], 'azk');
  srv.s.close();
});

test('errors are surfaced without leaking key', async () => {
  const srv = await server(() => ({ status: 401, body: { error: { message: 'bad key' } } }));
  await assert.rejects(P.chat({ type: 'openai', baseUrl: srv.url, model: 'x' }, 'sk-SECRET', msgs, {}), (e) => { assert.ok(!String(e.message).includes('sk-SECRET')); return /401|bad key/.test(e.message); });
  srv.s.close();
});

test('missing model is reported', async () => {
  await assert.rejects(P.chat({ type: 'openai', baseUrl: 'http://127.0.0.1:9', model: '' }, null, msgs, {}), /model/i);
});

test('parseJsonLoose', () => {
  assert.deepStrictEqual(P.parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepStrictEqual(P.parseJsonLoose('Sure! {"a":2} hope that helps'), { a: 2 });
  assert.strictEqual(P.parseJsonLoose('nope'), null);
});

test('local detection of provider', () => {
  assert.ok(P.isLocalProvider({ type: 'openai', baseUrl: 'http://127.0.0.1:1234/v1' }));
  assert.ok(P.isLocalProvider({ type: 'ollama', baseUrl: 'http://localhost:11434' }));
  assert.ok(!P.isLocalProvider({ type: 'openai', baseUrl: 'https://api.openai.com/v1' }));
});
