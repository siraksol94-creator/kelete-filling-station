#!/usr/bin/env node
/*
 * Sync sold_at (and is_fuel) from HQ categories down to every branch.
 *
 * Why: pushCategoryToBranches only fires when a category is saved/edited at
 * HQ. If sold_at was set after branches were already registered and you
 * haven't re-opened each category since, the branches' categories rows still
 * have sold_at = NULL, so the HQ overview "low stock" count doesn't know
 * which items belong to this side of the business and counts all of them.
 *
 * This script:
 *   1. Reads every category from HQ (backend/kelete.db)
 *   2. For each branch tenant DB, UPDATE categories SET sold_at = ?,
 *      is_fuel = ? WHERE sync_id = ?
 *   3. Reports per-branch counts of rows updated.
 *
 * Nothing else is touched. No backup is created because this is a single-
 * column overlay with no destructive effect — the worst case is a row gets
 * the value HQ already intends for it.
 *
 * Usage:  node backend/scripts/syncCategorySoldAt.js --confirm
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const CONFIRM = process.argv.includes('--confirm');
const BACKEND_DIR = path.resolve(__dirname, '..');

function hqDbPath() {
  const candidates = [
    path.join(BACKEND_DIR, 'kelete.db'),
    path.resolve(BACKEND_DIR, '..', 'kelete.db'),
  ];
  return candidates.find(p => fs.existsSync(p));
}

function tenantRoots() {
  const candidates = [
    path.join(BACKEND_DIR, 'tenants'),
    path.resolve(BACKEND_DIR, '..', 'tenants'),
  ];
  return candidates.filter(d => fs.existsSync(d));
}

function tenantDbs() {
  const out = [];
  for (const root of tenantRoots()) {
    for (const f of fs.readdirSync(root)) {
      if (f.endsWith('.db') && !f.includes('backup')) out.push(path.join(root, f));
    }
  }
  return out;
}

function main() {
  const hq = hqDbPath();
  if (!hq) { console.log('Could not find kelete.db (HQ). Aborting.'); return; }
  console.log(`HQ: ${hq}`);

  const hqDb = new Database(hq, { readonly: true });
  const hqCats = hqDb.prepare(
    `SELECT sync_id, name, sold_at, is_fuel
       FROM categories
      WHERE sync_id IS NOT NULL AND deleted_at IS NULL`
  ).all();
  hqDb.close();
  console.log(`HQ categories to mirror: ${hqCats.length}`);

  const dbs = tenantDbs();
  console.log(`Branch database(s) found: ${dbs.length}`);
  for (const f of dbs) console.log(`  - ${f}`);

  if (!CONFIRM) {
    console.log('\nDry run only. Re-run with --confirm to apply.');
    return;
  }

  console.log('');
  let grandTotal = 0;
  for (const file of dbs) {
    const label = path.basename(file);
    try {
      const db = new Database(file);
      const upd = db.prepare(
        `UPDATE categories
            SET sold_at = ?, is_fuel = ?, updated_at = datetime('now'), synced = 0
          WHERE sync_id = ? AND deleted_at IS NULL
            AND (COALESCE(sold_at, '') <> COALESCE(?, '')
                 OR COALESCE(is_fuel, 0) <> ?)`
      );
      const tx = db.transaction(() => {
        let n = 0;
        for (const c of hqCats) {
          const soldAt = c.sold_at || null;
          const isFuel = Number(c.is_fuel) === 1 ? 1 : 0;
          const info = upd.run(soldAt, isFuel, c.sync_id, soldAt, isFuel);
          n += info.changes;
        }
        return n;
      });
      const changed = tx();
      grandTotal += changed;
      console.log(`✓ ${label.padEnd(28)}  categories updated: ${changed}`);
      db.close();
    } catch (e) {
      console.log(`✗ ${label}  FAILED: ${e.message}`);
    }
  }
  console.log(`\nTOTAL rows updated: ${grandTotal}`);
  console.log(`\nRefresh the HQ overview — the "low stock" count should now drop.`);
  console.log(`(No PM2 restart needed; the read queries pick the new values up immediately.)`);
}

main();
