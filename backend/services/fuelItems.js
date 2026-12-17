// 2026-12-09 — fuel grades come from Item Details (decision 2026-12-09).
//
// An item whose category is named "Fuel" (main category Filling Station) IS a
// fuel grade: saving "Diesel 95" (code DSL95) in Item Details creates or
// updates the grade DSL95, so a new grade needs setting up once, and tanks,
// pumps, prices, shifts, deliveries and credit tickets all see it. A grade
// added or repriced on Fuel Grades updates its item the same way, so the two
// screens never disagree. Fuel items are sold at the pumps, never on the shop
// till (frontend ux/itemRules isFuelItem).
const { randomUUID } = require('crypto');

// v1.13.236 — identification is now a flag (categories.is_fuel), not a
// case-insensitive match on the category display name. isFuelCategoryName
// stays only as a deprecated shim for callers that have not switched yet.
const isFuelCategoryName = (name) => String(name || '').trim().toLowerCase() === 'fuel';
const isFuelCategoryRow = (c) => !!(c && Number(c.is_fuel) === 1);
const gradeCode = (code) => String(code || '').trim().toUpperCase().replace(/^FUEL-/, '');

function hasFuelTables(db) {
  try { return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='fuel_grades'").get(); }
  catch (_) { return false; }
}

// The one category a tenant uses for dispensed fuel. Picked by the is_fuel
// flag, with a one-off fallback to a category still named 'fuel' for a book
// that somehow missed the backfill. Created when `create: true` and no row
// qualifies, with is_fuel=1 stamped so the next call finds it directly.
function fuelCategory(db, { create = false, tenantId = null } = {}) {
  let c = db.prepare("SELECT * FROM categories WHERE is_fuel = 1 AND deleted_at IS NULL ORDER BY id LIMIT 1").get();
  if (!c) {
    c = db.prepare("SELECT * FROM categories WHERE LOWER(TRIM(name)) = 'fuel' AND deleted_at IS NULL ORDER BY id LIMIT 1").get();
    if (c && Number(c.is_fuel) !== 1) {
      try { db.prepare('UPDATE categories SET is_fuel = 1, updated_at = datetime(\'now\'), synced = 0 WHERE id = ?').run(c.id); c.is_fuel = 1; } catch (_) {}
    }
  }
  if (!c && create) {
    let soldAt = true;
    try { db.prepare('SELECT sold_at FROM categories LIMIT 1').get(); } catch (_) { soldAt = false; }
    const id = db.prepare(`INSERT INTO categories (name, color, is_fuel${soldAt ? ', sold_at' : ''}, sync_id, tenant_id, synced, created_at, updated_at)
                           VALUES ('Fuel', '#0e7490', 1${soldAt ? ", 'fuel'" : ''}, ?, ?, 0, datetime('now'), datetime('now'))`).run(randomUUID(), tenantId).lastInsertRowid;
    c = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  }
  return c || null;
}

// Item → grade. Returns the grade row, or null when the item is not fuel.
function syncGradeFromItem(db, productId) {
  if (!hasFuelTables(db)) return null;
  const p = db.prepare(`SELECT p.*, c.is_fuel AS category_is_fuel FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?`).get(productId);
  if (!p || p.deleted_at || Number(p.category_is_fuel) !== 1) return null;
  const code = gradeCode(p.code);
  if (!code) return null;
  // The grade with this code — or, for a grade set up before this link, the
  // one with the same name, so no second "Diesel" appears.
  const g = db.prepare('SELECT * FROM fuel_grades WHERE UPPER(code) = ?').get(code)
         || db.prepare('SELECT * FROM fuel_grades WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))').get(p.name);
  const status = String(p.status || 'Active') === 'Inactive' ? 'Inactive' : 'Active';
  if (g) {
    const price = Number(p.selling_price) || 0;
    db.prepare(`UPDATE fuel_grades SET name = ?, selling_price = ?, status = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(p.name, price, status, g.id);
    // Same as a price change on Fuel Grades: open shifts on this grade's
    // pumps bill at the new price (routes/fuelGrades.js PUT).
    if (price !== Number(g.selling_price)) {
      try {
        db.prepare(`UPDATE shift_nozzle_readings SET price_per_litre = ?
                     WHERE id IN (SELECT snr.id FROM shift_nozzle_readings snr
                                   JOIN attendant_shifts s ON s.id = snr.shift_id
                                   JOIN nozzles n ON n.id = snr.nozzle_id
                                   JOIN tanks t ON t.id = n.tank_id
                                  WHERE s.status = 'Open' AND t.fuel_grade_id = ?)`).run(price, g.id);
      } catch (_) { /* no shifts table on this book */ }
    }
    return db.prepare('SELECT * FROM fuel_grades WHERE id = ?').get(g.id);
  }
  const id = db.prepare(`INSERT INTO fuel_grades (code, name, unit, selling_price, cost_price, status, sync_id)
                         VALUES (?, ?, 'L', ?, ?, ?, ?)`).run(code, p.name, Number(p.selling_price) || 0, Number(p.cost_price) || 0, status, randomUUID()).lastInsertRowid;
  return db.prepare('SELECT * FROM fuel_grades WHERE id = ?').get(id);
}

// The item that stands for a grade: an item in a category flagged is_fuel
// with the grade's code. Older books may still hold the FUEL-<code> ticket
// product. Match by the is_fuel flag, not the display name.
function itemForGrade(db, grade) {
  if (!grade) return null;
  return db.prepare(`SELECT p.* FROM products p JOIN categories c ON c.id = p.category_id
                      WHERE c.is_fuel = 1 AND p.deleted_at IS NULL
                        AND (UPPER(REPLACE(p.code, 'FUEL-', '')) = ? OR LOWER(TRIM(p.name)) = LOWER(TRIM(?)))
                      ORDER BY (UPPER(REPLACE(p.code, 'FUEL-', '')) = ?) DESC, p.id LIMIT 1`)
    .get(String(grade.code).toUpperCase(), grade.name, String(grade.code).toUpperCase()) || null;
}

// Grade → item: create the grade's item if it has none, else keep its name
// and price in step. Never touches stock.
function syncItemFromGrade(db, gradeId, { tenantId = null, branchId = null, deviceId = null } = {}) {
  const g = db.prepare('SELECT * FROM fuel_grades WHERE id = ?').get(gradeId);
  if (!g) return null;
  const item = itemForGrade(db, g);
  if (item) {
    db.prepare(`UPDATE products SET name = ?, selling_price = ?, status = ?, updated_at = datetime('now'), synced = 0 WHERE id = ?`)
      .run(g.name, Number(g.selling_price) || 0, g.status === 'Inactive' ? 'Inactive' : 'Active', item.id);
    return item.id;
  }
  const cat = fuelCategory(db, { create: true, tenantId });
  return db.prepare(`INSERT INTO products (code, name, unit, cost_price, selling_price, current_stock, min_stock, category_id, status,
                                           sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at)
                     VALUES (?, ?, 'L', ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))`)
    .run(g.code, g.name, Number(g.cost_price) || 0, Number(g.selling_price) || 0, cat.id, g.status === 'Inactive' ? 'Inactive' : 'Active',
         randomUUID(), tenantId, branchId, deviceId).lastInsertRowid;
}

module.exports = { isFuelCategoryName, isFuelCategoryRow, gradeCode, syncGradeFromItem, syncItemFromGrade, itemForGrade, fuelCategory };
