#!/usr/bin/env node
/*
 * Zero shop-item stock at fuel-station branches.
 *
 * Why: yesterday's pre-deployment reset seeded every product with 500 units.
 * That is fine at the shop branches, but the fuel stations (Benbella, Great
 * East Road, Lumumba) only sell fuel + lubricants, and lubricants haven't
 * been loaded yet — so 500 of everything inflates their stock value hugely.
 *
 * This script, per target DB:
 *   1. Backs the file up to <dbfile>.backup-zerofuel-<timestamp>
 *   2. Soft-deletes every stock_movements row (sets deleted_at = now). Hard
 *      delete would be blocked by BEFORE DELETE triggers; soft delete is
 *      what the self-heal respects anyway (`WHERE deleted_at IS NULL`).
 *   3. Sets products.current_stock = 0 for every product.
 *
 * Nothing else is touched — tanks, fuel grades, nozzles, shifts, customers,
 * suppliers all stay as they are.
 *
 * Usage:  node backend/scripts/zeroFuelStationShopStock.js --confirm
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const CONFIRM = process.argv.includes('--confirm');
const BACKEND_DIR = path.resolve(__dirname, '..');

// The three fuel-station tenants. Shop branches are untouched.
const FUEL_STATION_SLUGS = ['benbella', 'greateastrd', 'lumumba'];

function tenantRoots() {
  // VPS keeps tenants at /var/www/kelete-fuel/tenants/; dev may have them
  // under backend/tenants/. Try both.
  const candidates = [
    path.join(BACKEND_DIR, 'tenants'),
    path.resolve(BACKEND_DIR, '..', 'tenants'),
  ];
  return candidates.filter(d => fs.existsSync(d));
}

function resolveDbs() {
  const out = [];
  for (const root of tenantRoots()) {
    for (const slug of FUEL_STATION_SLUGS) {
      const p = path.join(root, `${slug}.db`);
      if (fs.existsSync(p) && !out.includes(p)) out.push(p);
    }
  }
  return out;
}

function stamp() {
  const d = new Date();
  const z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

function processDb(file) {
  const label = path.basename(file);
  const backup = `${file}.backup-zerofuel-${stamp()}`;
  fs.copyFileSync(file, backup);

  const db = new Database(file);
  db.pragma('foreign_keys = OFF');

  let movementsSoftDeleted = 0;
  let productsZeroed = 0;
  try {
    const tx = db.transaction(() => {
      const r1 = db.prepare(
        `UPDATE stock_movements
            SET deleted_at = datetime('now')
          WHERE deleted_at IS NULL`
      ).run();
      movementsSoftDeleted = r1.changes;

      const r2 = db.prepare(
        `UPDATE products
            SET current_stock = 0,
                updated_at = datetime('now'),
                synced = 0
          WHERE COALESCE(current_stock, 0) <> 0`
      ).run();
      productsZeroed = r2.changes;
    });
    tx();
  } finally {
    db.close();
  }

  return { file: label, backup: path.basename(backup), movementsSoftDeleted, productsZeroed };
}

function main() {
  const dbs = resolveDbs();
  console.log(`\nFound ${dbs.length} fuel-station database(s):`);
  for (const f of dbs) console.log(`  - ${f}`);

  if (dbs.length === 0) {
    console.log('\nNothing to do.');
    return;
  }

  if (!CONFIRM) {
    console.log('\nDry run only. Re-run with --confirm to actually zero the shop stock.');
    return;
  }

  console.log('');
  let totalMov = 0, totalProd = 0;
  for (const f of dbs) {
    try {
      const r = processDb(f);
      totalMov += r.movementsSoftDeleted;
      totalProd += r.productsZeroed;
      console.log(
        `✓ ${r.file.padEnd(28)}  ` +
        `movements soft-deleted: ${String(r.movementsSoftDeleted).padStart(5)}  ` +
        `products zeroed: ${String(r.productsZeroed).padStart(5)}  ` +
        `backup: ${r.backup}`
      );
    } catch (e) {
      console.log(`✗ ${path.basename(f)}  FAILED: ${e.message}`);
    }
  }

  console.log(`\nTOTAL  movements soft-deleted: ${totalMov}   products zeroed: ${totalProd}`);
  console.log(`\nDone. Restart PM2 so the self-heal refreshes current_stock cache:`);
  console.log(`  pm2 restart kelete-fuel`);
}

main();
