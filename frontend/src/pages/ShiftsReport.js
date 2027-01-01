// Report by Shift — lists every shop shift for a date range.
// Shows cashier, opened/closed times, sales count, sales total, status.
// Click a row → its Cash Report, filtered to that shift (coming next).
import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { FiClock } from 'react-icons/fi';
import { listAllShopShifts } from '../services/api';

const fmt = (n) => `K${Math.round(Math.abs(Number(n || 0))).toLocaleString('en-ZM')}`;
const hhmm = (s) => (s ? String(s).slice(11, 16) : '—');
const ymd = (s) => (s ? String(s).slice(0, 10) : '—');

export default function ShiftsReport() {
  const navigate = useNavigate();
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const load = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await listAllShopShifts({ from, to });
      setRows(r.data?.shifts || []);
    } catch (e) {
      setErr(e.response?.data?.error || e.message || 'Failed to load shifts');
    } finally { setBusy(false); }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [from, to]);

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1><FiClock /> Report by Shift</h1>
          <p>Every shop shift in the selected range.</p>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 16 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>From
          <input type="date" value={from} onChange={e => setFrom(e.target.value)}
            style={{ padding: 6, border: '1px solid #cbd5e1', borderRadius: 6 }} />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>To
          <input type="date" value={to} onChange={e => setTo(e.target.value)}
            style={{ padding: 6, border: '1px solid #cbd5e1', borderRadius: 6 }} />
        </label>
      </div>

      {err && <div role="alert" style={{ padding: '10px 14px', marginBottom: 12, borderRadius: 8, background: '#fef2f2', border: '1px solid #fca5a5', color: '#7f1d1d' }}>{err}</div>}

      <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: 10, background: '#fff' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead style={{ background: '#f8fafc', color: '#475569' }}>
            <tr>
              <th style={{ textAlign: 'left',  padding: '10px 12px' }}>Shift</th>
              <th style={{ textAlign: 'left',  padding: '10px 12px' }}>Cashier</th>
              <th style={{ textAlign: 'left',  padding: '10px 12px' }}>Opened</th>
              <th style={{ textAlign: 'left',  padding: '10px 12px' }}>Closed</th>
              <th style={{ textAlign: 'right', padding: '10px 12px' }}>Sales</th>
              <th style={{ textAlign: 'right', padding: '10px 12px' }}>Total</th>
              <th style={{ textAlign: 'left',  padding: '10px 12px' }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {busy && (
              <tr><td colSpan={7} style={{ padding: 16, textAlign: 'center', color: '#64748b' }}>Loading…</td></tr>
            )}
            {!busy && rows.length === 0 && (
              <tr><td colSpan={7} style={{ padding: 16, textAlign: 'center', color: '#64748b' }}>No shifts in this range.</td></tr>
            )}
            {!busy && rows.map(s => (
              <tr key={s.id}
                onClick={() => navigate(`/pos/cash-report?shift=${s.id}`)}
                style={{ cursor: 'pointer', borderTop: '1px solid #e2e8f0' }}
                title="Open this shift's Cash Report">
                <td style={{ padding: '10px 12px', fontWeight: 700 }}>#{s.id}</td>
                <td style={{ padding: '10px 12px' }}>{s.cashier_name || '—'}</td>
                <td style={{ padding: '10px 12px' }}>{ymd(s.opened_at)} {hhmm(s.opened_at)}</td>
                <td style={{ padding: '10px 12px' }}>{s.closed_at ? `${ymd(s.closed_at)} ${hhmm(s.closed_at)}` : <span style={{ color: '#ca8a04', fontWeight: 600 }}>Still open</span>}</td>
                <td style={{ padding: '10px 12px', textAlign: 'right' }}>{Number(s.sales_count || 0).toLocaleString('en-ZM')}</td>
                <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 600 }}>{fmt(s.sales_total)}</td>
                <td style={{ padding: '10px 12px' }}>
                  <span style={{
                    padding: '3px 10px', borderRadius: 999, fontSize: 12, fontWeight: 700,
                    background: s.status === 'Open' ? '#fef3c7' : '#dcfce7',
                    color:      s.status === 'Open' ? '#92400e' : '#166534',
                  }}>{s.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
