#!/usr/bin/env node
'use strict';
// Native MCP stdio adapter for authorized local clients and secure outbound tunnels.
// The credential is supplied by the user via the process environment, never on the command line.
const readline = require('node:readline');
const endpoint = 'http://127.0.0.1:17643/mcp';
const token = process.env.JIV_CONTROL_TOKEN;
if (!/^[0-9a-f]{64}$/.test(token || '')) {
  process.stderr.write('Set JIV_CONTROL_TOKEN to the current pairing credential from JIV Settings.\n');
  process.exit(1);
}
async function send(message) {
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify(message), signal: AbortSignal.timeout(105000) });
  if (response.status === 202) return null;
  if (!response.ok) throw new Error('JIV returned HTTP ' + response.status + '; check the active session.');
  return response.json();
}
async function forward(message) {
  try { return await send(message); }
  catch (e) { if (!Object.hasOwn(message, 'id')) return null; return { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: e.message } }; }
}
async function main() {
  if (process.argv[2] === '--call') {
    const name = process.argv[3]; const args = JSON.parse(process.argv[4] || '{}');
    const result = await forward({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result?.error || result?.result?.isError) process.exitCode = 1;
    return;
  }
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    let message;
    try { if (line.length > 65536) throw new Error('too large'); message = JSON.parse(line); if (!message || Array.isArray(message) || typeof message !== 'object') throw new Error('bad message'); }
    catch { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON-RPC message' } }) + '\n'); continue; }
    const reply = await forward(message);
    if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
  }
}
main().catch(() => { process.stderr.write('JIV control client failed. Check its configuration.\n'); process.exitCode = 1; });
