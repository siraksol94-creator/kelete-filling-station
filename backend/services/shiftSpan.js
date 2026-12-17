// 2026-12-16 — shifts that run past their own period (overnight shifts).
//
// The station works two periods a day, on Zambian time:
//   DAY   06:00 → 18:00
//   NIGHT 18:00 → 06:00 the next morning
// An attendant who opens at 17:00 and closes at 09:00 the next morning has
// worked through the end of DAY, the whole NIGHT and into the next DAY.
//
// Decision (2026-12-16, Kelete): the money is still reconciled ONCE, from one
// set of meter readings (there are no readings taken at 18:00 to split it by).
// The shift stays filed under the day and period it was opened in. But:
//   • it counts as more than one shift for the attendant: one shift for every
//     12 hours on duty, after an hour of handover grace (17:00 → 09:00 is 16 h
//     = 2 shifts; a 12 h shift closed 40 minutes late is still 1);
//   • every period it runs into is listed, and a period cannot be signed off
//     while a shift running into it is still open;
//   • once a shift is 30 minutes past the end of its own period, the screen
//     warns the supervisor to close it and open a new one.
const businessTime = require('../config/businessTime');

const PERIOD_HOURS = 12;
const DAY_START_HOUR = 6;      // DAY 06:00–18:00, NIGHT 18:00–06:00 (station time)
const NIGHT_START_HOUR = 18;
const COUNT_GRACE_MIN = 60;    // handover time that does not make an extra shift
const OVERDUE_GRACE_MIN = 30;  // past the period end before the screen warns
const RUNS_INTO_MIN = 30;      // time inside another period before it is listed

const MS_MIN = 60000;
const offsetMs = () => businessTime.offsetMinutes() * MS_MIN;

// SQLite 'YYYY-MM-DD HH:MM:SS' (UTC) or ISO → Date.
function parseUtc(ts) {
  if (!ts) return null;
  if (ts instanceof Date) return ts;
  const s = String(ts).trim();
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
const toSql = (d) => d.toISOString().replace('T', ' ').slice(0, 19);

// The UTC instant of station-time `day` (YYYY-MM-DD) at `hour`:00.
function stationInstant(day, hour) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + hour * 3600000 - offsetMs());
}
const stationDay = (d) => new Date(d.getTime() + offsetMs()).toISOString().slice(0, 10);
const stationHour = (d) => new Date(d.getTime() + offsetMs()).getUTCHours();
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// The window of a period: DAY of `day` = day 06:00 → 18:00;
// NIGHT of `day` = day 18:00 → day+1 06:00.
function periodWindow(day, type) {
  return String(type).toUpperCase() === 'NIGHT'
    ? { start: stationInstant(day, NIGHT_START_HOUR), end: stationInstant(addDays(day, 1), DAY_START_HOUR) }
    : { start: stationInstant(day, DAY_START_HOUR), end: stationInstant(day, NIGHT_START_HOUR) };
}

// The period (date + type) a moment falls in. 03:00 on the 17th is the NIGHT
// of the 16th.
function periodAt(at) {
  const day = stationDay(at);
  const h = stationHour(at);
  if (h >= DAY_START_HOUR && h < NIGHT_START_HOUR) return { date: day, type: 'DAY' };
  return h >= NIGHT_START_HOUR ? { date: day, type: 'NIGHT' } : { date: addDays(day, -1), type: 'NIGHT' };
}

// When the shift's own period ends. A shift opened in its period ends with
// it; one opened early (a NIGHT shift opened at 17:30) ends with the period
// it was opened for.
function periodEnd(shift) {
  const opened = parseUtc(shift.opened_at);
  if (!opened) return null;
  const type = String(shift.shift_type || 'DAY').toUpperCase();
  const day = stationDay(opened);
  const h = stationHour(opened);
  if (type === 'NIGHT') {
    return h < DAY_START_HOUR ? stationInstant(day, DAY_START_HOUR) : stationInstant(addDays(day, 1), DAY_START_HOUR);
  }
  // DAY: today's 18:00; a DAY shift opened after 18:00 (late, by hand) runs
  // to the next 18:00.
  return h >= NIGHT_START_HOUR ? stationInstant(addDays(day, 1), NIGHT_START_HOUR) : stationInstant(day, NIGHT_START_HOUR);
}

// How many shifts `minutes` on duty count as.
function shiftsForMinutes(minutes) {
  const m = Math.max(0, Number(minutes) || 0);
  return Math.max(1, Math.ceil((m - COUNT_GRACE_MIN) / (PERIOD_HOURS * 60)));
}

// Every period the shift spent more than RUNS_INTO_MIN in, oldest first.
function periodsCovered(start, end) {
  const out = [];
  if (!start || !end || end <= start) return out;
  let p = periodAt(start);
  for (let guard = 0; guard < 64; guard++) {
    const w = periodWindow(p.date, p.type);
    if (w.start >= end) break;
    const inside = (Math.min(end, w.end) - Math.max(start, w.start)) / MS_MIN;
    if (inside > RUNS_INTO_MIN) out.push({ date: p.date, type: p.type });
    p = p.type === 'DAY' ? { date: p.date, type: 'NIGHT' } : { date: addDays(p.date, 1), type: 'DAY' };
  }
  return out;
}

// Everything the screens need about a shift's length. Open shifts are
// measured up to `now`.
function describe(shift, now = businessTime.now()) {
  const start = parseUtc(shift.opened_at);
  if (!start) return { hours_on_duty: null, shifts_covered: 1, period_end: null, overdue: false, overdue_minutes: 0, runs_into: [] };
  const isOpen = String(shift.status || '') === 'Open';
  const stop = isOpen ? now : (parseUtc(shift.closed_at) || now);
  const minutes = Math.max(0, (stop - start) / MS_MIN);
  const end = periodEnd(shift);
  const pastEnd = end ? (now - end) / MS_MIN : 0;
  const own = { date: shift.shift_date || stationDay(start), type: String(shift.shift_type || 'DAY').toUpperCase() };
  const runsInto = periodsCovered(start, stop).filter((p) => !(p.date === own.date && p.type === own.type));
  return {
    hours_on_duty: Number((minutes / 60).toFixed(2)),
    shifts_covered: shiftsForMinutes(minutes),
    period_end: end ? toSql(end) : null,
    overdue: isOpen && pastEnd > OVERDUE_GRACE_MIN,
    overdue_minutes: isOpen && pastEnd > 0 ? Math.round(pastEnd) : 0,
    runs_into: runsInto,
  };
}

// Open shifts (other than those filed under it) still running into the
// period `date`/`type`: they stop that period being signed off.
function openShiftsRunningInto(db, date, type, now = businessTime.now()) {
  const w = periodWindow(date, type);
  const rows = db.prepare(`
    SELECT s.id, s.opened_at, s.shift_type, s.shift_date, s.status,
           TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS attendant_name
      FROM attendant_shifts s
      LEFT JOIN users u ON u.id = s.attendant_user_id
     WHERE s.status = 'Open' AND s.opened_at < ?
  `).all(toSql(w.end));
  return rows.filter((s) => periodsCovered(parseUtc(s.opened_at), now)
    .some((p) => p.date === date && p.type === String(type).toUpperCase()))
    .filter((s) => !((s.shift_date || stationDay(parseUtc(s.opened_at))) === date && String(s.shift_type || 'DAY').toUpperCase() === String(type).toUpperCase()));
}

// Shifts worked per attendant between two trading days (inclusive), by the
// rule above. → [{ attendant_user_id, attendant_name, shifts, shifts_worked, hours_on_duty, overnight }]
function shiftsWorked(db, from, to, now = businessTime.now()) {
  const rows = db.prepare(`
    SELECT s.id, s.attendant_user_id, s.opened_at, s.closed_at, s.status, s.shift_type, s.shift_date,
           TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS attendant_name
      FROM attendant_shifts s
      LEFT JOIN users u ON u.id = s.attendant_user_id
     WHERE ${businessTime.shiftDateSql('s')} BETWEEN DATE(?) AND DATE(?)
  `).all(from, to);
  const by = new Map();
  for (const s of rows) {
    const d = describe(s, now);
    const k = s.attendant_user_id;
    if (!by.has(k)) by.set(k, { attendant_user_id: k, attendant_name: s.attendant_name || `User #${k}`, shifts: 0, shifts_worked: 0, hours_on_duty: 0, overnight: 0 });
    const a = by.get(k);
    a.shifts += 1;
    a.shifts_worked += d.shifts_covered;
    a.hours_on_duty = Number((a.hours_on_duty + (d.hours_on_duty || 0)).toFixed(2));
    if (d.shifts_covered > 1) a.overnight += 1;
  }
  return [...by.values()].sort((a, b) => a.attendant_name.localeCompare(b.attendant_name));
}

module.exports = {
  PERIOD_HOURS, COUNT_GRACE_MIN, OVERDUE_GRACE_MIN,
  parseUtc, periodWindow, periodAt, periodEnd, shiftsForMinutes, periodsCovered,
  describe, openShiftsRunningInto, shiftsWorked,
};
