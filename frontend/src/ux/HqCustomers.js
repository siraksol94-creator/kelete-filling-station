import React, { useEffect, useMemo, useState } from 'react';
import { FiUsers, FiSearch, FiExternalLink, FiRefreshCw } from 'react-icons/fi';
import { getHqCustomers, setHqBranch } from '../services/api';
import { PageHero } from './ForecourtKit';
import { matchTokens } from '../utils/tokenSearch';
import { businessToday } from '../utils/businessDate';

// 2026-12-09 — Customers at Head Office: every branch's customers in one list
// with what each owes that branch. A customer is still kept and edited in its
// own branch's books, so this list is read-only: "Open" views that branch and
// shows its Customers screen.
const K = (n) => `${Number(n) < 0 ? '−' : ''}K${Math.abs(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function HqCustomers() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [search, setSearch] = useState('');
  const [branch, setBranch] = useState('all');
  const [only, setOnly] = useState('all');   // all | owing | overdue | over

  const load = () => {
    setErr('');
    getHqCustomers().then((r) => setData(r.data)).catch((e) => setErr(e.response?.data?.error || 'Customers could not be loaded.'));
  };
  useEffect(load, []);

  const rows = useMemo(() => (data?.customers || []).filter((c) =>
    (branch === 'all' || c.branch_slug === branch)
    && (only === 'all' || (only === 'owing' && c.outstanding > 0.004) || (only === 'overdue' && c.overdue) || (only === 'over' && c.over_limit))
    && matchTokens(search, c.name, c.phone, c.email, c.branch_name)), [data, branch, only, search]);
  const open = (slug) => { setHqBranch(slug); window.location.assign('/suppliers-customers/customers'); };
  const t = data?.totals || {};

  return (
    <div className="k-page" style={{ padding: 24 }}>
      <PageHero icon={<FiUsers />} title="Customers" date={businessToday()}
        subtitle="Every branch's customers and what each owes. Add or change a customer in its branch (Open)."
        actions={<button type="button" className="k-fc-btn-ghost" onClick={load}><FiRefreshCw /> Refresh</button>} />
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
            <div className="table-container">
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
    </div>
  );
}
