import React, { useEffect, useMemo, useState } from 'react';
import { FiRefreshCw, FiBook } from 'react-icons/fi';
import { getTanks, getTankBinCard, getTankGroupBinCard } from '../services/fuelApi';
import { S } from './fuelStyles';
import { businessToday } from '../utils/businessDate';
// UX-7 — level chart, quick ranges, range totals.
import LedgerChart from '../ux/LedgerChart';
import { ledgerTotals } from '../ux/ledgerSeries';
import { fmtL as fmtLitres, fmtSignedL, fmtDay } from '../ux/forecourt';

// Default range: today only. Backend returns an opening-before line + each
// movement with its running balance, so the operator can see where a tank
// stood at midnight and every row that moved it since.
const today = () => businessToday();
const fmtL = n => Number(n || 0).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' L';
const fmtDate = s => fmtDay(s);   // UX-7: "Fri 13 Nov"

const TYPE_COLORS = {
  opening:        { bg: '#eef2ff', fg: '#4338ca', label: 'OPENING' },
  delivery:       { bg: '#f0fdf4', fg: '#166534', label: 'DELIVERY' },
  sale:           { bg: '#fef2f2', fg: '#991b1b', label: 'SALE' },
  adjustment:     { bg: '#fffbeb', fg: '#92400e', label: 'ADJUSTMENT' },
  dip_adjustment: { bg: '#fffbeb', fg: '#b45309', label: 'DIP ADJ' },
  reversal:       { bg: '#f1f5f9', fg: '#64748b', label: 'REVERSAL' },
};

export default function TankLedger({ embedded = false } = {}) {
  const [tanks, setTanks] = useState([]);
  // selection = 'g:C' for a plumbed group or 't:5' for a standalone tank
  const [selection, setSelection] = useState('');
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    getTanks().then(r => {
      const list = r.data || [];
      setTanks(list);
      if (!selection && list.length > 0) {
        // Prefer a plumbed group if one exists, otherwise first tank
        const firstGroup = list.find(t => (t.group_code || '').trim());
        setSelection(firstGroup ? `g:${firstGroup.group_code.trim().toUpperCase()}` : `t:${list[0].id}`);
      }
    }).catch(() => {});
  // eslint-disable-next-line
  }, []);

  const load = async () => {
    if (!selection) return;
    setLoading(true); setErr('');
    try {
      const [kind, key] = selection.split(':');
      const r = kind === 'g'
        ? await getTankGroupBinCard(key, { from, to })
        : await getTankBinCard(key, { from, to });
      setData(r.data);
    } catch (e) { setErr(e.response?.data?.error || e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [selection, from, to]);

  // Picker: one entry per PLUMBED GROUP (not per member) + one entry per
  // standalone tank. Grouped tanks share one body of fluid so the ledger
  // view shows them combined — the per-member split is just allocation.
  const tankOptions = useMemo(() => {
    const groups = {};
    const standalone = [];
    for (const t of tanks) {
      const g = (t.group_code || '').trim().toUpperCase();
      if (!g) standalone.push(t);
      else { (groups[g] = groups[g] || []).push(t); }
    }
    const out = [];
    Object.entries(groups).sort(([a], [b]) => a.localeCompare(b)).forEach(([code, members]) => {
      members.sort((a, b) => (a.code || '').localeCompare(b.code || ''));
      const codes = members.map(m => m.code).join(' + ');
      out.push({ value: `g:${code}`, label: `${codes} — ${members[0].grade_name || ''}  (Group ${code})` });
    });
    standalone.sort((a, b) => (a.code || '').localeCompare(b.code || ''));
    for (const t of standalone) out.push({ value: `t:${t.id}`, label: `${t.code} — ${t.grade_name || ''}` });
    return out;
  }, [tanks]);

  // When viewing a plumbed group we STILL collapse non-sale rows that share
  // date+type (a dip adjustment posted as -48.51 L on T5 and -51.49 L on T6
  // is one logical event and should read as one −100.00 L line). Sales,
  // however, stay one row per (shift, attendant, nozzle) so the operator
  // can see who pumped what on which meter — merging them was hiding that
  // detail. The bucket key carries ref_id + attendant + nozzle for sales so
  // different meters never land in the same bucket.
  const displayRows = (() => {
    const rows = data?.rows || [];
    if (!data?.tank?.group_code) return rows;
    const buckets = new Map();
    const order = [];
    for (const r of rows) {
      const day = (r.movement_date || '').slice(0, 10);
      const key = r.type === 'sale'
        ? `${day}|sale|${r.ref_id || ''}|${r.attendant_name || ''}|${r.nozzle_number || ''}`
        : `${day}|${r.type}`;
      if (!buckets.has(key)) {
        buckets.set(key, { ...r, litres: 0, tank_codes: new Set(), notes_set: new Set(), by_set: new Set() });
        order.push(key);
      }
      const b = buckets.get(key);
      b.litres += Number(r.litres || 0);
      if (r.tank_code) b.tank_codes.add(r.tank_code);
      if (r.notes) b.notes_set.add(r.notes);
      if (r.created_by_name) b.by_set.add(r.created_by_name);
    }
    let running = Number(data.opening_before || 0);
    return order.map(k => {
      const b = buckets.get(k);
      running += Number(b.litres);
      return {
        ...b,
        litres: Number(b.litres.toFixed(2)),
        balance_after: Number(running.toFixed(2)),
        tank_code: Array.from(b.tank_codes).sort().join(' + '),
        notes: Array.from(b.notes_set).join(' · '),
        created_by_name: Array.from(b.by_set).join(', '),
      };
    });
  })();

  const body = (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 16 }}>
        {!embedded && <h2 style={{ ...S.h2, margin: 0 }}><FiBook /> Tank Ledger</h2>}
        <label style={S.lbl}>Tank / Group
          <select value={selection} onChange={e => setSelection(e.target.value)} style={{ ...S.input, minWidth: 260 }}>
            {tankOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label style={S.lbl}>From<input type="date" value={from} onChange={e => setFrom(e.target.value)} style={S.input} /></label>
        <label style={S.lbl}>To<input type="date" value={to} onChange={e => setTo(e.target.value)} style={S.input} /></label>
        <div className="k-fc-quick" role="group" aria-label="Quick date range">
          {[['Today', 0], ['7 days', 6], ['30 days', 29]].map(([lbl, back]) => {
            const f = new Date(Date.parse(`${today()}T00:00:00Z`) - back * 86400000).toISOString().slice(0, 10);
            const on = from === f && to === today();
            return <button key={lbl} type="button" aria-pressed={on} className={`k-fc-chip${on ? ' is-on' : ''}`} onClick={() => { setFrom(f); setTo(today()); }}>{lbl}</button>;
          })}
        </div>
        <button onClick={load} style={S.btnSecondary}><FiRefreshCw /> Refresh</button>
      </div>

      {err && <div style={{ padding: 10, background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 6, marginBottom: 12, fontSize: 13, color: '#991b1b' }}>{err}</div>}

      {data && (
        <>
          {/* Headline card: tank identity + opening-before + current */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginBottom: 14 }}>
            <KeyStat label="Tank"           value={data.tank?.code || '—'} />
            <KeyStat label="Opening Before" value={fmtL(data.opening_before)} />
            <KeyStat label="Movements"      value={(data.rows || []).length} />
            <KeyStat label="Current Volume" value={fmtL(data.current_volume)} highlight />
          </div>

          {(() => {
            const cap = Number(data.tank?.capacity_litres) || (data.tank?.members || []).reduce((a, m) => a + (Number(m.capacity_litres) || 0), 0);
            const low = Number(data.tank?.low_stock_litres) || (data.tank?.members || []).reduce((a, m) => a + (Number(m.low_stock_litres) || 0), 0);
            const color = data.tank?.grade_color || (data.tank?.members || [])[0]?.grade_color || '#0e7490';
            const tot = ledgerTotals(displayRows);
            return displayRows.length > 0 && (
              <div style={{ ...S.card, padding: '14px 16px 10px', marginBottom: 14 }}>
                <div className="k-lc-head">
                  <h3>Level over the period</h3>
                  <div className="k-lc-tot">
                    <span><b className="k-fc-num">+{fmtLitres(tot.delivered)}</b> delivered</span>
                    <span><b className="k-fc-num">−{fmtLitres(tot.sold)}</b> sold</span>
                    <span><b className="k-fc-num">{fmtSignedL(tot.corrected, 0)}</b> corrections</span>
                  </div>
                </div>
                <LedgerChart openingBefore={data.opening_before} rows={displayRows} from={from} capacity={cap} lowLevel={low} color={color} />
              </div>
            );
          })()}

          <div style={{ ...S.card, overflowX: 'auto' }}>
            <table style={{ ...S.table, minWidth: 900 }} className="phone-cards">
              <thead><tr>
                <th style={{ ...S.th, whiteSpace: 'nowrap' }}>Date</th>
                {data.tank?.group_code && <th style={{ ...S.th, whiteSpace: 'nowrap' }}>Tank</th>}
                <th style={{ ...S.th, whiteSpace: 'nowrap' }}>Type</th>
                <th style={{ ...S.th, whiteSpace: 'nowrap' }}>Reference</th>
                <th style={{ ...S.th, textAlign: 'right', whiteSpace: 'nowrap' }}>Change</th>
                <th style={{ ...S.th, textAlign: 'right', whiteSpace: 'nowrap' }}>Balance</th>
                <th style={{ ...S.th, whiteSpace: 'nowrap' }}>Attendant</th>
                <th style={{ ...S.th, whiteSpace: 'nowrap' }}>Nozzle</th>
              </tr></thead>
              <tbody>
                {/* Pre-range starting line: shows OPENING BEFORE as the
                    first row of the table even when the real OPENING
                    movement is dated before 'From'. Without this a tank
                    with historical stock looked empty. */}
                {Number(data.opening_before) !== 0 && (
                  <tr style={{ borderBottom: '1px solid #f1f5f9', background: '#f8fafc' }}>
                    <td style={{ ...S.td, whiteSpace: 'nowrap', color: '#64748b', fontStyle: 'italic' }} data-label="Date">&lt; {fmtDate(from)}</td>
                    {data.tank?.group_code && <td style={S.td} data-label="Tank">—</td>}
                    <td style={S.td} data-label="Type">
                      <span style={{ fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 10, background: '#eef2ff', color: '#4338ca', letterSpacing: '0.5px', whiteSpace: 'nowrap' }}>OPENING BEFORE</span>
                    </td>
                    <td style={{ ...S.td, color: '#64748b', fontStyle: 'italic' }} data-label="Reference">Carried over from before this date range</td>
                    <td style={{ ...S.tdR, whiteSpace: 'nowrap', color: '#64748b' }} data-label="Change">—</td>
                    <td style={{ ...S.tdR, whiteSpace: 'nowrap', fontWeight: 700 }} data-label="Balance">{fmtL(data.opening_before)}</td>
                    <td style={S.td} data-label="Attendant">—</td>
                    <td style={S.td} data-label="Nozzle">—</td>
                  </tr>
                )}
                {displayRows.map((r, idx) => {
                  const t = TYPE_COLORS[r.type] || TYPE_COLORS.adjustment;
                  const positive = Number(r.litres) >= 0;
                  const isDip = r.type === 'dip_adjustment';
                  // Pull measured/book figures out of the auto-generated note so
                  // the variance reads as a proper figure, not buried in prose.
                  const dipParts = isDip ? parseDipNote(r.notes) : null;
                  const referenceCell = isDip && dipParts ? (
                    <div style={{ fontSize: 12, lineHeight: 1.4 }}>
                      <div><strong>Variance:</strong> <span style={{ color: positive ? '#1e40af' : '#9a3412', fontWeight: 700 }}>{fmtSignedL(r.litres, 2)}</span></div>
                      <div style={{ color: '#475569' }}>
                        Measured <strong>{fmtL(dipParts.measured)}</strong> vs Book <strong>{fmtL(dipParts.book)}</strong>
                        {dipParts.tankCount > 1 && <span style={{ color: '#64748b' }}> ({dipParts.tankCount} tanks combined)</span>}
                        {dipParts.when ? ` · ${dipParts.when}` : ''}
                      </div>
                    </div>
                  ) : (r.reference || r.notes || '—');
                  return (
                    <tr key={r.id ?? `agg-${idx}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ ...S.td, whiteSpace: 'nowrap' }} data-label="Date">{fmtDate(r.movement_date)}</td>
                      {data.tank?.group_code && <td style={{ ...S.td, whiteSpace: 'nowrap', color: '#64748b', fontSize: 12 }} data-label="Tank">{r.tank_code || '—'}</td>}
                      <td style={S.td} data-label="Type">
                        <span style={{ fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 10, background: t.bg, color: t.fg, letterSpacing: '0.5px', whiteSpace: 'nowrap' }}>{t.label}</span>
                        {isDip && (
                          <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 10, background: positive ? '#eff6ff' : '#fff7ed', color: positive ? '#1e40af' : '#9a3412', letterSpacing: '0.5px', whiteSpace: 'nowrap' }}>
                            {positive ? 'OVER' : 'SHORT'} {fmtSignedL(r.litres, 2)}
                          </span>
                        )}
                      </td>
                      <td style={{ ...S.td, fontSize: 12, color: '#475569' }} data-label="Reference">{referenceCell}</td>
                      <td style={{ ...S.tdR, whiteSpace: 'nowrap', color: positive ? '#15803d' : '#dc2626', fontWeight: 600 }} data-label="Change">
                        {positive ? '+' : ''}{fmtL(r.litres)}
                      </td>
                      <td style={{ ...S.tdR, whiteSpace: 'nowrap', fontWeight: 700 }} data-label="Balance">{fmtL(r.balance_after)}</td>
                      <td style={{ ...S.td, whiteSpace: 'nowrap', color: '#334155', fontSize: 12 }} data-label="Attendant">{r.attendant_name || r.created_by_name || '—'}</td>
                      <td style={{ ...S.td, whiteSpace: 'nowrap', color: '#334155', fontSize: 12 }} data-label="Nozzle">{r.nozzle_number || '—'}</td>
                    </tr>
                  );
                })}
                {displayRows.length === 0 && Number(data.opening_before) === 0 && (
                  <tr><td colSpan={data.tank?.group_code ? 8 : 7} style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>No movements in this date range.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {!data && !loading && <div style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>Pick a tank to view its ledger.</div>}
    </>
  );
  return embedded ? body : <div style={S.page} className="k-page">{body}</div>;
}

// The backend writes dip-adjustment notes like:
//   "Dip adjustment 2026-12-17: measured 41500 vs book 40000"
// or "DAY shift approval 2026-12-17: measured 41500 vs book 40000".
// For a plumbed group the displayRows aggregator joins each member
// tank's note with " · ", so the string carries MULTIPLE pairs — one
// per tank. Sum them so the figure shown lines up with the aggregated
// variance (+200 L on the group row = measured total − book total).
// Pull measured + book out so the ledger shows them as proper figures.
function parseDipNote(note) {
  if (!note) return null;
  const re = /measured\s+([0-9]+(?:\.[0-9]+)?)\s+vs\s+book\s+([0-9]+(?:\.[0-9]+)?)/gi;
  let measured = 0, book = 0, hits = 0, m;
  while ((m = re.exec(String(note))) !== null) {
    measured += Number(m[1]);
    book += Number(m[2]);
    hits += 1;
  }
  if (!hits) return null;
  const whenMatch = /^(.*?)(?:\s*:\s*)/.exec(String(note));
  return {
    measured: Number(measured.toFixed(4)),
    book: Number(book.toFixed(4)),
    when: whenMatch ? whenMatch[1].trim() : '',
    tankCount: hits,
  };
}

function KeyStat({ label, value, highlight }) {
  return (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: '12px 14px' }}>
      <div style={{ fontSize: 11, fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 800, color: highlight ? '#0e7490' : '#0f172a', marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
    </div>
  );
}
