import React, { useEffect, useMemo, useState } from 'react';
import { FiBook, FiArrowDown, FiArrowUp, FiActivity, FiDollarSign, FiPrinter } from 'react-icons/fi';
import { PageHero, useDialog } from '../ux/ForecourtKit';
import { getTanks, getFuelGrades, getFuelBinCard } from '../services/fuelApi';
import { businessToday } from '../utils/businessDate';
import { getSettings } from '../services/api';
import { useAuth } from '../context/AuthContext';
import safeHtml from '../utils/safeHtml';

const ACCENT = '#b45309';   // Kelete gold, matches the Tanks family of pages
const ACCENT_LIGHT = '#fef3c7';

const firstOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().split('T')[0];
const todayStr = businessToday();

const money = (n) => (parseFloat(n) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const litre = (n) => (parseFloat(n) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatDate = (d) => d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

const movementLabel = (type) => {
  if (type === 'opening')        return 'Opening';
  if (type === 'delivery')       return 'Delivery In';
  if (type === 'sale')           return 'Sale';
  if (type === 'adjustment')     return 'Adjustment';
  if (type === 'dip_adjustment') return 'Dip Adjustment';
  if (type === 'reversal')       return 'Reversal';
  return String(type || '').replace(/_/g, ' ').replace(/\w/g, c => c.toUpperCase());
};

const typeStyle = (type, litres) => {
  if (type === 'delivery')                             return { background: '#dcfce7', color: '#166534' };
  if (type === 'sale')                                 return { background: '#fee2e2', color: '#dc2626' };
  if (type === 'dip_adjustment')                       return { background: '#fef9c3', color: '#854d0e' };
  if (type === 'adjustment')                           return { background: '#ede9fe', color: '#7c3aed' };
  if (type === 'reversal')                             return { background: '#dbeafe', color: '#1d4ed8' };
  if (type === 'opening')                              return { background: '#eff6ff', color: '#1d4ed8' };
  return { background: '#f1f5f9', color: '#334155' };
};

export default function FuelBinCard({ embedded = false }) {
  const [dialog, ui] = useDialog();
  const { user: authUser } = useAuth();
  const [tanks, setTanks]           = useState([]);
  const [grades, setGrades]         = useState([]);
  const [grade, setGrade]           = useState('all');
  const [tankId, setTankId]         = useState('all');
  const [from, setFrom]             = useState(firstOfMonth);
  const [to, setTo]                 = useState(todayStr);
  const [data, setData]             = useState(null);
  const [loading, setLoading]       = useState(false);
  const [error, setError]           = useState('');
  const [businessInfo, setBusinessInfo] = useState({});

  useEffect(() => {
    getTanks().then(r => setTanks(r.data || [])).catch(() => {});
    getFuelGrades().then(r => setGrades(r.data || [])).catch(() => {});
    getSettings().then(r => setBusinessInfo(r.data?.business || {})).catch(() => {});
  }, []);

  const load = async () => {
    setLoading(true); setError('');
    try {
      const res = await getFuelBinCard({ grade, tank_id: tankId, from, to });
      setData(res.data);
    } catch (e) {
      setError(e.response?.data?.error || 'Failed to load fuel bin card.');
    } finally { setLoading(false); }
  };

  useEffect(() => { load(); /* first + whenever filters change */ // eslint-disable-next-line
  }, [grade, tankId, from, to]);

  // When grade changes, narrow the tank list; keep 'All' as valid.
  const tanksForPicker = useMemo(() => {
    if (!grade || grade === 'all') return tanks;
    return tanks.filter(t => (t.grade_name || '').toUpperCase() === String(grade).toUpperCase());
  }, [tanks, grade]);

  useEffect(() => {
    if (tankId !== 'all' && !tanksForPicker.some(t => String(t.id) === String(tankId))) {
      setTankId('all');
    }
  }, [tanksForPicker, tankId]);

  const opening  = data?.opening  || { litres: 0, value: 0 };
  const closing  = data?.closing  || { litres: 0, value: 0 };
  const totals   = data?.totals   || { in_l: 0, out_l: 0, in_value: 0, out_value: 0 };
  const rows     = data?.rows     || [];

  const handlePrint = () => {
    const printedAt = new Date().toLocaleString('en-GB');
    const printedBy = [authUser?.firstName, authUser?.lastName].filter(Boolean).join(' ') || '—';
    const bizName = businessInfo?.business_name || 'Kelete';
    const bizAddr = businessInfo?.business_address || '';
    const bizPhone = businessInfo?.business_phone || '';
    const rangeLabel = from === to ? formatDate(from) : `${formatDate(from)}  →  ${formatDate(to)}`;
    const tankLabel = tankId === 'all' ? 'All Tanks' : (tanks.find(t => String(t.id) === String(tankId))?.code || '');
    const gradeLabel = grade === 'all' ? 'All Grades' : grade;

    const openRow = `<tr style="background:#eff6ff">
      <td style="padding:7px 10px;color:#94a3b8">—</td>
      <td style="padding:7px 10px">${formatDate(from)}</td>
      <td style="padding:7px 10px;color:#94a3b8">—</td>
      <td style="padding:7px 10px;color:#94a3b8">—</td>
      <td style="padding:7px 10px;color:#1d4ed8;font-weight:700">Opening Balance</td>
      <td style="padding:7px 10px;text-align:right;color:#166534;font-weight:700">${opening.litres > 0 ? litre(opening.litres) : ''}</td>
      <td style="padding:7px 10px;text-align:right">—</td>
      <td style="padding:7px 10px;text-align:right;color:#1d4ed8;font-weight:800">${litre(opening.litres)}</td>
      <td style="padding:7px 10px;text-align:right">—</td>
      <td style="padding:7px 10px;text-align:right;color:#1d4ed8;font-weight:800">${money(opening.value)}</td>
    </tr>`;

    const bodyRows = rows.map((r, idx) => `
      <tr style="background:${idx % 2 === 0 ? '#fff' : '#f8fafc'};border-bottom:1px solid #f1f5f9">
        <td style="padding:6px 10px;color:#94a3b8">${idx + 1}</td>
        <td style="padding:6px 10px">${formatDate(r.date)}</td>
        <td style="padding:6px 10px;font-weight:700">${r.tank_code}</td>
        <td style="padding:6px 10px;font-weight:600">${r.reference || '—'}</td>
        <td style="padding:6px 10px;color:#334155">${movementLabel(r.type)}</td>
        <td style="padding:6px 10px;text-align:right;color:#166534;font-weight:700">${r.in_l > 0 ? litre(r.in_l) : ''}</td>
        <td style="padding:6px 10px;text-align:right;color:#dc2626;font-weight:700">${r.out_l > 0 ? litre(r.out_l) : ''}</td>
        <td style="padding:6px 10px;text-align:right;font-weight:800">${litre(r.balance_l)}</td>
        <td style="padding:6px 10px;text-align:right">${money(r.cost_per_l)}</td>
        <td style="padding:6px 10px;text-align:right;font-weight:700">${money(r.value)}</td>
      </tr>`).join('');

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Fuel Bin Card — ${tankLabel} · ${gradeLabel}</title><style>
      @page{size:A4 landscape;margin:12mm}*{box-sizing:border-box;margin:0;padding:0}
      body{font-family:"Segoe UI",Arial,sans-serif;font-size:12px;color:#000}
      table{width:100%;border-collapse:collapse}
      th{padding:8px 10px;font-weight:700;color:#000;border-bottom:1.5px solid #000;font-size:10.5px;background:#fef3c7;text-align:left}
      td{font-size:11px}
      tfoot td{padding:9px 10px;font-weight:700;background:#fef3c7;border-top:2px solid #000}
    </style></head><body>
      <div style="border-bottom:3px solid #000;padding-bottom:10px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:flex-start">
        <div>
          <div style="font-size:20px;font-weight:800;letter-spacing:0.3px;margin-bottom:3px">${bizName}</div>
          <div style="font-size:10px;line-height:1.6">${[bizAddr, bizPhone].filter(Boolean).join('  |  ')}</div>
        </div>
        <div style="text-align:right">
          <div style="font-size:9px;letter-spacing:2px;text-transform:uppercase;margin-bottom:3px">Fuel Bin Card</div>
          <div style="font-size:14px;font-weight:700">${tankLabel} · ${gradeLabel}</div>
          <div style="font-size:10px;margin-top:2px">${rangeLabel}</div>
          <div style="font-size:9px;margin-top:3px">Printed: ${printedAt}</div>
        </div>
      </div>
      <div style="display:flex;gap:10px;margin-bottom:14px">
        ${[
          ['Opening (L)',  `${litre(opening.litres)}`],
          ['Total In (L)', `${litre(totals.in_l)}`],
          ['Total Out (L)',`${litre(totals.out_l)}`],
          ['Closing (L)',  `${litre(closing.litres)}`],
          ['Closing (K)',  `K ${money(closing.value)}`],
        ].map(([lbl, val]) => `
          <div style="flex:1;padding:10px 12px;border:1.5px solid #000;text-align:center">
            <div style="font-size:9px;letter-spacing:0.8px;text-transform:uppercase;font-weight:600;margin-bottom:4px">${lbl}</div>
            <div style="font-size:14px;font-weight:800;font-family:monospace">${val}</div>
          </div>`).join('')}
      </div>
      <div style="border:1.5px solid #000;margin-bottom:14px">
        <table>
          <thead><tr>
            <th style="width:28px">#</th><th>Date</th><th>Tank</th><th>Reference</th><th>Type</th>
            <th style="text-align:right">In (L)</th>
            <th style="text-align:right">Out (L)</th>
            <th style="text-align:right">Balance (L)</th>
            <th style="text-align:right">Cost/L</th>
            <th style="text-align:right">Value (K)</th>
          </tr></thead>
          <tbody>${openRow}${bodyRows}</tbody>
          <tfoot><tr>
            <td colspan="5">TOTALS — ${rows.length} movement${rows.length !== 1 ? 's' : ''}</td>
            <td style="text-align:right;color:#166534">${litre(totals.in_l)}</td>
            <td style="text-align:right;color:#dc2626">${litre(totals.out_l)}</td>
            <td style="text-align:right">${litre(closing.litres)}</td>
            <td style="text-align:right">—</td>
            <td style="text-align:right">${money(closing.value)}</td>
          </tr></tfoot>
        </table>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px;margin-top:24px">
        ${[['Prepared By', ''], ['Checked By', ''], ['Printed By', printedBy]].map(([label, name]) => `
          <div>
            <div style="font-size:9px;letter-spacing:0.8px;text-transform:uppercase;font-weight:700;margin-bottom:6px">${label}</div>
            <div style="font-size:11px;font-weight:600;min-height:18px;margin-bottom:6px">${name}</div>
            <div style="height:30px;border-bottom:1.5px solid #000;margin-bottom:4px"></div>
            <div style="font-size:9px;text-align:center">Name / Signature / Date</div>
          </div>`).join('')}
      </div>
    </body></html>`;

    const w = window.open('', '_blank');
    if (!w) { ui.alert('Popup blocked — allow popups to print.'); return; }
    w.document.write(safeHtml(html));
    w.document.close(); w.focus();
    setTimeout(() => { try { w.print(); } catch (_) {} }, 300);
  };

  const body = (
    <>
      {/* Filter Bar */}
      <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0', padding: '18px 20px', marginBottom: 20, display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-end' }}>
        <div style={{ flex: '1 1 160px', minWidth: 140 }}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 6 }}>Grade</label>
          <select value={grade} onChange={e => setGrade(e.target.value)}
            style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}>
            <option value="all">All grades</option>
            {grades.map(g => <option key={g.id} value={g.name}>{g.name}</option>)}
          </select>
        </div>
        <div style={{ flex: '1 1 160px', minWidth: 140 }}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 6 }}>Tank</label>
          <select value={tankId} onChange={e => setTankId(e.target.value)}
            style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}>
            <option value="all">All tanks</option>
            {tanksForPicker.map(t => <option key={t.id} value={t.id}>{t.code} — {t.name}</option>)}
          </select>
        </div>
        <div style={{ flex: '1 1 140px', minWidth: 130 }}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 6 }}>From</label>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)}
            style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }} />
        </div>
        <div style={{ flex: '1 1 140px', minWidth: 130 }}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#334155', marginBottom: 6 }}>To</label>
          <input type="date" value={to} onChange={e => setTo(e.target.value)}
            style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }} />
        </div>
      </div>

      {error && (
        <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: '10px 16px', marginBottom: 20, fontSize: 13, color: '#dc2626' }}>{error}</div>
      )}

      {/* Summary tiles */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14, marginBottom: 20 }}>
        {[
          { label: 'Opening (L)',  value: litre(opening.litres), color: '#1d4ed8', bg: '#eff6ff', border: '#bfdbfe', icon: <FiActivity size={18} /> },
          { label: 'Total In (L)', value: litre(totals.in_l),    color: '#166534', bg: '#dcfce7', border: '#86efac', icon: <FiArrowDown size={18} /> },
          { label: 'Total Out (L)',value: litre(totals.out_l),   color: '#b45309', bg: '#fef9c3', border: '#fcd34d', icon: <FiArrowUp size={18} /> },
          { label: 'Closing (L)',  value: litre(closing.litres), color: '#7c3aed', bg: '#f5f3ff', border: '#c4b5fd', icon: <FiBook size={18} /> },
          { label: 'Closing (K)',  value: 'K ' + money(closing.value), color: '#047857', bg: '#ecfdf5', border: '#6ee7b7', icon: <FiDollarSign size={18} /> },
        ].map((c, i) => (
          <div key={i} style={{ background: c.bg, border: `1px solid ${c.border}`, borderRadius: 12, padding: '16px 18px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
              <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5, color: c.color }}>{c.label}</span>
              <span style={{ color: c.color }}>{c.icon}</span>
            </div>
            <div style={{ fontSize: 22, fontWeight: 800, color: c.color }}>{c.value}</div>
          </div>
        ))}
      </div>

      {/* Table */}
      <div style={{ background: '#fff', borderRadius: 12, border: '1px solid #e2e8f0' }}>
        <div style={{ padding: '14px 20px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: '#0f172a' }}>Fuel Movements</div>
          <div style={{ fontSize: 12, color: '#64748b' }}>
            {formatDate(from)} – {formatDate(to)} &nbsp;·&nbsp; {rows.length} movement{rows.length !== 1 ? 's' : ''}
          </div>
        </div>
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>Loading…</div>
        ) : rows.length === 0 && opening.litres === 0 ? (
          <div style={{ padding: 48, textAlign: 'center', color: '#64748b', fontSize: 14 }}>
            No fuel movements found for this filter.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: ACCENT, color: '#fff' }}>
                  {['#', 'Date', 'Tank', 'Reference', 'Type', 'In (L)', 'Out (L)', 'Balance (L)', 'Cost/L', 'Value (K)'].map((h, i) => (
                    /* font: 11px / 800 / .06em letter-spacing — mirrors the
                       k-lg .data-table thead th rule used by Sales Bin Card
                       so headers render with identical weight and tracking. */
                    <th key={i} style={{ padding: '11px 14px', textAlign: i >= 5 ? 'right' : 'left', fontWeight: 800, fontSize: 11, textTransform: 'uppercase', letterSpacing: '.06em', whiteSpace: 'nowrap', background: ACCENT, color: '#fff' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr style={{ background: '#eff6ff', borderBottom: '1px solid #dbeafe' }}>
                  <td style={{ padding: '10px 14px', color: '#64748b', fontFamily: 'var(--k-font-mono)' }}>—</td>
                  <td style={{ padding: '10px 14px', color: '#334155', whiteSpace: 'nowrap' }}>{formatDate(from)}</td>
                  <td style={{ padding: '10px 14px', color: '#64748b' }}>—</td>
                  <td style={{ padding: '10px 14px', color: '#64748b' }}>—</td>
                  <td style={{ padding: '10px 14px' }}>
                    <span style={{ display: 'inline-block', padding: '2px 10px', borderRadius: 20, fontSize: 11, fontWeight: 700, background: '#dbeafe', color: '#1d4ed8' }}>Opening Balance</span>
                  </td>
                  <td style={{ padding: '10px 14px', textAlign: 'right', color: '#166534', fontWeight: 700, fontFamily: 'var(--k-font-mono)' }}>{opening.litres > 0 ? litre(opening.litres) : '—'}</td>
                  <td style={{ padding: '10px 14px', textAlign: 'right', color: '#dc2626', fontWeight: 700, fontFamily: 'var(--k-font-mono)' }}>—</td>
                  <td style={{ padding: '10px 14px', textAlign: 'right', color: '#1d4ed8', fontWeight: 800, fontFamily: 'var(--k-font-mono)' }}>{litre(opening.litres)}</td>
                  <td style={{ padding: '10px 14px', textAlign: 'right', color: '#64748b', fontFamily: 'var(--k-font-mono)' }}>—</td>
                  <td style={{ padding: '10px 14px', textAlign: 'right', color: '#1d4ed8', fontWeight: 800, fontFamily: 'var(--k-font-mono)' }}>{money(opening.value)}</td>
                </tr>
                {rows.map((r, idx) => {
                  const ts = typeStyle(r.type, r.litres);
                  return (
                    <tr key={r.id} style={{ background: idx % 2 === 0 ? '#fff' : '#f8fafc', borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '10px 14px', color: '#64748b', fontFamily: 'var(--k-font-mono)' }}>{idx + 1}</td>
                      <td style={{ padding: '10px 14px', color: '#334155', whiteSpace: 'nowrap' }}>{formatDate(r.date)}</td>
                      <td style={{ padding: '10px 14px', color: '#0f172a', fontWeight: 700 }}>
                        <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 6, background: r.grade_color || '#f1f5f9', color: '#fff', fontSize: 11, fontWeight: 700, marginRight: 6 }}>{r.tank_code}</span>
                        <span style={{ color: '#64748b', fontSize: 11, fontWeight: 500 }}>{r.grade_name}</span>
                      </td>
                      <td style={{ padding: '10px 14px', color: '#0f172a', fontWeight: 600 }}>{r.reference || '—'}</td>
                      <td style={{ padding: '10px 14px' }}>
                        <span style={{ display: 'inline-block', padding: '2px 10px', borderRadius: 20, fontSize: 11, fontWeight: 700, ...ts }}>
                          {movementLabel(r.type)}
                        </span>
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', color: '#166534', fontWeight: 700, fontFamily: 'var(--k-font-mono)' }}>{r.in_l > 0 ? litre(r.in_l) : '—'}</td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', color: '#dc2626', fontWeight: 700, fontFamily: 'var(--k-font-mono)' }}>{r.out_l > 0 ? litre(r.out_l) : '—'}</td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', color: '#0f172a', fontWeight: 800, fontFamily: 'var(--k-font-mono)' }}>{litre(r.balance_l)}</td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', color: '#64748b', fontFamily: 'var(--k-font-mono)' }}>{money(r.cost_per_l)}</td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', color: '#0f172a', fontWeight: 700, fontFamily: 'var(--k-font-mono)' }}>{money(r.value)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: `2px solid ${ACCENT}`, background: ACCENT_LIGHT }}>
                  <td colSpan={5} style={{ padding: '11px 14px', fontWeight: 700, color: ACCENT, fontSize: 12, textTransform: 'uppercase' }}>Totals</td>
                  <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#166534', fontFamily: 'var(--k-font-mono)' }}>{litre(totals.in_l)}</td>
                  <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#dc2626', fontFamily: 'var(--k-font-mono)' }}>{litre(totals.out_l)}</td>
                  <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#0f172a', fontFamily: 'var(--k-font-mono)' }}>{litre(closing.litres)}</td>
                  <td style={{ padding: '11px 14px', textAlign: 'right', color: '#64748b', fontFamily: 'var(--k-font-mono)' }}>—</td>
                  <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#0f172a', fontFamily: 'var(--k-font-mono)' }}>{money(closing.value)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    </>
  );

  // Wrap the embedded view in k-lg so the shared thead typography (font
  // weight / size / tracking + tabular-nums on td) applies here too and
  // the card reads identically to the Sales Bin Card.
  if (embedded) return <div className="k-lg">{dialog}{body}</div>;

  return (
    <div className="page-content k-lg" style={{ background: '#f8fafc' }}>
      {dialog}
      <PageHero
        icon={<FiBook />}
        title="Fuel Bin Card"
        subtitle="Every litre in and out across tanks, with value at WAC"
        actions={rows.length > 0 || opening.litres > 0 ? (
          <button type="button" className="k-fc-btn-hero" onClick={handlePrint} title="Print (A4)">
            <FiPrinter size={15} /> Print
          </button>
        ) : null}
      />
      {body}
    </div>
  );
}
