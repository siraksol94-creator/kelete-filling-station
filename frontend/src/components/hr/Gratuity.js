// Gratuity tab on the HR page: what each fixed contract has built up, what is
// due, and the requests. HQ approves a branch's; Accounts pays.
import React, { useCallback, useEffect, useState } from 'react';
import { FiSend, FiTrash2 } from 'react-icons/fi';
import { hrGratuity, hrAskGratuity, hrDeleteGratuity } from '../../services/api';
import { useDialog } from '../../ux/ForecourtKit';
import { kwacha, dayLabel } from '../../ux/hrModel';
import { GRATUITY_STATUS, working, missingText, partRows, endsSoon, partLabel } from '../../ux/gratuityModel';

const errText = (e, fallback) => e?.response?.data?.error || fallback;

export default function Gratuity({ branch }) {
  const [dialog, ui] = useDialog();
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setData((await hrGratuity()).data); } catch (e) { setData({ error: errText(e, 'Gratuity could not be loaded.') }); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const to = branch ? 'HQ' : 'Accounts';

  const act = async (fn, title) => {
    setBusy(true);
    try { await fn(); } catch (e) { await ui.alert({ title, text: errText(e, 'Please try again.') }); }
    await load(); setBusy(false);
  };
  const ask = async (r) => {
    const gaps = r.missing.length > 0;
    const ok = await ui.confirm({
      title: `Send ${r.person.name}'s gratuity to ${to}?`,
      text: `${kwacha(r.amount)}, for ${partLabel(r)}: ${working(r)}.${gaps ? ` ${missingText(r.missing)}, so nothing is counted for ${r.missing.length === 1 ? 'it' : 'them'}. Those months cannot be added later.` : ''} ${branch ? 'Nothing is paid until HQ approves it.' : 'Accounts enters the tax and pays it.'}`,
      okLabel: gaps ? 'Send without those months' : `Send to ${to}`, danger: gaps,
    });
    if (ok) await act(() => hrAskGratuity({ staff_sync_id: r.person.staff_sync_id, from: r.from, amount: r.amount, accept_missing: gaps }), 'Not sent');
  };
  const remove = async (g) => {
    if (await ui.confirm({ title: `Remove ${g.name}'s gratuity request?`, text: 'The months it covers can be asked for again.', okLabel: 'Remove' })) await act(() => hrDeleteGratuity(g.sync_id), 'Not removed');
  };

  if (!data) return <div className="k-sup-empty">Loading…</div>;
  if (data.error) return <div className="k-hr-error" role="alert">{data.error}</div>;
  const rows = partRows(data.people);
  return (
    <>
      {dialog}
      <p className="k-sup-sub" style={{ margin: '0 0 14px' }}>Gratuity is a percentage of the basic pay earned on a fixed contract. {branch ? 'When it is due, send it to HQ. HQ approves it, then Accounts pays it.' : 'When it is due, send it to Accounts, who pay it.'}</p>
      {data.people.length === 0 ? <div className="k-sup-empty">Nobody is on a fixed contract yet. Open the Staff tab, edit a person and set their contract.</div>
        : rows.length === 0 ? <div className="k-sup-empty">No gratuity is building up or due.</div> : (
          <div className="table-container k-hr-sheet">
            <table className="data-table k-hr-table">
              <thead><tr><th>Person</th><th>Contract period</th><th>Paid</th><th className="r">Basic earned</th><th className="r">Rate</th><th className="r">Gratuity so far</th><th>Status</th><th className="r">Actions</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={`${r.person.staff_sync_id}${r.from}`}>
                  <td><div><b>{r.person.name}</b><div className="k-hr-job">{r.person.job_title || ''}</div></div></td>
                  <td><div>{partLabel(r)}{r.missing.length > 0 && <div className="k-hr-inline k-hr-warn">{missingText(r.missing)}</div>}</div></td>
                  <td>{r.person.when === 'Yearly' ? 'Every year' : 'At the end'}</td>
                  <td className="r k-num">{kwacha(r.basic)}</td><td className="r k-num">{r.percent}%</td><td className="r k-num k-hr-net">{kwacha(r.amount)}</td>
                  <td><span className={`k-hr-badge ${r.state === 'due' || endsSoon(r, data.today) ? 'is-draft' : 'is-final'}`}>{r.state === 'due' ? 'Due now' : r.state === 'later' ? 'Not started' : endsSoon(r, data.today) ? `Due ${dayLabel(r.to)}` : 'Building up'}</span></td>
                  <td className="r">{r.state === 'due' && r.amount > 0 && <div className="k-sup-actions"><button type="button" className="k-hr-approve" disabled={busy} onClick={() => ask(r)}><FiSend /> Send to {to}</button></div>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      {data.requests.length > 0 && (
        <>
          <h3 style={{ margin: '18px 0 10px' }}>Sent</h3>
          <div className="table-container k-hr-sheet">
            <table className="data-table k-hr-table">
              <thead><tr><th>Person</th><th>Contract period</th><th>Status</th><th className="r">Gratuity</th><th className="r">Tax</th><th className="r">Paid out</th><th className="r">Actions</th></tr></thead>
              <tbody>{data.requests.map((g) => (
                <tr key={g.sync_id}>
                  <td><div><b>{g.name}</b><div className="k-hr-job">sent {dayLabel(g.date)} by {g.created_by}</div></div></td>
                  <td><div>{partLabel(g)}<div className="k-hr-inline">{working(g)}</div></div></td>
                  <td><span className={`k-hr-badge ${GRATUITY_STATUS[g.status][1]}`}>{GRATUITY_STATUS[g.status][0]}</span>
                    {g.status === 'Declined' && <div className="k-hr-inline">{g.decision_note}</div>}
                    {g.status === 'Paid' && <div className="k-hr-inline">{dayLabel(g.pay_date)} ({g.pv_number})</div>}</td>
                  <td className="r k-num">{kwacha(g.amount)}</td><td className="r k-num">{g.status === 'Paid' ? kwacha(g.tax) : '—'}</td><td className="r k-num k-hr-net">{g.status === 'Paid' ? kwacha(g.net) : '—'}</td>
                  <td className="r">{(branch ? ['Requested', 'Declined'] : ['Requested', 'ToPay', 'Declined']).includes(g.status) && <div className="k-sup-actions"><button type="button" disabled={busy} onClick={() => remove(g)} aria-label={`Remove ${g.name}'s request`}><FiTrash2 /></button></div>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
