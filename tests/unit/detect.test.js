'use strict';
const test = require('node:test'); const assert = require('node:assert');
const D = require('../../src/shared/detect');

function fakeFetch(routes) {
  return async (url) => {
    const u = new URL(url); const key = `${u.port}${u.pathname}`;
    if (!(key in routes)) throw Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const body = routes[key];
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
}

test('detects running Ollama, LM Studio and llama.cpp by port', async () => {
  const fetch = fakeFetch({
    '11434/api/tags': { models: [{ name: 'qwen2.5:7b' }] },
    '1234/v1/models': { data: [{ id: 'lmstudio-community/gemma' }] },
    '8080/v1/models': { data: [{ id: 'model.gguf' }] }, '8080/props': { default_generation_settings: {}, total_slots: 1 },
  });
  const r = await D.detectLocalAI({ fetch, platform: 'linux', env: {} });
  const by = Object.fromEntries(r.found.map((f) => [f.presetId, f]));
  assert.deepStrictEqual(by.ollama.models, ['qwen2.5:7b']); assert.strictEqual(by.ollama.baseUrl, 'http://127.0.0.1:11434');
  assert.strictEqual(by.lmstudio.baseUrl, 'http://127.0.0.1:1234/v1');
  assert.ok(by.llamacpp, 'llama.cpp identified on 8080');
  assert.ok(!by.localai);
});

test('8080 without /props is LocalAI; 8000 with /version is vLLM', async () => {
  const fetch = fakeFetch({ '8080/v1/models': { data: [{ id: 'gpt-4' }] }, '8000/v1/models': { data: [{ id: 'meta-llama/x' }] }, '8000/version': { version: '0.6.0' } });
  const r = await D.detectLocalAI({ fetch, platform: 'linux', env: {} });
  const ids = r.found.map((f) => f.presetId);
  assert.ok(ids.includes('localai')); assert.ok(ids.includes('vllm'));
});

test('Windows: installed-but-not-running via registry, paths and tasklist', async () => {
  const fetch = fakeFetch({});
  const exec = async (c, args = []) => { const cmd = [c, ...args].join(' ');
    if (/tasklist/i.test(cmd)) return '"Image Name","PID","Session Name","Session#","Mem Usage"\r\n"LM Studio.exe","1234","Console","1","200,000 K"\r\n';
    if (/reg query/i.test(cmd)) return 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Jan\r\n    DisplayName    REG_SZ    Jan\r\n';
    if (/where/i.test(cmd)) throw new Error('not found');
    return '';
  };
  const env = { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', USERPROFILE: 'C:\\Users\\u', ProgramFiles: 'C:\\Program Files' };
  const exists = (p) => /Programs\\Ollama\\ollama\.exe$/i.test(p);
  const r = await D.detectLocalAI({ fetch, platform: 'win32', env, exec, exists });
  const by = Object.fromEntries(r.found.map((f) => [f.presetId, f]));
  assert.ok(by.ollama && by.ollama.running === false, 'ollama installed');
  assert.ok(by.lmstudio, 'lm studio process'); assert.ok(by.jan, 'jan registry');
  assert.ok(by.ollama.hint);
});

test('parsers', () => {
  assert.deepStrictEqual(D.parseTasklist('"ollama.exe","1","C","1","1 K"\n"x.exe","2","C","1","1 K"').map((x) => x.toLowerCase()), ['ollama.exe', 'x.exe']);
  assert.deepStrictEqual(D.parseRegDisplayNames('    DisplayName    REG_SZ    GPT4All\n    DisplayName    REG_SZ    Foo Bar'), ['GPT4All', 'Foo Bar']);
});
