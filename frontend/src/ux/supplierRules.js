// Supplier rules (decision 2026-11-28). Kept free of React for the tests.

export const SUPPLIES = ['fuel', 'shop', 'both'];
export const SUPPLIES_LABEL = { fuel: 'Fuel', shop: 'Shop', both: 'Fuel and shop' };

// NULL (a supplier from before the setting existed) reads as "both", so no
// existing supplier disappears from a picker until someone marks it.
export const suppliesOf = (s) => {
  const v = String((s && s.supplies) || '').toLowerCase();
  return v === 'fuel' || v === 'shop' ? v : 'both';
};
export const isActive = (s) => String((s && s.status) || 'Active') !== 'Inactive';

// 1Card tickets and fuel deliveries: fuel suppliers only (not shop-only, not
// inactive). Fuel-only suppliers are listed first, then the rest A to Z.
// 2026-12-30 — and only those HQ ticked for this station (supplies_here from
// the server), unless anyStation: a delivery can still come from another one.
export function fuelSuppliers(list, { anyStation = false } = {}) {
  return (list || [])
    .filter((s) => isActive(s) && suppliesOf(s) !== 'shop' && (anyStation || s.supplies_here !== false))
    .sort((a, b) => (suppliesOf(a) === 'fuel' ? 0 : 1) - (suppliesOf(b) === 'fuel' ? 0 : 1)
      || String(a.name || '').localeCompare(String(b.name || '')));
}

// HQ Suppliers and New HQ Purchase: the branches a supplier supplies. One with
// none ticked yet fits every branch, as before.
export function branchesForSupplier(branches, supplier) {
  const ticked = (supplier && supplier.branches) || [];
  return ticked.length ? (branches || []).filter((b) => ticked.includes(b.slug)) : (branches || []);
}

// Suppliers screen filters.
export function supplierFilter(list, f) {
  const l = list || [];
  switch (f) {
    case 'fuel': return l.filter((s) => isActive(s) && suppliesOf(s) !== 'shop');
    case 'shop': return l.filter((s) => isActive(s) && suppliesOf(s) !== 'fuel');
    case 'owe': return l.filter((s) => Number(s.outstanding) > 0.005);
    case 'overdue': return l.filter((s) => Number(s.overdue) > 0.005);
    case 'inactive': return l.filter((s) => !isActive(s));
    default: return l.filter(isActive);
  }
}

// "We owe K960.00" / "In credit K2,500.00" / "Settled": words, never a bare minus.
export function balanceWords(n, sym = 'K') {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  const k = `${sym}${Math.abs(v).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (v > 0) return { tone: 'owe', label: 'We owe', amount: k };
  if (v < 0) return { tone: 'credit', label: 'In credit', amount: k };
  return { tone: 'settled', label: 'Settled', amount: k };
}

// ── List wording (cleanup 2026-12-07) ─────────────────────────────────────
// How many suppliers supply only fuel, only shop goods, or both. The Fuel and
// Shop filters each include the "both" ones, so their counts can add up to
// more than the total; this split is shown so the numbers read right.
export function supplierKinds(list) {
  const out = { fuel: 0, shop: 0, both: 0 };
  for (const s of list || []) out[suppliesOf(s)] += 1;
  return out;
}

// The small line under a supplier's name: contact, phone, address — or
// nothing at all (it used to show a lone "—").
export function contactLine(s) {
  return [s && s.contact_person, s && s.phone, s && s.address].map((v) => String(v || '').trim()).filter(Boolean).join(' · ');
}

// The "TPIN · terms" cell: "TPIN 1000000001 · 30 days", "7 days", or "—".
export function tpinTerms(s) {
  const tpin = String((s && s.tpin) || '').trim();
  const terms = String((s && s.payment_terms) || '').trim();
  return [tpin && `TPIN ${tpin}`, terms].filter(Boolean).join(' · ') || '—';
}

// ── When money is due (2026-12-07) ────────────────────────────────────────
// GET /api/suppliers gives each supplier overdue / due_soon / later /
// no_terms (backend services/supplierDue.js). Totals for the cards:
export function dueTotals(list) {
  const r2 = (n) => Math.round(n * 100) / 100;
  const t = { overdue: 0, overdueCount: 0, dueSoon: 0, dueSoonCount: 0 };
  for (const s of list || []) {
    const o = Number(s && s.overdue) || 0;
    const d = Number(s && s.due_soon) || 0;
    if (o > 0.005) { t.overdue += o; t.overdueCount += 1; }
    if (d > 0.005) { t.dueSoon += d; t.dueSoonCount += 1; }
  }
  t.overdue = r2(t.overdue); t.dueSoon = r2(t.dueSoon);
  return t;
}

// The line under a supplier's balance: what is late, what is next, or why
// it can't say. Returns { text, tone } (tone: 'late' | 'soon' | 'ok' |
// 'none'), or null when we owe them nothing. `money` formats an amount.
export function dueLine(s, money, fmtDate) {
  if (!s || !(Number(s.outstanding) > 0.005)) return null;
  const o = Number(s.overdue) || 0;
  const d = Number(s.due_soon) || 0;
  if (o > 0.005) {
    const days = Number(s.oldest_overdue_days) || 0;
    return { text: `${money(o)} overdue${days ? ` · ${days} day${days === 1 ? '' : 's'} late` : ''}`, tone: 'late' };
  }
  if (d > 0.005) return { text: `${money(d)} due by ${fmtDate(s.next_due_date)}`, tone: 'soon' };
  if ((Number(s.no_terms) || 0) > 0.005) return { text: 'No payment terms set', tone: 'none' };
  if (s.next_due_date) return { text: `Next due ${fmtDate(s.next_due_date)}`, tone: 'ok' };
  return null;
}
