'use strict';
// v0.7.2 local-AI helper (main process only): hardware detection, Ollama status and
// model pull via the Ollama HTTP API (/api/pull, NDJSON progress). No shell strings:
// execFile with fixed argv and short timeouts. Everything is injectable for tests.
const os = require('os');
const { execFile } = require('child_process');
const ac = require('../shared/aiConnect');

const OLLAMA = 'http://127.0.0.1:11434';

function run(exec, file, args, timeoutMs) {
  return new Promise((resolve) => {
    try {
      exec(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => resolve(err ? '' : String(stdout || '')));
    } catch { resolve(''); }
  });
}

async function detectHardware(deps = {}) {
  const exec = deps.exec || execFile; const platform = deps.platform || process.platform;
  const totalmem = deps.totalmem || os.totalmem; const cpus = deps.cpus || os.cpus;
  const ramGB = ac.ramGBFromBytes(totalmem());
  let wmi = [];
  if (platform === 'win32') {
    const out = await run(exec, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress'], 8000);
    wmi = ac.parseVideoControllers(out);
  } else if (platform === 'linux') {
    const out = await run(exec, 'lspci', [], 3000);
    wmi = out.split('\n').filter((l) => /VGA|3D controller/i.test(l)).map((l) => { const name = l.replace(/^.*?:\s*/, '').replace(/^.*?controller:\s*/i, '').trim(); return { name, vramGB: 0, dedicated: ac.isDedicatedName(name), source: 'lspci' }; });
  }
  const smi = ac.parseNvidiaSmi(await run(exec, platform === 'win32' ? 'nvidia-smi.exe' : 'nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], 5000));
  const gpus = ac.mergeGpus(wmi, smi);
  let cpu = ''; try { const c = cpus(); cpu = c && c[0] ? `${c[0].model.trim()} · ${c.length} threads` : ''; } catch { /* ignore */ }
  return { ramGB, gpus, cpu, platform };
}

async function ollamaStatus(fetchImpl, baseUrl = OLLAMA) {
  const get = async (p) => { const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 2500); try { const r = await fetchImpl(baseUrl + p, { signal: ctrl.signal }); return r.ok ? await r.json() : null; } catch { return null; } finally { clearTimeout(t); } };
  const v = await get('/api/version');
  if (!v) return { running: false, version: null, models: [] };
  const tags = await get('/api/tags');
  return { running: true, version: v.version || '', models: ((tags && tags.models) || []).map((m) => m.name || m.model).filter(Boolean) };
}

// Streams /api/pull. onProgress({status,total,completed,pct}). Resolves when "success".
async function pullModel(fetchImpl, model, { baseUrl = OLLAMA, onProgress = () => {}, signal } = {}) {
  if (!ac.validModelName(model)) throw new Error('Invalid model name');
  const res = await fetchImpl(baseUrl + '/api/pull', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, stream: true }), signal });
  if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status}`);
  let buf = ''; let last = null;
  const handle = (line) => { if (!line.trim()) return; const p = ac.pullProgress(line); if (!p) return; if (p.status === 'error') throw new Error(p.error); last = p; onProgress(p); };
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader(); const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i; while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 1); }
    }
  } else { buf = await res.text(); }
  for (const l of buf.split('\n')) handle(l);
  if (!last || last.status !== 'success') throw new Error('Download did not finish (Ollama stopped before "success")');
  return { ok: true, model };
}

// Fake Ollama used by the smoke test (no network): reports a 16 GB PC with an RTX 3060.
function smokeFakes() {
  const state = { models: [] };
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    const json = (o) => ({ ok: true, status: 200, json: async () => o, text: async () => JSON.stringify(o) });
    if (u.endsWith('/api/version')) return json({ version: '0.12.0' });
    if (u.endsWith('/api/tags')) return json({ models: state.models.map((name) => ({ name })) });
    if (u.endsWith('/api/pull')) {
      const { model } = JSON.parse(opts.body || '{}'); state.models.push(model);
      const lines = [{ status: 'pulling manifest' }, ...[10, 35, 60, 85, 100].map((c) => ({ status: 'pulling layer', total: 100, completed: c })), { status: 'verifying sha256 digest' }, { status: 'success' }].map((o) => JSON.stringify(o)).join('\n') + '\n';
      return { ok: true, status: 200, body: null, text: async () => { await new Promise((r) => setTimeout(r, 300)); return lines; } };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  const hardware = async () => ({ ramGB: 16, gpus: [{ name: 'NVIDIA GeForce RTX 3060', vramGB: 12, dedicated: true, source: 'nvidia-smi' }, { name: 'Intel(R) UHD Graphics 770', vramGB: 1, dedicated: false, source: 'wmi' }], cpu: 'Smoke CPU · 16 threads', platform: 'win32' });
  return { fetchImpl, hardware, state };
}

module.exports = { detectHardware, ollamaStatus, pullModel, smokeFakes, OLLAMA };
