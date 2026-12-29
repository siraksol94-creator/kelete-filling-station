// Someone brings money for what they owe: shortages (also spread over months),
// advances, other deductions. All of it or part; the rest still comes off pay.
import React, { useCallback, useEffect, useState } from 'react';
import { FiTrash2 } from 'react-icons/fi';
import { kwacha } from '../../ux/hrModel';
import { hrDebts, hrPayDebt, hrCancelDebtPayment } from '../../services/api';

const errText = (e, fallback) => e?.response?.data?.error || fallback;

export default function PayBack({ Modal, person, period, isAdmin, ui, onClose, onChanged, top }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ key: '', amount: '', paid_into: 'Cash', note: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const show = useCallback((d) => { setData(d); setForm((f) => ({ ...f, key: '', amount: d.total ? String(d.total) : '', note: '' })); }, []);
  const load = useCallback(() => hrDebts(person.staff_sync_id, period).then((r) => show(r.data)).catch((e) => setError(errText(e, 'What they owe could not be loaded.'))), [person.staff_sync_id, period, show]);
  useEffect(() => { load(); }, [load]);

  const debts = data?.debts || [];
  const most = form.key ? debts.find((d) => d.key === form.key)?.left || 0 : data?.total || 0;
  const paying = Number(form.amount) || 0;
  const waiting = debts.reduce((t, d) => t + d.waiting, 0);
  const pay = async () => {
    setError('');
    if (!(paying > 0) || paying > most + 0.004) { setError(`Type an amount between K0.01 and ${kwacha(most)}.`); return; }
    setSaving(true);
    try {
      const r = await hrPayDebt({ staff_sync_id: person.staff_sync_id, period, ...form });
      show(r.data); await onChanged();
      await ui.alert({ title: 'Payment received', text: `${kwacha(paying)} from ${person.name} is in the Cash Book (${r.data.payments[0]?.cr_number || ''}). ${r.data.total > 0 ? `${kwacha(r.data.total)} is still owed.` : 'Nothing more is owed.'}` });
    } catch (e) { setError(errText(e, 'The payment could not be saved.')); }
    finally { setSaving(false); }
  };
  const cancel = async (p) => {
    if (!(await ui.confirm({ title: `Cancel receipt ${p.cr_number}?`, text: `${kwacha(p.amount)} leaves the Cash Book and ${person.name} owes it again.`, okLabel: 'Cancel receipt' }))) return;
    try { await hrCancelDebtPayment(p.cr_sync_id); await load(); await onChanged(); }
    catch (e) { await ui.alert({ title: 'Not cancelled', text: errText(e, 'It could not be cancelled.') }); }
  };
  const nothing = !!data && !debts.length;
  return (
    <Modal title={`Pay back · ${person.name}`} onClose={onClose} saving={saving || (!data && !error)} hideCancel={nothing}
      saveLabel={nothing ? 'Close' : `Receive ${kwacha(paying)}`} onSave={nothing ? onClose : pay}>
      {top}
      {!data ? !error && <p className="k-sup-sub">Loading…</p> : nothing ? <p style={{ margin: 0 }}>{person.name} has nothing left to pay.</p> : (
        <>
          <div className="k-hr-sum">
            {debts.map((d) => <div key={d.key}><span>{d.label}</span><b>{kwacha(d.left)}</b></div>)}
            <div className="is-net"><span>Owed now</span><b>{kwacha(data.total)}</b></div>
          </div>
          {waiting > 0 && <p className="k-hr-note">{kwacha(waiting)} more is in a payroll already with HQ or Accounts, so it comes off that pay and is not counted here.</p>}
          {debts.length > 1 && (
            <label>Pay for<select value={form.key} onChange={(e) => { const key = e.target.value; setForm((f) => ({ ...f, key, amount: String(key ? debts.find((d) => d.key === key).left : data.total) })); }}>
              <option value="">Everything, oldest first</option>
              {debts.map((d) => <option key={d.key} value={d.key}>{d.label} ({kwacha(d.left)})</option>)}
            </select></label>)}
          <label>Amount received (K)<input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} /></label>
          <label>Paid by<select value={form.paid_into} onChange={(e) => setForm((f) => ({ ...f, paid_into: e.target.value }))}><option>Cash</option><option>Mobile money</option><option>Bank</option></select></label>
          <label>Note<input type="text" maxLength={120} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} placeholder="Optional" /></label>
          <p className="k-sup-sub">
            It goes into the Cash Book as a receipt. {paying >= most - 0.004 ? 'Nothing more comes off pay for it.' : `The other ${kwacha(Math.max(0, most - paying))} still comes off pay.`} Keep the cash out of a till that is still being counted, or that till will show too much.
          </p>
        </>)}
      {data?.payments.length > 0 && (
        <div className="k-hr-sum" aria-label="Already paid back">
          {data.payments.map((p) => (
            <div key={p.cr_sync_id}><span title={p.labels}>{p.date} · {p.cr_number} · {p.paid_into}, received by {p.received_by}</span>
              <b>{kwacha(p.amount)}{isAdmin && <button type="button" className="k-hr-link" style={{ marginLeft: 8 }} onClick={() => cancel(p)} aria-label={`Cancel receipt ${p.cr_number}`} title="Cancel this receipt"><FiTrash2 /></button>}</b></div>))}
        </div>)}
      {error && <p className="k-hr-error" role="alert">{error}</p>}
    </Modal>
  );
}
