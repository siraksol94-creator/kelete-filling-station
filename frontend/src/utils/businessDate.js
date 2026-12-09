// The station's business date (Zambia, UTC+2, no daylight saving).
// new Date().toISOString().slice(0, 10) gives the UTC date, which is still
// "yesterday" between 00:00 and 02:00 in Lusaka. A fixed offset (not the
// browser's own time zone) so an HQ user abroad sees the same trading day.
// Keep in step with backend/config/businessTime.js.
export const BUSINESS_UTC_OFFSET_MINUTES = 120;

export const businessToday = (at = new Date()) =>
  new Date(at.getTime() + BUSINESS_UTC_OFFSET_MINUTES * 60000).toISOString().slice(0, 10);

// 2026-12-09 — a time the server saved in UTC ("2026-12-09 04:02:23", SQLite
// datetime('now')) as the station's own clock: { day: '2026-12-09', hm: '06:02' }.
// Shift open / close times were shown as stored, two hours early.
export const stationTime = (stamp) => {
  const t = String(stamp || '').trim();
  if (!t) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return { day: t.slice(0, 10), hm: t.slice(11, 16) };
  const s = new Date(d.getTime() + BUSINESS_UTC_OFFSET_MINUTES * 60000).toISOString();
  return { day: s.slice(0, 10), hm: s.slice(11, 16) };
};
