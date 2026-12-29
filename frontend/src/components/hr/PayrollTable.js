// One month's payroll, person by person: attendance, basic, allowances, gross,
// NAPSA, NHIMA, PAYE, deductions, net. Used by a branch's HR page and by
// HQ's view of a branch; each passes its own buttons (actions) and tick boxes (pick).
import React, { useState } from 'react';
import { FiX } from 'react-icons/fi';
import { kwacha, paidBack } from '../../ux/hrModel';
import Portal from '../../utils/Portal';
import { Working } from './PayWorking';

const n = (v) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const lines = (list, fmt) => (list || []).map(fmt).join('\n') || undefined;

export default function PayrollTable({ pay, actions, pick, onShortages }) {
  const [how, setHow] = useState(null);                 // whose pay is being explained
  const cut = pay.totals.absence > 0;
  const t = pay.totals, a = t.attendance || {};
  const allBack = pay.lines.reduce((x, l) => x + paidBack(l), 0);
  const sum = (k) => pay.lines.reduce((x, l) => x + (Number(l[k]) || 0), 0);
  return (
    <div className="table-container k-hr-sheet">
      <table className="data-table k-hr-table">
        <thead><tr>
          {pick && <th className="k-hr-pick">{pick.head}</th>}
          <th>Employee</th><th className="r">Days<br />worked</th><th className="r">Absent</th><th className="r">Leave</th>
          <th className="r">Basic<br />salary</th><th className="r" title="Allowances, overtime and bonuses">Allowances,<br />extra pay</th>
          {cut && <th className="r">Absence<br />deducted</th>}
          <th className="r">Gross<br />pay</th><th className="r">NAPSA</th><th className="r">NHIMA</th><th className="r">PAYE</th>
          <th className="r" title="Money missing from cash reports or pump shifts">Shortages</th><th className="r" title="Advance repaid this month, other deductions, and what was paid back in cash">Advances,<br />other</th>
          <th className="r">Net pay</th>{actions && <th className="r k-hr-act">Actions</th>}
        </tr></thead>
        <tbody>
          {pay.lines.map((l) => {
            const d = l.details || {}, at = d.attendance;
            const other = (Number(l.advance) || 0) + (Number(l.other_deductions) || 0);
            const waived = (d.shortages || []).reduce((x, s) => x + (Number(s.waived) || 0), 0);
            const back = paidBack(l), left = Number(l.shortages) || 0;
            const onPlan = (d.shortages || []).filter((s) => s.plan).reduce((x, s) => x + (Number(s.paid) || 0), 0);
            const short = left + (Number(l.shortage_plan) || 0) + back;
            return (
              <tr key={l.staff_sync_id} className={pick?.isPicked(l) ? 'is-picked' : undefined}>
                {pick && <td className="k-hr-pick">{pick.cell(l)}</td>}
                <td><b>{l.name}</b><div className="k-hr-job">{l.job_title || ''}</div></td>
                <td className="r k-num" title={at?.unmarked ? `${at.unmarked} days not marked` : undefined}>{at ? at.worked : '—'}{at?.unmarked > 0 && !l.paid && <span className="k-hr-warn"> ?</span>}</td>
                <td className={`r k-num${at?.absent > 0 ? ' k-hr-neg' : ''}`}>{at ? at.absent : '—'}</td>
                <td className="r k-num">{at ? at.leave : '—'}</td>
                <td className="r k-num">{n(l.basic)}</td>
                <td className="r k-num" title={lines(d.additions, (x) => `${x.kind}${x.note ? ` — ${x.note}` : ''}: ${kwacha(x.amount)}`)}>{n(l.additions)}</td>
                {cut && <td className={`r k-num${l.absence > 0 ? ' k-hr-neg' : ''}`} title={lines(d.absences, (x) => `${x.note || 'Absence'} — approved by ${x.created_by}`)}>{n(l.absence)}</td>}
                <td className="r k-num"><b>{n(l.gross)}</b></td>
                <td className="r k-num">{n(l.napsa)}</td><td className="r k-num">{n(l.nhima)}</td><td className="r k-num">{n(l.paye)}</td>
                <td className={`r k-num${short > 0 ? ' k-hr-neg' : ''}`}>
                  {onShortages && (d.shortages || []).length > 0
                    ? <button type="button" className="k-hr-link" onClick={() => onShortages(l)} title="See every shortage this month">{n(short)}</button>
                    : n(short)}
                  {waived > 0 && <div className="k-hr-inline">{n(waived)} waived</div>}
                </td>
                <td className={`r k-num${other > 0 ? ' k-hr-neg' : ''}`}
                  title={[lines(d.advances, (x) => `${x.kind} ${x.date}: ${kwacha(x.instalment)} this month, ${kwacha(x.remaining_before - x.instalment)} left after`), lines(d.other_deductions, (x) => `Deduction${x.note ? ` — ${x.note}` : ''}: ${kwacha(x.amount)}`)].filter(Boolean).join('\n') || undefined}>{n(other)}
                  {back > 0 && <div className="k-hr-inline k-hr-back">+{n(back)} paid back</div>}
                  {back > 0 && <div className="k-hr-inline">{left > 0 ? `${n(left)} still owed` : 'shortage cleared'}</div>}
                  {onPlan > 0 && <div className="k-hr-inline k-hr-back" title="The payment shortens the plan">{n(onPlan)} paid back</div>}</td>
                <td className={`r k-num k-hr-net${l.net < 0 ? ' k-hr-neg' : ''}`}><button type="button" className="k-hr-link" onClick={() => setHow(l)} title="See how this was worked out">{n(l.net)}</button></td>
                {actions && <td className="r k-hr-act"><div className="k-sup-actions">{actions(l)}</div></td>}
              </tr>
            );
          })}
        </tbody>
        <tfoot><tr>
          {pick && <td />}
          <td>Total, {t.people} {t.people === 1 ? 'person' : 'people'}</td><td className="r k-num">{a.worked}</td><td className="r k-num">{a.absent}</td><td className="r k-num">{a.leave}</td>
          <td className="r k-num">{n(sum('basic'))}</td><td className="r k-num">{n(sum('additions'))}</td>{cut && <td className="r k-num">{n(t.absence)}</td>}
          <td className="r k-num">{n(t.gross)}</td><td className="r k-num">{n(t.napsa)}</td><td className="r k-num">{n(t.nhima)}</td><td className="r k-num">{n(t.paye)}</td>
          <td className="r k-num">{n(t.shortages + t.shortage_plan + allBack)}</td>
          <td className="r k-num">{n(t.advance + t.other_deductions)}{allBack > 0 && <div className="k-hr-inline k-hr-back">+{n(allBack)} paid back</div>}</td><td className="r k-num">{n(t.net)}</td>{actions && <td className="k-hr-act" />}
        </tr></tfoot>
      </table>
      {how && (
        <Portal>
          <div className="k-sup-overlay" role="dialog" aria-modal="true" aria-label={`How ${how.name}'s pay is worked out`} onKeyDown={(e) => { if (e.key === 'Escape') setHow(null); }}>
            <div className="k-sup-modal">
              <header className="k-sup-modal-head"><h3>{how.name}: how the pay is worked out</h3><button type="button" onClick={() => setHow(null)} aria-label="Close" autoFocus><FiX /></button></header>
              <div className="k-sup-modal-body"><Working line={how} rates={pay.rates} /></div>
            </div>
          </div>
        </Portal>)}
    </div>
  );
}

export function PayrollTotals({ pay }) {
  const t = pay.totals;
  const basic = pay.lines.reduce((x, l) => x + (Number(l.basic) || 0), 0), add = pay.lines.reduce((x, l) => x + (Number(l.additions) || 0), 0);
  return (
    <section className="k-sup-kpis k-hr-five" aria-label="Month totals">
      <div className="k-sup-kpi"><span>Basic salaries</span><strong>{kwacha(basic)}</strong><em>{t.people} {t.people === 1 ? 'person' : 'people'}</em></div>
      <div className="k-sup-kpi"><span>Allowances, extra pay</span><strong>{kwacha(add)}</strong>{t.absence > 0 && <em>less absence {kwacha(t.absence)}</em>}</div>
      <div className="k-sup-kpi"><span>Gross pay</span><strong>{kwacha(t.gross)}</strong></div>
      <div className="k-sup-kpi"><span>NAPSA, NHIMA, PAYE</span><strong>{kwacha(t.napsa + t.nhima + t.paye)}</strong><em>NAPSA {kwacha(t.napsa)} · NHIMA {kwacha(t.nhima)} · PAYE {kwacha(t.paye)}</em></div>
      <div className="k-sup-kpi is-net"><span>Net pay</span><strong>{kwacha(t.net)}</strong></div>
    </section>
  );
}
