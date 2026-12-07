// Barcodes per unit (2026-12).
//
// Each entry in a product's units_json may carry an optional `barcode`: the
// bottle has its own, the case of 24 has another. Scanning the case barcode at
// the till sells 1 case (24 bottles off stock). Kept inside units_json, which
// already syncs till ↔ VPS and HQ → branches, so no schema change is needed.
//
// Rules enforced on save (branch Item Details and HQ Products):
//   • spaces are removed; empty means "no barcode";
//   • at most 64 visible characters;
//   • one barcode cannot be on two units of the same item;
//   • one barcode cannot belong to another item — neither to one of its units
//     nor as its item code (the till also matches item codes, so either would
//     make a scan ambiguous).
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

// [{ barcode, unit }] for every unit of one product that has a barcode.
function unitBarcodes(unitsJsonOrArray) {
  const out = [];
  for (const u of parseUnits(unitsJsonOrArray)) {
    const b = cleanBarcode(u && u.barcode);
    if (b) out.push({ barcode: b, unit: String((u && u.name) || '').trim() });
  }
  return out;
}

// Cleans the barcodes on a units array in place and checks them against each
// other. Returns an error message, or null when they are fine.
function checkOwnBarcodes(units) {
  const seen = new Map();
  for (const u of units || []) {
    if (!u) continue;
    const b = cleanBarcode(u.barcode);
    if (!b) { delete u.barcode; continue; }
    const bad = badBarcode(b);
    if (bad) return bad;
    u.barcode = b;
    const key = b.toLowerCase();
    if (seen.has(key)) return `Barcode ${b} is on both "${seen.get(key)}" and "${u.name}". Each unit needs its own barcode.`;
    seen.set(key, u.name);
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

module.exports = { cleanBarcode, unitBarcodes, checkOwnBarcodes, findBarcodeClash, clashMessage, MAX_LEN };
