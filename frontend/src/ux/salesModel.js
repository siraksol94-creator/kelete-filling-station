import { serverDate, stationClock } from '../utils/zambiaTime';
// Sales Report helpers. Pure; the report keeps all of its own totals, rules,
// reversals, credit notes and ZRA handling — these only shape what is shown.

const n = (v) => parseFloat(v || 0) || 0;
const r2 = (v) => Math.round(n(v) * 100) / 100;

// Station (Zambian) hour of a sale. created_at is UTC "YYYY-MM-DD HH:MM:SS"
// (SQLite). 2026-12-16 — was the DEVICE's hour (getHours), so a till or
// laptop set to another zone put sales in the wrong hour.
export function localHour(createdAt) {
  const c = stationClock(serverDate(createdAt));
  return c ? c.hour : null;
}

// Sales through the day: one bucket per hour that saw a sale, from the first
// to the last such hour (gaps in between kept, so the shape of the day reads
// true). Reversed sales are left out, like every other total on the page.
export function salesByHour(orders = []) {
  const by = new Map();
  for (const o of orders) {
    if (o.status === 'Reversed') continue;
    const h = localHour(o.created_at);
    if (h == null) continue;
    const b = by.get(h) || { hour: h, count: 0, total: 0 };
    b.count += 1; b.total += n(o.total_amount);
    by.set(h, b);
  }
  if (!by.size) return { hours: [], busiest: null, max: 0 };
  const hs = [...by.keys()];
  const lo = Math.min(...hs), hi = Math.max(...hs);
  const hours = [];
  for (let h = lo; h <= hi; h += 1) {
    const b = by.get(h) || { hour: h, count: 0, total: 0 };
    hours.push({ ...b, total: r2(b.total) });
  }
  const busiest = hours.reduce((a, b) => (b.total > a.total ? b : a), hours[0]);
  return { hours, busiest, max: busiest.total };
}

// 24-hour clock: 0 → '00:00', 13 → '13:00' (2026-12-17).
export const hourLabel = (h) => {
  const x = ((h % 24) + 24) % 24;
  return `${String(x).padStart(2, '0')}:00`;
};

// Group sales adaptively based on the date range:
//   1 day      → 24 hour buckets (same shape as salesByHour)
//   2–31 days  → one bucket per day
//   32–120 d   → one bucket per ISO week (Mon–Sun)
//   >120 d     → one bucket per month
// Returns { mode, buckets:[{key,label,count,total}], busiest, max }.
// `from`/`to` are "YYYY-MM-DD"; if either is missing, falls back to hourly.
export function salesByPeriod(orders = [], from, to) {
  const DAY_MS = 86400000;
  const parseYMD = (s) => { const [y, m, d] = String(s || '').split('-').map(Number); return (y && m && d) ? Date.UTC(y, m - 1, d) : null; };
  const toYMD = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; };
  const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const a = parseYMD(from), b = parseYMD(to);
  if (a == null || b == null) {
    const h = salesByHour(orders);
    return { mode: 'hour', buckets: h.hours.map((x) => ({ key: x.hour, label: hourLabel(x.hour), count: x.count, total: x.total })), busiest: h.busiest ? { key: h.busiest.hour, label: `${hourLabel(h.busiest.hour)}–${hourLabel(h.busiest.hour + 1)}`, count: h.busiest.count, total: h.busiest.total } : null, max: h.max };
  }
  const days = Math.max(1, Math.round((b - a) / DAY_MS) + 1);
  const mode = days <= 1 ? 'hour' : days <= 31 ? 'day' : days <= 120 ? 'week' : 'month';
  if (mode === 'hour') {
    const h = salesByHour(orders);
    return { mode, buckets: h.hours.map((x) => ({ key: x.hour, label: hourLabel(x.hour), count: x.count, total: x.total })), busiest: h.busiest ? { key: h.busiest.hour, label: `${hourLabel(h.busiest.hour)}–${hourLabel(h.busiest.hour + 1)}`, count: h.busiest.count, total: h.busiest.total } : null, max: h.max };
  }
  // Bucket key: day = YYYY-MM-DD; week = YYYY-MM-DD of its Monday; month = YYYY-MM.
  const bucketFor = (createdAt) => {
    // The station's calendar day (a sale at 01:00 in Zambia is 23:00 UTC the
    // day before): shift by the station offset, then read the UTC parts.
    const utc = serverDate(createdAt);
    if (!utc) return null;
    const dt = new Date(utc.getTime() + 120 * 60000);
    const dayMs = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
    if (mode === 'day') return toYMD(dayMs);
    if (mode === 'month') return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
    // week: back up to Monday (UTC day: Sun=0 … Sat=6; want Mon=0)
    const wd = (dt.getUTCDay() + 6) % 7;
    return toYMD(dayMs - wd * DAY_MS);
  };
  const by = new Map();
  for (const o of orders) {
    if (o.status === 'Reversed') continue;
    const k = bucketFor(o.created_at);
    if (!k) continue;
    const row = by.get(k) || { key: k, count: 0, total: 0 };
    row.count += 1; row.total += n(o.total_amount);
    by.set(k, row);
  }
  // Fill empty buckets so the chart shape stays continuous.
  const buckets = [];
  if (mode === 'day') {
    for (let t = a; t <= b; t += DAY_MS) {
      const key = toYMD(t);
      const row = by.get(key) || { key, count: 0, total: 0 };
      const d = new Date(t);
      buckets.push({ ...row, total: r2(row.total), label: `${DAY_SHORT[d.getUTCDay()]} ${d.getUTCDate()}` });
    }
  } else if (mode === 'week') {
    const wd0 = (new Date(a).getUTCDay() + 6) % 7;
    let t = a - wd0 * DAY_MS;
    while (t <= b) {
      const key = toYMD(t);
      const row = by.get(key) || { key, count: 0, total: 0 };
      const d = new Date(t);
      buckets.push({ ...row, total: r2(row.total), label: `${MON[d.getUTCMonth()]} ${d.getUTCDate()}` });
      t += 7 * DAY_MS;
    }
  } else {
    const d0 = new Date(a), d1 = new Date(b);
    let y = d0.getUTCFullYear(), m = d0.getUTCMonth();
    while (y < d1.getUTCFullYear() || (y === d1.getUTCFullYear() && m <= d1.getUTCMonth())) {
      const key = `${y}-${String(m + 1).padStart(2, '0')}`;
      const row = by.get(key) || { key, count: 0, total: 0 };
      buckets.push({ ...row, total: r2(row.total), label: `${MON[m]} ${String(y).slice(2)}` });
      m += 1; if (m > 11) { m = 0; y += 1; }
    }
  }
  const busiest = buckets.length ? buckets.reduce((x, y2) => (y2.total > x.total ? y2 : x), buckets[0]) : null;
  return { mode, buckets, busiest, max: busiest ? busiest.total : 0 };
}

// How customers paid: parts of a whole, largest first, zero parts dropped.
export function payMix(parts = []) {
  const list = parts.map((p) => ({ ...p, amount: r2(p.amount) })).filter((p) => p.amount > 0.004);
  const total = r2(list.reduce((a, p) => a + p.amount, 0));
  return {
    total,
    parts: list.sort((a, b) => b.amount - a.amount).map((p) => ({ ...p, share: total > 0 ? p.amount / total : 0 })),
  };
}

// A short "paid by" label for a sale row.
export function paidBy(o = {}) {
  const pm = String(o.payment_method || '').trim();
  if (!pm) return { label: '—', tone: 'other' };
  const k = pm.toLowerCase();
  if (k === 'cash') return { label: 'Cash', tone: 'cash' };
  if (k === 'momo' || k.includes('mobile')) return { label: 'Mobile Money', tone: 'momo' };
  if (k === 'bank' || k.includes('card') || k.includes('swipe')) return { label: pm === 'Bank' ? 'Bank' : pm, tone: 'bank' };
  if (k === 'credit') return { label: 'Credit', tone: 'credit' };
  if (k === 'partial-credit') return { label: 'Part credit', tone: 'credit' };
  return { label: pm, tone: 'other' };
}
