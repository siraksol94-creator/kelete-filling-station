// The contract part of the staff form (backend/services/hrGratuity.js).
import React from 'react';
import { contractSummary } from '../../ux/gratuityModel';

export const CONTRACT_KEYS = ['contract_type', 'contract_start', 'contract_end', 'gratuity_percent', 'gratuity_when', 'gratuity_basic_before', 'gratuity_before_to'];

export default function ContractFields({ form, setForm }) {
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const fixed = form.contract_type === 'Fixed';
  const note = contractSummary(form);
  return (
    <fieldset className="k-hr-contract">
      <legend>Contract and gratuity</legend>
      <label>Contract
        <select value={form.contract_type || ''} onChange={(e) => setForm((f) => ({ ...f, contract_type: e.target.value, contract_start: f.contract_start || f.start_date || '', gratuity_percent: f.gratuity_percent ?? 25, gratuity_when: f.gratuity_when || 'End' }))}>
          <option value="">Permanent, no gratuity</option><option value="Fixed">Fixed contract, with gratuity</option>
        </select></label>
      {fixed && (
        <>
          <label>Gratuity paid<select value={form.gratuity_when || 'End'} onChange={set('gratuity_when')}><option value="End">At the end of the contract</option><option value="Yearly">Every year</option></select></label>
          <label>Contract starts<input type="date" value={form.contract_start || ''} onChange={set('contract_start')} /></label>
          <label>Contract ends<input type="date" value={form.contract_end || ''} min={form.contract_start || undefined} onChange={set('contract_end')} /></label>
          <label>Gratuity (% of basic pay)<input type="number" min="1" max="100" step="0.5" value={form.gratuity_percent ?? 25} onChange={set('gratuity_percent')} /></label>
          <p className="k-sup-sub k-hr-wide">If this contract began before you used Kelete for payroll, enter the basic pay already earned. {form.gratuity_when === 'Yearly' ? 'Leave out any contract year whose gratuity has been paid.' : 'Otherwise leave both empty.'}</p>
          <label>Basic pay earned before (K)<input type="number" min="0" step="0.01" value={form.gratuity_basic_before || ''} onChange={set('gratuity_basic_before')} /></label>
          <label>Up to and including<input type="month" value={form.gratuity_before_to || ''} onChange={set('gratuity_before_to')} /></label>
          {note && <p className="k-hr-note k-hr-wide" role="status">{note}</p>}
        </>
      )}
    </fieldset>
  );
}
