// HR & Payroll at Head Office (2026-12-28). One list: Head Office's own staff
// and every branch. Click one to open it: its payroll (approve and pay, or
// return), its workers, attendance and advances. Branch HR prepares; HQ pays
// from HQ's Cash Book. Head Office's own staff open in the ordinary HR page;
// HR sends their pay to Accounts, who pay it here like a branch's.
// The rules are on the server (backend/routes/hqPayroll.js).
import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FiUsers, FiArrowLeft, FiChevronRight, FiCheckCircle, FiCornerUpLeft, FiEye, FiPrinter, FiRotateCcw, FiUserX, FiX } from 'react-icons/fi';
import {
  hqPayrollList, hqPayrollBranch, hqPayrollApprove, hqPayrollPay, hqPayrollReturn, hqPayrollUndo, hqPayrollAbsence, hqPayrollRemit, hqPayrollUndoRemit,
  hrPayroll, hqAdvanceApprove, hqAdvancePay, hqAdvanceDecline, hqAdvanceUndo,
} from '../services/api';
import { useAuth } from '../context/AuthContext';
import { PageHero, useDialog } from '../ux/ForecourtKit';
import { businessToday } from '../utils/businessDate';
import { periodLabel, shiftPeriod, kwacha, fullPayrollHtml, payslipsHtml, bankListHtml, stamp, suggestAbsence, dayLabel, daysAway } from '../ux/hrModel';
import PayrollTable, { PayrollTotals } from '../components/hr/PayrollTable';
import Attendance from '../components/hr/Attendance';
import HqGratuity from '../components/hr/HqGratuity';
import PayProgress from '../components/hr/PayProgress';
import PrintPreview from '../components/hr/PrintPreview';
import HR from './HR';
import Portal from '../utils/Portal';

const errText = (e, fallback) => e?.response?.data?.error || fallback;
const STATE = {
  waiting: ['Waiting for approval', 'is-draft'], accounts: ['With Accounts', 'is-draft'], approved: ['Paid', 'is-final'], returned: ['Returned', 'is-returned'],
  not_sent: ['Not sent yet', ''], error: ['Could not be read', 'is-returned'],
};
const Badge = ({ state }) => <span className={`k-hr-badge ${STATE[state][1]}`} style={STATE[state][1] ? undefined : { background: '#f1f5f9', border: '1px solid #cbd5e1', color: '#334155' }}>{STATE[state][0]}</span>;

// One worker, to look at. The branch HR changes these details.
function Worker({ w, days, line, period, onSlip, onClose }) {
  const facts = [['Employee ID', w.employee_code], ['Phone', w.phone], ['NRC', w.nrc], ['Started', w.start_date && dayLabel(w.start_date)],
    ...(w.contract_type === 'Fixed' ? [['Fixed contract', `${dayLabel(w.contract_start)} to ${dayLabel(w.contract_end)}`], ['Gratuity', `${w.gratuity_percent}%, paid ${w.gratuity_when === 'Yearly' ? 'every year' : 'at the end'}`]] : []),
    ['NAPSA number', w.napsa_no], ['NHIMA number', w.nhima_no], ['TPIN', w.tpin], ['Bank', [w.bank_name, w.bank_account].filter(Boolean).join(', ')]];
  const money = line && [['Basic salary', line.basic], ['Allowances, extra pay', line.additions], ...(line.absence > 0 ? [['Absence deducted', -line.absence]] : []), ['Gross pay', line.gross],
    ['NAPSA', -line.napsa], ['NHIMA', -line.nhima], ['PAYE', -line.paye], ['Shortages', -((line.shortages || 0) + (line.shortage_plan || 0))], ['Advances, other', -((line.advance || 0) + (line.other_deductions || 0))]];
  return (
    <Portal>
      <div className="k-sup-overlay" role="dialog" aria-modal="true" aria-label={w.name} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        <div className="k-sup-modal">
          <header className="k-sup-modal-head"><h3>{w.name}{w.job_title ? `, ${w.job_title}` : ''}</h3><button type="button" onClick={onClose} aria-label="Close" autoFocus><FiX /></button></header>
          <div className="k-sup-modal-body k-hr-form">
            <div className="k-hr-sum">{facts.map(([k, v]) => <div key={k}><span>{k}</span><b>{v || '—'}</b></div>)}</div>
            <h4 style={{ margin: 0 }}>{periodLabel(period)}</h4>
            {days && <p className="k-sup-sub" style={{ margin: 0 }}>{days.worked} days worked, {days.absent} absent, {days.leave} on leave{days.unmarked > 0 ? `, ${days.unmarked} not marked` : ''}</p>}
            {money ? <div className="k-hr-sum">{money.map(([k, v]) => <div key={k}><span>{k}</span><b className={v < 0 ? 'k-hr-neg' : undefined}>{kwacha(v || 0)}</b></div>)}<div className="is-net"><span>Net pay</span><b>{kwacha(line.net)}</b></div></div>
              : <p className="k-sup-sub">Not on this month's payroll.</p>}
          </div>
          <footer className="k-hr-modal-foot">{line && <button type="button" className="btn" onClick={() => onSlip(line)}><FiEye /> View payslip</button>}<button type="button" className="btn btn-primary" onClick={onClose}>Close</button></footer>
        </div>
      </div>
    </Portal>
  );
}

export default function HqPayroll() {
  const { user, hasPermission, hasPageAccess, isAllAccess } = useAuth();
  const isAdmin = user?.role === 'Administrator';
  const mayPay = isAllAccess() || ['HRPay', 'HRPay:Add', 'HRPay:Edit'].some((p) => hasPermission(p));
  const mayDecide = isAllAccess() || ['HRApprove', 'HRApprove:Add', 'HRApprove:Edit'].some((p) => hasPermission(p));
  const [dialog, ui] = useDialog();
  const [period, setPeriod] = useState(businessToday().slice(0, 7));
  const [list, setList] = useState(null);
  // What is open is in the address, so the browser's Back returns to the list.
  const [params, setParams] = useSearchParams();
  const slug = params.get('branch') || '', paying = params.get('pay') === '1', ownBook = slug === 'hq';
  const setSlug = (v) => setParams(v ? { branch: v } : {});
  const [tab, setTab] = useState('payroll');
  const [own, setOwn] = useState(null);             // Head Office's own payroll
  const [worker, setWorker] = useState(null);
  const seesBranches = hasPageAccess('HRApprove', 'HRPay');
  const seesOwn = hasPageAccess('HR');
  const [one, setOne] = useState(null);
  const [from, setFrom] = useState('Bank');
  const [date, setDate] = useState(businessToday());
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState([]);         // whom Accounts is about to pay; nobody ticked: everybody
  useEffect(() => { setPicked([]); }, [slug, period]);
  const [preview, setPreview] = useState(null);

  const loadList = useCallback(async () => {
    if (seesOwn) hrPayroll(period).then((r) => setOwn(r.data)).catch(() => setOwn(null));
    if (!seesBranches) { setList({ branches: [], advances: [], paid_advances: [] }); return; }
    try { setList((await hqPayrollList(period)).data); } catch (e) { setList({ error: errText(e, 'Branch payrolls could not be loaded.') }); }
  }, [period, seesOwn, seesBranches]);
  useEffect(() => { loadList(); }, [loadList, slug]);
  useEffect(() => {
    setWorker(null);
    if (!slug || (ownBook && seesOwn && !paying)) { setOne(null); return undefined; }
    let live = true;
    setOne(null);
    hqPayrollBranch(slug, period).then((r) => { if (live) setOne(r.data); }).catch((e) => { if (live) setOne({ error: errText(e, 'This branch could not be read.') }); });
    return () => { live = false; };
  }, [slug, period, ownBook, seesOwn, paying]);

  // Runs an action. If HQ's account would go below zero the server says so
  // first; the person can still go ahead. Returns whether it was done.
  const run = async (fn, failTitle) => {
    setBusy(true);
    const attempt = async (force) => {
      const r = await fn(force);
      setPicked([]);
      if (r?.data?.branch) setOne(r.data);
      else if (slug) setOne((await hqPayrollBranch(slug, period)).data);
      await loadList();
      return true;
    };
    try { return await attempt(false); } catch (e) {
      const msg = errText(e, 'Please try again.');
      if (e?.response?.status === 409 && /force_overdraw/.test(msg)) {
        const ok = await ui.confirm({ title: 'Account would be overdrawn', text: msg.replace(/ Top it up first, or re-send.*$/, ' Pay anyway?'), okLabel: 'Pay anyway', danger: true });
        if (!ok) return false;
        try { return await attempt(true); } catch (e2) { await ui.alert({ title: failTitle, text: errText(e2, 'Please try again.') }); return false; }
      }
      await ui.alert({ title: failTitle, text: msg });
      if (slug) hqPayrollBranch(slug, period).then((r) => setOne(r.data)).catch(() => {});
      loadList();
      return false;
    } finally { setBusy(false); }
  };
  const fromLabel = from === 'Mobile money' ? 'Mobile Money' : from;

  const due = (one?.lines || []).filter((l) => !l.paid), chosen = picked.length ? due.filter((l) => picked.includes(l.staff_sync_id)) : due;
  const dueNet = Math.round(chosen.reduce((t, l) => t + Math.max(0, l.net), 0) * 100) / 100;
  const count = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;
  // Absence nobody has settled is shown before approving.
  const approve = async () => {
    const open = one.lines.filter((l) => !l.paid && daysAway(l) > 0 && !(l.absence > 0)).map((l) => l.name);
    if (!(await ui.confirm({ title: `Approve ${one.branch.name}'s payroll?`, text: `${kwacha(one.totals.net)} for ${count(due.length)}, ${periodLabel(period)}. It goes to Accounts, who pay it. No money moves yet.${open.length ? ` Nothing is taken off for days away for ${open.join(', ')}.` : ''}`, okLabel: 'Approve and send to Accounts' }))) return;
    await run(() => hqPayrollApprove(one.branch.slug, period, { submission: one.submission.sync_id, net: one.totals.net }), 'Not approved');
  };
  const payPeople = async () => {
    if (!(await ui.confirm({ title: `Pay ${count(chosen.length)} at ${one.branch.name}?`, text: `${kwacha(dueNet)} for ${periodLabel(period)}, from HQ ${fromLabel}, dated ${date}. It is recorded in HQ's Cash Book, and ${ownBook ? 'HR' : 'the branch'} sees that they are paid.`, okLabel: `Pay ${kwacha(dueNet)}` }))) return;
    await run((force) => hqPayrollPay(one.branch.slug, period, { net: dueNet, staff_sync_ids: picked.length ? chosen.map((l) => l.staff_sync_id) : undefined, paid_from: from, date, force_overdraw: force }), 'Not paid');
  };
  const sendBack = async () => {
    const reason = await ui.prompt({ title: `Return to ${one.branch.name}?`, text: 'The branch HR sees your reason, fixes it and sends it again.', label: 'What needs fixing', minLength: 3 });
    if (reason) await run(() => hqPayrollReturn(one.branch.slug, period, reason), 'Not returned');
  };
  const undo = async () => {
    const reason = await ui.prompt({ title: `Undo ${one.branch.name}'s approval?`, text: `The payroll goes back to ${ownBook ? 'HR' : 'the branch'}. Anything already paid is cancelled in HQ's Cash Book.`, label: 'Reason', minLength: 3 });
    if (reason) await run(() => hqPayrollUndo(one.branch.slug, period, reason), 'Not undone');
  };
  const absence = async (l) => {
    const days = daysAway(l);
    const v = await ui.prompt({ title: `Absence · ${l.name}`, text: `${days} ${days === 1 ? 'day' : 'days'} absent. Basic ${kwacha(l.basic)} ÷ 26 × ${days} = ${kwacha(suggestAbsence(l.basic, days))}. Enter the amount to take off pay, or 0 for nothing.`, label: 'Amount (K)', defaultValue: String(l.absence > 0 ? l.absence : suggestAbsence(l.basic, days)) });
    if (v === null || v === undefined) return;
    if (!/^\d+(\.\d{1,2})?$/.test(String(v).trim())) { await ui.alert({ title: 'Not changed', text: 'Enter an amount in Kwacha, such as 134.62.' }); return; }
    await run(() => hqPayrollAbsence(one.branch.slug, period, { staff_sync_id: l.staff_sync_id, amount: Number(v), note: `${days} ${days === 1 ? 'day' : 'days'} absent` }), 'Not changed');
  };
  const remit = async (k) => {
    if (await ui.confirm({ title: `Pay ${k.kind} for ${one.branch.name}?`, text: `${kwacha(k.total)} from HQ ${fromLabel}, dated ${date}: employee ${kwacha(k.employee)}${k.employer > 0 ? ` and employer ${kwacha(k.employer)}` : ''}.`, okLabel: `Pay ${kwacha(k.total)}` })) {
      await run((force) => hqPayrollRemit(one.branch.slug, period, { kind: k.kind, paid_from: from, date, force_overdraw: force }), 'Not paid');
    }
  };
  const undoRemit = async (k) => {
    if (await ui.confirm({ title: `Undo ${k.kind}?`, text: `The payment ${k.paid.pv_number || ''} is cancelled in HQ's Cash Book.`, okLabel: 'Undo', danger: true })) await run(() => hqPayrollUndoRemit(one.branch.slug, period, k.kind), 'Not undone');
  };
  const payAdvance = async (a) => {
    if (await ui.confirm({ title: `Pay ${a.name} an advance?`, text: `${kwacha(a.amount)} from HQ ${fromLabel}, dated ${date}. It comes back from pay over ${a.instalments} ${a.instalments === 1 ? 'month' : 'months'} from ${periodLabel(a.start_period)}.`, okLabel: `Pay ${kwacha(a.amount)}` })) {
      await run((force) => hqAdvancePay(a.branch_slug, a.sync_id, { paid_from: from, date, force_overdraw: force }), 'Not paid');
    }
  };
  const approveAdvance = async (a) => {
    if (await ui.confirm({ title: `Approve ${a.name}'s advance?`, text: `${kwacha(a.amount)}. Accounts pays it next. It comes back from pay over ${a.instalments} ${a.instalments === 1 ? 'month' : 'months'} from ${periodLabel(a.start_period)}.`, okLabel: 'Approve' })) await run(() => hqAdvanceApprove(a.branch_slug, a.sync_id), 'Not approved');
  };
  const declineAdvance = async (a) => {
    const reason = await ui.prompt({ title: `Decline ${a.name}'s advance?`, text: 'The branch HR sees your reason.', label: 'Reason', minLength: 3 });
    if (reason) await run(() => hqAdvanceDecline(a.branch_slug, a.sync_id, reason, a.status === 'ToPay'), 'Not declined');
  };

  const undoAdvance = async (a) => {
    if (await ui.confirm({ title: `Undo ${a.name}'s advance?`, text: `The payment ${a.pv_number || ''} is cancelled in HQ's Cash Book and the advance waits for approval again.`, okLabel: 'Undo', danger: true })) await run(() => hqAdvanceUndo(a.branch_slug, a.sync_id), 'Not undone');
  };

  const waiting = (list?.branches || []).filter((b) => b.state === 'waiting').length;
  const toPay = (list?.branches || []).filter((b) => b.state === 'accounts').length;
  const asked = list?.advances?.length || 0;
  const gratuityWaiting = (list?.gratuities || []).filter((g) => g.status !== 'Paid').length;
  const business = one?.branch?.name;

  // Head Office's own staff: the ordinary HR page.
  if (ownBook && seesOwn && !paying) {
    return <HR title="HR & Payroll · Head Office" onBack={() => setSlug('')} onPay={(p) => { setPeriod(p); setTab('payroll'); setParams({ branch: 'hq', pay: '1' }); }} />;
  }

  const month = (
    <div className="k-hr-month">
      <button type="button" onClick={() => setPeriod(shiftPeriod(period, -1))} aria-label="Previous month">‹</button>
      <input type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} aria-label="Month" />
      <button type="button" onClick={() => setPeriod(shiftPeriod(period, 1))} aria-label="Next month">›</button>
    </div>
  );
  const payFrom = (
    <div className="k-hr-month">
      <label className="k-sup-sub">Pay from <select value={from} onChange={(e) => setFrom(e.target.value)}>{['Bank', 'Cash', 'Mobile money'].map((m) => <option key={m} value={m}>HQ {m === 'Mobile money' ? 'Mobile Money' : m}</option>)}</select></label>
      <label className="k-sup-sub">Date <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>
    </div>
  );

  // ── The list ──────────────────────────────────────────────────────────────
  if (!slug) {
    const ownState = own && (own.status === 'final' || own.status === 'paid' ? ['Paid', 'is-final'] : own.totals.paid_people > 0 ? [`${own.totals.paid_people} of ${own.lines.length} paid`, 'is-draft'] : own.status === 'to_pay' ? STATE.accounts : STATE.not_sent);
    const open = (key) => { setTab('payroll'); setSlug(key); };
    const row = (key, name, sub, badge, people, sent, gross, net, advances) => (
      <tr key={key} className="k-hr-open" onClick={() => open(key)}>
        <td><button type="button" className="k-hr-branch" onClick={(e) => { e.stopPropagation(); open(key); }}>{name}</button><div className="k-hr-job">{sub}</div></td>
        <td>{badge}</td><td className="r k-num">{people}</td><td className="k-sup-sub">{sent}</td>
        <td className="r k-num">{gross}</td><td className="r k-num k-hr-net">{net}</td><td className="r k-num">{advances}</td><td className="r"><FiChevronRight aria-hidden="true" /></td>
      </tr>
    );
    return (
      <div className="page-content k-hr">
        {dialog}
        <PageHero icon={<FiUsers />} title="HR & Payroll" subtitle="Click a branch to see its workers, check its payroll, approve it and pay." />
        <div className="k-hr-bar">{month}
          {list?.branches && seesBranches && <span className="k-sup-sub">{[waiting ? `${waiting} ${waiting === 1 ? 'payroll' : 'payrolls'} waiting for approval` : null, toPay ? `${toPay} for Accounts to pay` : null, !waiting && !toPay ? 'No payroll is waiting' : null, asked ? `${asked} ${asked === 1 ? 'advance' : 'advances'} waiting` : null, gratuityWaiting ? `${gratuityWaiting} ${gratuityWaiting === 1 ? 'gratuity' : 'gratuities'} waiting` : null].filter(Boolean).join(' · ')}</span>}
        </div>
        {list?.error && <p className="k-hr-error" role="alert">{list.error}</p>}
        {!list ? <div className="k-sup-empty">Loading…</div> : (
          <div className="table-container k-hr-sheet">
            <table className="data-table k-hr-table">
              <thead><tr><th>Branch</th><th>Payroll</th><th className="r">Workers</th><th>Sent to HQ</th><th className="r">Gross pay</th><th className="r">Net pay</th><th className="r">Advances<br />waiting</th><th aria-label="Open" /></tr></thead>
              <tbody>
                {(list.branches || []).filter((b) => b.slug !== 'hq' || !(seesOwn && own)).map((b) => {
                  const sent = ['waiting', 'accounts', 'approved'].includes(b.state), t = b.totals || {}, adv = (list.advances || []).filter((a) => a.branch_slug === b.slug).length;
                  return row(b.slug, b.name, b.error || (b.slug === 'hq' ? "HQ's own staff" : 'Branch'), <Badge state={b.state} />, t.people ?? '—',
                    sent && b.submission ? `${stamp(b.submission.submitted_at)} by ${b.submission.submitted_by}` : '—', sent ? kwacha(t.gross) : '—', sent ? kwacha(t.net) : '—', adv || '—');
                })}
                {seesOwn && own && row('hq', 'Head Office', "HQ's own staff", <span className={`k-hr-badge ${ownState[1]}`}>{ownState[0]}</span>, own.totals.people, '—', kwacha(own.totals.gross), kwacha(own.totals.net), '—')}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  // ── One branch ────────────────────────────────────────────────────────────
  const adv = (l) => (l || []).filter((a) => a.branch_slug === slug);
  const askedHere = adv(list?.advances).filter((a) => a.status === 'Requested'), advToPay = adv(list?.advances).filter((a) => a.status === 'ToPay'), paidHere = adv(list?.paid_advances);
  const gratuities = adv(list?.gratuities), gratuityOpen = gratuities.filter((g) => g.status !== 'Paid').length;
  const lineOf = (id) => one?.lines?.find((l) => l.staff_sync_id === id);
  const daysOf = (id) => one?.attendance?.rows.find((r) => r.staff_sync_id === id)?.totals;
  const workers = one?.staff ? [...one.staff].sort((a, b) => (b.status === 'Active') - (a.status === 'Active') || a.name.localeCompare(b.name)) : [];
  const canPay = mayPay && one && (one.state === 'accounts' || advToPay.length > 0 || gratuities.some((g) => g.status === 'ToPay' || (g.tax > 0 && !g.tax_pv_number)) || (one.state === 'approved' && one.remittances.kinds.some((k) => !k.paid && k.total > 0)));
  const slip = (l) => setPreview({ title: `Payslip · ${l.name}`, html: payslipsHtml([l], { business, period, staff: one.staff, final: !!l.paid }) });
  return (
    <div className="page-content k-hr">
      {dialog}
      <div className="k-hr-back"><button type="button" className="btn" onClick={() => setSlug('')}><FiArrowLeft /> All branches</button></div>
      <div className="k-hr-bar">
        <div className="k-hr-month"><h2 className="k-hr-title">{business || 'Loading…'}</h2>{one?.state && <Badge state={one.state} />}
</div>
        {month}
      </div>
      {one?.error && <p className="k-hr-error" role="alert">{one.error}</p>}
      {one && !one.error && (
        <>
          <div className="k-hr-bar">
            <div className="k-sup-chips" role="tablist" aria-label={business}>
              {[['payroll', 'Payroll'], ['workers', `Workers (${workers.filter((w) => w.status === 'Active').length})`], ['attendance', 'Attendance'], ['advances', `Advances${askedHere.length + advToPay.length ? ` (${askedHere.length + advToPay.length} waiting)` : ''}`], ['gratuity', `Gratuity${gratuityOpen ? ` (${gratuityOpen} waiting)` : ''}`]].map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>
              ))}
            </div>
            {canPay && ['payroll', 'advances', 'gratuity'].includes(tab) && payFrom}
          </div>

          {tab === 'payroll' && (
            <>
              <div className="k-hr-actions" style={{ marginBottom: 14, justifyContent: 'flex-end' }}>
                <button type="button" className="btn" disabled={!one.lines.length} onClick={() => setPreview({ title: `Payroll · ${business}`, html: fullPayrollHtml(one, { business, period, staff: one.staff, final: one.state === 'approved' }) })}><FiEye /> View payroll</button>
                {one.state === 'approved' && <button type="button" className="btn" onClick={() => setPreview({ title: `Payslips · ${business}`, html: payslipsHtml(one.lines, { business, period, staff: one.staff, final: true }) })}><FiEye /> View payslips</button>}
                {['waiting', 'accounts', 'approved'].includes(one.state) && <button type="button" className="btn" onClick={() => setPreview({ title: `Bank list · ${business}`, html: bankListHtml(one.lines, one.staff, { business, period, paidFrom: one.submission?.paid_from || '' }) })}><FiPrinter /> Bank list</button>}
                {one.state === 'waiting' && mayDecide && <button type="button" className="btn" disabled={busy} onClick={sendBack}><FiCornerUpLeft /> Return to branch</button>}
                {one.state === 'waiting' && mayDecide && <button type="button" className="btn btn-primary" disabled={busy} onClick={approve}><FiCheckCircle /> Approve and send to Accounts</button>}
                {one.state === 'accounts' && mayPay && <button type="button" className="btn btn-primary" disabled={busy} onClick={payPeople}><FiCheckCircle /> {picked.length ? `Pay ${picked.length} ${picked.length === 1 ? 'person' : 'people'}` : 'Pay everyone'} {kwacha(dueNet)}</button>}
                {((one.submission?.status === 'Approved' && isAdmin) || (one.state === 'accounts' && (isAdmin || (mayDecide && !ownBook && !one.totals.paid_people)))) && <button type="button" className="btn" disabled={busy} onClick={undo}><FiRotateCcw /> {ownBook ? 'Send back to HR' : 'Undo approval'}</button>}
              </div>
              <PayProgress pay={one} />
              {one.state === 'accounts' && !mayPay && !ownBook && <p className="k-hr-note">Approved. Accounts pays it next.</p>}
              {one.state === 'waiting' && !mayDecide && <p className="k-hr-note">HQ has not approved this yet. You can pay it once it is approved.</p>}
              {['not_sent', 'returned'].includes(one.state) && <p className="k-hr-note">{one.state === 'returned' ? <><b>Returned:</b> {one.submission.decision_note} </> : null}{ownBook ? 'HR has not sent this month to Accounts.' : 'The branch has not sent this month.'} These are its figures so far, and they can still change.</p>}
              {one.submission?.note && <p className="k-hr-note"><b>Note from HR:</b> {one.submission.note}</p>}
              {one.lines.length === 0 ? <div className="k-sup-empty">No staff on this payroll yet.</div> : (
                <>
                  <PayrollTotals pay={one} />
                  <PayrollTable pay={one} pick={one.state === 'accounts' && mayPay ? {
                    head: <input type="checkbox" checked={picked.length > 0 && picked.length === due.length} onChange={() => setPicked(picked.length === due.length ? [] : due.map((l) => l.staff_sync_id))} aria-label="Pick everyone not yet paid" />,
                    isPicked: (l) => picked.includes(l.staff_sync_id),
                    cell: (l) => !l.paid && <input type="checkbox" checked={picked.includes(l.staff_sync_id)} onChange={() => setPicked((p) => (p.includes(l.staff_sync_id) ? p.filter((x) => x !== l.staff_sync_id) : [...p, l.staff_sync_id]))} aria-label={`Pick ${l.name} to pay now`} />,
                  } : null} actions={(l) => (
                    <>
                      {l.paid && <span className="k-hr-inline k-hr-ok" title={`${l.paid.pv_number || 'Nothing to pay'}, ${l.paid.pay_date || ''}, from HQ ${l.paid.paid_from || ''}`}><FiCheckCircle /> Paid</span>}
                      {one.state === 'waiting' && mayDecide && !l.paid && (daysAway(l) > 0 || l.absence > 0) && <button type="button" disabled={busy} onClick={() => absence(l)} title="Approve, change or remove an absence deduction"><FiUserX /> Absence</button>}
                      <button type="button" onClick={() => slip(l)} title="See the payslip" aria-label={`Payslip for ${l.name}`}><FiEye /></button>
                    </>
                  )} />
                </>
              )}
              {one.state === 'approved' && one.remittances.kinds.some((k) => k.total > 0 || k.paid) && (
                <div className="k-sup-kpis" style={{ marginTop: 16 }}>
                  {one.remittances.kinds.map((k) => (
                    <div key={k.kind} className={`k-sup-kpi${k.paid ? ' is-net' : ''}`}><span>{k.kind} to pay over</span><strong>{kwacha(k.total)}</strong>
                      <em>employee {kwacha(k.employee)}{k.employer > 0 && ` · employer ${kwacha(k.employer)}`}</em>
                      <div className="k-hr-actions" style={{ marginTop: 8 }}>
                        {k.paid ? <><em>Paid {k.paid.paid_at} · {k.paid.pv_number}</em>{isAdmin && k.paid.paid_book === 'hq' && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => undoRemit(k)}><FiRotateCcw /> Undo</button>}</>
                          : mayPay && k.total > 0 && <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => remit(k)}>Pay {k.kind}</button>}
                      </div></div>
                  ))}
                </div>
              )}
            </>
          )}

          {tab === 'workers' && (workers.length === 0 ? <div className="k-sup-empty">No workers yet. HR adds them.</div> : (
            <div className="table-container k-hr-sheet">
              <table className="data-table k-hr-table">
                <thead><tr><th>Worker</th><th>Employee ID</th><th>Phone</th><th>Status</th><th className="r">Days<br />worked</th><th className="r">Absent</th><th className="r">Leave</th><th className="r">Basic<br />salary</th><th className="r">Net pay,<br />{periodLabel(period)}</th><th aria-label="Open" /></tr></thead>
                <tbody>{workers.map((w) => {
                  const d = daysOf(w.sync_id), l = lineOf(w.sync_id);
                  return (
                    <tr key={w.sync_id} className="k-hr-open" onClick={() => setWorker(w)}>
                      <td><button type="button" className="k-hr-branch" onClick={(e) => { e.stopPropagation(); setWorker(w); }}>{w.name}</button><div className="k-hr-job">{w.job_title || ''}</div></td>
                      <td>{w.employee_code || '—'}</td><td>{w.phone || '—'}</td><td>{w.status === 'Active' ? 'Active' : `Left${w.end_date ? ` ${dayLabel(w.end_date)}` : ''}`}</td>
                      <td className="r k-num">{d ? d.worked : '—'}</td><td className={`r k-num${d?.absent > 0 ? ' k-hr-neg' : ''}`}>{d ? d.absent : '—'}</td><td className="r k-num">{d ? d.leave : '—'}</td>
                      <td className="r k-num">{w.basic_salary > 0 ? kwacha(w.basic_salary) : 'not set'}</td><td className="r k-num k-hr-net">{l ? kwacha(l.net) : '—'}</td><td className="r"><FiChevronRight aria-hidden="true" /></td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          ))}

          {tab === 'attendance' && <Attendance data={one.attendance} business={business} />}

          {tab === 'gratuity' && <HqGratuity rows={gratuities} ownBook={ownBook} mayDecide={mayDecide} mayPay={mayPay} isAdmin={isAdmin} busy={busy} run={run} ui={ui} from={from} fromLabel={fromLabel} date={date} />}

          {tab === 'advances' && (
            <>
              {(!ownBook || advToPay.length === 0) && <h3 style={{ margin: '0 0 10px' }}>Waiting for {ownBook ? 'payment' : 'approval'}</h3>}
              {askedHere.length === 0 ? (!ownBook || advToPay.length === 0) && <div className="k-sup-empty">No advances are waiting.</div> : (
                <div className="table-container k-hr-sheet"><table className="data-table k-hr-table">
                  <thead><tr><th>Person</th><th>What for</th><th className="r">Basic salary</th><th className="r">Amount</th><th>Paid back</th><th>Asked by</th><th className="r">Actions</th></tr></thead>
                  <tbody>{askedHere.map((a) => (
                    <tr key={a.sync_id}><td><b>{a.name}</b><div className="k-hr-job">{a.job_title}</div></td><td>{a.kind}: {a.reason}</td>
                      <td className="r k-num">{kwacha(a.basic_salary)}</td><td className="r k-num"><b>{kwacha(a.amount)}</b></td>
                      <td className="k-sup-sub">{a.instalments} × {kwacha(a.amount / a.instalments)} from {periodLabel(a.start_period)}</td><td className="k-sup-sub">{a.created_by}, {dayLabel(a.date)}</td>
                      <td className="r">{mayDecide && <div className="k-sup-actions"><button type="button" className="k-hr-approve" disabled={busy} onClick={() => approveAdvance(a)}><FiCheckCircle /> Approve</button><button type="button" disabled={busy} onClick={() => declineAdvance(a)}>Decline</button></div>}</td></tr>
                  ))}</tbody>
                </table></div>
              )}
              {advToPay.length > 0 && (
                <>
                  <h3 style={{ margin: '16px 0 10px' }}>{ownBook ? 'For Accounts to pay' : 'Approved, for Accounts to pay'}</h3>
                  <div className="table-container k-hr-sheet"><table className="data-table k-hr-table">
                    <thead><tr><th>Person</th><th>What for</th><th className="r">Amount</th><th>{ownBook ? 'Entered by' : 'Approved by'}</th><th className="r">Actions</th></tr></thead>
                    <tbody>{advToPay.map((a) => (
                      <tr key={a.sync_id}><td><b>{a.name}</b><div className="k-hr-job">{a.job_title}</div></td><td>{a.kind}: {a.reason}</td><td className="r k-num"><b>{kwacha(a.amount)}</b></td>
                        <td className="k-sup-sub">{a.decided_by}, {stamp(a.decided_at)}</td>
                        <td className="r"><div className="k-sup-actions">{mayPay && <button type="button" className="k-hr-approve" disabled={busy} onClick={() => payAdvance(a)}><FiCheckCircle /> Pay</button>}{mayDecide && !ownBook && <button type="button" disabled={busy} onClick={() => declineAdvance(a)}>Decline</button>}</div></td></tr>
                    ))}</tbody>
                  </table></div>
                </>
              )}
              {paidHere.length > 0 && (
                <>
                  <h3 style={{ margin: '16px 0 10px' }}>Paid in {periodLabel(period)}</h3>
                  <div className="table-container k-hr-sheet"><table className="data-table k-hr-table">
                    <thead><tr><th>Person</th><th>What for</th><th className="r">Amount</th><th>Paid</th><th>Approved by</th><th aria-label="Actions" /></tr></thead>
                    <tbody>{paidHere.map((a) => (
                      <tr key={a.sync_id}><td><b>{a.name}</b></td><td>{a.kind}: {a.reason}</td><td className="r k-num">{kwacha(a.amount)}</td>
                        <td className="k-sup-sub">{dayLabel(a.date)}, {a.pv_number}</td><td className="k-sup-sub">{a.decided_by}</td>
                        <td className="r">{isAdmin && !a.repaying && <div className="k-sup-actions"><button type="button" disabled={busy} onClick={() => undoAdvance(a)}><FiRotateCcw /> Undo</button></div>}</td></tr>
                    ))}</tbody>
                  </table></div>
                </>
              )}
            </>
          )}
        </>
      )}
      {worker && one && <Worker w={worker} days={daysOf(worker.sync_id)} line={lineOf(worker.sync_id)} period={period} onSlip={slip} onClose={() => setWorker(null)} />}
      {preview && <PrintPreview title={preview.title} html={preview.html} onClose={() => setPreview(null)} />}
    </div>
  );
}
