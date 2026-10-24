'use strict';
// Serves tests/fixtures over http://127.0.0.1 and runs the Electron app in smoke mode (under xvfb on Linux).
const http = require('http'); const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const FIX = path.join(ROOT, 'tests', 'fixtures');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
const srv = http.createServer((req, res) => {
  const p = path.join(FIX, path.normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^([/\\])+/, ''));
  if (!p.startsWith(FIX) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
});
srv.listen(0, '127.0.0.1', () => {
  const port = srv.address().port;
  const electron = require('electron');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aib-smoke-'));
  const env = { ...process.env, AIB_SMOKE: '1', AIB_USERDATA: userData, AIB_SMOKE_URL: `http://127.0.0.1:${port}/form.html`, AIB_SMOKE_OUT: process.env.AIB_SMOKE_OUT || path.join(ROOT, 'dist', 'smoke'), AIB_FIXTURES: path.join(ROOT, 'tests', 'fixtures'), ELECTRON_DISABLE_SECURITY_WARNINGS: '1' };
  const packaged = process.argv.includes('--packaged') ? path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app.asar') : null;
  const args = [process.env.AIB_APP_PATH || packaged || ROOT, '--no-sandbox'];
  const useXvfb = process.platform === 'linux' && !process.env.DISPLAY;
  const cmd = useXvfb ? 'xvfb-run' : electron; const cargs = useXvfb ? ['-a', electron, ...args] : args;
  const child = spawn(cmd, cargs, { env, stdio: 'inherit' });
  const killer = setTimeout(() => { console.error('[smoke] timeout'); child.kill('SIGKILL'); }, 120000);
  child.on('exit', (code) => { clearTimeout(killer); srv.close(); fs.rmSync(userData, { recursive: true, force: true }); process.exit(code == null ? 1 : code); });
});
