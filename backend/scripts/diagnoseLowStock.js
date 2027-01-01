#!/usr/bin/env node
/*
 * Diagnose why HQ overview shows 6,629 "low stock" at fuel stations.
 * Read-only — makes no changes.
 *
 * For each fuel-station DB, prints:
 *   - business_type setting (determines which side is excluded)
 *   - total products, total low products
 *   - how the low count breaks down by their category's sold_at
 *   - count that WOULD be excluded by the HQ overview query
 *   - products whose category_id points to nothing (the usual culprit)
 *
 * Usage:  node backend/scripts/diagnoseLowStock.js
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const BACKEND_DIR = path.resolve(__dirname, '..');
const SLUGS = ['benbella', 'greateastrd', 'lumumba'];

function roots() {
  return [
    path.join(BACKEND_DIR, 'tenants'),
    path.resolve(BACKEND_DIR, '..', 'tenants'),
  ].filter(d => fs.existsSync(d));
}

function resolveDb(slug) {
  for (const root of roots()) {
    const p = path.join(root, `${slug}.db`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function diagnose(file) {
  const label = path.basename(file);
  const db = new Database(file, { readonly: true });
  console.log(`\n═══ ${label} ═══`);

  const bt = String(db.prepare(`SELECT business_type FROM business_settings ORDER BY id ASC LIMIT 1`).get()?.business_type || '').toLowerCase();
  const otherSide = bt === 'grocery' ? 'fuel' : 'shop';
  console.log(`business_type = "${bt || '(null)'}"  →  otherSide to exclude = "${otherSide}"`);

  const totals = db.prepare(`SELECT COUNT(*) AS n FROM products WHERE deleted_at IS NULL`).get();
  console.log(`total products (not deleted): ${totals.n}`);

  const low = db.prepare(`SELECT COUNT(*) AS n FROM products WHERE deleted_at IS NULL AND current_stock <= min_stock`).get();
  console.log(`low-stock products (current_stock <= min_stock): ${low.n}`);

  const bySoldAt = db.prepare(`
    SELECT COALESCE(c.sold_at, '(null)') AS sold_at,
           COALESCE(c.is_fuel, 0)        AS is_fuel,
           COUNT(*) AS n
      FROM products p
      LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.deleted_at IS NULL AND p.current_stock <= p.min_stock
     GROUP BY sold_at, is_fuel
     ORDER BY n DESC
  `).all();
  console.log(`low-stock breakdown by category.sold_at / is_fuel:`);
  for (const r of bySoldAt) {
    console.log(`  sold_at="${r.sold_at}"  is_fuel=${r.is_fuel}  →  ${r.n} products`);
  }

  const orphans = db.prepare(`
    SELECT COUNT(*) AS n
      FROM products p
     WHERE p.deleted_at IS NULL AND p.current_stock <= p.min_stock
       AND (p.category_id IS NULL
            OR NOT EXISTS (SELECT 1 FROM categories c WHERE c.id = p.category_id))
  `).get();
  console.log(`low with NO category row (orphans): ${orphans.n}`);

  const reproduce = db.prepare(`
    SELECT COUNT(*) AS n
      FROM products
     WHERE deleted_at IS NULL AND current_stock <= min_stock
       AND COALESCE(category_id, 0) NOT IN (SELECT id FROM categories WHERE is_fuel = 1
                                             OR LOWER(COALESCE(sold_at, '')) = ?)
  `).get(otherSide);
  console.log(`HQ query result (what the overview tile shows): ${reproduce.n}`);

  const catCount = db.prepare(`SELECT COUNT(*) AS n FROM categories WHERE deleted_at IS NULL`).get();
  const catWithShop = db.prepare(`SELECT COUNT(*) AS n FROM categories WHERE deleted_at IS NULL AND LOWER(COALESCE(sold_at,'')) = 'shop'`).get();
  const catWithFuel = db.prepare(`SELECT COUNT(*) AS n FROM categories WHERE deleted_at IS NULL AND (LOWER(COALESCE(sold_at,'')) = 'fuel' OR is_fuel = 1)`).get();
  const catNull = db.prepare(`SELECT COUNT(*) AS n FROM categories WHERE deleted_at IS NULL AND (sold_at IS NULL OR sold_at = '')`).get();
  console.log(`categories here: total=${catCount.n}  sold_at='shop'=${catWithShop.n}  fuel/is_fuel=${catWithFuel.n}  NULL/empty=${catNull.n}`);

  db.close();
}

for (const slug of SLUGS) {
  const file = resolveDb(slug);
  if (!file) { console.log(`\n${slug}: DB not found`); continue; }
  try { diagnose(file); } catch (e) { console.log(`\n${slug}: FAILED ${e.message}`); }
}
console.log('');
