// 2026-12-09 — HQ pays the fuel suppliers (decision 2026-12-09).
// Shown on HQ's Account Payables: what every station owes its suppliers
// (fuel deliveries and GRNs, less 1Card offsets, payments and credit notes),
// the station's statement, and a Pay button that records HQ's payment.
// Figures come from /api/hq/station-payables (services/supplierLedger.js).
import React, { useEffect, useState } from 'react';
import { FiFileText, FiDollarSign, FiX, FiRefreshCw } from 'react-icons/fi';
import { getStationPayables, getStationSupplierStatement, payStationSupplier } from '../services/api';
import { balanceWords } from './supplierRules';
import Portal from '../utils/Portal';
import { businessToday } from '../utils/businessDate';

const k2 = (n) => `K${Math.abs(Number(n) || 0).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDate = (d) => {
  if (!d) return '—';
  const x = new Date(String(d).slice(0, 10) + 'T00:00:00');
  return Number.isNaN(x.getTime()) ? String(d) : x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
const Bal = ({ v }) => {
  const b = balanceWords(v);
  return <span className={`k-sup-bal is-${b.tone}`}><b>{b.amount}</b><small>{b.label.toLowerCase()}</small></span>;
};

export default function StationPayables() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [stmt, setStmt] = useState(null);     // { station, supplier, data, loading, error }
  const [pay, setPay] = useState(null);       // { station, supplier, amount, paid_from, date, reference, saving, error }
  const [done, setDone] = useState('');

  const load = async () => {
    setError('');
    try { const r = await getStationPayables(); setData(r.data); }
    catch (e) { setError(e.response?.data?.error || 'Could not load what the stations owe.'); }
  };
  useEffect(() => { load(); }, []);

  const openStatement = async (station, supplier) => {
    setStmt({ station, supplier, loading: true });
    try { const r = await getStationSupplierStatement(station.slug, supplier.id); setStmt({ station, supplier, data: r.data }); }
    catch (e) { setStmt({ station, supplier, error: e.response?.data?.error || 'Could not load the statement.' }); }
  };
  const openPay = (station, supplier) => setPay({ station, supplier, amount: supplier.balance > 0 ? String(supplier.balance) : '', paid_from: 'Bank', date: businessToday(), reference: '' });
  const submitPay = async () => {
    const amt = Number(pay.amount);
    if (!(amt > 0)) return setPay(p => ({ ...p, error: 'Enter the amount HQ paid.' }));
    setPay(p => ({ ...p, saving: true, error: '' }));
    try {
      const r = await payStationSupplier(pay.station.slug, pay.supplier.id, { amount: amt, paid_from: pay.paid_from, date: pay.date, reference: pay.reference });
      setDone(`${k2(amt)} paid to ${pay.supplier.name} for ${pay.station.name} (${r.data.payment_number}; HQ voucher ${r.data.voucher_number}).`);
      setPay(null);
      load();
    } catch (e) {
      setPay(p => ({ ...p, saving: false, error: e.response?.data?.error || 'The payment could not be saved.' }));
    }
  };

  if (error) return <div className="k-sup-error" role="alert" style={{ marginBottom: 16 }}>{error}</div>;
  if (!data) return null;
  const rows = data.stations.flatMap(st => st.suppliers.map(sp => ({ st, sp })));

  return (
    <section aria-labelledby="sp-title" style={{ marginBottom: 24 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, margin: '4px 0 10px' }}>
        <div>
          <h2 id="sp-title" style={{ fontSize: 18, margin: 0 }}>Owed by stations</h2>
          <p style={{ margin: '2px 0 0', fontSize: 13, color: '#475569' }}>Fuel deliveries and 1Card tickets recorded at each station. HQ pays these suppliers.</p>
        </div>
        <button type="button" className="btn" onClick={load}><FiRefreshCw /> Refresh</button>
      </div>
      <div className="k-sup-kpis">
        <div className="k-sup-kpi is-owe"><span>Stations owe</span><strong>{k2(data.totals.owed)}</strong><em>across {data.stations.length} station{data.stations.length === 1 ? '' : 's'}</em></div>
        <div className="k-sup-kpi"><span>Paid down by 1Card</span><strong>{k2(data.totals.offset_1card)}</strong><em>fuel drawn on suppliers' cards</em></div>
        {data.suppliers.slice(0, 2).map(s => (
          <div key={s.name} className="k-sup-kpi"><span>{s.name}</span><strong>{k2(s.owed)}</strong><em>owed by {s.stations} station{s.stations === 1 ? '' : 's'}</em></div>
        ))}
      </div>
      {done && <div role="status" style={{ margin: '0 0 10px', padding: '9px 12px', borderRadius: 8, background: '#ecfdf5', color: '#065f46', fontSize: 13 }}>{done}</div>}
      {rows.length === 0 ? (
        <div className="k-sup-empty">No station owes a supplier anything.</div>
      ) : (
        <div className="table-container">
          <table className="data-table k-sup-table">
            <thead><tr><th>Station</th><th>Supplier</th><th className="r">Bought</th><th className="r">1Card offsets</th><th className="r">Paid</th><th className="r">Balance</th><th>Last delivery</th><th className="r">Actions</th></tr></thead>
            <tbody>
              {rows.map(({ st, sp }) => (
                <tr key={`${st.slug}-${sp.id}`}>
                  <td><b>{st.name}</b><div><span className={`k-kind k-kind-${st.kind}`}>{st.kind === 'shop' ? 'Shop' : 'Fuel station'}</span></div></td>
                  <td>{sp.name}</td>
                  <td className="r k-num">{k2(sp.fuel_purchases + sp.grn_purchases)}</td>
                  <td className="r k-num">{sp.offset_1card ? k2(sp.offset_1card) : '—'}</td>
                  <td className="r k-num">{(sp.total_paid - sp.offset_1card) > 0.005 ? k2(sp.total_paid - sp.offset_1card) : '—'}</td>
                  <td className="r"><Bal v={sp.balance} /></td>
                  <td className="k-sup-sub">{fmtDate(sp.last_purchase_date)}</td>
                  <td className="r"><div className="k-sup-actions">
                    <button type="button" onClick={() => openStatement(st, sp)} aria-label={`Statement: ${sp.name} at ${st.name}`}><FiFileText /> Statement</button>
                    {sp.balance > 0.005 && <button type="button" onClick={() => openPay(st, sp)} aria-label={`Pay ${sp.name} for ${st.name}`}><FiDollarSign /> Pay</button>}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {stmt && (
        <Portal>
          <div className="k-sup-overlay" role="dialog" aria-modal="true" aria-labelledby="sp-stmt-title">
            <div className="k-sup-modal wide">
              <div className="k-sup-modal-head">
                <div><h3 id="sp-stmt-title">{stmt.supplier.name} · {stmt.station.name}</h3><p>Deliveries, 1Card offsets, payments and credit notes, oldest first</p></div>
                <button type="button" onClick={() => setStmt(null)} aria-label="Close"><FiX size={20} /></button>
              </div>
              <div className="k-sup-modal-body">
                {stmt.loading && <div className="k-sup-empty">Loading…</div>}
                {stmt.error && <div className="k-sup-error" role="alert">{stmt.error}</div>}
                {stmt.data && (
                  <div className="table-container"><table className="data-table k-sup-table">
                    <thead><tr><th>Date</th><th>Ref</th><th>What</th><th className="r">Owed</th><th className="r">Paid / credit</th><th className="r">Balance</th></tr></thead>
                    <tbody>{stmt.data.lines.map((l, i) => (
                      <tr key={i}><td className="k-sup-sub">{fmtDate(l.date)}</td><td className="k-num">{l.ref || '—'}</td>
                        <td>{l.kind === 'offset' && <span className="k-kind k-kind-fuel" style={{ marginRight: 6 }}>1Card</span>}{l.what}</td>
                        <td className="r k-num">{l.owed ? k2(l.owed) : ''}</td><td className="r k-num">{l.paid ? k2(l.paid) : ''}</td><td className="r"><Bal v={l.balance} /></td></tr>
                    ))}</tbody>
                    <tfoot><tr><td /><td /><td><b>Balance</b></td><td className="r k-num"><b>{k2(stmt.data.owed)}</b></td><td className="r k-num"><b>{k2(stmt.data.paid)}</b></td><td className="r"><Bal v={stmt.data.closing} /></td></tr></tfoot>
                  </table></div>
                )}
              </div>
            </div>
          </div>
        </Portal>
      )}

      {pay && (
        <Portal>
          <div className="k-sup-overlay" role="dialog" aria-modal="true" aria-labelledby="sp-pay-title">
            <div className="k-sup-modal">
              <div className="k-sup-modal-head">
                <div><h3 id="sp-pay-title">HQ pays {pay.supplier.name}</h3><p>For {pay.station.name} · it owes {k2(pay.supplier.balance)}</p></div>
                <button type="button" onClick={() => setPay(null)} aria-label="Close"><FiX size={20} /></button>
              </div>
              <div className="k-sup-modal-body">
                <div className="k-sup-grid">
                  <label>Amount (K) *<input type="number" min="0" step="0.01" value={pay.amount} onChange={e => setPay(p => ({ ...p, amount: e.target.value }))} autoFocus /></label>
                  <label>Paid from
                    <select value={pay.paid_from} onChange={e => setPay(p => ({ ...p, paid_from: e.target.value }))}>
                      <option>Bank</option><option>Cash</option><option>Mobile Money</option>
                    </select>
                  </label>
                  <label>Date<input type="date" value={pay.date} onChange={e => setPay(p => ({ ...p, date: e.target.value }))} /></label>
                  <label>Reference<input type="text" placeholder="e.g. EFT number" value={pay.reference} onChange={e => setPay(p => ({ ...p, reference: e.target.value }))} /></label>
                </div>
                <p style={{ fontSize: 12.5, color: '#475569', marginTop: 12 }}>The station's balance drops by this amount. The money goes out of HQ's Cash Book as a payment voucher, not the station's.</p>
                {pay.error && <div className="k-sup-error" role="alert">{pay.error}</div>}
                <div className="k-sup-modal-foot">
                  <button type="button" className="btn" onClick={() => setPay(null)}>Cancel</button>
                  <button type="button" className="btn btn-primary" onClick={submitPay} disabled={pay.saving}>{pay.saving ? 'Saving…' : 'Record payment'}</button>
                </div>
              </div>
            </div>
          </div>
        </Portal>
      )}
    </section>
  );
}
