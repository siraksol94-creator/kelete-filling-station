// 2026-12-16 — an attendant opens at 17:00 and closes at 09:00 the next
// morning. Decision: money is reconciled once (one set of meter readings);
// the shift counts as 2 shifts for the attendant, lists the periods it ran
// into, holds up their sign-off while still open, and the screen warns once
// it is 30 minutes past the end of its own period.
// All times below are Zambian (UTC+2); the database stores UTC.
const { setupEnv } = require('./helpers/harness');
setupEnv();

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app');
const { seedStaff, seedFuel } = require('./helpers/fixtures');
const span = require('../services/shiftSpan');

// '2026-12-16 17:00' station time → UTC Date
const at = (local) => new Date(`${local.replace(' ', 'T')}:00+02:00`);
const sql = (local) => at(local).toISOString().replace('T', ' ').slice(0, 19);

test('17:00 → 09:00 the next morning counts as 2 shifts', () => {
  const d = span.describe({ opened_at: sql('2026-12-16 17:00'), closed_at: sql('2026-12-17 09:00'), status: 'Closed', shift_type: 'DAY', shift_date: '2026-12-16' });
  assert.equal(d.hours_on_duty, 16);
  assert.equal(d.shifts_covered, 2);
  assert.deepEqual(d.runs_into, [{ date: '2026-12-16', type: 'NIGHT' }, { date: '2026-12-17', type: 'DAY' }]);
  assert.equal(d.overdue, false, 'a closed shift is never overdue');
});

test('how many shifts a length counts as', () => {
  assert.equal(span.shiftsForMinutes(0), 1);
  assert.equal(span.shiftsForMinutes(8 * 60), 1);
  assert.equal(span.shiftsForMinutes(12 * 60 + 40), 1, 'closed 40 minutes late is still one shift');
  assert.equal(span.shiftsForMinutes(13 * 60), 1, 'an hour of handover grace');
  assert.equal(span.shiftsForMinutes(13 * 60 + 1), 2);
  assert.equal(span.shiftsForMinutes(16 * 60), 2);
  assert.equal(span.shiftsForMinutes(24 * 60), 2);
  assert.equal(span.shiftsForMinutes(25 * 60 + 1), 3);
});

test('a normal DAY and NIGHT shift are 1 shift and run into nothing', () => {
  const day = span.describe({ opened_at: sql('2026-12-16 06:05'), closed_at: sql('2026-12-16 18:20'), status: 'Closed', shift_type: 'DAY', shift_date: '2026-12-16' });
  assert.equal(day.shifts_covered, 1);
  assert.deepEqual(day.runs_into, []);
  const night = span.describe({ opened_at: sql('2026-12-16 18:00'), closed_at: sql('2026-12-17 06:15'), status: 'Closed', shift_type: 'NIGHT', shift_date: '2026-12-16' });
  assert.equal(night.shifts_covered, 1);
  assert.deepEqual(night.runs_into, []);
});

test('the period a moment falls in, on Zambian time', () => {
  assert.deepEqual(span.periodAt(at('2026-12-17 03:00')), { date: '2026-12-16', type: 'NIGHT' });
  assert.deepEqual(span.periodAt(at('2026-12-17 06:00')), { date: '2026-12-17', type: 'DAY' });
  assert.deepEqual(span.periodAt(at('2026-12-17 17:59')), { date: '2026-12-17', type: 'DAY' });
  assert.deepEqual(span.periodAt(at('2026-12-17 18:00')), { date: '2026-12-17', type: 'NIGHT' });
  // 01:30 on the 17th is 23:30 UTC on the 16th: still the 16th's NIGHT
  assert.deepEqual(span.periodAt(at('2026-12-17 01:30')), { date: '2026-12-16', type: 'NIGHT' });
});

test('an open shift is overdue 30 minutes after its own period ends', () => {
  const s = { opened_at: sql('2026-12-16 17:00'), status: 'Open', shift_type: 'DAY', shift_date: '2026-12-16' };
  assert.equal(span.describe(s, at('2026-12-16 18:20')).overdue, false, '20 minutes over: grace');
  const d = span.describe(s, at('2026-12-16 18:45'));
  assert.equal(d.overdue, true);
  assert.equal(d.overdue_minutes, 45);
  assert.equal(d.period_end, sql('2026-12-16 18:00'));
  const night = { opened_at: sql('2026-12-16 18:00'), status: 'Open', shift_type: 'NIGHT', shift_date: '2026-12-16' };
  assert.equal(span.describe(night, at('2026-12-17 05:59')).overdue, false);
  assert.equal(span.describe(night, at('2026-12-17 06:31')).overdue, true);
  assert.equal(span.describe(night, at('2026-12-17 06:31')).period_end, sql('2026-12-17 06:00'));
});

// ── through the API ─────────────────────────────────────────────────────────
let app, staff, fuel;
const T = () => staff.tokens.owner;
const ok = (r, what) => { assert.ok(r.status < 300, `${what}: ${r.status} ${r.text}`); return r.body; };
before(async () => { app = await startApp(); staff = await seedStaff(app); fuel = await seedFuel(app, T()); });
after(async () => { await app.close(); });

const place = (id, opened, closed, type, date, status) => app.db.prepare(
  'UPDATE attendant_shifts SET opened_at = ?, closed_at = ?, shift_type = ?, shift_date = ?, status = ? WHERE id = ?'
).run(sql(opened), closed ? sql(closed) : null, type, date, status, id);

test('the shift list and detail say how long it ran and how many shifts it was', async () => {
  const sh = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att1.id, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' } }), 'open');
  place(sh.id, '2026-12-01 17:00', '2026-12-02 09:00', 'DAY', '2026-12-01', 'Closed');
  const list = ok(await app.request('GET', '/api/attendant-shifts?from=2026-12-01&to=2026-12-01', { token: T() }), 'list');
  const row = list.find((s) => s.id === sh.id);
  assert.equal(row.shifts_covered, 2);
  assert.equal(row.hours_on_duty, 16);
  const detail = ok(await app.request('GET', `/api/attendant-shifts/${sh.id}`, { token: T() }), 'detail');
  assert.equal(detail.shifts_covered, 2);
  assert.deepEqual(detail.runs_into.map((p) => p.type), ['NIGHT', 'DAY']);
  const roll = ok(await app.request('GET', '/api/attendant-shifts/daily-rollup?date=2026-12-01', { token: T() }), 'rollup');
  assert.equal(roll.find((s) => s.id === sh.id).shifts_covered, 2, 'the Fuel Cash Report sees it too');
});

test('shifts worked per attendant counts the overnight shift as 2', async () => {
  const sh = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att1.id, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' } }), 'open');
  place(sh.id, '2026-12-03 06:00', '2026-12-03 18:00', 'DAY', '2026-12-03', 'Closed');
  const r = ok(await app.request('GET', '/api/attendant-shifts/shifts-worked?from=2026-12-01&to=2026-12-03', { token: T() }), 'worked');
  const a = r.attendants.find((x) => x.attendant_user_id === staff.users.att1.id);
  assert.equal(a.shifts, 2, 'two shift records');
  assert.equal(a.shifts_worked, 3, '17:00 → 09:00 counts 2, plus one normal DAY');
  assert.equal(a.overnight, 1);
  assert.equal(a.hours_on_duty, 28);
});

test('a still-open 17:00 shift stops the NIGHT shift being signed off, until it is closed', async () => {
  // A NIGHT shift that is already closed, so there is something to approve.
  const night = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att2.id, nozzle_ids: [fuel.n2.id], shift_type: 'NIGHT' } }), 'open night');
  place(night.id, '2026-12-05 18:00', '2026-12-06 06:00', 'NIGHT', '2026-12-05', 'Closed');
  // The overnight one: opened 17:00 as DAY and still open.
  const late = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att1.id, nozzle_ids: [fuel.n1.id], shift_type: 'DAY' } }), 'open late');
  place(late.id, '2026-12-05 17:00', null, 'DAY', '2026-12-05', 'Open');
  const held = await app.request('POST', '/api/fuel-shift-approvals/2026-12-05/NIGHT/approve', { token: T(), body: {} });
  assert.equal(held.status >= 400, true, held.text);
  assert.match(held.body.error, new RegExp(`Shift #${late.id}.*still open into this NIGHT shift`));
  const listed = ok(await app.request('GET', '/api/attendant-shifts?status=Open', { token: T() }), 'open list');
  assert.equal(listed.find((s) => s.id === late.id).overdue, true, 'the screen warns about it');
  // Closed: the NIGHT can be approved, and its money stays on the DAY it was opened in.
  place(late.id, '2026-12-05 17:00', '2026-12-06 09:00', 'DAY', '2026-12-05', 'Closed');
  ok(await app.request('POST', '/api/fuel-shift-approvals/2026-12-05/NIGHT/approve', { token: T(), body: {} }), 'approve NIGHT');
  const dayRoll = ok(await app.request('GET', '/api/attendant-shifts/daily-rollup?date=2026-12-05', { token: T() }), 'rollup');
  const lateRow = dayRoll.find((s) => s.id === late.id);
  assert.equal(lateRow.shift_type, 'DAY', 'filed once, under the DAY it was opened in');
  assert.equal(lateRow.shifts_covered, 2);
});

test('the cash lock follows the shift\'s trading day, not the UTC date', async () => {
  // Opened 01:00 on the 8th (23:00 UTC on the 7th): trading day the 8th.
  const sh = ok(await app.request('POST', '/api/attendant-shifts/open', { token: T(), body: { attendant_user_id: staff.users.att2.id, nozzle_ids: [fuel.n2.id], shift_type: 'NIGHT' } }), 'open');
  place(sh.id, '2026-12-08 01:00', '2026-12-08 06:00', 'NIGHT', '2026-12-08', 'Closed');
  app.db.prepare("INSERT INTO fuel_shift_approvals (approval_date, shift_type, shift_id, approved_by) VALUES ('2026-12-08', 'NIGHT', ?, ?)").run(sh.id, staff.users.owner?.id || 1);
  const r = await app.request('POST', `/api/attendant-shifts/${sh.id}/finalize`, { token: T(), body: { payment_cash: 0 } });
  assert.equal(r.status >= 400, true, 'the approved 8th locks it (the old code looked at the 7th)');
  assert.match(r.body.error, /approved/);
});
