#!/usr/bin/env node
// Demo only (RUN-DEMO.bat hq): passes the screens' requests to the Head Office
// server as the VPS's Nginx does, marked as coming from keletezm.com, so HQ
// and its "View a branch" picker work on this PC. Listens on this PC only.
//   node ops/demo-data/hq-proxy.js <listen port> <tenant server port>
const http = require('http');
const [listen = '5303', target = '5304'] = process.argv.slice(2);
http.createServer((req, res) => {
  const headers = { ...req.headers, 'x-tenant': 'keletezm.com' };
  const up = http.request({ host: '127.0.0.1', port: Number(target), path: req.url, method: req.method, headers }, (r) => {
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on('error', (e) => { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: `Head Office server not running yet (${e.code})` })); });
  req.pipe(up);
}).listen(Number(listen), '127.0.0.1', () => console.log(`HQ demo: screens -> 127.0.0.1:${listen} -> Head Office server 127.0.0.1:${target}`));
