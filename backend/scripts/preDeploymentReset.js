#!/usr/bin/env node
/*
 * Pre-deployment reset — wipes transactional/test data from every Kelete DB
 * so tomorrow's deployment starts on a clean slate.
 *
 * Scope: backend/kelete.db + backend/master.db + every backend/tenants/*.db.
 *
 * What it does (per DB, inside one transaction):
 *   1. Backs the file up to <dbfile>.backup-predeploy-<timestamp>
 *   2. DELETE FROM every table in WIPE_TABLES (55 transactional tables)
 *   3. ZERO numeric values on kept tables:
 *        - customers.opening_balance / total_purchases / empty_balance
 *        - suppliers.outstanding
 *        - tanks.current_volume
 *        - nozzles.current_meter_reading
 *   4. SEED every product with STOCK_QTY units of "sales" stock via a
 *      single stock_movements row per product. Also stamps
 *      products.current_stock = STOCK_QTY directly; on next backend boot
 *      the self-heal verifies this against stock_movements and leaves it.
 *
 * What it KEEPS: users, categories, products, suppliers (rows), customers
 * (rows), branches, business_settings, sync_config, pv_types, units,
 * fuel_grades, tanks (rows), nozzles (rows), pumps, product_branch_prices,
 * licenses, audit_log, capital_account, dividend_account, shareholders,
 * fx_rates, push_tokens, ZRA codes / classes / notices / sync_state,
 * schema_migrations.
 *
 * Usage:  node backend/scripts/preDeploymentReset.js --confirm
 *         (refuses to run without --confirm)
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const CONFIRM = process.argv.includes('--confirm');
const STOCK_QTY = 500;
const BACKEND_DIR = path.resolve(__dirname, '..');

const WIPE_TABLES = [
  // Sales / POS
  'orders', 'order_items', 'order_payment_edits', 'order_duplicate_dismissals',
  'sales_returns', 'sales_return_items', 'quick_items',
  // Cash / finance
  'cash_receipts', 'payment_vouchers', 'ap_payments', 'ap_payment_allocations',
  'customer_payments', 'cash_book', 'cash_reports', 'cash_transfers',
  'currency_exchanges', 'pv_expense_requests',
  // Stock
  'stock_movements', 'stock_adjustments',
  'stock_reconciliations', 'stock_reconciliation_items',
  'stock_count_sessions', 'stock_count_items',
  // Purchases
  'grn', 'grn_items', 'siv', 'siv_items',
  'supplier_credit_notes', 'supplier_credit_note_items', 'debit_notes',
  // Empties
  'empty_returns', 'empty_return_items', 'empty_vouchers',
  'empty_voucher_claims', 'customer_empty_returns',
  // Discounts
  'discount_requests',
  // Fuel station
  'attendant_shifts', 'shift_dips', 'shift_nozzle_readings', 'shift_credit_sales',
  'fuel_sales', 'fuel_deliveries', 'fuel_day_approvals', 'fuel_shift_approvals',
  'fuel_sync_deletions', 'tank_dips', 'tank_movements',
  // Fleet / 1Card
  'fleet_customers', 'fleet_vehicles', 'fleet_merge_log',
  // HR / Payroll
  'hr_staff', 'hr_advances', 'hr_advance_repayments', 'hr_adjustments',
  'hr_leave', 'hr_payroll_runs', 'hr_payroll_lines', 'hr_remittances',
  'hr_shortage_plans', 'hr_shortage_waivers',
  // Daily caches
  'daily_actual_balance', 'daily_cost_snapshot', 'daily_profit_summary',
  // ZRA pending queues (zra_audit_log, zra_codes, zra_sync_state are kept)
  'zra_pending_imports', 'zra_pending_purchases',
  // Loans
  'loans', 'loan_transactions',
  // Production module
  'production', 'production_inputs', 'production_outputs',
];

function listDbs() {
  const dbs = [];
  const seen = new Set();
  const add = (label, p) => {
    if (seen.has(p)) return;
    seen.add(p);
    dbs.push({ label, path: p });
  };

  // HQ DB — lives in backend/
  const hq = path.join(BACKEND_DIR, 'kelete.db');
  if (fs.existsSync(hq)) add('HQ (kelete.db)', hq);

  // master.db + tenants/ can live either in backend/ or one level up
  // (VPS layout has them at /var/www/kelete-fuel/ — sibling to backend/).
  const candidateRoots = [BACKEND_DIR, path.resolve(BACKEND_DIR, '..')];

  for (const root of candidateRoots) {
    const master = path.join(root, 'master.db');
    if (fs.existsSync(master)) add('master.db', master);

    const tenantsDir = path.join(root, 'tenants');
    if (fs.existsSync(tenantsDir)) {
      for (const f of fs.readdirSync(tenantsDir).sort()) {
        // Only real tenant DB files: *.db (not *.db.bak, *.db.backup-*,
        // *.db-shm, *.db-wal). Our own backups (.backup-predeploy-*) also
        // get skipped by the .endsWith('.db') check.
        if (f.endsWith('.db') && !/\.(bak|backup)/i.test(f)) {
          const full = path.join(tenantsDir, f);
          add('tenant: ' + f.replace(/\.db$/, ''), full);
        }
      }
    }
  }
  return dbs;
}

function backupFile(dbPath) {
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+$/, '').slice(0, 19);
  const target = `${dbPath}.backup-predeploy-${stamp}`;
  fs.copyFileSync(dbPath, target);
  return target;
}

function tableExists(db, name) {
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function colExists(db, table, col) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
  } catch { return false; }
}

function countRows(db, table) {
  if (!tableExists(db, table)) return -1;
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
}

function processDb(info) {
  console.log(`\n==== ${info.label} ====`);
  console.log(`     ${info.path}`);
  const backupPath = backupFile(info.path);
  console.log(`     backup → ${path.basename(backupPath)}`);

  const db = new Database(info.path);
  db.pragma('foreign_keys = OFF');

  const before = {};
  for (const t of WIPE_TABLES) before[t] = countRows(db, t);
  const customersBefore = countRows(db, 'customers');
  const suppliersBefore = countRows(db, 'suppliers');
  const tanksBefore = countRows(db, 'tanks');
  const nozzlesBefore = countRows(db, 'nozzles');
  const productsBefore = countRows(db, 'products');

  // Gather triggers that guard the tables we're about to wipe so we can
  // drop + re-create them. Real case: tank_movements has a BEFORE DELETE
  // trigger that refuses DELETE ("post a reversal instead") — fine for
  // live use, wrong for a pre-deployment reset.
  const savedTriggers = db.prepare(`
    SELECT name, tbl_name, sql FROM sqlite_master
     WHERE type = 'trigger'
       AND sql IS NOT NULL
       AND tbl_name IN (${WIPE_TABLES.map(() => '?').join(',')})
  `).all(...WIPE_TABLES);

  const txn = db.transaction(() => {
    // 0) Drop integrity triggers on tables we're about to wipe
    for (const trg of savedTriggers) {
      db.prepare(`DROP TRIGGER IF EXISTS "${trg.name}"`).run();
    }

    // 1) WIPE all transactional tables
    for (const t of WIPE_TABLES) {
      if (tableExists(db, t)) db.prepare(`DELETE FROM ${t}`).run();
    }

    // 2) ZERO values on kept tables (only columns that actually exist)
    if (tableExists(db, 'customers')) {
      const sets = [];
      if (colExists(db, 'customers', 'opening_balance')) sets.push('opening_balance=0');
      if (colExists(db, 'customers', 'total_purchases')) sets.push('total_purchases=0');
      if (colExists(db, 'customers', 'empty_balance'))   sets.push('empty_balance=0');
      if (sets.length) {
        db.prepare(`UPDATE customers SET ${sets.join(', ')}, updated_at=datetime('now'), synced=0`).run();
      }
    }
    if (tableExists(db, 'suppliers') && colExists(db, 'suppliers', 'outstanding')) {
      db.prepare(`UPDATE suppliers SET outstanding=0, updated_at=datetime('now'), synced=0`).run();
    }
    if (tableExists(db, 'tanks') && colExists(db, 'tanks', 'current_volume')) {
      db.prepare(`UPDATE tanks SET current_volume=0, updated_at=datetime('now'), synced=0`).run();
    }
    if (tableExists(db, 'nozzles') && colExists(db, 'nozzles', 'current_meter_reading')) {
      db.prepare(`UPDATE nozzles SET current_meter_reading=0, updated_at=datetime('now'), synced=0`).run();
    }

    // 3) SEED stock = STOCK_QTY per product (sales floor)
    if (tableExists(db, 'products') && tableExists(db, 'stock_movements')) {
      const prods = db.prepare(`
        SELECT id, sync_id FROM products
         WHERE (deleted_at IS NULL OR deleted_at = '')
      `).all();
      const ins = db.prepare(`
        INSERT INTO stock_movements
          (product_id, product_sync_id, location, movement_type, quantity,
           reference_type, notes, created_by, created_at, updated_at, synced, business_date)
        VALUES
          (?, ?, 'sales', 'opening_reset', ?, 'opening_reset',
           'Pre-deployment reset ' || date('now'), NULL,
           datetime('now'), datetime('now'), 0, date('now'))
      `);
      for (const p of prods) ins.run(p.id, p.sync_id, STOCK_QTY);
      db.prepare(`
        UPDATE products
           SET current_stock=?, updated_at=datetime('now'), synced=0
         WHERE (deleted_at IS NULL OR deleted_at = '')
      `).run(STOCK_QTY);
    }

    // 4) Re-create any triggers we dropped in step 0 (backend boot would
    //    also re-create them via migrations, but this keeps the DB clean
    //    the moment the script finishes).
    for (const trg of savedTriggers) {
      db.exec(trg.sql);
    }
  });

  try {
    txn();
  } catch (e) {
    console.log(`  !! TRANSACTION FAILED: ${e.message}`);
    console.log(`     DB untouched. Restore from backup if needed: ${backupPath}`);
    db.close();
    throw e;
  }

  const after = {};
  for (const t of WIPE_TABLES) after[t] = countRows(db, t);

  let totalCleared = 0;
  const changed = [];
  for (const t of WIPE_TABLES) {
    if (before[t] < 0) continue;
    const delta = before[t] - after[t];
    if (before[t] > 0 || after[t] > 0) {
      changed.push(`     ${t}: ${before[t]} → ${after[t]}`);
      totalCleared += Math.max(0, delta);
    }
  }
  if (changed.length) {
    console.log('  WIPED:');
    changed.forEach(line => console.log(line));
  }

  console.log('  KEPT (rows unchanged):');
  if (customersBefore >= 0) console.log(`     customers: ${customersBefore} rows (balances zeroed)`);
  if (suppliersBefore >= 0) console.log(`     suppliers: ${suppliersBefore} rows (outstanding zeroed)`);
  if (tanksBefore >= 0)     console.log(`     tanks: ${tanksBefore} rows (current_volume → 0)`);
  if (nozzlesBefore >= 0)   console.log(`     nozzles: ${nozzlesBefore} rows (current_meter_reading → 0)`);
  if (productsBefore >= 0)  console.log(`     products: ${productsBefore} rows (current_stock → ${STOCK_QTY})`);

  console.log(`  TOTAL rows wiped from transactional tables: ${totalCleared}`);
  db.close();
}

function main() {
  const dbs = listDbs();
  console.log(`Found ${dbs.length} database(s):`);
  for (const d of dbs) console.log(`  - ${d.label}  (${d.path})`);

  if (!CONFIRM) {
    console.log('');
    console.log('REFUSING TO RUN — add --confirm to actually wipe.');
    console.log('');
    console.log(`Will DELETE rows from ${WIPE_TABLES.length} transactional tables,`);
    console.log('zero customer/supplier balances + tank/nozzle readings,');
    console.log(`and seed every product with ${STOCK_QTY} units of sales stock,`);
    console.log('backing up each .db file first to <file>.backup-predeploy-<ts>.');
    console.log('');
    console.log('KEEPT rows: users, products, customers, suppliers, tanks, nozzles,');
    console.log('branches, settings, audit logs, accounting structure, fx rates.');
    process.exit(1);
  }

  if (dbs.length === 0) {
    console.log('No databases found.');
    process.exit(1);
  }

  const failed = [];
  for (const d of dbs) {
    try { processDb(d); }
    catch (e) { failed.push({ db: d.label, error: e.message }); }
  }

  if (failed.length) {
    console.log('\n!! Some databases failed — the rest completed:');
    for (const f of failed) console.log(`   - ${f.db}: ${f.error}`);
    console.log('   (Failed DBs are untouched; their pre-run backups are safe.)');
    process.exit(2);
  }

  console.log('\n✓ Pre-deployment reset complete.');
  console.log('  Restart the backend now so the current_stock self-heal verifies the seed.');
}

main();
