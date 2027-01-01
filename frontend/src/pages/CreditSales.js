import React, { useEffect, useMemo, useState } from 'react';
import NumberField from '../ux/NumberField';
import { FiPlus, FiTrash2, FiX, FiCreditCard, FiFilter, FiPrinter, FiCheckCircle, FiAlertTriangle } from 'react-icons/fi';
import { getAllTickets, addShiftCreditSale, deleteShiftCreditSale, getShifts, getNozzles } from '../services/fuelApi';
import { getCustomers, getSettings, getSuppliers, getUsers } from '../services/api';
import { fuelSuppliers } from '../ux/supplierRules';
import { typeLitres, typeAmount, setPrice, setGrade } from '../ux/litresMoney';
import { S } from './fuelStyles';
import { printTicket, printTicketList } from './ticketPrint';
import keleteLogo from '../assets/kelete-logo.png';
import { businessToday } from '../utils/businessDate';
// UX-9 — Forecourt kit: summary, live calculator, credit limit, in-app dialogs.
import { PageHero, EmptyState, useDialog } from '../ux/ForecourtKit';
import { fmtK, fmtL, fmtDay, fmtWhen, creditUse, ticketSummary } from '../ux/forecourt';

const today = () => businessToday(); // station's day, not the UTC date

export default function CreditSales() {
  return <TicketsPage method="Credit" />;
}

// One vehicle on the ticket: the attendant can stack several vehicles onto a
// single save. Each line carries its own grade, litres, price, amount — and,
// for Discount tickets, a per-litre discount.
const emptyLine = () => ({
  vehicle_registration: '', fuel_grade_id: '',
  litres: '', amount: '', typed: 'litres',
  price_per_litre: '', discount_per_litre: '',
  receipt_number: '',
});

// Shared implementation used by the Credit Sales, 1Card Sales, Discount
// Sales, Internal Use and RTT Returns pages (each page is a thin re-export
// of TicketsPage with a different `method` prop).
export function TicketsPage({ method }) {
  const isCard = method === '1Card';
  const isDiscount = method === 'Discount';
  const isInternal = method === 'Internal';
  const isRtt = method === 'RTT';
  // Walk-in allowed for Discount / Internal / RTT — none creates a receivable.
  const customerOptional = isDiscount || isInternal || isRtt;
  const pageLabel = isCard ? '1Card'
    : isDiscount ? 'Discount'
    : isInternal ? 'Internal Use'
    : isRtt ? 'RTT'
    : 'Credit';
  const [rows, setRows] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [nozzles, setNozzles] = useState([]);
  const [openShifts, setOpenShifts] = useState([]);
  const [attendants, setAttendants] = useState([]);
  const [seller, setSeller] = useState({});
  const logoUrl = useMemo(() => new URL(keleteLogo, window.location.origin).href, []);
  const [filter, setFilter] = useState({ from: today(), to: today(), customer_id: '', attendant_user_id: '' });
  const [showForm, setShowForm] = useState(false);
  const emptyForm = { shift_id: '', customer_id: '', customer_sync_id: '', customer_name: '', card_number: '', supplier_id: '',
    // Internal Use: purpose (Genset / Workshop / …). RTT: inspector, body, doc ref.
    purpose: '', inspector_name: '', inspector_body: '', doc_ref: '',
    lines: [emptyLine()] };
  const [form, setForm] = useState(emptyForm);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [dialog, ui] = useDialog();
  const [printed, setPrinted] = useState(null);   // brief "printed" stamp after a save
  useEffect(() => { if (!printed) return undefined; const t = setTimeout(() => setPrinted(null), 2800); return () => clearTimeout(t); }, [printed]);
  // Vehicles the picked customer has used before — surfaced as a datalist
  // on every Vehicle input so the operator can pick a plate they already
  // know, but typing a brand-new plate still works (datalist is a
  // suggestion, not a validator).
  const [customerVehicles, setCustomerVehicles] = useState([]);
  useEffect(() => {
    if (isCard) { setCustomerVehicles([]); return; }
    let cid = form.customer_id;
    if (!cid && form.customer_name) {
      const needle = form.customer_name.trim().toLowerCase();
      const match = customers.find(c => String(c.name || '').trim().toLowerCase() === needle);
      if (match) cid = match.id;
    }
    if (!cid) { setCustomerVehicles([]); return; }
    let cancelled = false;
    getAllTickets({ customer_id: cid, method: 'Credit' })
      .then(r => { if (cancelled) return;
        const plates = Array.from(new Set((r.data || []).map(t => String(t.vehicle_registration || '').trim().toUpperCase()).filter(Boolean)));
        setCustomerVehicles(plates);
      })
      .catch(() => setCustomerVehicles([]));
    return () => { cancelled = true; };
  }, [form.customer_id, form.customer_name, customers, isCard]);

  const load = async () => {
    try {
      const [tks, cs, sh, nz, st, sp, us] = await Promise.all([
        getAllTickets({ method, ...stripEmpty(filter) }),
        getCustomers(),
        getShifts({ status: 'Open' }),
        getNozzles(),
        getSettings().catch(() => ({ data: {} })),
        // 1Card picks from suppliers (Engen, Puma, …); harmless on the
        // Credit / Discount pages too.
        isCard ? getSuppliers().catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
        getUsers().catch(() => ({ data: [] })),
      ]);
      setRows(tks.data || []); setCustomers(cs.data || []); setOpenShifts(sh.data || []); setNozzles(nz.data || []);
      setSeller(st.data?.business || {});
      setSuppliers(fuelSuppliers(sp.data));
      setAttendants(us.data || []);
    } catch (e) {}
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [filter.from, filter.to, filter.customer_id, filter.attendant_user_id]);

  const totalLitres = useMemo(() => rows.reduce((s, r) => s + Number(r.litres || 0), 0), [rows]);
  const totalAmount = useMemo(() => rows.reduce((s, r) => s + Number(r.amount || 0), 0), [rows]);

  const grades = useMemo(() => Array.from(new Map(nozzles.map(n => [n.grade_id, n])).values()).filter(n => n.grade_id), [nozzles]);

  // 2026-12-30 — picked by sync_id: a station's supplier and HQ's can share a number.
  const supplierKey = (s) => s.sync_id || String(s.id);
  const pickedSupplier = isCard ? suppliers.find(s => supplierKey(s) === form.supplier_id) || null : null;

  // Per-line helpers. Each takes the index and the new value / grade id; the
  // line-level calculators (typeLitres, typeAmount, setPrice, setGrade)
  // operate on a plain {litres, amount, price_per_litre, typed, ...} object,
  // so they compose cleanly here.
  const patchLine = (i, patch) => setForm((f) => ({ ...f, lines: f.lines.map((ln, idx) => idx === i ? { ...ln, ...patch } : ln) }));
  const applyLine = (i, fn) => setForm((f) => ({ ...f, lines: f.lines.map((ln, idx) => idx === i ? fn(ln) : ln) }));
  const addLine = () => setForm((f) => ({ ...f, lines: [...f.lines, emptyLine()] }));
  const removeLine = (i) => setForm((f) => ({ ...f, lines: f.lines.length <= 1 ? f.lines : f.lines.filter((_, idx) => idx !== i) }));

  // Live totals across every line in the modal.
  const lineAmount = (ln) => {
    const qty = Number(ln.litres || 0);
    const ppl = Number(ln.price_per_litre || 0);
    const disc = isDiscount ? Math.max(0, Number(ln.discount_per_litre || 0)) : 0;
    const net = Math.max(0, ppl - disc);
    // Respect a typed amount when the user entered money rather than litres.
    if (ln.typed === 'amount' && Number(ln.amount) > 0) return Number(ln.amount);
    return Number((qty * net).toFixed(2));
  };
  const formTotals = useMemo(() => {
    let litres = 0, gross = 0, discount = 0, net = 0;
    for (const ln of form.lines) {
      const qty = Number(ln.litres || 0);
      const ppl = Number(ln.price_per_litre || 0);
      const disc = isDiscount ? Math.max(0, Number(ln.discount_per_litre || 0)) : 0;
      const amt = lineAmount(ln);
      litres += qty;
      gross += Number((qty * ppl).toFixed(2));
      discount += Number((qty * disc).toFixed(2));
      net += amt;
    }
    return { litres, gross, discount, net };
  }, [form.lines, isDiscount]);

  const submit = async (e) => {
    e.preventDefault(); setErr(''); setSaving(true);
    try {
      if (!form.shift_id) throw new Error('Pick an open shift / attendant');
      if (isCard && !form.supplier_id) throw new Error('Pick the fuel-card supplier (Engen, Puma, …)');
      const nameRequired = !customerOptional;
      if (nameRequired && !form.customer_name.trim()) throw new Error(isCard ? 'Enter the card-holder name.' : 'Pick the customer.');
      if (isInternal && !form.purpose.trim()) throw new Error('Name the purpose (Genset, Workshop, Staff vehicle, …).');
      if (isRtt) {
        if (!form.inspector_name.trim()) throw new Error('Enter the inspector\u2019s name.');
        if (!form.inspector_body.trim()) throw new Error('Enter the inspection body (ZMBS, ERB, …).');
        if (!form.doc_ref.trim())        throw new Error('Enter the inspection reference document number.');
      }
      if (!form.lines.length) throw new Error('Add at least one vehicle.');
      for (let i = 0; i < form.lines.length; i++) {
        const ln = form.lines[i];
        if (!(Number(ln.price_per_litre) > 0)) throw new Error(`Line ${i + 1}: pick the grade, or enter the price per litre.`);
        if (!(Number(ln.litres) > 0) || !(lineAmount(ln) > 0)) throw new Error(`Line ${i + 1}: enter the litres or the amount.`);
      }
      // Resolve the customer id from the typed name as a fallback (trailing
      // whitespace / case / a race where the customers list loaded after).
      let resolvedCustomerId = form.customer_id;
      let resolvedCustomerSync = form.customer_sync_id;
      if (!isCard && !resolvedCustomerId && form.customer_name) {
        const needle = form.customer_name.trim().toLowerCase();
        const m = customers.find(c => String(c.name || '').trim().toLowerCase() === needle);
        if (m) { resolvedCustomerId = m.id; resolvedCustomerSync = m.sync_id || ''; }
      }

      // Save the lines one at a time: the backend is a per-ticket endpoint and
      // credit-limit / supplier / shift-lock rules must run per insert. If one
      // fails we stop, keep the modal open, drop the saved lines off the list
      // and show the error against what's left.
      const savedRows = [];
      let remaining = form.lines.slice();
      for (let i = 0; i < form.lines.length; i++) {
        const ln = form.lines[i];
        const ppl = Number(ln.price_per_litre || 0);
        const disc = isDiscount ? Math.max(0, Number(ln.discount_per_litre || 0)) : 0;
        const amt = lineAmount(ln);
        try {
          const res = await addShiftCreditSale(form.shift_id, {
            payment_method: method,
            customer_name: form.customer_name.trim(),
            customer_id: !isCard ? (resolvedCustomerId || null) : null,
            customer_sync_id: !isCard ? (resolvedCustomerSync || null) : null,
            supplier_id: pickedSupplier?.id || null,
            supplier_sync_id: pickedSupplier?.sync_id || null,
            card_number: isCard ? form.card_number : '',
            vehicle_registration: ln.vehicle_registration,
            fuel_grade_id: ln.fuel_grade_id || null,
            litres: Number(ln.litres),
            price_per_litre: ppl,
            amount: Number(amt),
            discount_per_litre: disc,
            // Internal Use + RTT payload — backend ignores these fields for
            // other methods.
            purpose: isInternal ? form.purpose.trim() : '',
            inspector_name: isRtt ? form.inspector_name.trim() : '',
            inspector_body: isRtt ? form.inspector_body.trim() : '',
            doc_ref: isRtt ? form.doc_ref.trim() : '',
            receipt_number: ln.receipt_number || '',
          });
          const sh = openShifts.find(s => Number(s.id) === Number(form.shift_id));
          const g  = grades.find(x => Number(x.grade_id) === Number(ln.fuel_grade_id));
          savedRows.push({ ...(res.data || {}),
            attendant_name: sh?.attendant_name || '',
            grade_name: g?.grade_name || '',
            grade_color: g?.grade_color || '',
            supplier_name: pickedSupplier?.name || '',
          });
          remaining = remaining.slice(1);
        } catch (ex) {
          // Stop here. Keep whatever the attendant still has to save on-screen
          // so they can fix the one line that failed without retyping the rest.
          setForm((f) => ({ ...f, lines: remaining }));
          const msg = ex.response?.data?.error || ex.message || 'Save failed';
          const savedCount = savedRows.length;
          setErr(savedCount > 0
            ? `Line ${i + 1}: ${msg} — ${savedCount} ticket${savedCount === 1 ? '' : 's'} saved so far.`
            : `Line ${i + 1}: ${msg}`);
          if (savedCount > 0) await load();
          return;
        }
      }
      // All lines saved — close the modal, refresh the list, and print them
      // as ONE run (rather than popping a print dialog per line).
      setShowForm(false); setForm(emptyForm); await load();
      if (savedRows.length === 1) {
        printTicket(savedRows[0], method, seller, logoUrl);
      } else if (savedRows.length > 1) {
        printTicketList(savedRows, method, { from: today(), to: today() }, seller, logoUrl);
      }
      setPrinted(`${savedRows.length} ticket${savedRows.length === 1 ? '' : 's'}`);
    } catch (ex) { setErr(ex.response?.data?.error || ex.message || 'Save failed'); }
    finally { setSaving(false); }
  };

  const remove = async (r) => {
    if (!(await ui.confirm({ title: 'Delete ticket', text: `Delete ticket for ${r.customer_name}?`, okLabel: 'Delete', danger: true }))) return;
    try { await deleteShiftCreditSale(r.id); await load(); }
    catch (ex) { await ui.alert({ title: 'Delete failed', text: ex.response?.data?.error || 'Delete failed' }); }
  };

  const heroTitle = isCard
    ? '1Card Sales (Supplier Offset)'
    : isDiscount
      ? 'Discount Sales (Cut-Price Fuel)'
      : isInternal
        ? 'Internal Use (Fuel for Station\u2019s Own Use)'
        : isRtt
          ? 'RTT Returns (Calibration Test)'
          : 'Credit Sales (Receivables)';
  const heroSubtitle = isCard
    ? 'Fuel drawn against a supplier\u2019s 1Card — each ticket pays down that supplier\u2019s AP'
    : isDiscount
      ? 'Fuel sold at a cut price — paid in cash at the net amount, no receivable created'
      : isInternal
        ? 'Fuel drawn for the station\u2019s own consumption — genset, workshop, demos. No cash, no customer.'
        : isRtt
          ? 'Regulatory calibration: fuel pumped out and poured back into the same tank. Drawer keeps no cash.'
          : 'Fuel taken on account — every ticket adds to what the customer owes';

  return (
    <div style={S.page} className="k-page">
      <PageHero icon={<FiCreditCard />} title={heroTitle} date={today()}
        subtitle={heroSubtitle}
        actions={<>
          <button type="button" onClick={() => printTicketList(rows, method, filter, seller, logoUrl)} className="k-fc-btn-ghost" disabled={rows.length === 0} title="Print the full list below"><FiPrinter /> Print List</button>
          <button type="button" onClick={() => { setForm({ ...emptyForm, lines: [emptyLine()] }); setErr(''); setShowForm(true); }} className="k-fc-btn-hero"><FiPlus /> New {pageLabel} Ticket</button>
        </>} />

      {printed && <div className="k-stamp" role="status"><FiCheckCircle aria-hidden="true" /> Saved and sent to the printer — {printed}</div>}

      {(() => {
        const sum = ticketSummary(rows);
        return (
          <div className="k-tix-summary" aria-label="Tickets in this range">
            <div><span>Tickets</span><strong className="k-fc-num">{sum.count}</strong></div>
            <div><span>Litres</span><strong className="k-fc-num">{fmtL(sum.litres, 2)}</strong></div>
            <div><span>Amount</span><strong className="k-fc-num">{fmtK(sum.amount)}</strong></div>
            <div className="k-tix-grades">
              <span>Litres by grade</span>
              {sum.litres > 0 ? (
                <>
                  <div className="k-tix-bar" role="img" aria-label={sum.grades.map((g) => `${g.name} ${fmtL(g.litres, 2)}`).join(', ')}>
                    {sum.grades.map((g) => <div key={g.name} style={{ width: `${(g.litres / sum.litres) * 100}%`, background: g.color }} />)}
                  </div>
                  <div className="k-tix-legend">{sum.grades.map((g) => <span key={g.name}><i style={{ background: g.color }} aria-hidden="true" />{g.name} {fmtL(g.litres)}</span>)}</div>
                </>
              ) : <em>No litres yet</em>}
            </div>
          </div>
        );
      })()}

      {/* Filters */}
      <div style={{ ...S.card, padding: 14, marginBottom: 16, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <FiFilter />
        <label style={S.lbl}>From<input type="date" value={filter.from} onChange={e => setFilter({ ...filter, from: e.target.value })} style={S.input} /></label>
        <label style={S.lbl}>To<input type="date" value={filter.to} onChange={e => setFilter({ ...filter, to: e.target.value })} style={S.input} /></label>
        {!isCard && (
          <label style={S.lbl}>Customer
            <select value={filter.customer_id} onChange={e => setFilter({ ...filter, customer_id: e.target.value })} style={S.input}>
              <option value="">All</option>
              {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        )}
        <label style={S.lbl}>Attendant
          <select value={filter.attendant_user_id} onChange={e => setFilter({ ...filter, attendant_user_id: e.target.value })} style={S.input}>
            <option value="">All</option>
            {attendants.map(u => <option key={u.id} value={u.id}>{u.name || u.email || `User #${u.id}`}</option>)}
          </select>
        </label>
        <div style={{ marginLeft: 'auto', fontSize: 13, color: '#334155' }} className="k-fc-num">
          <strong>{rows.length}</strong> tickets · <strong>{fmtL(totalLitres, 2)}</strong> · <strong>{fmtK(totalAmount)}</strong>
        </div>
      </div>

      {/* Table */}
      <div style={S.card} className="k-table-scroll">
        <table style={S.table} className="phone-cards">
          <thead><tr>
            <th style={S.th}>Date</th>
            <th style={S.th}>Attendant / Shift</th>
            {isCard && <th style={S.th}>Supplier</th>}
            <th style={S.th}>{isCard ? 'Card Holder · #' : 'Customer'}</th>
            <th style={S.th}>Vehicle</th>
            <th style={S.th}>Grade</th>
            <th style={{ ...S.th, textAlign: 'right' }}>Litres</th>
            <th style={{ ...S.th, textAlign: 'right' }}>K/L</th>
            {isDiscount && <th style={{ ...S.th, textAlign: 'right' }}>Disc K/L</th>}
            <th style={{ ...S.th, textAlign: 'right' }}>Amount</th>
            <th style={S.th}>Receipt #</th>
            <th style={S.th}></th>
          </tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td style={S.td}>{fmtDay(r.date || (r.created_at || '').slice(0, 10))}</td>
                <td style={S.td}>{r.attendant_name || '-'} <span style={{ color: '#475569', fontSize: 12 }}>(shift #{r.shift_id})</span></td>
                {isCard && <td style={S.td}><strong>{r.supplier_name || <span style={{ color: '#b91c1c' }}>— no supplier —</span>}</strong></td>}
                <td style={S.td}><strong>{r.customer_name}</strong>{r.card_number ? <span style={{ color: '#475569' }}> · {r.card_number}</span> : null}</td>
                <td style={S.td}>{r.vehicle_registration || '-'}</td>
                <td style={S.td}><span style={S.pill(r.grade_color || '#64748b')}>{r.grade_name || '-'}</span></td>
                <td style={S.tdR}>{fmtL(r.litres, 2)}</td>
                <td style={S.tdR}>{fmtK(r.price_per_litre)}</td>
                {isDiscount && <td style={S.tdR}>{fmtK(r.discount_per_litre || 0)}</td>}
                <td style={S.tdR}><strong>{fmtK(r.amount)}</strong></td>
                <td style={S.td}>{r.receipt_number || '-'}</td>
                <td style={S.td}>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button onClick={() => printTicket(r, method, seller, logoUrl)} style={S.iconBtn} title="Print invoice" aria-label={`Print ticket for ${r.customer_name}`}><FiPrinter /></button>
                    <button onClick={() => remove(r)} style={S.iconBtnDanger} title="Delete" aria-label={`Delete ticket for ${r.customer_name}`}><FiTrash2 /></button>
                  </div>
                </td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={12} style={{ padding: 0 }}><EmptyState art={<FiCreditCard size={40} color="#b45309" />} title="No tickets in this range" text={`Change the dates, or write a new ${pageLabel.toLowerCase()} ticket for an attendant on an open shift.`} /></td></tr>}
          </tbody>
        </table>
      </div>

      {/* New ticket modal */}
      {showForm && (
        <div style={S.backdrop} className="k-modal-backdrop" onClick={() => setShowForm(false)}>
          <div style={{ ...S.modal, width: 'min(820px, 95vw)' }} className="k-modal" onClick={e => e.stopPropagation()}>
            <div style={S.modalHeader}>
              <h3 style={{ margin: 0 }}>New {pageLabel} Ticket</h3>
              <button onClick={() => setShowForm(false)} style={S.iconBtn}><FiX /></button>
            </div>
            <form onSubmit={submit}>
              {err && <div style={S.errBox}>{err}</div>}
              <div style={S.formGrid} className="k-form-grid">
                <label style={{ ...S.lbl, gridColumn: '1 / -1' }}>Attendant / Shift *
                  <select value={form.shift_id} onChange={e => setForm({ ...form, shift_id: e.target.value })} required style={S.input}>
                    <option value="">-- pick an open shift --</option>
                    {openShifts.map(s => {
                      const biz = s.shift_date || String(s.opened_at || '').slice(0, 10);
                      const stampDay = String(s.opened_at || '').slice(0, 10);
                      const label = (biz && biz !== stampDay)
                        ? `${s.attendant_name} (shift #${s.id}, business day ${biz})`
                        : `${s.attendant_name} (shift #${s.id}, opened ${fmtWhen(s.opened_at)})`;
                      return <option key={s.id} value={s.id}>{label}</option>;
                    })}
                    {openShifts.length === 0 && <option disabled>No open shifts — open one from Attendant Shifts first</option>}
                  </select>
                </label>
                {isCard ? (
                  <>
                    <label style={{ ...S.lbl, gridColumn: '1 / -1' }}>Supplier *
                      <select value={form.supplier_id} onChange={e => setForm({ ...form, supplier_id: e.target.value })} required style={S.input}>
                        <option value="">-- pick the fuel-card supplier --</option>
                        {suppliers.map(s => <option key={supplierKey(s)} value={supplierKey(s)}>{s.name}</option>)}
                        {suppliers.length === 0 && <option disabled>No suppliers — add one under Suppliers &amp; Customers first</option>}
                      </select>
                    </label>
                    <label style={S.lbl}>Card Holder *
                      <input value={form.customer_name} onChange={e => setForm({ ...form, customer_name: e.target.value })} required style={S.input} placeholder="Name on 1Card" />
                    </label>
                    <label style={S.lbl}>Card Number
                      <input value={form.card_number} onChange={e => setForm({ ...form, card_number: e.target.value })} style={S.input} placeholder="last 4 or full" />
                    </label>
                  </>
                ) : (
                  <label style={{ ...S.lbl, gridColumn: '1 / -1' }}>{customerOptional ? 'Customer' : 'Customer *'}
                    <input list="cs-customer-list" value={form.customer_name} onChange={e => {
                      const match = customers.find(c => c.name === e.target.value);
                      setForm({ ...form, customer_name: e.target.value, customer_id: match?.id || '', customer_sync_id: match?.sync_id || '' });
                    }} required={!customerOptional} style={S.input}
                    placeholder={isInternal ? 'Optional — defaults to "Internal Use"'
                      : isRtt ? 'Optional — defaults to "RTT Calibration"'
                      : isDiscount ? 'Optional — leave blank for a walk-in sale'
                      : 'Type or pick from Suppliers & Customers → Customers'} />
                    <datalist id="cs-customer-list">
                      {customers.map(c => <option key={c.id} value={c.name} />)}
                    </datalist>
                  </label>
                )}

                {isInternal && (
                  <label style={{ ...S.lbl, gridColumn: '1 / -1' }}>Purpose *
                    <input list="cs-purpose-list" value={form.purpose} onChange={e => setForm({ ...form, purpose: e.target.value })} required style={S.input}
                      placeholder="Genset, Workshop, Staff vehicle, Demo, …" />
                    <datalist id="cs-purpose-list">
                      <option value="Genset" />
                      <option value="Workshop" />
                      <option value="Staff vehicle" />
                      <option value="Demo" />
                      <option value="Site generator" />
                    </datalist>
                  </label>
                )}

                {isRtt && (
                  <>
                    <label style={S.lbl}>Inspector *
                      <input value={form.inspector_name} onChange={e => setForm({ ...form, inspector_name: e.target.value })} required style={S.input}
                        placeholder="Name of the inspector" />
                    </label>
                    <label style={S.lbl}>Inspection Body *
                      <input list="cs-body-list" value={form.inspector_body} onChange={e => setForm({ ...form, inspector_body: e.target.value })} required style={S.input}
                        placeholder="ZMBS, ERB, Internal Audit, …" />
                      <datalist id="cs-body-list">
                        <option value="ZMBS" />
                        <option value="ERB" />
                        <option value="Internal Audit" />
                      </datalist>
                    </label>
                    <label style={{ ...S.lbl, gridColumn: '1 / -1' }}>Reference Document *
                      <input value={form.doc_ref} onChange={e => setForm({ ...form, doc_ref: e.target.value })} required style={S.input}
                        placeholder="Inspection reference / certificate number" />
                    </label>
                  </>
                )}

                {/* Lines — one row per vehicle being fuelled on this save. */}
                <div style={{ gridColumn: '1 / -1' }}>
                  <div style={{ fontWeight: 700, color: '#334155', marginTop: 4 }}>Vehicles on this ticket</div>
                  <div style={{ display: 'grid', gap: 8, marginTop: 6 }}>
                    {form.lines.map((ln, i) => (
                      <LineRow key={i} index={i} line={ln} grades={grades} isDiscount={isDiscount}
                        customerVehicles={!isCard ? customerVehicles : []}
                        onChange={(patch) => patchLine(i, patch)}
                        onApply={(fn) => applyLine(i, fn)}
                        onRemove={() => removeLine(i)}
                        removable={form.lines.length > 1}
                      />
                    ))}
                  </div>
                  <button type="button" onClick={addLine} style={{ marginTop: 10, padding: '10px 14px', fontSize: 14, fontWeight: 700, width: '100%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 10, border: '2px dashed #2563eb', background: '#eff6ff', color: '#1d4ed8', cursor: 'pointer' }}>
                    <FiPlus /> Add another vehicle
                  </button>
                </div>

                {(() => {
                  const cust = !isCard ? customers.find((c) => String(c.id) === String(form.customer_id)) : null;
                  const cu = cust && !isDiscount ? creditUse(cust, formTotals.net) : null;
                  return (
                    <div className="k-calc" style={{ gridColumn: '1 / -1' }} aria-live="polite">
                      <div className="k-calc-sum k-fc-num">
                        <span><b>{fmtL(formTotals.litres, 2)}</b><em>litres total</em></span>
                        {isDiscount ? (
                          <>
                            <i aria-hidden="true">=</i>
                            <span><b>{fmtK(formTotals.gross)}</b><em>gross</em></span>
                            <i aria-hidden="true">−</i>
                            <span><b>{fmtK(formTotals.discount)}</b><em>discount</em></span>
                            <i aria-hidden="true">=</i>
                            <span className="k-calc-total"><b>{fmtK(formTotals.net)}</b><em>customer pays</em></span>
                          </>
                        ) : (
                          <>
                            <i aria-hidden="true">=</i>
                            <span className="k-calc-total"><b>{fmtK(formTotals.net)}</b><em>{isInternal ? 'fuel value (no cash)' : isRtt ? 'fuel value (returned to tank)' : 'on this ticket'}</em></span>
                          </>
                        )}
                      </div>
                      {cu && cu.limit != null && (
                        <div className={`k-credit${cu.over > 0 ? ' is-over' : ''}`}>
                          <div className="k-credit-row">
                            <span>{cust.name} owes <b className="k-fc-num">{fmtK(cu.owed)}</b> · after this ticket <b className="k-fc-num">{fmtK(cu.after)}</b> of a <b className="k-fc-num">{fmtK(cu.limit)}</b> limit</span>
                          </div>
                          <div className="k-credit-bar" role="img" aria-label={`Credit used after this ticket: ${Math.round(cu.pct * 100)}% of the limit`}>
                            <div style={{ width: `${Math.min(100, (cu.owed / cu.limit) * 100)}%` }} className="k-credit-owed" />
                            <div style={{ width: `${Math.max(0, Math.min(100, cu.pct * 100) - Math.min(100, (cu.owed / cu.limit) * 100))}%` }} className="k-credit-new" />
                          </div>
                          {cu.over > 0 && <div className="k-credit-warn"><FiAlertTriangle aria-hidden="true" /> {fmtK(cu.over)} over the credit limit — check with a supervisor before fuelling.</div>}
                        </div>
                      )}
                      {cust && cu && cu.limit == null && <div className="k-muted" style={{ fontSize: 12.5 }}>{cust.name} owes {fmtK(cu.owed)} · no credit limit set.</div>}
                    </div>
                  );
                })()}
              </div>
              <div style={S.modalFooter}>
                <button type="button" onClick={() => setShowForm(false)} style={S.btnSecondary}>Cancel</button>
                <button type="submit" disabled={saving} style={S.btnPrimary}>
                  {saving ? 'Saving…' : `Save ${form.lines.length} Ticket${form.lines.length === 1 ? '' : 's'}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {dialog}
    </div>
  );
}

// One editable vehicle line inside the New-Ticket modal.
function LineRow({ index, line, grades, isDiscount, customerVehicles, onChange, onApply, onRemove, removable }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: isDiscount ? '1fr 1.2fr 1fr 1fr 1fr 1fr auto' : '1fr 1.2fr 1fr 1fr 1fr auto',
                   gap: 8, alignItems: 'end', padding: '8px 10px', background: '#f8fafc',
                   border: '1px solid #e2e8f0', borderRadius: 8 }}
         className="k-line-row">
      <label style={S.lbl}>Vehicle
        <input list={`cs-vehicle-list-${index}`}
          value={line.vehicle_registration}
          onChange={e => onChange({ vehicle_registration: e.target.value.toUpperCase() })}
          style={S.input}
          placeholder={customerVehicles.length ? 'Pick or type' : 'e.g. CAA 3626'} />
        {customerVehicles.length > 0 && (
          <datalist id={`cs-vehicle-list-${index}`}>
            {customerVehicles.map(v => <option key={v} value={v} />)}
          </datalist>
        )}
      </label>
      <label style={S.lbl}>Grade
        <select value={line.fuel_grade_id} onChange={e => {
          const id = e.target.value;
          onApply((c) => setGrade(c, id, grades.find(g => Number(g.grade_id) === Number(id))?.price_per_litre));
        }} style={S.input}>
          <option value="">—</option>
          {grades.map(g => <option key={g.grade_id} value={g.grade_id}>{g.grade_name}</option>)}
        </select>
      </label>
      <label style={S.lbl}>Litres *
        <NumberField value={line.litres} onChange={v => onApply((c) => typeLitres(c, v))} style={S.input} suffix="L" />
      </label>
      <label style={S.lbl}>Price / L
        <NumberField decimals={4} value={line.price_per_litre} onChange={v => onApply((c) => setPrice(c, v))} style={S.input} prefix="K" suffix="/L" />
      </label>
      {isDiscount && (
        <label style={S.lbl}>Disc / L
          <NumberField decimals={4} value={line.discount_per_litre}
            onChange={v => onChange({ discount_per_litre: v })}
            style={S.input} prefix="K" suffix="/L" />
        </label>
      )}
      <label style={S.lbl}>Amount *
        <NumberField value={line.amount} onChange={v => onApply((c) => typeAmount(c, v))} style={{ ...S.input, fontWeight: 800 }} prefix="K" />
      </label>
      <button type="button" onClick={onRemove} disabled={!removable}
              style={{ ...S.iconBtnDanger, opacity: removable ? 1 : 0.4, cursor: removable ? 'pointer' : 'not-allowed' }}
              title={removable ? 'Remove this vehicle' : 'At least one vehicle is required'}
              aria-label={`Remove vehicle line ${index + 1}`}>
        <FiTrash2 />
      </button>
    </div>
  );
}

function stripEmpty(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (v !== '' && v != null) out[k] = v;
  return out;
}
