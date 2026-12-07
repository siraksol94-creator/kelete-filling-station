// Fuel | Shop | Whole station (decision 2026-12-07).
// A shop sees only shop figures — never a "Fuel K0.00". A fuel station has
// both, kept apart: a switch shows Fuel only, Shop only, or the Whole station
// (the only view with combined totals). Head office has its own screens and
// keeps the whole picture. Pure; tested in tests/ux/viewScope.test.js.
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
