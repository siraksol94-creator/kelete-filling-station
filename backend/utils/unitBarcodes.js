// Barcodes per unit (2026-12).
//
// Each entry in a product's units_json may carry one or more barcodes: a
// bottle has its own, the case of 24 has another, and the same pack may
// even carry more than one (e.g. an old sticker and a new sticker that
// coexist on shelf). Scanning the case barcode at the till sells 1 case
// (24 bottles off stock). Kept inside units_json, which already syncs
// till <-> VPS and HQ -> branches, so no schema change is needed.
//
// Storage shape per unit:
//   { ..., barcode: "<primary>", barcodes: ["<primary>", "<extra>", ...] }
//
//   • `barcodes` is the source of truth (array, in priority order).
//   • `barcode` is a legacy alias kept = barcodes[0] so older readers (HQ
//     push, VSDC, tests) that still look at `barcode` keep working.
//
// Rules enforced on save (branch Item Details and HQ Products):
//   • spaces are removed; empty means "no barcode";
//   • at most 64 visible characters;
//   • one barcode cannot appear on two units of the same item, and cannot
//     appear twice within one unit's own list;
//   • one barcode cannot belong to another item — neither to one of its
//     units nor as its item code (the till also matches item codes, so
//     either would make a scan ambiguous).
// An item's own code may equal one of its own barcodes.

const MAX_LEN = 64;

function cleanBarcode(v) {
  const s = String(v ?? '').replace(/\s+/g, '');
  return s || null;
}

function badBarcode(b) {
  if (b.length > MAX_LEN) return `Barcode "${b.slice(0, 20)}…" is too long (at most ${MAX_LEN} characters).`;
  if (!/^[\x21-\x7E]+$/.test(b)) return `Barcode "${b}" has characters a scanner cannot produce. Use letters, digits and symbols only.`;
  return null;
}

function parseUnits(unitsJsonOrArray) {
  if (Array.isArray(unitsJsonOrArray)) return unitsJsonOrArray;
  try {
    const arr = JSON.parse(unitsJsonOrArray || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (_) { return []; }
}

// Build a unit's barcodes[] array from whatever the client sent: new shape
// `barcodes: [...]`, legacy shape `barcode: "..."`, or both. Cleans each
// entry (strips whitespace) and dedupes case-insensitively, preserving
// order. The primary (barcodes[0]) is whichever the caller put first.
function normalizeUnitBarcodes(u) {
  const raw = Array.isArray(u?.barcodes)
    ? (u.barcode && !u.barcodes.includes(u.barcode) ? [u.barcode, ...u.barcodes] : u.barcodes)
    : (u?.barcode ? [u.barcode] : []);
  const seen = new Set();
  const out = [];
  for (const v of raw) {
    const b = cleanBarcode(v);
    if (!b) continue;
    const k = b.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(b);
  }
  return out;
}

// [{ barcode, unit }] for every barcode on every unit of one product.
function unitBarcodes(unitsJsonOrArray) {
  const out = [];
  for (const u of parseUnits(unitsJsonOrArray)) {
    const unitName = String((u && u.name) || '').trim();
    for (const b of normalizeUnitBarcodes(u)) out.push({ barcode: b, unit: unitName });
  }
  return out;
}

// Cleans the barcodes on a units array in place (writes back a canonical
// `barcodes` array plus `barcode` = barcodes[0]) and checks them against
// each other. Returns an error message, or null when they are fine.
function checkOwnBarcodes(units) {
  const seen = new Map();
  for (const u of units || []) {
    if (!u) continue;
    const list = normalizeUnitBarcodes(u);
    if (list.length === 0) {
      delete u.barcode;
      delete u.barcodes;
      continue;
    }
    for (const b of list) {
      const bad = badBarcode(b);
      if (bad) return bad;
      const key = b.toLowerCase();
      if (seen.has(key)) {
        const other = seen.get(key);
        if (other === u.name) return `Barcode ${b} is listed twice on "${u.name}". Remove the duplicate.`;
        return `Barcode ${b} is on both "${other}" and "${u.name}". Each barcode can belong to only one unit of an item.`;
      }
      seen.set(key, u.name);
    }
    u.barcodes = list;
    u.barcode = list[0];
  }
  return null;
}

// Does any barcode in `units` belong to another product?
// `rows`: [{ sync_id, name, code, units_json }] — the other products to check.
// Returns { barcode, name, unit } for the first clash (unit null when it is
// the other item's code), or null.
function findBarcodeClash(rows, units, { excludeSyncId = null } = {}) {
  const mine = unitBarcodes(units);
  if (!mine.length) return null;
  const wanted = new Map(mine.map(m => [m.barcode.toLowerCase(), m.barcode]));
  for (const r of rows || []) {
    if (!r || (excludeSyncId && r.sync_id === excludeSyncId)) continue;
    const code = cleanBarcode(r.code);
    if (code && wanted.has(code.toLowerCase())) return { barcode: wanted.get(code.toLowerCase()), name: r.name, unit: null };
    for (const ob of unitBarcodes(r.units_json)) {
      if (wanted.has(ob.barcode.toLowerCase())) return { barcode: wanted.get(ob.barcode.toLowerCase()), name: r.name, unit: ob.unit };
    }
  }
  return null;
}

function clashMessage(c) {
  return c.unit
    ? `Barcode ${c.barcode} is already used by "${c.name}" (${c.unit}). One barcode can only belong to one item and unit.`
    : `Barcode ${c.barcode} is the item code of "${c.name}". Use a different barcode.`;
}

module.exports = { cleanBarcode, normalizeUnitBarcodes, unitBarcodes, checkOwnBarcodes, findBarcodeClash, clashMessage, MAX_LEN };
