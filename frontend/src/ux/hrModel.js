// HR & Payroll helpers for the screen and the payslip print (pure; tested in
// tests/ux/hrModel.test.js). The arithmetic itself is on the server
// (backend/services/hrPayroll.js); this only labels and lays it out.
import { businessToday } from '../utils/businessDate';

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
// Kept for the old minimal layout and for unit tests.
export function payslipRows(line) {
  const d = (line && line.details) || {};
  const rows = [['Basic salary', line.basic, 'add']];
  for (const a of d.additions || []) rows.push([`${a.kind}${a.note ? ` — ${a.note}` : ''}`, a.amount, 'add']);
  rows.push(['Gross pay', line.gross, 'total']);
  if (line.napsa > 0) rows.push(['NAPSA (5%)', line.napsa, 'less']);
  if (line.nhima > 0) rows.push(['NHIMA (1%)', line.nhima, 'less']);
  if (line.paye > 0) rows.push(['PAYE', line.paye, 'less']);
  for (const s of d.shortages || []) {
    if (!(s.deducted > 0)) continue;
    rows.push([`${s.kind} shortage ${s.date}${s.waived > 0 ? ` (K${Number(s.waived).toFixed(2)} waived)` : ''}`, s.deducted, 'less']);
  }
  for (const p of d.shortage_plans || []) rows.push([`Shortage plan (month ${(p.elapsed || 0) + 1} of ${p.instalments})`, p.amount, 'less']);
  for (const a of d.advances || []) if (a.instalment > 0) rows.push([`${a.kind} repayment${a.reason ? ` — ${a.reason}` : ''}`, a.instalment, 'less']);
  for (const o of d.other_deductions || []) rows.push([`Deduction${o.note ? ` — ${o.note}` : ''}`, o.amount, 'less']);
  rows.push(['Net pay', line.net, 'total']);
  return rows;
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// A4 payslips, one per page — proper employer payslip format with header,
// two-column Earnings / Deductions, a summary and a signature block.
// lines: payroll lines; staff: staff rows to look up IDs / NRC / bank;
// final: true if the month has been approved (so it's not marked DRAFT).
export function payslipsHtml(lines, { business = 'Kelete', period, final, staff = [] } = {}) {
  const bySync = new Map((staff || []).map((s) => [s.sync_id, s]));
  const one = (l) => {
    const s = bySync.get(l.staff_sync_id) || {};
    const d = l.details || {};
    const earnings = [['Basic salary', l.basic]];
    for (const a of d.additions || []) earnings.push([`${a.kind}${a.note ? ` — ${a.note}` : ''}`, a.amount]);
    const deductions = [];
    if (l.napsa > 0) deductions.push(['NAPSA (5%)', l.napsa]);
    if (l.nhima > 0) deductions.push(['NHIMA (1%)', l.nhima]);
    if (l.paye > 0) deductions.push(['PAYE', l.paye]);
    for (const x of d.shortages || []) {
      if (!(x.deducted > 0)) continue;
      deductions.push([`${x.kind} shortage ${x.date}${x.waived > 0 ? ` (${money(x.waived)} waived)` : ''}`, x.deducted]);
    }
    for (const p of d.shortage_plans || []) deductions.push([`Shortage plan (month ${(p.elapsed || 0) + 1} of ${p.instalments})`, p.amount]);
    for (const a of d.advances || []) if (a.instalment > 0) deductions.push([`${a.kind} repayment${a.reason ? ` — ${a.reason}` : ''}`, a.instalment]);
    for (const o of d.other_deductions || []) deductions.push([`Deduction${o.note ? ` — ${o.note}` : ''}`, o.amount]);
    const totalDed = deductions.reduce((t, [, amt]) => t + Number(amt || 0), 0);
    const todayIso = businessToday(); // the station's day (2026-12-16)
    return `
      <section class="slip">
        <header>
          <div class="co"><h1>${esc(business)}</h1><div class="sub">Payslip for ${esc(periodLabel(period))}${final ? '' : ' · DRAFT'}</div></div>
          <div class="who"><div class="name">${esc(l.name)}</div><div class="sub">${esc(l.job_title || '—')}</div></div>
        </header>
        <table class="meta">
          <tr><th>Employee ID</th><td>${esc(s.employee_code || '—')}</td><th>NRC</th><td>${esc(s.nrc || '—')}</td></tr>
          <tr><th>NAPSA No.</th><td>${esc(s.napsa_no || '—')}</td><th>TPIN</th><td>${esc(s.tpin || '—')}</td></tr>
          <tr><th>Bank</th><td>${esc(s.bank_name || '—')}</td><th>Account No.</th><td>${esc(s.bank_account || '—')}</td></tr>
          <tr><th>Payment ref.</th><td colspan="3">${l.paid
            ? `<b>${esc(l.paid.pv_number || '—')}</b> · paid ${esc(l.paid.pay_date || '')} from ${esc(l.paid.paid_from || '')}`
            : '<span class="pending">Not yet approved — no payment voucher issued</span>'}</td></tr>
        </table>
        <div class="two">
          <table class="col">
            <thead><tr><th>Earnings</th><th class="r">Amount</th></tr></thead>
            <tbody>${earnings.map(([label, amt]) => `<tr><td>${esc(label)}</td><td class="r">${esc(money(amt))}</td></tr>`).join('')}</tbody>
            <tfoot><tr><td>Gross pay</td><td class="r">${esc(money(l.gross))}</td></tr></tfoot>
          </table>
          <table class="col">
            <thead><tr><th>Deductions</th><th class="r">Amount</th></tr></thead>
            <tbody>${deductions.length > 0 ? deductions.map(([label, amt]) => `<tr><td>${esc(label)}</td><td class="r">${esc(money(amt))}</td></tr>`).join('') : '<tr><td colspan="2" class="dim">— none —</td></tr>'}</tbody>
            <tfoot><tr><td>Total deductions</td><td class="r">${esc(money(totalDed))}</td></tr></tfoot>
          </table>
        </div>
        <table class="summary">
          <tr><td>Gross pay</td><td class="r">${esc(money(l.gross))}</td></tr>
          <tr><td>Less: total deductions</td><td class="r">− ${esc(money(totalDed))}</td></tr>
          <tr class="net"><td>NET PAY</td><td class="r">${esc(money(l.net))}</td></tr>
        </table>
        <footer>
          <div><div class="line"></div><div class="sub">Received by (signature)</div></div>
          <div><div class="line"></div><div class="sub">Date</div></div>
          <div><div class="line"></div><div class="sub">Authorised by (signature)</div></div>
        </footer>
        <div class="print-date">Printed ${esc(todayIso)}</div>
      </section>`;
  };
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Payslips ${esc(period)}</title><style>
    @page{size:A4 portrait;margin:14mm}
    body{font:11.5px/1.45 Arial,sans-serif;color:#0f172a;margin:0}
    .slip{page-break-after:always;border:1.5px solid #0f172a;padding:14px 16px;margin:0 0 10px}
    .slip:last-child{page-break-after:auto}
    header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:8px;margin-bottom:10px}
    h1{font-size:19px;margin:0;font-weight:700;letter-spacing:.3px}
    .sub{font-size:10.5px;color:#475569}
    .who{text-align:right}
    .name{font-size:14px;font-weight:700}
    table.meta{width:100%;border-collapse:collapse;margin-bottom:10px;font-size:10.5px}
    table.meta th{text-align:left;font-weight:600;color:#475569;padding:4px 6px;background:#f8fafc;width:14%;border:1px solid #e2e8f0}
    table.meta td{padding:4px 6px;border:1px solid #e2e8f0}
    .two{display:flex;gap:10px;margin-bottom:12px}
    table.col{flex:1;border-collapse:collapse;border:1px solid #cbd5e1}
    table.col thead th{background:#f1f5f9;padding:6px 8px;text-align:left;font-weight:700;border-bottom:1px solid #cbd5e1}
    table.col thead th.r{text-align:right}
    table.col tbody td{padding:5px 8px;border-bottom:1px solid #f1f5f9}
    table.col tfoot td{padding:6px 8px;font-weight:700;background:#f8fafc;border-top:2px solid #0f172a}
    .r{text-align:right;font-family:'Courier New',monospace;white-space:nowrap}
    .dim{color:#94a3b8;font-style:italic;text-align:center}
    .pending{color:#b45309;font-weight:700}
    table.summary{width:55%;margin:0 0 20px auto;border-collapse:collapse}
    table.summary td{padding:5px 8px;border-bottom:1px solid #cbd5e1}
    table.summary tr.net td{border-top:2px solid #0f172a;border-bottom:3px double #0f172a;font-weight:700;font-size:13px;background:#f1f5f9}
    footer{display:flex;justify-content:space-between;gap:20px;margin:16px 0 0;font-size:11px}
    footer > div{flex:1;text-align:center}
    .line{border-bottom:1px solid #0f172a;height:32px;margin-bottom:4px}
    .print-date{margin-top:10px;font-size:9.5px;color:#64748b;text-align:right}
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
