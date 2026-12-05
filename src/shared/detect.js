'use strict';
/**
 * Detect AI runtimes installed / running on this PC.
 *  1. Probe default local ports (only 127.0.0.1, short timeouts) and list models.
 *  2. On Windows: look for install folders, Uninstall registry entries and running processes.
 * Everything is injectable (fetch, exec, fs, env, platform) so it can be unit-tested on Linux.
 */
const path = require('path');

const PROBES = [
  { presetId: 'ollama', name: 'Ollama', port: 11434, kind: 'ollama' },
  { presetId: 'lmstudio', name: 'LM Studio', port: 1234, kind: 'openai' },
  { presetId: 'jan', name: 'Jan', port: 1337, kind: 'openai' },
  { presetId: 'gpt4all', name: 'GPT4All', port: 4891, kind: 'openai' },
  { presetId: 'llamacpp', name: 'llama.cpp / LocalAI', port: 8080, kind: 'openai' },
  { presetId: 'vllm', name: 'vLLM / llama.cpp', port: 8000, kind: 'openai' },
  { presetId: 'koboldcpp', name: 'KoboldCpp', port: 5001, kind: 'openai' },
  { presetId: 'textgen', name: 'text-generation-webui', port: 5000, kind: 'openai' },
];

/** Windows install signatures. %VARS% are expanded from env. */
const WIN_SIGNATURES = [
  { presetId: 'ollama', name: 'Ollama', paths: ['%LOCALAPPDATA%\\Programs\\Ollama\\ollama.exe', '%USERPROFILE%\\.ollama\\models'], processes: ['ollama.exe', 'ollama app.exe'], registry: /^ollama/i },
  { presetId: 'lmstudio', name: 'LM Studio', paths: ['%LOCALAPPDATA%\\Programs\\LM Studio\\LM Studio.exe', '%LOCALAPPDATA%\\Programs\\lm-studio\\LM Studio.exe', '%USERPROFILE%\\.lmstudio', '%USERPROFILE%\\.cache\\lm-studio'], processes: ['lm studio.exe', 'lms.exe'], registry: /lm studio|lm-studio/i },
  { presetId: 'jan', name: 'Jan', paths: ['%LOCALAPPDATA%\\Programs\\jan\\Jan.exe', '%LOCALAPPDATA%\\Programs\\Jan\\Jan.exe', '%APPDATA%\\Jan'], processes: ['jan.exe'], registry: /^jan\b/i },
  { presetId: 'gpt4all', name: 'GPT4All', paths: ['%USERPROFILE%\\gpt4all\\bin\\chat.exe', '%ProgramFiles%\\gpt4all\\bin\\chat.exe', '%LOCALAPPDATA%\\nomic.ai\\GPT4All'], processes: ['chat.exe', 'gpt4all.exe'], registry: /gpt4all/i },
  { presetId: 'llamacpp', name: 'llama.cpp', paths: [], processes: ['llama-server.exe', 'server.exe'], registry: /llama\.cpp/i, onPath: ['llama-server.exe'] },
  { presetId: 'koboldcpp', name: 'KoboldCpp', paths: [], processes: ['koboldcpp.exe', 'koboldcpp_cu12.exe'], registry: /koboldcpp/i },
  { presetId: 'localai', name: 'LocalAI', paths: [], processes: ['local-ai.exe', 'localai.exe'], registry: /localai/i },
];

function expand(p, env) {
  return p.replace(/%([^%]+)%/g, (_, k) => {
    const hit = Object.keys(env).find((e) => e.toLowerCase() === k.toLowerCase());
    return hit ? env[hit] : `%${k}%`;
  });
}

async function quickGet(fetchImpl, url, timeoutMs = 1200) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { signal: ctrl.signal });
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { ok: r.ok, status: r.status, json, text: text.slice(0, 2000) };
  } catch { return null; } finally { clearTimeout(t); }
}

async function probePort(fetchImpl, probe, host = '127.0.0.1') {
  const base = `http://${host}:${probe.port}`;
  if (probe.kind === 'ollama') {
    const r = await quickGet(fetchImpl, `${base}/api/tags`);
    if (r && r.ok && r.json && Array.isArray(r.json.models)) {
      return { ...probe, running: true, baseUrl: base, type: 'ollama', models: r.json.models.map((m) => m.name) };
    }
    return null;
  }
  const r = await quickGet(fetchImpl, `${base}/v1/models`);
  if (!r || !r.ok || !r.json) return null;
  const models = (r.json.data || r.json.models || []).map((m) => m.id || m.name).filter(Boolean);
  let { presetId, name } = probe;
  // Disambiguate shared ports.
  if (probe.port === 8080 || probe.port === 8000) {
    const props = await quickGet(fetchImpl, `${base}/props`, 800);
    if (props && props.ok && props.json && ('default_generation_settings' in props.json || 'total_slots' in props.json)) { presetId = 'llamacpp'; name = 'llama.cpp server'; }
    else if (probe.port === 8080) { presetId = 'localai'; name = 'LocalAI'; }
    else {
      const v = await quickGet(fetchImpl, `${base}/version`, 800);
      if (v && v.ok && v.json && v.json.version) { presetId = 'vllm'; name = 'vLLM'; }
    }
  }
  return { ...probe, presetId, name, running: true, baseUrl: `${base}/v1`, type: 'openai', models };
}

function parseTasklist(out) {
  // tasklist /FO CSV /NH -> "Image Name","PID",...
  return String(out || '').split(/\r?\n/).map((l) => (/^"([^"]+)"/.exec(l) || [])[1]).filter(Boolean).map((s) => s.toLowerCase());
}

function parseRegDisplayNames(out) {
  return String(out || '').split(/\r?\n/).map((l) => /^\s*DisplayName\s+REG_\w+\s+(.+)$/.exec(l)).filter(Boolean).map((m) => m[1].trim());
}

async function windowsScan({ env, exec, exists }) {
  const results = [];
  let procs = []; let regNames = []; let whereOut = {};
  try { procs = parseTasklist(await exec('tasklist', ['/FO', 'CSV', '/NH'])); } catch { /* ignore */ }
  for (const hive of ['HKCU', 'HKLM']) {
    try {
      regNames = regNames.concat(parseRegDisplayNames(await exec('reg', ['query', `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall`, '/s', '/v', 'DisplayName'])));
    } catch { /* ignore */ }
  }
  for (const sig of WIN_SIGNATURES) {
    const evidence = [];
    for (const p of sig.paths) { const full = expand(p, env); if (!full.includes('%') && await exists(full)) evidence.push(`folder: ${full}`); }
    for (const pr of sig.processes) if (procs.includes(pr)) evidence.push(`process running: ${pr}`);
    const reg = regNames.find((n) => sig.registry.test(n)); if (reg) evidence.push(`installed program: ${reg}`);
    for (const exe of sig.onPath || []) {
      try { whereOut[exe] = whereOut[exe] ?? await exec('where', [exe]); if (whereOut[exe].trim()) evidence.push(`on PATH: ${whereOut[exe].trim().split(/\r?\n/)[0]}`); } catch { /* not found */ }
    }
    if (evidence.length) results.push({ presetId: sig.presetId, name: sig.name, installed: true, evidence });
  }
  return results;
}

/**
 * @returns {Promise<{scannedAt:string, platform:string, found:Array}>}
 */
async function detectLocalAI(deps = {}) {
  const fetchImpl = deps.fetch || globalThis.fetch;
  const env = deps.env || process.env;
  const platform = deps.platform || process.platform;
  const exists = deps.exists || (async (p) => { try { await require('fs').promises.access(p); return true; } catch { return false; } });
  const exec = deps.exec || ((cmd, args) => new Promise((resolve, reject) => {
    require('child_process').execFile(cmd, args, { windowsHide: true, timeout: 8000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  }));
  const probes = [...PROBES];
  const extra = env.OLLAMA_HOST && /:(\d+)/.exec(env.OLLAMA_HOST);
  if (extra && Number(extra[1]) !== 11434) probes.push({ presetId: 'ollama', name: 'Ollama (OLLAMA_HOST)', port: Number(extra[1]), kind: 'ollama' });
  for (const port of deps.extraPorts || []) probes.push({ presetId: 'custom', name: `OpenAI-compatible on :${port}`, port, kind: 'openai' });

  const running = (await Promise.all(probes.map((p) => probePort(fetchImpl, p, deps.host)))).filter(Boolean);
  const installed = platform === 'win32' ? await windowsScan({ env, exec, exists }) : [];

  const found = [];
  for (const r of running) found.push({ ...r, installed: installed.some((i) => i.presetId === r.presetId), evidence: [`API answering on port ${r.port}`, ...((installed.find((i) => i.presetId === r.presetId) || {}).evidence || [])] });
  for (const i of installed) {
    if (!found.some((f) => f.presetId === i.presetId)) found.push({ ...i, running: false, models: [], hint: hintFor(i.presetId) });
  }
  return { scannedAt: new Date().toISOString(), platform, found };
}

function hintFor(id) {
  return ({
    ollama: 'Installed but not answering. Start Ollama (Start menu), then use Settings → Connect AI → "Recommend & install local AI" (or run e.g. `ollama pull qwen3.5:4b`).',
    lmstudio: 'Installed. In LM Studio open the Developer tab, load a model and press "Start Server" (port 1234).',
    jan: 'Installed. In Jan, Settings > Local API Server > Start (port 1337).',
    gpt4all: 'Installed. In GPT4All Settings enable "Local API Server" (port 4891).',
    llamacpp: 'Found llama.cpp. Start `llama-server -m model.gguf --port 8080`.',
    koboldcpp: 'Found KoboldCpp. Launch it with a model (port 5001).',
    localai: 'Found LocalAI. Start it (port 8080).',
  })[id] || 'Installed but the API server is not running.';
}

module.exports = { detectLocalAI, probePort, parseTasklist, parseRegDisplayNames, expand, PROBES, WIN_SIGNATURES, path };
