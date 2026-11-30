// SEC-2 — print HTML keeps its look and loses everything that can run code.
// Needs a DOM parser: uses jsdom when installed (frontend npm install), and
// skips otherwise so the no-install test run still works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import safeHtml, { escapeHtml } from '../../src/utils/safeHtml';

let JSDOM = null;
try {
  // A variable require so esbuild leaves jsdom out of the bundle.
  // The bundle runs from a temp folder, so resolve from the frontend folder.
  const req = typeof require === 'function' ? require : null;
  const { createRequire } = req('module');
  const path = req('path');
  for (const base of [process.cwd(), path.join(process.cwd(), 'frontend')]) {
    try { JSDOM = createRequire(path.join(base, 'package.json'))('jsdom').JSDOM; break; } catch (_) { /* next */ }
  }
} catch (_) { JSDOM = null; }
if (JSDOM) global.DOMParser = new JSDOM('').window.DOMParser;

const opts = { skip: !JSDOM && 'jsdom not installed' };

test('scripts, handlers and javascript: links are removed', opts, () => {
  const out = safeHtml(`<!DOCTYPE html><html><head><style>td{color:red}</style><script>steal()</script></head>
    <body><td>Paid to: <img src=x onerror="steal()"><svg><script>steal()</script></svg>
    <a href=" JaVaScRiPt:steal()">x</a><iframe srcdoc="<script>steal()</script>"></iframe>
    <div onclick="steal()" style="color:blue">ok</div><meta http-equiv="refresh" content="0;url=javascript:steal()">
    <a href="data:text/html,<script>steal()</script>">d</a><form action="javascript:steal()"><button>b</button></form></body></html>`);
  assert.doesNotMatch(out, /steal\(\)/);
  assert.doesNotMatch(out, /<script|onerror|onclick|<iframe|<meta|javascript:|data:text/i);
  assert.match(out, /^<!DOCTYPE html>/);
  assert.match(out, /<style>td\{color:red\}<\/style>/);
  assert.match(out, /style="color:blue"/);
});

test('the document keeps images, QR data images and links', opts, () => {
  const qr = 'data:image/png;base64,iVBORw0KGgo=';
  const out = safeHtml(`<div class="hdr"><img src="${qr}"><img src="/uploads/invoices/a.png"><a href="https://zra.org.zm">ZRA</a></div>`);
  assert.ok(out.includes(qr));
  assert.match(out, /src="\/uploads\/invoices\/a\.png"/);
  assert.match(out, /href="https:\/\/zra\.org\.zm"/);
  assert.match(out, /class="hdr"/);
});

test('escapeHtml', () => {
  assert.equal(escapeHtml(`<b a="1">'&`), '&lt;b a=&quot;1&quot;&gt;&#39;&amp;');
  assert.equal(escapeHtml(null), '');
});
