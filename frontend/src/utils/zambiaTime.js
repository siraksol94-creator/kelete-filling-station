// 2026-12-16 — every screen and printout shows Zambian time (CAT, UTC+2, no
// daylight saving), whatever time zone the till, laptop or phone is set to.
//
// Two things went wrong before:
//  1. Times were shown in the DEVICE's time zone (toLocaleString() and
//     friends with no timeZone). A till set to UTC, or an HQ laptop abroad,
//     showed other clock times than the station.
//  2. The server saves times in UTC as 'YYYY-MM-DD HH:MM:SS' (SQLite
//     datetime('now')) with no zone mark. new Date() reads that as LOCAL
//     time, so those screens showed the UTC clock: two hours early.
//
// installZambiaTime() (called once in index.js) makes Zambian time the
// default zone for every date-to-text call; serverDate() reads a server
// timestamp as the UTC it is. Code that passes its own timeZone (e.g.
// ux/forecourt.js formats calendar days with timeZone 'UTC') keeps it.
// Keep in step with utils/businessDate.js and backend/config/businessTime.js.

export const ZAMBIA_TIME_ZONE = 'Africa/Lusaka';
// The same clock as a fixed offset, for a browser whose time zone data has
// no Africa/Lusaka (IANA's Etc/GMT-2 means UTC+2).
const FALLBACK_TIME_ZONE = 'Etc/GMT-2';
const OFFSET_MS = 120 * 60000;

function supported(tz) {
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }).format(0); return true; } catch (e) { return false; }
}

let zone = null;
export function zambiaZone() {
  if (!zone) zone = supported(ZAMBIA_TIME_ZONE) ? ZAMBIA_TIME_ZONE : FALLBACK_TIME_ZONE;
  return zone;
}

// 2026-12-17 — times use the 24-hour clock (13:00, 19:00), never AM/PM,
// unless the code asks for hour12: true itself. hourCycle 'h23' (00–23) is
// used rather than hour12: false, which some browsers turn into '24:05' at
// midnight.
function withZone(options) {
  const o = { ...(options && typeof options === 'object' ? options : {}) };
  if (!o.timeZone) o.timeZone = zambiaZone();
  if (o.hour12 === false) { delete o.hour12; o.hourCycle = 'h23'; }
  if (o.hour12 === undefined && !o.hourCycle) o.hourCycle = 'h23';
  return o;
}

let installed = false;
// Make Zambian time the default for Date#toLocaleString / toLocaleDateString /
// toLocaleTimeString and Intl.DateTimeFormat. Safe to call more than once.
export function installZambiaTime(scope = (typeof globalThis !== 'undefined' ? globalThis : window)) {
  if (installed && scope === globalThis) return;
  const D = scope.Date;
  const I = scope.Intl;
  if (!D || !I || !I.DateTimeFormat) return;
  zambiaZone();
  for (const name of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
    const original = D.prototype[name];
    if (original.__zambia) continue;
    const patched = function (locales, options) { return original.call(this, locales, withZone(options)); };
    patched.__zambia = true;
    D.prototype[name] = patched;
  }
  const OriginalDTF = I.DateTimeFormat;
  if (!OriginalDTF.__zambia) {
    const PatchedDTF = function DateTimeFormat(locales, options) {
      return new OriginalDTF(locales, withZone(options));
    };
    PatchedDTF.prototype = OriginalDTF.prototype;
    PatchedDTF.supportedLocalesOf = OriginalDTF.supportedLocalesOf.bind(OriginalDTF);
    PatchedDTF.__zambia = true;
    I.DateTimeFormat = PatchedDTF;
  }
  if (scope === globalThis) installed = true;
}

// A time from the server as a Date. 'YYYY-MM-DD HH:MM:SS' / 'YYYY-MM-DDTHH:MM:SS'
// without a zone are UTC (that is how the server saves them); anything with
// Z or an offset is read as written; a bare 'YYYY-MM-DD' is that calendar
// day (noon UTC, so it shows as that day in Zambia). null when empty/invalid.
export function serverDate(stamp) {
  if (stamp === null || stamp === undefined || stamp === '') return null;
  if (stamp instanceof Date) return Number.isNaN(stamp.getTime()) ? null : stamp;
  if (typeof stamp === 'number') return new Date(stamp);
  const s = String(stamp).trim();
  let d;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) d = new Date(`${s}T12:00:00Z`);
  else if (/[zZ]$|[+-]\d\d:?\d\d$/.test(s)) d = new Date(s);
  else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s)) d = new Date(`${s.replace(' ', 'T')}Z`);
  else d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

// The station's clock for a moment: { day: 'YYYY-MM-DD', hour, minute, hm: 'HH:MM' }.
export function stationClock(at = new Date()) {
  const d = at instanceof Date ? at : serverDate(at);
  if (!d) return null;
  const s = new Date(d.getTime() + OFFSET_MS).toISOString();
  return { day: s.slice(0, 10), hour: Number(s.slice(11, 13)), minute: Number(s.slice(14, 16)), hm: s.slice(11, 16) };
}

// Server timestamp → text in Zambian time ('—' when empty). Options as for
// toLocaleString; default '16/12/2026, 17:05'.
export function fmtServerTime(stamp, options, locale = 'en-GB') {
  const d = serverDate(stamp);
  if (!d) return '—';
  return d.toLocaleString(locale, withZone(options || { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }));
}

// The first day of the current month on the station's calendar.
export function stationFirstOfMonth(at = new Date()) {
  return `${stationClock(at).day.slice(0, 8)}01`;
}
