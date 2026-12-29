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
  if (line.absence > 0) rows.push([`Absence${d.absences?.[0]?.note ? ` — ${d.absences[0].note}` : ''}`, line.absence, 'less']);
  rows.push(['Gross pay', line.gross, 'total']);
  if (line.napsa > 0) rows.push(['NAPSA (5%)', line.napsa, 'less']);
  if (line.nhima > 0) rows.push(['NHIMA (1%)', line.nhima, 'less']);
  if (line.paye > 0) rows.push(['PAYE', line.paye, 'less']);
  for (const s of d.shortages || []) {
    if (!(s.deducted > 0)) continue;
    rows.push([`${s.kind} shortage ${s.date}${s.waived > 0 ? ` (K${Number(s.waived).toFixed(2)} waived)` : ''}${s.paid > 0 ? ` (K${Number(s.paid).toFixed(2)} paid back)` : ''}`, s.deducted, 'less']);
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
    if (l.absence > 0) earnings.push([`Less: absence${d.absences?.[0]?.note ? ` — ${d.absences[0].note}` : ''}`, -l.absence]);
    const deductions = [];
    if (l.napsa > 0) deductions.push(['NAPSA (5%)', l.napsa]);
    if (l.nhima > 0) deductions.push(['NHIMA (1%)', l.nhima]);
    if (l.paye > 0) deductions.push(['PAYE', l.paye]);
    for (const x of d.shortages || []) {
      if (!(x.deducted > 0)) continue;
      deductions.push([`${x.kind} shortage ${x.date}${x.waived > 0 ? ` (${money(x.waived)} waived)` : ''}${x.paid > 0 ? ` (${money(x.paid)} paid back)` : ''}`, x.deducted]);
    }
    for (const p of d.shortage_plans || []) deductions.push([`Shortage plan (month ${(p.elapsed || 0) + 1} of ${p.instalments})`, p.amount]);
    for (const a of d.advances || []) if (a.instalment > 0) deductions.push([`${a.kind} repayment${a.reason ? ` — ${a.reason}` : ''}`, a.instalment]);
    for (const o of d.other_deductions || []) deductions.push([`Deduction${o.note ? ` — ${o.note}` : ''}`, o.amount]);
    const totalDed = deductions.reduce((t, [, amt]) => t + Number(amt || 0), 0);
    const todayIso = businessToday(); // the station's day (2026-12-16)
    return `
      <section class="slip">
        <header>
          <div class="co"><h1>${esc(business)}</h1><div class="sub">Payslip for ${esc(periodLabel(period))}${final || l.paid ? '' : ' · DRAFT'}</div></div>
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

// ── 2026-12-28: branch payroll, attendance and HQ approval ──────────────────

// Working days a month's salary is spread over when suggesting an absence
// deduction (six-day week). Only a suggestion: HR types the amount to approve.
export const WORKING_DAYS = 26;
export function suggestAbsence(basic, absentDays) {
  const n = Number(absentDays) || 0, b = Number(basic) || 0;
  return n > 0 && b > 0 ? Math.min(b, Math.round((b / WORKING_DAYS) * n * 100) / 100) : 0;
}

export const ATTENDANCE = {
  P: { label: 'Present', bg: '#dcfce7', fg: '#14532d' },
  H: { label: 'Half day', bg: '#ccfbf1', fg: '#134e4a' },
  A: { label: 'Absent', bg: '#b91c1c', fg: '#ffffff' },
  L: { label: 'Leave', bg: '#dbeafe', fg: '#1e3a8a' },
  S: { label: 'Sick', bg: '#fde68a', fg: '#78350f' },
  O: { label: 'Off day', bg: '#f1f5f9', fg: '#475569' },
};

// '2026-12-01T08:15:00Z' → '1 December 2026, 10:15' (Zambian time, 24-hour).
export function stamp(iso) {
  const d = new Date(iso || '');
  if (Number.isNaN(d.getTime())) return '';
  const z = new Date(d.getTime() + 120 * 60000).toISOString();
  return `${dayLabel(z.slice(0, 10))}, ${z.slice(11, 16)}`;
}
export function dayLabel(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(ymd || '');
}

// Where a month stands, in the words every screen and print uses.
// book 'hq' is Head Office's own staff: HR sends their month straight to Accounts.
export function payrollState(pay) {
  const s = pay?.submission, own = pay?.book === 'hq';
  if (s?.status === 'ToPay') { const t = pay.totals || {}; return { key: 'accounts', label: t.paid_people > 0 ? `With Accounts, ${t.paid_people} of ${t.people} paid` : own ? 'Sent to Accounts' : 'Approved, now with Accounts', by: `${own ? 'Sent' : 'Approved'} ${stamp(s.decided_at)}, by ${s.decided_by || 'HQ'}` }; }
  if (s?.status === 'Approved') return { key: 'approved', label: own ? 'Paid by Accounts' : 'Approved and paid by HQ', by: s.paid_at ? `Paid ${stamp(s.paid_at)}, by ${s.paid_by || 'Accounts'}` : `${stamp(s.decided_at)}, by ${s.decided_by || 'HQ'}` };
  if (s?.status === 'Submitted') return { key: 'waiting', label: 'Waiting for HQ approval', by: `Sent ${stamp(s.submitted_at)} by ${s.submitted_by || 'branch HR'}` };
  if (pay?.status === 'final' || pay?.status === 'paid') return { key: 'approved', label: 'Approved and paid', by: '' };
  if (s?.status === 'Returned') return { key: 'returned', label: own ? 'Payment undone' : 'Returned by HQ', by: `${stamp(s.decided_at)}, by ${s.decided_by || 'HQ'}` };
  return { key: 'draft', label: own ? 'Draft, not sent' : 'Draft, not approved', by: '' };
}

// Cash someone paid back for this month's shortages. The shortage is shown in
// full and this against it; the server has already left it out of the pay.
// (On a plan the payment shortens the plan instead, so it is not counted here.)
export const paidBack = (l) => Math.round((l.details?.shortages || []).filter((s) => !s.plan).reduce((t, s) => t + (Number(s.paid) || 0), 0) * 100) / 100;

const plain = (v) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// The payroll sheet: one landscape A4 table to look at or print, before
// approval (marked Draft) and after it (marked Approved, with who and when).
export function payrollSheetHtml(pay, { business = 'Kelete', period } = {}) {
  const st = payrollState(pay), s = pay.submission || {}, t = pay.totals || {};
  const paid = st.key === 'approved', approved = paid || st.key === 'accounts';
  const cut = (Number(t.absence) || 0) > 0;
  const other = (l) => (Number(l.advance) || 0) + (Number(l.shortage_plan) || 0) + (Number(l.other_deductions) || 0);
  const lines = pay.lines || [];
  const back = (n) => (n > 0 ? `<div class="job">+${plain(n)} paid back</div>` : ''), backAll = lines.reduce((x, l) => x + paidBack(l), 0);
  const att = (l, k) => (l.details?.attendance ? l.details.attendance[k] : '–');
  const row = (l) => `<tr><td><b>${esc(l.name)}</b><div class="job">${esc(l.job_title || '')}</div></td>
    <td class="r">${att(l, 'worked')}</td><td class="r">${att(l, 'absent')}</td><td class="r">${att(l, 'leave')}</td>
    <td class="r">${plain(l.basic)}</td><td class="r">${plain(l.additions)}</td>${cut ? `<td class="r">${plain(l.absence)}</td>` : ''}<td class="r"><b>${plain(l.gross)}</b></td>
    <td class="r">${plain(l.napsa)}</td><td class="r">${plain(l.nhima)}</td><td class="r">${plain(l.paye)}</td>
    <td class="r">${plain((Number(l.shortages) || 0) + paidBack(l))}</td><td class="r">${plain(other(l))}${back(paidBack(l))}</td><td class="r"><b>${plain(l.net)}</b></td></tr>`;
  const a = t.attendance || {};
  const paidFrom = s.paid_from || lines.find((l) => l.paid)?.paid?.paid_from || '';
  const paidOn = s.pay_date || lines.find((l) => l.paid)?.paid?.pay_date || '';
  const sign = (label, name, under) => `<div><div class="lab">${label}</div><div class="line">${esc(name) || '&nbsp;'}</div><div class="lab">${esc(under)}</div></div>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Payroll ${esc(period)} ${esc(business)}</title><style>
    @page{size:A4 landscape;margin:10mm}
    body{font:12px/1.4 Arial,sans-serif;color:#0f172a;margin:0;padding:18px;background:#fff}
    @media print{body{padding:0}}
    header{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-bottom:14px}
    h1{font-size:21px;margin:3px 0} .lab{color:#475569;font-size:12px}
    .state{border:2px solid;border-radius:6px;padding:8px 14px;font-size:14px;font-weight:700;text-align:center}
    .state.approved,.state.accounts{color:#166534;border-color:#86efac;background:#f0fdf4}
    .state.draft,.state.waiting{color:#78350f;border-color:#fcd34d;background:#fffbeb}
    .state.returned{color:#991b1b;border-color:#fecaca;background:#fef2f2}
    .state small{display:block;font-weight:400;font-size:11px;margin-top:2px}
    table{border-collapse:collapse;width:100%} thead{display:table-header-group} tr{page-break-inside:avoid}
    th,td{padding:6px 7px;border-bottom:1px solid #cbd5e1;text-align:left;vertical-align:top}
    th{background:#f1f5f9;font-size:11px;vertical-align:bottom} .r{text-align:right;white-space:nowrap}
    .job{font-size:11px;color:#475569} tfoot td{font-weight:700;border-top:2px solid #0f172a;border-bottom:0}
    .sign{display:flex;gap:32px;margin-top:30px;page-break-inside:avoid} .sign>div{flex:1}
    .line{border-bottom:1px solid #0f172a;min-height:26px;padding-top:8px;font-weight:700;margin-bottom:4px}
    .note{margin-top:12px;color:#475569}
  </style></head><body>
  <header><div><div class="lab">${esc(business)}</div><h1>Payroll for ${esc(periodLabel(period))}</h1><div class="lab">${lines.length} ${lines.length === 1 ? 'person' : 'people'}. All amounts in Kwacha.</div></div>
  <div class="state ${st.key}">${esc(st.label)}${st.by ? `<small>${esc(st.by)}</small>` : ''}</div></header>
  <table><thead><tr><th>Employee</th><th class="r">Days<br>worked</th><th class="r">Absent</th><th class="r">Leave</th><th class="r">Basic<br>salary</th><th class="r">Allowances,<br>extra pay</th>${cut ? '<th class="r">Absence<br>deducted</th>' : ''}<th class="r">Gross<br>pay</th><th class="r">NAPSA</th><th class="r">NHIMA</th><th class="r">PAYE</th><th class="r">Shortages</th><th class="r">Advances,<br>other</th><th class="r">Net pay</th></tr></thead>
  <tbody>${lines.map(row).join('')}</tbody>
  <tfoot><tr><td>Total</td><td class="r">${a.worked ?? ''}</td><td class="r">${a.absent ?? ''}</td><td class="r">${a.leave ?? ''}</td><td class="r">${plain(lines.reduce((x, l) => x + l.basic, 0))}</td><td class="r">${plain(lines.reduce((x, l) => x + l.additions, 0))}</td>${cut ? `<td class="r">${plain(t.absence)}</td>` : ''}<td class="r">${plain(t.gross)}</td><td class="r">${plain(t.napsa)}</td><td class="r">${plain(t.nhima)}</td><td class="r">${plain(t.paye)}</td><td class="r">${plain((Number(t.shortages) || 0) + backAll)}</td><td class="r">${plain(lines.reduce((x, l) => x + other(l), 0))}${back(backAll)}</td><td class="r">${plain(t.net)}</td></tr></tfoot></table>
  ${a.unmarked > 0 && !approved ? `<div class="note">${a.unmarked} ${a.unmarked === 1 ? 'day is' : 'days are'} not marked on the attendance register.</div>` : ''}
  ${s.note ? `<div class="note">Note from branch HR: ${esc(s.note)}</div>` : ''}
  <div class="sign">${sign('Prepared by, HR', s.submitted_by || '', s.submitted_at ? stamp(s.submitted_at) : 'Not sent yet')}${sign('Approved by, Head Office', approved ? (s.decided_by || lines[0]?.paid?.approved_by || '') : '', approved ? stamp(s.decided_at || lines[0]?.paid?.approved_at) : 'Not approved')}${sign('Paid from', paid ? paidFrom : '', paid ? dayLabel(paidOn) : t.paid_people > 0 ? `${t.paid_people} of ${t.people} paid so far` : 'Not paid')}</div>
  </body></html>`;
}

// "View payroll": the sheet for everyone, then a payslip for each person, as
// one document. The sheet prints landscape, each payslip on its own portrait page.
export function fullPayrollHtml(pay, { business = 'Kelete', period, staff = [], final } = {}) {
  const part = (html, cls) => {
    // Each keeps its own styles: they are nested under its class.
    const css = html.match(/<style>([\s\S]*?)<\/style>/)[1].replace(/@page\{[^}]*\}/g, '').replace(/\bbody\{/g, '&{');
    return { css: `.${cls}{${css}}`, body: `<div class="${cls}">${html.match(/<body>([\s\S]*)<\/body>/)[1]}</div>` };
  };
  const sheet = part(payrollSheetHtml(pay, { business, period }), 'sheet-part');
  const slips = part(payslipsHtml(pay.lines, { business, period, staff, final }), 'slips-part');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Payroll ${esc(period)} ${esc(business)}</title><style>
    @page{size:A4 portrait;margin:14mm} @page sheet{size:A4 landscape;margin:10mm}
    body{margin:0;background:#fff} .sheet-part{page:sheet}
    ${sheet.css}
    ${slips.css}
    @media screen{.slips-part{padding:18px;border-top:12px solid #475569} .slips-part .slip{margin-bottom:24px}}
  </style></head><body>${sheet.body}${slips.body}</body></html>`;
}

// The month's register, landscape A4.
export function attendanceHtml(att, { business = 'Kelete' } = {}) {
  const cell = (c) => { const k = ATTENDANCE[c.code]; return `<td class="c"${k ? ` style="background:${k.bg};color:${k.fg}"` : ''}>${c.code || (c.source === 'none' ? '?' : '')}</td>`; };
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Attendance ${esc(att.period)}</title><style>
    @page{size:A4 landscape;margin:8mm} body{font:11px Arial,sans-serif;color:#0f172a;margin:0;padding:14px;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact} @media print{body{padding:0}}
    h1{font-size:18px;margin:2px 0 10px} table{border-collapse:collapse;width:100%} th,td{border:1px solid #cbd5e1;padding:4px 3px;text-align:center} td:first-child,th:first-child{text-align:left;padding-left:6px;white-space:nowrap} th{background:#f1f5f9} .c{font-weight:700;width:2.3%} p{color:#475569}
  </style></head><body><div>${esc(business)}</div><h1>Attendance for ${esc(periodLabel(att.period))}</h1>
  <table><thead><tr><th>Employee</th>${att.days.map((d) => `<th>${Number(d.slice(8))}</th>`).join('')}<th>Worked</th><th>Absent</th><th>Leave</th></tr></thead>
  <tbody>${att.rows.map((r) => `<tr><td><b>${esc(r.name)}</b></td>${r.cells.map(cell).join('')}<td><b>${r.totals.worked}</b></td><td><b>${r.totals.absent}</b></td><td><b>${r.totals.leave}</b></td></tr>`).join('')}</tbody></table>
  <p>${Object.entries(ATTENDANCE).map(([k, v]) => `${k} ${v.label}`).join(' · ')} · ? Not marked</p></body></html>`;
}

// ── Details a payslip prints ────────────────────────────────────────────────
export const CASH = 'Cash';
export const DETAIL_KEYS = ['nrc', 'napsa_no', 'tpin', 'bank_name', 'bank_account'];
// Which of them this person still needs. Nobody exempt is asked for a number.
export function missingDetails(s) {
  return DETAIL_KEYS.filter((k) => !String(s[k] || '').trim()
    && !(k === 'napsa_no' && s.napsa_exempt) && !(k === 'tpin' && s.paye_exempt) && !(k === 'bank_account' && s.bank_name === CASH));
}
// What is wrong with one box, or null. `stop` keeps it from being saved; the
// rest is a warning, since two people can share an account.
export function detailProblem(key, person, everyone = []) {
  const v = String(person[key] || '').replace(/\s/g, '');
  if (!v || key === 'bank_name') return null;
  if (key === 'nrc' && v.replace(/[/-]/g, '').length !== 9) return { stop: true, text: 'An NRC has 9 digits.' };
  if (key === 'tpin' && !/^\d{10}$/.test(v)) return { stop: true, text: 'A TPIN has 10 digits.' };
  const same = everyone.find((o) => o.sync_id !== person.sync_id && String(o[key] || '').replace(/\s/g, '') === v
    && (key !== 'bank_account' || o.bank_name === person.bank_name));
  return same ? { stop: key !== 'bank_account', text: `Same as ${same.name}.` } : null;
}
export const nrcFormat = (raw) => {
  const d = String(raw || '').replace(/\D/g, '').slice(0, 9);
  return d.length > 8 ? `${d.slice(0, 6)}/${d.slice(6, 8)}/${d.slice(8)}` : d.length > 6 ? `${d.slice(0, 6)}/${d.slice(6)}` : d;
};

// ── How pay is worked out ───────────────────────────────────────────────────
// The rates come from the server (services/hrPayroll.js), which does the real
// sum; this shows it step by step, and what it becomes while HR adds things.
const c2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const amt = (n) => c2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (r) => `${c2(r * 100)}%`;
function payeSteps(taxable, bands) {
  let prev = 0, tax = 0; const parts = [];
  for (const b of bands) {
    const top = b.upto ?? Infinity, slice = Math.min(taxable, top) - prev;
    if (slice <= 0) break;
    tax += slice * b.rate; if (b.rate > 0) parts.push(`${pct(b.rate)} × ${amt(slice)}`);
    prev = top;
  }
  return { tax: c2(tax), parts };
}
// `extra`: { add, take } being typed, not saved yet. A line that is frozen or
// was worked out at other rates keeps its own amounts, without a formula.
export function payWorking(l, rates, extra = {}) {
  const add = Number(extra.add) || 0, take = Number(extra.take) || 0, live = add > 0 || take > 0;
  const additions = c2(l.additions + add), gross = c2(Math.max(0, l.basic + additions - (l.absence || 0)));
  const step = (key, label, value, how) => ({ key, label, value, how });
  let napsa = l.napsa, nhima = l.nhima, paye = l.paye, howN = '', howH = '', howP = '';
  if (rates) {
    const off = { napsa: l.gross > 0 && !l.napsa, nhima: l.gross > 0 && !l.nhima };
    const cap = gross * rates.napsa_rate > rates.napsa_cap;
    const N = off.napsa ? 0 : c2(Math.min(gross * rates.napsa_rate, rates.napsa_cap)), H = off.nhima ? 0 : c2(gross * rates.nhima_rate);
    const base = c2(Math.max(0, gross - N)), P = payeSteps(base, rates.paye_bands), was = payeSteps(c2(Math.max(0, l.gross - l.napsa)), rates.paye_bands).tax;
    const exemptP = was > 0 && !l.paye;
    if (live) { napsa = N; nhima = H; paye = exemptP ? 0 : P.tax; }
    if (Math.abs(napsa - N) < 0.011) howN = off.napsa ? 'Exempt' : cap ? `${pct(rates.napsa_rate)} of gross, but never more than ${amt(rates.napsa_cap)}` : `${pct(rates.napsa_rate)} × gross ${amt(gross)}`;
    if (Math.abs(nhima - H) < 0.011) howH = off.nhima ? 'Exempt' : `${pct(rates.nhima_rate)} × gross ${amt(gross)}`;
    if (exemptP) howP = 'Exempt';
    else if (Math.abs(paye - P.tax) < 0.011) howP = P.parts.length ? `Gross − NAPSA = ${amt(base)}. First ${amt(rates.paye_bands[0].upto)} free, then ${P.parts.join(' + ')}` : `Gross − NAPSA = ${amt(base)}. No tax up to ${amt(rates.paye_bands[0].upto)}`;
  }
  const shortage = c2((l.shortages || 0) + (l.shortage_plan || 0)), other = c2((l.other_deductions || 0) + take), back = paidBack(l);
  const net = live ? c2(gross - napsa - nhima - paye - shortage - (l.advance || 0) - other) : l.net;
  return { gross, net, steps: [
    step('basic', 'Basic salary', l.basic), step('add', 'Additions', additions),
    ...(l.absence > 0 ? [step('absence', 'Absence', -l.absence, 'Approved by HR or HQ')] : []),
    step('gross', 'Gross pay', gross, `Basic + additions${l.absence > 0 ? ' − absence' : ''}`),
    step('napsa', 'NAPSA', -napsa, howN), step('nhima', 'NHIMA', -nhima, howH), step('paye', 'PAYE', -paye, howP),
    ...(shortage + back > 0 ? [step('short', 'Shortages', -c2(shortage + back), 'From cash reports and pump shifts')] : []),
    ...(back > 0 ? [step('back', 'Paid back in cash', back, 'Clears the shortage; it is not extra pay')] : []),
    ...(l.advance > 0 ? [step('advance', 'Advance', -l.advance, "This month's instalment")] : []),
    ...(other > 0 ? [step('other', 'Other deductions', -other)] : []),
    step('net', 'Net pay', net, 'Gross − everything taken off'),
  ] };
}

// What HR can add. Each is stored as one of the kinds the server knows.
export const ADDITIONS = [
  ['Housing allowance', 'Allowance'], ['Transport allowance', 'Allowance'], ['Lunch allowance', 'Allowance'], ['Other allowance', 'Allowance'],
  ['Overtime', 'Overtime'], ['Bonus', 'Bonus'], ['Deduction', 'Deduction'],
];
// One hour of overtime: basic ÷ 208 hours (a 48-hour week) × 1.5.
export const overtimePay = (basic, hours) => c2(((Number(basic) || 0) / 208) * 1.5 * (Number(hours) || 0));
export function additionBody(row, basic) {
  const [name, kind] = ADDITIONS.find((x) => x[0] === row.what) || ADDITIONS[3];
  const note = String(row.note || '').trim();
  const label = kind === 'Allowance' && name !== 'Other allowance' ? name.replace(' allowance', '') : kind === 'Overtime' && Number(row.hours) > 0 ? `${Number(row.hours)} hours` : '';
  return { kind, amount: row.amount === '' && kind === 'Overtime' ? overtimePay(basic, row.hours) : Number(row.amount) || 0, note: [label, note].filter(Boolean).join(', ') };
}

// ── Progress ────────────────────────────────────────────────────────────────
// Four steps, each done, now or next, with who and when.
export function paySteps(pay) {
  const s = pay?.submission || {}, t = pay?.totals || {}, key = payrollState(pay).key, own = pay?.book === 'hq';
  const at = { draft: 0, returned: 0, waiting: 1, accounts: 2, approved: 4 }[key];
  const state = (i) => (i < at ? 'done' : i === at ? 'now' : 'next');
  const by = (when, name) => [when && stamp(when), name].filter(Boolean).join(', ');
  return [
    { key: 'hr', label: at > 0 ? 'Sent by HR' : 'HR prepares', note: at > 0 ? by(s.submitted_at, s.submitted_by) : key === 'returned' ? (own ? 'Undone, to be fixed' : 'HQ sent it back to be fixed') : 'Not sent yet' },
    { key: 'hq', label: at > 1 ? 'HQ approved' : 'HQ approves', note: at > 1 ? by(s.decided_at, s.decided_by) : at === 1 ? 'With HQ now' : '' },
    { key: 'accounts', label: at > 2 ? 'Accounts paid' : 'Accounts pays', note: at > 2 ? by(s.paid_at, s.paid_by) || (s.pay_date ? dayLabel(s.pay_date) : '') : at === 2 ? `With Accounts now, ${t.paid_people || 0} of ${t.people} paid` : '' },
    { key: 'paid', label: 'People paid', note: at > 3 ? `${t.people} ${t.people === 1 ? 'person' : 'people'}, ${kwacha(t.net)}` : t.paid_people > 0 ? `${kwacha(t.paid_net)} so far` : '' },
  ].map((x, i) => ({ ...x, state: state(i) })).filter((x) => !own || x.key !== 'hq');
}
// Days away that pay may be taken off for: absent, and leave without pay.
export const daysAway = (l) => (l?.details?.attendance?.absent || 0) + (l?.details?.attendance?.unpaid || 0);
