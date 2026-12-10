// HR & Payroll helpers for the screen and the payslip print (pure; tested in
// tests/ux/hrModel.test.js). The arithmetic itself is on the server
// (backend/services/hrPayroll.js); this only labels and lays it out.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function periodLabel(p) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(p || ''));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(p || '');
}

export function shiftPeriod(p, n) {
  const [y, m] = String(p).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

const money = (v, sym = 'K') => `${Number(v) < 0 ? '−' : ''}${sym}${Math.abs(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const kwacha = money;

// Every line of a payslip, in order: [label, amount, 'add' | 'less' | 'total'].
export function payslipRows(line) {
  const d = (line && line.details) || {};
  const rows = [['Basic salary', line.basic, 'add']];
  for (const a of d.additions || []) rows.push([`${a.kind}${a.note ? ` — ${a.note}` : ''}`, a.amount, 'add']);
  rows.push(['Gross pay', line.gross, 'total']);
  for (const s of d.shortages || []) {
    if (!(s.deducted > 0)) continue;
    rows.push([`${s.kind} shortage ${s.date}${s.waived > 0 ? ` (K${Number(s.waived).toFixed(2)} waived)` : ''}`, s.deducted, 'less']);
  }
  for (const a of d.advances || []) rows.push([`${a.kind} repayment (${a.reason || a.date})`, a.instalment, 'less']);
  for (const o of d.other_deductions || []) rows.push([`Deduction${o.note ? ` — ${o.note}` : ''}`, o.amount, 'less']);
  rows.push(['Net pay', line.net, 'total']);
  return rows;
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// A4 payslips, one per page. lines: payroll lines; final: is the month finalised.
export function payslipsHtml(lines, { business = 'Kelete', period, final }) {
  const one = (l) => `
    <section class="slip">
      <header><div><h1>${esc(business)}</h1><div>Payslip · ${esc(periodLabel(period))}${final ? '' : ' · DRAFT (not finalised)'}</div></div>
        <div class="who"><b>${esc(l.name)}</b><div>${esc(l.job_title || '')}</div></div></header>
      <table>${payslipRows(l).map(([label, amt, kind]) => `<tr class="${kind}"><td>${kind === 'less' ? 'Less: ' : ''}${esc(label)}</td><td class="r">${esc(money(amt))}</td></tr>`).join('')}</table>
      <footer><div>Received by: ____________________</div><div>Date: ____________</div></footer>
    </section>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Payslips ${esc(period)}</title><style>
    @page{size:A4 portrait;margin:14mm} body{font:12px/1.5 Arial,sans-serif;color:#000;margin:0}
    .slip{page-break-after:always;border:1.5px solid #000;padding:16px;margin:0 0 12px}
    .slip:last-child{page-break-after:auto} header{display:flex;justify-content:space-between;border-bottom:2px solid #000;padding-bottom:8px;margin-bottom:8px}
    h1{font-size:18px;margin:0} .who{text-align:right} table{width:100%;border-collapse:collapse}
    td{padding:5px 6px;border-bottom:1px solid #ddd} .r{text-align:right;font-family:monospace;white-space:nowrap}
    tr.total td{font-weight:700;border-top:1.5px solid #000;background:#f3f4f6} tr.less td{color:#111}
    footer{display:flex;justify-content:space-between;margin-top:28px}
  </style></head><body>${(lines || []).map(one).join('')}</body></html>`;
}

// 2026-12-09 — batch salary payment. The people picked for one payment run
// and what it comes to (people whose net pay is 0 or less are approved with
// no payment).
export function batchTotals(lines, picked) {
  const set = new Set(picked || []);
  const chosen = (lines || []).filter((l) => !l.paid && set.has(l.staff_sync_id));
  const total = chosen.reduce((t, l) => t + Math.max(0, Number(l.net) || 0), 0);
  return { chosen, count: chosen.length, total: Math.round(total * 100) / 100 };
}

// A list for the bank (or for handing out cash): who is paid, their bank and
// account, and the amount, with the total. Lines without a bank account say
// so, so nobody is left out of a bank upload by accident.
export function bankListHtml(lines, staff, { business = 'Kelete', period, paidFrom = '' } = {}) {
  const bySync = new Map((staff || []).map((s) => [s.sync_id, s]));
  const rows = (lines || []).filter((l) => (Number(l.net) || 0) > 0.004).map((l) => {
    const s = bySync.get(l.staff_sync_id) || {};
    return { name: l.name, bank: s.bank_name || '', account: s.bank_account || '', nrc: s.nrc || '', net: Number(l.net) || 0, pv: l.paid?.pv_number || '' };
  });
  const total = rows.reduce((t, r) => t + r.net, 0);
  const missing = rows.filter((r) => !r.account).length;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Salary payment list · ${esc(periodLabel(period))}</title>
<style>body{font-family:Arial,sans-serif;font-size:12px;color:#0f172a;margin:24px}h1{font-size:18px;margin:0}p{margin:4px 0 14px;color:#475569}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left}th{background:#f1f5f9}
td.r,th.r{text-align:right}tfoot td{font-weight:700}.miss{color:#b45309;font-weight:700}</style></head><body>
<h1>${esc(business)} — salary payment list</h1>
<p>${esc(periodLabel(period))}${paidFrom ? ` · paid from ${esc(paidFrom)}` : ''} · ${rows.length} ${rows.length === 1 ? 'person' : 'people'}${missing ? ` · <span class="miss">${missing} without a bank account</span>` : ''}</p>
<table><thead><tr><th>#</th><th>Name</th><th>NRC</th><th>Bank</th><th>Account number</th><th>Voucher</th><th class="r">Net pay</th></tr></thead><tbody>
${rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.name)}</td><td>${esc(r.nrc)}</td><td>${esc(r.bank)}</td><td>${r.account ? esc(r.account) : '<span class="miss">none — pay by cash</span>'}</td><td>${esc(r.pv)}</td><td class="r">${esc(money(r.net))}</td></tr>`).join('')}
</tbody><tfoot><tr><td colspan="6">Total</td><td class="r">${esc(money(total))}</td></tr></tfoot></table></body></html>`;
}
