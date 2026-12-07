// When supplier money is due (decision 2026-12-07). Pure; tested in
// test/42-supplier-due.test.js. Used by GET /api/suppliers.
//
// Each purchase (GRN or fuel delivery) is due on its date plus the
// supplier's payment terms. Payments, 1Card offsets and credit notes settle
// the OLDEST purchases first, the way suppliers apply money. What is still
// open is then:
//   overdue   — due before today;
//   due_soon  — due today or within the next 7 days;
//   later     — due after that;
//   no_terms  — the supplier's terms can't be read as a number of days.
// The input is the statement's own lines (services/supplierLedger.js
// supplierStatement), so these figures always add up to the statement's
// closing balance.

const DAY = 86400000;
const r2 = (n) => Math.round(n * 100) / 100;

// Payment terms are free text. Read the common ways of writing them.
// Returns whole days, or null when the text says nothing usable.
function termsDays(text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return null;
  if (/\b(cash|cod|c\.o\.d|on delivery|immediate|upfront|up front|in advance|prepaid)\b/.test(t)) return 0;
  let m = t.match(/(\d+)\s*(?:working\s*)?(day|days|d)\b/);
  if (m) return parseInt(m[1], 10);
  m = t.match(/(\d+)\s*(week|weeks|wk|wks)\b/);
  if (m) return parseInt(m[1], 10) * 7;
  m = t.match(/(\d+)\s*(month|months)\b/);
  if (m) return parseInt(m[1], 10) * 30;
  if (/\b(a|one)\s+week\b/.test(t)) return 7;
  if (/\b(a|one)\s+month\b|\bmonthly\b/.test(t)) return 30;
  m = t.match(/^(?:net\s*)?(\d{1,3})$/);
  if (m) return parseInt(m[1], 10);
  return null;
}

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (date, n) => ymd(new Date(Date.parse(String(date).slice(0, 10) + 'T00:00:00Z') + n * DAY));
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);

// lines: [{ date, owed, paid }] (any order). today: 'YYYY-MM-DD'.
function dueBuckets(lines, terms, today) {
  const days = typeof terms === 'number' ? terms : termsDays(terms);
  const out = { terms_days: days, overdue: 0, due_soon: 0, later: 0, no_terms: 0, oldest_overdue_days: 0, next_due_date: null };
  const list = (lines || []).filter((l) => l && String(l.date || '').length >= 10);
  let credit = list.reduce((t, l) => t + (Number(l.paid) || 0), 0);
  const purchases = list.filter((l) => Number(l.owed) > 0)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const soon = addDays(today, 7);
  for (const p of purchases) {
    let open = Number(p.owed) || 0;
    const used = Math.min(open, credit);
    open -= used; credit -= used;
    if (open <= 0.004) continue;
    if (days === null) { out.no_terms += open; continue; }
    const due = addDays(p.date, days);
    if (due < today) {
      out.overdue += open;
      out.oldest_overdue_days = Math.max(out.oldest_overdue_days, daysBetween(due, today));
    } else if (due <= soon) {
      out.due_soon += open;
      if (!out.next_due_date || due < out.next_due_date) out.next_due_date = due;
    } else {
      out.later += open;
      if (!out.next_due_date || due < out.next_due_date) out.next_due_date = due;
    }
  }
  for (const k of ['overdue', 'due_soon', 'later', 'no_terms']) out[k] = r2(out[k]);
  return out;
}

module.exports = { termsDays, dueBuckets, addDays };
