// HR & Payroll (decision 2026-12-07). Needs the HR permission (Administrators
// have it; others only if granted in Users). Tabs: Payroll, Staff, Advances &
// loans, Leave. Payroll arithmetic is on the server (services/hrPayroll.js):
// shortages from cash reports and fuel shifts come off pay automatically, a
// manager can waive them with a reason, advances come back in instalments,
// and a finalised month is frozen and printed as payslips.
import React, { useEffect, useState, useCallback } from 'react';
import { FiUsers, FiPrinter, FiPlus, FiX, FiCheckCircle, FiRotateCcw, FiChevronDown, FiChevronRight, FiTrash2, FiEdit2 } from 'react-icons/fi';
import {
  hrStaff, hrAddStaff, hrUpdateStaff, hrPayroll, hrFinalise, hrReopen, hrAddAdjustment, hrDeleteAdjustment,
  hrWaive, hrDeleteWaiver, hrAdvances, hrAddAdvance, hrDeleteAdvance, hrLeave, hrAddLeave, hrDeleteLeave, getSettings,
} from '../services/api';
import { useAuth } from '../context/AuthContext';
import { PageHero, useDialog } from '../ux/ForecourtKit';
import Portal from '../utils/Portal';
import printHtml from '../utils/printHtml';
import { businessToday } from '../utils/businessDate';
import { periodLabel, shiftPeriod, kwacha, payslipsHtml } from '../ux/hrModel';

const errText = (e, fallback) => e?.response?.data?.error || fallback;

function Modal({ title, onClose, children, onSave, saving, saveLabel = 'Save' }) {
  return (
    <Portal>
      <div className="k-sup-overlay" role="dialog" aria-modal="true" aria-label={title}>
        <div className="k-sup-modal">
          <header className="k-sup-modal-head"><h3>{title}</h3><button type="button" onClick={onClose} aria-label="Close"><FiX /></button></header>
          <div className="k-sup-modal-body k-hr-form">{children}</div>
          <footer className="k-hr-modal-foot">
            <button type="button" className="btn" onClick={onClose}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={onSave} disabled={saving}>{saving ? 'Saving…' : saveLabel}</button>
          </footer>
        </div>
      </div>
    </Portal>
  );
}

export default function HR() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'Administrator';
  const [dialog, ui] = useDialog();
  const [tab, setTab] = useState('payroll');
  const [period, setPeriod] = useState(businessToday().slice(0, 7));
  const [pay, setPay] = useState(null);
  const [staff, setStaff] = useState([]);
  const [advances, setAdvances] = useState([]);
  const [leave, setLeave] = useState([]);
  const [open, setOpen] = useState(null);           // payroll row expanded
  const [modal, setModal] = useState(null);         // { kind, ... }
  const [form, setForm] = useState({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [business, setBusiness] = useState('Kelete');
  const year = period.slice(0, 4);

  const load = useCallback(async () => {
    try {
      const [p, s, a, l] = await Promise.all([hrPayroll(period), hrStaff(year), hrAdvances(), hrLeave(year)]);
      setPay(p.data); setStaff(s.data || []); setAdvances(a.data || []); setLeave(l.data || []);
    } catch (e) {
      setPay({ error: errText(e, 'HR could not be loaded.') });
    }
  }, [period, year]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { getSettings().then((r) => setBusiness(r.data?.business?.business_name || 'Kelete')).catch(() => {}); }, []);

  const final = pay?.status === 'final';
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const openModal = (kind, initial = {}) => { setForm(initial); setError(''); setModal({ kind }); };
  const save = async (fn, okText) => {
    setSaving(true); setError('');
    try { await fn(); setModal(null); await load(); if (okText) await ui.alert({ title: 'Done', text: okText }); }
    catch (e) { setError(errText(e, 'Could not be saved.')); }
    finally { setSaving(false); }
  };

  const finalise = async () => {
    const ok = await ui.confirm({ title: `Finalise ${periodLabel(period)}?`, text: `Net pay ${kwacha(pay.totals.net)} for ${pay.totals.people} people is frozen, advance repayments are recorded, and payslips can be printed. Only an Administrator can reopen it.`, okLabel: 'Finalise month' });
    if (!ok) return;
    try { await hrFinalise(period); await load(); } catch (e) { await ui.alert({ title: 'Not finalised', text: errText(e, 'The month could not be finalised.') }); }
  };
  const reopen = async () => {
    const ok = await ui.confirm({ title: `Reopen ${periodLabel(period)}?`, text: 'The frozen figures are removed and the month becomes a draft again. Advance repayments taken by this month are undone.', okLabel: 'Reopen' });
    if (!ok) return;
    try { await hrReopen(period); await load(); } catch (e) { await ui.alert({ title: 'Not reopened', text: errText(e, 'The month could not be reopened.') }); }
  };
  const remove = async (what, fn) => {
    if (!(await ui.confirm({ title: `Remove ${what}?`, okLabel: 'Remove' }))) return;
    try { await fn(); await load(); } catch (e) { await ui.alert({ title: 'Not removed', text: errText(e, 'It could not be removed.') }); }
  };
  const printSlips = (lines) => printHtml(payslipsHtml(lines, { business, period, final }));

  const activeStaff = staff.filter((s) => s.status === 'Active');
  const tabs = [['payroll', 'Payroll'], ['staff', `Staff (${activeStaff.length})`], ['advances', 'Advances & loans'], ['leave', 'Leave']];

  return (
    <div className="page-content k-hr">
      {dialog}
      <PageHero icon={<FiUsers />} title="HR & Payroll" subtitle="Staff, pay, shortages, advances and leave. Only people with the HR permission see this page." />

      <div className="k-sup-chips" role="tablist" aria-label="HR" style={{ marginBottom: 14 }}>
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      {pay?.error && <div className="k-hr-error" role="alert">{pay.error}</div>}

      {/* ── Payroll ─────────────────────────────────────────────────────── */}
      {tab === 'payroll' && pay && !pay.error && (
        <>
          <div className="k-hr-bar">
            <div className="k-hr-month">
              <button type="button" onClick={() => setPeriod(shiftPeriod(period, -1))} aria-label="Previous month">‹</button>
              <input type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} aria-label="Month" />
              <button type="button" onClick={() => setPeriod(shiftPeriod(period, 1))} aria-label="Next month">›</button>
              <span className={`k-hr-badge ${final ? 'is-final' : 'is-draft'}`}>{final ? `Finalised${pay.run?.finalised_by ? ` by ${pay.run.finalised_by}` : ''}` : 'Draft — still changing'}</span>
            </div>
            <div className="k-hr-actions">
              <button type="button" className="btn" onClick={() => printSlips(pay.lines)} disabled={!pay.lines.length}><FiPrinter /> Print payslips</button>
              {!final && <button type="button" className="btn btn-primary" onClick={finalise} disabled={!pay.lines.length}><FiCheckCircle /> Finalise month</button>}
              {final && isAdmin && <button type="button" className="btn" onClick={reopen}><FiRotateCcw /> Reopen</button>}
            </div>
          </div>

          <section className="k-sup-kpis" aria-label="Month totals">
            <div className="k-sup-kpi"><span>People</span><strong>{pay.totals.people}</strong><em>{periodLabel(period)}</em></div>
            <div className="k-sup-kpi"><span>Gross pay</span><strong>{kwacha(pay.totals.gross)}</strong><em>salaries + allowances</em></div>
            <div className={`k-sup-kpi${pay.totals.shortages > 0 ? ' is-late' : ''}`}><span>Shortages deducted</span><strong>{kwacha(pay.totals.shortages)}</strong><em>advances {kwacha(pay.totals.advance)} · other {kwacha(pay.totals.other_deductions)}</em></div>
            <div className="k-sup-kpi is-net"><span>Net to pay</span><strong>{kwacha(pay.totals.net)}</strong><em>{final ? 'frozen' : 'changes until finalised'}</em></div>
          </section>

          {pay.unassigned?.length > 0 && (
            <p className="k-hr-note">{pay.unassigned.length} shortage{pay.unassigned.length === 1 ? '' : 's'} ({kwacha(pay.unassigned.reduce((t, u) => t + u.amount, 0))}) came from "All cashiers" cash reports, so nobody can be charged for {pay.unassigned.length === 1 ? 'it' : 'them'}. Save cash reports per cashier to charge the right person.</p>
          )}

          {pay.lines.length === 0 ? <div className="k-sup-empty">Nobody to pay. Add staff on the Staff tab and give them a salary.</div> : (
            <div className="table-container">
              <table className="data-table k-hr-table">
                <thead><tr><th>Person</th><th>Job</th><th className="r">Basic</th><th className="r">Additions</th><th className="r">Shortages</th><th className="r">Advance</th><th className="r">Other</th><th className="r">Net pay</th><th className="r">Actions</th></tr></thead>
                <tbody>
                  {pay.lines.map((l) => {
                    const d = l.details || {};
                    const isOpen = open === l.staff_sync_id;
                    return (
                      <React.Fragment key={l.staff_sync_id}>
                        <tr className={isOpen ? 'is-open' : ''}>
                          <td>
                            <button type="button" className="k-hr-expand" onClick={() => setOpen(isOpen ? null : l.staff_sync_id)} aria-expanded={isOpen}>
                              {isOpen ? <FiChevronDown /> : <FiChevronRight />} <b>{l.name}</b>
                            </button>
                          </td>
                          <td>{l.job_title || '—'}</td>
                          <td className="r k-num">{kwacha(l.basic)}</td>
                          <td className="r k-num">{l.additions ? kwacha(l.additions) : '—'}</td>
                          <td className={`r k-num${l.shortages > 0 ? ' k-hr-neg' : ''}`}>{l.shortages ? `−${kwacha(l.shortages)}` : '—'}</td>
                          <td className="r k-num">{l.advance ? `−${kwacha(l.advance)}` : '—'}</td>
                          <td className="r k-num">{l.other_deductions ? `−${kwacha(l.other_deductions)}` : '—'}</td>
                          <td className={`r k-num k-hr-net${l.net < 0 ? ' k-hr-neg' : ''}`}>{kwacha(l.net)}</td>
                          <td className="r">
                            <div className="k-sup-actions">
                              {!final && <button type="button" onClick={() => openModal('adjust', { staff_sync_id: l.staff_sync_id, name: l.name, kind: 'Allowance', amount: '', note: '' })} title="Allowance, overtime, bonus or deduction"><FiPlus /> Add</button>}
                              <button type="button" onClick={() => printSlips([l])} title="Payslip" aria-label={`Payslip for ${l.name}`}><FiPrinter /></button>
                            </div>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="k-hr-detail"><td colSpan={9}>
                            <div className="k-hr-cols">
                              <div>
                                <h4>Shortages this month</h4>
                                {!(d.shortages || []).length ? <p className="k-sup-sub">None.</p> : (
                                  <ul>{d.shortages.map((s) => (
                                    <li key={s.source_key}>
                                      <span>{s.kind} · {s.date}</span>
                                      <b>{kwacha(s.amount)}</b>
                                      {s.waived > 0 && <em>waived {kwacha(s.waived)}{s.waiver_reason ? ` — ${s.waiver_reason}` : ''}</em>}
                                      {!final && s.deducted > 0 && <button type="button" onClick={() => openModal('waive', { staff_sync_id: l.staff_sync_id, source_key: s.source_key, max: s.deducted, label: `${s.kind} ${s.date}`, amount: String(s.deducted), reason: '' })}>Waive…</button>}
                                    </li>
                                  ))}</ul>
                                )}
                              </div>
                              <div>
                                <h4>Additions and deductions</h4>
                                {![...(d.additions || []), ...(d.other_deductions || [])].length ? <p className="k-sup-sub">None.</p> : (
                                  <ul>{[...(d.additions || []), ...(d.other_deductions || [])].map((a) => (
                                    <li key={a.sync_id}>
                                      <span>{a.kind}{a.note ? ` — ${a.note}` : ''}</span><b>{a.kind === 'Deduction' ? '−' : '+'}{kwacha(a.amount)}</b>
                                      {!final && <button type="button" onClick={() => remove(`this ${a.kind.toLowerCase()}`, () => hrDeleteAdjustment(a.sync_id))} aria-label="Remove"><FiTrash2 /></button>}
                                    </li>
                                  ))}</ul>
                                )}
                                {(d.advances || []).length > 0 && (<>
                                  <h4>Advance repayments</h4>
                                  <ul>{d.advances.map((a) => <li key={a.advance_sync_id}><span>{a.kind} {a.date}{a.reason ? ` — ${a.reason}` : ''}</span><b>−{kwacha(a.instalment)}</b><em>{kwacha(a.remaining_before)} left before this month</em></li>)}</ul>
                                </>)}
                              </div>
                            </div>
                          </td></tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* ── Staff ───────────────────────────────────────────────────────── */}
      {tab === 'staff' && (
        <>
          <div className="k-hr-bar">
            <p className="k-sup-sub" style={{ margin: 0 }}>Everyone with a login is listed automatically. Add guards, cleaners and others by hand.</p>
            <button type="button" className="btn btn-primary" onClick={() => openModal('staff', { status: 'Active', annual_leave_days: '24', basic_salary: '' })}><FiPlus /> Add person</button>
          </div>
          <div className="table-container">
            <table className="data-table k-hr-table">
              <thead><tr><th>Name</th><th>Job</th><th>Phone</th><th>NRC</th><th>Login</th><th className="r">Basic salary</th><th className="r">Annual leave left</th><th>Status</th><th className="r">Edit</th></tr></thead>
              <tbody>{staff.map((s) => (
                <tr key={s.sync_id} className={s.status === 'Active' ? '' : 'is-inactive'}>
                  <td><b>{s.name}</b></td>
                  <td>{s.job_title || '—'}</td>
                  <td>{s.phone || '—'}</td>
                  <td>{s.nrc || '—'}</td>
                  <td className="k-sup-sub">{s.login_email || 'no login'}</td>
                  <td className={`r k-num${!(s.basic_salary > 0) ? ' k-hr-warn' : ''}`}>{s.basic_salary > 0 ? kwacha(s.basic_salary) : 'not set'}</td>
                  <td className="r k-num">{s.annual_left} of {s.annual_leave_days} days</td>
                  <td>{s.status === 'Active' ? 'Active' : `Left${s.end_date ? ` ${s.end_date}` : ''}`}</td>
                  <td className="r"><div className="k-sup-actions"><button type="button" onClick={() => openModal('staff', { ...s, basic_salary: String(s.basic_salary ?? ''), annual_leave_days: String(s.annual_leave_days ?? '24') })} aria-label={`Edit ${s.name}`}><FiEdit2 /></button></div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}

      {/* ── Advances & loans ───────────────────────────────────────────── */}
      {tab === 'advances' && (
        <>
          <div className="k-hr-bar">
            <p className="k-sup-sub" style={{ margin: 0 }}>Paid back from pay in equal monthly instalments, starting the month you choose.</p>
            <button type="button" className="btn btn-primary" onClick={() => openModal('advance', { kind: 'Advance', instalments: '1', start_period: period, date: businessToday() })}><FiPlus /> Give an advance or loan</button>
          </div>
          {advances.length === 0 ? <div className="k-sup-empty">No advances or loans.</div> : (
            <div className="table-container">
              <table className="data-table k-hr-table">
                <thead><tr><th>Person</th><th>What</th><th>Date</th><th className="r">Amount</th><th className="r">Repaid</th><th className="r">Left</th><th>Plan</th><th className="r"></th></tr></thead>
                <tbody>{advances.map((a) => (
                  <tr key={a.sync_id}>
                    <td><b>{a.name}</b></td><td>{a.kind}{a.reason ? ` — ${a.reason}` : ''}</td><td>{a.date}</td>
                    <td className="r k-num">{kwacha(a.amount)}</td><td className="r k-num">{kwacha(a.repaid)}</td>
                    <td className={`r k-num${a.remaining > 0 ? ' k-hr-neg' : ''}`}>{a.remaining > 0 ? kwacha(a.remaining) : 'repaid'}</td>
                    <td className="k-sup-sub">{a.instalments} × {kwacha(a.amount / a.instalments)} from {periodLabel(a.start_period)}</td>
                    <td className="r">{a.repaid === 0 && <div className="k-sup-actions"><button type="button" onClick={() => remove('this advance', () => hrDeleteAdvance(a.sync_id))} aria-label="Remove"><FiTrash2 /></button></div>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* ── Leave ───────────────────────────────────────────────────────── */}
      {tab === 'leave' && (
        <>
          <div className="k-hr-bar">
            <p className="k-sup-sub" style={{ margin: 0 }}>{year}. Annual leave comes off each person's yearly days; sick, unpaid and other leave do not.</p>
            <button type="button" className="btn btn-primary" onClick={() => openModal('leave', { kind: 'Annual', from_date: businessToday(), to_date: businessToday() })}><FiPlus /> Record leave</button>
          </div>
          <section className="k-sup-kpis" aria-label="Annual leave left">
            {activeStaff.slice(0, 8).map((s) => (
              <div key={s.sync_id} className="k-sup-kpi"><span>{s.name}</span><strong>{s.annual_left} days</strong><em>left of {s.annual_leave_days} · {s.annual_taken} taken</em></div>
            ))}
          </section>
          {leave.length === 0 ? <div className="k-sup-empty">No leave recorded in {year}.</div> : (
            <div className="table-container">
              <table className="data-table k-hr-table">
                <thead><tr><th>Person</th><th>Kind</th><th>From</th><th>To</th><th className="r">Days</th><th>Note</th><th className="r"></th></tr></thead>
                <tbody>{leave.map((l) => (
                  <tr key={l.sync_id}><td><b>{l.name}</b></td><td>{l.kind}</td><td>{l.from_date}</td><td>{l.to_date}</td><td className="r k-num">{l.days}</td><td className="k-sup-sub">{l.note || ''}</td>
                    <td className="r"><div className="k-sup-actions"><button type="button" onClick={() => remove('this leave', () => hrDeleteLeave(l.sync_id))} aria-label="Remove"><FiTrash2 /></button></div></td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* ── Forms ──────────────────────────────────────────────────────── */}
      {modal?.kind === 'adjust' && (
        <Modal title={`${form.name} · ${periodLabel(period)}`} onClose={() => setModal(null)} saving={saving}
          onSave={() => save(() => hrAddAdjustment({ staff_sync_id: form.staff_sync_id, period, kind: form.kind, amount: form.amount, note: form.note }))}>
          <label>What<select value={form.kind} onChange={set('kind')}>{['Allowance', 'Overtime', 'Bonus', 'Deduction'].map((k) => <option key={k} value={k}>{k === 'Deduction' ? 'Deduction (comes off pay)' : `${k} (adds to pay)`}</option>)}</select></label>
          <label>Amount (K)<input type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} /></label>
          <label>Note<input type="text" value={form.note} onChange={set('note')} placeholder="e.g. 6 hours overtime, uniform" /></label>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'waive' && (
        <Modal title={`Waive shortage · ${form.label}`} onClose={() => setModal(null)} saving={saving} saveLabel="Waive"
          onSave={() => save(() => hrWaive({ staff_sync_id: form.staff_sync_id, source_key: form.source_key, period, amount: form.amount, reason: form.reason }))}>
          <p className="k-sup-sub">Up to {kwacha(form.max)} can be waived. What is waived is not taken from pay.</p>
          <label>Amount to waive (K)<input type="number" min="0" step="0.01" max={form.max} value={form.amount} onChange={set('amount')} /></label>
          <label>Reason (required)<input type="text" value={form.reason} onChange={set('reason')} placeholder="e.g. till miscount confirmed by manager" /></label>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'staff' && (
        <Modal title={form.sync_id ? `Edit ${form.name}` : 'Add a person'} onClose={() => setModal(null)} saving={saving}
          onSave={() => save(() => {
            const body = {}; for (const k of ['name', 'job_title', 'phone', 'nrc', 'napsa_no', 'bank_name', 'bank_account', 'next_of_kin', 'next_of_kin_phone', 'start_date', 'status', 'basic_salary', 'annual_leave_days', 'notes']) if (form[k] !== undefined) body[k] = form[k];
            if (body.basic_salary === '') body.basic_salary = 0;
            return form.sync_id ? hrUpdateStaff(form.sync_id, body) : hrAddStaff(body);
          })}>
          <div className="k-hr-grid">
            <label>Name<input type="text" value={form.name || ''} onChange={set('name')} disabled={!!form.user_sync_id} title={form.user_sync_id ? 'Change the name in Users' : undefined} /></label>
            <label>Job title<input type="text" value={form.job_title || ''} onChange={set('job_title')} placeholder="Cashier, Attendant, Guard…" /></label>
            <label>Basic salary per month (K)<input type="number" min="0" step="0.01" value={form.basic_salary || ''} onChange={set('basic_salary')} /></label>
            <label>Annual leave days per year<input type="number" min="0" step="0.5" value={form.annual_leave_days || ''} onChange={set('annual_leave_days')} /></label>
            <label>Phone<input type="tel" value={form.phone || ''} onChange={set('phone')} /></label>
            <label>NRC<input type="text" value={form.nrc || ''} onChange={set('nrc')} /></label>
            <label>NAPSA number<input type="text" value={form.napsa_no || ''} onChange={set('napsa_no')} /></label>
            <label>Start date<input type="date" value={form.start_date || ''} onChange={set('start_date')} /></label>
            <label>Bank<input type="text" value={form.bank_name || ''} onChange={set('bank_name')} /></label>
            <label>Account number<input type="text" value={form.bank_account || ''} onChange={set('bank_account')} /></label>
            <label>Next of kin<input type="text" value={form.next_of_kin || ''} onChange={set('next_of_kin')} /></label>
            <label>Next of kin phone<input type="tel" value={form.next_of_kin_phone || ''} onChange={set('next_of_kin_phone')} /></label>
            <label>Status<select value={form.status || 'Active'} onChange={set('status')}><option value="Active">Active</option><option value="Left">Left</option></select></label>
            <label>Notes<input type="text" value={form.notes || ''} onChange={set('notes')} /></label>
          </div>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'advance' && (
        <Modal title="Give an advance or loan" onClose={() => setModal(null)} saving={saving}
          onSave={() => save(() => hrAddAdvance({ staff_sync_id: form.staff_sync_id, kind: form.kind, amount: form.amount, instalments: form.instalments, start_period: form.start_period, date: form.date, reason: form.reason }))}>
          <label>Person<select value={form.staff_sync_id || ''} onChange={set('staff_sync_id')}><option value="">— pick —</option>{activeStaff.map((s) => <option key={s.sync_id} value={s.sync_id}>{s.name}</option>)}</select></label>
          <label>What<select value={form.kind} onChange={set('kind')}><option>Advance</option><option>Loan</option></select></label>
          <label>Amount (K)<input type="number" min="0" step="0.01" value={form.amount || ''} onChange={set('amount')} /></label>
          <label>Pay back over (months)<input type="number" min="1" max="60" value={form.instalments} onChange={set('instalments')} /></label>
          <label>First repayment month<input type="month" value={form.start_period} onChange={set('start_period')} /></label>
          <label>Reason<input type="text" value={form.reason || ''} onChange={set('reason')} /></label>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'leave' && (
        <Modal title="Record leave" onClose={() => setModal(null)} saving={saving}
          onSave={() => save(() => hrAddLeave({ staff_sync_id: form.staff_sync_id, kind: form.kind, from_date: form.from_date, to_date: form.to_date, days: form.days, note: form.note }))}>
          <label>Person<select value={form.staff_sync_id || ''} onChange={set('staff_sync_id')}><option value="">— pick —</option>{activeStaff.map((s) => <option key={s.sync_id} value={s.sync_id}>{s.name} ({s.annual_left} days left)</option>)}</select></label>
          <label>Kind<select value={form.kind} onChange={set('kind')}>{['Annual', 'Sick', 'Unpaid', 'Other'].map((k) => <option key={k}>{k}</option>)}</select></label>
          <label>First day<input type="date" value={form.from_date} onChange={set('from_date')} /></label>
          <label>Last day<input type="date" value={form.to_date} onChange={set('to_date')} /></label>
          <label>Working days off (blank = every day)<input type="number" min="0.5" step="0.5" value={form.days || ''} onChange={set('days')} /></label>
          <label>Note<input type="text" value={form.note || ''} onChange={set('note')} /></label>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
    </div>
  );
}
