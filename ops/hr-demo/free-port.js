#!/usr/bin/env node
// Used by START-KELETE-HR-DEMO.bat: makes way for the demo on port 5303.
//   the TEST backend is running        → closes it (test data only)
//   the NORMAL backend is running      → asks first, then closes it
//   the payroll demo itself is running → nothing to do
// Only ever ends a node.exe that is listening on that port.
// Exit code: 0 = the port is free, 3 = the demo is already running, 1 = still taken.
const http = require('http');
const { execFileSync } = require('child_process');
const PORT = 5303;

const name = () => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/settings/business/public', timeout: 4000 }, (r) => {
    let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => { try { resolve(JSON.parse(b).business_name || ''); } catch (_) { resolve(''); } });
  });
  req.on('timeout', () => req.destroy()); req.on('error', () => resolve(''));
});
const free = () => new Promise((resolve) => {
  const s = http.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)));
  s.listen(PORT);
});
const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (_) { return ''; } };
// "  TCP    0.0.0.0:5303    0.0.0.0:0    LISTENING    1234" → 1234 (the word differs by Windows language)
function listeners(text) {
  const pids = new Set();
  for (const line of text.split(/\r?\n/)) {
    const c = line.trim().split(/\s+/);
    if (c[0] === 'TCP' && c[1]?.endsWith(`:${PORT}`) && /:0$/.test(c[2] || '') && /^\d+$/.test(c[c.length - 1])) pids.add(c[c.length - 1]);
  }
  return [...pids].filter((p) => p !== '0');
}
const ask = (q) => new Promise((resolve) => {
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  rl.question(q, (a) => { rl.close(); resolve(/^y/i.test(a.trim())); });
});

async function main() {
  if (await free()) return 0;
  const who = await name();
  if (who === 'Kelete Investment HQ') { console.log('The payroll demo is already running.'); return 3; }
  const test = who === 'KELETE TEST DATA';
  if (!test && !(await ask(`Another Kelete server is running${who ? ` (${who})` : ''}. Close it and start the payroll demo? [y/n] `))) return 1;
  console.log(`Closing the ${test ? 'Kelete TEST server' : 'other Kelete server'}...`);
  if (process.platform === 'win32') {
    if (test) run('taskkill', ['/F', '/T', '/FI', 'WINDOWTITLE eq Kelete TEST BACKEND*']);   // its window too
    if (!(await free())) {
      for (const pid of listeners(run('netstat', ['-ano', '-p', 'TCP']) + run('netstat', ['-ano', '-p', 'TCPv6']))) {
        if (/^"node\.exe"/i.test(run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']).trim())) run('taskkill', ['/F', '/PID', pid]);
      }
    }
  }
  for (let i = 0; i < 20; i += 1) { if (await free()) { console.log('Closed.'); return 0; } await new Promise((r) => setTimeout(r, 500)); }
  return 1;
}
if (require.main === module) main().then((c) => process.exit(c));
module.exports = { listeners };
