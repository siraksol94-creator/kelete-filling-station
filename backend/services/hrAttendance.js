// HR attendance (decision 2026-12-28) — who worked, day by day, for a month.
//
// Most days fill themselves in from work the system already records:
//   • a pump attendant who worked a shift that day    → Present
//   • a cashier with a cash report of their own       → Present
//   • leave recorded on the Leave tab                 → Leave / Sick
// Branch HR marks everyone else (guards, cleaners) and can correct any day.
// A hand mark always wins. A day with nothing found is "not marked": nobody
// is called absent unless a person says so.
//
// Pay is not touched here. Absence only comes off pay when branch HR or HQ
// approves an amount (services/hrPayroll.js, ABSENCE_KIND).
const businessTime = require('../config/businessTime');
const span = require('./shiftSpan');

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const hasTable = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t);

// Present, Half day, Absent, Leave, Sick, Off day.
const STATUSES = ['P', 'H', 'A', 'L', 'S', 'O'];

// 'YYYY-MM-DD HH:MM:SS' UTC → 'HH:MM' on station time, 24-hour clock.
function clock(utc) {
  const d = span.parseUtc(utc);
  return d ? new Date(d.getTime() + businessTime.offsetMinutes() * 60000).toISOString().slice(11, 16) : null;
}

function daysOf(period) {
  const [y, m] = period.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${period}-${String(i + 1).padStart(2, '0')}`);
}

function monthAttendance(db, period, staff) {
  const days = daysOf(period);
  const from = days[0], to = days[days.length - 1];
  const today = businessTime.businessDate();
  const key = (who, date) => `${who}|${date}`;

  const found = new Map();        // user sync_id | date → { shifts, text }
  const see = (user, date, shifts, text) => {
    if (!user) return;
    const k = key(user, date);
    const e = found.get(k) || { shifts: 0, text: [] };
    e.shifts += shifts; e.text.push(text);
    found.set(k, e);
  };
  if (hasTable(db, 'attendant_shifts')) {
    const rows = db.prepare(`SELECT s.*, ${businessTime.shiftDateSql('s')} AS on_date, u.sync_id AS user_sync_id
        FROM attendant_shifts s JOIN users u ON u.id = s.attendant_user_id
       WHERE COALESCE(s.status, '') NOT IN ('Deleted', 'Void') AND ${businessTime.shiftDateSql('s')} BETWEEN ? AND ?
       ORDER BY s.opened_at`).all(from, to);
    for (const s of rows) {
      see(s.user_sync_id, s.on_date, span.describe(s).shifts_covered,
        `Pump shift opened ${clock(s.opened_at) || '?'}${s.closed_at ? `, closed ${clock(s.closed_at)}` : ', still open'}`);
    }
  }
  if (hasTable(db, 'cash_reports')) {
    const rows = db.prepare(`SELECT cr.date, u.sync_id AS user_sync_id FROM cash_reports cr JOIN users u ON u.id = cr.cashier_id
      WHERE cr.deleted_at IS NULL AND cr.date BETWEEN ? AND ?`).all(from, to);
    for (const r of rows) if (!found.has(key(r.user_sync_id, r.date))) see(r.user_sync_id, r.date, 1, 'Cash report');
  }

  const leave = db.prepare(`SELECT * FROM hr_leave WHERE deleted_at IS NULL AND from_date <= ? AND to_date >= ?`).all(to, from);
  const marks = new Map();        // the newest mark wins (two PCs may both have marked a day)
  if (hasTable(db, 'hr_attendance')) {
    for (const m of db.prepare(`SELECT * FROM hr_attendance WHERE deleted_at IS NULL AND date BETWEEN ? AND ? ORDER BY updated_at, id`).all(from, to)) {
      marks.set(key(m.staff_sync_id, m.date), m);
    }
  }

  const rows = staff.map((s) => {
    const totals = { worked: 0, shifts: 0, absent: 0, leave: 0, unpaid: 0, sick: 0, off: 0, unmarked: 0 };
    const cells = days.map((date) => {
      if ((s.start_date && date < s.start_date) || (s.end_date && date > s.end_date)) return { date, code: '', source: 'not-employed' };
      const auto = s.user_sync_id ? found.get(key(s.user_sync_id, date)) : null;
      const mark = marks.get(key(s.sync_id, date));
      const off = leave.find((l) => l.staff_sync_id === s.sync_id && l.from_date <= date && l.to_date >= date);
      let c;
      if (mark) c = { date, code: mark.status, source: 'hand', text: `Marked by ${mark.marked_by || 'HR'}${mark.note ? `: ${mark.note}` : ''}`, note: mark.note || '', found: auto ? auto.text.join('; ') : null };
      else if (auto) c = { date, code: 'P', source: 'auto', text: auto.text.join('; ') };
      else if (off) c = { date, code: off.kind === 'Sick' ? 'S' : 'L', source: 'leave', text: `${off.kind} leave`, unpaid: off.kind === 'Unpaid' };
      else c = { date, code: '', source: date > today ? 'future' : 'none' };

      if (c.code === 'P') { totals.worked += 1; totals.shifts += auto ? auto.shifts : 1; }
      else if (c.code === 'H') { totals.worked += 0.5; totals.absent += 0.5; totals.shifts += auto ? auto.shifts : 1; }
      else if (c.code === 'A') totals.absent += 1;
      else if (c.code === 'L') { totals.leave += 1; if (c.unpaid) totals.unpaid += 1; }
      else if (c.code === 'S') { totals.leave += 1; totals.sick += 1; }
      else if (c.code === 'O') totals.off += 1;
      else if (c.source === 'none') totals.unmarked += 1;
      return c;
    });
    totals.worked = r2(totals.worked); totals.absent = r2(totals.absent);
    return { staff_sync_id: s.sync_id, name: s.name, job_title: s.job_title, has_login: !!s.user_sync_id, cells, totals };
  });
  return { period, days, today, rows };
}

// The people a month's register lists: employed for at least part of it.
function staffForMonth(db, period) {
  const days = daysOf(period);
  return db.prepare(`SELECT * FROM hr_staff WHERE deleted_at IS NULL
      AND (status = 'Active' OR (end_date IS NOT NULL AND end_date >= ?))
      AND (start_date IS NULL OR start_date <= ?) ORDER BY name`).all(days[0], days[days.length - 1]);
}

module.exports = { STATUSES, monthAttendance, staffForMonth, daysOf };
