// The details a payslip prints, for everyone in one table: NRC, NAPSA number,
// TPIN, bank and account. Gaps are marked; one Save writes whoever changed.
import React, { useEffect, useState } from 'react';
import { FiCheckCircle } from 'react-icons/fi';
import { hrBanks, hrUpdateStaff } from '../../services/api';
import { CASH, DETAIL_KEYS, detailProblem, missingDetails, nrcFormat } from '../../ux/hrModel';

export default function StaffDetails({ staff, onSaved, onClose }) {
  const [banks, setBanks] = useState([]);
  const [draft, setDraft] = useState({});               // { sync_id: { nrc: '…' } }, changed boxes only
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => { hrBanks().then((r) => setBanks(Array.isArray(r.data) ? r.data : [])).catch(() => {}); }, []);

  const people = staff.map((s) => ({ ...s, ...(draft[s.sync_id] || {}) }));
  const changed = staff.filter((s) => DETAIL_KEYS.some((k) => draft[s.sync_id]?.[k] !== undefined && (draft[s.sync_id][k] || '') !== (s[k] || '')));
  const open = people.filter((p) => missingDetails(p).length).length;
  const set = (id, values) => { setDraft((d) => ({ ...d, [id]: { ...d[id], ...values } })); setErrors((e) => ({ ...e, [id]: null })); };

  const save = async () => {
    const bad = {};
    changed.forEach((s) => { const p = people.find((x) => x.sync_id === s.sync_id); const k = DETAIL_KEYS.find((x) => detailProblem(x, p, people)?.stop); if (k) bad[s.sync_id] = detailProblem(k, p, people).text; });
    setSaving(true);
    const kept = { ...draft };
    for (const s of changed) {
      if (bad[s.sync_id]) continue;
      try { await hrUpdateStaff(s.sync_id, draft[s.sync_id]); delete kept[s.sync_id]; }
      catch (e) { bad[s.sync_id] = e?.response?.data?.error || 'This person could not be saved.'; }
    }
    await onSaved();
    setDraft(kept); setErrors(bad); setSaving(false);
  };

  const box = (p, k, props = {}) => {
    const gap = missingDetails(p).includes(k), wrong = detailProblem(k, p, people);
    return (
      <td><input type="text" value={p[k] || ''} aria-label={`${props.label} for ${p.name}`} aria-invalid={!!wrong} className={wrong ? 'is-wrong' : gap ? 'is-gap' : undefined}
        inputMode="numeric" autoComplete="off" disabled={saving || props.off} placeholder={props.off || props.hint}
        onChange={(e) => set(p.sync_id, { [k]: props.format ? props.format(e.target.value) : e.target.value })} />
        {wrong && <small className="k-det-wrong">{wrong.text}</small>}</td>
    );
  };

  return (
    <section className="k-hr-card" aria-label="Payslip details">
      <div className="k-hr-bar">
        <div><h3>Payslip details</h3>
          <p className="k-sup-sub" role="status" style={{ margin: '4px 0 0' }}>{open ? `${open} of ${people.length} still have something missing, marked in orange.` : 'Everyone is complete.'} Pick Cash for anyone without a bank account.</p></div>
        <div className="k-hr-actions">
          <button type="button" className="btn" onClick={onClose} disabled={saving}>{changed.length ? 'Back without saving' : 'Back to staff list'}</button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={saving || !changed.length}><FiCheckCircle /> {saving ? 'Saving…' : changed.length ? `Save ${changed.length} ${changed.length === 1 ? 'person' : 'people'}` : 'Save'}</button>
        </div>
      </div>
      <div className="table-container">
        <table className="k-det">
          <thead><tr><th>Employee</th><th>NRC</th><th>NAPSA number</th><th>TPIN</th><th>Bank</th><th>Account number</th></tr></thead>
          <tbody>{people.map((p) => (
            <tr key={p.sync_id}>
              <th scope="row">{p.name}<small>{p.job_title || p.employee_code || ''}</small>{errors[p.sync_id] && <small className="k-det-wrong" role="alert">Not saved. {errors[p.sync_id]}</small>}</th>
              {box(p, 'nrc', { label: 'NRC', hint: '123456/78/1', format: nrcFormat })}
              {box(p, 'napsa_no', { label: 'NAPSA number', off: p.napsa_exempt ? 'Exempt' : '' })}
              {box(p, 'tpin', { label: 'TPIN', hint: '10 digits' })}
              <td><select value={p.bank_name || ''} aria-label={`Bank for ${p.name}`} disabled={saving} className={missingDetails(p).includes('bank_name') ? 'is-gap' : undefined}
                onChange={(e) => set(p.sync_id, e.target.value === CASH ? { bank_name: CASH, bank_account: '' } : { bank_name: e.target.value })}>
                <option value="">Pick a bank</option>
                {[...new Set([CASH, ...banks, p.bank_name].filter(Boolean))].map((b) => <option key={b} value={b}>{b === CASH ? 'Cash, no bank account' : b}</option>)}
              </select></td>
              {box(p, 'bank_account', { label: 'Account number', off: p.bank_name === CASH ? 'Paid in cash' : '' })}
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}
