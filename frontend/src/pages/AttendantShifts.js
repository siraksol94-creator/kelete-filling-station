import React, { useEffect, useMemo, useRef, useState } from 'react';
import NumberField from '../ux/NumberField';
import { FiPlus, FiX, FiPlay, FiStopCircle, FiClock, FiCheckCircle, FiTrash2, FiFileText, FiEdit, FiUnlock } from 'react-icons/fi';
import { getShifts, getShiftsWorked, getShift, openShift, closeShift, getNozzles, getTanks, getPumpsWithNozzles, addShiftCreditSale, reopenShift, deleteShift } from '../services/fuelApi';
import { getUsers, getCustomers } from '../services/api';
import { S } from './fuelStyles';
import { businessToday, stationTime } from '../utils/businessDate';
import { useHotkeys } from '../ux/useHotkeys';
import { closeChecklist, cleanStreak, shiftSummary, formatKwacha, pumpInUse } from '../ux/fuelProgress';
import { fmtK, fmtDay, fmtWhen as whenOf } from '../ux/forecourt';
import TimeNow from '../ux/TimeNow';
// 2026-12-16 — overnight shifts (backend services/shiftSpan.js): a shift that
// ran 17:00 → 09:00 is one money record but counts as 2 shifts.
const hoursText = (h) => { const m = Math.round(Number(h || 0) * 60); return `${Math.floor(m / 60)}h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}m` : ''}`; };
const runsIntoText = (list) => (list || []).map((p) => `${p.type} ${fmtDay(p.date)}`).join(', ');
import { Checklist, ProgressBar, ShortcutHelp, ShortcutHint, SummaryStrip, Kbd } from '../ux/components';
import FuelLoader from '../ux/FuelLoader';
import AttendantAvatar, { Celebration } from '../ux/AttendantAvatar';
import { profileFor, milestones } from '../ux/attendantLevel';
import { usePasswordDialog } from '../ux/PasswordDialog';
// UX-10 — shared header, in-app dialogs, the station-day ring.
import { PageHero, useDialog } from '../ux/ForecourtKit';
import StationDay from '../ux/StationDay';

// Thousands separator for display (handles partial typing like "384343."
// so the user can still key a decimal point without the formatter eating it).
function formatThousands(v) {
  if (v === '' || v == null) return '';
  const s = String(v);
  const [intPart, decPart] = s.split('.');
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decPart !== undefined ? `${withCommas}.${decPart}` : withCommas;
}

function fmtNum(n, dec = 2) {
  const num = Number(n);
  if (!isFinite(num)) return '-';
  return num.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

export default function AttendantShifts() {
  const [shifts, setShifts] = useState([]);
  const [users, setUsers] = useState([]);
  const [nozzles, setNozzles] = useState([]);
  const [tanks, setTanks] = useState([]);
  const [customers, setCustomers] = useState([]);   // from the standard customers table (same as Account Receivables)
  const [pumps, setPumps] = useState([]);     // [{id, code, name, nozzles: [...]}]

  const [openForm, setOpenForm] = useState(null);
  const [closingShift, setClosingShift] = useState(null);
  const [cd, setCd] = useState({
    readings: {},                                // { readingId: { closing_reading, testing_litres } }
    credit_sales: [],                            // [{ customer_name, fleet_customer_id, vehicle_registration, fuel_grade_id, litres, price_per_litre, receipt_number }]
    dips: {},                                    // { tankId: dip_litres }
    payment_cash: '', payment_swipes: '', payment_1card: '', payment_mobile: '', payment_other: '',
    notes: '',
  });
  const [err, setErr] = useState('');
  const [viewShift, setViewShift] = useState(null);
  // Quick ticket modal (during an open shift). payment_method decides
  // which flavour (Credit = fleet receivable, 1Card = Engen pre-paid card).
  const [ticketShift, setTicketShift] = useState(null);  // {id, attendant_name}
  const [ticketMethod, setTicketMethod] = useState('Credit');
  const [ticket, setTicket] = useState({ customer_name: '', customer_id: '', card_number: '', vehicle_registration: '', fuel_grade_id: '', litres: '', price_per_litre: '', receipt_number: '' });
  const [savingTicket, setSavingTicket] = useState(false);
  // UX-1
  const [loaded, setLoaded] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [celebrate, setCelebrate] = useState(null);   // { who, items } after a milestone
  const [passwordDialog, askPassword] = usePasswordDialog();   // UX-3: masked, replaces window.prompt
  const [dialog, ui] = useDialog();   // UX-10: in-app confirm / alert
  const [worked, setWorked] = useState([]);
  // 2026-12-24 — table filters live in the hero (like Fuel Cash Report).
  // Default: today, All shifts. Crew stats + summary strip + streak still
  // read the full shifts state; only the table rows narrow down.
  const [filterDate, setFilterDate] = useState(businessToday());
  const [filterShiftType, setFilterShiftType] = useState('ALL');
  const closeFormRef = useRef(null);
  const openFormRef = useRef(null);

  const load = async () => {
    try {
      const [sh, u, n, t, cs, p] = await Promise.all([getShifts(), getUsers(), getNozzles(), getTanks(), getCustomers(), getPumpsWithNozzles()]);
      setShifts(sh.data || []);
      setUsers((u.data || []).filter(x => x.status === 'Active'));
      setNozzles(n.data || []);
      setTanks(t.data || []);
      setCustomers(cs.data || []);
      setPumps(p.data || []);
      setLoaded(true);
      // This month's shifts worked, per attendant (the 1st → today).
      getShiftsWorked({ from: `${businessToday().slice(0, 8)}01`, to: businessToday() })
        .then(r => setWorked(r.data?.attendants || [])).catch(() => {});
      return { shifts: sh.data || [] };
    } catch (e) {}
    setLoaded(true);
    return null;
  };
  useEffect(() => { load(); }, []);
  // Opening the Open Shift box reads the shifts again: another till may have
  // taken or freed a pump since this page was loaded.
  const openingShift = !!openForm;
  useEffect(() => { if (openingShift) load(); }, [openingShift]);

  // ── Open ─────────────────────────────────────────────────────────────
  const submitOpen = async (e) => {
    e.preventDefault(); setErr('');
    if (!openForm.attendant_user_id) { setErr('Pick an attendant'); return; }
    if (openForm.nozzle_ids.length === 0) { setErr('Pick at least one nozzle'); return; }
    const taken = pumps.find(p => pumpInUse(p, shifts) && (p.nozzles || []).some(n => openForm.nozzle_ids.includes(n.id)));
    if (taken) { const by = pumpInUse(taken, shifts); setErr(`${taken.code} is in use by ${by.attendant_name}, shift #${by.id}. Untick it, or close that shift first.`); return; }
    try { await openShift(openForm); setOpenForm(null); await load(); }
    catch (ex) { setErr(ex.response?.data?.error || 'Open failed'); load(); }
  };

  // ── Close ────────────────────────────────────────────────────────────
  const beginClose = async (sh) => {
    try {
      const full = (await getShift(sh.id)).data;
      setClosingShift(full);
      // Prefill from saved readings/dips so a Reopen → Close doesn't ask
      // the attendant to retype what was already captured. Empty for a
      // first-time close so the operator must type the real meter value.
      const init = {};
      (full.readings || []).forEach(r => {
        const prev = r.closing_reading != null && Number(r.closing_reading) > 0 ? String(r.closing_reading) : '';
        init[r.id] = { closing_reading: prev };
      });
      const tankIds = Array.from(new Set((full.readings || []).map(r => r.tank_id).filter(Boolean)));
      const dipsInit = {};
      tankIds.forEach(tid => { dipsInit[tid] = ''; });
      (full.dips || []).forEach(d => {
        if (d.dip_litres != null) dipsInit[d.tank_id] = String(d.dip_litres);
      });
      setCd({
        readings: init, credit_sales: [], dips: dipsInit,
        payment_cash:   full.payment_cash   ? String(full.payment_cash)   : '',
        payment_swipes: full.payment_swipes ? String(full.payment_swipes) : '',
        payment_1card:  full.payment_1card  ? String(full.payment_1card)  : '',
        payment_mobile: full.payment_mobile ? String(full.payment_mobile) : '',
        payment_other:  full.payment_other  ? String(full.payment_other)  : '',
        notes: full.notes || '',
        shift_date: full.shift_date || String(full.opened_at || '').slice(0, 10) || businessToday(),
        closed_at:  full.closed_at ? String(full.closed_at).slice(0, 10) : businessToday(),
      });
      setErr('');
    } catch (e) {}
  };

  // Live calculations. Rows sorted so Petrol lands first (P1, P2, ... P8),
  // then Diesel (D1, D2, ...), then anything else (K/A for paraffin etc.),
  // each group ordered by the numeric part of the nozzle code.
  const liveNozzleRows = useMemo(() => {
    if (!closingShift) return [];
    const groupOrder = { P: 0, D: 1, K: 2 };
    const sorted = [...(closingShift.readings || [])].sort((a, b) => {
      const ag = groupOrder[(a.nozzle_code || '').charAt(0).toUpperCase()] ?? 9;
      const bg = groupOrder[(b.nozzle_code || '').charAt(0).toUpperCase()] ?? 9;
      if (ag !== bg) return ag - bg;
      const an = parseInt(String(a.nozzle_code).replace(/\D/g, ''), 10) || 0;
      const bn = parseInt(String(b.nozzle_code).replace(/\D/g, ''), 10) || 0;
      return an - bn;
    });
    return sorted.map(r => {
      const rawC = cd.readings[r.id]?.closing_reading;
      const c = rawC === '' || rawC == null ? null : Number(rawC);
      const invalid = c != null && c < r.opening_reading;
      const sold = c != null && !invalid ? Math.max(c - r.opening_reading, 0) : 0;
      const amt = sold * r.price_per_litre;
      return { ...r, closing: c, sold, amt, invalid };
    });
  }, [closingShift, cd.readings]);

  // UX-1 — Close Shift checklist (counts what's already on screen; no new rules).
  const checklist = useMemo(() => closeChecklist(liveNozzleRows), [liveNozzleRows]);
  const meterKeyDown = (e, idx) => {
    if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
    e.preventDefault();                       // Enter = next meter, not "submit"
    const form = closeFormRef.current;
    const next = form && form.querySelector(`[data-k-meter="${idx + 1}"]`);
    if (next) next.focus();
    else form && form.querySelector('[data-k-save]')?.focus();
  };
  useEffect(() => {
    if (!closingShift) return;
    const t = setTimeout(() => {
      const form = closeFormRef.current;
      const first = form && Array.from(form.querySelectorAll('[data-k-meter]')).find(el => !el.value);
      (first || (form && form.querySelector('[data-k-meter="0"]')))?.focus();
    }, 50);
    return () => clearTimeout(t);
  }, [closingShift]);

  const startOpen = () => {
    const h = new Date().getHours();
    setErr('');
    // Default to the shift type by clock, but if that one is blocked by an
    // open opposite-window shift, fall back to the only allowed value so
    // the picker opens on a legal choice.
    const openTypes = new Set((shifts || []).filter(s => s.status === 'Open').map(s => String(s.shift_type || 'DAY').toUpperCase()));
    let shiftType = (h >= 6 && h < 18) ? 'DAY' : 'NIGHT';
    if (shiftType === 'DAY' && openTypes.has('NIGHT') && !openTypes.has('DAY')) shiftType = 'NIGHT';
    if (shiftType === 'NIGHT' && openTypes.has('DAY') && !openTypes.has('NIGHT')) shiftType = 'DAY';
    // 2026-12-28 — shift_date defaults to today but is editable so the
    // operator can record a shift that physically happened on an earlier day
    // (e.g. a holiday weekend being written up on Monday).
    const today = businessToday();
    setOpenForm({ attendant_user_id: '', nozzle_ids: [], shift_type: shiftType, shift_date: today });
  };
  const anyModal = !!(openForm || closingShift || ticketShift || viewShift);
  const submitForm = (ref) => { const f = ref.current; if (f) (f.requestSubmit ? f.requestSubmit() : f.submit()); };
  const bindings = [
    { combo: 'alt+n', label: 'Open a new shift', run: startOpen, enabled: !anyModal },
    { combo: 'mod+enter', label: 'Save the form that is open', allowInInputs: true, enabled: !!(openForm || closingShift),
      run: () => submitForm(closingShift ? closeFormRef : openFormRef) },
    { combo: 'escape', label: 'Close the window that is open', allowInInputs: true, enabled: anyModal,
      run: () => { setOpenForm(null); setClosingShift(null); setTicketShift(null); setViewShift(null); } },
    { combo: '?', run: () => setHelpOpen(true), enabled: !helpOpen },
  ];
  useHotkeys(bindings);
  // UX-2 — attendant profiles (levels from shifts finished; badges kept for good).
  const nameOf = (id, fallback) => { const u = users.find(x => Number(x.id) === Number(id)); return u ? `${u.first_name} ${u.last_name}`.trim() : (fallback || `#${id}`); };
  const profileOf = (id, fallbackName, list = shifts) => profileFor(list, { id, name: nameOf(id, fallbackName) });
  const crew = useMemo(() => {
    const ids = Array.from(new Set(shifts.map(s => s.attendant_user_id).filter(Boolean)));
    return ids.map(id => profileFor(shifts, { id, name: nameOf(id, shifts.find(s => s.attendant_user_id === id)?.attendant_name) }))
      .sort((a, b) => a.who.name.localeCompare(b.who.name));   // alphabetical: not a ranking
    // eslint-disable-next-line
  }, [shifts, users]);
  const today = businessToday();
  const summary = useMemo(() => shiftSummary(shifts, today), [shifts, today]);
  const streak = useMemo(() => cleanStreak(shifts), [shifts]);

  const grossSales = useMemo(() => liveNozzleRows.reduce((s, r) => s + r.amt, 0), [liveNozzleRows]);
  // Credit + 1Card totals come from the tickets already logged on this shift
  // (via the Credit/1Card buttons during the day). Attendant doesn't type them.
  const existingTickets = closingShift?.credit_sales || [];
  const creditTotal  = useMemo(() => existingTickets.filter(c => (c.payment_method || 'Credit') === 'Credit').reduce((s, c) => s + Number(c.amount), 0), [existingTickets]);
  const onecardTotal = useMemo(() => existingTickets.filter(c => c.payment_method === '1Card').reduce((s, c) => s + Number(c.amount), 0), [existingTickets]);
  const nonCash      = Number(cd.payment_swipes || 0) + Number(cd.payment_mobile || 0) + Number(cd.payment_other || 0) + creditTotal + onecardTotal;
  const expectedCash = Math.max(0, grossSales - nonCash);
  const variance     = Number(cd.payment_cash || 0) - expectedCash;

  // Dip reconciliation per grade group
  const dipReconciliation = useMemo(() => {
    if (!closingShift) return [];
    const soldByTank = {};
    for (const r of liveNozzleRows) {
      if (!r.tank_id) continue;
      soldByTank[r.tank_id] = (soldByTank[r.tank_id] || 0) + r.sold;
    }
    const uniqueTankIds = Object.keys(cd.dips);
    return uniqueTankIds.map(tid => {
      const tank = tanks.find(t => t.id === Number(tid));
      const sold = soldByTank[tid] || 0;
      const readingLitres = tank ? Math.max(0, Number(tank.current_volume) - sold) : null;
      const dip = cd.dips[tid] === '' ? null : Number(cd.dips[tid]);
      const varnc = (dip != null && readingLitres != null) ? Number((dip - readingLitres).toFixed(2)) : null;
      return { tank_id: Number(tid), tank, sold, reading: readingLitres, dip, variance: varnc };
    });
  }, [closingShift, cd.dips, cd.credit_sales, cd.readings, tanks, liveNozzleRows]);

  const addCreditSale = () => setCd({ ...cd, credit_sales: [...cd.credit_sales, {
    customer_name: '', fleet_customer_id: '', vehicle_registration: '',
    fuel_grade_id: '', litres: '', price_per_litre: '', receipt_number: '',
  }] });
  const updCreditSale = (i, patch) => setCd({ ...cd, credit_sales: cd.credit_sales.map((c, idx) => idx === i ? { ...c, ...patch } : c) });
  const rmCreditSale  = (i) => setCd({ ...cd, credit_sales: cd.credit_sales.filter((_, idx) => idx !== i) });

  // Submit a single credit ticket to the open shift. Posts to the fleet
  // customer's receivable ledger immediately via the dedicated endpoint.
  const submitTicket = async (e) => {
    e.preventDefault(); setErr(''); setSavingTicket(true);
    try {
      if (!ticket.customer_name) throw new Error('Customer name is required');
      if (!(Number(ticket.litres) > 0)) throw new Error('Litres must be > 0');
      await addShiftCreditSale(ticketShift.id, {
        payment_method: ticketMethod,
        customer_name: ticket.customer_name.trim(),
        customer_id: ticketMethod === 'Credit' ? (ticket.customer_id || null) : null,
        customer_sync_id: ticketMethod === 'Credit' ? (ticket.customer_sync_id || null) : null,
        card_number: ticket.card_number || '',
        vehicle_registration: ticket.vehicle_registration || '',
        fuel_grade_id: ticket.fuel_grade_id || null,
        litres: Number(ticket.litres),
        price_per_litre: Number(ticket.price_per_litre || 0),
        receipt_number: ticket.receipt_number || '',
      });
      setTicketShift(null); await load();
    } catch (ex) { setErr(ex.response?.data?.error || ex.message || 'Save failed'); }
    finally { setSavingTicket(false); }
  };

  const submitClose = async (e) => {
    e.preventDefault(); setErr('');
    const readings = Object.entries(cd.readings).map(([id, r]) => ({
      id: Number(id), closing_reading: Number(r.closing_reading), testing_litres: 0,
    }));
    const credit_sales_batch = cd.credit_sales
      .filter(c => c.customer_name && Number(c.litres) > 0)
      .map(c => ({
        customer_name: c.customer_name.trim(),
        fleet_customer_id: c.fleet_customer_id || null,
        vehicle_registration: c.vehicle_registration || '',
        fuel_grade_id: c.fuel_grade_id || null,
        litres: Number(c.litres),
        price_per_litre: Number(c.price_per_litre || 0),
        receipt_number: c.receipt_number || '',
      }));
    const dips = Object.entries(cd.dips)
      .filter(([_, v]) => v !== '' && v != null)
      .map(([tid, v]) => ({ tank_id: Number(tid), dip_litres: Number(v) }));

    const before = profileOf(closingShift.attendant_user_id, closingShift.attendant_name);
    try {
      await closeShift(closingShift.id, {
        readings, credit_sales_batch, dips,
        payment_cash:   Number(cd.payment_cash   || 0),
        payment_swipes: Number(cd.payment_swipes || 0),
        payment_1card:  Number(cd.payment_1card  || 0),
        payment_mobile: Number(cd.payment_mobile || 0),
        payment_other:  Number(cd.payment_other  || 0),
        notes: cd.notes,
        shift_date: cd.shift_date || undefined,
        // Only send closed_at when the operator PICKED a day other than
        // today. Sending today's business date on a close-right-now race
        // the server's clock 1-2 min past business-midnight and triggered
        // "closed_at cannot be in the future". Blank → server stamps now().
        closed_at:  (cd.closed_at && cd.closed_at !== businessToday()) ? cd.closed_at : undefined,
      });
      setClosingShift(null);
      const fresh = await load();
      if (fresh) {
        const after = profileOf(before.who.id, before.who.name, fresh.shifts);
        const items = milestones(before, after);
        if (items.length) setCelebrate({ who: before.who.name, items });
      }
    } catch (ex) { setErr(ex.response?.data?.error || 'Close failed'); }
  };

  // ── Render ───────────────────────────────────────────────────────────
  return (
    <div style={S.page} className="k-page">
      <PageHero icon={<FiClock />} title="Attendant Shifts" date={businessToday()}
        subtitle="Open a shift on the pumps, close it with the meters, then count the cash"
        actions={<>
          <label className="k-fc-hero-date"><span>Date</span><input type="date" value={filterDate} onChange={(e) => setFilterDate(e.target.value)} /></label>
          <label className="k-fc-hero-date"><span>Shift</span>
            <select value={filterShiftType} onChange={(e) => setFilterShiftType(e.target.value)} aria-label="Filter by shift type">
              <option value="ALL">All shifts</option>
              <option value="DAY">DAY shift</option>
              <option value="NIGHT">NIGHT shift</option>
            </select>
          </label>
          <ShortcutHint onClick={() => setHelpOpen(true)} />
          <button type="button" onClick={startOpen} className="k-fc-btn-hero" title="Open Shift (Alt + N)"><FiPlay /> Open Shift</button>
        </>} />

      {loaded && <StationDay date={businessToday()} refresh={shifts.map(x => `${x.id}:${x.status}:${x.payment_cash || 0}`).join('|')} />}

      {loaded && (
        <SummaryStrip items={[
          { key: 'open', label: 'Open now', value: summary.open },
          { key: 'closed', label: 'Closed today', value: summary.closedToday },
          { key: 'cash', label: 'Awaiting cash entry', value: summary.awaitingCash, tone: summary.awaitingCash ? 'warn' : undefined,
            hint: summary.awaitingCash ? 'Finish them in Fuel Cash Report' : 'All closed shifts have cash entered' },
          { key: 'streak', label: 'Clean-shift streak', value: streak.count, tone: streak.count ? 'ok' : undefined,
            hint: streak.lastBreak
              ? `Reconciled shifts in a row that balanced. Before that: shift #${streak.lastBreak.id}, ${formatKwacha(streak.lastBreak.variance)}`
              : 'Reconciled shifts in a row that balanced' },
        ]} />
      )}

      {loaded && crew.length > 0 && (
        <div className="k-crew" aria-label="Crew">
          <span className="k-crew-label">Crew</span>
          {crew.map(p => <AttendantAvatar key={p.who.id} profile={p} size={34} showName />)}
        </div>
      )}

      {loaded && worked.some(w => w.overnight > 0) && (
        <div className="k-shifts-worked" style={{ margin: '0 0 12px', padding: '10px 14px', borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0', fontSize: 13 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#475569', marginBottom: 6 }}>Shifts worked this month</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 18px' }}>
            {worked.map(w => (
              <span key={w.attendant_user_id} title={`${w.shifts} shift record${w.shifts === 1 ? '' : 's'}, ${hoursText(w.hours_on_duty)} on duty${w.overnight ? `; ${w.overnight} ran past the end of its period and count${w.overnight === 1 ? 's' : ''} as more than one` : ''}`}>
                <strong>{w.attendant_name}</strong>: {w.shifts_worked}{w.overnight > 0 && <span style={{ color: '#9a3412' }}> (incl. {w.overnight} overnight)</span>}
              </span>
            ))}
          </div>
        </div>
      )}

      {loaded && shifts.filter(x => x.status === 'Open' && x.overdue).map(x => (
        <div key={`overdue-${x.id}`} role="alert" style={{ margin: '0 0 12px', padding: '12px 14px', borderRadius: 10, background: '#fff7ed', border: '1px solid #fdba74', color: '#9a3412', fontSize: 13, lineHeight: 1.45 }}>
          <strong>Shift #{x.id} ({x.attendant_name}) should have ended at {stationTime(x.period_end)?.hm || '—'}</strong>
          {' '}— it is {hoursText((x.overdue_minutes || 0) / 60)} over. Close it with the meter readings and open a new {x.shift_type === 'NIGHT' ? 'DAY' : 'NIGHT'} shift.
          {' '}If it stays open, it counts as {x.shifts_covered > 1 ? `${x.shifts_covered} shifts` : 'more than one shift'} for {x.attendant_name} and the {runsIntoText(x.runs_into) || 'next'} shift cannot be approved until it is closed.
        </div>
      ))}

      <div style={S.card} className="k-table-scroll">
        {!loaded ? <FuelLoader message="Loading shifts…" /> : (
        <table style={S.table} className="phone-cards">
          <thead><tr>
            <th style={S.th}>Status</th><th style={S.th}>Attendant</th>
            <th style={S.th}>Opened</th><th style={S.th}>Closed</th>
            <th style={{ ...S.th, textAlign: 'right' }}>Gross</th>
            <th style={{ ...S.th, textAlign: 'right' }}>Expected Cash</th>
            <th style={{ ...S.th, textAlign: 'right' }}>Cash In</th>
            <th style={{ ...S.th, textAlign: 'right' }}>Variance</th>
            <th style={S.th}></th>
          </tr></thead>
          <tbody>
            {shifts.filter(s => {
              if (filterShiftType !== 'ALL' && String(s.shift_type || 'DAY').toUpperCase() !== filterShiftType) return false;
              if (filterDate) {
                const d = String(s.shift_date || s.opened_at || '').slice(0, 10);
                if (d !== filterDate) return false;
              }
              return true;
            }).map(s => (
              <tr key={s.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                <td style={S.td}><span style={S.pill(s.status === 'Open' ? '#16a34a' : '#64748b')}>{s.status}</span></td>
                <td style={S.td}>
                  <AttendantAvatar profile={profileOf(s.attendant_user_id, s.attendant_name)} size={36} showName compact />
                  {s.shift_type && <span style={{ marginLeft: 6, fontSize: 10, padding: '2px 6px', background: s.shift_type === 'NIGHT' ? '#eef2ff' : '#eff6ff', color: s.shift_type === 'NIGHT' ? '#4338ca' : '#1e3a8a', borderRadius: 10, fontWeight: 700 }}>{s.shift_type}</span>}
                  {s.shifts_covered > 1 && (
                    <span title={`${hoursText(s.hours_on_duty)} on duty${s.runs_into?.length ? ` — ran into ${runsIntoText(s.runs_into)}` : ''}. Money is counted once, here; the attendant is credited with ${s.shifts_covered} shifts.`}
                      style={{ marginLeft: 6, fontSize: 10, padding: '2px 6px', background: '#fff7ed', color: '#9a3412', border: '1px solid #fdba74', borderRadius: 10, fontWeight: 700, whiteSpace: 'nowrap' }}>
                      {s.shifts_covered} shifts · {hoursText(s.hours_on_duty)}
                    </span>
                  )}
                  {s.status === 'Open' && s.overdue && (
                    <span style={{ marginLeft: 6, fontSize: 10, padding: '2px 6px', background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', borderRadius: 10, fontWeight: 700 }}>Overdue</span>
                  )}
                </td>
                {/* 2026-12-28 — OPENED cell: show the business shift_date
                    (bold) with a muted "entered <stamp>" sub-line whenever the
                    operator back-dated the open. If both match, just one line. */}
                <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                  {(() => {
                    const biz = String(s.shift_date || String(s.opened_at || '').slice(0, 10) || '').slice(0, 10);
                    const stampDay = String(s.opened_at || '').slice(0, 10);
                    const stampTime = stationTime(s.opened_at);
                    const bizDiffers = biz && stampDay && biz !== stampDay;
                    if (!bizDiffers) return whenOf(s.opened_at);
                    return (<>
                      <div style={{ fontWeight: 600 }}>{fmtDay(biz)}</div>
                      <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                        entered {fmtDay(stampDay)}{stampTime ? ` · ${stampTime.hm}` : ''}
                      </div>
                    </>);
                  })()}
                </td>
                <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                  {!s.closed_at ? '—' : (() => {
                    const biz = String(s.shift_date || '').slice(0, 10);
                    const stampDay = String(s.closed_at || '').slice(0, 10);
                    const stampTime = stationTime(s.closed_at);
                    const bizDiffers = biz && stampDay && biz !== stampDay;
                    // Overnight shifts naturally close next day; don't call that a
                    // "mismatch". Only flag when closed_at's date is BEFORE shift_date
                    // (shouldn't happen) or otherwise unexpected.
                    if (!bizDiffers || stampDay > biz) return whenOf(s.closed_at);
                    return (<>
                      <div style={{ fontWeight: 600 }}>{fmtDay(biz)}</div>
                      <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                        entered {fmtDay(stampDay)}{stampTime ? ` · ${stampTime.hm}` : ''}
                      </div>
                    </>);
                  })()}
                </td>
                <td style={{ ...S.tdR, whiteSpace: 'nowrap' }}>{s.gross_total != null ? formatKwacha(s.gross_total) : formatKwacha(Number((s.expected_cash || 0) + Number(s.payment_swipes || 0) + Number(s.payment_1card || 0) + Number(s.payment_mobile || 0) + Number(s.payment_credit ?? s.payment_other ?? 0) + (s.payment_credit != null ? Number(s.payment_other || 0) : 0)))}</td>
                <td style={{ ...S.tdR, whiteSpace: 'nowrap' }}>{formatKwacha(s.expected_cash || 0)}</td>
                <td style={{ ...S.tdR, whiteSpace: 'nowrap' }}>{formatKwacha(s.actual_cash || 0)}</td>
                <td style={{ ...S.tdR, whiteSpace: 'nowrap', fontWeight: 700, color: Math.abs(s.variance || 0) < 0.01 ? '#0f172a' : (s.variance < 0 ? '#b91c1c' : '#15803d') }}>{formatKwacha(s.variance || 0)}</td>
                <td style={S.td}>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {s.status === 'Open' ? (
                      <button onClick={() => beginClose(s)} style={{ ...S.btnDanger, padding: '6px 12px' }}><FiStopCircle /> Close (Meters)</button>
                    ) : (
                      <>
                        <button onClick={async () => { const d = (await getShift(s.id)).data; setViewShift(d); }} style={S.btnSecondary}><FiFileText /> Report</button>
                        <button
                          onClick={async () => {
                            if (!(await ui.confirm({ title: 'Reopen shift', okLabel: 'Reopen', text: `Reopen shift #${s.id} for ${s.attendant_name}? Readings & payments stay saved; you can add missed Credit/1Card tickets then finalise again in Fuel Cash Report.` }))) return;
                            try { await reopenShift(s.id); await load(); }
                            catch (e) { await ui.alert({ title: 'Reopen failed', text: 'Reopen failed: ' + (e.response?.data?.error || e.message) }); }
                          }}
                          style={{ ...S.btnSecondary, color: '#b45309', borderColor: '#fcd34d', background: '#fffbeb' }}
                        ><FiUnlock /> Reopen</button>
                      </>
                    )}
                    <button
                      onClick={async () => {
                        if (!(await ui.confirm({ title: 'Delete shift', okLabel: 'Continue', danger: true, text:
                          `Permanently delete shift #${s.id} (${s.attendant_name})?\n\n` +
                          `This will also delete ALL connected data:\n` +
                          `  • Nozzle readings (meter + tank volumes will be reversed)\n` +
                          `  • Credit sales (Account Receivables orders will be removed)\n` +
                          `  • 1Card sales\n` +
                          `  • Dip readings\n` +
                          `  • Cash reconciliation for this shift\n\n` +
                          `This cannot be undone.` }))) return;
                        const pwd = await askPassword({
                          title: 'Confirm with your password', label: 'Your password', danger: true,
                          subject: `Delete shift #${s.id} (${s.attendant_name}) and everything connected to it`,
                          note: 'Only an Administrator can delete a shift. This cannot be undone.', actionLabel: 'Delete shift' });
                        if (!pwd) return;
                        try { await deleteShift(s.id, pwd); await load(); }
                        catch (e) { await ui.alert({ title: 'Delete failed', text: 'Delete failed: ' + (e.response?.data?.error || e.message) }); }
                      }}
                      style={{ ...S.btnSecondary, color: '#b91c1c', borderColor: '#fecaca', background: '#fef2f2' }}
                    ><FiTrash2 /> Delete</button>
                  </div>
                </td>
              </tr>
            ))}
            {shifts.length === 0 && <tr><td colSpan={9} style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>No shifts yet. Open the first one with <Kbd combo="alt+n" />.</td></tr>}
          </tbody>
        </table>
        )}
      </div>
      {passwordDialog}
      {dialog}
      {celebrate && <Celebration who={celebrate.who} items={celebrate.items} onDone={() => setCelebrate(null)} />}
      <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} title="Attendant Shifts — shortcuts" bindings={[
        { combo: 'alt+n', label: 'Open a new shift' },
        { combo: 'enter', label: 'Close Shift: next closing meter' },
        { combo: 'mod+enter', label: 'Save the window that is open (Open Shift, Close Shift)' },
        { combo: 'escape', label: 'Close the window that is open' },
      ]} />

      {/* ── Open shift modal (unchanged) ─────────────────────────────── */}
      {openForm && (
        <div style={S.backdrop} className="k-modal-backdrop" onClick={() => setOpenForm(null)}>
          <div style={S.modal} className="k-modal" role="dialog" aria-modal="true" aria-label="Open Shift" onClick={e => e.stopPropagation()}>
            <div style={S.modalHeader}><div><h3 style={{ margin: 0 }}>Open Shift</h3><div className="k-muted">Opening now: <TimeNow /></div></div><button onClick={() => setOpenForm(null)} style={S.iconBtn} aria-label="Close"><FiX /></button></div>
            <form onSubmit={submitOpen} ref={openFormRef}>
              {err && <div style={S.errBox}>{err}</div>}
              <div style={{ padding: 20 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 10 }} className="k-form-grid">
                  <label style={S.lbl}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>Attendant *
                      {openForm.attendant_user_id && <AttendantAvatar profile={profileOf(openForm.attendant_user_id)} size={26} />}
                    </span>
                    <select autoFocus value={openForm.attendant_user_id} onChange={e => setOpenForm({ ...openForm, attendant_user_id: e.target.value })} required style={S.input}>
                      <option value="">-- select --</option>
                      {(() => {
                        // An attendant with an OPEN shift of the picked type is hidden:
                        // DAY+NIGHT at once is allowed, two DAYs (or two NIGHTs) are not.
                        const pickedType = String(openForm.shift_type || 'DAY').toUpperCase();
                        const busy = new Set(shifts.filter(s => s.status === 'Open' && String(s.shift_type || '').toUpperCase() === pickedType).map(s => s.attendant_user_id));
                        return users.filter(u => u.role === 'Attendant' && !busy.has(u.id)).map(u => <option key={u.id} value={u.id}>{u.first_name} {u.last_name}</option>);
                      })()}
                    </select>
                  </label>
                  <label style={S.lbl}>Shift *
                    {(() => {
                      // Station-wide rule (2026-12-17): only one window open
                      // at a time. If any DAY shift is currently open, hide
                      // NIGHT from the picker (and the other way round), so
                      // the choice matches what the server will accept.
                      const openTypes = new Set((shifts || []).filter(s => s.status === 'Open').map(s => String(s.shift_type || 'DAY').toUpperCase()));
                      const dayBlocked = openTypes.has('NIGHT');
                      const nightBlocked = openTypes.has('DAY');
                      const value = openForm.shift_type || 'DAY';
                      return (
                        <select value={value}
                          onChange={e => setOpenForm({ ...openForm, shift_type: e.target.value })}
                          required style={S.input}>
                          <option value="DAY" disabled={dayBlocked}>DAY{dayBlocked ? ' — (close open NIGHT shift first)' : ''}</option>
                          <option value="NIGHT" disabled={nightBlocked}>NIGHT{nightBlocked ? ' — (close open DAY shift first)' : ''}</option>
                        </select>
                      );
                    })()}
                  </label>
                  <label style={S.lbl}>Shift date *
                    <input type="date"
                      value={openForm.shift_date || businessToday()}
                      max={businessToday()}
                      onChange={e => setOpenForm({ ...openForm, shift_date: e.target.value })}
                      required
                      style={S.input} />
                  </label>
                </div>
                <div style={{ marginTop: 16 }}>
                  <strong style={{ fontSize: 13, color: '#334155' }}>Pumps for this attendant *</strong>
                  <div style={{ fontSize: 12, color: '#64748b', marginBottom: 8 }}>Tick a pump and every nozzle on it is assigned. A pump in use is free again once its shift is closed.</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }} className="k-form-grid">
                    {pumps.map(p => {
                      const pumpNozIds = (p.nozzles || []).map(n => n.id);
                      const allIn = pumpNozIds.length > 0 && pumpNozIds.every(id => openForm.nozzle_ids.includes(id));
                      const by = pumpInUse(p, shifts);
                      return (
                        <label key={p.id} style={{ display: 'flex', alignItems: 'start', gap: 10, padding: 12, border: `1.5px solid ${allIn ? '#2563eb' : '#e2e8f0'}`, borderRadius: 8, cursor: by ? 'not-allowed' : 'pointer', background: by ? '#f1f5f9' : allIn ? '#eff6ff' : '#fff' }}>
                          {/* Taken while already ticked here: it can still be unticked. */}
                          <input type="checkbox" checked={allIn} disabled={!!by && !allIn} onChange={e => {
                            const next = e.target.checked
                              ? Array.from(new Set([...openForm.nozzle_ids, ...pumpNozIds]))
                              : openForm.nozzle_ids.filter(id => !pumpNozIds.includes(id));
                            setOpenForm({ ...openForm, nozzle_ids: next });
                          }} style={{ marginTop: 3 }} />
                          <div style={{ flex: 1 }}>
                            <div style={{ fontWeight: 700, fontSize: 14 }}>{p.code} <span style={{ color: '#64748b', fontWeight: 500 }}>— {p.name}</span></div>
                            {by && <div style={{ fontSize: 12, fontWeight: 700, color: '#b45309', marginTop: 2 }}>In use by {by.attendant_name}, shift #{by.id}{by.shift_date ? ` (${by.shift_type || 'DAY'} ${fmtDay(by.shift_date)})` : ''}</div>}
                            <div style={{ fontSize: 12, color: '#64748b', marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                              {(p.nozzles || []).map(n => (
                                <span key={n.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 4, background: '#f1f5f9' }}>
                                  <strong>{n.code}</strong>
                                  <span style={{ color: n.grade_color || '#64748b' }}>·</span>
                                  <span>{n.grade_name}</span>
                                </span>
                              ))}
                              {(p.nozzles || []).length === 0 && <span style={{ fontStyle: 'italic' }}>no nozzles</span>}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                    {pumps.length === 0 && <div style={{ color: '#64748b', fontSize: 13 }}>No pumps configured.</div>}
                  </div>
                </div>
              </div>
              <div style={S.modalFooter}>
                <span className="k-muted k-hide-sm" style={{ marginRight: 'auto' }}><Kbd combo="mod+enter" /> to open · <Kbd combo="escape" /> to cancel</span>
                <button type="button" onClick={() => setOpenForm(null)} style={S.btnSecondary}>Cancel</button>
                <button type="submit" style={S.btnPrimary}>Open Shift</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Close shift modal — the big one ──────────────────────────── */}
      {closingShift && (
        <div style={S.backdrop} className="k-modal-backdrop" onClick={() => setClosingShift(null)}>
          <div style={{ ...S.modal, width: 'min(1100px, 97vw)', maxHeight: '95vh' }} className="k-modal" role="dialog" aria-modal="true" aria-label={`Close Shift — ${closingShift.attendant_name}`} onClick={e => e.stopPropagation()}>
            <div style={S.modalHeader}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                {(() => {
                  const p = profileOf(closingShift.attendant_user_id, closingShift.attendant_name);
                  const lv = p.level;
                  return (<>
                    <AttendantAvatar profile={p} size={44} />
                    <div style={{ minWidth: 0 }}>
                      <h3 style={{ margin: 0 }}>Close Shift — {closingShift.attendant_name}</h3>
                      <div className="k-muted">Opened: <strong>{whenOf(closingShift.opened_at)}</strong> &nbsp;·&nbsp; Closing now: <TimeNow /></div>
                      <div className="k-muted">
                        Level {lv.level} · {lv.title}
                        {lv.next && (lv.toNext === 1
                          ? <> · <strong style={{ color: '#92400e' }}>this shift makes {lv.next}!</strong></>
                          : <> · {lv.toNext} shifts to {lv.next}</>)}
                      </div>
                    </div>
                  </>);
                })()}
              </div>
              <button onClick={() => setClosingShift(null)} style={S.iconBtn} aria-label="Close"><FiX /></button>
            </div>
            <form onSubmit={submitClose} ref={closeFormRef}>
              {err && <div style={S.errBox} role="alert">{err}</div>}
              <div style={{ padding: 20, overflowY: 'auto', maxHeight: 'calc(95vh - 160px)' }} className="k-modal-body">

                {/* 2026-12-28 — Shift date (opening) + closing date.
                    Both editable while we clean up the backlog of shifts
                    that were stamped "today" because open had no date
                    picker. The shift_date field should be locked here
                    once that backlog is done — close shouldn't edit the
                    opening date, only the closed_at timestamp. */}
                <div className="k-panel" style={{ marginBottom: 12, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <label style={S.lbl}>
                    <span>Shift date (opened on) *</span>
                    <input type="date"
                      value={cd.shift_date || (closingShift.shift_date || String(closingShift.opened_at || '').slice(0, 10))}
                      max={businessToday()}
                      onChange={e => setCd(prev => ({ ...prev, shift_date: e.target.value }))}
                      required
                      style={S.input} />
                    <span className="k-muted" style={{ fontSize: 12 }}>From open-shift. Editable while cleanup is in progress.</span>
                  </label>
                  <label style={S.lbl}>
                    <span>Closed on *</span>
                    <input type="date"
                      value={cd.closed_at || businessToday()}
                      max={businessToday()}
                      onChange={e => setCd(prev => ({ ...prev, closed_at: e.target.value }))}
                      required
                      style={S.input} />
                    <span className="k-muted" style={{ fontSize: 12 }}>When this shift physically ended.</span>
                  </label>
                </div>

                {/* UX-1 — what's left before saving */}
                <div className="k-panel k-sticky-top" style={{ marginBottom: 4 }}>
                  <div className="k-panel-row" style={{ marginBottom: 8 }}>
                    <span className="k-panel-title">{checklist.ready ? 'Ready to save' : 'Before saving'}</span>
                    <span className="k-muted">{checklist.entered} of {checklist.nozzles} meters · <Kbd combo="enter" /> next meter · <Kbd combo="mod+enter" /> save</span>
                  </div>
                  <ProgressBar value={checklist.entered} max={checklist.nozzles || 1} tone={checklist.invalid ? 'warn' : (checklist.ready ? 'ok' : 'accent')} label="Closing meters entered" />
                  <div style={{ marginTop: 10 }}>
                    <Checklist compact items={checklist.items.map(i => i.key === 'valid' && checklist.invalid ? { ...i, warn: true } : i)} />
                  </div>
                </div>

                {/* ── Section 1: nozzle readings ─────────────────────── */}
                <SectionHeader title="1. Nozzle Readings" />
                <div className="k-table-scroll">
                <table style={S.table} className="phone-cards">
                  <thead><tr>
                    <th style={S.th}>Nozzle</th><th style={S.th}>Grade</th>
                    <th style={{ ...S.th, textAlign: 'right' }}>Opening</th>
                    <th style={{ ...S.th, textAlign: 'right' }}>Closing *</th>
                    <th style={{ ...S.th, textAlign: 'right' }}>Litres</th>
                    <th style={{ ...S.th, textAlign: 'right' }}>K/L</th>
                    <th style={{ ...S.th, textAlign: 'right' }}>Amount</th>
                  </tr></thead>
                  <tbody>
                    {liveNozzleRows.map((r, idx) => (
                      <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9', background: r.invalid ? '#fef2f2' : undefined }}>
                        <td style={S.td}><strong>{r.nozzle_code}</strong> <span style={{ color: '#64748b', fontSize: 12 }}>({r.pump_code})</span></td>
                        <td style={S.td}><span style={S.pill(r.grade_color || '#64748b')}>{r.grade_name}</span></td>
                        <td style={S.tdR}>{fmtNum(r.opening_reading, 2)}</td>
                        <td style={S.tdR} className="k-meter-cell">
                          <div style={{ display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                            <input type="text" inputMode="decimal"
                              data-k-meter={idx}
                              onKeyDown={e => meterKeyDown(e, idx)}
                              aria-label={`Closing meter for ${r.nozzle_code}`}
                              aria-invalid={r.invalid ? 'true' : undefined}
                              value={formatThousands(cd.readings[r.id]?.closing_reading ?? '')}
                              onChange={e => {
                                const raw = e.target.value.replace(/,/g, '');
                                if (raw === '' || /^\d*\.?\d*$/.test(raw)) {
                                  setCd({ ...cd, readings: { ...cd.readings, [r.id]: { ...cd.readings[r.id], closing_reading: raw } } });
                                }
                              }}
                              required
                              placeholder="type closing"
                              style={{ ...S.input, width: 140, textAlign: 'right', borderColor: r.invalid ? '#dc2626' : undefined }} />
                            {/* Shortcut: no fuel sold on this nozzle — fill
                                closing = opening so Save isn't blocked. */}
                            {(cd.readings[r.id]?.closing_reading ?? '') === '' && (
                              <button type="button"
                                onClick={() => setCd({ ...cd, readings: { ...cd.readings, [r.id]: { ...cd.readings[r.id], closing_reading: String(r.opening_reading) } } })}
                                title="No sales on this nozzle — use opening as closing"
                                style={{ padding: '4px 8px', fontSize: 11, border: '1px solid #cbd5e1', background: '#f8fafc', color: '#64748b', borderRadius: 4, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                                = opening
                              </button>
                            )}
                          </div>
                          {r.invalid && <div className="k-field-error" role="alert">Below the opening ({fmtNum(r.opening_reading, 2)})</div>}
                        </td>
                        <td style={S.tdR}><strong>{fmtNum(r.sold, 2)}</strong></td>
                        <td style={S.tdR}>{fmtK(r.price_per_litre)}</td>
                        <td style={S.tdR}><strong>{fmtK(r.amt)}</strong></td>
                      </tr>
                    ))}
                    <tr style={{ background: '#f8fafc', fontWeight: 700 }}>
                      <td colSpan={4} style={{ ...S.td, textAlign: 'right' }}>TOTAL READING SALES</td>
                      <td style={S.tdR} data-label="Litres">{fmtNum(liveNozzleRows.reduce((s, r) => s + r.sold, 0), 2)}</td>
                      <td style={S.td} data-label=""></td>
                      <td style={S.tdR} data-label="Amount">{fmtK(grossSales)}</td>
                    </tr>
                  </tbody>
                </table>
                </div>

                <div style={{ marginTop: 16, padding: 12, background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 6, fontSize: 13, color: '#1e3a8a' }}>
                  <strong>Gross from meters: {fmtK(grossSales)}</strong><br />
                  Payment reconciliation happens in <strong>Fuel Cash Report</strong>. Dip readings now live on the <strong>Tank Dips</strong> page (one per tank per day, not per shift).
                </div>

                <label style={{ ...S.lbl, marginTop: 16 }}>Notes
                  <input value={cd.notes} onChange={e => setCd({ ...cd, notes: e.target.value })} style={S.input} />
                </label>
              </div>
              <div style={S.modalFooter}>
                <span className="k-muted k-hide-sm" style={{ marginRight: 'auto' }}><Kbd combo="mod+enter" /> to save · <Kbd combo="escape" /> to cancel</span>
                <button type="button" onClick={() => setClosingShift(null)} style={S.btnSecondary}>Cancel</button>
                <button type="submit" data-k-save style={S.btnPrimary}><FiCheckCircle /> Save Meters</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Quick ticket modal (Credit OR 1Card during an open shift) ── */}
      {ticketShift && (
        <div style={S.backdrop} className="k-modal-backdrop" onClick={() => setTicketShift(null)}>
          <div style={{ ...S.modal, width: 'min(560px, 95vw)' }} className="k-modal" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
            <div style={S.modalHeader}>
              <h3 style={{ margin: 0 }}>{ticketMethod === '1Card' ? 'Engen 1Card Ticket' : 'Credit Ticket'} — {ticketShift.attendant_name}</h3>
              <button onClick={() => setTicketShift(null)} style={S.iconBtn}><FiX /></button>
            </div>
            <form onSubmit={submitTicket}>
              {err && <div style={S.errBox}>{err}</div>}
              <div style={S.formGrid} className="k-form-grid">
                {ticketMethod === 'Credit' ? (
                  <label style={{ ...S.lbl, gridColumn: '1 / -1' }}>Customer *
                    <input list="ticket-customer-list" value={ticket.customer_name} onChange={e => {
                      const match = customers.find(c => c.name === e.target.value);
                      setTicket({ ...ticket, customer_name: e.target.value, customer_id: match?.id || '', customer_sync_id: match?.sync_id || '' });
                    }} required style={S.input} placeholder="Type or pick a customer (same list as Suppliers & Customers)" />
                    <datalist id="ticket-customer-list">
                      {customers.map(c => <option key={c.id} value={c.name} />)}
                    </datalist>
                  </label>
                ) : (
                  <>
                    <label style={S.lbl}>Card Holder *
                      <input value={ticket.customer_name} onChange={e => setTicket({ ...ticket, customer_name: e.target.value })} required style={S.input} placeholder="Name on 1Card" />
                    </label>
                    <label style={S.lbl}>Card Number
                      <input value={ticket.card_number} onChange={e => setTicket({ ...ticket, card_number: e.target.value })} style={S.input} placeholder="last 4 or full" />
                    </label>
                  </>
                )}
                <label style={S.lbl}>Vehicle
                  <input value={ticket.vehicle_registration} onChange={e => setTicket({ ...ticket, vehicle_registration: e.target.value.toUpperCase() })} style={S.input} placeholder="e.g. CAA 3626" />
                </label>
                <label style={S.lbl}>Receipt #
                  <input value={ticket.receipt_number} onChange={e => setTicket({ ...ticket, receipt_number: e.target.value })} style={S.input} />
                </label>
                <label style={S.lbl}>Grade
                  <select value={ticket.fuel_grade_id} onChange={e => {
                    const nz = nozzles.find(n => Number(n.grade_id || n.fuel_grade_id || 0) === Number(e.target.value));
                    setTicket({ ...ticket, fuel_grade_id: e.target.value, price_per_litre: nz?.price_per_litre || ticket.price_per_litre });
                  }} style={S.input}>
                    <option value="">—</option>
                    {Array.from(new Map(nozzles.map(n => [n.grade_id || n.fuel_grade_id, n])).values()).map(n => (
                      <option key={n.grade_id || n.fuel_grade_id} value={n.grade_id || n.fuel_grade_id}>{n.grade_name}</option>
                    ))}
                  </select>
                </label>
                <label style={S.lbl}>Litres *
                  <NumberField value={ticket.litres} onChange={v => setTicket({ ...ticket, litres: v })} required style={S.input} suffix="L" />
                </label>
                <label style={S.lbl}>K/L
                  <NumberField decimals={4} value={ticket.price_per_litre} onChange={v => setTicket({ ...ticket, price_per_litre: v })} style={S.input} prefix="K" suffix="/L" />
                </label>
                <label style={S.lbl}>Amount
                  <input value={fmtK(Number(ticket.litres || 0) * Number(ticket.price_per_litre || 0))} readOnly style={{ ...S.input, background: '#f1f5f9', fontWeight: 700 }} />
                </label>
              </div>
              <div style={S.modalFooter}>
                <button type="button" onClick={() => setTicketShift(null)} style={S.btnSecondary}>Cancel</button>
                <button type="submit" disabled={savingTicket} style={S.btnPrimary}>{savingTicket ? 'Saving…' : 'Save Ticket'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── View report modal (closed shifts) ────────────────────────── */}
      {viewShift && (
        <div style={S.backdrop} className="k-modal-backdrop" onClick={() => setViewShift(null)}>
          <div style={{ ...S.modal, width: 'min(900px, 95vw)', maxHeight: '92vh', overflow: 'auto' }} className="k-modal" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
            <div style={S.modalHeader}>
              <h3 style={{ margin: 0 }}>Shift Report — {viewShift.attendant_name}</h3>
              <button onClick={() => setViewShift(null)} style={S.iconBtn}><FiX /></button>
            </div>
            <div style={{ padding: 20 }}>
              <div style={{ color: '#64748b', marginBottom: 12 }}>Opened: {whenOf(viewShift.opened_at)} &nbsp;·&nbsp; Closed: {viewShift.closed_at ? whenOf(viewShift.closed_at) : '—'}</div>
              <h4>Nozzle Readings</h4>
              <table style={S.table}>
                <thead><tr>
                  <th style={S.th}>Nozzle</th><th style={S.th}>Grade</th>
                  <th style={{ ...S.th, textAlign: 'right' }}>Opening</th>
                  <th style={{ ...S.th, textAlign: 'right' }}>Closing</th>
                  <th style={{ ...S.th, textAlign: 'right' }}>Litres</th>
                  <th style={{ ...S.th, textAlign: 'right' }}>K/L</th>
                  <th style={{ ...S.th, textAlign: 'right' }}>Amount</th>
                </tr></thead>
                <tbody>
                  {(viewShift.readings || []).map(r => (
                    <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={S.td}><strong>{r.nozzle_code}</strong> <span style={{ color: '#64748b', fontSize: 12 }}>({r.pump_code})</span></td>
                      <td style={S.td}><span style={S.pill(r.grade_color || '#64748b')}>{r.grade_name}</span></td>
                      <td style={S.tdR}>{Number(r.opening_reading).toFixed(2)}</td>
                      <td style={S.tdR}>{Number(r.closing_reading || 0).toFixed(2)}</td>
                      <td style={S.tdR}><strong>{Number(r.litres_sold || 0).toFixed(2)}</strong></td>
                      <td style={S.tdR}>{fmtK(r.price_per_litre)}</td>
                      <td style={S.tdR}><strong>{fmtK(r.expected_cash || 0)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {['Credit', '1Card'].map(method => {
                const rows = (viewShift.credit_sales || []).filter(c => (c.payment_method || 'Credit') === method);
                if (rows.length === 0) return null;
                const heading = method === '1Card' ? 'Engen 1Card Sales' : 'Credit Sales';
                return (
                  <React.Fragment key={method}>
                    <h4 style={{ marginTop: 20 }}>{heading}</h4>
                    <table style={S.table}>
                      <thead><tr>
                        <th style={S.th}>{method === '1Card' ? 'Card Holder' : 'Customer'}</th>
                        <th style={S.th}>{method === '1Card' ? 'Card #' : 'Vehicle'}</th>
                        <th style={S.th}>Grade</th>
                        <th style={{ ...S.th, textAlign: 'right' }}>Litres</th>
                        <th style={{ ...S.th, textAlign: 'right' }}>Amount</th>
                        <th style={S.th}>Receipt</th>
                      </tr></thead>
                      <tbody>
                        {rows.map(c => (
                          <tr key={c.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                            <td style={S.td}>{c.customer_name}</td>
                            <td style={S.td}>{(method === '1Card' ? c.card_number : c.vehicle_registration) || '-'}</td>
                            <td style={S.td}>{c.grade_name || '-'}</td>
                            <td style={S.tdR}>{Number(c.litres).toFixed(2)}</td>
                            <td style={S.tdR}>{fmtK(c.amount)}</td>
                            <td style={S.td}>{c.receipt_number || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </React.Fragment>
                );
              })}

              <h4 style={{ marginTop: 20 }}>Reconciliation</h4>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }} className="k-form-grid">
                <div>
                  <PayRow label="Cash" value={Number(viewShift.payment_cash || 0).toFixed(2)} readOnly />
                  <PayRow label="Swipes" value={Number(viewShift.payment_swipes || 0).toFixed(2)} readOnly />
                  <PayRow label="Engen 1Card" value={Number(viewShift.payment_1card || 0).toFixed(2)} readOnly />
                  <PayRow label="Mobile Money" value={Number(viewShift.payment_mobile || 0).toFixed(2)} readOnly />
                  <PayRow label="Other" value={Number(viewShift.payment_other || 0).toFixed(2)} readOnly />
                  <PayRow label="Credit Total" value={(viewShift.credit_sales || []).filter(c => (c.payment_method || 'Credit') === 'Credit').reduce((s, c) => s + Number(c.amount), 0).toFixed(2)} readOnly />
                </div>
                <div>
                  <Tile label="Expected Cash" value={fmtK(viewShift.expected_cash || 0)} highlight />
                  <div style={{ height: 10 }} />
                  <Tile label="Actual Cash" value={fmtK(viewShift.actual_cash || 0)} />
                  <div style={{ height: 10 }} />
                  <Tile label="Variance" value={fmtK(viewShift.variance || 0)} color={Math.abs(viewShift.variance || 0) < 0.01 ? '#0f172a' : (viewShift.variance < 0 ? '#dc2626' : '#16a34a')} />
                </div>
              </div>

              {(viewShift.dips || []).length > 0 && (
                <>
                  <h4 style={{ marginTop: 20 }}>Dip Readings</h4>
                  <table style={S.table}>
                    <thead><tr><th style={S.th}>Tank</th><th style={S.th}>Grade</th><th style={{ ...S.th, textAlign: 'right' }}>Reading</th><th style={{ ...S.th, textAlign: 'right' }}>Dip</th><th style={{ ...S.th, textAlign: 'right' }}>Variance</th></tr></thead>
                    <tbody>
                      {viewShift.dips.map(d => (
                        <tr key={d.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={S.td}><strong>{d.tank_code}</strong> — {d.tank_name}</td>
                          <td style={S.td}>{d.grade_name}</td>
                          <td style={S.tdR}>{d.reading_litres != null ? Number(d.reading_litres).toFixed(2) : '-'}</td>
                          <td style={S.tdR}>{Number(d.dip_litres).toFixed(2)}</td>
                          <td style={{ ...S.tdR, color: Math.abs(d.variance || 0) < 0.5 ? '#0f172a' : (d.variance < 0 ? '#dc2626' : '#15803d') }}>{d.variance != null ? Number(d.variance).toFixed(2) : '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SectionHeader({ title, action }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '20px 0 10px' }}>
      <h4 style={{ margin: 0, fontSize: 14, color: '#0f172a', textTransform: 'uppercase', letterSpacing: 0.4 }}>{title}</h4>
      {action}
    </div>
  );
}

function PayRow({ label, value, onChange, readOnly, highlight }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10, alignItems: 'center', padding: '8px 0', borderBottom: '1px solid #f1f5f9' }}>
      <span style={{ fontSize: 13, color: '#334155', fontWeight: highlight ? 700 : 500 }}>{label}</span>
      <NumberField value={value} readOnly={readOnly} onChange={readOnly ? undefined : onChange} aria-label={typeof label === 'string' ? label : undefined} prefix="K"
        style={{ ...S.input, width: 150, textAlign: 'right', background: readOnly ? '#f1f5f9' : '#fff', fontWeight: highlight ? 700 : 500 }} />
    </div>
  );
}

function Tile({ label, value, highlight, color }) {
  return (
    <div style={S.statCard}>
      <div style={S.statLabel}>{label}</div>
      <div style={{ ...S.statValue, color: color || (highlight ? '#0e7490' : '#0f172a') }}>{value}</div>
    </div>
  );
}
