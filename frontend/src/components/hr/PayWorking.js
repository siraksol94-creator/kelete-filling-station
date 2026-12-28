// How one person's pay is worked out, step by step, and the form that adds
// allowances, overtime, bonuses and deductions with that sum moving as you type.
import React, { useState } from 'react';
import { FiPlus, FiTrash2 } from 'react-icons/fi';
import { ADDITIONS, additionBody, kwacha, overtimePay, payWorking } from '../../ux/hrModel';

export function Working({ line, rates, extra }) {
  return (
    <dl className="k-work" aria-label="How the pay is worked out">
      {payWorking(line, rates, extra).steps.map((s) => (
        <div key={s.key} className={['gross', 'net'].includes(s.key) ? `is-${s.key}` : undefined}>
          <dt>{s.label}{s.how && <small>{s.how}</small>}</dt><dd>{s.value < 0 ? `− ${kwacha(-s.value)}` : kwacha(s.value)}</dd>
        </div>))}
    </dl>
  );
}

let seq = 0;
export const newAddition = (what = 'Housing allowance') => ({ id: ++seq, what, amount: '', hours: '', note: '' });

export function Additions({ line, rates, rows, setRows }) {
  const [last, setLast] = useState(null);
  const change = (id, v) => setRows(rows.map((r) => (r.id === id ? { ...r, ...v } : r)));
  const bodies = rows.map((r) => additionBody(r, line.basic));
  const total = (take) => bodies.filter((b) => (b.kind === 'Deduction') === take).reduce((t, b) => t + b.amount, 0);
  const more = () => { const used = rows.map((r) => r.what); const n = newAddition((ADDITIONS.find((a) => !used.includes(a[0])) || ADDITIONS[3])[0]); setLast(n.id); setRows([...rows, n]); };
  return (
    <>
      <div className="k-adds">
        {rows.map((r) => (
          <div key={r.id} className="k-add">
            <label>What<select value={r.what} autoFocus={r.id === last} onChange={(e) => change(r.id, { what: e.target.value, hours: '', amount: '' })}>
              {ADDITIONS.map(([n]) => <option key={n} value={n}>{n === 'Deduction' ? 'Deduction (comes off pay)' : n}</option>)}</select></label>
            {r.what === 'Overtime' && <label className="is-short">Hours<input type="number" min="0" step="0.5" value={r.hours} onChange={(e) => change(r.id, { hours: e.target.value, amount: '' })} /></label>}
            <label className="is-short">Amount (K)<input type="number" min="0" step="0.01" value={r.amount} placeholder={r.what === 'Overtime' && r.hours ? String(overtimePay(line.basic, r.hours)) : '0.00'} onChange={(e) => change(r.id, { amount: e.target.value })} /></label>
            <label>Note<input type="text" maxLength={120} value={r.note} onChange={(e) => change(r.id, { note: e.target.value })} placeholder="Optional" /></label>
            <button type="button" className="k-add-x" disabled={rows.length === 1} aria-label={`Remove ${r.what}`} onClick={() => setRows(rows.filter((x) => x.id !== r.id))}><FiTrash2 /></button>
            {r.what === 'Overtime' && <small>Basic {kwacha(line.basic)} ÷ 208 hours × 1.5 = {kwacha(overtimePay(line.basic, 1))} an hour. Type an amount to use your own.</small>}
          </div>))}
        <button type="button" className="btn k-add-more" onClick={more}><FiPlus /> Add another</button>
      </div>
      <Working line={line} rates={rates} extra={{ add: total(false), take: total(true) }} />
    </>
  );
}
