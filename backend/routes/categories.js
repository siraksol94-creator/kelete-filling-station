const router = require('express').Router();
const db = require('../config/database');
const { auth, readOnlyGuard, withTenantDb } = require('../middleware/auth');
const { isHqRequest, pushCategoryToBranches } = require('../middleware/hqPush');
const { listTenants } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');
const syncConfig = require('../config/syncConfig');
const { randomUUID } = require('crypto');
const multer = require('multer');

// Where a category's items are sold. NULL/'' is read as 'both' everywhere.
const SOLD_AT = new Set(['fuel', 'shop', 'both']);
function soldAtOf(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const s = String(v).trim().toLowerCase();
  return SOLD_AT.has(s) ? s : false;
}

const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

function parseCSV(text) {
  const lines = text.trim().split('\n').map(l => l.replace(/\r$/, ''));
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, '').toLowerCase());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const vals = lines[i].split(',').map(v => v.trim().replace(/^"|"$/g, ''));
    const row = {};
    headers.forEach((h, j) => { row[h] = vals[j] !== undefined ? vals[j] : ''; });
    rows.push(row);
  }
  return rows;
}

router.get('/', auth, readOnlyGuard, (req, res) => {
  try {
    const rows = db.prepare('SELECT * FROM categories WHERE deleted_at IS NULL AND tenant_id = ? ORDER BY name').all(req.user.tenantId);
    res.json(rows);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/', auth, (req, res) => {
  try {
    const { name, color, main_category_id } = req.body;
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Give the category a name.' });
    const soldAt = soldAtOf(req.body.sold_at);
    if (soldAt === false) return res.status(400).json({ error: 'Sold at must be fuel stations or shops.' });
    // 2026-12-09 — a category is sold at fuel stations OR at shops; no new "both".
    if (soldAt === 'both') return res.status(400).json({ error: 'Pick fuel stations or shops.', code: 'SOLD_AT_BOTH' });
    // 2026-12-16 — the is_fuel flag marks a Fuel-Station category whose items
    // are the dispensed fuel grades (tanks/pumps/shifts). Only valid for
    // sold_at='fuel'; silently ignored otherwise.
    const isFuel = soldAt === 'fuel' && (req.body.is_fuel === 1 || req.body.is_fuel === true || req.body.is_fuel === '1') ? 1 : 0;
    const tenantId = syncConfig.getTenantId(req);
    const { branchId, deviceId } = syncConfig.getConfig();
    const mainCat = main_category_id ? db.prepare('SELECT sync_id FROM main_categories WHERE id = ?').get(main_category_id) : null;
    const mainCatSyncId = mainCat?.sync_id || null;
    const fromHq = isHqRequest(req);
    const info = db.prepare(
      "INSERT INTO categories (name, color, sold_at, is_fuel, main_category_id, main_category_sync_id, is_hq_owned, sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,datetime('now'),datetime('now'))"
    ).run(String(name).trim(), color, soldAt || null, isFuel, main_category_id || null, mainCatSyncId, fromHq ? 1 : 0, randomUUID(), tenantId, branchId, deviceId);
    const row = db.prepare('SELECT * FROM categories WHERE id = ?').get(info.lastInsertRowid);
    if (fromHq) {
      try { pushCategoryToBranches(row, { listTenants, getTenantDb }); } catch (_) { /* best-effort */ }
    }
    res.status(201).json(row);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/:id', auth, (req, res) => {
  try {
    const { name, color, main_category_id } = req.body;
    if (!String(name || '').trim()) return res.status(400).json({ error: 'Give the category a name.' });
    const soldAt = soldAtOf(req.body.sold_at);
    if (soldAt === false) return res.status(400).json({ error: 'Sold at must be fuel stations or shops.' });
    const existing = db.prepare('SELECT id, is_hq_owned, sync_id, sold_at, is_fuel FROM categories WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Category not found' });
    // 2026-12-09 — "both" is no longer chosen; a category that already has it
    // (or none) keeps it until someone picks fuel stations or shops.
    if (soldAt === 'both' && !['both', '', null, undefined].includes(existing.sold_at)) {
      return res.status(400).json({ error: 'Pick fuel stations or shops.', code: 'SOLD_AT_BOTH' });
    }
    const fromHq = isHqRequest(req);
    if (existing.is_hq_owned && !fromHq) {
      return res.status(403).json({ error: 'This category is managed by HQ and cannot be edited at the branch.' });
    }
    const mainCat = main_category_id ? db.prepare('SELECT sync_id FROM main_categories WHERE id = ?').get(main_category_id) : null;
    const mainCatSyncId = mainCat?.sync_id || null;
    // 2026-12-16 — is_fuel body value: accept only when sold_at is fuel; keep
    // the existing flag when the body doesn't send it (older edit dialogs).
    const nextSoldAt = soldAt === undefined ? (existing.sold_at || null) : soldAt;
    const bodyHasFuel = req.body.is_fuel !== undefined;
    const bodyFuel = (req.body.is_fuel === 1 || req.body.is_fuel === true || req.body.is_fuel === '1') ? 1 : 0;
    const nextIsFuel = bodyHasFuel ? (nextSoldAt === 'fuel' ? bodyFuel : 0) : Number(existing.is_fuel) || 0;
    // sold_at left out of the body keeps what the category had (older screens).
    db.prepare(
      "UPDATE categories SET name=?, color=?, sold_at=?, is_fuel=?, main_category_id=?, main_category_sync_id=?, updated_at=datetime('now'), synced=0 WHERE id=?"
    ).run(String(name).trim(), color, nextSoldAt, nextIsFuel, main_category_id || null, mainCatSyncId, req.params.id);
    const row = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
    if (fromHq) {
      try { pushCategoryToBranches(row, { listTenants, getTenantDb }); } catch (_) { /* best-effort */ }
    }
    res.json(row);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/all', auth, (req, res) => {
  try {
    db.transaction(() => {
      db.prepare("UPDATE products SET category_id = NULL, category_sync_id = NULL, synced=0, updated_at=datetime('now') WHERE category_id IS NOT NULL AND deleted_at IS NULL").run();
      db.prepare("UPDATE categories SET deleted_at=datetime('now'), updated_at=datetime('now'), synced=0 WHERE deleted_at IS NULL").run();
    })();
    res.json({ message: 'All categories deleted' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/import', auth, csvUpload.single('file'), withTenantDb, (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file provided' });
    const text = req.file.buffer.toString('utf8');
    const rows = parseCSV(text);
    const tenantId = syncConfig.getTenantId(req);
    const { branchId, deviceId } = syncConfig.getConfig();
    let imported = 0, skipped = 0;
    const insertStmt = db.prepare(
      "INSERT INTO categories (name, color, sync_id, tenant_id, branch_id, device_id, synced, created_at, updated_at) VALUES (?,?,?,?,?,?,0,datetime('now'),datetime('now'))"
    );
    const checkStmt = db.prepare("SELECT id FROM categories WHERE name = ? AND deleted_at IS NULL");
    db.transaction(() => {
      for (const row of rows) {
        const name = row.name?.trim();
        const color = row.color?.trim() || '#6b7280';
        if (!name) { skipped++; continue; }
        const existing = checkStmt.get(name);
        if (existing) { skipped++; continue; }
        insertStmt.run(name, color, randomUUID(), tenantId, branchId, deviceId);
        imported++;
      }
    })();
    res.json({ imported, skipped, message: `Imported ${imported} categories. Skipped ${skipped} (duplicates or empty).` });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Delete category — blocked if any product still uses it. Returns names of products.
router.delete('/:id', auth, (req, res) => {
  try {
    const cat = db.prepare('SELECT id, name, is_hq_owned, sync_id FROM categories WHERE id = ?').get(req.params.id);
    if (!cat) return res.status(404).json({ error: 'Category not found' });
    const fromHq = isHqRequest(req);
    if (cat.is_hq_owned && !fromHq) {
      return res.status(403).json({ error: 'This category is managed by HQ and cannot be deleted at the branch.' });
    }

    const usingProducts = db.prepare(
      "SELECT name FROM products WHERE category_id = ? AND deleted_at IS NULL ORDER BY name LIMIT 10"
    ).all(req.params.id);

    if (usingProducts.length > 0) {
      const totalCount = db.prepare("SELECT COUNT(*) AS c FROM products WHERE category_id = ? AND deleted_at IS NULL").get(req.params.id).c;
      const names = usingProducts.map(p => p.name).join(', ');
      const more = totalCount > usingProducts.length ? ` and ${totalCount - usingProducts.length} more` : '';
      return res.status(400).json({
        error: `Cannot delete category "${cat.name}" — it is used by ${totalCount} product(s): ${names}${more}. Reassign or delete those products first.`
      });
    }

    db.prepare("UPDATE categories SET deleted_at=datetime('now'), updated_at=datetime('now'), synced=0 WHERE id=?").run(req.params.id);
    if (fromHq) {
      const row = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
      try { pushCategoryToBranches(row, { listTenants, getTenantDb }); } catch (_) {}
    }
    res.json({ message: 'Category deleted' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
