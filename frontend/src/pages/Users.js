import React, { useState, useEffect } from 'react';
import { isLogin, isPhone, phoneTyping, normalisePhone } from '../ux/contactRules';
import { useDialog } from '../ux/ForecourtKit';
import { getUsers, getUserStats, createUser, updateUser, deleteUser, isHqHost, getHqBranches } from '../services/api';
import { FiPlus, FiSearch, FiEdit2, FiTrash2, FiUsers, FiUserCheck, FiUserX, FiShield, FiX, FiEye, FiEyeOff, FiUser, FiMail, FiPhone, FiLock } from 'react-icons/fi';
import { PageHero } from '../ux/ForecourtKit';
import Toast from '../components/Toast';
import Portal from '../utils/Portal';
import useModalScrollLock from '../utils/useModalScrollLock';
import AdminPasswordPrompt from '../components/AdminPasswordPrompt';
import { matchTokens } from '../utils/tokenSearch';
import { useCurrency } from '../context/CurrencyContext';

// 'Attendant' is fuel-station only: a pump attendant who opens/closes shifts.
// The Attendant Shifts dropdown filters to this role, so shop-only tenants
// never see it in the role picker (nothing to open a shift for).
const BASE_ROLES = ['Administrator', 'Manager', 'Cashier', 'Staff'];
const roleColors = { Administrator: '#dc2626', Manager: '#2563eb', Cashier: '#16a34a', Staff: '#f59e0b', Attendant: '#0f766e' };
const avatarColors = ['#dc2626', '#2563eb', '#16a34a', '#f59e0b', '#9333ea', '#0891b2', '#be185d'];

const ACTIONS = ['View', 'Add', 'Edit', 'Delete'];

// v1.13.27 — each page carries a `context` tag matching where it renders
// in the sidebar: 'hq' (only on the bare HQ host), 'branch' (only on a
// per-branch subdomain), 'both' (renders in both places). The Permissions
// modal filters the visible list based on isHqHost() so an HQ admin
// doesn't see irrelevant branch toggles and vice versa.
const PAGE_GROUPS = [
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
      { key: 'SalesBinCard',   label: 'Sales Bin Card',                context: 'branch' },
      // 2026-09-03 — these two rendered off SalesReport / Inventory, so they
      // could not be granted or revoked on their own. Own keys now.
      { key: 'VATReport',      label: 'VAT Transaction Report',        context: 'branch' },
      { key: 'SalesStockCard', label: 'Sales Stock Card',              context: 'branch' },
      // HQ-side
      { key: 'HQSalesReport',  label: 'HQ Sales Report',               context: 'hq' },
      { key: 'HQVatReport',    label: 'HQ VAT Transaction Report',     context: 'hq' },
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
      { key: 'EmptyVouchers',        label: 'Empty Vouchers',          context: 'branch' },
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
      { key: 'APPaid',             label: 'AP — Paid tab',             context: 'hq' },
      { key: 'APAll',              label: 'AP — All tab',              context: 'hq' },
      // Both (shared money-in / money-out ledgers)
      { key: 'CashReceipt',        label: 'Cash Receipt (CR)',         context: 'both' },
      { key: 'PaymentVoucher',     label: 'Payment Voucher (PV)',      context: 'both' },
      { key: 'PvTypes',            label: 'PV Types',                  context: 'both' },
      { key: 'CashBook',           label: 'Cash Book',                 context: 'both' },
      // 2026-09-04 — a depot raises the credit note for damage it found on
      // its own delivery, so this cannot stay Administrator-only.
      { key: 'CreditNotes',        label: 'Credit Notes',              context: 'both' },
      { key: 'HQDeposits',         label: 'HQ Deposits',               context: 'hq'   },
      { key: 'CapitalAccount',     label: 'Capital Account',           context: 'hq'   },
      { key: 'DividendAccount',    label: 'Dividend Account',          context: 'hq'   },
      { key: 'Shareholders',       label: 'Shareholders',              context: 'hq'   },
      { key: 'LoanAccount',        label: 'Loan Account',              context: 'hq'   },
      // Branch-only
      { key: 'AccountReceivables', label: 'Account Receivables',       context: 'branch' },
      { key: 'ProfitReport',       label: 'Profit Report',             context: 'branch' },
    ],
  },
  {
    group: 'Suppliers & Customers',
    pages: [
      { key: 'HQSuppliers', label: 'HQ Suppliers', context: 'hq' },
      { key: 'Customers',   label: 'Customers',    context: 'branch' },
    ],
  },
];

// Which pages are visible for the current context. Returns groups with
// only the relevant `pages` array — empty groups are filtered out so the
// modal doesn't render a stub header.
const filterGroupsForContext = (groups, isHq) =>
  groups
    .map(g => ({ ...g, pages: g.pages.filter(p => p.context === 'both' || p.context === (isHq ? 'hq' : 'branch')) }))
    .filter(g => g.pages.length > 0);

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
};

const expandOldPerms = (perms) => {
  const result = new Set();
  for (const perm of perms) {
    if (perm.includes(':')) {
      result.add(perm);
    } else if (LEGACY_EXPAND[perm]) {
      LEGACY_EXPAND[perm].forEach(page =>
        ACTIONS.forEach(action => result.add(`${page}:${action}`))
      );
    }
  }
  return [...result];
};

const emptyForm = { firstName: '', lastName: '', email: '', password: '', phone: '', role: 'Cashier', status: 'Active', isRouteSeller: false };
const getInitials = (first, last) => `${(first || '')[0] || ''}${(last || '')[0] || ''}`.toUpperCase() || '?';

const Users = () => {
  const [dialog, ui] = useDialog();   // in-app boxes instead of browser pop-ups
  const { businessType } = useCurrency();
  const ROLES = React.useMemo(
    () => (String(businessType || '').toLowerCase() === 'fuel' ? [...BASE_ROLES, 'Attendant'] : BASE_ROLES),
    [businessType]
  );
  const [stats, setStats] = useState({ totalUsers: 0, active: 0, inactive: 0, administrators: 0 });
  const [users, setUsers] = useState([]);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('All');
  const [loading, setLoading] = useState(true);

  const [modal, setModal] = useState(null); // null | 'add' | 'edit' | 'delete'
  const [selected, setSelected] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);

  // Permissions modal state
  const [permModal, setPermModal] = useState(false);

  useModalScrollLock(!!modal || permModal);
  const [permUser, setPermUser] = useState(null);
  const [accessLevel, setAccessLevel] = useState('Custom'); // 'All' | 'Custom'
  const [permList, setPermList] = useState([]);
  const [savingPerms, setSavingPerms] = useState(false);
  // 2026-12-26 — HQ/Branch tabs + per-branch rules (ported from Red Sea).
  const [permTab, setPermTab] = useState('hq'); // 'hq' | 'branch'
  const [branchList, setBranchList] = useState([]);
  const [branchSlug, setBranchSlug] = useState('__all__');
  const [branchAccessLevel, setBranchAccessLevel] = useState('Custom'); // 'All' | 'Custom'
  const [branchPermList, setBranchPermList] = useState([]);
  // Mutable draft of the whole branch_permissions bundle while the modal is open.
  const [branchPermBundle, setBranchPermBundle] = useState({});

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

  const fetchAll = async () => {
    try {
      const [statsRes, usersRes] = await Promise.all([getUserStats(), getUsers()]);
      if (statsRes.data) setStats(statsRes.data);
      if (usersRes.data) setUsers(usersRes.data);
    } catch {}
    setLoading(false);
  };

  useEffect(() => { fetchAll(); }, []);

  const openAdd = () => {
    setForm(emptyForm);
    setError('');
    setShowPassword(false);
    setModal('add');
  };

  const openEdit = (user) => {
    setSelected(user);
    setForm({
      firstName: user.first_name || '',
      lastName: user.last_name || '',
      email: user.email || '',
      password: '',
      phone: user.phone ? phoneTyping(normalisePhone(user.phone)) : '',
      role: user.role || 'Cashier',
      status: user.status || 'Active',
      isRouteSeller: Number(user.is_route_seller) === 1,
    });
    setError('');
    setShowPassword(false);
    setModal('edit');
  };

  const openDelete = (user) => {
    setSelected(user);
    setPendingDelete({
      subject: `User: ${user.first_name} ${user.last_name}`,
      perform: async () => {
        try {
          await deleteUser(user.id);
          await fetchAll();
          showToast('User deleted.', 'error');
        } catch {
          showToast('Failed to delete user.', 'error');
        }
      },
    });
  };
  const [pendingDelete, setPendingDelete] = useState(null);
  const confirmDelete = async () => {
    const job = pendingDelete;
    setPendingDelete(null);
    if (job?.perform) await job.perform();
  };
  const closeModal = () => { setModal(null); setSelected(null); setError(''); };

  const handleSave = async () => {
    if (!form.firstName.trim() || !form.lastName.trim() || !form.email.trim()) {
      setError('First name, last name and username (or email) are required.');
      return;
    }
    // 2026-12-09 — the sign-in name is a username (3–40 letters, digits, . _ -)
    // or an email address; the phone, when given, is 10 digits.
    if (!isLogin(form.email)) {
      setError(form.email.includes('@')
        ? 'That email address does not look right (e.g. mary@kelete.co.zm).'
        : 'A username is 3 to 40 letters or digits (dot, dash and underscore allowed), with no spaces.');
      return;
    }
    if (form.phone && !isPhone(form.phone)) {
      setError('The phone number must be 10 digits, e.g. 0977123456.');
      return;
    }
    if (modal === 'add' && !form.password.trim()) {
      setError('Password is required for new users.');
      return;
    }
    if (form.password && form.password.length < 6) {
      setError('A password needs at least 6 characters.');
      return;
    }
    if (modal === 'edit') {
      if (!(await ui.confirm({ title: 'Update user', text: `Save the changes to ${form.firstName} ${form.lastName}?`, okLabel: 'Save' }))) return;
    }
    setSaving(true);
    setError('');
    try {
      if (modal === 'add') {
        const defaultPerms = form.role === 'Administrator' ? ['All'] : [];
        await createUser({ ...form, permissions: defaultPerms });
        await fetchAll();
        closeModal();
        showToast('User created. Use the Permissions button to configure access.');
      } else {
        const payload = { ...form };
        if (!payload.password) delete payload.password;
        await updateUser(selected.id, payload);
        await fetchAll();
        closeModal();
        showToast('User updated successfully.');
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to save. Please try again.');
    }
    setSaving(false);
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await deleteUser(selected.id);
      await fetchAll();
      closeModal();
      showToast('User deleted.', 'error');
    } catch {
      setError('Failed to delete user.');
    }
    setDeleting(false);
  };

  // ── Permissions modal ──────────────────────────────────────────
  const openPermModal = (u) => {
    setPermUser(u);
    const perms = Array.isArray(u.permissions) ? u.permissions : [];
    if (perms.includes('All') || perms.includes('Full Access')) {
      setAccessLevel('All');
      setPermList([]);
    } else {
      setAccessLevel('Custom');
      setPermList(expandOldPerms(perms));
    }
    // 2026-12-26 — hydrate branch tab from user.branch_permissions.
    const bp = (u.branch_permissions && typeof u.branch_permissions === 'object')
      ? { ...u.branch_permissions } : {};
    setBranchPermBundle(bp);
    setPermTab('hq');
    setBranchSlug('__all__');
    const rule = bp.__all__ || null;
    if (rule && rule.mode === 'all') {
      setBranchAccessLevel('All');
      setBranchPermList([]);
    } else {
      setBranchAccessLevel('Custom');
      setBranchPermList(Array.isArray(rule?.pages) ? [...rule.pages] : []);
    }
    setPermModal(true);
  };

  // When the user switches the branch picker, snapshot the current branch's
  // rule into the bundle first, then hydrate editor state from the new slug.
  const switchBranchInModal = (nextSlug) => {
    const currentRule = branchAccessLevel === 'All'
      ? { mode: 'all',    pages: [] }
      : { mode: 'custom', pages: [...branchPermList] };
    const nextBundle = { ...branchPermBundle, [branchSlug]: currentRule };
    // Drop a completely-empty custom rule so the JSON stays clean.
    if (currentRule.mode === 'custom' && currentRule.pages.length === 0 && branchSlug !== '__all__') {
      delete nextBundle[branchSlug];
    }
    setBranchPermBundle(nextBundle);
    setBranchSlug(nextSlug);
    const rule = nextBundle[nextSlug] || null;
    if (rule && rule.mode === 'all') {
      setBranchAccessLevel('All');
      setBranchPermList([]);
    } else {
      setBranchAccessLevel('Custom');
      setBranchPermList(Array.isArray(rule?.pages) ? [...rule.pages] : []);
    }
  };

  const toggleBranchPerm = (key) => {
    setBranchPermList(prev =>
      prev.includes(key) ? prev.filter(p => p !== key) : [...prev, key]
    );
  };

  const toggleBranchPageAll = (pageKey) => {
    const allKeys = ACTIONS.map(a => `${pageKey}:${a}`);
    const allChecked = allKeys.every(k => branchPermList.includes(k));
    if (allChecked) {
      setBranchPermList(prev => prev.filter(p => !allKeys.includes(p)));
    } else {
      setBranchPermList(prev => [...new Set([...prev, ...allKeys])]);
    }
  };

  // Load the branch picker list when the modal opens at HQ.
  useEffect(() => {
    if (!permModal || !isHqHost()) return;
    let live = true;
    getHqBranches()
      .then(r => { if (live) setBranchList(Array.isArray(r.data) ? r.data : (r.data?.branches || [])); })
      .catch(() => {});
    return () => { live = false; };
  }, [permModal]);

  const togglePerm = (key) => {
    setPermList(prev =>
      prev.includes(key) ? prev.filter(p => p !== key) : [...prev, key]
    );
  };

  const togglePageAll = (pageKey) => {
    const allKeys = ACTIONS.map(a => `${pageKey}:${a}`);
    const allChecked = allKeys.every(k => permList.includes(k));
    if (allChecked) {
      setPermList(prev => prev.filter(p => !allKeys.includes(p)));
    } else {
      setPermList(prev => [...new Set([...prev, ...allKeys])]);
    }
  };

  const handleSavePerms = async () => {
    setSavingPerms(true);
    try {
      const permissions = accessLevel === 'All' ? ['All'] : permList;
      // Snapshot the current branch tab's editor state back into the bundle
      // before saving — the user may not have switched away from this slug.
      const currentRule = branchAccessLevel === 'All'
        ? { mode: 'all',    pages: [] }
        : { mode: 'custom', pages: [...branchPermList] };
      const bundle = { ...branchPermBundle, [branchSlug]: currentRule };
      if (currentRule.mode === 'custom' && currentRule.pages.length === 0 && branchSlug !== '__all__') {
        delete bundle[branchSlug];
      }
      // Branch rules only make sense on HQ hosts; on a branch host we don't
      // send branchPermissions at all so the backend leaves it untouched.
      const payload = {
        firstName: permUser.first_name,
        lastName: permUser.last_name,
        email: permUser.email,
        phone: permUser.phone || '',
        role: permUser.role,
        status: permUser.status || 'Active',
        permissions,
      };
      if (isHqHost()) {
        payload.branchPermissions = Object.keys(bundle).length > 0 ? bundle : null;
      }
      await updateUser(permUser.id, payload);
      await fetchAll();
      setPermModal(false);
      showToast('Permissions saved successfully.');
    } catch {
      showToast('Failed to save permissions.', 'error');
    }
    setSavingPerms(false);
  };
  // ──────────────────────────────────────────────────────────────

  const filtered = users.filter(u => {
    const matchSearch = matchTokens(search, u.first_name, u.last_name, u.email, u.phone, u.role);
    const matchRole = roleFilter === 'All' || u.role === roleFilter;
    return matchSearch && matchRole;
  });

  return (
    <div className="page-content">
      {dialog}
      {/* 2026-12-15 — Kelete-gold hero. */}
      <PageHero
        icon={<FiUsers />}
        title="User Management"
        subtitle="Manage staff accounts and permissions"
        actions={
          <button type="button" className="k-fc-btn-hero" onClick={openAdd}>
            <FiPlus size={15} /> Add User
          </button>
        }
      />

      {/* Stats */}
      <div className="stat-cards" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
        <div className="stat-card blue">
          <div className="stat-icon"><FiUsers /></div>
          <div><div className="stat-label">Total Users</div><div className="stat-value">{stats.totalUsers}</div></div>
        </div>
        <div className="stat-card green">
          <div className="stat-icon"><FiUserCheck /></div>
          <div><div className="stat-label">Active</div><div className="stat-value">{stats.active}</div></div>
        </div>
        <div className="stat-card red">
          <div className="stat-icon"><FiUserX /></div>
          <div><div className="stat-label">Inactive</div><div className="stat-value">{stats.inactive}</div></div>
        </div>
        <div className="stat-card purple">
          <div className="stat-icon"><FiShield /></div>
          <div><div className="stat-label">Administrators</div><div className="stat-value">{stats.administrators}</div></div>
        </div>
      </div>

      {/* Filters */}
      <div className="filter-bar">
        <div className="search-input-container">
          <FiSearch style={{ color: '#64748b' }} />
          <input type="text" placeholder="Search by name or email..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <select value={roleFilter} onChange={e => setRoleFilter(e.target.value)} className="filter-dropdown">
          <option value="All">All Roles</option>
          {ROLES.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
      </div>

      {/* Table */}
      <div className="data-table-container">
        <table className="data-table">
          <thead>
            <tr>
              <th>User</th>
              <th>Email</th>
              <th>Role</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={5} style={{ textAlign: 'center', padding: 32, color: '#64748b' }}>Loading...</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={5} style={{ textAlign: 'center', padding: 32, color: '#64748b' }}>No users found.</td></tr>
            ) : filtered.map((user, idx) => (
              <tr key={user.id}>
                <td>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div className="table-avatar" style={{ background: avatarColors[idx % avatarColors.length], flexShrink: 0 }}>
                      {getInitials(user.first_name, user.last_name)}
                    </div>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 14 }}>{user.first_name} {user.last_name}</div>
                      {user.phone && <div style={{ fontSize: 12, color: '#64748b' }}>{user.phone}</div>}
                    </div>
                  </div>
                </td>
                <td style={{ fontSize: 13, color: '#475569' }}>{user.email}</td>
                <td>
                  <span className="badge" style={{ background: `${roleColors[user.role] || '#64748b'}18`, color: roleColors[user.role] || '#64748b', fontWeight: 600 }}>
                    {user.role}
                  </span>
                  {Number(user.is_route_seller) === 1 && (
                    <span className="badge" style={{ marginLeft: 6, background: '#fef3c7', color: '#b45309', fontWeight: 600 }}>
                      Route seller
                    </span>
                  )}
                </td>
                <td>
                  <span className={`badge ${user.status === 'Active' ? 'badge-success' : 'badge-danger'}`}>
                    {user.status || 'Active'}
                  </span>
                </td>
                <td>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      onClick={() => openEdit(user)}
                      style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '6px 12px', background: '#eff6ff', color: '#2563eb', border: '1px solid #bfdbfe', borderRadius: 7, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}
                    >
                      <FiEdit2 size={13} /> Edit
                    </button>
                    <button
                      onClick={() => openPermModal(user)}
                      style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '6px 12px', background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0', borderRadius: 7, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}
                    >
                      <FiShield size={13} /> Permissions
                    </button>
                    <button
                      onClick={() => openDelete(user)}
                      style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '6px 12px', background: '#fff1f2', color: '#dc2626', border: '1px solid #fecaca', borderRadius: 7, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}
                    >
                      <FiTrash2 size={13} /> Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Add / Edit Modal */}
      {(modal === 'add' || modal === 'edit') && (
        <Portal>
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 2000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 520, maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(0,0,0,0.25)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '20px 24px', borderBottom: '1px solid #f1f5f9' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: '#eff6ff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#2563eb' }}>
                  <FiUser size={18} />
                </div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>{modal === 'add' ? 'Add New User' : 'Edit User'}</h3>
              </div>
              <button onClick={closeModal} style={{ background: '#f1f5f9', border: 'none', borderRadius: 8, width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#64748b' }}>
                <FiX size={18} />
              </button>
            </div>

            <div style={{ padding: '20px 24px', overflowY: 'auto', flex: 1 }}>
              {error && (
                <div style={{ background: '#fff1f2', border: '1px solid #fecaca', borderRadius: 8, padding: '10px 14px', color: '#dc2626', fontSize: 13, marginBottom: 16 }}>
                  {error}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14 }}>
                <div>
                  <label style={labelStyle}>First Name *</label>
                  <div style={inputWrap}>
                    <FiUser size={14} style={iconStyle} />
                    <input style={inputStyle} placeholder="First name" value={form.firstName} onChange={e => setForm(f => ({ ...f, firstName: e.target.value }))} />
                  </div>
                </div>
                <div>
                  <label style={labelStyle}>Last Name *</label>
                  <div style={inputWrap}>
                    <FiUser size={14} style={iconStyle} />
                    <input style={inputStyle} placeholder="Last name" value={form.lastName} onChange={e => setForm(f => ({ ...f, lastName: e.target.value }))} />
                  </div>
                </div>
              </div>

              <div style={{ marginBottom: 14 }}>
                <label style={labelStyle} htmlFor="user-login">Username or email *</label>
                <div style={inputWrap}>
                  <FiMail size={14} style={iconStyle} />
                  <input id="user-login" style={{ ...inputStyle, ...(form.email && !isLogin(form.email) ? { borderColor: '#d97706' } : null) }} placeholder="e.g. mary.phiri or mary@kelete.co.zm" autoComplete="off" value={form.email}
                    aria-invalid={form.email && !isLogin(form.email) ? 'true' : undefined}
                    onChange={e => setForm(f => ({ ...f, email: e.target.value.trim() }))} />
                </div>
                {form.email && !isLogin(form.email) && <small className="k-field-hint">{form.email.includes('@') ? 'Not a complete email address yet' : 'Letters, digits, . _ - only; at least 3'}</small>}
              </div>

              <div style={{ marginBottom: 14 }}>
                <label style={labelStyle} htmlFor="user-phone">Phone</label>
                <div style={inputWrap}>
                  <FiPhone size={14} style={iconStyle} />
                  <input id="user-phone" type="tel" inputMode="numeric" maxLength={10} style={{ ...inputStyle, ...(form.phone && !isPhone(form.phone) ? { borderColor: '#d97706' } : null) }} placeholder="0977123456 (10 digits)" autoComplete="tel" value={form.phone}
                    aria-invalid={form.phone && !isPhone(form.phone) ? 'true' : undefined}
                    onChange={e => setForm(f => ({ ...f, phone: phoneTyping(e.target.value) }))} />
                </div>
                {form.phone && !isPhone(form.phone) && <small className="k-field-hint">{form.phone.length} of 10 digits</small>}
              </div>

              <div style={{ marginBottom: 14 }}>
                <label style={labelStyle}>{modal === 'add' ? 'Password *' : 'New Password (leave blank to keep current)'}</label>
                <div style={inputWrap}>
                  <FiLock size={14} style={iconStyle} />
                  <input style={{ ...inputStyle, paddingRight: 36 }} type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder={modal === 'add' ? 'Set password' : 'Leave blank to keep current'} value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} />
                  <button type="button" onClick={() => setShowPassword(s => !s)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#64748b', padding: 0 }}>
                    {showPassword ? <FiEyeOff size={16} /> : <FiEye size={16} />}
                  </button>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14 }}>
                <div>
                  <label style={labelStyle}>Role</label>
                  <select style={selectStyle} value={form.role} onChange={e => setForm(f => ({ ...f, role: e.target.value }))}>
                    {ROLES.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Status</label>
                  <select style={selectStyle} value={form.status} onChange={e => setForm(f => ({ ...f, status: e.target.value }))}>
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
                </div>
              </div>

              {/* 2026-09-15 — every sale under this login counts as route selling
                  in HQ → Route Selling. Role and permissions are not affected. */}
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 14, padding: '10px 12px', border: '1px solid #e2e8f0', borderRadius: 8, cursor: 'pointer', background: form.isRouteSeller ? '#fffbeb' : '#fff' }}>
                <input type="checkbox" checked={!!form.isRouteSeller}
                  onChange={e => setForm(f => ({ ...f, isRouteSeller: e.target.checked }))}
                  style={{ marginTop: 3, width: 16, height: 16 }} />
                <span>
                  <span style={{ display: 'block', fontSize: 14, fontWeight: 600, color: '#0f172a' }}>Route seller</span>
                  <span style={{ display: 'block', fontSize: 12, color: '#64748b' }}>Their sales show as route selling in HQ Route Selling.</span>
                </span>
              </label>

              {modal === 'add' && (
                <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, padding: '10px 14px', fontSize: 13, color: '#15803d' }}>
                  After creating the user, use the <strong>Permissions</strong> button to configure their page access.
                  {form.role === 'Administrator' && <span> Administrators get <strong>full access</strong> by default.</span>}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: 10, padding: '16px 24px', borderTop: '1px solid #f1f5f9', justifyContent: 'flex-end' }}>
              <button onClick={closeModal} style={{ padding: '10px 20px', border: '1px solid #e2e8f0', borderRadius: 8, background: '#fff', cursor: 'pointer', fontSize: 14, color: '#334155', fontWeight: 500 }}>
                Cancel
              </button>
              <button
                onClick={handleSave}
                disabled={saving}
                style={{ padding: '10px 24px', background: saving ? '#93c5fd' : '#2563eb', color: '#fff', border: 'none', borderRadius: 8, cursor: saving ? 'not-allowed' : 'pointer', fontSize: 14, fontWeight: 700 }}
              >
                {saving ? 'Saving...' : modal === 'add' ? 'Create User' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
        </Portal>
      )}

      {/* Permissions Modal */}
      {permModal && permUser && (
        <Portal>
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 2000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 620, maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 60px rgba(0,0,0,0.25)' }}>
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '20px 24px', borderBottom: '1px solid #f1f5f9' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ width: 36, height: 36, borderRadius: 10, background: '#f0fdf4', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#15803d' }}>
                  <FiShield size={18} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                    Permissions
                    <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 20, background: isHqHost() ? '#eff6ff' : '#f0fdf4', color: isHqHost() ? '#1d4ed8' : '#166534', border: `1px solid ${isHqHost() ? '#bfdbfe' : '#86efac'}` }}>
                      {isHqHost() ? 'HQ context' : 'Branch context'}
                    </span>
                  </h3>
                  <div style={{ fontSize: 13, color: '#64748b' }}>
                    {permUser.first_name} {permUser.last_name}
                    <span style={{ marginLeft: 6, color: '#64748b' }}>·</span>
                    <span style={{ marginLeft: 6, fontSize: 12 }}>Only pages available on this host are shown.</span>
                  </div>
                </div>
              </div>
              <button onClick={() => setPermModal(false)} style={{ background: '#f1f5f9', border: 'none', borderRadius: 8, width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#64748b' }}>
                <FiX size={18} />
              </button>
            </div>

            {/* Body */}
            <div style={{ padding: '20px 24px', overflowY: 'auto', flex: 1 }}>
              {/* 2026-12-26 — HQ / Branch tabs. HQ host only — on a branch
                  subdomain the whole concept of per-branch rules is HQ's job. */}
              {isHqHost() && (
                <div style={{ display: 'flex', gap: 2, marginBottom: 18, borderBottom: '1px solid #e5e7eb' }}>
                  {[
                    { k: 'hq',     label: 'HQ Permissions' },
                    { k: 'branch', label: 'Branch Permissions' },
                  ].map(t => (
                    <button key={t.k} onClick={() => setPermTab(t.k)}
                      style={{
                        padding: '10px 16px', background: 'none',
                        border: 'none', borderBottom: `2px solid ${permTab === t.k ? '#b45309' : 'transparent'}`,
                        fontSize: 13, fontWeight: permTab === t.k ? 700 : 500,
                        color: permTab === t.k ? '#92400e' : '#6b7280', cursor: 'pointer',
                        marginBottom: -1,
                      }}>
                      {t.label}
                    </button>
                  ))}
                </div>
              )}

              {/* ─────────────── HQ PERMISSIONS TAB (default/only) ─────────────── */}
              {(!isHqHost() || permTab === 'hq') && (
                <>
                  {/* Access Level Radio */}
                  <div style={{ marginBottom: 20 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 10 }}>Access Level</div>
                    <div style={{ display: 'flex', gap: 12 }}>
                      {['All', 'Custom'].map(level => (
                        <label key={level} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '10px 18px', borderRadius: 10, border: `2px solid ${accessLevel === level ? (level === 'All' ? '#16a34a' : '#2563eb') : '#e2e8f0'}`, background: accessLevel === level ? (level === 'All' ? '#f0fdf4' : '#eff6ff') : '#f8fafc', fontWeight: accessLevel === level ? 700 : 400, fontSize: 14, color: accessLevel === level ? (level === 'All' ? '#15803d' : '#2563eb') : '#64748b' }}>
                          <input
                            type="radio"
                            name="accessLevel"
                            value={level}
                            checked={accessLevel === level}
                            onChange={() => setAccessLevel(level)}
                            style={{ accentColor: level === 'All' ? '#16a34a' : '#2563eb' }}
                          />
                          {level === 'All' ? 'All (Full Access)' : 'Custom'}
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* All Access Message */}
                  {accessLevel === 'All' && (
                    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10, padding: '16px 20px', color: '#15803d', fontSize: 14, fontWeight: 500 }}>
                      This user has <strong>full access</strong> to all pages and all actions. No restrictions applied.
                    </div>
                  )}

                  {/* Custom Permissions */}
                  {accessLevel === 'Custom' && (
                    <div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 60px 60px 60px 70px', gap: 4, padding: '0 8px 8px', borderBottom: '2px solid #f1f5f9', marginBottom: 4 }}>
                        <div style={{ fontSize: 12, color: '#64748b', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 1 }}>Page</div>
                        {ACTIONS.map(a => (
                          <div key={a} style={{ fontSize: 12, color: '#64748b', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 1, textAlign: 'center' }}>{a}</div>
                        ))}
                      </div>

                      {filterGroupsForContext(PAGE_GROUPS, isHqHost()).map(({ group, pages }) => (
                        <div key={group} style={{ marginBottom: 16 }}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: 2, padding: '10px 8px 6px' }}>{group}</div>
                          {pages.map(({ key, label }) => {
                            const allChecked = ACTIONS.every(a => permList.includes(`${key}:${a}`));
                            const someChecked = ACTIONS.some(a => permList.includes(`${key}:${a}`));
                            return (
                              <div key={key} style={{ display: 'grid', gridTemplateColumns: '1fr 60px 60px 60px 70px', gap: 4, padding: '6px 8px', borderRadius: 8, background: someChecked ? '#f8faff' : 'transparent', marginBottom: 2 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  <input
                                    type="checkbox"
                                    checked={allChecked}
                                    ref={el => { if (el) el.indeterminate = someChecked && !allChecked; }}
                                    onChange={() => togglePageAll(key)}
                                    style={{ accentColor: '#2563eb', width: 15, height: 15, cursor: 'pointer' }}
                                  />
                                  <span style={{ fontSize: 13, color: '#334155', fontWeight: someChecked ? 600 : 400 }}>{label}</span>
                                </div>
                                {ACTIONS.map(action => (
                                  <div key={action} style={{ display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                                    <input
                                      type="checkbox"
                                      checked={permList.includes(`${key}:${action}`)}
                                      onChange={() => togglePerm(`${key}:${action}`)}
                                      style={{ accentColor: '#2563eb', width: 15, height: 15, cursor: 'pointer' }}
                                    />
                                  </div>
                                ))}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* ─────────────── BRANCH PERMISSIONS TAB ─────────────── */}
              {isHqHost() && permTab === 'branch' && (
                <div>
                  <div style={{ marginBottom: 18 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 8 }}>Branch</div>
                    <select value={branchSlug} onChange={e => switchBranchInModal(e.target.value)}
                      style={{ width: '100%', padding: '10px 12px', border: '1.5px solid #e5e7eb', borderRadius: 8, background: '#fff', fontSize: 14, color: '#374151' }}>
                      <option value="__all__">All branches</option>
                      {branchList.map(b => (
                        <option key={b.slug || b.id} value={b.slug}>{b.name || b.slug}</option>
                      ))}
                    </select>
                    <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 6 }}>
                      "All branches" is the baseline for every branch; a specific branch overrides it just for that one.
                    </div>
                  </div>

                  <div style={{ marginBottom: 20 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#374151', marginBottom: 10 }}>Access Level</div>
                    <div style={{ display: 'flex', gap: 12 }}>
                      {['All', 'Custom'].map(level => (
                        <label key={level} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '10px 18px', borderRadius: 10, border: `2px solid ${branchAccessLevel === level ? (level === 'All' ? '#16a34a' : '#2563eb') : '#e5e7eb'}`, background: branchAccessLevel === level ? (level === 'All' ? '#f0fdf4' : '#eff6ff') : '#fafafa', fontWeight: branchAccessLevel === level ? 700 : 400, fontSize: 14, color: branchAccessLevel === level ? (level === 'All' ? '#15803d' : '#2563eb') : '#6b7280' }}>
                          <input
                            type="radio"
                            name="branchAccessLevel"
                            value={level}
                            checked={branchAccessLevel === level}
                            onChange={() => setBranchAccessLevel(level)}
                            style={{ accentColor: level === 'All' ? '#16a34a' : '#2563eb' }}
                          />
                          {level === 'All' ? 'Full Access' : 'Custom'}
                        </label>
                      ))}
                    </div>
                  </div>

                  {branchAccessLevel === 'All' && (
                    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10, padding: '16px 20px', color: '#15803d', fontSize: 14, fontWeight: 500 }}>
                      <strong>Full access</strong> at {branchSlug === '__all__' ? 'every branch' : (branchList.find(b => b.slug === branchSlug)?.name || branchSlug)}: this user acts as an administrator there.
                    </div>
                  )}

                  {branchAccessLevel === 'Custom' && (
                    <div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 60px 60px 60px 70px', gap: 4, padding: '0 8px 8px', borderBottom: '2px solid #f1f5f9', marginBottom: 4 }}>
                        <div style={{ fontSize: 12, color: '#64748b', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 1 }}>Page</div>
                        {ACTIONS.map(a => (
                          <div key={a} style={{ fontSize: 12, color: '#64748b', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 1, textAlign: 'center' }}>{a}</div>
                        ))}
                      </div>
                      {filterGroupsForContext(PAGE_GROUPS, false).map(({ group, pages }) => (
                        <div key={group} style={{ marginBottom: 16 }}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: 2, padding: '10px 8px 6px' }}>{group}</div>
                          {pages.map(({ key, label }) => {
                            const allChecked = ACTIONS.every(a => branchPermList.includes(`${key}:${a}`));
                            const someChecked = ACTIONS.some(a => branchPermList.includes(`${key}:${a}`));
                            return (
                              <div key={key} style={{ display: 'grid', gridTemplateColumns: '1fr 60px 60px 60px 70px', gap: 4, padding: '6px 8px', borderRadius: 8, background: someChecked ? '#f8faff' : 'transparent', marginBottom: 2 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  <input
                                    type="checkbox"
                                    checked={allChecked}
                                    ref={el => { if (el) el.indeterminate = someChecked && !allChecked; }}
                                    onChange={() => toggleBranchPageAll(key)}
                                    style={{ accentColor: '#2563eb', width: 15, height: 15, cursor: 'pointer' }}
                                  />
                                  <span style={{ fontSize: 13, color: '#334155', fontWeight: someChecked ? 600 : 400 }}>{label}</span>
                                </div>
                                {ACTIONS.map(action => (
                                  <div key={action} style={{ display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                                    <input
                                      type="checkbox"
                                      checked={branchPermList.includes(`${key}:${action}`)}
                                      onChange={() => toggleBranchPerm(`${key}:${action}`)}
                                      style={{ accentColor: '#2563eb', width: 15, height: 15, cursor: 'pointer' }}
                                    />
                                  </div>
                                ))}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div style={{ display: 'flex', gap: 10, padding: '16px 24px', borderTop: '1px solid #f1f5f9', justifyContent: 'flex-end' }}>
              <button onClick={() => setPermModal(false)} style={{ padding: '10px 20px', border: '1px solid #e2e8f0', borderRadius: 8, background: '#fff', cursor: 'pointer', fontSize: 14, color: '#334155', fontWeight: 500 }}>
                Cancel
              </button>
              <button
                onClick={handleSavePerms}
                disabled={savingPerms}
                style={{ padding: '10px 24px', background: savingPerms ? '#86efac' : '#16a34a', color: '#fff', border: 'none', borderRadius: 8, cursor: savingPerms ? 'not-allowed' : 'pointer', fontSize: 14, fontWeight: 700 }}
              >
                {savingPerms ? 'Saving...' : 'Save Permissions'}
              </button>
            </div>
          </div>
        </div>
        </Portal>
      )}

      <Toast message={toast?.msg} type={toast?.type} onClose={() => setToast(null)} />

      <AdminPasswordPrompt
        open={!!pendingDelete}
        subject={pendingDelete?.subject || ''}
        actionLabel={pendingDelete?.actionLabel || 'Confirm Delete'}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
};

const labelStyle = { fontSize: 13, fontWeight: 600, color: '#334155', marginBottom: 6, display: 'block' };
const inputWrap = { position: 'relative', display: 'flex', alignItems: 'center' };
const iconStyle = { position: 'absolute', left: 10, color: '#64748b', pointerEvents: 'none' };
const inputStyle = { width: '100%', padding: '9px 10px 9px 32px', border: '1.5px solid #e2e8f0', borderRadius: 8, fontSize: 14, outline: 'none', boxSizing: 'border-box', background: '#f8fafc' };
const selectStyle = { width: '100%', padding: '9px 10px', border: '1.5px solid #e2e8f0', borderRadius: 8, fontSize: 14, outline: 'none', background: '#f8fafc', cursor: 'pointer' };

export default Users;
