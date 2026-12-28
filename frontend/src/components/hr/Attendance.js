// Attendance: click Everyone present, untick who is not here; then the whole month.
// Pump shifts, cash reports and leave fill in by themselves; HR marks the
// rest and may correct any day until the month goes to HQ. Pass data (and no
// onMark) to show it read-only, as HQ does.
import React, { useEffect, useState } from 'react';
import { FiPrinter, FiCheckCircle } from 'react-icons/fi';
import { ATTENDANCE, attendanceHtml, dayLabel } from '../../ux/hrModel';
import PrintPreview from './PrintPreview';

const CODES = Object.keys(ATTENDANCE);
const NEEDS = { none: 'Not marked yet', future: 'Not marked yet', 'not-employed': 'Not employed on this day' };
const say = (c) => (c.code ? ATTENDANCE[c.code]?.label : NEEDS[c.source]) + (c.text ? `. ${c.text}` : '');

export default function Attendance({ data, business, onMark, saving }) {
  const last = data.days[data.days.length - 1];
  const [day, setDay] = useState(data.today < last ? data.today : last);
  const [print, setPrint] = useState(false);
  const [noting, setNoting] = useState(null);           // { id, text } while a note is typed
  useEffect(() => setNoting(null), [day]);
  useEffect(() => { setDay((d) => (data.days.includes(d) ? d : data.today < last && data.days.includes(data.today) ? data.today : last)); }, [data.days, data.today, last]);
  const editable = !!onMark && !data.locked;
  const i = data.days.indexOf(day);
  const cellOf = (r) => r.cells[i] || { code: '', source: 'none' };
  const open = data.rows.filter((r) => ['none', 'future'].includes(cellOf(r).source));
  const started = data.days[0] <= data.today;
  const lastDay = data.today < last ? data.today : last;
  const step = (n) => { const d = data.days[i + n]; if (d && d <= lastDay) setDay(d); };
  const count = (k) => data.rows.filter((r) => cellOf(r).code === k).length;
  const summary = [...CODES.filter((k) => count(k)).map((k) => `${count(k)} ${ATTENDANCE[k].label.toLowerCase()}`), ...(open.length ? [`${open.length} not marked`] : [])].join(' · ');
  // The next day (after this one, then from the start) that somebody still needs marking on.
  const gap = (d, j) => d <= lastDay && d !== day && data.rows.some((r) => r.cells[j]?.source === 'none');
  const gaps = data.days.filter(gap);
  const nextGap = gaps.find((d) => d > day) || gaps[0];
  const markRest = (status) => onMark(day, open.map((r) => ({ staff_sync_id: r.staff_sync_id, status })));
  const saveNote = (r, c) => { onMark(day, [{ staff_sync_id: r.staff_sync_id, status: c.code, note: noting.text }]); setNoting(null); };

  return (
    <>
      {data.locked && onMark && <p className="k-hr-note">{data.locked}</p>}
      {onMark && started && (
        <section className="k-hr-card" aria-label="Daily register">
          <div className="k-hr-bar">
            <div className="k-hr-month"><h3>Daily register</h3>
              <button type="button" className="btn" aria-label="Day before" disabled={i <= 0} onClick={() => step(-1)}>‹</button>
              <input type="date" value={day} min={data.days[0]} max={data.today < last ? data.today : last} aria-label="Day"
                onChange={(e) => data.days.includes(e.target.value) && setDay(e.target.value)} />
              <button type="button" className="btn" aria-label="Day after" disabled={day >= lastDay} onClick={() => step(1)}>›</button></div>
            {editable && open.length > 0 && <button type="button" className="btn btn-primary k-tick-all" disabled={saving} onClick={() => markRest('P')}><FiCheckCircle /> Everyone present</button>}
            {editable && open.length === 0 && nextGap && <button type="button" className="btn" onClick={() => setDay(nextGap)}>Next day to mark: {dayLabel(nextGap)}</button>}
          </div>
          <p className="k-sup-sub" role="status">{open.length === data.rows.length && editable ? 'Click Everyone present, then untick anyone who is not here.' : `${dayLabel(day)}: ${summary}`}</p>
          <div className="k-tick-list">
            {data.rows.map((r) => {
              const c = cellOf(r), here = c.code === 'P', off = !editable || saving || c.source === 'not-employed';
              const set = (status) => onMark(day, [{ staff_sync_id: r.staff_sync_id, status }]);
              const known = c.code && !here;
              return (
                <div key={r.staff_sync_id} className={`k-tick${here ? ' is-here' : ''}${known ? ' is-away' : ''}`}>
                  <label><input type="checkbox" checked={here} disabled={off} onChange={() => set(here ? 'A' : 'P')} />
                    <span><b>{r.name}</b><small>{here ? 'Present' : c.code ? (c.note || r.job_title || '') : NEEDS[c.source]}</small></span></label>
                  {!here && c.source !== 'not-employed' && (
                    <select value={c.code || ''} disabled={off} aria-label={`Why ${r.name} is not present`} onChange={(e) => e.target.value && set(e.target.value)}>
                      {!c.code && <option value="">Not marked</option>}
                      {['A', 'S', 'L', 'O', 'H'].map((k) => <option key={k} value={k}>{ATTENDANCE[k].label}</option>)}
                    </select>)}
                  {known && c.source === 'hand' && editable && noting?.id !== r.staff_sync_id && <button type="button" className="k-hr-link" disabled={saving} onClick={() => setNoting({ id: r.staff_sync_id, text: c.note || '' })}>{c.note ? 'Edit note' : 'Add note'}</button>}
                  {noting?.id === r.staff_sync_id && known && editable && (
                    <form className="k-hr-note-form" onSubmit={(e) => { e.preventDefault(); saveNote(r, c); }}>
                      <input autoFocus maxLength={120} value={noting.text} aria-label={`Note for ${r.name}`} placeholder="Reason, e.g. called in sick" onChange={(e) => setNoting({ ...noting, text: e.target.value })} />
                      <button type="submit" className="btn btn-primary" disabled={saving}>Save</button>
                      <button type="button" className="btn" onClick={() => setNoting(null)}>Cancel</button>
                    </form>)}
                </div>);
            })}
          </div>
        </section>
      )}
      <section className="k-hr-card" aria-label="Whole month">
        <div className="k-hr-bar">
          <h3>Whole month</h3>
          <div className="k-hr-legend">
            {CODES.map((k) => <span key={k}><i style={{ background: ATTENDANCE[k].bg, color: ATTENDANCE[k].fg }}>{k}</i>{ATTENDANCE[k].label}</span>)}
            <span><i className="is-open">?</i>Not marked</span>
            <button type="button" className="btn" onClick={() => setPrint(true)}><FiPrinter /> View register</button>
          </div>
        </div>
        <div className="table-container">
          <table className="k-hr-grid-month">
            <thead><tr><th>Employee</th>{data.days.map((d) => <th key={d} className={d === day && onMark ? 'on' : undefined}>{Number(d.slice(8))}</th>)}<th>Worked</th><th>Absent</th><th>Leave</th></tr></thead>
            <tbody>{data.rows.map((r) => (
              <tr key={r.staff_sync_id}><th scope="row">{r.name}</th>
                {r.cells.map((c) => {
                  const s = ATTENDANCE[c.code];
                  const mark = c.code || (c.source === 'none' ? '?' : '');
                  const label = `${r.name}, ${dayLabel(c.date)}: ${say(c)}`;
                  const style = s ? { background: s.bg, color: s.fg } : undefined;
                  return <td key={c.date}>{onMark && c.date <= data.today
                    ? <button type="button" className={mark === '?' ? 'is-open' : undefined} style={style} title={label} aria-label={label} onClick={() => setDay(c.date)}>{mark}</button>
                    : <span className={mark === '?' ? 'is-open' : undefined} style={style} title={label}>{mark}</span>}</td>;
                })}
                <td><b>{r.totals.worked}</b></td><td className={r.totals.absent > 0 ? 'k-hr-neg' : undefined}><b>{r.totals.absent}</b></td><td><b>{r.totals.leave}</b></td></tr>
            ))}</tbody>
          </table>
        </div>
        {onMark && <p className="k-sup-sub">Click any day to open it in the daily register above. These totals go straight onto the payroll.</p>}
      </section>
      {print && <PrintPreview title="Attendance register" html={attendanceHtml(data, { business })} onClose={() => setPrint(false)} />}
    </>
  );
}
