// D1 — the ordered list of schema migrations for branch (tenant) databases,
// including the Electron till's kelete.db.
//
// RULES for adding one:
//   • Append with the next version number. Never renumber, edit or delete a
//     migration that has shipped — its checksum is recorded on every database
//     that ran it. Fix mistakes with a NEW migration.
//   • `up(db)` runs inside a transaction. Throw to abort; nothing is kept.
//   • Additive only (ADD COLUMN, CREATE TABLE/INDEX/TRIGGER) unless a change
//     has been separately approved. No DROP TABLE, no table rebuilds.
//   • Create a UNIQUE index only after a duplicate check that returns zero
//     rows, and throw with a clear message if it does not.
//   • Data fixes that must run once belong in runOnce() tasks, not here.

const { createAuditTable } = require('./auditSchema');

module.exports = [
  {
    version: 1,
    name: 'baseline',
    // Marks the point at which versioning began. Everything before it is the
    // legacy initTenantDb() schema, which keeps running idempotently because
    // the live databases' exact state cannot yet be seen (Phase 2a).
    up() { /* intentionally empty */ },
  },
  {
    version: 2,
    name: 'audit_log',
    // D2 — append-only audit table. Its change-capture triggers are built by
    // ensureAuditTriggers() from the columns actually present (auditSchema.js).
    up(db) { createAuditTable(db); },
  },
  {
    version: 3,
    name: 'fuel_ledger_guards',
    // F4 — the tank ledger becomes append-only at the database level, so no
    // code path (current or future) can erase or rewrite fuel history.
    //   • tank_movements rows cannot be deleted, and their litres / tank /
    //     type / date cannot be changed. Corrections are new rows
    //     (adjustment or reversal).
    //   • A tank that has ledger history cannot be deleted (the old ON DELETE
    //     CASCADE would have erased that history with it).
    //   • A dip that has been posted to the ledger cannot be deleted.
    // Only blocks future deletes/edits; existing rows are untouched.
    up(db) {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS trg_f4_tank_movements_no_delete
        BEFORE DELETE ON tank_movements
        BEGIN SELECT RAISE(ABORT, 'Tank ledger rows cannot be deleted. Post a reversal or adjustment instead.'); END;

        CREATE TRIGGER IF NOT EXISTS trg_f4_tank_movements_no_rewrite
        BEFORE UPDATE OF litres, tank_id, type, movement_date ON tank_movements
        BEGIN SELECT RAISE(ABORT, 'Tank ledger rows cannot be changed. Post an adjustment instead.'); END;

        CREATE TRIGGER IF NOT EXISTS trg_f4_tanks_keep_history
        BEFORE DELETE ON tanks
        WHEN EXISTS (SELECT 1 FROM tank_movements WHERE tank_id = OLD.id)
        BEGIN SELECT RAISE(ABORT, 'This tank has ledger history and cannot be deleted. Mark it Inactive instead.'); END;

        CREATE TRIGGER IF NOT EXISTS trg_f4_posted_dips_keep
        BEFORE DELETE ON tank_dips
        WHEN OLD.posted_adjustment_id IS NOT NULL
        BEGIN SELECT RAISE(ABORT, 'This dip has been posted to the tank ledger and cannot be deleted.'); END;
      `);
    },
  },
  {
    version: 4,
    name: 'credit_ticket_order_sync_link',
    // F2 — shift_credit_sales linked its receivable order only by numeric id,
    // which is meaningless on any other device after sync (Phase 2a C4). Add
    // the order's sync_id alongside it. Additive; existing rows stay NULL
    // until the per-device backfill (after the Phase 2b checks).
    up(db) {
      const cols = db.prepare('PRAGMA table_info(shift_credit_sales)').all().map(c => c.name);
      if (cols.length && !cols.includes('linked_order_sync_id')) {
        db.exec('ALTER TABLE shift_credit_sales ADD COLUMN linked_order_sync_id TEXT');
      }
    },
  },
  {
    version: 5,
    name: 'sync_device_tokens',
    // S1 stage 2 — one row per till allowed to sync with this database. Only a
    // SHA-256 of each token is stored. Server-side only: not in any sync list.
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sync_device_tokens (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          token_hash    TEXT NOT NULL UNIQUE,
          tenant_id     TEXT NOT NULL,
          branch_id     TEXT,
          device_id     TEXT,
          label         TEXT,
          issued_via    TEXT NOT NULL,          -- register | join-branch | auto-enrol
          created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
          last_seen_at  TEXT,
          last_ip       TEXT,
          revoked_at    TEXT,
          revoked_by    TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_sync_device_tokens_device ON sync_device_tokens (tenant_id, device_id);
      `);
    },
  },
  {
    version: 6,
    name: 'fuel_sync',
    // F1 — sync columns, link sync_ids, change-marking triggers and the
    // deletion log on every fuel table (config/fuelSync.js). Additive: columns
    // are added, existing rows get a sync_id and their links' sync_ids, and are
    // queued to be sent once. No row is deleted or rewritten.
    up(db) { require('./fuelSync').installSchema(db); },
  },
  {
    version: 7,
    name: 'shift_business_date',
    // UTC dates fix — each attendant shift records its trading day (Zambian
    // date when opened). Existing shifts keep the date the old rule gave them
    // (DATE(opened_at), UTC), so no approval already given covers different
    // shifts afterwards. Additive.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(attendant_shifts)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('shift_date')) db.exec('ALTER TABLE attendant_shifts ADD COLUMN shift_date TEXT');
      // Every device computes the same value for its existing rows, so this is
      // not a change to sync: run it with F1's "applying" flag set.
      const flag = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_apply_state'").get();
      if (flag) db.prepare("UPDATE sync_apply_state SET v = 1 WHERE k = 'applying'").run();
      try {
        db.prepare('UPDATE attendant_shifts SET shift_date = DATE(opened_at) WHERE shift_date IS NULL').run();
      } finally {
        if (flag) db.prepare("UPDATE sync_apply_state SET v = 0 WHERE k = 'applying'").run();
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_attendant_shifts_shift_date ON attendant_shifts (shift_date, shift_type)');
    },
  },
  {
    version: 8,
    name: 'delivery_cost_trail',
    // Average-cost fix — each delivery records the grade's cost just before
    // and after it, so deleting it can put the cost back. Additive; older
    // deliveries stay NULL (their deletion un-blends the average instead).
    up(db) {
      const cols = db.prepare('PRAGMA table_info(fuel_deliveries)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('cost_before')) db.exec('ALTER TABLE fuel_deliveries ADD COLUMN cost_before REAL');
      if (!cols.includes('cost_after')) db.exec('ALTER TABLE fuel_deliveries ADD COLUMN cost_after REAL');
    },
  },
  {
    version: 9,
    name: 'shift_credit_total_column',
    // Shift close stored the CREDIT total in payment_other (and whatever was
    // sent as "Other" was dropped); the shift view then showed credit twice.
    // New column payment_credit. Existing shifts whose payment_other equals
    // their credit-ticket total have it moved across (other → 0); any other
    // value is left untouched. Not marked for sync (F1 "applying" flag).
    up(db) {
      const cols = db.prepare('PRAGMA table_info(attendant_shifts)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('payment_credit')) db.exec('ALTER TABLE attendant_shifts ADD COLUMN payment_credit REAL');
      const flag = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_apply_state'").get();
      if (flag) db.prepare("UPDATE sync_apply_state SET v = 1 WHERE k = 'applying'").run();
      try {
        db.exec(`
          UPDATE attendant_shifts
             SET payment_credit = payment_other, payment_other = 0
           WHERE payment_credit IS NULL AND status != 'Open' AND COALESCE(payment_other, 0) != 0
             AND ABS(payment_other - (SELECT COALESCE(SUM(c.amount), 0) FROM shift_credit_sales c
                                       WHERE c.shift_id = attendant_shifts.id AND COALESCE(c.payment_method, 'Credit') = 'Credit')) < 0.005;
          UPDATE attendant_shifts
             SET payment_credit = (SELECT COALESCE(SUM(c.amount), 0) FROM shift_credit_sales c
                                    WHERE c.shift_id = attendant_shifts.id AND COALESCE(c.payment_method, 'Credit') = 'Credit')
           WHERE payment_credit IS NULL AND status != 'Open';`);
      } finally {
        if (flag) db.prepare("UPDATE sync_apply_state SET v = 0 WHERE k = 'applying'").run();
      }
    },
  },
  {
    version: 10,
    name: 'business_date_orders_stock',
    // UTC dates fix (shop/accounting) — orders and stock movements record the
    // station's day (UTC+2) when written. A trigger fills it, so no insert
    // needs changing; a row arriving by sync brings its own. Existing rows stay
    // NULL and reports fall back to the day they always showed (no historical
    // row moves to another day). The offset is fixed at +120 min here, as in
    // config/businessTime.js (Zambia has no daylight saving).
    up(db) {
      for (const t of ['orders', 'stock_movements']) {
        const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
        if (!cols.length) continue;
        if (!cols.includes('business_date')) db.exec(`ALTER TABLE ${t} ADD COLUMN business_date TEXT`);
        db.exec(`
          DROP TRIGGER IF EXISTS trg_${t}_business_date_ins;
          CREATE TRIGGER trg_${t}_business_date_ins AFTER INSERT ON ${t}
          WHEN NEW.business_date IS NULL AND NEW.created_at IS NOT NULL
          BEGIN
            UPDATE ${t} SET business_date = DATE(NEW.created_at, '+120 minutes') WHERE rowid = NEW.rowid;
          END;
          DROP TRIGGER IF EXISTS trg_${t}_business_date_upd;
          CREATE TRIGGER trg_${t}_business_date_upd AFTER UPDATE OF created_at ON ${t}
          WHEN NEW.created_at IS NOT OLD.created_at AND NEW.business_date IS OLD.business_date AND OLD.business_date IS NOT NULL
          BEGIN
            UPDATE ${t} SET business_date = DATE(NEW.created_at, '+120 minutes') WHERE rowid = NEW.rowid;
          END;
          CREATE INDEX IF NOT EXISTS idx_${t}_business_date ON ${t} (business_date);`);
      }
    },
  },
  {
    version: 11,
    name: 'fleet_customer_merge',
    // F3 — fleet accounts are merged into Customers (services/fleetMerge.js).
    // Each fleet account gets a link to its Customer; a log records every
    // merge step so it can be undone. Additive; nothing is merged here — the
    // merge is run (dry-run first) by an Administrator.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(fleet_customers)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('customer_id')) db.exec('ALTER TABLE fleet_customers ADD COLUMN customer_id INTEGER');
      if (!cols.includes('customer_sync_id')) db.exec('ALTER TABLE fleet_customers ADD COLUMN customer_sync_id TEXT');
      if (!cols.includes('merged_at')) db.exec('ALTER TABLE fleet_customers ADD COLUMN merged_at TEXT');
      db.exec(`CREATE TABLE IF NOT EXISTS fleet_merge_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fleet_customer_id INTEGER, fleet_sync_id TEXT, fleet_name TEXT,
        customer_id INTEGER, customer_sync_id TEXT, customer_name TEXT,
        matched_by TEXT NOT NULL,                 -- phone | name | chosen | created
        created_customer INTEGER NOT NULL DEFAULT 0,
        balance_carried REAL NOT NULL DEFAULT 0,
        ticket_ids TEXT,                          -- JSON: credit tickets re-pointed
        merged_at TEXT NOT NULL DEFAULT (datetime('now')), merged_by TEXT,
        undone_at TEXT, undone_by TEXT)`);
      // the fleet → customer link travels with fuel sync (F1)
      const fuelSync = require('./fuelSync');
      fuelSync.installTriggers(db, fuelSync.SPEC.fleet_customers);
    },
  },
  {
    version: 12,
    name: 'station_weather_location',
    // UX-4 — where the station is, for the Dashboard weather card (chosen by
    // an Administrator from a list of towns, or typed coordinates). Additive.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(business_settings)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('weather_town')) db.exec('ALTER TABLE business_settings ADD COLUMN weather_town TEXT');
      if (!cols.includes('weather_lat')) db.exec('ALTER TABLE business_settings ADD COLUMN weather_lat REAL');
      if (!cols.includes('weather_lon')) db.exec('ALTER TABLE business_settings ADD COLUMN weather_lon REAL');
    },
  },
  {
    version: 13,
    name: 'fuel_cost_at_close',
    // Profit Report (fuel) — each shift's nozzle readings keep the grade's
    // average cost per litre as it was when the shift closed, so a later
    // delivery that re-averages the cost can never change a past margin.
    // Additive; existing rows stay NULL (the report marks them "estimated"
    // and uses today's average cost). Travels with fuel sync like any column.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(shift_nozzle_readings)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('cost_per_litre')) db.exec('ALTER TABLE shift_nozzle_readings ADD COLUMN cost_per_litre REAL');
    },
  },
  {
    version: 14,
    name: 'business_type',
    // Per-tenant mode so one Kelete install can serve filling stations AND
    // grocery depots from the same codebase. 'fuel' keeps the Fuel Station
    // sidebar group and hides Sales + Store. 'grocery' does the opposite.
    // Default 'fuel' so every existing live tenant keeps its current UI;
    // grocery tenants (lumumbashop, greateastshop) get flipped manually.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(business_settings)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('business_type')) {
        db.exec("ALTER TABLE business_settings ADD COLUMN business_type TEXT NOT NULL DEFAULT 'fuel'");
      }
    },
  },
  {
    version: 15,
    name: 'onecard_ap_link',
    // 1Card tickets reduce AP to a fuel-card supplier (Engen, Puma, …) the
    // moment fuel is drawn — the supplier has effectively "paid" by taking
    // product. Each ticket auto-posts an ap_payments row; these columns
    // hold the link so a ticket deletion can reverse its own payment.
    // Additive; existing rows stay NULL (legacy 1Card tickets predate AP
    // linkage, and the Fuel Cash Report already treats them as settled).
    up(db) {
      const cols = db.prepare('PRAGMA table_info(shift_credit_sales)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('supplier_id')) db.exec('ALTER TABLE shift_credit_sales ADD COLUMN supplier_id INTEGER');
      if (!cols.includes('supplier_sync_id')) db.exec('ALTER TABLE shift_credit_sales ADD COLUMN supplier_sync_id TEXT');
      if (!cols.includes('linked_ap_payment_id')) db.exec('ALTER TABLE shift_credit_sales ADD COLUMN linked_ap_payment_id INTEGER');
      if (!cols.includes('linked_ap_payment_sync_id')) db.exec('ALTER TABLE shift_credit_sales ADD COLUMN linked_ap_payment_sync_id TEXT');
    },
  },
  {
    version: 16,
    name: 'grn_cost_currency',
    // Account Payables reads grn.cost_currency (v1.10.79), but the schema never
    // created it: only the one-off backfill script did, on the databases it was
    // run on. On a new till the AP page failed with "no such column". Additive;
    // NULL counts as Kwacha everywhere it is read.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(grn)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('cost_currency')) db.exec('ALTER TABLE grn ADD COLUMN cost_currency TEXT');
    },
  },
  {
    version: 17,
    name: 'category_sold_at',
    // Where a category's items are sold: 'fuel' (fuel stations), 'shop'
    // (shops) or 'both'. HQ Purchase uses it to offer only the branches an
    // item belongs to. Additive; existing categories stay NULL, which is
    // read as 'both', so nothing that works today is narrowed.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(categories)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('sold_at')) db.exec('ALTER TABLE categories ADD COLUMN sold_at TEXT');
    },
  },
  {
    version: 18,
    name: 'supplier_details',
    // Suppliers screen rebuild: what the supplier supplies ('fuel' | 'shop' |
    // 'both'; NULL = not set yet, treated as both), bank details and payment
    // terms. tpin already exists on most databases (added by the legacy list
    // for ZRA purchases); added here too in case it is missing. Additive.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(suppliers)').all().map(c => c.name);
      if (!cols.length) return;
      for (const [c, t] of [['supplies', 'TEXT'], ['tpin', 'TEXT'], ['bank_name', 'TEXT'], ['bank_account', 'TEXT'], ['payment_terms', 'TEXT']]) {
        if (!cols.includes(c)) db.exec(`ALTER TABLE suppliers ADD COLUMN ${c} ${t}`);
      }
    },
  },
  // 2026-12-09 — 19 to 23 are copied from main unchanged, with the same
  // numbers, so a book migrated by either version means the same thing. HR
  // (21, 23) is why they came over; 19, 20 and 22 came with them so the list
  // has no gaps (test 03). In this version 19 and 20 only add the two
  // settings columns, and the "Fuel station" right that 22 gives existing
  // staff is not checked by anything here.
  {
    version: 19,
    name: 'show_zra',
    // ZRA Smart Invoice is kept off for now (decision 2026-12-07): its menu
    // entries and screens' ZRA boxes are hidden unless this switch is on
    // (System Settings) — or the branch already has ZRA switched on
    // (zra_enabled), so working invoicing never disappears. Default 0 =
    // hidden. Additive.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(business_settings)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('show_zra')) db.exec('ALTER TABLE business_settings ADD COLUMN show_zra INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 20,
    name: 'show_weather',
    // The weather forecast card on the Station Dashboard is hidden unless
    // this switch is on (System Settings; decision 2026-12-07). Hidden, not
    // removed: the card, the weather service and the saved location stay.
    // Default 0 = hidden. Additive.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(business_settings)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('show_weather')) db.exec('ALTER TABLE business_settings ADD COLUMN show_weather INTEGER NOT NULL DEFAULT 0');
    },
  },
  {
    version: 21,
    name: 'hr_tables',
    // HR & Payroll (decision 2026-12-07; routes/hr.js, services/hrPayroll.js).
    // New tables only. Every row carries the usual sync columns and refers to
    // other rows by sync_id (staff_sync_id, user_sync_id, …), never by local
    // id, because ids differ between a till and the VPS. All sync like
    // cash_reports (routes/sync.js + services/syncService.js SYNC_TABLES).
    //   hr_staff              one person: a login (user_sync_id) or not
    //   hr_adjustments        a month's allowance / overtime / bonus / other deduction
    //   hr_shortage_waivers   a manager waiving (part of) one shortage, with the reason
    //   hr_advances           an advance or staff loan, paid back over N months
    //   hr_advance_repayments what each finalised payroll took back
    //   hr_leave              days off (annual / sick / unpaid / other)
    //   hr_payroll_runs       one finalised month
    //   hr_payroll_lines      that month's figures per person, frozen
    up(db) {
      const sync = `sync_id TEXT, tenant_id TEXT, branch_id TEXT, device_id TEXT, synced INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), deleted_at TEXT`;
      db.exec(`
        CREATE TABLE IF NOT EXISTS hr_staff (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_sync_id TEXT, name TEXT NOT NULL, job_title TEXT, phone TEXT, nrc TEXT, napsa_no TEXT,
          bank_name TEXT, bank_account TEXT, next_of_kin TEXT, next_of_kin_phone TEXT,
          start_date TEXT, end_date TEXT, status TEXT NOT NULL DEFAULT 'Active',
          basic_salary REAL NOT NULL DEFAULT 0, annual_leave_days REAL NOT NULL DEFAULT 24, notes TEXT,
          ${sync});
        CREATE TABLE IF NOT EXISTS hr_adjustments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          staff_sync_id TEXT NOT NULL, period TEXT NOT NULL, kind TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0, note TEXT, created_by TEXT,
          ${sync});
        CREATE TABLE IF NOT EXISTS hr_shortage_waivers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          staff_sync_id TEXT NOT NULL, source_key TEXT NOT NULL, period TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0, reason TEXT NOT NULL, waived_by TEXT,
          ${sync});
        CREATE TABLE IF NOT EXISTS hr_advances (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          staff_sync_id TEXT NOT NULL, date TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'Advance', amount REAL NOT NULL,
          instalments INTEGER NOT NULL DEFAULT 1, start_period TEXT NOT NULL, reason TEXT, created_by TEXT,
          ${sync});
        CREATE TABLE IF NOT EXISTS hr_advance_repayments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          advance_sync_id TEXT NOT NULL, staff_sync_id TEXT NOT NULL, period TEXT NOT NULL, amount REAL NOT NULL,
          ${sync});
        CREATE TABLE IF NOT EXISTS hr_leave (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          staff_sync_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'Annual', from_date TEXT NOT NULL, to_date TEXT NOT NULL,
          days REAL NOT NULL, note TEXT, created_by TEXT,
          ${sync});
        CREATE TABLE IF NOT EXISTS hr_payroll_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          period TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Final', finalised_by TEXT, finalised_at TEXT,
          total_gross REAL NOT NULL DEFAULT 0, total_deductions REAL NOT NULL DEFAULT 0, total_net REAL NOT NULL DEFAULT 0,
          ${sync});
        CREATE TABLE IF NOT EXISTS hr_payroll_lines (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_sync_id TEXT NOT NULL, staff_sync_id TEXT NOT NULL, period TEXT NOT NULL, name TEXT, job_title TEXT,
          basic REAL NOT NULL DEFAULT 0, additions REAL NOT NULL DEFAULT 0, gross REAL NOT NULL DEFAULT 0,
          shortages REAL NOT NULL DEFAULT 0, advance REAL NOT NULL DEFAULT 0, other_deductions REAL NOT NULL DEFAULT 0,
          net REAL NOT NULL DEFAULT 0, details_json TEXT,
          ${sync});
      `);
      for (const t of ['hr_staff', 'hr_adjustments', 'hr_shortage_waivers', 'hr_advances', 'hr_advance_repayments', 'hr_leave', 'hr_payroll_runs', 'hr_payroll_lines']) {
        db.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_sync_id ON ${t} (sync_id)`);
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_hr_adjustments_period ON hr_adjustments (period, staff_sync_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_hr_leave_staff ON hr_leave (staff_sync_id, from_date)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_hr_lines_run ON hr_payroll_lines (run_sync_id)');
    },
  },
  {
    version: 22,
    name: 'fuel_right_for_existing_staff',
    // The fuel screens used to be open to every logged-in user; from now on
    // they need the "Fuel station" right (Users → Fuel station; decision
    // 2026-12-07), so a shop cashier sees no fuel at all. So that nobody
    // who uses them today is locked out by the upgrade, every existing
    // non-Administrator account at a FUEL STATION is given that right once.
    // An Administrator then takes it away from shop-only cashiers in Users.
    // At a shop (business_type 'grocery') nothing changes. Only adds rights.
    up(db) {
      const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
      if (!ucols.length || !ucols.includes('permissions')) return;
      const bcols = db.prepare('PRAGMA table_info(business_settings)').all().map((c) => c.name);
      if (bcols.includes('business_type')) {
        const b = db.prepare('SELECT business_type FROM business_settings ORDER BY id ASC LIMIT 1').get();
        if (String((b && b.business_type) || 'fuel').toLowerCase() === 'grocery') return;
      }
      const FUEL = ['Fuel:View', 'Fuel:Add', 'Fuel:Edit', 'Fuel:Delete'];
      const hasDeleted = ucols.includes('deleted_at');
      const hasSynced = ucols.includes('synced');
      const rows = db.prepare(`SELECT id, role, permissions FROM users${hasDeleted ? ' WHERE deleted_at IS NULL' : ''}`).all();
      const upd = db.prepare(`UPDATE users SET permissions = ?${hasSynced ? ', synced = 0' : ''}${ucols.includes('updated_at') ? ", updated_at = datetime('now')" : ''} WHERE id = ?`);
      for (const u of rows) {
        if (u.role === 'Administrator') continue;
        let perms = [];
        try { perms = JSON.parse(u.permissions || '[]'); } catch (_) { perms = []; }
        if (!Array.isArray(perms)) perms = [];
        if (perms.includes('All') || perms.includes('Full Access')) continue;
        const missing = FUEL.filter((p) => !perms.includes(p));
        if (!missing.length || perms.includes('Fuel')) continue;
        upd.run(JSON.stringify([...perms, ...missing]), u.id);
      }
    },
  },
  {
    version: 23,
    name: 'hr_pay_cash_book',
    // HR pay approved per person, paid through the Cash Book (decision
    // 2026-12-07). Approving a person's pay freezes it (hr_payroll_lines,
    // as finalising did) and writes a payment voucher, category Salaries;
    // giving an advance writes one too, category Staff advances. These
    // columns link each HR row to its voucher. Only adds columns.
    up(db) {
      const add = (table, cols) => {
        const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
        if (!have.length) return;
        for (const [name, type] of cols) if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      };
      add('hr_payroll_lines', [['pv_sync_id', 'TEXT'], ['pv_number', 'TEXT'], ['paid_from', 'TEXT'], ['pay_date', 'TEXT'], ['approved_by', 'TEXT'], ['approved_at', 'TEXT']]);
      add('hr_advances', [['pv_sync_id', 'TEXT'], ['pv_number', 'TEXT'], ['paid_from', 'TEXT']]);
      try { db.exec('CREATE INDEX IF NOT EXISTS idx_hr_lines_period ON hr_payroll_lines (period, staff_sync_id)'); } catch (_) { /* table missing */ }
    },
  },
  {
    version: 24,
    name: 'hr_statutory_zambia',
    // Zambia NAPSA/NHIMA/PAYE auto-deductions on payroll (2026-12-14).
    //   • hr_staff gets nhima_no, tpin reference numbers, and three
    //     exempt flags (default: everybody is in — rare to be out).
    //   • hr_payroll_lines gets napsa, nhima, paye columns so the
    //     payslip shows each line explicitly.
    up(db) {
      const add = (table, cols) => {
        const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
        if (!have.length) return;
        for (const [name, type] of cols) if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      };
      add('hr_staff', [
        ['nhima_no', 'TEXT'], ['tpin', 'TEXT'],
        ['napsa_exempt', 'INTEGER NOT NULL DEFAULT 0'],
        ['nhima_exempt', 'INTEGER NOT NULL DEFAULT 0'],
        ['paye_exempt', 'INTEGER NOT NULL DEFAULT 0'],
      ]);
      add('hr_payroll_lines', [
        ['napsa', 'REAL NOT NULL DEFAULT 0'],
        ['nhima', 'REAL NOT NULL DEFAULT 0'],
        ['paye', 'REAL NOT NULL DEFAULT 0'],
      ]);
    },
  },
  {
    version: 25,
    name: 'hr_statutory_remittances',
    // Pay NAPSA / NHIMA / PAYE collected from the month across to the
    // authorities. One row per (period, kind). Each row is linked to a
    // payment voucher in the Cash Book (category NAPSA / NHIMA / PAYE).
    //   NAPSA remitted = employee 5% + employer-match 5%  → gross × 10%
    //   NHIMA remitted = employee 1% + employer-match 1%  → gross × 2%
    //   PAYE  remitted = employee only                    → PAYE total
    up(db) {
      const sync = `sync_id TEXT, tenant_id TEXT, branch_id TEXT, device_id TEXT, synced INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), deleted_at TEXT`;
      db.exec(`
        CREATE TABLE IF NOT EXISTS hr_remittances (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          period TEXT NOT NULL, kind TEXT NOT NULL,
          employee_portion REAL NOT NULL DEFAULT 0,
          employer_portion REAL NOT NULL DEFAULT 0,
          total REAL NOT NULL DEFAULT 0,
          paid_at TEXT, paid_from TEXT, reference TEXT,
          pv_sync_id TEXT, pv_number TEXT,
          remitted_by TEXT,
          ${sync});
        CREATE INDEX IF NOT EXISTS idx_hr_remittances_period ON hr_remittances (period, kind);
        CREATE INDEX IF NOT EXISTS idx_hr_remittances_sync_id ON hr_remittances (sync_id);
      `);
    },
  },
  {
    version: 26,
    name: 'hr_employee_code_and_photo',
    // Give each staff row an employee ID (visible on the payslip, the ID
    // card, the staff list) and a photo file. The code is auto-filled when
    // left blank: EMP0001, EMP0002… over all existing active + left people.
    up(db) {
      const add = (table, cols) => {
        const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
        if (!have.length) return;
        for (const [name, type] of cols) if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      };
      add('hr_staff', [['employee_code', 'TEXT'], ['photo_url', 'TEXT']]);
      try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_staff_employee_code ON hr_staff (employee_code) WHERE employee_code IS NOT NULL AND deleted_at IS NULL'); } catch (_) { /* older SQLite */ }
      // Back-fill a code for every existing row that has none.
      const rows = db.prepare(`SELECT id FROM hr_staff WHERE (employee_code IS NULL OR employee_code = '') AND deleted_at IS NULL ORDER BY id`).all();
      let n = 0;
      for (const r of rows) {
        n += 1;
        const code = `EMP${String(n).padStart(4, '0')}`;
        db.prepare(`UPDATE hr_staff SET employee_code = ?, updated_at = datetime('now'), synced = 0 WHERE id = ?`).run(code, r.id);
      }
    },
  },
  {
    version: 27,
    name: 'hr_shortage_plans',
    // Spread one shortage over N months. While a plan is active the original
    // shortage stops being deducted in full; a monthly instalment comes off pay
    // instead. Deleting a plan brings the full shortage back.
    up(db) {
      const sync = `sync_id TEXT, tenant_id TEXT, branch_id TEXT, device_id TEXT, synced INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), deleted_at TEXT`;
      db.exec(`
        CREATE TABLE IF NOT EXISTS hr_shortage_plans (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          staff_sync_id TEXT NOT NULL,
          source_key TEXT NOT NULL,
          total REAL NOT NULL DEFAULT 0,
          instalments INTEGER NOT NULL DEFAULT 1,
          start_period TEXT NOT NULL,
          note TEXT,
          created_by TEXT,
          ${sync});
        CREATE INDEX IF NOT EXISTS idx_hr_shortage_plans_staff ON hr_shortage_plans (staff_sync_id);
        CREATE INDEX IF NOT EXISTS idx_hr_shortage_plans_source ON hr_shortage_plans (source_key);
      `);
    },
  },
  {
    version: 29,
    name: 'fuel_delivery_hq_po_link_pending_status',
    // 2026-12-24 — Phase 3 of the Fuel Delivery refactor. To mirror grocery
    // (stock only lands after HQ Generate GRN), branch Receive must now
    // record just the receipt details and keep the fuel_delivery row as
    // 'Pending' until HQ Generate GRN fires the tank_movement + WAC blend.
    // Two new columns tie each fuel_delivery back to its HQ PO item so HQ
    // can find it when confirming.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(fuel_deliveries)').all().map(c => c.name);
      if (!cols.length) return;
      if (!cols.includes('hq_purchase_item_id')) db.exec('ALTER TABLE fuel_deliveries ADD COLUMN hq_purchase_item_id INTEGER');
      if (!cols.includes('hq_purchase_item_sync_id')) db.exec('ALTER TABLE fuel_deliveries ADD COLUMN hq_purchase_item_sync_id TEXT');
    },
  },
  {
    version: 28,
    name: 'tank_dips_per_shift_unique',
    // Older tenant DBs carry a FULL unique index on tank_dips(tank_id, dip_date)
    // from the pre-DAY/NIGHT era. Because fuelSchema.js only ships a partial
    // index under the same name (IF NOT EXISTS), the old one stayed put and
    // blocked saving a NIGHT dip after a DAY dip. Drop both legacy indexes
    // and rebuild partial per-shift uniqueness.
    up(db) {
      try { db.exec('DROP INDEX IF EXISTS idx_tank_dips_tank_date'); } catch (_) {}
      try { db.exec('DROP INDEX IF EXISTS idx_tank_dips_tank_shift'); } catch (_) {}
      try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_tank_dips_tank_date ON tank_dips(tank_id, dip_date) WHERE shift_type IS NULL"); } catch (_) {}
      try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_tank_dips_tank_shift ON tank_dips(tank_id, dip_date, shift_type) WHERE shift_type IS NOT NULL"); } catch (_) {}
    },
  },
  {
    version: 30,
    name: 'hr_branch_payroll_hq_approval',
    // 2026-12-28 — branch HR prepares the payroll, HQ approves and pays it.
    //   hr_attendance           one hand mark per person per day (worked days are
    //                           otherwise found from pump shifts / cash reports)
    //   hr_payroll_submissions  a month sent to HQ: its frozen figures
    //                           (snapshot_json) and what HQ decided
    //   hr_advances.status      Requested / Approved / Declined. Empty on older
    //                           rows, which were paid when given: treated as
    //                           approved.
    //   hr_payroll_lines.absence, paid_book   absence deduction; 'hq' when the
    //                           payment voucher is in HQ's book, not the branch's
    //   hr_advances.paid_book   the same for an advance
    up(db) {
      const sync = `sync_id TEXT, tenant_id TEXT, branch_id TEXT, device_id TEXT, synced INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), deleted_at TEXT`;
      db.exec(`
        CREATE TABLE IF NOT EXISTS hr_attendance (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          staff_sync_id TEXT NOT NULL, date TEXT NOT NULL, status TEXT NOT NULL, note TEXT, marked_by TEXT,
          ${sync});
        CREATE INDEX IF NOT EXISTS idx_hr_attendance_day ON hr_attendance (date, staff_sync_id);
        CREATE INDEX IF NOT EXISTS idx_hr_attendance_sync_id ON hr_attendance (sync_id);
        CREATE TABLE IF NOT EXISTS hr_payroll_submissions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          period TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Submitted',
          submitted_by TEXT, submitted_at TEXT, note TEXT, snapshot_json TEXT NOT NULL,
          people INTEGER NOT NULL DEFAULT 0, total_gross REAL NOT NULL DEFAULT 0, total_net REAL NOT NULL DEFAULT 0,
          decided_by TEXT, decided_at TEXT, decision_note TEXT, paid_from TEXT, pay_date TEXT,
          ${sync});
        CREATE INDEX IF NOT EXISTS idx_hr_submissions_period ON hr_payroll_submissions (period);
        CREATE INDEX IF NOT EXISTS idx_hr_submissions_sync_id ON hr_payroll_submissions (sync_id);
      `);
      const add = (table, cols) => {
        const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
        if (!have.length) return;
        for (const [name, type] of cols) if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      };
      add('hr_advances', [['status', 'TEXT'], ['decided_by', 'TEXT'], ['decided_at', 'TEXT'], ['decision_note', 'TEXT'], ['paid_book', 'TEXT']]);
      add('hr_payroll_lines', [['absence', 'REAL NOT NULL DEFAULT 0'], ['paid_book', 'TEXT']]);
      add('hr_remittances', [['paid_book', 'TEXT']]);
    },
  },
  {
    version: 31,
    name: 'hr_accounts_pays',
    // 2026-12-28 — HQ approves, then Accounts pays: hr_payroll_submissions.status
    // is 'ToPay' in between and 'Approved' once everybody is paid.
    up(db) {
      const add = (table, cols) => {
        const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
        if (!have.length) return;
        for (const [name, type] of cols) if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      };
      add('hr_payroll_submissions', [['paid_by', 'TEXT'], ['paid_at', 'TEXT']]);
      add('hr_advances', [['paid_by', 'TEXT']]);
    },
  },
  {
    version: 32,
    name: 'hr_debt_payments',
    // 2026-12-28 — a person pays what they owe in cash instead of from pay.
    // One row per debt; one Cash Receipt (cr_sync_id) may cover several.
    //   source_key     cash_report:… / shift:… (a shortage), advance:…,
    //                  adjustment:… (another deduction)
    //   plan_sync_id   set when the shortage was on a plan at the time
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS hr_debt_payments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          staff_sync_id TEXT NOT NULL, source_key TEXT NOT NULL, plan_sync_id TEXT, label TEXT,
          amount REAL NOT NULL, date TEXT NOT NULL, paid_into TEXT, note TEXT, received_by TEXT,
          cr_sync_id TEXT NOT NULL, cr_number TEXT,
          sync_id TEXT, tenant_id TEXT, branch_id TEXT, device_id TEXT, synced INTEGER NOT NULL DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), deleted_at TEXT);
        CREATE INDEX IF NOT EXISTS idx_hr_debt_payments_staff ON hr_debt_payments (staff_sync_id);
        CREATE INDEX IF NOT EXISTS idx_hr_debt_payments_receipt ON hr_debt_payments (cr_sync_id);
        CREATE INDEX IF NOT EXISTS idx_hr_debt_payments_sync_id ON hr_debt_payments (sync_id);
      `);
    },
  },
  {
    version: 33,
    name: 'hr_gratuity',
    // 2026-12-30 — gratuity for staff on fixed contracts (services/hrGratuity.js).
    //   hr_staff.contract_*       'Fixed' or empty, with its dates
    //   hr_staff.gratuity_*       the %, paid at the 'End' or 'Yearly', and the
    //                             basic pay earned before Kelete's payroll
    //   hr_gratuities             one request: the months it covers and its
    //                             amount, frozen. Requested → ToPay → Paid, or
    //                             Declined. Accounts enters the tax when paying.
    up(db) {
      const have = db.prepare('PRAGMA table_info(hr_staff)').all().map((c) => c.name);
      if (have.length) {
        for (const [name, type] of [['contract_type', 'TEXT'], ['contract_start', 'TEXT'], ['contract_end', 'TEXT'],
          ['gratuity_percent', 'REAL NOT NULL DEFAULT 25'], ['gratuity_when', 'TEXT'], ['gratuity_basic_before', 'REAL NOT NULL DEFAULT 0'], ['gratuity_before_to', 'TEXT']]) {
          if (!have.includes(name)) db.exec(`ALTER TABLE hr_staff ADD COLUMN ${name} ${type}`);
        }
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS hr_gratuities (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          staff_sync_id TEXT NOT NULL, date TEXT NOT NULL,
          from_date TEXT NOT NULL, to_date TEXT NOT NULL, from_period TEXT NOT NULL, to_period TEXT NOT NULL,
          basic REAL NOT NULL, percent REAL NOT NULL, amount REAL NOT NULL, tax REAL, net REAL,
          details_json TEXT, note TEXT, created_by TEXT,
          status TEXT NOT NULL DEFAULT 'Requested', decided_by TEXT, decided_at TEXT, decision_note TEXT,
          paid_by TEXT, pay_date TEXT, paid_from TEXT, paid_book TEXT, pv_sync_id TEXT, pv_number TEXT,
          tax_pay_date TEXT, tax_pv_sync_id TEXT, tax_pv_number TEXT,
          sync_id TEXT, tenant_id TEXT, branch_id TEXT, device_id TEXT, synced INTEGER NOT NULL DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), deleted_at TEXT);
        CREATE INDEX IF NOT EXISTS idx_hr_gratuities_staff ON hr_gratuities (staff_sync_id);
        CREATE INDEX IF NOT EXISTS idx_hr_gratuities_sync_id ON hr_gratuities (sync_id);
      `);
    },
  },
  {
    version: 35,
    name: 'tank_opening_row_editable',
    // 2027-01-01 — relax the F4 tank-ledger guards so the tank's single
    // 'opening' baseline row can be edited in place, and any prior
    // opening-correction adjustment rows can be cleaned up on that same edit.
    // Sales, deliveries and dip adjustments stay immutable — only the opening
    // baseline and its own correction trail are now touchable. Admins already
    // own the opening edit UI; audit_log still captures before/after of the
    // PUT /api/tanks/:id call, so the prior value remains recoverable.
    up(db) {
      db.exec(`
        DROP TRIGGER IF EXISTS trg_f4_tank_movements_no_delete;
        DROP TRIGGER IF EXISTS trg_f4_tank_movements_no_rewrite;
        CREATE TRIGGER trg_f4_tank_movements_no_delete
        BEFORE DELETE ON tank_movements
        WHEN NOT (
          OLD.type = 'opening'
          OR (OLD.type = 'adjustment' AND OLD.ref_table = 'tank_opening_correction')
        )
        BEGIN SELECT RAISE(ABORT, 'Tank ledger rows cannot be deleted. Post a reversal or adjustment instead.'); END;
        CREATE TRIGGER trg_f4_tank_movements_no_rewrite
        BEFORE UPDATE OF litres, tank_id, type, movement_date ON tank_movements
        WHEN OLD.type != 'opening'
        BEGIN SELECT RAISE(ABORT, 'Tank ledger rows cannot be changed. Post an adjustment instead.'); END;
      `);
    },
  },
  {
    version: 36,
    name: 'shift_credit_sales_discount_amount',
    // 2027-01-01 — Discount Sales (payment_method='Discount'): fuel sold at a
    // cut price to specific customers (walk-in allowed). Saved here alongside
    // Credit and 1Card tickets so the shift reconciles. Two new columns:
    //   discount_per_litre  K per litre off the posted price
    //   discount_amount     litres × discount_per_litre (stored once so the
    //                       shift summary doesn't have to recompute it)
    // Both default to 0 so existing Credit / 1Card / Cash tickets are unaffected.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(shift_credit_sales)').all().map((c) => c.name);
      if (cols.length === 0) return; // table doesn't exist on this book (shop-only branch)
      if (!cols.includes('discount_per_litre')) {
        db.exec('ALTER TABLE shift_credit_sales ADD COLUMN discount_per_litre REAL NOT NULL DEFAULT 0');
      }
      if (!cols.includes('discount_amount')) {
        db.exec('ALTER TABLE shift_credit_sales ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0');
      }
    },
  },
  {
    version: 37,
    name: 'shift_credit_sales_internal_and_rtt',
    // 2027-01-01 — two more ticket types on shift_credit_sales:
    //   payment_method='Internal'  — fuel drawn for station's own use (genset,
    //     workshop, staff vehicle, demo). No cash, no revenue, no customer.
    //     Stock already dropped by the nozzle close; ticket is the cash-side
    //     story (deduct from expected cash) and the cost-side story (posted
    //     as an expense against the grade's WAC when the shift is approved).
    //   payment_method='RTT'       — Return To Tank: calibration test by a
    //     weights-and-measures inspector. Fuel pumped into a jerrycan then
    //     poured back into the same tank. Nozzle close posts the sale row;
    //     THIS ticket also posts a +litres return_to_tank movement so the
    //     net tank change is zero. Expected cash is deducted (the money
    //     never reached the drawer) but nothing hits an expense account.
    // Columns (all NULL-defaulted so Credit / 1Card / Discount / Cash rows
    // are unaffected):
    //   purpose         text — required on Internal tickets (free text: Genset, Workshop, …)
    //   inspector_name  text — required on RTT tickets
    //   inspector_body  text — required on RTT tickets (ZMBS, ERB, …)
    //   doc_ref         text — required on RTT tickets (inspection-form number)
    up(db) {
      const cols = db.prepare('PRAGMA table_info(shift_credit_sales)').all().map((c) => c.name);
      if (cols.length === 0) return; // shop-only branch
      if (!cols.includes('purpose'))        db.exec('ALTER TABLE shift_credit_sales ADD COLUMN purpose TEXT');
      if (!cols.includes('inspector_name')) db.exec('ALTER TABLE shift_credit_sales ADD COLUMN inspector_name TEXT');
      if (!cols.includes('inspector_body')) db.exec('ALTER TABLE shift_credit_sales ADD COLUMN inspector_body TEXT');
      if (!cols.includes('doc_ref'))        db.exec('ALTER TABLE shift_credit_sales ADD COLUMN doc_ref TEXT');
    },
  },
  {
    version: 38,
    name: 'attendant_shifts_business_type',
    // 2027-01-01 — extend attendant_shifts to cover shop tills.
    //   business_type = 'fuel' (default, existing rows unchanged) | 'shop'
    // A shop shift has no nozzle readings, no dips and no fuel credit-sale
    // tickets — just opened_at / closed_at / shift_type (DAY/NIGHT) and the
    // cash count entered at close. Expected cash is computed from orders
    // rung against the shift_id in that window.
    up(db) {
      const cols = db.prepare('PRAGMA table_info(attendant_shifts)').all().map((c) => c.name);
      if (cols.length === 0) return;
      if (!cols.includes('business_type')) {
        db.exec("ALTER TABLE attendant_shifts ADD COLUMN business_type TEXT NOT NULL DEFAULT 'fuel'");
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_attendant_shifts_business_user_status ON attendant_shifts (business_type, attendant_user_id, status)');
    },
  },
  {
    version: 39,
    name: 'orders_trading_day_index',
    // 2027-01-02 — the Sales Report / Cash Report both range-scan
    // orders by (tenant, trading day) and then exclude deleted rows.
    // Without an index on those columns SQLite walks the orders table
    // for every page load — the main cause of the "Loading…" pause
    // users see on both reports. One compound index makes the scan a
    // seek; adding created_at at the tail keeps the ORDER BY cheap.
    up(db) {
      db.exec(
        'CREATE INDEX IF NOT EXISTS idx_orders_tenant_busday_deleted '
        + 'ON orders (tenant_id, business_date, deleted_at, created_at)'
      );
      // Fallback scans that fall through to DATE(created_at) (rows that
      // pre-date business_date) still benefit from a plain created_at
      // index per tenant.
      db.exec(
        'CREATE INDEX IF NOT EXISTS idx_orders_tenant_created_deleted '
        + 'ON orders (tenant_id, created_at, deleted_at)'
      );
    },
  },
];
