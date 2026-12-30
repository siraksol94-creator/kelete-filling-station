import safeHtml from '../utils/safeHtml'; // SEC-2: print HTML can't run code
import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { isHqHost, getHqBranch, getAccountPayables, getAccountPayableStats, getSupplierBreakdown, updateApPayment, deleteApPayment, getSettings, getApPayments } from '../services/api';
import ExportButtons from '../components/ExportButtons';
import ApPaymentFormModal from '../components/ApPaymentFormModal';
import { FiDollarSign, FiAlertCircle, FiUsers, FiTrendingDown, FiX, FiChevronRight, FiPrinter, FiEdit2, FiSave, FiTrash2, FiFileText } from 'react-icons/fi';
import { PageHero } from '../ux/ForecourtKit';
import Toast from '../components/Toast';
import Portal from '../utils/Portal';
import useModalScrollLock from '../utils/useModalScrollLock';
import AdminPasswordPrompt from '../components/AdminPasswordPrompt';
import { matchTokens } from '../utils/tokenSearch';
import { useAuth } from '../context/AuthContext';
import { useCurrency } from '../context/CurrencyContext';
import { useLanguage } from '../context/LanguageContext';
import StationPayables from '../ux/StationPayables';
import { businessToday } from '../utils/businessDate';

const getStatusBadge = (status) => {
  const map = { 'Paid': 'badge-green', 'Partial': 'badge-orange', 'Unpaid': 'badge-red', 'No Purchases': 'badge-gray' };
  return map[status] || 'badge-gray';
};

const AccountPayables = () => {
  const { symbol: curSym } = useCurrency();
  const { t } = useLanguage();
  const [stats, setStats] = useState({ totalPurchases: 0, totalPaid: 0, outstanding: 0, suppliers: 0, unpaidCount: 0 });
  const [payables, setPayables] = useState([]);
  const [businessInfo, setBusinessInfo] = useState({});
  const [showListPrint, setShowListPrint] = useState(false);
  const [payModal, setPayModal] = useState(null);
  // form/saving/error are owned by the shared ApPaymentFormModal component.
  const [breakdown, setBreakdown] = useState(null);
  const [loadingBreakdown, setLoadingBreakdown] = useState(false);
  const [editingPayment, setEditingPayment] = useState(null); // { id, amount, date, description, paid_from }
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState('');
  // Statement window on the Supplier Account Breakdown modal. Empty = All Time.
  const [stmtFrom, setStmtFrom] = useState('');
  const [stmtTo,   setStmtTo]   = useState('');

  // Mobile scroll-lock while any modal is open.
  useModalScrollLock(!!breakdown || !!payModal);
  const [toast, setToast] = useState(null);
  const [tab, setTab] = useState('payables');     // payables | payments
  const [apPayments, setApPayments] = useState([]);
  const [paymentSearch, setPaymentSearch] = useState('');
  // Date filter — default to first..last day of the current month (period view)
  // 2026-12-16 — the station's day (Zambia). toISOString() was the UTC day:
  // yesterday before 02:00.
  const _todayStr = businessToday();
  const _firstOfMonth = `${_todayStr.slice(0, 8)}01`;
  // Default to All Time so suppliers with older-than-current-month GRNs don't
  // silently disappear from the list and the Outstanding total reflects what
  // they actually owe (not just this-month activity). User can still narrow
  // via the date pickers or the "This Month" button.
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');

  const { hasPermission, user: authUser } = useAuth();

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3000);
  };

  const fetchData = async () => {
    try {
      const params = { from: filterFrom || undefined, to: filterTo || undefined };
      const [statsRes, payablesRes, paymentsRes] = await Promise.all([
        getAccountPayableStats(params), getAccountPayables(params), getApPayments(params),
      ]);
      if (statsRes.data) setStats(statsRes.data);
      setPayables(payablesRes.data || []);
      setApPayments(Array.isArray(paymentsRes.data) ? paymentsRes.data : []);
    } catch (err) { /* use defaults */ }
  };

  useEffect(() => {
    fetchData();
    getSettings().then(r => setBusinessInfo(r.data?.business || {})).catch(() => {});
  }, [filterFrom, filterTo]); // eslint-disable-line

  // Opening the Record Payment modal — the modal component owns its own
  // form state. We just pass the supplier context in.
  const openPayModal = (supplier) => setPayModal(supplier);
  // Suppliers → Pay opens this page as ?pay=<supplier id>&back=suppliers:
  // open that supplier's payment box once the list has loaded, and go back
  // to Suppliers after the payment is saved.
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const backTo = useRef(null);
  useEffect(() => {
    const want = searchParams.get('pay');
    if (!want || !payables.length) return;
    const row = payables.find(p => String(p.id) === String(want));
    if (row) { setPayModal(row); backTo.current = searchParams.get('back') === 'suppliers' ? '/suppliers-customers/suppliers' : null; }
    const next = new URLSearchParams(searchParams); next.delete('pay'); next.delete('back');
    setSearchParams(next, { replace: true });
  }, [payables]); // eslint-disable-line
  const handlePaymentSaved = () => {
    if (backTo.current) { const to = backTo.current; backTo.current = null; navigate(to); return; }
    fetchData();
    showToast('Payment recorded successfully.');
  };

  const openBreakdown = async (supplier) => {
    setLoadingBreakdown(true);
    setBreakdown({ supplier, grns: [], payments: [] });
    setStmtFrom(''); setStmtTo('');     // All Time by default
    try {
      const res = await getSupplierBreakdown(supplier.id);
      setBreakdown(res.data);
    } catch (e) { /* keep empty */ }
    setLoadingBreakdown(false);
  };

  const handleSaveEdit = async () => {
    if (!editingPayment.amount || parseFloat(editingPayment.amount) <= 0) { setEditError('Enter a valid amount.'); return; }
    if (!window.confirm('Are you sure you want to update this record?')) return;
    setEditSaving(true);
    setEditError('');
    try {
      await updateApPayment(editingPayment.id, {
        amount: parseFloat(editingPayment.amount),
        date: editingPayment.date,
        description: editingPayment.description,
        paid_from: editingPayment.paid_from,
      });
      setEditingPayment(null);
      // Refresh breakdown
      const res = await getSupplierBreakdown(breakdown.supplier.id || breakdown.supplier.supplier_id);
      setBreakdown(res.data);
      fetchData();
      showToast('Payment updated successfully.');
    } catch (err) {
      setEditError(err.response?.data?.error || 'Failed to update payment.');
    } finally {
      setEditSaving(false);
    }
  };

  const [pendingDelete, setPendingDelete] = useState(null);
  const confirmDelete = async () => {
    const job = pendingDelete;
    setPendingDelete(null);
    if (job?.perform) await job.perform();
  };
  const handleDeletePayment = (paymentId) => {
    setPendingDelete({
      subject: 'AP payment',
      perform: async () => {
        try {
          await deleteApPayment(paymentId);
          const res = await getSupplierBreakdown(breakdown.supplier.id || breakdown.supplier.supplier_id);
          setBreakdown(res.data);
          fetchData();
          showToast('Payment deleted.', 'error');
        } catch (err) {
          alert(err.response?.data?.error || 'Failed to delete payment.');
        }
      },
    });
  };

  const formatDate = (d) => d ? new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';

  const handleBreakdownPrint = () => {
    if (!breakdown) return;
    const fmt = (v) => parseFloat(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const printedAt = new Date().toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const biz = businessInfo.business_name || 'Business Name';
    const addr = [businessInfo.business_address, businessInfo.business_phone].filter(Boolean).join('  |  ');
    const supplierName = breakdown.supplier?.supplier_name || breakdown.supplier?.name || '';
    const printedBy = [authUser?.first_name, authUser?.last_name].filter(Boolean).join(' ') || '—';
    const stmtDateStr = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

    // Build the same unified ledger as the on-screen statement.
    const rows = [];
    for (const g of (breakdown.grns || [])) {
      rows.push({ kind: 'INV', date: g.date, doc: g.grn_number,
        reference: g.supplier_invoice_number ? `INV# ${g.supplier_invoice_number}` : 'Purchase',
        debit: parseFloat(g.total_amount) || 0, credit: 0 });
    }
    for (const d of (breakdown.deliveries || [])) {
      rows.push({ kind: 'INV', date: d.date, doc: d.delivery_number,
        reference: `${Number(d.litres_delivered || 0).toLocaleString()} L ${d.grade_name || 'Fuel'}${d.invoice_number ? ' · inv ' + d.invoice_number : ''}`,
        debit: parseFloat(d.total_cost) || 0, credit: 0 });
    }
    for (const p of (breakdown.payments || [])) {
      rows.push({ kind: 'PAY', date: p.date, doc: p.payment_number,
        reference: p.description || `Payment to ${supplierName}`,
        debit: 0, credit: parseFloat(p.amount) || 0 });
    }
    for (const c of (breakdown.credits || [])) {
      const grnRef = c.grn_sync_id ? ` · GRN ${c.grn_sync_id.slice(-8)}` : '';
      rows.push({ kind: 'CN', date: c.date, doc: c.credit_note_number,
        reference: `${c.reason || 'Credit note'}${c.reference ? ' · ' + c.reference : ''}${grnRef}`,
        debit: 0, credit: parseFloat(c.amount) || 0 });
    }
    // HQ breakdown also carries 1Card tickets and their branch-side offsets.
    for (const t of (breakdown.onecard_tickets || [])) {
      const litres = Number(t.litres || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
      const card = t.card_number ? ` · card ${t.card_number}` : '';
      const veh = t.vehicle ? ` · ${t.vehicle}` : '';
      rows.push({ kind: '1CARD', date: t.date, doc: t.invoice_number,
        reference: `1Card invoice @ ${t.branch_name} · ${t.customer_name || 'card holder'}${card}${veh} · ${litres} L${t.grade_name ? ' ' + t.grade_name : ''}`,
        debit: parseFloat(t.amount) || 0, credit: 0 });
    }
    for (const p of (breakdown.branch_payments || [])) {
      const is1C = p.paid_from === '1Card';
      rows.push({ kind: is1C ? '1CARD' : 'PAY', date: p.date, doc: p.payment_number,
        reference: `${is1C ? '1Card offset' : 'Paid by HQ'} @ ${p.branch_name}${p.description ? ' · ' + String(p.description).replace(/^1Card Sale\s*[—-]\s*/i, '') : ''}`,
        debit: 0, credit: parseFloat(p.amount) || 0 });
    }
    rows.sort((a, b) => {
      const ad = String(a.date || ''), bd = String(b.date || '');
      if (ad !== bd) return ad < bd ? -1 : 1;
      const sideRank = (r) => r.debit ? 0 : (r.kind === 'CN' ? 1 : 2);
      return sideRank(a) - sideRank(b);
    });
    const visible = rows.filter(r => {
      const d = String(r.date || '').slice(0, 10);
      if (stmtFrom && d < stmtFrom) return false;
      if (stmtTo && d > stmtTo) return false;
      return true;
    });
    let opening = 0;
    for (const r of rows) {
      const d = String(r.date || '').slice(0, 10);
      if (!stmtFrom || d >= stmtFrom) break;   // all time: nothing comes before it
      opening += r.debit - r.credit;
    }
    let running = opening;
    const walked = visible.map(r => { running += r.debit - r.credit; return { ...r, balance: running }; });
    const totalDebit = visible.reduce((s, r) => s + r.debit, 0);
    const totalCredit = visible.reduce((s, r) => s + r.credit, 0);
    const closing = opening + totalDebit - totalCredit;
    const windowLabel = (!stmtFrom && !stmtTo) ? 'All time'
      : `${stmtFrom || 'start'} → ${stmtTo || 'today'}`;
    const kindBg = { INV: '#dcfce7', PAY: '#dbeafe', CN: '#fef3c7', '1CARD': '#ffedd5' };
    const kindFg = { INV: '#166534', PAY: '#1d4ed8', CN: '#92400e', '1CARD': '#9a3412' };

    const bodyRows = (Math.abs(opening) > 0.01 ? `
      <tr style="background:#fffbeb;border-bottom:1px solid #fde68a;font-style:italic;color:#92400e">
        <td style="padding:7px 10px">—</td>
        <td style="padding:7px 10px">Opening balance</td>
        <td style="padding:7px 10px"></td>
        <td style="padding:7px 10px">Before ${stmtFrom || 'window'}</td>
        <td style="padding:7px 10px"></td>
        <td style="padding:7px 10px"></td>
        <td style="padding:7px 10px;text-align:right;font-weight:700">${curSym}${fmt(opening)}</td>
      </tr>` : '') + walked.map((r, i) => `
      <tr style="background:${i % 2 === 1 ? '#f8fafc' : '#fff'};border-bottom:1px solid #e2e8f0">
        <td style="padding:7px 10px;white-space:nowrap">${formatDate(r.date)}</td>
        <td style="padding:7px 10px;color:#334155;font-size:10px">${r.doc || ''}</td>
        <td style="padding:7px 10px"><span style="padding:2px 8px;border-radius:4px;font-size:9px;font-weight:700;background:${kindBg[r.kind]};color:${kindFg[r.kind]}">${r.kind}</span></td>
        <td style="padding:7px 10px">${r.reference}</td>
        <td style="padding:7px 10px;text-align:right;color:#15803d;font-weight:${r.debit ? 600 : 400}">${r.debit ? '+' + curSym + fmt(r.debit) : ''}</td>
        <td style="padding:7px 10px;text-align:right;color:#b91c1c;font-weight:${r.credit ? 600 : 400}">${r.credit ? '−' + curSym + fmt(r.credit) : ''}</td>
        <td style="padding:7px 10px;text-align:right;font-weight:700;color:${r.balance > 0.01 ? '#b91c1c' : r.balance < -0.01 ? '#15803d' : '#334155'}">${curSym}${fmt(r.balance)}</td>
      </tr>`).join('');

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Supplier Statement — ${supplierName}</title>
      <style>@page{size:A4 portrait;margin:12mm}*{box-sizing:border-box;margin:0;padding:0}
      body{font-family:"Segoe UI",Arial,sans-serif;font-size:11px;color:#000}
      table{width:100%;border-collapse:collapse}
      th{padding:8px 10px;font-weight:700;color:#000;border-bottom:1.5px solid #000;font-size:10px;background:#f1f5f9;text-align:left}
      tfoot td{padding:9px 10px;font-weight:700;background:#f1f5f9;border-top:2px solid #000}
      </style></head><body>
      <div style="border-bottom:3px solid #000;padding-bottom:12px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:flex-start">
        <div>
          <div style="font-size:8px;letter-spacing:3px;text-transform:uppercase;margin-bottom:6px">Supplier Statement</div>
          <div style="font-size:19px;font-weight:800;letter-spacing:0.3px;margin-bottom:4px">${biz}</div>
          <div style="font-size:10px">${addr}</div>
        </div>
        <div style="text-align:right">
          <div style="font-size:9px;letter-spacing:2px;text-transform:uppercase;margin-bottom:4px">Account of</div>
          <div style="font-size:14px;font-weight:700">${supplierName}</div>
          <div style="font-size:9px;margin-top:3px">Statement Date: ${stmtDateStr}</div>
          <div style="font-size:9px">Window: ${windowLabel}</div>
        </div>
      </div>

      <div style="font-size:9.5px;color:#334155;margin-bottom:10px;line-height:1.5">
        <strong>Convention:</strong> invoices in Debit (+), payments + CNs in Credit (−).
        Balance is signed: positive = you owe supplier, negative = supplier owes you.
      </div>

      <div style="border:1.5px solid #000;margin-bottom:20px">
        <table style="font-size:10.5px">
          <thead><tr>
            <th>Date</th><th>Doc #</th><th>Type</th><th>Reference</th>
            <th style="text-align:right;color:#15803d">Debit (+)</th>
            <th style="text-align:right;color:#b91c1c">Credit (−)</th>
            <th style="text-align:right">Balance</th>
          </tr></thead>
          <tbody>${bodyRows || '<tr><td colspan="7" style="padding:20px;text-align:center;color:#64748b;font-style:italic">No activity in this window.</td></tr>'}</tbody>
          <tfoot><tr>
            <td colspan="4" style="text-align:right">Window totals:</td>
            <td style="text-align:right;color:#15803d">+${curSym}${fmt(totalDebit)}</td>
            <td style="text-align:right;color:#b91c1c">−${curSym}${fmt(totalCredit)}</td>
            <td style="text-align:right;color:${closing > 0.01 ? '#b91c1c' : closing < -0.01 ? '#15803d' : '#000'}">${curSym}${fmt(closing)}</td>
          </tr></tfoot>
        </table>
      </div>

      <div style="border:2px solid #000;padding:12px 16px;display:flex;justify-content:space-between;align-items:center;margin-bottom:24px">
        <span style="font-weight:700;font-size:14px">${closing > 0.01 ? 'We owe:' : closing < -0.01 ? 'Supplier owes us:' : 'Balanced:'}</span>
        <span style="font-weight:800;font-size:18px;color:${closing > 0.01 ? '#dc2626' : closing < -0.01 ? '#15803d' : '#000'}">${curSym}${fmt(Math.abs(closing))}</span>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px;margin-top:32px;margin-bottom:16px">
        ${[['Prepared By',''],['Checked By',''],['Printed By',printedBy]].map(([label,name])=>`
          <div>
            <div style="font-size:9px;letter-spacing:0.8px;text-transform:uppercase;font-weight:700;margin-bottom:6px">${label}</div>
            <div style="font-size:11px;font-weight:600;min-height:18px;margin-bottom:6px">${name}</div>
            <div style="height:32px;border-bottom:1.5px solid #000;margin-bottom:4px"></div>
            <div style="font-size:9px;text-align:center">Name / Signature / Date</div>
          </div>`).join('')}
      </div>
      <div style="border-top:1px solid #cbd5e1;padding-top:8px;display:flex;justify-content:space-between">
        <span style="font-size:9px">${biz} — Confidential</span>
        <span style="font-size:9px">Printed: ${printedAt}</span>
      </div>
    </body></html>`;

    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(safeHtml(html));
    w.document.close();
    w.focus();
    setTimeout(() => { w.print(); w.close(); }, 300);
  };

  const handlePrint = () => {
    const fmt = (v) => parseFloat(v||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
    const printedAt = new Date().toLocaleString('en-US',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
    const biz = businessInfo.business_name || 'Business Name';
    const addr = [businessInfo.business_address, businessInfo.business_phone].filter(Boolean).join('  |  ');
    const printedBy = [authUser?.first_name, authUser?.last_name].filter(Boolean).join(' ') || '—';
    const rows = payables.map((p,idx) => `
      <tr style="border-bottom:1px solid #e2e8f0;background:${idx%2===1?'#f8fafc':'#fff'}">
        <td style="padding:8px 10px;font-size:10.5px">${idx+1}</td>
        <td style="padding:8px 10px;font-weight:700">${p.supplier_name}</td>
        <td style="padding:8px 10px">${p.phone||'—'}</td>
        <td style="padding:8px 10px;text-align:center">${p.grn_count}</td>
        <td style="padding:8px 10px;text-align:right">${curSym}${fmt(p.total_purchases)}</td>
        <td style="padding:8px 10px;text-align:right;font-weight:600">${curSym}${fmt(p.total_paid)}</td>
        <td style="padding:8px 10px;text-align:right;color:${parseFloat(p.total_credits||0)>0?'#0369a1':'#64748b'}">${parseFloat(p.total_credits||0)>0?(curSym+fmt(p.total_credits)):'—'}</td>
        <td style="padding:8px 10px;text-align:right;font-weight:700">${curSym}${fmt(Math.abs(parseFloat(p.balance) || 0))}${parseFloat(p.balance) > 0.01 ? ' (owed)' : parseFloat(p.balance) < -0.01 ? ' (advance)' : ''}</td>
        <td style="padding:8px 10px">${p.status}</td>
      </tr>`).join('');
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
      @page{size:A4 portrait;margin:14mm}*{box-sizing:border-box;margin:0;padding:0}
      body{font-family:"Segoe UI",Arial,sans-serif;font-size:12px;color:#000}
      table{width:100%;border-collapse:collapse}
      th{padding:8px 10px;font-weight:700;color:#000;border-bottom:1.5px solid #000;font-size:10.5px;background:#f1f5f9;text-align:left}
      tfoot td{padding:10px 10px;font-weight:700;background:#f1f5f9;border-top:2px solid #000}
    </style></head><body>
      <div style="border-bottom:3px solid #000;padding-bottom:12px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:flex-start">
        <div>
          <div style="font-size:21px;font-weight:800;letter-spacing:0.3px;margin-bottom:4px">${biz}</div>
          <div style="font-size:10px">${addr}</div>
        </div>
        <div style="text-align:right">
          <div style="font-size:9px;letter-spacing:2px;text-transform:uppercase;margin-bottom:4px">Account Payables</div>
          <div style="font-size:15px;font-weight:700">Supplier Ledger</div>
          <div style="font-size:9px;margin-top:3px">Printed: ${printedAt}</div>
        </div>
      </div>
      <div style="display:flex;gap:10px;margin-bottom:16px">
        ${[
          ['Total Purchases','K'+fmt(stats.totalPurchases)],
          ['Total Paid','K'+fmt(stats.totalPaid)],
          ...(parseFloat(stats.totalCredits||0) > 0 ? [['Credits','K'+fmt(stats.totalCredits)]] : []),
          ['Outstanding','K'+fmt(stats.outstanding)],
          ['Suppliers',stats.suppliers]
        ].map(([lbl,val])=>`
          <div style="flex:1;padding:10px 12px;border:1.5px solid #000;text-align:center">
            <div style="font-size:9px;letter-spacing:0.8px;text-transform:uppercase;font-weight:600;margin-bottom:4px">${lbl}</div>
            <div style="font-size:15px;font-weight:800">${val}</div>
          </div>`).join('')}
      </div>
      <div style="border:1.5px solid #000;margin-bottom:16px">
        <table style="font-size:11.5px">
          <thead><tr>
            <th style="width:28px">#</th><th>Supplier</th><th>Phone</th><th>GRNs</th>
            <th style="text-align:right">Purchases</th><th style="text-align:right">Paid</th>
            <th style="text-align:right">Credits</th>
            <th style="text-align:right">Balance</th><th>Status</th>
          </tr></thead>
          <tbody>${rows}</tbody>
          <tfoot><tr>
            <td colspan="4">TOTAL — ${payables.length} Supplier${payables.length!==1?'s':''}</td>
            <td style="text-align:right">K${fmt(stats.totalPurchases)}</td>
            <td style="text-align:right">K${fmt(stats.totalPaid)}</td>
            <td style="text-align:right">K${fmt(stats.totalCredits||0)}</td>
            <td style="text-align:right;font-size:13px">K${fmt(stats.outstanding)}</td>
            <td></td>
          </tr></tfoot>
        </table>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:24px;margin-top:32px;margin-bottom:16px">
        ${[['Prepared By',''],['Checked By',''],['Printed By',printedBy]].map(([label,name])=>`
          <div>
            <div style="font-size:9px;letter-spacing:0.8px;text-transform:uppercase;font-weight:700;margin-bottom:6px">${label}</div>
            <div style="font-size:11px;font-weight:600;min-height:18px;margin-bottom:6px">${name}</div>
            <div style="height:32px;border-bottom:1.5px solid #000;margin-bottom:4px"></div>
            <div style="font-size:9px;text-align:center">Name / Signature / Date</div>
          </div>`).join('')}
      </div>
      <div style="border-top:1px solid #cbd5e1;padding-top:8px;display:flex;justify-content:space-between">
        <span style="font-size:9px">${biz} — Confidential</span>
        <span style="font-size:9px">Printed: ${printedAt}</span>
      </div>
    </body></html>`;
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(safeHtml(html)); w.document.close(); w.focus();
    setTimeout(() => { w.print(); w.close(); }, 300);
  };

  return (
    <div className="page-content">
      {/* 2026-12-15 — Kelete-gold hero. */}
      <PageHero
        icon={<FiFileText />}
        title={t('accountPayablesTitle')}
        subtitle={t('accountPayablesSubtitle')}
        actions={
          <button type="button" className="k-fc-btn-ghost" onClick={handlePrint}>
            <FiPrinter size={15} /> {t('print')}
          </button>
        }
      />

      {/* 2026-12-09 — HQ pays the stations' fuel suppliers: their debt is shown here first. */}
      {isHqHost() && !getHqBranch() && <StationPayables />}
      {isHqHost() && !getHqBranch() && <h2 style={{ fontSize: 18, margin: '8px 0 10px' }}>HQ's own purchases</h2>}

      {/* Top stat cards. Outstanding is split into TWO cards (what we still owe vs what we've overpaid)
          so a tenant with both situations doesn't see a confusing net number like "−5,000 Outstanding". */}
      {(() => {
        // backend `p.balance` convention: positive = we still owe; negative = we overpaid.
        const outstandingOnly = payables.reduce((s, p) => s + Math.max(0,  parseFloat(p.balance) || 0), 0);
        const overPaidOnly    = payables.reduce((s, p) => s + Math.max(0, -(parseFloat(p.balance) || 0)), 0);
        return (
          // 2026-08-30 — matched to HQ Suppliers: plain white cards, colour on
          // the label and the one figure that matters, rather than four full
          // gradient blocks competing for attention.
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginBottom: 14 }}>
            {/* 2026-11-28 — purchases include fuel deliveries; 1Card tickets are offsets, not money paid out. */}
            <RollupCard icon={<FiDollarSign />}   label={parseFloat(stats.fuelPurchases || 0) > 0 ? 'Bought (GRN + fuel)' : t('totalPurchases')} color="#0ea5e9"
              value={hasPermission('AccountPayables:View') ? `${curSym}${parseFloat(stats.totalPurchases || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'N/A'} />
            <RollupCard icon={<FiTrendingDown />} label={t('totalPaid')}      color="#047857"
              value={hasPermission('AccountPayables:View') ? `${curSym}${parseFloat(stats.totalPaid || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'N/A'} />
            {parseFloat(stats.offset1Card || 0) > 0.01 && (
              <RollupCard icon={<FiTrendingDown />} label="of which 1Card offsets" color="#0e7490"
                value={hasPermission('AccountPayables:View') ? `${curSym}${parseFloat(stats.offset1Card).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'N/A'} />
            )}
            <RollupCard icon={<FiAlertCircle />}  label="We owe"    color={outstandingOnly > 0.01 ? '#b91c1c' : '#0f172a'} highlight
              value={hasPermission('AccountPayables:View') ? `${curSym}${outstandingOnly.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'N/A'} />
            {overPaidOnly > 0.01 && (
              <RollupCard icon={<FiTrendingDown />} label="In credit (paid ahead)" color="#047857"
                value={hasPermission('AccountPayables:View') ? `${curSym}${overPaidOnly.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'N/A'} />
            )}
            {parseFloat(stats.totalCredits || 0) > 0.01 && (
              <RollupCard icon={<FiTrendingDown />} label="Credit Notes" color="#0ea5e9"
                value={hasPermission('AccountPayables:View') ? `${curSym}${parseFloat(stats.totalCredits || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'N/A'} />
            )}
            <RollupCard icon={<FiUsers />} label={t('suppliers')} color="#0f172a"
              value={hasPermission('AccountPayables:View') ? String(stats.suppliers) : 'N/A'} />
          </div>
        );
      })()}

      {/* ── Date Filter Bar ─────────────────────────────────────────── */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16,
        padding: '12px 16px', background: '#f8fafc',
        border: '1px solid #e2e8f0', borderRadius: 10,
      }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: '#64748b' }}>{t('filterByDate')}:</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 12, color: '#64748b' }}>{t('from')}</span>
          <input type="date" value={filterFrom} max={filterTo || _todayStr}
            onChange={e => setFilterFrom(e.target.value)}
            style={{ padding: '6px 10px', borderRadius: 7, border: '1px solid #cbd5e1', fontSize: 13, background: '#fff', color: '#334155', cursor: 'pointer' }} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 12, color: '#64748b' }}>{t('to')}</span>
          <input type="date" value={filterTo} min={filterFrom || undefined} max={_todayStr}
            onChange={e => setFilterTo(e.target.value)}
            style={{ padding: '6px 10px', borderRadius: 7, border: '1px solid #cbd5e1', fontSize: 13, background: '#fff', color: '#334155', cursor: 'pointer' }} />
        </div>
        {/* Quick presets */}
        <button onClick={() => { setFilterFrom(_firstOfMonth); setFilterTo(_todayStr); }}
          style={{ padding: '5px 12px', borderRadius: 7, border: '1px solid #bfdbfe', fontSize: 12, background: '#eff6ff', color: '#1d4ed8', cursor: 'pointer', fontWeight: 600 }}>
          {t('thisMonth')}
        </button>
        <button onClick={() => { setFilterFrom(''); setFilterTo(''); }}
          style={{ padding: '5px 12px', borderRadius: 7, border: '1px solid #e2e8f0', fontSize: 12, background: '#fff', color: '#64748b', cursor: 'pointer' }}>
          {t('allTime')}
        </button>
        <span style={{ marginLeft: 'auto', fontSize: 11, color: '#64748b' }}>
          {filterFrom || filterTo
            ? `${filterFrom || '—'} ${t('to')} ${filterTo || '—'}`
            : t('showingAllTime')}
        </span>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 14, borderBottom: '2px solid #e2e8f0' }}>
        {[
          { key: 'payables', label: t('payables') },
          { key: 'payments', label: t('payments') },
        ].map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            style={{
              padding: '10px 18px', background: 'none', border: 'none',
              borderBottom: tab === t.key ? '3px solid #1d4ed8' : '3px solid transparent',
              color: tab === t.key ? '#1d4ed8' : '#64748b',
              fontWeight: tab === t.key ? 700 : 500, fontSize: 13.5,
              cursor: 'pointer', marginBottom: -2,
            }}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'payables' && (
      <>
      {/* v1.13.43 — universal export (ZRA #30) */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
        <ExportButtons
          rows={payables}
          filename="account-payables"
          sheetName="Payables"
          columns={[
            { key: 'name',            label: 'Supplier' },
            { key: 'phone',           label: 'Phone' },
            { key: 'grn_count',       label: 'GRNs' },
            { key: 'total_purchases', label: 'Total Purchases', format: v => Number(v || 0).toFixed(2) },
            { key: 'total_paid',      label: 'Total Paid',      format: v => Number(v || 0).toFixed(2) },
            { key: 'total_credits',   label: 'Credits',         format: v => Number(v || 0).toFixed(2) },
            { key: 'balance',         label: 'Balance',         format: v => Number(v || 0).toFixed(2) },
            { key: 'last_grn_date',   label: 'Last GRN' },
            { key: 'status',          label: 'Status' },
          ]}
          pdfOptions={{ title: 'Account Payables — Supplier Ledger' }}
        />
      </div>
      <div className="data-table-container">
        <table className="data-table">
          <thead>
            <tr>
              <th>{t('supplier')}</th><th>{t('phone')}</th><th>GRNs · fuel</th><th>Bought</th>
              <th>Paid / offset</th><th>Credits</th><th>{t('balance')}</th><th>Last purchase</th><th>{t('status')}</th><th>{t('action')}</th>
            </tr>
          </thead>
          <tbody>
            {payables.length === 0 ? (
              <tr><td colSpan="10" style={{ textAlign: 'center', color: '#64748b', padding: 40 }}>{t('noSuppliersInLedger')}</td></tr>
            ) : payables.map(p => (
              <tr key={p.id}>
                <td>
                  <button onClick={() => openBreakdown(p)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontWeight: 600, color: '#2563eb', fontSize: 14, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                    {p.supplier_name} <FiChevronRight size={13} />
                  </button>
                </td>
                <td style={{ color: '#64748b' }}>{p.phone || '—'}</td>
                <td style={{ textAlign: 'center' }}>{p.grn_count}{parseInt(p.fuel_count || 0, 10) > 0 ? ` · ${p.fuel_count}` : ''}</td>
                {(() => {
                  // v1.10.79 — display each supplier's totals in THEIR
                  // currency (returned per-row by the backend). Falls
                  // back to the tenant's primary symbol if the currency
                  // field isn't present (older clients / edge case).
                  const ccy = String(p.currency || '').toUpperCase();
                  const sym = ccy === 'K' ? 'K' : ccy === 'FRA' ? '' : ccy === 'USD' ? '$' : curSym;
                  const suffix = ccy === 'FRA' ? ' FRA' : '';
                  // Money reads K12,345.00 everywhere (uniform tables, 2026-12-07); FRA has no cents.
                  const digits = ccy === 'FRA' ? 0 : 2;
                  const fmtCcy = (v) => `${sym}${Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}${suffix}`;
                  const bal = -parseFloat(p.balance || 0);
                  return (
                    <>
                      <td>{fmtCcy(parseFloat(p.total_purchases))}</td>
                      <td style={{ color: '#15803d' }}>{fmtCcy(parseFloat(p.total_paid))}</td>
                      <td style={{ color: parseFloat(p.total_credits || 0) > 0 ? '#0369a1' : '#64748b' }}>
                        {parseFloat(p.total_credits || 0) > 0 ? fmtCcy(parseFloat(p.total_credits)) : '—'}
                      </td>
                      <td style={{ color: bal > 0.01 ? '#15803d' : bal < -0.01 ? '#b91c1c' : '#334155', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {fmtCcy(bal)}
                        {Math.abs(bal) > 0.01 && <span style={{ display: 'block', fontSize: 11, fontWeight: 600 }}>{bal < 0 ? 'we owe' : 'in credit'}</span>}
                      </td>
                    </>
                  );
                })()}
                <td>{formatDate(p.last_purchase_date || p.last_grn_date)}</td>
                <td><span className={`badge ${getStatusBadge(p.status)}`}>{p.status}</span></td>
                <td>
                  <button
                    onClick={() => openPayModal(p)}
                    style={{ padding: '5px 14px', background: '#16a34a', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 13, fontWeight: 600 }}
                  >
                    {t('pay')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </>
      )}

      {tab === 'payments' && (
        <>
          <div style={{ marginBottom: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="text" placeholder={t('searchBySupplierOrRef')} value={paymentSearch}
              onChange={e => setPaymentSearch(e.target.value)}
              style={{ flex: 1, padding: '10px 12px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 13, boxSizing: 'border-box' }} />
            {/* v1.13.43 — universal export (ZRA #30) */}
            <ExportButtons
              rows={apPayments}
              filename="ap-payments"
              sheetName="Payments"
              columns={[
                { key: 'date',             label: 'Date' },
                { key: 'payment_number',   label: 'Reference' },
                { key: 'supplier_name_resolved', label: 'Supplier', format: (v, r) => v || r.supplier_name || '' },
                { key: 'paid_from',        label: 'Paid From' },
                { key: 'description',      label: 'Description' },
                { key: 'amount',           label: 'Amount', format: v => Number(v || 0).toFixed(2) },
              ]}
              pdfOptions={{ title: 'AP Payments' }}
            />
          </div>
          <div className="data-table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('date')}</th><th>{t('reference')}</th><th>{t('supplier')}</th>
                  <th>{t('paidFrom')}</th><th>{t('description')}</th>
                  <th style={{ textAlign: 'right' }}>{t('amount')}</th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  const rows = apPayments.filter(p => matchTokens(
                    paymentSearch,
                    p.supplier_name_resolved, p.supplier_name,
                    p.payment_number, p.description
                  ));
                  if (rows.length === 0) {
                    return <tr><td colSpan="6" style={{ textAlign: 'center', color: '#64748b', padding: 40 }}>No payments recorded.</td></tr>;
                  }
                  const total = rows.reduce((s, p) => s + parseFloat(p.amount || 0), 0);
                  return <>
                    {rows.map(p => (
                      <tr key={p.id}>
                        <td>{formatDate(p.date)}</td>
                        <td style={{ color: '#64748b', fontSize: 12 }}>{p.payment_number || '—'}</td>
                        <td style={{ fontWeight: 600 }}>{p.supplier_name_resolved || p.supplier_name || '—'}</td>
                        <td style={{ color: '#64748b' }}>{p.paid_from || '—'}</td>
                        <td style={{ color: '#64748b' }}>{p.description || '—'}</td>
                        <td style={{ textAlign: 'right', fontWeight: 700, color: '#15803d' }}>K{parseFloat(p.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      </tr>
                    ))}
                    <tr style={{ background: '#f8fafc', fontWeight: 700 }}>
                      <td colSpan="5">TOTAL — {rows.length} payment(s)</td>
                      <td style={{ textAlign: 'right', color: '#15803d' }}>K{total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                    </tr>
                  </>;
                })()}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Breakdown Modal */}
      {breakdown && (
        <Portal>
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ background: '#fff', borderRadius: 12, width: '100%', maxWidth: 1040, maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '18px 24px', borderBottom: '1px solid #e2e8f0', position: 'sticky', top: 0, background: '#fff', zIndex: 1 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>{breakdown.supplier?.supplier_name || breakdown.supplier?.name}</h2>
                <p style={{ margin: '2px 0 0', fontSize: 12, color: '#64748b' }}>Supplier account breakdown</p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button onClick={handleBreakdownPrint} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 14px', borderRadius: 7, border: 'none', background: '#dc2626', color: '#fff', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                  <FiPrinter size={13} /> Print
                </button>
                <button onClick={() => setBreakdown(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}><FiX size={20} /></button>
              </div>
            </div>

            <div style={{ padding: '18px 24px' }}>
              {loadingBreakdown ? (
                <div style={{ textAlign: 'center', color: '#64748b', padding: 32 }}>Loading...</div>
              ) : (() => {
                // ── Unified statement ledger ─────────────────────────────────
                // Convention: invoices in Debit (+), payments + CNs in Credit (−).
                // Balance is signed: positive = you owe supplier, negative = supplier owes you.
                const supplierName = breakdown.supplier?.supplier_name || breakdown.supplier?.name || '';
                const rows = [];
                for (const g of (breakdown.grns || [])) {
                  rows.push({
                    kind: 'INV', date: g.date, doc: g.grn_number, docLink: `/hq/grn-archive?q=${encodeURIComponent(g.grn_number)}`,
                    reference: g.supplier_invoice_number ? `INV# ${g.supplier_invoice_number}` : 'Purchase',
                    debit: parseFloat(g.total_amount) || 0, credit: 0,
                  });
                }
                for (const d of (breakdown.deliveries || [])) {
                  const litres = Number(d.litres_delivered || 0).toLocaleString();
                  rows.push({
                    kind: 'INV', date: d.date, doc: d.delivery_number,
                    reference: `${litres} L ${d.grade_name || 'Fuel'}${d.invoice_number ? ` · inv ${d.invoice_number}` : ''}`,
                    debit: parseFloat(d.total_cost) || 0, credit: 0,
                  });
                }
                for (const p of (breakdown.payments || [])) {
                  rows.push({
                    kind: 'PAY', date: p.date, doc: p.payment_number,
                    reference: p.description || `Payment to ${supplierName}`,
                    debit: 0, credit: parseFloat(p.amount) || 0,
                    _payment: p,
                  });
                }
                for (const c of (breakdown.credits || [])) {
                  const grnRef = c.grn_sync_id ? ` · GRN ${c.grn_sync_id.slice(-8)}` : '';
                  rows.push({
                    kind: 'CN', date: c.date, doc: c.credit_note_number,
                    reference: `${c.reason || 'Credit note'}${c.reference ? ` · ${c.reference}` : ''}${grnRef}`,
                    debit: 0, credit: parseFloat(c.amount) || 0,
                  });
                }
                // 2026-12-18 — 1Card tickets raised at any branch (debit side).
                // Type shows as "1CARD" not "INV" because INV = supplier billed us
                // for something we took; a 1Card ticket is the opposite — we sold
                // the supplier's fuel to their cardholder on their behalf, and the
                // ticket is the paper trail for that draw-down.
                for (const t of (breakdown.onecard_tickets || [])) {
                  const litres = Number(t.litres || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
                  const card = t.card_number ? ` · card ${t.card_number}` : '';
                  const veh = t.vehicle ? ` · ${t.vehicle}` : '';
                  rows.push({
                    kind: '1CARD', date: t.date, doc: t.invoice_number,
                    reference: `1Card invoice @ ${t.branch_name} · ${t.customer_name || 'card holder'}${card}${veh} · ${litres} L${t.grade_name ? ` ${t.grade_name}` : ''}`,
                    debit: parseFloat(t.amount) || 0, credit: 0,
                  });
                }
                // Branch 1Card / HQ-paid auto-payments (settlement/credit side).
                for (const p of (breakdown.branch_payments || [])) {
                  const is1C = p.paid_from === '1Card';
                  rows.push({
                    kind: is1C ? '1CARD' : 'PAY', date: p.date, doc: p.payment_number,
                    reference: `${is1C ? '1Card offset' : 'Paid by HQ'} @ ${p.branch_name}${p.description ? ` · ${String(p.description).replace(/^1Card Sale\s*[—-]\s*/i, '')}` : ''}`,
                    debit: 0, credit: parseFloat(p.amount) || 0,
                  });
                }
                rows.sort((a, b) => {
                  const ad = String(a.date || ''), bd = String(b.date || '');
                  if (ad !== bd) return ad < bd ? -1 : 1;
                  // Same day: invoices before credits so balance looks right.
                  // Debit side first (INV / 1CARD-invoice), then CN, then PAY.
                  const sideRank = (r) => r.debit ? 0 : (r.kind === 'CN' ? 1 : 2);
                  return sideRank(a) - sideRank(b);
                });
                // Window filter — only affects what's shown + the window balance.
                const visible = rows.filter(r => {
                  const d = String(r.date || '').slice(0, 10);
                  if (stmtFrom && d < stmtFrom) return false;
                  if (stmtTo && d > stmtTo) return false;
                  return true;
                });
                // Opening balance = walk every row before the window.
                let opening = 0;
                for (const r of rows) {
                  const d = String(r.date || '').slice(0, 10);
                  if (!stmtFrom || d >= stmtFrom) break;   // all time: nothing comes before it
                  opening += r.debit - r.credit;
                }
                let running = opening;
                const walked = visible.map(r => { running += r.debit - r.credit; return { ...r, balance: running }; });
                const totalDebit = visible.reduce((s, r) => s + r.debit, 0);
                const totalCredit = visible.reduce((s, r) => s + r.credit, 0);
                const closing = opening + totalDebit - totalCredit;
                const fmt = (n) => Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                const today = new Date();
                const stmtDateStr = today.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
                const setThisMonth = () => {
                  const y = today.getFullYear(), m = String(today.getMonth() + 1).padStart(2, '0');
                  const last = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
                  setStmtFrom(`${y}-${m}-01`); setStmtTo(`${y}-${m}-${String(last).padStart(2, '0')}`);
                };
                const setLastMonth = () => {
                  const d = new Date(today.getFullYear(), today.getMonth() - 1, 1);
                  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0');
                  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
                  setStmtFrom(`${y}-${m}-01`); setStmtTo(`${y}-${m}-${String(last).padStart(2, '0')}`);
                };
                const setAllTime = () => { setStmtFrom(''); setStmtTo(''); };
                const windowLabel = (!stmtFrom && !stmtTo) ? 'Showing all time'
                  : `Showing ${stmtFrom || 'start'} → ${stmtTo || 'today'}`;
                const chip = (active) => ({
                  padding: '4px 12px', borderRadius: 999, fontSize: 11, fontWeight: 700, cursor: 'pointer',
                  border: `1px solid ${active ? '#fca5a5' : '#e2e8f0'}`,
                  background: active ? '#fef2f2' : '#fff', color: active ? '#b91c1c' : '#334155',
                });
                // Detect which window chip is active, if any.
                const y = today.getFullYear(), mth = String(today.getMonth() + 1).padStart(2, '0');
                const lastOfThis = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
                const thisStart = `${y}-${mth}-01`, thisEnd = `${y}-${mth}-${String(lastOfThis).padStart(2, '0')}`;
                const prev = new Date(today.getFullYear(), today.getMonth() - 1, 1);
                const py = prev.getFullYear(), pm = String(prev.getMonth() + 1).padStart(2, '0');
                const lastOfPrev = new Date(prev.getFullYear(), prev.getMonth() + 1, 0).getDate();
                const lastStart = `${py}-${pm}-01`, lastEnd = `${py}-${pm}-${String(lastOfPrev).padStart(2, '0')}`;
                const isThisMonth = stmtFrom === thisStart && stmtTo === thisEnd;
                const isLastMonth = stmtFrom === lastStart && stmtTo === lastEnd;
                const isAllTime   = !stmtFrom && !stmtTo;
                const badgeFor = (k) => ({
                  INV:     { bg: '#dcfce7', fg: '#166534' },
                  PAY:     { bg: '#dbeafe', fg: '#1d4ed8' },
                  CN:      { bg: '#fef3c7', fg: '#92400e' },
                  '1CARD': { bg: '#ffedd5', fg: '#9a3412' },
                }[k] || { bg: '#f1f5f9', fg: '#334155' });
                return (
                  <>
                    {/* Header meta */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14, gap: 16, flexWrap: 'wrap' }}>
                      <div style={{ fontSize: 13, color: '#334155' }}>
                        <div><strong>Statement Date:</strong> {stmtDateStr}</div>
                        <div style={{ marginTop: 2 }}><strong>Supplier:</strong> {supplierName}</div>
                      </div>
                      <div style={{ fontSize: 11, color: '#64748b', maxWidth: 360, textAlign: 'right', lineHeight: 1.5 }}>
                        <div><strong>Convention:</strong> invoices in Debit (+), payments + CNs in Credit (−).</div>
                        <div>Balance is signed: positive = you owe supplier, negative = supplier owes you.</div>
                      </div>
                    </div>

                    {/* Statement window */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 14px', marginBottom: 14 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: '#334155' }}>Statement window:</span>
                      <label style={{ fontSize: 11, color: '#64748b' }}>From
                        <input type="date" value={stmtFrom} onChange={e => setStmtFrom(e.target.value)}
                          style={{ marginLeft: 6, padding: '3px 6px', fontSize: 12, border: '1px solid #cbd5e1', borderRadius: 4 }} />
                      </label>
                      <label style={{ fontSize: 11, color: '#64748b' }}>To
                        <input type="date" value={stmtTo} onChange={e => setStmtTo(e.target.value)}
                          style={{ marginLeft: 6, padding: '3px 6px', fontSize: 12, border: '1px solid #cbd5e1', borderRadius: 4 }} />
                      </label>
                      <span onClick={setThisMonth} style={chip(isThisMonth)}>This Month</span>
                      <span onClick={setLastMonth} style={chip(isLastMonth)}>Last Month</span>
                      <span onClick={setAllTime}   style={chip(isAllTime)}>All Time</span>
                      <span style={{ marginLeft: 'auto', fontSize: 11, color: '#64748b', fontStyle: 'italic' }}>{windowLabel}</span>
                    </div>

                    {/* Ledger */}
                    <div style={{ border: '1px solid #e2e8f0', borderRadius: 8, overflow: 'hidden' }}>
                      <table className="phone-cards" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                        <thead>
                          <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#334155' }}>
                            <th style={{ padding: '8px 10px', textAlign: 'left',  fontWeight: 700 }}>Date</th>
                            <th style={{ padding: '8px 10px', textAlign: 'left',  fontWeight: 700 }}>Doc #</th>
                            <th style={{ padding: '8px 10px', textAlign: 'left',  fontWeight: 700 }}>Type</th>
                            <th style={{ padding: '8px 10px', textAlign: 'left',  fontWeight: 700 }}>Reference</th>
                            <th style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#15803d' }}>Debit (+)</th>
                            <th style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: '#b91c1c' }}>Credit (−)</th>
                            <th style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700 }}>Balance</th>
                            <th style={{ padding: '8px 10px' }}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {Math.abs(opening) > 0.01 && (
                            <tr style={{ background: '#fffbeb', borderBottom: '1px solid #fde68a', fontStyle: 'italic', color: '#92400e' }}>
                              <td style={{ padding: '7px 10px' }}>—</td>
                              <td style={{ padding: '7px 10px' }}>Opening balance</td>
                              <td style={{ padding: '7px 10px' }}></td>
                              <td style={{ padding: '7px 10px' }}>Before {stmtFrom || 'window'}</td>
                              <td style={{ padding: '7px 10px' }}></td>
                              <td style={{ padding: '7px 10px' }}></td>
                              <td style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 700 }}>{curSym}{fmt(opening)}</td>
                              <td></td>
                            </tr>
                          )}
                          {walked.length === 0 && (
                            <tr>
                              <td colSpan="8" style={{ padding: 24, textAlign: 'center', color: '#64748b', fontStyle: 'italic' }}>No activity in this window.</td>
                            </tr>
                          )}
                          {walked.map((r, i) => {
                            const b = badgeFor(r.kind);
                            const isEditing = r._payment && editingPayment?.id === r._payment.id;
                            if (isEditing) {
                              const p = r._payment;
                              return (
                                <tr key={`${r.kind}-${r.doc}-${i}`} style={{ borderBottom: '1px solid #f1f5f9', background: '#fffbeb' }}>
                                  <td style={{ padding: '4px 6px' }}>
                                    <input type="date" value={editingPayment.date} onChange={e => setEditingPayment(ep => ({ ...ep, date: e.target.value }))}
                                      style={{ padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: 4, fontSize: 12, width: '100%' }} />
                                  </td>
                                  <td style={{ padding: '7px 10px', color: '#64748b', fontSize: 11 }}>{p.payment_number}</td>
                                  <td style={{ padding: '7px 10px' }}><span style={{ padding: '2px 8px', borderRadius: 4, fontSize: 10, fontWeight: 700, background: b.bg, color: b.fg }}>{r.kind}</span></td>
                                  <td style={{ padding: '4px 6px' }}>
                                    <input type="text" value={editingPayment.description} onChange={e => setEditingPayment(ep => ({ ...ep, description: e.target.value }))}
                                      style={{ padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: 4, fontSize: 12, width: '100%' }} />
                                  </td>
                                  <td></td>
                                  <td style={{ padding: '4px 6px' }}>
                                    <input type="number" value={editingPayment.amount} onChange={e => setEditingPayment(ep => ({ ...ep, amount: e.target.value }))}
                                      style={{ padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: 4, fontSize: 12, width: 90, textAlign: 'right' }} />
                                  </td>
                                  <td></td>
                                  <td style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>
                                    <button onClick={handleSaveEdit} disabled={editSaving} style={{ background: '#16a34a', color: '#fff', border: 'none', borderRadius: 4, padding: '3px 8px', cursor: 'pointer', fontSize: 12, marginRight: 4 }}>
                                      {editSaving ? '...' : <FiSave size={12} />}
                                    </button>
                                    <button onClick={() => { setEditingPayment(null); setEditError(''); }} style={{ background: '#f1f5f9', border: 'none', borderRadius: 4, padding: '3px 8px', cursor: 'pointer', fontSize: 12 }}>
                                      <FiX size={12} />
                                    </button>
                                  </td>
                                </tr>
                              );
                            }
                            return (
                              <tr key={`${r.kind}-${r.doc}-${i}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                <td style={{ padding: '7px 10px', whiteSpace: 'nowrap' }}>{formatDate(r.date)}</td>
                                <td style={{ padding: '7px 10px', color: '#64748b', fontSize: 11 }}>
                                  {r.docLink ? <span style={{ color: '#2563eb' }}>{r.doc}</span> : r.doc}
                                </td>
                                <td style={{ padding: '7px 10px' }}>
                                  <span style={{ padding: '2px 8px', borderRadius: 4, fontSize: 10, fontWeight: 700, background: b.bg, color: b.fg }}>{r.kind}</span>
                                </td>
                                <td style={{ padding: '7px 10px', color: '#334155' }}>{r.reference}</td>
                                <td style={{ padding: '7px 10px', textAlign: 'right', color: '#15803d', fontWeight: r.debit ? 600 : 400 }}>{r.debit ? `+${curSym}${fmt(r.debit)}` : ''}</td>
                                <td style={{ padding: '7px 10px', textAlign: 'right', color: '#b91c1c', fontWeight: r.credit ? 600 : 400 }}>{r.credit ? `−${curSym}${fmt(r.credit)}` : ''}</td>
                                <td style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 700, color: r.balance > 0.01 ? '#b91c1c' : r.balance < -0.01 ? '#15803d' : '#334155' }}>{curSym}{fmt(r.balance)}</td>
                                <td style={{ padding: '7px 10px', whiteSpace: 'nowrap', textAlign: 'right' }}>
                                  {r._payment && r._payment.paid_from !== '1Card' && hasPermission('AccountPayables:Edit') && (
                                    <button onClick={() => { setEditingPayment({ id: r._payment.id, amount: r._payment.amount, date: r._payment.date, description: r._payment.description || '', paid_from: r._payment.paid_from || '' }); setEditError(''); }}
                                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b', marginRight: 4 }}>
                                      <FiEdit2 size={12} />
                                    </button>
                                  )}
                                  {r._payment && r._payment.paid_from !== '1Card' && hasPermission('AccountPayables:Delete') && (
                                    <button onClick={() => handleDeletePayment(r._payment.id)}
                                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#dc2626' }}>
                                      <FiTrash2 size={12} />
                                    </button>
                                  )}
                                  {r._payment && r._payment.paid_from === '1Card' && (
                                    <span style={{ fontSize: 10, fontWeight: 700, color: '#0e7490' }}>1Card</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                          <tr style={{ background: '#f8fafc', fontWeight: 700, borderTop: '2px solid #cbd5e1' }}>
                            <td colSpan="4" style={{ padding: '9px 10px', textAlign: 'right' }}>Window totals:</td>
                            <td style={{ padding: '9px 10px', textAlign: 'right', color: '#15803d' }}>+{curSym}{fmt(totalDebit)}</td>
                            <td style={{ padding: '9px 10px', textAlign: 'right', color: '#b91c1c' }}>−{curSym}{fmt(totalCredit)}</td>
                            <td style={{ padding: '9px 10px', textAlign: 'right', color: closing > 0.01 ? '#b91c1c' : closing < -0.01 ? '#15803d' : '#334155' }}>{curSym}{fmt(closing)}</td>
                            <td></td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    {editError && <div style={{ color: '#dc2626', fontSize: 12, marginTop: 8 }}>{editError}</div>}

                    {/* Closing balance callout */}
                    <div style={{ marginTop: 14, background: closing > 0.01 ? '#fef2f2' : closing < -0.01 ? '#f0fdf4' : '#f8fafc', border: `1px solid ${closing > 0.01 ? '#fecaca' : closing < -0.01 ? '#bbf7d0' : '#e2e8f0'}`, borderRadius: 8, padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 700, fontSize: 14 }}>
                        {closing > 0.01 ? 'We owe:' : closing < -0.01 ? 'Supplier owes us:' : 'Balanced:'}
                      </span>
                      <span style={{ fontWeight: 700, fontSize: 16, color: closing > 0.01 ? '#dc2626' : closing < -0.01 ? '#15803d' : '#334155' }}>{curSym}{fmt(Math.abs(closing))}</span>
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>
        </Portal>
      )}

      {/* Payment Modal — shared component, also used by GRN.js */}
      <ApPaymentFormModal
        open={!!payModal}
        supplier={payModal}
        onClose={() => { setPayModal(null); backTo.current = null; }}
        onSaved={handlePaymentSaved}
      />
      {/* ── AP List Print Overlay ───────────────────────────────────── */}
      {false && showListPrint && (
        <div className="pv-print-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.85)', zIndex: 1000, display: 'flex', flexDirection: 'column', alignItems: 'center', overflowY: 'auto', paddingTop: 60, paddingBottom: 40 }}>
          <div className="no-print" style={{ position: 'fixed', top: 0, left: 0, right: 0, height: 52, background: '#0f172a', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 24px', zIndex: 1001, borderBottom: '1px solid #1e293b' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <FiPrinter size={16} style={{ color: '#64748b' }} />
              <span style={{ color: '#64748b', fontSize: 13, fontWeight: 500 }}>Print Preview — Account Payables ({payables.length} suppliers)</span>
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button onClick={() => window.print()} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '7px 20px', borderRadius: 8, border: 'none', background: '#dc2626', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}><FiPrinter size={14} /> Print</button>
              <button onClick={() => setShowListPrint(false)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 16px', borderRadius: 8, border: '1px solid #334155', background: 'transparent', color: '#64748b', cursor: 'pointer', fontSize: 13 }}><FiX size={14} /> Close</button>
            </div>
          </div>

          <div id="ap-list-document" style={{ width: 794, background: '#fff', margin: '0 auto', boxShadow: '0 25px 60px rgba(0,0,0,0.5)', fontFamily: '"Segoe UI", Arial, sans-serif', fontSize: 12, color: '#0f172a', flexShrink: 0 }}>
            {/* Header */}
            <div style={{ background: 'linear-gradient(135deg, #92400e 0%, #d97706 100%)', padding: '28px 44px 22px', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <div style={{ fontSize: 21, fontWeight: 800, letterSpacing: 0.3, marginBottom: 5 }}>{businessInfo.business_name || 'Business Name'}</div>
                <div style={{ fontSize: 11, opacity: 0.75 }}>{[businessInfo.business_address, businessInfo.business_phone].filter(Boolean).join('  |  ')}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 10, letterSpacing: 2, textTransform: 'uppercase', opacity: 0.65, marginBottom: 6 }}>Account Payables</div>
                <div style={{ fontSize: 15, fontWeight: 700 }}>Supplier Ledger</div>
                <div style={{ fontSize: 10, opacity: 0.6, marginTop: 4 }}>Printed: {new Date().toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
              </div>
            </div>
            {/* Rainbow divider */}
            <div style={{ height: 4, background: 'linear-gradient(90deg, #fbbf24, #d97706, #92400e)' }} />

            <div style={{ padding: '26px 44px 36px' }}>
              {/* Stat chips */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, marginBottom: 24 }}>
                {[
                  { label: 'Total Purchases', value: curSym + parseFloat(stats.totalPurchases).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), bg: '#f8fafc', color: '#334155', border: '#e2e8f0' },
                  { label: 'Total Paid',       value: curSym + parseFloat(stats.totalPaid).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),      bg: '#f0fdf4', color: '#15803d', border: '#bbf7d0' },
                  { label: 'Outstanding',      value: curSym + parseFloat(stats.outstanding).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),    bg: '#fef2f2', color: '#dc2626', border: '#fecaca' },
                  { label: 'Suppliers',        value: stats.suppliers,                                                                                  bg: '#f8fafc', color: '#334155', border: '#e2e8f0' },
                ].map(chip => (
                  <div key={chip.label} style={{ padding: '12px 16px', borderRadius: 10, background: chip.bg, border: `1.5px solid ${chip.border}`, textAlign: 'center' }}>
                    <div style={{ fontSize: 9.5, letterSpacing: 0.8, textTransform: 'uppercase', color: '#64748b', fontWeight: 600, marginBottom: 6 }}>{chip.label}</div>
                    <div style={{ fontSize: 16, fontWeight: 800, color: chip.color }}>{chip.value}</div>
                  </div>
                ))}
              </div>

              {/* Table */}
              <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden', marginBottom: 20 }}>
                <table className="phone-cards" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                  <thead>
                    <tr style={{ background: '#fef2f2' }}>
                      {['#', 'Supplier', 'Phone', 'GRNs', 'Purchases', 'Paid', 'Balance', 'Status'].map((h, i) => (
                        <th key={h} style={{ padding: '8px 12px', textAlign: i >= 4 && i <= 6 ? 'right' : 'left', fontWeight: 600, color: '#dc2626', borderBottom: '1px solid #fecaca', fontSize: 10.5, whiteSpace: 'nowrap' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {payables.map((p, idx) => (
                      <tr key={p.id} style={{ borderBottom: '1px solid #f1f5f9', background: idx % 2 === 1 ? '#f8fafc' : '#fff' }}>
                        <td style={{ padding: '8px 12px', color: '#64748b', fontSize: 10.5 }}>{idx + 1}</td>
                        <td style={{ padding: '8px 12px', fontWeight: 700 }}>{p.supplier_name}</td>
                        <td style={{ padding: '8px 12px', color: '#64748b' }}>{p.phone || '—'}</td>
                        <td style={{ padding: '8px 12px', textAlign: 'center' }}>{p.grn_count}</td>
                        <td style={{ padding: '8px 12px', textAlign: 'right' }}>{curSym}{parseFloat(p.total_purchases).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                        <td style={{ padding: '8px 12px', textAlign: 'right', color: '#15803d', fontWeight: 600 }}>{curSym}{parseFloat(p.total_paid).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                        {/* Flip the sign for display: positive (paid more than owed) → green; negative (we still owe) → red. */}
                        {(() => {
                          const bal = -parseFloat(p.balance || 0);
                          return (
                            <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, color: bal > 0.01 ? '#15803d' : bal < -0.01 ? '#dc2626' : '#334155' }}>
                              {bal < 0 ? '−' : ''}{curSym}{Math.abs(bal).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                          );
                        })()}
                        <td style={{ padding: '8px 12px', color: '#64748b' }}>{p.status}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr style={{ background: '#fef2f2', borderTop: '2px solid #fca5a5' }}>
                      <td colSpan={4} style={{ padding: '10px 12px', fontWeight: 700, fontSize: 11.5, color: '#dc2626' }}>TOTAL — {payables.length} Supplier{payables.length !== 1 ? 's' : ''}</td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 700 }}>{curSym}{parseFloat(stats.totalPurchases).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 700, color: '#15803d' }}>K{parseFloat(stats.totalPaid).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 800, fontSize: 13, color: '#dc2626' }}>K{parseFloat(stats.outstanding).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: 12, display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 9.5, color: '#cbd5e1' }}>{businessInfo.business_name || 'Business'} — Confidential</span>
                <span style={{ fontSize: 9.5, color: '#cbd5e1' }}>Printed: {new Date().toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
              </div>
            </div>
          </div>
        </div>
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


// 2026-08-30 — same card as HQ Suppliers (RollupCard there), so Account
// Payables and HQ Suppliers read as one system rather than two designs.
// White, thin border, colour reserved for the label and for the single
// highlighted figure.
function RollupCard({ icon, label, value, color, highlight }) {
  return (
    <div style={{ background: '#fff', border: `1px solid ${highlight ? color : '#e2e8f0'}`, borderRadius: 10, padding: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color, fontSize: 12, fontWeight: 600 }}>
        {icon} <span>{label}</span>
      </div>
      <div style={{ fontSize: 22, fontWeight: 800, color: highlight ? color : '#0f172a', marginTop: 4 }}>{value}</div>
    </div>
  );
}

export default AccountPayables;
