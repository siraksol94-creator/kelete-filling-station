// Gratuities at HQ (pages/HqPayroll.js): approve or decline, then Accounts
// types the tax, sees what the person gets, and pays.
import React, { useState } from 'react';
import { FiCheckCircle, FiRotateCcw, FiX } from 'react-icons/fi';
import { hqGratuity } from '../../services/api';
import Portal from '../../utils/Portal';
import { kwacha, dayLabel } from '../../ux/hrModel';
import { GRATUITY_STATUS, working, netAfterTax, partLabel } from '../../ux/gratuityModel';

function PayBox({ g, from, date, busy, onPay, onClose }) {
  const [tax, setTax] = useState('');
  const net = netAfterTax(g.amount, tax);
  return (
    <Portal>
      <div className="k-sup-overlay" role="dialog" aria-modal="true" aria-label={`Pay ${g.name}'s gratuity`} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        <form className="k-sup-modal" onSubmit={(e) => { e.preventDefault(); if (net !== null && !busy) onPay(tax.trim()); }}>
          <header className="k-sup-modal-head"><h3>Pay {g.name}&apos;s gratuity</h3><button type="button" onClick={onClose} aria-label="Close"><FiX /></button></header>
          <div className="k-sup-modal-body k-hr-form">
            <p className="k-sup-sub" style={{ margin: 0 }}>{partLabel(g)}: {working(g)}</p>
            <label>Tax to take off (K)<input type="text" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} placeholder="0 if there is none" autoFocus /></label>
            <div className="k-hr-sum">
              <div><span>Gratuity</span><b>{kwacha(g.amount)}</b></div>
              <div><span>Tax</span><b className="k-hr-neg">{net === null ? '—' : kwacha(-Number(tax))}</b></div>
              <div className="is-net"><span>{g.name} gets</span><b>{net === null ? '—' : kwacha(net)}</b></div>
            </div>
            <p className="k-sup-sub" style={{ margin: 0 }}>{tax.trim() && net === null ? 'Enter an amount in Kwacha, less than the gratuity.' : `From HQ ${from}, dated ${dayLabel(date)}. It goes in HQ's Cash Book as Gratuity. Tax you take off is paid to ZRA afterwards, from this page.`}</p>
          </div>
          <footer className="k-hr-modal-foot"><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy || net === null}>{net === null ? 'Enter the tax' : `Pay ${kwacha(net)}`}</button></footer>
        </form>
      </div>
    </Portal>
  );
}

export default function HqGratuity({ rows, ownBook, mayDecide, mayPay, isAdmin, busy, run, ui, from, fromLabel, date }) {
  const [paying, setPaying] = useState(null);
  const call = (g, what, body, title) => run((force) => hqGratuity(g.branch_slug, g.sync_id, what, { ...body, force_overdraw: force }), title);
  const approve = async (g) => {
    if (await ui.confirm({ title: `Approve ${g.name}'s gratuity?`, text: `${kwacha(g.amount)} before tax, for ${partLabel(g)}: ${working(g)}. Accounts pays it next. No money moves yet.`, okLabel: 'Approve' })) await call(g, 'approve', {}, 'Not approved');
  };
  const decline = async (g) => {
    const reason = await ui.prompt({ title: `Decline ${g.name}'s gratuity?`, text: 'HR sees your reason and can send it again.', label: 'Reason', minLength: 3 });
    if (reason) await call(g, 'decline', { reason, approved: g.status === 'ToPay' }, 'Not declined');
  };
  const payTax = async (g) => {
    if (await ui.confirm({ title: `Pay the tax on ${g.name}'s gratuity?`, text: `${kwacha(g.tax)} to the Zambia Revenue Authority, from HQ ${fromLabel}, dated ${dayLabel(date)}.`, okLabel: `Pay ${kwacha(g.tax)}` })) await call(g, 'tax', { paid_from: from, date }, 'Not paid');
  };
  const undo = async (g) => {
    if (await ui.confirm({ title: `Undo ${g.name}'s gratuity?`, text: `${g.pv_number}${g.tax_pv_number ? ` and the tax payment ${g.tax_pv_number} are` : ' is'} cancelled in HQ's Cash Book, and it waits for ${ownBook ? 'payment' : 'approval'} again.`, okLabel: 'Undo', danger: true })) await call(g, 'undo', {}, 'Not undone');
  };
  if (!rows.length) return <div className="k-sup-empty">No gratuity is waiting, and none was paid this month.</div>;
  return (
    <div className="table-container k-hr-sheet">
      <table className="data-table k-hr-table">
        <thead><tr><th>Person</th><th>Contract period</th><th>Status</th><th className="r">Gratuity</th><th className="r">Tax</th><th className="r">Paid out</th><th className="r">Actions</th></tr></thead>
        <tbody>{rows.map((g) => (
          <tr key={g.sync_id}>
            <td><div><b>{g.name}</b><div className="k-hr-job">sent {dayLabel(g.date)} by {g.created_by}</div></div></td>
            <td><div>{partLabel(g)}<div className="k-hr-inline">{working(g)}</div></div></td>
            <td><span className={`k-hr-badge ${GRATUITY_STATUS[g.status][1]}`}>{g.status === 'Requested' ? 'Waiting for approval' : GRATUITY_STATUS[g.status][0]}</span>
              {g.status === 'Paid' && <div className="k-hr-inline">{dayLabel(g.pay_date)} ({g.pv_number})</div>}
              {g.tax > 0 && <div className="k-hr-inline">{g.tax_pv_number ? `Tax paid ${dayLabel(g.tax_pay_date)} (${g.tax_pv_number})` : 'Tax not yet paid to ZRA'}</div>}</td>
            <td className="r k-num"><b>{kwacha(g.amount)}</b></td><td className="r k-num">{g.status === 'Paid' ? kwacha(g.tax) : '—'}</td><td className="r k-num k-hr-net">{g.status === 'Paid' ? kwacha(g.net) : '—'}</td>
            <td className="r"><div className="k-sup-actions">
              {g.status === 'Requested' && mayDecide && <button type="button" className="k-hr-approve" disabled={busy} onClick={() => approve(g)}><FiCheckCircle /> Approve</button>}
              {g.status === 'ToPay' && mayPay && <button type="button" className="k-hr-approve" disabled={busy} onClick={() => setPaying(g)}><FiCheckCircle /> Pay</button>}
              {['Requested', 'ToPay'].includes(g.status) && mayDecide && <button type="button" disabled={busy} onClick={() => decline(g)}>Decline</button>}
              {g.status === 'Paid' && g.tax > 0 && !g.tax_pv_number && mayPay && <button type="button" className="k-hr-approve" disabled={busy} onClick={() => payTax(g)}>Pay tax to ZRA</button>}
              {g.status === 'Paid' && isAdmin && <button type="button" disabled={busy} onClick={() => undo(g)}><FiRotateCcw /> Undo</button>}
            </div></td>
          </tr>
        ))}</tbody>
      </table>
      {paying && <PayBox g={paying} from={fromLabel} date={date} busy={busy} onClose={() => setPaying(null)}
        onPay={async (tax) => { const g = paying; setPaying(null); await call(g, 'pay', { tax, paid_from: from, date }, 'Not paid'); }} />}
    </div>
  );
}
