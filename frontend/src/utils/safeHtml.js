// SEC-2 — make a print / PDF document safe to write into a window.
//
// The print screens build their HTML from template strings with names,
// descriptions and notes inserted as they were typed. A supplier called
// `<img src=x onerror=…>` or a voucher description with a <script> ran that
// code when someone printed — in a window on the app's own address, where it
// could read the login token.
//
// Rather than trust every one of the hundreds of insertions, every place that
// writes print HTML passes it through here first. The document keeps its
// look (tags, classes, inline styles, <style>, images, QR codes) and loses
// everything that can run code: script-like elements, on* handlers and
// javascript:/vbscript:/non-image data: links.
//
// Print pages must not depend on their own <script>; set handlers from the
// opener instead (see ticketPrint.js: w.onafterprint).

const DROP = 'script,iframe,frame,frameset,object,embed,applet,base,form,portal,template,noscript,meta[http-equiv]';
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'background', 'poster', 'data', 'ping', 'srcset', 'lowsrc', 'dynsrc']);
const SAFE_DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml)[;,]/i;

function badUrl(value) {
  // Browsers ignore whitespace and control characters inside a scheme.
  const v = String(value || '').replace(/[\u0000- \u007f-\u009f]+/g, '').toLowerCase();
  if (v.startsWith('javascript:') || v.startsWith('vbscript:')) return true;
  if (v.startsWith('data:') && !SAFE_DATA_IMAGE.test(v)) return true;
  // srcset is a list: check every candidate.
  if (v.includes(',javascript:') || v.includes(',vbscript:')) return true;
  return false;
}

export function cleanDocument(doc) {
  doc.querySelectorAll(DROP).forEach((n) => n.remove());
  doc.querySelectorAll('link').forEach((n) => {
    const rel = (n.getAttribute('rel') || '').toLowerCase();
    if (rel !== 'stylesheet' && rel !== 'icon' && rel !== 'preconnect') n.remove();
  });
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') el.removeAttribute(attr.name);
      else if (URL_ATTRS.has(name) && badUrl(attr.value)) el.removeAttribute(attr.name);
    }
  });
  return doc;
}

export default function safeHtml(html) {
  const src = html == null ? '' : String(html);
  if (typeof DOMParser === 'undefined') {
    // No parser (should not happen in a browser): refuse rather than pass
    // unchecked HTML through.
    return '';
  }
  const doc = new DOMParser().parseFromString(src, 'text/html');
  cleanDocument(doc);
  const doctype = /^\s*<!doctype/i.test(src) ? '<!DOCTYPE html>\n' : '';
  return doctype + doc.documentElement.outerHTML;
}

// For plain text going into HTML on purpose (headings, cells).
export function escapeHtml(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
