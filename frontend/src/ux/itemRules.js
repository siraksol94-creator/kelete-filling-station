// Rules about items and categories shared by Item Details, Categories and
// HQ Purchase. Kept free of React so the tests can run them directly.

// Where a category's items are sold. NULL or '' is read as 'both', so the
// categories that existed before this setting keep working everywhere.
export const SOLD_AT = ['fuel', 'shop', 'both'];
export const SOLD_AT_LABEL = { fuel: 'Fuel stations', shop: 'Shops', both: 'Fuel stations and shops' };

// 2026-12-31 — accept any reasonable spelling the DB holds. The UI label is
// 'Shops' / 'Fuel stations' / 'Fuel stations and shops', and earlier migrations
// stored the plural label verbatim, so a strict s==='shop' check wrongly
// collapsed every real shop category to 'both' and hid nothing at the till.
// Rules: contains "and" (the "both" label) → 'both'; starts with "fuel" →
// 'fuel'; starts with "shop" → 'shop'; blank / unknown → 'both'.
export function soldAtOf(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return 'both';
  if (s.includes('and')) return 'both';
  if (s.startsWith('fuel')) return 'fuel';
  if (s.startsWith('shop')) return 'shop';
  return 'both';
}

// Can an item sold at `soldAt` go to a branch of this kind ('fuel' | 'shop')?
export function soldAtFits(soldAt, kind) {
  const s = soldAtOf(soldAt);
  return s === 'both' || s === kind;
}

// The products the till makes for fuel credit tickets ("FUEL-DSL Diesel").
// They are managed under Fuel Grades and carry no category; showing them in
// Item Details put litres of diesel among the shop stock with a margin.
// An item someone deliberately filed under a category is never hidden.
export function isFuelSystemItem(item) {
  return /^FUEL-/i.test(String(item?.code || '')) && !item?.category_id;
}

export function shopItems(items) {
  return (items || []).filter(i => !isFuelSystemItem(i));
}

export function uncategorised(items) {
  return (items || []).filter(i => !i.category_id);
}

// ── HQ Purchase (decision 2026-11-28) ──────────────────────────────────────
// One purchase goes to one kind of branch. The first item that is sold only
// at fuel stations or only at shops decides which; items sold at both fit
// either. An item with no category can't be bought until it has one.
export function purchaseKind(lines) {
  for (const l of lines || []) {
    const s = l && l.sold_at !== undefined ? soldAtOf(l.sold_at) : 'both';
    if (l && l.has_category && s !== 'both') return s;
  }
  return 'both';
}

// Why this line can't be on this purchase, or null. `kind` is the purchase's
// kind ('fuel' | 'shop' | 'both'); `destKind` the picked branch's, if any.
export function purchaseLineProblem(line, kind, destKind) {
  if (!line || !line.product_sync_id) return null;
  if (!line.has_category) return `"${line.name}" has no category. Give it one in Item Details before buying it.`;
  const s = soldAtOf(line.sold_at);
  const where = s === 'fuel' ? 'fuel stations' : 'shops';
  if (destKind && !soldAtFits(s, destKind)) {
    return `"${line.name}" is sold at ${where}; the branch picked is a ${destKind === 'fuel' ? 'fuel station' : 'shop'}. Raise a separate purchase for it.`;
  }
  if (kind !== 'both' && !soldAtFits(s, kind)) {
    return `"${line.name}" is sold at ${where}. This purchase is for ${kind === 'fuel' ? 'fuel stations' : 'shops'}; raise a separate purchase for it.`;
  }
  return null;
}

// The branches a purchase of this kind may go to. HQ itself never receives.
export function destinationsFor(branches, kind, kindOf) {
  return (branches || []).filter(b => {
    const k = kindOf(b);
    return k !== 'hq' && soldAtFits(kind, k);
  });
}

export function soldAtBadge(p) {
  if (!p || !p.category_id) return { label: 'No category', className: 'k-kind k-sold-none' };
  const s = soldAtOf(p.category_sold_at);
  return { label: s === 'both' ? 'Both' : s === 'fuel' ? 'Fuel stations' : 'Shops', className: `k-kind k-sold-${s}` };
}

// 2026-12-09 — what a branch's till and item list show. A shop doesn't see
// items whose category is sold at fuel stations only (engine oil), and a fuel
// station — fuel, lubricants & other — doesn't see shop-only items (bread).
// Items sold at both, and items with no category yet, show everywhere; HQ
// sees everything. Nothing is deleted: changing the type brings them back.
export function sellsHere(item, kind) {
  if (kind !== 'fuel' && kind !== 'shop') return true;
  if (!item || !item.category_id) return true;
  return soldAtFits(item.category_sold_at, kind);
}

// 2026-12-16 — an item whose category has is_fuel=1 IS a fuel grade (backend
// services/fuelItems.js). Marked from the Category edit dialog, so a tenant
// can name their category anything — "Fuel", "Petroleum", "AGO" — as long as
// the flag is set. Falls back to the name match for older item payloads that
// don't include the flag yet (older backends / before a cache refresh).
export function isFuelItem(item) {
  if (!item) return false;
  if (item.category_is_fuel !== undefined) return Number(item.category_is_fuel) === 1;
  return String(item.category_name || '').trim().toLowerCase() === 'fuel';
}
export function tillItems(items) {
  return shopItems(items).filter((i) => !isFuelItem(i));
}

// 2026-12-09 — HQ Purchase: the user first picks who the purchase is for
// ('fuel' = fuel stations, 'shop' = shops). Only items sold there are
// offered — items with a category sold at that kind or at both. Items
// with no category can't be bought yet.
// 2026-12-18 — fuel grades are now orderable through HQ Purchase too
// (Phase 1 of the Fuel Delivery refactor): the branch can no longer
// create a delivery on its own; HQ raises a purchase for the grade, and
// when the station receives it the dip-before/dip-after decides the
// actual litres (auto CN on short / DN on over). Shops never buy fuel.
export function purchasableFor(items, buyFor) {
  if (buyFor !== 'fuel' && buyFor !== 'shop') return [];
  return (items || []).filter((p) => {
    if (!p || !p.category_id) return false;
    if (buyFor === 'shop' && isFuelItem(p)) return false;  // no fuel on shop POs
    return soldAtFits(p.category_sold_at, buyFor);
  });
}
// The type a saved purchase was raised for: its branch's kind, else its items'.
export function initialBuyFor(destKind, lineKind) {
  if (destKind === 'fuel' || destKind === 'shop') return destKind;
  if (lineKind === 'fuel' || lineKind === 'shop') return lineKind;
  return '';
}
