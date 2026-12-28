// Where a month's pay is: prepared by HR, approved by HQ, with Accounts, paid.
// The branch and HQ see the same four steps.
import React from 'react';
import { FiCheck } from 'react-icons/fi';
import { paySteps } from '../../ux/hrModel';

export default function PayProgress({ pay }) {
  return (
    <ol className="k-prog" aria-label="Progress of this payroll">
      {paySteps(pay).map((s, i) => (
        <li key={s.key} className={`is-${s.state}`} aria-current={s.state === 'now' ? 'step' : undefined}>
          <i aria-hidden="true">{s.state === 'done' ? <FiCheck /> : i + 1}</i>
          <div><b>{s.label}</b><span>{s.note}</span></div>
        </li>))}
    </ol>
  );
}
