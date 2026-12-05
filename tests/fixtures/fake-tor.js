'use strict';
// A fake "tor" for unit tests: reads the torrc Jiv wrote, writes the auth cookie, speaks enough of the control
// protocol (AUTHENTICATE / TAKEOWNERSHIP / RESETCONF / SETEVENTS / GETINFO / SIGNAL) and prints bootstrap lines.
const fs = require('fs'); const net = require('net'); const path = require('path');
const args = process.argv.slice(2); const torrc = fs.readFileSync(args[args.indexOf('-f') + 1], 'utf8');
const get = (k) => { const m = new RegExp(`^${k} (.*)$`, 'm').exec(torrc); return m ? m[1].replace(/^"|"$/g, '') : null; };
const controlPort = Number(get('ControlPort').split(':')[1]); const cookieFile = get('CookieAuthFile'); const dataDir = get('DataDirectory');
const cookie = Buffer.alloc(32, 7); fs.writeFileSync(cookieFile, cookie);
const record = (s) => fs.appendFileSync(path.join(dataDir, 'fake-tor.log'), s + '\n');
record(`argv ${args.join(' ')}`); record(`cwd ${process.cwd()}`);
let progress = 0; const conns = new Set();
const say = (s) => process.stdout.write(`Nov 15 20:00:00.000 [notice] ${s}\n`);
if (process.env.FAKE_TOR_CRASH) { say('Bootstrapped 5% (conn): Connecting to a relay'); setTimeout(() => process.exit(3), 100); }
const steps = [[10, 'conn_done', 'Connected to a relay'], [50, 'loading_descriptors', 'Loading relay descriptors'], [100, 'done', 'Done']];
let i = 0; const tick = setInterval(() => { if (process.env.FAKE_TOR_CRASH) return; const s = steps[i++]; if (!s) return clearInterval(tick); progress = s[0]; say(`Bootstrapped ${s[0]}% (${s[1]}): ${s[2]}`); for (const c of conns) if (c.events) c.write(`650 STATUS_CLIENT NOTICE BOOTSTRAP PROGRESS=${s[0]} TAG=${s[1]} SUMMARY="${s[2]}"\r\n`); }, Number(process.env.FAKE_TOR_STEP_MS || 40));
say(`Opening Socks listener on ${get('SocksPort')}`);
const srv = net.createServer((c) => {
  conns.add(c); let authed = false; let buf = '';
  c.on('close', () => conns.delete(c));
  c.on('data', (d) => {
    buf += d; let k;
    while ((k = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, k); buf = buf.slice(k + 2); record(`cmd ${line}`);
      const [cmd, ...rest] = line.split(' '); const arg = rest.join(' ');
      if (cmd === 'AUTHENTICATE') { if (arg === cookie.toString('hex')) { authed = true; c.write('250 OK\r\n'); } else c.write('515 Authentication failed: Wrong length on authentication cookie.\r\n'); continue; }
      if (!authed) { c.write('514 Authentication required.\r\n'); continue; }
      if (cmd === 'TAKEOWNERSHIP' || cmd === 'RESETCONF') c.write('250 OK\r\n');
      else if (cmd === 'SETEVENTS') { c.events = true; c.write('250 OK\r\n'); }
      else if (cmd === 'GETINFO' && arg === 'status/bootstrap-phase') c.write(`250-status/bootstrap-phase=NOTICE BOOTSTRAP PROGRESS=${progress} TAG=x SUMMARY="Fake"\r\n250 OK\r\n`);
      else if (cmd === 'GETINFO' && arg === 'circuit-status') c.write(`250+circuit-status=\r\n1 BUILT $${'A'.repeat(40)}~Guard,$${'B'.repeat(40)}~Middle,$${'C'.repeat(40)}~ExitOne BUILD_FLAGS=NEED_CAPACITY PURPOSE=GENERAL\r\n2 EXTENDED $${'D'.repeat(40)}~X PURPOSE=GENERAL\r\n.\r\n250 OK\r\n`);
      else if (cmd === 'GETINFO' && arg === `ns/id/${'C'.repeat(40)}`) c.write(`250+ns/id/${'C'.repeat(40)}=\r\nr ExitOne AAAA BBBB 2026-11-15 10:00:00 198.51.100.7 443 0\r\ns Exit Fast Running Valid\r\n.\r\n250 OK\r\n`);
      else if (cmd === 'GETINFO' && arg === 'ip-to-country/198.51.100.7') c.write('250-ip-to-country/198.51.100.7=de\r\n250 OK\r\n');
      else if (cmd === 'SIGNAL' && arg === 'NEWNYM') c.write('250 OK\r\n');
      else if (cmd === 'SIGNAL' && (arg === 'HALT' || arg === 'SHUTDOWN')) { c.write('250 OK\r\n'); setTimeout(() => process.exit(0), 20); }
      else c.write(`510 Unrecognized command "${cmd}"\r\n`);
    }
  });
});
srv.listen(controlPort, '127.0.0.1');
process.on('SIGTERM', () => { record('SIGTERM'); process.exit(0); });
