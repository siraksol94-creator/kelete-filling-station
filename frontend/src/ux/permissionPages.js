// The pages on Users → Permissions, and how a person's saved rights are read.
// Pure; tested in tests/ux/permissionPages.test.js, which also checks that
// every page in the side menu is listed here.

export const ACTIONS = ['View', 'Add', 'Edit', 'Delete'];

// v1.13.27 — each page carries a `context` tag matching where it renders
// in the sidebar: 'hq' (only on the bare HQ host), 'branch' (only on a
// per-branch subdomain), 'both' (renders in both places). The Permissions
// modal filters the visible list based on isHqHost() so an HQ admin
// doesn't see irrelevant branch toggles and vice versa.
export const PAGE_GROUPS = [
  {
    // HR & Payroll (2026-12-07): salaries, shortages deducted from pay,
    // advances, leave. Nobody but Administrators unless ticked here.
    group: 'HR',
    pages: [
      { key: 'HR', label: 'HR & Payroll (staff, salaries, payslips)', context: 'both' },
      { key: 'HRApprove', label: 'HR & Payroll: approve the branches', context: 'hq' },
      { key: 'HRPay', label: 'HR & Payroll: Accounts, pays what HQ approved', context: 'hq' },
    ],
  },
  {
    group: 'Dashboard',
    pages: [
      // Landing page for HQ operators — cross-branch snapshot. Ungated
      // by default (visible to any HQ user); this permission lets an
      // admin restrict it to specific staff (e.g. hide from stock-only
      // clerks who shouldn't see cross-branch revenue).
      { key: 'HQOverview', label: 'HQ Overview', context: 'hq' },
    ],
  },
  {
    // 2026-12-30 — each fuel page has its own right. The old single "Fuel"
    // right still opens all of them (AuthContext, middleware/permissions.js)
    // and becomes these ticks when the person's permissions are next saved.
    // Fuel Grades (prices) stays with Administrators.
    //
    // 2027-01-01 — split FuelTanks (4 pages under one toggle) into TankDips,
    // TankLedger, FuelBinCard and TankConfig, and FuelCredit (2 pages under
    // one toggle) into CreditSales and FleetCustomers. Legacy perms are
    // expanded by expandOldPerms() below so existing users keep full access.
    group: 'Fuel Station',
    pages: [
      { key: 'FuelShifts',      label: 'Attendant Shifts',                                            context: 'branch', forecourt: true },
      { key: 'CreditSales',     label: 'Credit Sales',                                                context: 'branch', forecourt: true },
      { key: 'FleetCustomers',  label: 'Fleet Customers (credit account holders)',                    context: 'branch', forecourt: true },
      { key: 'FuelCard',        label: '1Card Sales',                                                 context: 'branch', forecourt: true },
      { key: 'FuelDiscount',    label: 'Discount Sales (cut-price fuel, no receivable)',              context: 'branch', forecourt: true },
      { key: 'FuelInternal',    label: 'Internal Use (fuel for station — genset, workshop, demos)',   context: 'branch', forecourt: true },
      { key: 'FuelRtt',         label: 'RTT Returns (calibration test — pump out and back)',          context: 'branch', forecourt: true },
      { key: 'FuelCashReport',  label: 'Fuel Cash Report',                                            context: 'branch', forecourt: true },
      { key: 'FuelDeliveries',  label: 'Fuel Deliveries (Managers and Supervisors only)',             context: 'branch', forecourt: true },
      { key: 'TankDips',        label: 'Tank Dips (daily dip readings)',                              context: 'branch', forecourt: true },
      { key: 'TankLedger',      label: 'Tank Ledger (movements history)',                             context: 'branch', forecourt: true },
      { key: 'FuelBinCard',     label: 'Fuel Bin Card',                                               context: 'branch', forecourt: true },
      { key: 'TankConfig',      label: 'Tanks — configure (capacity, grade, vessels)',                context: 'branch', forecourt: true },
      { key: 'FuelPumps',       label: 'Pumps & Nozzles (Managers and Supervisors only)',             context: 'branch', forecourt: true },
    ],
  },
  {
    group: 'Sales',
    pages: [
      // Branch-side
      { key: 'POS',            label: 'POS (Point of Sale)',           context: 'branch' },
      // Cashier/Dispatch appear only when workflow_mode enables the split.
      { key: 'Cashier',        label: 'Cashier station',               context: 'branch' },
      { key: 'Dispatch',       label: 'Dispatch station',              context: 'branch' },
      { key: 'SalesReport',    label: 'Sales Report',                  context: 'branch' },
      { key: 'SalesInventory', label: 'Sales Inventory',               context: 'branch' },
      { key: 'CashReport',     label: 'Cash Report',                   context: 'branch' },
      // 2027-01-02 — reopen a closed shop shift (e.g., cashier saved the
      // Cash Report by mistake and wants to keep selling under the same
      // shift). Separate grant because the default cashier should not
      // have it; admin / manager do.
      { key: 'ReopenShopShift', label: 'Reopen closed shop shift',      context: 'branch' },
      { key: 'SalesBinCard',   label: 'Sales Bin Card',                context: 'branch' },
      // 2026-09-03 — these two rendered off SalesReport / Inventory, so they
      // could not be granted or revoked on their own. Own keys now.
      { key: 'VATReport',      label: 'VAT Transaction Report (switched off)',        context: 'branch', retired: true },
      { key: 'SalesStockCard', label: 'Sales Stock Card',              context: 'branch' },
      // HQ-side
      { key: 'HQSalesReport',  label: 'HQ Sales Report',               context: 'hq' },
      { key: 'HQVatReport',    label: 'HQ VAT Transaction Report (switched off)',     context: 'hq', retired: true },
    ],
  },
  {
    group: 'Store',
    pages: [
      // Shared master data — visible on both sides (HQ edits, branch reads).
      { key: 'Items',                label: 'Items / Products',        context: 'both' },
      { key: 'Categories',           label: 'Categories and Units',    context: 'hq' },
      // Branch-side stock ops
      // 2026-09-03 — the branch list now mirrors the branch sidebar exactly.
      // Removed: SIV, Empty Returns, Bin Card, Stock Count, Expiry Report,
      // Stock Adjustments, GRN (legacy) and Production — none of them render
      // on a branch, so every tick against them did nothing.
      // Added: Quick Price, Opening Balance, Empty Vouchers, Incoming Stock
      // and Inter-Branch Transfers, which previously rode on Items/Inventory.
      { key: 'QuickPrice',           label: 'Quick Price',             context: 'branch' },
      { key: 'OpeningBalance',       label: 'Opening Balance',         context: 'branch' },
      { key: 'SalesReturns',         label: 'Sales Damages',           context: 'branch' },
      { key: 'EmptyVouchers',        label: 'Empty Vouchers (switched off)',          context: 'branch', retired: true },
      { key: 'StockReconciliation',  label: 'Stock Reconciliation',    context: 'branch' },
      { key: 'IncomingStock',        label: 'Incoming Stock',          context: 'branch' },
      { key: 'BranchTransfers',      label: 'Inter-Branch Transfers',  context: 'branch' },
      // HQ-side procurement + supervision
      { key: 'HQInventoryReport',    label: 'HQ Inventory',            context: 'hq' },
      { key: 'HQPurchases',          label: 'HQ Purchases',            context: 'hq' },
      { key: 'HQConfirmGrn',         label: 'Generate GRN (HQ)',       context: 'hq' },
      { key: 'HQGrnArchive',         label: 'GRN Archive',             context: 'hq' },
      { key: 'HQVariances',          label: 'Transit Variances',       context: 'hq' },
      { key: 'HQConfirmDamages',     label: 'Confirm Damages',         context: 'hq' },
    ],
  },
  {
    group: 'Accounting',
    pages: [
      // HQ-only
      { key: 'HQCashPosition',     label: 'HQ Cash Position',          context: 'hq' },
      // 2026-09-15 — was open to every HQ user with no gate.
      { key: 'HQConsolidatedProfit', label: 'HQ Consolidated Profit',  context: 'hq' },
      { key: 'AccountPayables',    label: 'Account Payables (view)',   context: 'hq' },
      // v1.13.30 — AP approval chain: 3 role-specific keys that gate the
      // corresponding action button on the AP page. Accounts clerk gets
      // APCheck, Finance Head gets APApprove, Main Cashier gets APPay.
      // 2026-09-06 — the Store Manager's delivery confirmation, in front of
      // the chain. Its own key so confirming and checking stay two people:
      // the person who agrees the delivery against the supplier's invoice is
      // not the person who then checks the payable.
      { key: 'APConfirm',          label: 'AP — Confirm Delivery (Store)', context: 'hq' },
      { key: 'APCheck',            label: 'AP — Check (Accounts)',     context: 'hq' },
      { key: 'APApprove',          label: 'AP — Approve (Finance)',    context: 'hq' },
      { key: 'APPay',              label: 'AP — Record Payment (Cashier)', context: 'hq' },
      // 2026-08-30 — the two read-only AP views, gated separately. Paid and
      // All expose what has already been settled and the full history across
      // every stage, which is not something every clerk who checks invoices
      // needs to see. Actions are unaffected: these two grant sight only.
      { key: 'APPaid',             label: 'AP — Paid tab (needs an AP tick above too)',             context: 'hq' },
      { key: 'APAll',              label: 'AP — All tab (needs an AP tick above too)',              context: 'hq' },
      // Both (shared money-in / money-out ledgers)
      { key: 'CashReceipt',        label: 'Cash Receipt (CR)',         context: 'both' },
      { key: 'PaymentVoucher',     label: 'Payment Voucher (PV)',      context: 'both' },
      { key: 'PvTypes',            label: 'PV Types (needs Payment Voucher too)',                  context: 'both' },
      { key: 'CashBook',           label: 'Cash Book',                 context: 'both' },
      // 2026-09-04 — a depot raises the credit note for damage it found on
      // its own delivery, so this cannot stay Administrator-only.
      { key: 'CreditNotes',        label: 'Credit Notes',              context: 'both' },
      { key: 'HQDeposits',         label: 'HQ Deposits (switched off)',               context: 'hq', retired: true },
      { key: 'CapitalAccount',     label: 'Capital Account',           context: 'hq'   },
      { key: 'DividendAccount',    label: 'Dividend Account',          context: 'hq'   },
      { key: 'Shareholders',       label: 'Shareholders',              context: 'hq'   },
      { key: 'LoanAccount',        label: 'Loan Account',              context: 'hq'   },
      // Only a branch that trades in two currencies has this screen.
      { key: 'FxRates',            label: 'Currency Rates',            context: 'branch', dualCurrency: true },
      // HQ keeps it under Accounting, a branch under Customers
      { key: 'AccountReceivables', label: 'Account Receivables',       context: 'both' },
      { key: 'ProfitReport',       label: 'Profit Report',             context: 'branch' },
    ],
  },
  {
    group: 'Suppliers & Customers',
    pages: [
      { key: 'HQSuppliers', label: 'HQ Suppliers', context: 'hq' },
      { key: 'Customers',   label: 'Customers',    context: 'both' },
    ],
  },
];

// ── Pages found in the routes (App.js) ───────────────────────────────────
// Screens of the older system: still in the code, off in the menu, left out of
// this list on purpose. Branch Prices comes with Items.
const NOT_OFFERED = ['GRN', 'SIV', 'Inventory', 'BinCard', 'StockAdjustment', 'StockCount', 'ExpiryReport', 'Suppliers', 'BranchPrices'];

// Reads <Route path element={<PermRoute perms={[…]}>…}> elements into
// [{ path, perms, hq }]. hqOnly is the component that keeps a page to HQ.
export const pagesInRoutes = (node, hqOnly, path = '', hq = false, out = []) => {
  if (Array.isArray(node)) node.forEach(n => pagesInRoutes(n, hqOnly, path, hq, out));
  else if (node && node.props) {
    const { props } = node;
    const at = props.path || path;
    const isHq = hq || node.type === hqOnly;
    if (Array.isArray(props.perms) && props.perms.length) out.push({ path: `/${at.replace(/^\//, '')}`, perms: props.perms, hq: isHq });
    pagesInRoutes(props.element, hqOnly, at, isHq, out);
    pagesInRoutes(props.children, hqOnly, at, isHq, out);
  }
  return out;
};

let registered = [];
export const registerPages = (routes, hqOnly) => { registered = pagesInRoutes(routes, hqOnly); };
export const registeredPages = () => registered;

// PAGE_GROUPS plus a "New pages" group for any right a page asks for that is
// not listed above, named after the page's address. Give it a proper name and
// place by adding it to PAGE_GROUPS.
export const allPageGroups = (pages = registered) => {
  const listed = new Set([...NOT_OFFERED, ...PAGE_GROUPS.flatMap(g => g.pages.map(p => p.key))]);
  const found = new Map();
  for (const { path, perms, hq } of pages) {
    for (const key of new Set(perms.filter(k => k.includes(':')).map(k => k.split(':')[0]))) {
      if (listed.has(key)) continue;
      const seen = found.get(key);
      if (seen) { if (!hq) seen.context = 'both'; continue; }
      const label = path.split('/').pop().replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());
      found.set(key, { key, label, context: hq ? 'hq' : 'both' });
    }
  }
  return found.size ? [...PAGE_GROUPS, { group: 'New pages', pages: [...found.values()] }] : PAGE_GROUPS;
};

const holds = (p, held) => ACTIONS.some(a => held.includes(`${p.key}:${a}`));

// Which pages are visible for the current context. Returns groups with
// only the relevant `pages` array — empty groups are filtered out so the
// modal doesn't render a stub header.
//   forecourt: false at a shop, which has no fuel screens
//   dualCurrency: true where the branch trades in two currencies
//   held: the rights ticked now. A `retired` page (its screen is off in the
//         menu) is listed only for someone who still has it, so it can be
//         taken away but not newly given.
export const filterGroupsForContext = (groups, isHq, { forecourt = true, dualCurrency = false, held = [] } = {}) =>
  groups
    .map(g => ({
      ...g,
      pages: g.pages.filter(p =>
        (p.context === 'both' || p.context === (isHq ? 'hq' : 'branch'))
        && (!p.forecourt || forecourt)
        && (!p.dualCurrency || dualCurrency || holds(p, held))
        && (!p.retired || holds(p, held))),
    }))
    .filter(g => g.pages.length > 0);

export const FUEL_PAGES = ['FuelShifts', 'CreditSales', 'FleetCustomers', 'FuelCard', 'FuelDiscount', 'FuelInternal', 'FuelRtt', 'FuelCashReport', 'FuelDeliveries', 'TankDips', 'TankLedger', 'FuelBinCard', 'TankConfig', 'FuelPumps'];

// Expands old flat permissions (e.g. 'GRN', 'Accounting') to new 'Page:Action' format
const LEGACY_EXPAND = {
  POS:        ['POS'],
  Sales:      ['SalesReport', 'SalesInventory', 'CashReport', 'SalesBinCard', 'HQSalesReport', 'HQVatReport'],
  Reports:    ['SalesReport', 'SalesInventory', 'CashReport', 'SalesBinCard', 'HQSalesReport', 'HQVatReport'],
  Stock:      ['Items', 'Categories', 'StockAdjustment', 'StockReconciliation', 'StockCount', 'Inventory', 'BinCard', 'ExpiryReport',
               'HQInventoryReport', 'HQPurchases', 'HQConfirmGrn', 'HQGrnArchive', 'HQVariances', 'HQConfirmDamages'],
  GRN:        ['GRN', 'ExpiryReport', 'HQConfirmGrn', 'HQGrnArchive'],
  SIV:        ['SIV', 'Production', 'SalesReturns'],
  Accounting: ['CashReceipt', 'PaymentVoucher', 'PvTypes', 'CashBook', 'HQDeposits', 'FxRates', 'AccountPayables', 'AccountReceivables',
               'CapitalAccount', 'DividendAccount', 'Shareholders', 'LoanAccount', 'ProfitReport', 'HQCashPosition', 'HQConsolidatedProfit',
               'APConfirm', 'APCheck', 'APApprove', 'APPay', 'APPaid', 'APAll'],
  Suppliers:  ['Suppliers', 'HQSuppliers'],
  Customers:  ['Customers'],
  Fuel:       FUEL_PAGES,
  HR:         ['HR'],
  // 2027-01-01 — legacy single-toggle fuel keys expand into their new per-page
  // keys. An existing user with FuelTanks:View keeps View on all 4 tank pages
  // after their next save; FuelCredit does the same for Credit Sales + Fleet.
  FuelTanks:  ['TankDips', 'TankLedger', 'FuelBinCard', 'TankConfig'],
  FuelCredit: ['CreditSales', 'FleetCustomers'],
};

// 2027-01-01 — page-level legacy keys that now cover multiple granular pages.
// A user saved with FuelTanks:View keeps View on every tank sub-page; same
// for FuelCredit → Credit Sales + Fleet Customers.
const PAGE_LEGACY_EXPAND = {
  FuelTanks:  ['TankDips', 'TankLedger', 'FuelBinCard', 'TankConfig'],
  FuelCredit: ['CreditSales', 'FleetCustomers'],
};

export const expandOldPerms = (perms) => {
  const result = new Set();
  for (const perm of perms) {
    if (perm.startsWith('Fuel:')) {
      FUEL_PAGES.forEach(page => result.add(`${page}:${perm.slice(5)}`));
    } else if (perm.includes(':')) {
      const [key, action] = perm.split(':');
      if (PAGE_LEGACY_EXPAND[key]) {
        PAGE_LEGACY_EXPAND[key].forEach(page => result.add(`${page}:${action}`));
      } else {
        result.add(perm);
      }
    } else if (LEGACY_EXPAND[perm]) {
      LEGACY_EXPAND[perm].forEach(page =>
        ACTIONS.forEach(action => result.add(`${page}:${action}`))
      );
    }
  }
  return [...result];
};
