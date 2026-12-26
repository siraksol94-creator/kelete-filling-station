import React, { useEffect, useMemo, useState } from 'react';
import { FiUsers, FiSearch, FiExternalLink, FiRefreshCw, FiPlus, FiX } from 'react-icons/fi';
import { getHqCustomers, setHqBranch, getHqBranches, createHqCustomer } from '../services/api';
import { PageHero } from './ForecourtKit';
import { matchTokens } from '../utils/tokenSearch';
import { businessToday } from '../utils/businessDate';

// 2026-12-09 — Customers at Head Office: every branch's customers in one list
// with what each owes that branch. HQ can CREATE a customer (2026-12-16, Phase
// 1 of the shared-pool model), but the customer must be assigned to one home
// branch; HQ itself never owns customers. Editing stays at the branch (Open).
const K = (n) => `${Number(n) < 0 ? '−' : ''}K${Math.abs(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function HqCustomers() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [search, setSearch] = useState('');
  const [branch, setBranch] = useState('all');
  const [only, setOnly] = useState('all');   // all | owing | overdue | over

  const [showNew, setShowNew] = useState(false);
  const [branches, setBranches] = useState([]);   // for the home-branch dropdown
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(blankForm());
  const [formErr, setFormErr] = useState('');

  const load = () => {
    setErr('');
    getHqCustomers().then((r) => setData(r.data)).catch((e) => setErr(e.response?.data?.error || 'Customers could not be loaded.'));
  };
  useEffect(load, []);

  const openNew = () => {
    setFormErr('');
    setForm(blankForm());
    setShowNew(true);
    // Lazy-load the branch list the first time the dialog opens.
    if (branches.length === 0) {
      getHqBranches().then((r) => setBranches((r.data?.branches || []).filter(b => String(b.slug || '').toLowerCase() !== 'local-only')))
        .catch(() => {/* dialog will warn via empty dropdown */});
    }
  };
  const closeNew = () => { if (!saving) setShowNew(false); };

  const save = async (e) => {
    e?.preventDefault?.();
    setFormErr('');
    if (!form.name.trim()) { setFormErr('Name is required.'); return; }
    if (!form.home_branch_slug) { setFormErr('Please pick a home branch.'); return; }
    setSaving(true);
    try {
      await createHqCustomer({
        name: form.name.trim(),
        type: form.type,
        phone: form.phone.trim() || null,
        email: form.email.trim() || null,
        address: form.address.trim() || null,
        tpin: form.tpin.trim() || null,
        credit_limit: parseFloat(form.credit_limit || 0),
        payment_terms_days: parseInt(form.payment_terms_days || 0),
        opening_balance: parseFloat(form.opening_balance || 0),
        home_branch_slug: form.home_branch_slug,
      });
      setShowNew(false);
      load();
    } catch (ex) {
      setFormErr(ex.response?.data?.error || 'Could not save customer.');
    } finally {
      setSaving(false);
    }
  };

  const rows = useMemo(() => (data?.customers || []).filter((c) =>
    (branch === 'all' || c.branch_slug === branch)
    && (only === 'all' || (only === 'owing' && c.outstanding > 0.004) || (only === 'overdue' && c.overdue) || (only === 'over' && c.over_limit))
    && matchTokens(search, c.name, c.phone, c.email, c.branch_name)), [data, branch, only, search]);
  const open = (slug) => { setHqBranch(slug); window.location.assign('/suppliers-customers/customers'); };
  const t = data?.totals || {};

  return (
    <div className="k-page" style={{ padding: 24 }}>
      <PageHero icon={<FiUsers />} title="Customers" date={businessToday()}
        subtitle="Every branch's customers and what each owes. Add a new customer from here (assign to a branch) or Open to edit."
        actions={
          <>
            <button type="button" onClick={openNew} style={{ ...btnPrimary, marginRight: 8 }}><FiPlus /> New Customer</button>
            <button type="button" onClick={load} style={btnGhost}><FiRefreshCw /> Refresh</button>
          </>
        } />
      {err && <p role="alert" style={{ color: '#b91c1c', fontWeight: 700 }}>{err}</p>}
      {data && (
        <>
          <section className="k-sup-kpis" aria-label="Totals" style={{ marginTop: 16 }}>
            <div className="k-sup-kpi"><span>Customers</span><strong>{t.customers}</strong><em>{(data.branches || []).length} branches</em></div>
            <div className="k-sup-kpi is-late"><span>Owed to the branches</span><strong>{K(t.owed)}</strong><em>by all customers</em></div>
            <div className="k-sup-kpi"><span>Overdue</span><strong>{t.overdue}</strong><em>oldest unpaid past their terms</em></div>
            <div className="k-sup-kpi"><span>Over the limit</span><strong>{t.over_limit}</strong><em>owe more than their credit limit</em></div>
          </section>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', margin: '16px 0 10px' }}>
            <label style={{ position: 'relative', flex: '1 1 240px' }}>
              <FiSearch aria-hidden="true" style={{ position: 'absolute', left: 10, top: 11, color: '#64748b' }} />
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customer, phone or branch" aria-label="Search customers"
                style={{ width: '100%', padding: '9px 10px 9px 32px', border: '1px solid #cbd5e1', borderRadius: 10, minHeight: 40, boxSizing: 'border-box' }} />
            </label>
            <select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch" style={{ minHeight: 40, padding: '0 10px', border: '1px solid #cbd5e1', borderRadius: 10 }}>
              <option value="all">All branches</option>
              {(data.branches || []).map((b) => <option key={b.slug} value={b.slug}>{b.name} ({b.customers})</option>)}
            </select>
            <div role="group" aria-label="Show" style={{ display: 'flex', gap: 6 }}>
              {[['all', 'All'], ['owing', 'Owing'], ['overdue', 'Overdue'], ['over', 'Over limit']].map(([k, l]) => (
                <button key={k} type="button" onClick={() => setOnly(k)} aria-pressed={only === k} className={only === k ? 'k-fc-tab is-on' : 'k-fc-tab'}
                  style={{ minHeight: 36, padding: '0 12px', borderRadius: 999, border: '1px solid #cbd5e1', background: only === k ? '#0f172a' : '#fff', color: only === k ? '#fff' : '#334155', fontWeight: 700, cursor: 'pointer' }}>{l}</button>
              ))}
            </div>
          </div>
          {rows.length === 0 ? <div className="k-sup-empty">No customers match.</div> : (
            <div className="table-container" style={{ maxHeight: 'calc(100vh - 360px)', overflow: 'auto' }}>
              <table className="data-table">
                <thead><tr><th>Customer</th><th>Branch</th><th>Type</th><th className="r">Credit limit</th><th className="r">Owes</th><th>Oldest unpaid</th><th>Status</th><th className="r"></th></tr></thead>
                <tbody>
                  {rows.map((c) => (
                    <tr key={`${c.branch_slug}-${c.id}`}>
                      <td><b>{c.name}</b>{c.phone && <div style={{ fontSize: 12, color: '#64748b' }}>{c.phone}</div>}</td>
                      <td><span className={`k-kind k-kind-${c.branch_kind}`}>{c.branch_name}</span></td>
                      <td>{c.type || '—'}</td>
                      <td className="r k-num">{c.credit_limit > 0 ? K(c.credit_limit) : 'No limit'}</td>
                      <td className="r k-num" style={{ fontWeight: 800, color: c.over_limit ? '#b91c1c' : undefined }}>{K(c.outstanding)}</td>
                      <td>{c.oldest_unpaid_date || '—'}{c.overdue && <div style={{ fontSize: 12, fontWeight: 700, color: '#b91c1c' }}>overdue ({c.payment_terms_days}-day terms)</div>}</td>
                      <td>{c.credit_status === 'OnHold' ? <b style={{ color: '#b91c1c' }}>On hold</b> : c.over_limit ? <b style={{ color: '#b91c1c' }}>Over limit</b> : 'Active'}</td>
                      <td className="r"><button type="button" onClick={() => open(c.branch_slug)}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 34, padding: '0 12px', border: '1px solid #cbd5e1', borderRadius: 8, background: '#fff', color: '#0f172a', fontWeight: 700, cursor: 'pointer' }} title={`View ${c.branch_name} and its Customers screen`}><FiExternalLink /> Open</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {showNew && (
        <div role="dialog" aria-modal="true" aria-labelledby="hq-new-cust-title"
             onClick={closeNew}
             style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', zIndex: 2000, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '6vh 16px' }}>
          <form onClick={(e) => e.stopPropagation()} onSubmit={save}
                style={{ background: '#fff', borderRadius: 14, boxShadow: '0 20px 60px rgba(15,23,42,0.35)', maxWidth: 560, width: '100%', overflow: 'hidden' }}>
            <div style={{ padding: '14px 18px', borderBottom: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 id="hq-new-cust-title" style={{ margin: 0, fontSize: 17 }}>New customer</h3>
              <button type="button" aria-label="Close" onClick={closeNew} disabled={saving}
                      style={{ background: 'transparent', border: 0, cursor: 'pointer', color: '#64748b' }}><FiX size={20} /></button>
            </div>
            <div style={{ padding: 18, display: 'grid', gap: 12, gridTemplateColumns: '1fr 1fr' }}>
              <label style={{ gridColumn: '1 / -1' }}>
                <div style={lbl}>Name *</div>
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus style={inp} />
              </label>
              <label style={{ gridColumn: '1 / -1' }}>
                <div style={lbl}>Home branch *</div>
                <select value={form.home_branch_slug} onChange={(e) => setForm({ ...form, home_branch_slug: e.target.value })} required style={inp}>
                  <option value="">— pick a branch —</option>
                  {branches.map((b) => (
                    <option key={b.slug} value={b.slug}>
                      {b.name} {b.business_type === 'grocery' ? '(shop)' : '(fuel)'}
                    </option>
                  ))}
                </select>
                <div style={help}>The customer will be created in this branch's books. Branches of the same kind (shop/fuel) will see them once the shared pool is turned on.</div>
              </label>
              <label>
                <div style={lbl}>Phone</div>
                <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} style={inp} />
              </label>
              <label>
                <div style={lbl}>Type</div>
                <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} style={inp}>
                  <option value="Regular">Regular</option>
                  <option value="Retail">Retail</option>
                  <option value="Wholesale">Wholesale</option>
                </select>
              </label>
              <label style={{ gridColumn: '1 / -1' }}>
                <div style={lbl}>Address</div>
                <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} style={inp} />
              </label>
              <label>
                <div style={lbl}>Email</div>
                <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} style={inp} />
              </label>
              <label>
                <div style={lbl}>TPIN</div>
                <input value={form.tpin} onChange={(e) => setForm({ ...form, tpin: e.target.value })} style={inp} />
              </label>
              <label>
                <div style={lbl}>Credit limit (K)</div>
                <input type="number" min="0" step="0.01" value={form.credit_limit} onChange={(e) => setForm({ ...form, credit_limit: e.target.value })} style={inp} />
              </label>
              <label>
                <div style={lbl}>Payment terms (days)</div>
                <input type="number" min="0" step="1" value={form.payment_terms_days} onChange={(e) => setForm({ ...form, payment_terms_days: e.target.value })} style={inp} />
              </label>
              <label style={{ gridColumn: '1 / -1' }}>
                <div style={lbl}>Opening balance (K)</div>
                <input type="number" step="0.01" value={form.opening_balance} onChange={(e) => setForm({ ...form, opening_balance: e.target.value })} style={inp} />
                <div style={help}>Carry-over they owe from before; positive = customer owes.</div>
              </label>
              {formErr && <div role="alert" style={{ gridColumn: '1 / -1', color: '#b91c1c', fontWeight: 700 }}>{formErr}</div>}
            </div>
            <div style={{ padding: '12px 18px', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: 10, background: '#f8fafc' }}>
              <button type="button" onClick={closeNew} disabled={saving} style={btnGhost}>Cancel</button>
              <button type="submit" disabled={saving} style={btnPrimary}>{saving ? 'Saving…' : 'Create customer'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function blankForm() {
  return {
    name: '', type: 'Regular', phone: '', email: '', address: '', tpin: '',
    credit_limit: '', payment_terms_days: '', opening_balance: '',
    home_branch_slug: '',
  };
}
const lbl = { fontSize: 12, fontWeight: 700, color: '#475569', marginBottom: 4 };
const inp = { width: '100%', minHeight: 38, padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 8, boxSizing: 'border-box', background: '#fff', color: '#0f172a' };
const help = { fontSize: 11, color: '#64748b', marginTop: 4 };
const btnPrimary = { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 38, padding: '0 16px', border: '1px solid #15803d', borderRadius: 8, background: '#16a34a', color: '#fff', fontWeight: 700, fontSize: 14, cursor: 'pointer' };
const btnGhost = { display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 38, padding: '0 14px', border: '1px solid #cbd5e1', borderRadius: 8, background: '#fff', color: '#334155', fontWeight: 700, fontSize: 14, cursor: 'pointer' };
