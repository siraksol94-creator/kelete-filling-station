// What a scanned barcode means at the till (barcodes per unit, 2026-12).
// Pure; tested in tests/ux/scanMatch.test.js.
//
// Checked in this order:
//   1. weighed-item barcodes — the item code and the weight are inside the
//      barcode, at the positions set in Item Details → Barcode settings;
//   2. a unit's own barcode — the case barcode sells 1 case, the bottle
//      barcode 1 bottle (units_json[].barcode);
//   3. the item code itself (how scanning worked before unit barcodes).
//
// Returns { product, unit, qty, weight } or null.
//   unit   — the unit name to sell in (null = the item's usual unit)
//   qty    — quantity in that unit
//   weight — the weight read from a weighed-item barcode, else null
import { unitsForProduct } from '../utils/productUnits';

const norm = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();

export function matchScan(products, rawCode) {
  const raw = String(rawCode ?? '').trim();
  if (!raw) return null;
  const list = Array.isArray(products) ? products : [];

  // 1) weighed items
  for (const p of list) {
    const qLen = parseInt(p.ub_quantity_length || 0, 10);
    if (!qLen) continue;
    const numStart = parseInt(p.ub_number_start ?? 1, 10);
    const numLen = parseInt(p.ub_number_length ?? 6, 10);
    if (raw.length < numStart + numLen) continue;
    const extracted = raw.substring(numStart, numStart + numLen);
    if (!p.code || extracted.toLowerCase() !== String(p.code).trim().toLowerCase()) continue;
    const qStart = parseInt(p.ub_quantity_start ?? 7, 10);
    const decStart = parseInt(p.ub_decimal_start ?? 2, 10);
    const w = raw.substring(qStart, qStart + qLen);
    if (w.length !== qLen) continue;
    const weight = parseFloat(w.substring(0, decStart) + '.' + w.substring(decStart));
    if (!Number.isFinite(weight)) continue;
    return { product: p, unit: null, qty: weight, weight };
  }

  // 2) a unit's own barcode — any of them (one pack can carry multiple)
  const key = norm(raw);
  for (const p of list) {
    if (!p.units_json) continue;
    const u = unitsForProduct(p).find((x) =>
      Array.isArray(x.barcodes) && x.barcodes.some((b) => b && norm(b) === key)
    );
    if (u) return { product: p, unit: u.name, qty: 1, weight: null };
  }

  // 3) the item code
  const byCode = list.find((p) => p.code && String(p.code).trim().toLowerCase() === raw.toLowerCase());
  return byCode ? { product: byCode, unit: null, qty: 1, weight: null } : null;
}

// The search box holds a unit barcode (typed, or a scanner typing into the
// box): tapping that item's tile sells THAT unit, not the item's usual
// (largest) packaging. Returns the unit name, or null for the usual unit.
export function unitForSearch(product, search) {
  if (!product || !product.units_json) return null;
  const key = norm(search);
  if (!key) return null;
  const u = unitsForProduct(product).find((x) =>
    Array.isArray(x.barcodes) && x.barcodes.some((b) => b && norm(b) === key)
  );
  return u ? u.name : null;
}

// Every barcode of every unit of an item, space-separated, so the till's
// search box finds the item by any of them.
export function barcodeText(product) {
  if (!product || !product.units_json) return '';
  const all = [];
  for (const u of unitsForProduct(product)) {
    if (Array.isArray(u.barcodes)) all.push(...u.barcodes.filter(Boolean));
  }
  return all.join(' ');
}
