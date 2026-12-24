// Profit Report — Shop | Fuel | Station total. Pure arithmetic shared by the
// screen and the A4 print, so both always show the same figures.
//
//   shop    = the stored daily profit (inventory/sales/range-summary), with the
//             credit-ticket fuel it contains moved out (it was shop revenue with
//             no cost behind it);
//   fuel    = closed shifts (/api/fuel-profit): metered litres × price, cost at
//             the frozen (or today's) average cost, shifts' cash short/over;
//   station = shop + fuel, with expenses (payment vouchers and loan interest)
//             taken once, at station level — they are not split by side.

const n = (v) => Number(v) || 0;
const r2 = (v) => Math.round(n(v) * 100) / 100;

// rows: { key, label, op, shop, fuel, station, total? }  null = not applicable
export function stationPL(range = {}, fuel = {}) {
  const f = fuel.totals || {};
  const credit = n(fuel.credit_in_shop);
  const shopSales = r2(n(range.revenue) - credit);
  const shopGross = r2(n(range.gross_profit) - credit);
  const fuelGross = r2(f.gross_profit);
  const expenses = r2(n(range.gross_profit) - n(range.net_profit));   // vouchers + loan interest
  const stationGross = r2(shopGross + fuelGross);
  const sum = (a, b) => r2(n(a) + n(b));

  const rows = [
    { key: 'sales', label: 'Sales', op: '', shop: shopSales, fuel: r2(f.revenue), station: sum(shopSales, f.revenue) },
    { key: 'cost', label: 'Cost of sales', op: '−', shop: r2(range.cogs), fuel: r2(f.cost), station: sum(range.cogs, f.cost) },
    { key: 'damages', label: 'Damages', op: '−', shop: r2(range.damages), fuel: null, station: r2(range.damages) },
    { key: 'rebates', label: 'Supplier rebates', op: '+', shop: r2(range.supplier_rebates), fuel: null, station: r2(range.supplier_rebates) },
    { key: 'stock', label: 'Stock variance', op: '±', shop: r2(range.diff_value), fuel: null, station: r2(range.diff_value) },
    { key: 'cash', label: 'Cash short / over', op: '±', shop: r2(range.cash_difference), fuel: r2(f.cash_variance), station: sum(range.cash_difference, f.cash_variance) },
    // 2026-12-24 — fuel stock variance (dip adjustments valued at WAC). Fuel
    // column only; shop has no tank so it stays null. Row hides itself on
    // shop-only businesses because stationPL callers skip all-null-value rows.
    { key: 'fuelvar', label: 'Fuel stock variance', op: '±', shop: null, fuel: r2(f.dip_variance_value), station: r2(f.dip_variance_value), fuelOnly: true },
    { key: 'gross', label: 'Gross profit', op: '=', shop: shopGross, fuel: fuelGross, station: stationGross, total: true },
    { key: 'expenses', label: 'Expenses & loan interest', op: '−', shop: null, fuel: null, station: expenses },
    { key: 'net', label: 'Net profit', op: '=', shop: null, fuel: null, station: r2(stationGross - expenses), total: true },
  ];
  const stationSales = rows[0].station;
  return {
    rows,
    credit,
    net: rows[rows.length - 1].station,
    gross: stationGross,
    sales: stationSales,
    grossMargin: stationSales > 0 ? stationGross / stationSales : null,
    shopShare: stationSales > 0 ? shopSales / stationSales : null,
  };
}

// Month to date: the stored monthly shop figures + the month's fuel.
export function stationMonth(monthly = {}, fuelMonth = {}) {
  const f = fuelMonth.totals || {};
  const credit = n(fuelMonth.credit_in_shop);
  return {
    sales: r2(n(monthly.total_revenue) - credit + n(f.revenue)),
    gross: r2(n(monthly.gross_profit) - credit + n(f.gross_profit)),
    net: r2(n(monthly.net_profit) - credit + n(f.gross_profit)),
    litres: n(f.litres),
    stockDifference: r2(monthly.total_difference),
    // Each side on its own, for the Fuel / Shop views (scopeView below).
    shopSales: r2(n(monthly.total_revenue) - credit),
    shopGross: r2(n(monthly.gross_profit) - credit),
    fuelSales: r2(f.revenue),
    fuelGross: r2(f.gross_profit),
  };
}

// First day of the month of `ymd`, and the month's last day capped at `today`.
export function monthRange(ymd, today) {
  const m = String(ymd || today).slice(0, 7);
  const [y, mo] = m.split('-').map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  return { from: `${m}-01`, to: today && last > today ? today : last };
}

// Quick ranges for the date bar (business dates, YYYY-MM-DD).
export function quickRanges(today) {
  const d = new Date(`${today}T00:00:00Z`);
  const iso = (x) => x.toISOString().slice(0, 10);
  const add = (days) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + days); return iso(x); };
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  const firstThis = `${today.slice(0, 7)}-01`;
  const lastPrev = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0));
  return [
    { key: 'today', label: 'Today', from: today, to: today },
    { key: 'yesterday', label: 'Yesterday', from: add(-1), to: add(-1) },
    { key: 'week', label: 'This week', from: add(-dow), to: today },
    { key: 'month', label: 'This month', from: firstThis, to: today },
    { key: 'lastmonth', label: 'Last month', from: `${iso(lastPrev).slice(0, 7)}-01`, to: iso(lastPrev) },
  ];
}

// Bar length for a grade's margin per litre (0–100), against the best grade.
export function marginBar(value, best) {
  const v = n(value), b = n(best);
  if (!(b > 0) || v <= 0) return 0;
  return Math.max(4, Math.min(100, Math.round((v / b) * 100)));
}

// ── Fuel | Shop | Whole station views (decision 2026-12-07) ───────────────
// A shop sees only the shop: no Fuel column, no litres, no "fuel K0.00".
// A fuel station switches between Fuel, Shop and the Whole station; Fuel and
// Shop never show the other side's money. Expenses are not split by side
// (they are taken once, at station level), so a fuel station's Fuel and Shop
// views stop at gross profit; a shop's own view goes down to net profit,
// because there everything is the shop's.
//   scope: 'fuel' | 'shop' | 'station'   kind: 'fuel' | 'shop' | 'hq'
// Returns what the page and the print draw:
//   { title, columns, rows: [{ key, label, op, total, values: { col: v } }],
//     kpis: [{ key, label, value, kind: 'money'|'litres'|'perLitre', signed, sub }],
//     month: [{ label, value, kind, signed }], showGrades, netShown }
export function scopeView({ pl, month = {}, fuelTotals = {}, fuelShifts = 0, scope, kind }) {
  const ft = fuelTotals || {};
  // 2026-12-15 — rows must expose r.shop / r.fuel / r.station at the top
  // level (that's what ProfitReport.js's cell(r.shop, r) etc. read). The old
  // shape put the value under r.values.<col>, so every scoped breakdown
  // column rendered "—" on a shop or fuel branch. On a shop-only branch, the
  // table reads r.station, so we mirror the chosen column's value into
  // station too. Fuel scope does the same with r.fuel.
  const rowsOf = (col, keys) => pl.rows.filter((r) => keys.includes(r.key)).map((r) => {
    // A shop branch's own net/expenses rows are the station's.
    const v = r[col] != null ? r[col] : (kind === 'shop' && col === 'shop' ? r.station : null);
    return {
      key: r.key, label: r.label, op: r.op, total: !!r.total,
      shop:    col === 'shop'    ? v : null,
      fuel:    col === 'fuel'    ? v : null,
      station: v,                       // shopOnly table reads this one
      values:  { [col]: v },            // kept for any caller still reading the old shape
    };
  });
  const shopRow = (k) => pl.rows.find((r) => r.key === k) || {};
  const margin = (gross, sales) => (sales > 0 ? gross / sales : null);

  if (scope === 'shop') {
    const shopBranch = kind === 'shop';
    const keys = ['sales', 'cost', 'damages', 'rebates', 'stock', 'cash', 'gross', ...(shopBranch ? ['expenses', 'net'] : [])];
    const sales = n(shopRow('sales').shop);
    const gross = n(shopRow('gross').shop);
    return {
      title: shopBranch ? 'The shop' : 'Shop only',
      columns: ['shop'],
      rows: rowsOf('shop', keys),
      kpis: [
        shopBranch
          ? { key: 'net', label: 'Net profit', value: pl.net, kind: 'money', signed: true, sub: { text: 'after expenses & loan interest', value: shopRow('expenses').station } }
          : { key: 'gross', label: 'Shop gross profit', value: gross, kind: 'money', signed: true, sub: { text: 'expenses are for the whole station' } },
        { key: 'sales', label: 'Shop sales', value: sales, kind: 'money' },
        { key: 'margin', label: 'Gross margin', value: margin(gross, sales), kind: 'percent', sub: { text: 'of shop sales' } },
        { key: 'stock', label: 'Stock variance', value: n(shopRow('stock').shop), kind: 'money', signed: true },
      ],
      month: [
        { label: 'Shop sales', value: month.shopSales, kind: 'money' },
        { label: 'Shop gross profit', value: month.shopGross, kind: 'money', signed: true },
        ...(shopBranch ? [{ label: 'Net profit', value: month.net, kind: 'money', signed: true }] : []),
        { label: 'Stock difference', value: month.stockDifference, kind: 'money', signed: true },
      ],
      showGrades: false,
      netShown: shopBranch,
    };
  }
  if (scope === 'fuel') {
    const sales = n(shopRow('sales').fuel);
    const gross = n(shopRow('gross').fuel);
    return {
      title: 'Fuel only',
      columns: ['fuel'],
      rows: rowsOf('fuel', ['sales', 'cost', 'cash', 'gross']),
      kpis: [
        { key: 'gross', label: 'Fuel gross profit', value: gross, kind: 'money', signed: true, sub: { text: 'expenses are for the whole station' } },
        { key: 'sales', label: 'Fuel sales', value: sales, kind: 'money' },
        { key: 'perLitre', label: 'Fuel margin per litre', value: n(ft.litres) > 0 ? ft.margin_per_litre : null, kind: 'perLitre', signed: true,
          sub: { text: n(ft.litres) > 0 ? `${fuelShifts} ${fuelShifts === 1 ? 'shift' : 'shifts'}` : 'no closed shifts in this period' } },
        { key: 'litres', label: 'Litres sold', value: n(ft.litres), kind: 'litres' },
      ],
      month: [
        { label: 'Fuel sales', value: month.fuelSales, kind: 'money' },
        { label: 'Fuel gross profit', value: month.fuelGross, kind: 'money', signed: true },
        { label: 'Fuel sold', value: month.litres, kind: 'litres' },
      ],
      showGrades: true,
      netShown: false,
    };
  }
  // Whole station: as before. Expose r.shop / r.fuel / r.station at the
  // top level (same shape as the scoped rows above and what the page reads).
  return {
    title: 'Shop, fuel and the whole station',
    columns: ['shop', 'fuel', 'station'],
    rows: pl.rows.map((r) => ({
      key: r.key, label: r.label, op: r.op, total: !!r.total,
      shop: r.shop, fuel: r.fuel, station: r.station,
      values: { shop: r.shop, fuel: r.fuel, station: r.station },
    })),
    kpis: null, // the page keeps its station headline (with the shop / fuel split bar)
    month: [
      { label: 'Station sales', value: month.sales, kind: 'money' },
      { label: 'Station gross profit', value: month.gross, kind: 'money', signed: true },
      { label: 'Station net profit', value: month.net, kind: 'money', signed: true },
      { label: 'Fuel sold', value: month.litres, kind: 'litres' },
      { label: 'Stock difference (shop)', value: month.stockDifference, kind: 'money', signed: true },
    ],
    showGrades: true,
    netShown: true,
  };
}
