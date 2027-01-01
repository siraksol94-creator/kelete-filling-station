const router = require('express').Router();
const db = require('../config/database');
const { auth, readOnlyGuard } = require('../middleware/auth');

// UTC dates fix: an order's day is its business day in Zambia (UTC+2) —
// business_date (migration 10), or the day older orders always showed.
const ORDER_DAY = "COALESCE(business_date, DATE(created_at))";
const TODAY = "DATE('now', '+120 minutes')";

router.get('/', auth, readOnlyGuard, (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    const todaySales = db.prepare(
      `SELECT COALESCE(SUM(total_amount),0) AS total FROM orders WHERE ${ORDER_DAY} = ${TODAY} AND (status IS NULL OR status != 'Reversed') AND tenant_id = ?`
    ).get(tenantId);
    const totalOrders = db.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE (status IS NULL OR status != 'Reversed') AND tenant_id = ?").get(tenantId);
    const weeklyRevenue = db.prepare(
      `SELECT COALESCE(SUM(total_amount),0) AS total FROM orders WHERE ${ORDER_DAY} >= DATE('now', '+120 minutes', '-7 days') AND (status IS NULL OR status != 'Reversed') AND tenant_id = ?`
    ).get(tenantId);
    const totalCustomers = db.prepare('SELECT COUNT(*) AS cnt FROM customers WHERE tenant_id = ?').get(tenantId);

    // v1.13.156 — stock value replaces the customer count on the dashboard.
    //
    // Value AT COST is the real answer to "what is my stock worth" — it is what
    // the business paid for what is sitting in the depot. The cost chain is the
    // same one profitHelper and the cost_at_sale trigger use:
    //     avg_cost_price (WAC from GRNs) -> cost_price -> 0
    //
    // Retail comes back alongside it, and so does a count of items holding
    // stock with NO cost at all. That count matters right now: every depot's
    // opening balance was loaded with cost 0, so a cost figure of K0 is
    // CORRECT and would otherwise read as a broken card. The card can then say
    // why instead of showing a bare zero.
    const stockValue = db.prepare(`
      SELECT
        COALESCE(SUM(COALESCE(NULLIF(p.avg_cost_price, 0), NULLIF(p.cost_price, 0), 0)
                     * COALESCE(p.current_stock, 0)), 0) AS at_cost,
        COALESCE(SUM(COALESCE(p.selling_price, 0) * COALESCE(p.current_stock, 0)), 0) AS at_retail,
        SUM(CASE WHEN COALESCE(p.current_stock, 0) > 0
                  AND COALESCE(NULLIF(p.avg_cost_price, 0), NULLIF(p.cost_price, 0), 0) = 0
                 THEN 1 ELSE 0 END) AS items_without_cost,
        SUM(CASE WHEN COALESCE(p.current_stock, 0) > 0 THEN 1 ELSE 0 END) AS items_in_stock
      FROM products p
      WHERE p.deleted_at IS NULL AND p.tenant_id = ?
    `).get(tenantId);
    const topProducts = db.prepare(
      `SELECT oi.product_name, SUM(oi.quantity) AS units_sold, SUM(oi.total_price) AS revenue
       FROM order_items oi
       JOIN orders o ON o.sync_id = oi.order_sync_id
       WHERE o.tenant_id = ? AND (o.status IS NULL OR o.status != 'Reversed')
       GROUP BY oi.product_name ORDER BY revenue DESC LIMIT 5`
    ).all(tenantId);
    const lowStock = db.prepare(
      // 2026-12-09 — fuel items are stocked in the tanks (Tanks screen), not on a shelf
      // and not the other kind of branch's items (HQ's catalogue holds them here at 0)
      // LIKE '<kind>%' matches both the code ('shop'/'fuel') and the display
      // label ('Shops'/'Fuel stations') that older writers may have saved.
      `SELECT p.name, p.current_stock, p.unit, p.min_stock FROM products p
       WHERE p.current_stock <= p.min_stock AND p.tenant_id = ?
         AND COALESCE(p.category_id, 0) NOT IN (SELECT id FROM categories WHERE is_fuel = 1
                                                 OR LOWER(COALESCE(sold_at, '')) LIKE ? || '%')
       ORDER BY p.current_stock ASC LIMIT 5`
    ).all(tenantId, (() => {
      try { return String(db.prepare('SELECT business_type FROM business_settings ORDER BY id ASC LIMIT 1').get()?.business_type || '').toLowerCase() === 'grocery' ? 'fuel' : 'shop'; }
      catch (_) { return 'shop'; }
    })());
    const salesByCategory = db.prepare(
      `SELECT c.name AS category, COALESCE(SUM(oi.total_price),0) AS total
       FROM order_items oi
       JOIN orders o ON o.sync_id = oi.order_sync_id
       JOIN products p ON oi.product_sync_id = p.sync_id
       JOIN categories c ON p.category_sync_id = c.sync_id
       WHERE o.tenant_id = ? AND (o.status IS NULL OR o.status != 'Reversed')
       GROUP BY c.name ORDER BY total DESC`
    ).all(tenantId);
    const salesTrend = db.prepare(
      `SELECT ${ORDER_DAY} AS date, COALESCE(SUM(total_amount),0) AS total
       FROM orders WHERE ${ORDER_DAY} >= DATE('now', '+120 minutes', '-7 days') AND (status IS NULL OR status != 'Reversed') AND tenant_id = ?
       GROUP BY ${ORDER_DAY} ORDER BY date`
    ).all(tenantId);

    // F5 (decision 2026-11-18) — forecourt fuel in the figures: revenue from
    // CLOSED shifts by trading day (credit tickets excluded: they are already
    // orders, counted above), and fuel in the tanks at weighted-average cost.
    const fa = require('../services/fuelAccounting');
    const bt = require('../config/businessTime');
    const today = bt.businessDate();
    const weekStart = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86400000).toISOString().slice(0, 10);
    let fuelByDay = {}, fuelStock = { atCost: 0, atRetail: 0, litres: 0, tanksWithoutCost: 0 };
    try { fuelByDay = fa.fuelRevenueByDay(db, weekStart, today); fuelStock = fa.fuelStockValue(db); }
    catch (_) { /* no fuel tables on this database */ }
    const fuelToday = fuelByDay[today] || 0;
    const fuelWeek = Object.values(fuelByDay).reduce((a, b) => a + b, 0);
    const trend = new Map(salesTrend.map(r => [r.date, { date: r.date, total: Number(r.total) || 0 }]));
    for (const [day, amount] of Object.entries(fuelByDay)) {
      const row = trend.get(day) || { date: day, total: 0 };
      row.total += amount; row.fuel = amount; trend.set(day, row);
    }
    const salesTrendAll = [...trend.values()].sort((a, b) => a.date.localeCompare(b.date));

    // UX-4 — Shop & stock, with fuel kept out of it. Fuel credit tickets are
    // orders numbered FUEL-…; they belong to fuel, not the shop.
    const NOT_FUEL = "COALESCE(order_number, '') NOT LIKE 'FUEL-%'";
    const LIVE = "(status IS NULL OR status != 'Reversed') AND deleted_at IS NULL";
    const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
    const shopToday = db.prepare(`SELECT COALESCE(SUM(total_amount),0) AS total, COUNT(*) AS n FROM orders
      WHERE ${ORDER_DAY} = ? AND ${LIVE} AND ${NOT_FUEL} AND tenant_id = ?`).get(today, tenantId);
    const fuelCreditToday = db.prepare(`SELECT COALESCE(SUM(total_amount),0) AS total FROM orders
      WHERE ${ORDER_DAY} = ? AND ${LIVE} AND NOT (${NOT_FUEL}) AND tenant_id = ?`).get(today, tenantId).total;
    const shopWeek = db.prepare(`SELECT ${ORDER_DAY} AS date, COALESCE(SUM(total_amount),0) AS total FROM orders
      WHERE ${ORDER_DAY} > ? AND ${ORDER_DAY} <= ? AND ${LIVE} AND ${NOT_FUEL} AND tenant_id = ?
      GROUP BY ${ORDER_DAY} ORDER BY date`).all(day(7), today, tenantId);
    const top7 = db.prepare(`SELECT oi.product_name AS name, SUM(oi.quantity) AS units, SUM(oi.total_price) AS revenue
      FROM order_items oi JOIN orders o ON o.sync_id = oi.order_sync_id
      WHERE COALESCE(o.business_date, DATE(o.created_at)) > ? AND (o.status IS NULL OR o.status != 'Reversed') AND o.deleted_at IS NULL
        AND COALESCE(o.order_number, '') NOT LIKE 'FUEL-%' AND o.tenant_id = ?
      GROUP BY oi.product_name ORDER BY revenue DESC LIMIT 5`).all(day(7), tenantId);
    const categories30 = db.prepare(`SELECT c.name AS category, COALESCE(SUM(oi.total_price),0) AS total
      FROM order_items oi JOIN orders o ON o.sync_id = oi.order_sync_id
      JOIN products p ON oi.product_sync_id = p.sync_id JOIN categories c ON p.category_sync_id = c.sync_id
      WHERE COALESCE(o.business_date, DATE(o.created_at)) > ? AND (o.status IS NULL OR o.status != 'Reversed') AND o.deleted_at IS NULL
        AND COALESCE(o.order_number, '') NOT LIKE 'FUEL-%' AND o.tenant_id = ?
      GROUP BY c.name ORDER BY total DESC LIMIT 8`).all(day(30), tenantId);
    // 2026-12-09 — fuel items (category Fuel, = fuel grades) are not shelf stock either.
    const SHELF = "p.deleted_at IS NULL AND p.tenant_id = ? AND COALESCE(p.code, '') NOT LIKE 'FUEL-%'"
      + " AND COALESCE(p.category_id, 0) NOT IN (SELECT id FROM categories WHERE is_fuel = 1)";
    const stockHealth = db.prepare(`SELECT
        SUM(CASE WHEN COALESCE(p.current_stock,0) <= 0 THEN 1 ELSE 0 END) AS out,
        SUM(CASE WHEN COALESCE(p.current_stock,0) > 0 AND COALESCE(p.min_stock,0) > 0 AND p.current_stock <= p.min_stock THEN 1 ELSE 0 END) AS low,
        COUNT(*) AS total
      FROM products p WHERE ${SHELF}`).get(tenantId);
    const runningLow = db.prepare(`SELECT p.name, p.current_stock AS stock, p.min_stock AS min, p.unit FROM products p
      WHERE ${SHELF} AND COALESCE(p.min_stock,0) > 0 AND p.current_stock <= p.min_stock
      ORDER BY (CASE WHEN p.min_stock > 0 THEN p.current_stock * 1.0 / p.min_stock ELSE 0 END), p.name LIMIT 6`).all(tenantId);
    const shopSales = Number(shopToday.total) || 0;
    const shop = {
      today: { sales: shopSales, orders: shopToday.n || 0, basket: shopToday.n ? Math.round((shopSales / shopToday.n) * 100) / 100 : 0 },
      week: shopWeek.map((r) => ({ date: r.date, total: Number(r.total) || 0 })),
      top7: top7.map((r) => ({ name: r.name, units: Number(r.units) || 0, revenue: Number(r.revenue) || 0 })),
      categories30: categories30.map((r) => ({ category: r.category, total: Number(r.total) || 0 })),
      stock: {
        total: stockHealth.total || 0, out: stockHealth.out || 0, low: stockHealth.low || 0,
        healthy: Math.max(0, (stockHealth.total || 0) - (stockHealth.out || 0) - (stockHealth.low || 0)),
        atCost: stockValue.at_cost || 0, atRetail: stockValue.at_retail || 0,
      },
      runningLow: runningLow.map((r) => ({ ...r, stock: Number(r.stock) || 0, min: Number(r.min) || 0 })),
    };
    const takings = { fuel: fuelToday + (Number(fuelCreditToday) || 0), shop: shopSales };
    takings.total = takings.fuel + takings.shop;

    // UX-3 — the station's day for the Dashboard cockpit (null on a shop-only branch).
    let station = null;
    try { station = require('../services/stationOverview').stationToday(db, today); }
    catch (_) { station = null; }

    res.json({
      todaySales: parseFloat(todaySales.total) + fuelToday,
      todayFuelSales: fuelToday,
      totalOrders: totalOrders.cnt,
      weeklyRevenue: parseFloat(weeklyRevenue.total) + fuelWeek,
      totalCustomers: totalCustomers.cnt,
      // Kept alongside so nothing that already reads totalCustomers breaks.
      stockValue: {
        atCost:           (stockValue.at_cost || 0) + fuelStock.atCost,
        atRetail:         (stockValue.at_retail || 0) + fuelStock.atRetail,
        itemsWithoutCost: stockValue.items_without_cost || 0,
        itemsInStock:     stockValue.items_in_stock || 0,
        fuel:             fuelStock,   // tanks at weighted-average cost (included above)
      },
      topProducts,
      lowStock,
      salesByCategory,
      salesTrend: salesTrendAll,
      station,
      fuelStockLitres: fuelStock.litres || 0,
      takings,
      shop,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
