// 2026-12-16 — screens show Zambian time (UTC+2) whatever zone the device is
// set to, and server timestamps (UTC, no zone mark) are read as UTC.
// Run under different TZ values: TZ=America/New_York node scripts/test-ux.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installZambiaTime, serverDate, stationClock, fmtServerTime, stationFirstOfMonth, zambiaZone } from '../../src/utils/zambiaTime';

test('a server timestamp is UTC: 15:10 UTC is 17:10 in Zambia', () => {
  const d = serverDate('2026-12-16 15:10:11');
  assert.equal(d.toISOString(), '2026-12-16T15:10:11.000Z');
  assert.equal(serverDate('2026-12-16T15:10:11').toISOString(), '2026-12-16T15:10:11.000Z');
  assert.equal(serverDate('2026-12-16T15:10:11.371Z').toISOString(), '2026-12-16T15:10:11.371Z');
  assert.equal(serverDate('2026-12-16T17:10:11+02:00').toISOString(), '2026-12-16T15:10:11.000Z');
  assert.deepEqual(stationClock(serverDate('2026-12-16 15:10:11')), { day: '2026-12-16', hour: 17, minute: 10, hm: '17:10' });
});

test('late-night UTC times land on the next Zambian day', () => {
  assert.deepEqual(stationClock('2026-12-16 23:30:00'), { day: '2026-12-17', hour: 1, minute: 30, hm: '01:30' });
});

test('empty and invalid stamps', () => {
  assert.equal(serverDate(''), null);
  assert.equal(serverDate(null), null);
  assert.equal(serverDate('not a date'), null);
  assert.equal(fmtServerTime(null), '—');
});

test('a bare calendar day stays that day', () => {
  assert.equal(stationClock(serverDate('2026-12-16')).day, '2026-12-16');
});

test('after install, toLocale* and Intl.DateTimeFormat default to Zambian time', () => {
  installZambiaTime();
  const d = new Date('2026-12-16T15:10:00Z');
  assert.match(d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }), /^17:10$/);
  assert.match(d.toLocaleString('en-GB', { hour12: false }), /16\/12\/2026, 17:10:00/);
  assert.equal(new Date('2026-12-16T23:30:00Z').toLocaleDateString('en-GB'), '17/12/2026');
  assert.equal(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }).format(d), '17:10');
  assert.equal(Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false }).format(d), '17', 'works without new');
  assert.equal(new Intl.DateTimeFormat('en-GB').resolvedOptions().timeZone, zambiaZone());
  assert.ok(new Intl.DateTimeFormat('en-GB') instanceof Intl.DateTimeFormat);
  assert.deepEqual(Intl.DateTimeFormat.supportedLocalesOf(['en-GB']), ['en-GB']);
});

test('an explicit timeZone is kept (calendar days formatted as UTC)', () => {
  installZambiaTime();
  const d = new Date('2026-12-16T23:30:00Z');
  assert.equal(d.toLocaleDateString('en-GB', { timeZone: 'UTC' }), '16/12/2026');
});

test('installing twice does not wrap twice', () => {
  installZambiaTime();
  const f = Date.prototype.toLocaleString;
  installZambiaTime();
  assert.equal(Date.prototype.toLocaleString, f);
});

test('numbers are untouched', () => {
  installZambiaTime();
  assert.equal((1234.5).toLocaleString('en-US'), '1,234.5');
});

test('formatting a server time and the first of the month', () => {
  assert.equal(fmtServerTime('2026-12-16 15:10:11'), '16/12/2026, 17:10');
  assert.equal(stationFirstOfMonth(new Date('2026-11-30T23:00:00Z')), '2026-12-01', '01:00 on 1 Dec in Zambia');
});

test('24-hour clock everywhere: 13:00 and 19:00, never AM/PM (2026-12-17)', () => {
  installZambiaTime();
  const opts = { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
  // The Sales Report's own format, in en-US (which used to print AM/PM).
  assert.equal(new Date('2026-12-17T10:00:00Z').toLocaleString('en-US', opts), 'Dec 17, 2026, 12:00', 'noon');
  assert.equal(new Date('2026-12-17T11:00:00Z').toLocaleString('en-US', opts), 'Dec 17, 2026, 13:00');
  assert.equal(new Date('2026-12-17T17:00:00Z').toLocaleString('en-US', opts), 'Dec 17, 2026, 19:00');
  assert.equal(new Date('2026-12-16T22:05:00Z').toLocaleString('en-US', opts), 'Dec 17, 2026, 00:05', 'midnight is 00, not 24 or 12 AM');
  assert.equal(new Date('2026-12-16T22:05:00Z').toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }), '00:05', 'hour12:false never gives 24:05');
  assert.equal(new Date('2026-12-17T17:00:00Z').toLocaleTimeString('en-US'), '19:00:00');
  assert.equal(new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(new Date('2026-12-17T11:30:00Z')), '13:30');
  assert.doesNotMatch(new Date('2026-12-17T17:00:00Z').toLocaleString('en-US'), /AM|PM/);
  assert.match(new Date('2026-12-17T17:00:00Z').toLocaleTimeString('en-US', { hour: 'numeric', hour12: true }), /PM/, 'code that asks for AM/PM still gets it');
});
