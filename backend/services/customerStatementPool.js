// Pool-wide customer statement: every order + payment for one customer across
// every branch of the same kind, plus HQ-side payments. Each returned row
// carries branch_slug and branch_name so the UI can show a "Served at / Paid
// at" column and offer a branch filter.
//
// Visibility is pool-only (shops see shops, fuel sees fuel) — same rule the
// customer mirror itself follows (services/customerPool.js).

const { listTenants } = require('../config/masterDb');
const { getTenantDb } = require('../config/tenantDb');
const { branchKindBySlug } = require('./customerPool');

function nameFromSettings(bdb, slug) {
  try {
    const b = bdb.prepare('SELECT business_name FROM business_settings ORDER BY id ASC LIMIT 1').get();
    if (b?.business_name) return b.business_name;
  } catch (_) {}
  return slug;
}

function readBranchRows(slug, syncId) {
  let bdb;
  try { bdb = getTenantDb(slug); } catch (_) { return null; }

  const customer = bdb.prepare('SELECT * FROM customers WHERE sync_id = ? AND deleted_at IS NULL').get(syncId);
  if (!customer) return null;

  const branchName = nameFromSettings(bdb, slug);

  const orders = bdb.prepare(`
    SELECT id, order_number,
           total_amount AS amount,
           total_amount, COALESCE(amount_received, 0) AS cash_at_sale,
           COALESCE(cash_received, 0)  AS cash_received,
           COALESCE(momo_received, 0)  AS momo_received,
           COALESCE(bank_received, 0)  AS bank_received,
           created_at AS date, 'order' AS type
      FROM orders
     WHERE deleted_at IS NULL AND (status IS NULL OR status != 'Reversed')
       AND customer_sync_id = ?
  `).all(syncId);

  const openingRows = (parseFloat(customer.opening_balance) || 0) !== 0 ? [{
    id: 0, order_number: null,
    amount: parseFloat(customer.opening_balance) || 0,
    total_amount: parseFloat(customer.opening_balance) || 0,
    cash_at_sale: 0, cash_received: 0, momo_received: 0, bank_received: 0,
    date: '1970-01-01 00:00:00',
    type: 'opening',
    branch_slug: slug, branch_name: branchName,
  }] : [];

  const arPayments = bdb.prepare(`
    SELECT cp.id, NULL AS order_number, -cp.amount AS amount,
           cp.payment_date AS date, 'payment' AS type,
           cp.payment_method, cp.reference, cp.notes, 'manual' AS source,
           (SELECT cr.receipt_number FROM cash_receipts cr
             WHERE cr.sync_id = cp.cash_receipt_sync_id AND cr.deleted_at IS NULL
             LIMIT 1) AS receipt_number
      FROM customer_payments cp
     WHERE cp.deleted_at IS NULL AND cp.customer_sync_id = ?
  `).all(syncId);

  const posPayments = orders
    .filter(o => parseFloat(o.cash_at_sale) > 0.001)
    .map(o => {
      const methods = ['cash_received', 'momo_received', 'bank_received'].filter(k => parseFloat(o[k]) > 0);
      const method = methods.length > 1 ? 'Mixed'
        : methods[0] === 'cash_received' ? 'Cash'
        : methods[0] === 'momo_received' ? 'Mobile Money'
        : methods[0] === 'bank_received' ? 'Bank Transfer'
        : 'Cash';
      const capped = Math.min(parseFloat(o.cash_at_sale), parseFloat(o.total_amount));
      return {
        id: -o.id, order_id: o.id, order_number: null,
        amount: -capped,
        date: (o.date || '').slice(0, 10),
        type: 'payment', payment_method: method,
        reference: o.order_number, notes: 'Paid at sale',
        cash_amount: parseFloat(o.cash_received || 0),
        bank_amount: parseFloat(o.bank_received || 0),
        momo_amount: parseFloat(o.momo_received || 0),
        source: 'pos',
        branch_slug: slug, branch_name: branchName,
      };
    });

  // eslint-disable-next-line no-unused-vars
  const ordersClean = orders.map(({ cash_received, momo_received, bank_received, ...rest }) => ({ ...rest, branch_slug: slug, branch_name: branchName }));
  const arPaymentsTagged = arPayments.map(p => ({ ...p, branch_slug: slug, branch_name: branchName }));

  return { customer, lines: [...openingRows, ...ordersClean, ...arPaymentsTagged, ...posPayments] };
}

// Returns { customer, branches: [{slug,name,kind}], entries, outstanding }.
// The customer object is taken from the FIRST branch where it is found
// (they all share the same sync_id); each entry has branch_slug/branch_name.
function buildPoolStatement(syncId) {
  const tenants = (listTenants() || []).filter(t => Number(t.is_active ?? 1) === 1 && String(t.slug || '').toLowerCase() !== 'local-only');
  let customer = null;
  const branches = [];
  const entries = [];
  const seenSlugs = new Set();

  // First pass: find the customer and collect pool branches.
  const homeHits = [];
  for (const t of tenants) {
    const slug = String(t.slug).toLowerCase();
    const r = readBranchRows(slug, syncId);
    if (!r) continue;
    if (!customer) customer = r.customer;
    homeHits.push({ slug, rows: r.lines, cust: r.customer });
  }
  if (!customer) return null;

  // Determine the pool kind from the customer's home branch (if resolvable)
  // or any branch where they appear.
  let poolKind = null;
  const homeSlug = String(customer.home_branch_slug || '').toLowerCase();
  if (homeSlug) poolKind = branchKindBySlug(homeSlug);
  if (!poolKind && homeHits.length) poolKind = branchKindBySlug(homeHits[0].slug);

  // Filter contributions to the pool kind so a stray mirror in the wrong kind
  // does not leak into the statement.
  for (const h of homeHits) {
    const k = branchKindBySlug(h.slug);
    if (poolKind && k && k !== poolKind) continue;
    entries.push(...h.rows);
    if (!seenSlugs.has(h.slug)) {
      seenSlugs.add(h.slug);
      branches.push({ slug: h.slug, name: (h.rows[0] && h.rows[0].branch_name) || h.slug, kind: k || null });
    }
  }

  entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let running = 0;
  entries.forEach(e => { running += parseFloat(e.amount); e.running_balance = running; });

  return { customer, pool_kind: poolKind, branches, entries, outstanding: running };
}

module.exports = { buildPoolStatement };
