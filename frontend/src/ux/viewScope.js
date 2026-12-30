// Fuel | Shop | Whole station (decision 2026-12-07).
// A shop sees only shop figures — never a "Fuel K0.00". A fuel station has
// both, kept apart: a switch shows Fuel only, Shop only, or the Whole station
// (the only view with combined totals). Head office has its own screens and
// keeps the whole picture. Pure; tested in tests/ux/viewScope.test.js.
import { FUEL_PAGES } from './permissionPages';

export const SCOPE_LABEL = { fuel: 'Fuel', shop: 'Shop', station: 'Whole station' };

// The views a branch of this kind can pick, first one = the default.
export function scopesFor(kind) {
  if (kind === 'shop') return ['shop'];
  if (kind === 'fuel') return ['fuel', 'shop', 'station'];
  return ['station'];
}

// A remembered or requested view, kept only if this branch can show it.
export function pickScope(kind, wanted) {
  const list = scopesFor(kind);
  return list.includes(wanted) ? wanted : list[0];
}

// Should a part that belongs to one side be shown in this view?
//   part: 'fuel' | 'shop' | 'both' (a combined total)
export function showsPart(scope, part) {
  if (scope === 'station') return true;
  return part === scope;
}

// ── Who works where (decision 2026-12-07) ────────────────────────────────
// A person's rights decide which side they see:
//   fuel — a right on any fuel page (Users → Permissions), at a fuel station;
//   shop — any shop right (the till, cash report, sales reports, shop stock…).
// Administrators and "All" users have both. A shop cashier (shop rights, no
// Fuel) never sees the forecourt; a fuel attendant (Fuel, no shop rights)
// never sees the shop. Someone with neither (an accountant, say) keeps the
// whole picture, as before.
export const SHOP_PAGES = ['POS', 'Cashier', 'Dispatch', 'SalesReport', 'SalesInventory', 'CashReport', 'SalesBinCard',
  'VATReport', 'SalesStockCard', 'QuickPrice', 'OpeningBalance', 'SalesReturns', 'EmptyVouchers', 'StockReconciliation',
  'IncomingStock', 'BranchTransfers'];

export { FUEL_PAGES };

// hasPage(page) → does this person have any right on that page.
export function sidesFor({ kind, allAccess = false, hasPage = () => false }) {
  if (allAccess) return { fuel: kind === 'fuel', shop: true };
  return { fuel: kind === 'fuel' && FUEL_PAGES.some((p) => hasPage(p)), shop: SHOP_PAGES.some((p) => hasPage(p)) };
}

// The views this person can pick at this branch (first = default).
export function scopesForUser(kind, sides) {
  if (kind !== 'fuel') return scopesFor(kind);
  const s = sides || { fuel: true, shop: true };
  if (s.fuel && s.shop) return ['fuel', 'shop', 'station'];
  if (s.fuel) return ['fuel'];
  if (s.shop) return ['shop'];
  return ['station'];
}

// The label under the business name in the menu: where THIS person works.
// A shop cashier at a fuel station reads "Shop", not "Fuel station".
export function badgeKindFor(kind, sides) {
  const s = sides || {};
  if (kind === 'fuel' && !s.fuel && s.shop) return 'shop';
  return kind;
}
