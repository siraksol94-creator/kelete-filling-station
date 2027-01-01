import React, { useEffect, useMemo, useState } from 'react';
import NumberField from '../ux/NumberField';
import { FiActivity, FiRefreshCw, FiCheckCircle, FiEdit2, FiLock, FiTrash2 } from 'react-icons/fi';
import { getTankDips, saveTankDip, deleteTankDip } from '../services/fuelApi';
import { useAuth } from '../context/AuthContext';
import { S } from './fuelStyles';
import { businessToday } from '../utils/businessDate';
import { dipProgress } from '../ux/fuelProgress';
// UX-7 — dip ring and the ±0.5% / ±1% variance band (variance always in full).
import { Ring } from '../ux/ForecourtKit';
import { dipBand, fmtSignedL } from '../ux/forecourt';
import FuelLoader from '../ux/FuelLoader';
import { stationClock } from '../utils/zambiaTime';
import AdminPasswordPrompt from '../components/AdminPasswordPrompt';

const today = () => businessToday();
const fmtL = n => Number(n || 0).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' L';

export default function TankDips({ embedded = false } = {}) {
  const { user } = useAuth();   // kept for future per-user controls
  void user;
  const [date, setDate] = useState(today());
  // DAY/NIGHT selector — defaults by current hour (06:00-17:59 = DAY).
  // The station's hour, not the device's (2026-12-16).
  const defaultType = () => { const h = stationClock().hour; return (h >= 6 && h < 18) ? 'DAY' : 'NIGHT'; };
  const [shiftType, setShiftType] = useState(defaultType());
  const [rows, setRows] = useState([]);
  // keyed by join of tank_ids so groups and standalone tanks each have a stable row key
  const [edits, setEdits] = useState({});
  const [saving, setSaving] = useState(null);
  const [msg, setMsg] = useState('');
  const [loaded, setLoaded] = useState(false);   // UX-1
  const [shiftApproved, setShiftApproved] = useState(false);
  // 2026-12-31 — admin can re-open a saved (but not yet approved) dip row for
  // editing. An unlock lasts for the current session only: refreshing or
  // switching date/shift re-locks every row. An approved shift never unlocks
  // from this page (the approval must be reversed on Fuel Cash Report first).
  const [unlocked, setUnlocked] = useState(() => new Set());
  const [editPrompt, setEditPrompt] = useState(null); // rowKey being unlocked, or null

  const rowKey = r => r.tank_ids.join('-');
  // UX-1 — a tank can't hold negative litres: say so at the box and don't send it.
  const fieldError = (v) => (v !== '' && v != null && Number(v) < 0) ? "Can't be negative" : '';
  const progress = useMemo(() => dipProgress(rows, edits), [rows, edits]);   // same key as rowKey

  const load = async () => {
    setMsg('');
    try {
      const r = await getTankDips({ date, shift_type: shiftType });
      setRows(r.data?.rows || []);
      setShiftApproved(!!r.data?.shift_approved);
      // After a single-row save we reload the whole grid. Server values
      // are authoritative for rows that have a saved dip, but un-saved
      // typing in OTHER rows must be preserved — otherwise saving one
      // tank wipes what the user has typed into the next one.
      setEdits((prev) => {
        const next = {};
        for (const row of (r.data?.rows || [])) {
          const key = rowKey(row);
          if (row.measured_litres != null) {
            next[key] = {
              measured: String(row.measured_litres),
              notes:    row.dip_notes || '',
            };
          } else {
            next[key] = prev[key] || { measured: '', notes: '' };
          }
        }
        return next;
      });
    } catch (e) { setMsg('Load failed: ' + (e.response?.data?.error || e.message)); }
    setLoaded(true);
  };
  useEffect(() => { load(); setUnlocked(new Set()); /* eslint-disable-next-line */ }, [date, shiftType]);

  const removeDip = async (row) => {
    const key = rowKey(row);
    const ids = (row.dip_rows || []).map(d => d.dip_id).filter(Boolean);
    if (!ids.length) return;
    if (!window.confirm(`Delete the saved dip for ${row.tank_code}? The ledger adjustment will be reversed.`)) return;
    setSaving(key); setMsg('');
    try {
      for (const id of ids) await deleteTankDip(id);
      await load();
      setUnlocked(prev => { const next = new Set(prev); next.delete(key); return next; });
      setMsg(`Dip deleted for ${row.tank_code}.`);
    } catch (e) { setMsg('Delete failed: ' + (e.response?.data?.error || e.message)); }
    finally { setSaving(null); }
  };

  const save = async (row) => {
    const key = rowKey(row);
    const ip = edits[key] || {};
    if (ip.measured === '' || ip.measured == null) { setMsg('Enter measured litres first.'); return; }
    if (fieldError(ip.measured)) { setMsg(`${row.tank_code}: measured litres can't be negative.`); return; }
    setSaving(key); setMsg('');
    try {
      await saveTankDip({ tank_ids: row.tank_ids, shift_type: shiftType, dip_date: date, measured_litres: Number(ip.measured), notes: ip.notes || '' });
      await load();
      // After a successful save, re-lock this row — the admin must enter
      // the password again to make another edit. Same rule the Update
      // button follows today, just made explicit.
      setUnlocked(prev => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      setMsg(`Dip saved for ${row.tank_code}.`);
    } catch (e) { setMsg('Save failed: ' + (e.response?.data?.error || e.message)); }
    finally { setSaving(null); }
  };

  // Per-dip Post Adjustment removed — dips now auto-post when the
  // Administrator approves the day on Fuel Cash Report.

  const body = (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        {!embedded && <h2 style={S.h2}><FiActivity /> Tank Dips</h2>}
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginLeft: embedded ? 'auto' : 0, flexWrap: 'wrap' }}>
          <label style={S.lbl}>Date<input type="date" value={date} onChange={e => setDate(e.target.value)} style={S.input} /></label>
          <label style={S.lbl}>Shift
            <select value={shiftType} onChange={e => setShiftType(e.target.value)} style={{ ...S.input, minWidth: 140 }}>
              <option value="DAY">DAY</option>
              <option value="NIGHT">NIGHT</option>
            </select>
          </label>
          <button onClick={load} style={S.btnSecondary}><FiRefreshCw /> Refresh</button>
        </div>
      </div>

      <div className="k-dip-note">
        One dip per tank (or per plumbed group) per <strong>SHIFT</strong> (DAY and NIGHT reconcile independently). Plumbed groups' measured value is the shared fluid level — split proportionally into each member tank's ledger.
        Dips auto-post when an <strong>Administrator approves the SHIFT</strong> on Fuel Cash Report. Until then they sit as pending checks and do not change the book volume.
      </div>

      {msg && (() => {
        const isErr = /fail|error|cannot|can't/i.test(msg);
        const style = isErr
          ? { background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c' }
          : { background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#166534' };
        return <div role={isErr ? 'alert' : 'status'} style={{ padding: 10, borderRadius: 6, marginBottom: 12, fontSize: 13, ...style }}>{msg}</div>;
      })()}

      {loaded && rows.length > 0 && (
        <div className="k-panel k-dip-round" style={{ marginBottom: 12 }}>
          <Ring value={progress.saved} max={progress.total} label={`Tanks dipped for the ${shiftType} shift`} sub="dipped" size={84} />
          <div style={{ flex: 1, minWidth: 0 }}>
          <div className="k-panel-row" style={{ marginBottom: 8 }}>
            <span className="k-panel-title">
              {progress.complete ? <span className="k-ok-text">✓ Every tank dipped for the {shiftType} shift</span> : `Tanks dipped for the ${shiftType} shift`}
            </span>
            <span className="k-muted">
              {progress.saved} of {progress.total} saved
              {progress.typedNotSaved > 0 && <strong style={{ color: '#b45309' }}> · {progress.typedNotSaved} typed but not saved</strong>}
              <span className="k-hide-sm"> · Enter in a box saves that row</span>
            </span>
          </div>
          <div className="k-dip-legend" aria-label="What the variance colours mean">
            <span className="k-fc-band k-fc-band-watch k-fc-band-short">Within 1% short</span>
            <span className="k-fc-band k-fc-band-high k-fc-band-short">Over 1% short</span>
            <span className="k-fc-band k-fc-band-watch k-fc-band-over">Within 1% over</span>
            <span className="k-fc-band k-fc-band-high k-fc-band-over">Over 1% over</span>
            <span className="k-muted">short = less fuel than the book (red) · over = more (green) · the variance is always shown in full</span>
          </div>
          </div>
        </div>
      )}

      <div style={{ ...S.card, overflowX: 'auto' }}>
        {!loaded ? <FuelLoader message="Dipping the tanks…" /> : (
        <table style={{ ...S.table, minWidth: 820 }} className="phone-cards">
          <thead><tr>
            <th style={{ ...S.th, whiteSpace: 'nowrap' }}>Tank / Group</th>
            <th style={{ ...S.th, whiteSpace: 'nowrap' }}>Grade</th>
            <th style={{ ...S.th, textAlign: 'right', whiteSpace: 'nowrap' }}>Book (L)</th>
            <th style={{ ...S.th, textAlign: 'right', whiteSpace: 'nowrap' }}>Measured (L) *</th>
            <th style={{ ...S.th, textAlign: 'right', whiteSpace: 'nowrap' }}>Variance</th>
            <th style={S.th}>Notes</th>
            <th style={{ ...S.th, whiteSpace: 'nowrap' }}>Taken by</th>
            <th style={S.th}></th>
          </tr></thead>
          <tbody>
            {rows.map((row, idx) => {
              const key = rowKey(row);
              const ip = edits[key] || {};
              const measured = Number(ip.measured);
              const liveVariance = isFinite(measured) && ip.measured !== '' ? (measured - Number(row.book_volume || 0)) : null;
              const band = liveVariance == null ? null : dipBand(liveVariance, row.book_volume);
              // Two states share the "can't type here" lock:
              //   approved — shift was approved on Fuel Cash Report → hard
              //              Locked, no Edit/Delete (reverse the approval first).
              //   saved    — dip row exists but shift not approved → soft
              //              locked behind the admin-password unlock, with
              //              Edit + Delete buttons shown next to the Posted pill.
              const hasSavedDip = row.dip_rows.length > 0;
              const approved = shiftApproved && hasSavedDip;
              const saved = hasSavedDip && !approved;
              const isUnlocked = unlocked.has(key);
              const locked = approved || (saved && !isUnlocked);
              return (
                <tr key={key} style={{ borderBottom: '1px solid #f1f5f9', background: approved ? '#f8fafc' : (locked ? '#fafafa' : '#fff') }}>
                  <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                    <strong>{row.tank_code}</strong>
                    <div style={{ color: '#64748b', fontSize: 11, marginTop: 2 }}>{row.tank_name}</div>
                  </td>
                  <td style={S.td}><span style={{ ...S.pill(row.grade_color || '#64748b'), whiteSpace: 'nowrap' }}>{row.grade_name || '-'}</span></td>
                  <td style={{ ...S.tdR, whiteSpace: 'nowrap' }}>{fmtL(row.book_volume)}</td>
                  <td style={S.tdR}>
                    <NumberField value={ip.measured || ''}
                      disabled={locked}
                      data-k-dip={idx}
                      aria-label={`Measured litres for ${row.tank_code}`}
                      aria-invalid={fieldError(ip.measured) ? 'true' : undefined}
                      onChange={v => setEdits({ ...edits, [key]: { ...ip, measured: v } })}
                      onKeyDown={e => {
                        if (e.key !== 'Enter') return;
                        e.preventDefault();
                        if (!fieldError(ip.measured) && ip.measured !== '' && saving !== key) save(row);
                        e.currentTarget.closest('table')?.querySelector(`[data-k-dip="${idx + 1}"]`)?.focus();
                      }}
                      style={{ ...S.input, width: 140, textAlign: 'right', background: locked ? '#f1f5f9' : '#fff', borderColor: fieldError(ip.measured) ? '#b91c1c' : undefined }} />
                    {fieldError(ip.measured) && <div className="k-field-error" role="alert">{fieldError(ip.measured)}</div>}
                  </td>
                  <td style={{ ...S.tdR, fontWeight: 700, whiteSpace: 'nowrap' }}>
                    {liveVariance != null ? (
                      <div className="k-dip-var">
                        <span>{fmtSignedL(liveVariance)}</span>
                        {band && <span className={`k-fc-band k-fc-band-${band.level}${band.dir ? ' k-fc-band-' + band.dir : ''}`}>{band.label}</span>}
                      </div>
                    ) : <span className="k-muted">—</span>}
                  </td>
                  <td style={S.td}>
                    <input value={ip.notes || ''}
                      disabled={locked}
                      onChange={e => setEdits({ ...edits, [key]: { ...ip, notes: e.target.value } })}
                      style={{ ...S.input, minWidth: 160, background: locked ? '#f1f5f9' : '#fff' }}
                      placeholder="Optional" />
                  </td>
                  <td style={S.td}>{row.taken_by_name || '-'}</td>
                  <td style={S.td}>
                    {approved ? (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <span style={{ ...S.pill('#64748b'), display: 'inline-flex', alignItems: 'center', gap: 4 }} title="Shift approved on Fuel Cash Report — reverse the approval to edit or delete">
                          <FiLock size={12} /> Locked
                        </span>
                      </div>
                    ) : saved && !isUnlocked ? (
                      // Saved dip, shift not yet approved → Posted pill + Edit/Delete.
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ ...S.pill('#16a34a'), display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <FiCheckCircle size={12} /> Posted
                        </span>
                        <button onClick={() => setEditPrompt(key)} style={{ ...S.btnSecondary, padding: '6px 10px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <FiEdit2 size={12} /> Edit
                        </button>
                        <button onClick={() => removeDip(row)} disabled={saving === key} style={{ ...S.btnSecondary, padding: '6px 10px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4, color: '#b91c1c', borderColor: '#fecaca' }}>
                          <FiTrash2 size={12} /> Delete
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <button onClick={() => save(row)} disabled={saving === key || !!fieldError(ip.measured)} style={{ ...S.btnPrimary, padding: '6px 10px', fontSize: 12 }}>
                          {saving === key ? 'Saving…' : (hasSavedDip ? 'Update' : 'Save')}
                        </button>
                        {saved && (
                          <button onClick={() => removeDip(row)} disabled={saving === key} style={{ ...S.btnSecondary, padding: '6px 10px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 4, color: '#b91c1c', borderColor: '#fecaca' }}>
                            <FiTrash2 size={12} /> Delete
                          </button>
                        )}
                        {hasSavedDip && (
                          <span style={{ fontSize: 10, padding: '3px 7px', borderRadius: 10, background: '#eff6ff', color: '#1e40af', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap' }}>
                            Unlocked
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={8} style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>No tanks.</td></tr>}
          </tbody>
        </table>
        )}
      </div>

      <AdminPasswordPrompt
        open={!!editPrompt}
        subject={editPrompt ? `Edit the saved dip for ${(rows.find(r => rowKey(r) === editPrompt)?.tank_code) || 'this tank'}?` : ''}
        actionLabel="Unlock for editing"
        onConfirm={() => {
          setUnlocked(prev => { const next = new Set(prev); next.add(editPrompt); return next; });
          setEditPrompt(null);
        }}
        onCancel={() => setEditPrompt(null)}
      />
    </>
  );
  return embedded ? body : <div style={S.page} className="k-page">{body}</div>;
}
