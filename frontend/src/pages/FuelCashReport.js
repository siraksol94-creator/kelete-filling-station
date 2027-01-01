import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import NumberField from '../ux/NumberField';
import { FiDollarSign, FiCheckCircle, FiRefreshCw, FiShield, FiUnlock, FiLock, FiExternalLink, FiPrinter } from 'react-icons/fi';
import { getDailyRollup, finalizeShift, getDaySummary, approveShift, unApproveShift, getShifts } from '../services/fuelApi';
import { getSettings } from '../services/api';
import keleteLogo from '../assets/kelete-logo.png';
import { useAuth } from '../context/AuthContext';
import { S, shade } from './fuelStyles';
import { businessToday } from '../utils/businessDate';
import { fmtWhen } from '../ux/forecourt';
import { useHotkeys } from '../ux/useHotkeys';
import { dayProgress, shiftSteps } from '../ux/fuelProgress';
import { StepTrail, ShortcutHelp, ShortcutHint } from '../ux/components';
import FuelLoader from '../ux/FuelLoader';
import AttendantAvatar, { Celebration } from '../ux/AttendantAvatar';
import { profileFor, milestones } from '../ux/attendantLevel';
// UX-10 — shared header, in-app dialogs, the station-day ring.
import { PageHero, EmptyState, useDialog } from '../ux/ForecourtKit';
import StationDay from '../ux/StationDay';
import { stationClock } from '../utils/zambiaTime';

// "YYYY-MM-DD" ± n days, on the calendar (no time zone involved).
function shiftDate(ymd, n) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

const today = () => businessToday(); // station's day, not the UTC date

// Pick DAY or NIGHT by the station clock (07:00–15:00 = DAY, 15:00–07:00 = NIGHT).
function defaultShiftFilter() {
  try { const h = stationClock().hour; return (h >= 7 && h < 15) ? 'DAY' : 'NIGHT'; }
  catch (_) { const h = new Date().getHours(); return (h >= 7 && h < 15) ? 'DAY' : 'NIGHT'; }
}

export default function FuelCashReport() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'Administrator';
  const [date, setDate] = useState(today());
  // DAY / NIGHT / '' (= All). Default picks the shift currently on duty.
  const [shiftFilter, setShiftFilter] = useState(defaultShiftFilter());
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState(null);
  // Approval is now PER SHIFT; each row's .approval field carries it.
  const [inputs, setInputs] = useState({});
  const [saving, setSaving] = useState(null);  // shiftId being saved
  const [approving, setApproving] = useState(null);  // shiftId being (un)approved
  const [msg, setMsg] = useState('');
  const [dialog, ui] = useDialog();   // UX-10: in-app confirm
  const [loaded, setLoaded] = useState(false);     // UX-1: skeleton until the first answer
  const [helpOpen, setHelpOpen] = useState(false);
  // UX-2 — shift history for attendant levels/badges (read-only; same list as Attendant Shifts)
  const [history, setHistory] = useState([]);
  const [celebrate, setCelebrate] = useState(null);
  const loadHistory = async () => { try { const h = (await getShifts()).data || []; setHistory(h); return h; } catch (e) { return null; } };
  useEffect(() => { loadHistory(); /* eslint-disable-next-line */ }, []);
  // Business letterhead — loaded once; used by the Print export.
  const [businessInfo, setBusinessInfo] = useState({});
  useEffect(() => {
    getSettings().then(r => setBusinessInfo(r.data?.business || r.data || {})).catch(() => setBusinessInfo({}));
  }, []);
  const logoUrl = useMemo(() => new URL(keleteLogo, window.location.origin).href, []);
  // DaySummaryPanel exposes its print() through this ref so the Print
  // button can live in the top PageHero with Refresh.
  const printFnRef = useRef(null);
  const [canPrint, setCanPrint] = useState(false);
  const profileOf = (s, list = history) => profileFor(list, { id: s.attendant_user_id, name: s.attendant_name });

  const load = async () => {
    setMsg('');
    try {
      const [r, sm] = await Promise.all([getDailyRollup(date), getDaySummary(date, shiftFilter || null)]);
      setRows(r.data || []);
      setSummary(sm.data || null);
      // Prefill inputs from already-saved values (so closed shifts show their reconciled amounts)
      const init = {};
      for (const s of (r.data || [])) {
        init[s.id] = {
          payment_mobile: s.payment_mobile || '',
          payment_swipes: s.payment_swipes || '',
          payment_other:  s.payment_other  || '',
          payment_cash:   s.payment_cash   || '',
          notes:          '',
        };
      }
      setInputs(init);
    } catch (e) { setMsg('Load failed: ' + (e.response?.data?.error || e.message)); }
    setLoaded(true);
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [date, shiftFilter]);
  // Panel is only shown when there's data — reset print readiness whenever
  // we start a reload so the top button disables itself in the empty state.
  useEffect(() => { setCanPrint(false); printFnRef.current = null; }, [date, shiftFilter]);

  // UX-1 — day progress (closed → cash entered → approved), from saved figures.
  const progress = useMemo(() => dayProgress(rows), [rows]);

  // Fast entry: Enter moves to the next box on the same shift card;
  // Ctrl+Enter finalises the card you're typing in (same as its button).
  const cardKeyDown = (e, s) => {
    if (e.target.tagName !== 'INPUT') return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (!s.approval && saving !== s.id) finalize(s);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const boxes = Array.from(e.currentTarget.querySelectorAll('input:not([readonly])'));
      const i = boxes.indexOf(e.target);
      (boxes[i + 1] || e.currentTarget.querySelector('[data-k-finalize]'))?.focus();
    }
  };
  const bindings = [
    { combo: '[', label: 'Previous day', run: () => setDate(d => shiftDate(d, -1)) },
    { combo: ']', label: 'Next day', run: () => setDate(d => shiftDate(d, 1)) },
    { combo: 't', label: 'Today', run: () => setDate(today()) },
    { combo: 'r', label: 'Refresh', run: () => load() },
    { combo: '?', run: () => setHelpOpen(true), enabled: !helpOpen },
  ];
  useHotkeys(bindings);
  const helpList = [
    ...bindings,
    { combo: 'enter', label: 'Next box on the same shift card' },
    { combo: 'mod+enter', label: 'Finalise the shift card you are typing in' },
  ];

  const approve = async (shiftType) => {
    const windowShifts = rows.filter(r => (r.shift_type || 'DAY') === shiftType);
    if (windowShifts.length === 0) { setMsg(`No ${shiftType} shifts to approve.`); return; }
    if (windowShifts.some(r => r.status === 'Open')) { setMsg(`Close + finalize all ${shiftType} shifts first.`); return; }
    if (!(await ui.confirm({ title: `Approve ${shiftType} shift`, okLabel: 'Approve', text:
      `Approve ${shiftType} shift of ${date}?\n\n` +
      `This will:\n` +
      `  • Auto-post every un-posted dip for ${shiftType} as a ledger adjustment.\n` +
      `  • Lock Mobile Money / Swipes / Actual Cash on EVERY ${shiftType} attendant.\n\n` +
      `To change anything afterwards you must Un-approve first.` }))) return;
    setApproving(shiftType); setMsg('');
    try {
      const r = await approveShift(date, shiftType);
      await load();
      setMsg(`${shiftType} shift approved. ${r.data.dips_posted} dip adjustment(s) posted.`);
    } catch (e) { setMsg('Approve failed: ' + (e.response?.data?.error || e.message)); }
    finally { setApproving(null); }
  };

  const unApprove = async (shiftType) => {
    if (!(await ui.confirm({ title: `Un-approve ${shiftType} shift`, okLabel: 'Un-approve', danger: true, text:
      `Un-approve ${shiftType} shift of ${date}?\n\n` +
      `Cash inputs re-open for editing on every ${shiftType} attendant. Posted dip adjustments on the ledger are NOT reversed — if you need to undo those post a manual counter-adjustment in Tank Ledger.` }))) return;
    setApproving(shiftType); setMsg('');
    try { await unApproveShift(date, shiftType); await load(); setMsg(`${shiftType} shift un-approved.`); }
    catch (e) { setMsg('Un-approve failed: ' + (e.response?.data?.error || e.message)); }
    finally { setApproving(null); }
  };

  const finalize = async (s) => {
    const ip = inputs[s.id] || {};
    const before = profileOf(s);
    setSaving(s.id); setMsg('');
    try {
      await finalizeShift(s.id, {
        payment_cash:   Number(ip.payment_cash   || 0),
        payment_mobile: Number(ip.payment_mobile || 0),
        payment_swipes: Number(ip.payment_swipes || 0),
        payment_other:  Number(ip.payment_other  || 0),
        notes:          ip.notes || '',
      });
      await load();
      setMsg(`Shift #${s.id} finalized.`);
      const fresh = await loadHistory();
      if (fresh) {
        const items = milestones(before, profileOf(s, fresh));
        if (items.length) setCelebrate({ who: s.attendant_name, items });
      }
    } catch (ex) { setMsg('Finalize failed: ' + (ex.response?.data?.error || ex.message)); }
    finally { setSaving(null); }
  };

  return (
    <div style={S.page} className="k-page">
      <PageHero icon={<FiDollarSign />} title="Fuel Cash Report" date={date}
        subtitle="Count each attendant's cash against the meters, then approve the shift"
        actions={<>
          <label className="k-fc-hero-date"><span>Date</span><input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
          <label className="k-fc-hero-date"><span>Shift</span>
            <select value={shiftFilter} onChange={e => setShiftFilter(e.target.value)} aria-label="Filter the report by shift">
              <option value="DAY">DAY shift</option>
              <option value="NIGHT">NIGHT shift</option>
              <option value="">All shifts</option>
            </select>
          </label>
          <button type="button" onClick={load} className="k-fc-btn-ghost"><FiRefreshCw /> Refresh</button>
          <button type="button" onClick={() => printFnRef.current && printFnRef.current()}
            disabled={!canPrint} className="k-fc-btn-ghost"
            title={canPrint ? 'Export this report as PDF' : 'Nothing to print yet'}>
            <FiPrinter /> Print / PDF
          </button>
          <ShortcutHint onClick={() => setHelpOpen(true)} />
        </>} />

      {loaded && <StationDay date={date} shiftType={shiftFilter || null} compact refresh={rows.map(x => `${x.id}:${x.status}:${x.payment_cash || 0}:${x.approved_at || ''}`).join('|') + msg} />}

      {msg && <div role="status" style={{ padding: 10, background: '#f8fafc', border: '1px solid #e2e8f0', borderLeft: '4px solid #f59e0b', borderRadius: 10, marginBottom: 12, fontSize: 13, color: '#0f172a' }}>{msg}</div>}

      {loaded && rows.length > 0 && (
        <div className="k-panel" style={{ marginBottom: 16 }}>
          <div className="k-panel-row" style={{ marginBottom: 8 }}>
            <span className="k-panel-title">
              {progress.complete ? <span className="k-ok-text">✓ Day reconciled — every shift closed, cash entered and approved</span> : 'Day reconciliation'}
            </span>
            <span className="k-muted">{progress.stepsDone} of {progress.stepsTotal} steps</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 24px', marginTop: 10 }}>
            {progress.windows.map(w => (
              <span key={w.shiftType} className="k-muted">
                <strong style={{ color: '#0f172a' }}>{w.shiftType}</strong>{' · '}
                closed {w.closed}/{w.shifts} · cash {w.cash}/{w.shifts} · approved {w.approved}/{w.shifts}
                {w.complete && <span className="k-ok-text"> ✓</span>}
              </span>
            ))}
          </div>
        </div>
      )}

      {!loaded ? (
        <div style={S.card}><FuelLoader message="Loading the day's shifts…" /></div>
      ) : rows.length === 0 ? (
        <div style={{ ...S.card, padding: 0 }}><EmptyState art={<FiDollarSign size={44} color="#b45309" />} title="No shifts on this day" text="Pick another date with the arrows ([ and ]) or the date box, or open a shift on Attendant Shifts." /></div>
      ) : (
        (shiftFilter ? [shiftFilter] : ['DAY', 'NIGHT']).map(shiftType => {
          const windowShifts = rows.filter(r => (r.shift_type || 'DAY') === shiftType);
          if (windowShifts.length === 0) return null;
          const approval = windowShifts.find(r => r.approval)?.approval || null;
          const anyOpen = windowShifts.some(r => r.status === 'Open');
          const blockers = approvalBlockers({ windowShifts, shiftType });
          return (
            <section key={shiftType} className={`k-cr-window${approval ? ' is-approved' : ''}`} aria-label={`${shiftType} shift`}>
              <header className="k-cr-window-head">
                <div className="k-cr-window-title">
                  <span className={`k-cr-shift-tag is-${shiftType.toLowerCase()}`}>{shiftType === 'DAY' ? '☀' : '☾'} {shiftType} SHIFT</span>
                  <span className="k-muted">{windowShifts.length} attendant{windowShifts.length !== 1 ? 's' : ''}</span>
                </div>
                <div className="k-cr-approval">
                  {approval ? (
                    <span className="k-cr-approved"><FiShield aria-hidden="true" /> Approved by {approval.approved_by_name || '—'} · cash locked</span>
                  ) : (
                    <span className="k-cr-pending">{anyOpen ? `Close every ${shiftType} shift, then count the cash` : 'Ready for an Administrator to approve'}</span>
                  )}
                  {isAdmin && (
                    approval ? (
                      <button onClick={() => unApprove(shiftType)} disabled={approving === shiftType} style={{ ...S.btnSecondary, color: '#92400e', borderColor: '#fcd34d', background: '#fffbeb' }}>
                        <FiUnlock /> Un-approve {shiftType}
                      </button>
                    ) : (
                      <button onClick={() => approve(shiftType)} disabled={approving === shiftType || blockers.length > 0} style={{ ...S.btnPrimary, background: '#15803d' }} title={blockers.length ? blockers.map(b => b.text).join(' · ') : ''}>
                        <FiShield /> {approving === shiftType ? 'Approving…' : `Approve ${shiftType}`}
                      </button>
                    )
                  )}
                </div>
              </header>
              {!approval && blockers.length > 0 && (
                <div className="k-cr-blockers" role="status" aria-label={`Steps still needed to approve the ${shiftType} shift`}
                  style={{ margin: '10px 0 0', padding: '10px 14px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 10, fontSize: 13, color: '#78350f' }}>
                  <strong style={{ letterSpacing: '0.04em', textTransform: 'uppercase', fontSize: 11 }}>Before approving ({blockers.length} step{blockers.length === 1 ? '' : 's'} left)</strong>
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                    {blockers.map((b, i) => (
                      <li key={i} style={{ marginTop: 3 }}>
                        {b.text}
                        {b.to && <>&nbsp;·&nbsp;<Link to={b.to} style={{ color: '#9a3412', fontWeight: 700 }}>Go to {b.page} <FiExternalLink size={12} /></Link></>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="k-cr-cards">
                {windowShifts.map(s => {
                  const ip = inputs[s.id] || {};
                  const fuelGross = Number(s.gross_from_nozzles || 0);
                  const posGross  = Number(s.pos_gross || 0);          // lubricants + any other POS sold on this shift
                  const gross = fuelGross + posGross;
                  const credit = Number(s.credit_total || 0) + Number(s.pos_credit || 0);
                  const onecard = Number(s.onecard_total || 0);
                  const discount = Number(s.discount_total || 0);
                  const internalUse = Number(s.internal_total || 0);
                  const rtt = Number(s.rtt_total || 0);
                  const posMomo  = Number(s.pos_momo || 0);
                  const posBank  = Number(s.pos_bank || 0);
                  const mobileTotal = Number(ip.payment_mobile || 0) + posMomo;
                  const swipesTotal = Number(ip.payment_swipes || 0) + posBank;
                  const nonCash = mobileTotal + swipesTotal + credit + onecard + discount + internalUse + rtt;
                  const expected = Math.max(0, gross - nonCash);
                  const variance = Number(ip.payment_cash || 0) - expected;
                  const closed = s.status === 'Closed';
                  const locked = !!s.approval;
                  const counted = ip.payment_cash !== '' && ip.payment_cash != null;
                  const set = (k) => (v) => setInputs({ ...inputs, [s.id]: { ...ip, [k]: v } });
                  const split = [
                    { k: 'Credit', v: credit, c: '#7c3aed' }, { k: '1Card', v: onecard, c: '#0e7490' },
                    { k: 'Discounts', v: discount, c: '#db2777' },
                    { k: 'Internal use', v: internalUse, c: '#9333ea' },
                    { k: 'RTT', v: rtt, c: '#0891b2' },
                    { k: 'Mobile money', v: mobileTotal, c: '#ca8a04' }, { k: 'Swipes', v: swipesTotal, c: '#2563eb' },
                    { k: 'Cash expected', v: expected, c: '#15803d' },
                  ].filter(x => x.v > 0.004);
                  return (
                    <article key={s.id} className={`k-cr-card${locked ? ' is-locked' : ''}${closed ? '' : ' is-open'}`} onKeyDown={e => cardKeyDown(e, s)} aria-label={`${s.attendant_name}, shift ${s.id}`}>
                      <header className="k-cr-head">
                        <div className="k-cr-who">
                          <AttendantAvatar profile={profileOf(s)} size={38} showName />
                          <div className="k-cr-meta">
                            <span>Shift #{s.id}</span>
                            <span>Opened {fmtWhen(s.opened_at)}</span>
                            {s.closed_at && <span>Closed {fmtWhen(s.closed_at)}</span>}
                            <span style={S.pill(closed ? '#64748b' : '#16a34a')}>{s.status}</span>
                            {locked && <span className="k-cr-lock"><FiLock aria-hidden="true" /> Locked</span>}
                          </div>
                          <div style={{ marginTop: 6 }}><StepTrail steps={shiftSteps(s)} /></div>
                        </div>
                        <button data-k-finalize onClick={() => finalize(s)} disabled={saving === s.id || locked} style={S.btnPrimary} title={locked ? `${shiftType} shift approved — un-approve first` : 'Finalize (Ctrl + Enter while typing on this card)'}>
                          <FiCheckCircle /> {saving === s.id ? 'Finalizing…' : (closed ? 'Update' : 'Finalize')}
                        </button>
                      </header>

                      <div className="k-cr-body">
                        <div className="k-cr-flow" aria-label="From sales to the cash that should be in hand">
                          <FlowRow label="Fuel sales (meters)" value={fuelGross} />
                          <FlowRow label="Lubricants & other on this shift" hint="oils, drinks, snacks sold on the till" value={posGross} sign="+" />
                          <FlowRow label="Gross takings" value={gross} total />
                          <FlowRow label="Credit tickets" hint="automatic" value={credit} sign="−" />
                          <FlowRow label="1Card tickets" hint="automatic" value={onecard} sign="−" />
                          <FlowRow label="Discounts given" hint="automatic — cut-price fuel on Discount tickets" value={discount} sign="−" />
                          <FlowRow label="Internal use" hint="automatic — fuel drawn for the station (genset, workshop, demos)" value={internalUse} sign="−" />
                          <FlowRow label="RTT (calibration)" hint="automatic — fuel pumped out for a calibration test and returned to tank" value={rtt} sign="−" />
                          <FlowRow label="Mobile money" hint={`${posMomo > 0 ? `+ ${fmtK(posMomo)} from lubricants & other · ` : ''}type the full amount received, even when a customer paid extra and got the difference back in cash`} sign="−" input value={ip.payment_mobile} onChange={set('payment_mobile')} locked={locked} />
                          <FlowRow label="Swipes" hint={posBank > 0 ? `+ ${fmtK(posBank)} from lubricants & other` : null} sign="−" input value={ip.payment_swipes} onChange={set('payment_swipes')} locked={locked} />
                          <FlowRow label="Cash that should be in hand" value={expected} total strong />
                        </div>

                        <div className="k-cr-count">
                          <label className="k-cr-cash">
                            <span>Cash counted *{locked && <FiLock aria-hidden="true" style={{ marginLeft: 6 }} />}</span>
                            <div className="k-cr-cash-input">
                              <b aria-hidden="true">K</b>
                              <NumberField value={ip.payment_cash || ''} readOnly={locked}
                                onChange={v => set('payment_cash')(v)} aria-label={`Cash counted for ${s.attendant_name}`}
                                title={locked ? 'Shift approved — un-approve to edit' : ''} placeholder="0.00" />
                            </div>
                          </label>
                          <div className={`k-cr-var${!counted ? ' is-waiting' : Math.abs(variance) < 0.01 ? ' is-even' : variance < 0 ? ' is-short' : ' is-over'}`}>
                            {/* 2026-12-31 — reads at a glance: what the shift should
                                have brought in vs. what actually came in (cash counted
                                + mobile + swipes). Variance below is the same figure
                                the cash-only line already shows, restated as whole-
                                takings minus whole-receipts for clarity. */}
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, opacity: 0.85, marginBottom: 2 }}>
                              <span>Gross expected</span>
                              <span className="k-fc-num" style={{ fontWeight: 700 }}>{fmtK(gross - credit - onecard - discount - internalUse - rtt)}</span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, opacity: 0.85, marginBottom: 6 }}>
                              <span>Gross received</span>
                              <span className="k-fc-num" style={{ fontWeight: 700 }}>{counted ? fmtK(Number(ip.payment_cash || 0) + mobileTotal + swipesTotal) : '—'}</span>
                            </div>
                            <span>Variance</span>
                            <strong className="k-fc-num">{counted ? `${variance > 0.004 ? '+' : ''}${fmtK(variance)}` : '—'}</strong>
                            <em>{!counted ? 'enter the cash counted' : Math.abs(variance) < 0.01 ? 'balanced' : variance < 0 ? 'short — less cash than expected' : 'over — more cash than expected'}</em>
                          </div>
                          {gross > 0 && (
                            <div className="k-cr-split">
                              <span className="k-cr-split-title">How the takings were paid</span>
                              <div className="k-cr-split-bar" role="img" aria-label={split.map(x => `${x.k} ${fmtK(x.v)}`).join(', ')}>
                                {split.map(x => <div key={x.k} style={{ width: `${(x.v / gross) * 100}%`, background: x.c }} />)}
                              </div>
                              <div className="k-cr-split-key">{split.map(x => <span key={x.k}><i style={{ background: x.c }} aria-hidden="true" />{x.k}</span>)}</div>
                            </div>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })
      )}

      {summary && (rows.length > 0 || (summary.pumpGrades || []).length > 0) && (() => {
        // 2026-12-18 — scope the live cash/deductions overlay to the
        // shift the operator is viewing. Without this, a NIGHT view
        // leaked the DAY shift's cash + mobile + swipes into the Day
        // Summary panel, producing a huge fake "Variance = +K1,120,500".
        const scopedRows = shiftFilter ? rows.filter(r => (r.shift_type || 'DAY') === shiftFilter) : rows;
        return (
          <DaySummaryPanel summary={summary} liveOverride={liveTotals(scopedRows, inputs)} shiftFilter={shiftFilter}
            rows={scopedRows} inputs={inputs} date={date} businessInfo={businessInfo} logoUrl={logoUrl}
            printFnRef={printFnRef} onReady={setCanPrint} />
        );
      })()}
      {celebrate && <Celebration who={celebrate.who} items={celebrate.items} onDone={() => setCelebrate(null)} />}
      {dialog}
      <ShortcutHelp bindings={helpList.map(b => ({ ...b, run: b.run || (() => {}) }))} open={helpOpen} onClose={() => setHelpOpen(false)} title="Fuel Cash Report — shortcuts" />
    </div>
  );
}

// Sum what the user is CURRENTLY typing in the per-shift inputs so the
// Day Summary totals move in real time (backend summary is the saved
// baseline, we just substitute mobile/swipes/cash with the live typed
// values and recompute deductions + variance).
function liveTotals(rows, inputs) {
  const num = v => Number(v || 0);
  let mobile = 0, swipes = 0, other = 0, cash = 0, posGross = 0, posCredit = 0;
  for (const r of rows) {
    const ip = inputs[r.id] || {};
    // Typed fuel-side amount + POS non-cash of the same type → the real total
    mobile += num(ip.payment_mobile !== '' ? ip.payment_mobile : r.payment_mobile) + num(r.pos_momo);
    swipes += num(ip.payment_swipes !== '' ? ip.payment_swipes : r.payment_swipes) + num(r.pos_bank);
    other  += num(ip.payment_other !== undefined && ip.payment_other !== '' ? ip.payment_other : r.payment_other);
    cash   += num(ip.payment_cash   !== '' ? ip.payment_cash   : r.payment_cash);
    posGross  += num(r.pos_gross);
    posCredit += num(r.pos_credit);
  }
  return { mobile, swipes, other, cash, posGross, posCredit };
}

function fmtK(n)   { return (Number(n || 0) < 0 ? '−' : '') + 'K' + Math.abs(Number(n || 0)).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function fmtL(n)   { return Number(n || 0).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' L'; }

// Build the "before approving" punch-list for a shift. Each item names
// the missing step and (where it makes sense) a page link to go fix it.
// Keeps the Approve button honest instead of just "disabled, no reason".
function approvalBlockers({ windowShifts, shiftType }) {
  const list = [];
  const openOnes = windowShifts.filter(s => s.status === 'Open');
  if (openOnes.length) list.push({
    text: `${openOnes.length} ${shiftType} shift${openOnes.length === 1 ? ' is' : 's are'} still open — close ${openOnes.length === 1 ? 'it' : 'them'} with the meters.`,
    page: 'Attendant Shifts', to: '/fuel/attendant-shifts',
  });
  const noCash = windowShifts.filter(s => s.status === 'Closed' && (s.payment_cash == null || s.payment_cash === '' || Number(s.payment_cash) === 0) && Number(s.expected_cash) > 0);
  if (noCash.length) list.push({
    text: `Cash not counted on ${noCash.length} closed ${shiftType} shift${noCash.length === 1 ? '' : 's'} — type the cash counted below.`,
  });
  // Dip step: at least one tank_dips row for this (date, shift_type).
  // The caller's summary already carries the per-tank detail.
  return list;
}

function DaySummaryPanel({ summary, liveOverride, shiftFilter, rows = [], inputs = {}, date, businessInfo = {}, logoUrl = '', printFnRef, onReady }) {
  const { pumpGrades = [], dips = [], credits = [], onecards = [], discounts = [], internals = [], rtts = [], deductions = {}, totals = {} } = summary;

  // Swap in the live typed amounts (if any) and recompute totals so the
  // panel updates as the operator types mobile/swipes/actual-cash per shift.
  const mobileMoney = liveOverride ? liveOverride.mobile : Number(deductions.mobile_money || 0);
  const swipesAmt   = liveOverride ? liveOverride.swipes : Number(deductions.swipes || 0);
  const otherAmt    = 0;  // "Other" tender removed from UI 2026-12-18 — we don't use it.
  const cashInHand  = liveOverride ? liveOverride.cash   : Number(totals.cash_in_hand || 0);
  // 2026-12-23 — backend's totals.gross already folds pos.gross in, and
  // deductions.credit_total already folds pos.credit in (see
  // backend/routes/attendantShifts.js:381-382). Adding posGross/posCredit
  // from liveOverride here double-counted shop sales: a K150 cash + K150
  // credit lubricant sale showed gross K600 / credit K300 and a false
  // variance of −K150. Trust the backend totals.
  const creditTotal = Number(deductions.credit_total || 0);
  const onecardTotal = Number(deductions.onecard_total || 0);
  const discountTotal = Number(deductions.discount_total || 0);
  const internalTotal = Number(deductions.internal_total || 0);
  const rttTotal = Number(deductions.rtt_total || 0);
  const totalDeductions = mobileMoney + swipesAmt + otherAmt + creditTotal + onecardTotal + discountTotal + internalTotal + rttTotal;
  const gross = Number(totals.gross || 0);
  const expectedCash = Math.max(0, gross - totalDeductions);
  const variance = Number((cashInHand - expectedCash).toFixed(2));

  // Group pumpGrades by pump for display
  const byPump = {};
  for (const r of pumpGrades) {
    const k = r.pump_id;
    if (!byPump[k]) byPump[k] = { pump_code: r.pump_code, pump_name: r.pump_name, items: [] };
    byPump[k].items.push(r);
  }
  const pumpList = Object.values(byPump);
  const fuelTotal = pumpGrades.reduce((s, r) => s + Number(r.amount || 0), 0);

  // Per-grade day totals (Petrol / Diesel / etc.) rolled up across every
  // pump so the operator can see 'how much fuel of each kind went out today'
  // in one glance, not spread over Pump 1/2/3 lines.
  const byGrade = {};
  for (const r of pumpGrades) {
    if (!r.grade_id) continue;
    if (!byGrade[r.grade_id]) byGrade[r.grade_id] = { grade_id: r.grade_id, grade_name: r.grade_name, grade_color: r.grade_color, litres: 0, amount: 0 };
    byGrade[r.grade_id].litres += Number(r.litres || 0);
    byGrade[r.grade_id].amount += Number(r.amount || 0);
  }
  const gradeList = Object.values(byGrade).sort((a, b) => (a.grade_name || '').localeCompare(b.grade_name || ''));

  // 2026-12-31 — day's lubricant / shop-till takings rolled up across every
  // shift on this window. Same figure the per-shift card shows under "Shop
  // sales on this shift"; surfaced here so the day summary carries the full
  // total (fuel + lubricants), not fuel alone.
  const posGrossDay = rows.reduce((s, r) => s + Number(r.pos_gross || 0), 0);
  const grandTotal  = fuelTotal + posGrossDay;

  // UX-10b — the Forecourt kit look: soft cards, slate labels, tabular figures.
  const col = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 16, padding: 16, boxShadow: '0 1px 2px rgba(15,23,42,.04)' };
  const colTitle = { fontSize: 11, fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 10, paddingBottom: 8, borderBottom: '2px solid #f1f5f9' };
  const line = { display: 'flex', justifyContent: 'space-between', gap: 8, padding: '4px 0', fontSize: 13, color: '#0f172a', fontVariantNumeric: 'tabular-nums' };
  const totLine = { ...line, marginTop: 8, paddingTop: 8, borderTop: '1px solid #e2e8f0', fontWeight: 800, fontSize: 14 };

  const scopeLabel = shiftFilter === 'DAY' ? 'DAY shift' : shiftFilter === 'NIGHT' ? 'NIGHT shift' : 'all shifts';

  // 2026-12-18 v3 — render a purpose-built report into a hidden iframe and
  // print it. Avoids the popup blocker (no window.open) and avoids the
  // "screenshot of the current page" look of native window.print(). The
  // document below is the printable Fuel Cash Report: branded letterhead,
  // per-grade day totals, per-shift attendant breakdown (what the operator
  // sees in each card on-screen), fuel sales table, dip vs read with
  // variance cost, total variance, tank dips, takings + reconciliation,
  // and signature slots.
  const openPrintReport = () => {
    const biz = businessInfo || {};
    const printedAt = new Date().toLocaleString('en-ZM', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const dateStr = new Date(date + 'T00:00:00').toLocaleDateString('en-ZM', { year: 'numeric', month: 'long', day: 'numeric' });
    const priceByGrade = Object.fromEntries(gradeList.map(g => [g.grade_id, Number(g.litres || 0) > 0 ? Number(g.amount || 0) / Number(g.litres || 0) : 0]));
    let totVarL = 0, totVarK = 0;
    for (const d of dips) {
      if (d.dip_total == null) continue;
      totVarL += Number(d.variance || 0);
      totVarK += Number(d.variance || 0) * (priceByGrade[d.grade_id] || 0);
    }
    // Tanks are dipped per GROUP (plumbed tanks share fluid). Roll each
    // group's member tanks into one line: label "A (T1+T4)", summed book
    // and measured litres. Ungrouped tanks print as their own line.
    const tankGroups = {};
    for (const t of (summary.tank_dips_detail || [])) {
      const key = t.group_code ? `G:${t.group_code}` : `T:${t.tank_code}`;
      if (!tankGroups[key]) {
        tankGroups[key] = {
          label: t.group_code || t.tank_code || '—',
          grade: t.grade_name || '—',
          members: [],
          book: null,
          closing: null,
        };
      }
      const g = tankGroups[key];
      g.members.push(t.tank_code || '—');
      const b = t.opening_dip != null ? (Number(t.opening_dip) + Number(t.deliveries || 0)) : null;
      if (b != null) g.book = (g.book || 0) + b;
      if (t.closing_dip != null) g.closing = (g.closing || 0) + Number(t.closing_dip);
    }
    const tankRows = Object.values(tankGroups).map(g => ({
      code: g.members.length > 1 ? `${g.label} (${g.members.join('+')})` : g.label,
      grade: g.grade,
      book: g.book,
      closing: g.closing,
    }));

    // Per-shift attendant rows so the printout mirrors what's on-screen.
    const shiftWindows = (shiftFilter ? [shiftFilter] : ['DAY', 'NIGHT']).map(st => ({
      type: st,
      shifts: (rows || []).filter(r => (r.shift_type || 'DAY') === st),
    })).filter(w => w.shifts.length > 0);

    const shiftLine = (s) => {
      const ip = inputs[s.id] || {};
      const fuelGross = Number(s.gross_from_nozzles || 0);
      const posGross  = Number(s.pos_gross || 0);
      const gr        = fuelGross + posGross;
      const credit    = Number(s.credit_total || 0) + Number(s.pos_credit || 0);
      const onecard   = Number(s.onecard_total || 0);
      const discount  = Number(s.discount_total || 0);
      const internal  = Number(s.internal_total || 0);
      const rtt       = Number(s.rtt_total || 0);
      const posMomo   = Number(s.pos_momo || 0);
      const posBank   = Number(s.pos_bank || 0);
      const mobile    = (ip.payment_mobile !== '' && ip.payment_mobile != null ? Number(ip.payment_mobile) : Number(s.payment_mobile || 0)) + posMomo;
      const swipes    = (ip.payment_swipes !== '' && ip.payment_swipes != null ? Number(ip.payment_swipes) : Number(s.payment_swipes || 0)) + posBank;
      const other     = ip.payment_other !== '' && ip.payment_other != null ? Number(ip.payment_other) : Number(s.payment_other || 0);
      const nonCash   = mobile + swipes + other + credit + onecard + discount + internal + rtt;
      const expected  = Math.max(0, gr - nonCash);
      const counted   = ip.payment_cash !== '' && ip.payment_cash != null ? Number(ip.payment_cash) : Number(s.payment_cash || 0);
      const vari      = counted - expected;
      const vCls      = Math.abs(vari) < 0.5 ? 'vok' : (vari >= 0 ? 'vpos' : 'vneg');
      return { s, gr, credit, onecard, discount, internal, rtt, mobile, swipes, other, expected, counted, vari, vCls };
    };

    // The browser uses <title> as the default filename on "Save as PDF".
    // @page margin:0 keeps it off the printed paper, so a verbose title
    // here is safe: it gives the saved file a unique, searchable name
    // like "Fuel Cash Report - DAY - 18 December 2026 - KELETE INVESTMENT
    // LIMITED - LUMUMBA.pdf". File names can't contain /:*?"<>| so we
    // strip those; everything else (dashes, spaces, letters) is fine.
    const branchForTitle = (biz.branch_name || biz.business_name || biz.name || '').toString().toUpperCase();
    const titleParts = [
      'Fuel Cash Report',
      scopeLabel.toUpperCase().replace(' SHIFT', ''),
      dateStr,
      'KELETE INVESTMENT LIMITED',
      branchForTitle,
    ].filter(Boolean).join(' - ').replace(/[\\/:*?"<>|]/g, '');

    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${titleParts}</title>
<style>
  /* @page margin 0 pushes the browser-added URL, page title and date
     off the paper (they only render inside the page margin). We add
     our own padding on the body to keep the actual content inset. */
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: 'Segoe UI', -apple-system, Roboto, Helvetica, Arial, sans-serif; color: #0f172a; font-size: 11.5px; line-height: 1.45; print-color-adjust: exact; -webkit-print-color-adjust: exact; padding: 12mm 14mm; }
  .lh { display: flex; align-items: center; justify-content: space-between; border-bottom: 3px solid #0e7490; padding-bottom: 10px; margin-bottom: 14px; }
  .lh .brand { display: flex; gap: 14px; align-items: center; }
  .lh img { height: 56px; width: auto; }
  .lh h1 { margin: 0; font-size: 20px; color: #0e7490; letter-spacing: 0.4px; }
  .lh .branch { margin: 2px 0 0; font-size: 13px; font-weight: 800; color: #0f172a; letter-spacing: 0.5px; text-transform: uppercase; }
  .lh .sub { font-size: 10.5px; color: #475569; margin-top: 3px; }
  .lh .meta { text-align: right; font-size: 10.5px; color: #475569; }
  .lh .meta b { color: #0f172a; font-size: 13px; display: block; margin-bottom: 2px; letter-spacing: 0.3px; }
  h2 { font-size: 12.5px; color: #0e7490; border-left: 4px solid #0e7490; padding-left: 9px; margin: 14px 0 7px; letter-spacing: 0.3px; text-transform: uppercase; font-weight: 800; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 6px; font-size: 11px; }
  th { background: #f1f5f9; color: #475569; font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; padding: 5px 7px; border-bottom: 2px solid #cbd5e1; text-align: left; }
  td { padding: 5px 7px; border-bottom: 1px solid #e2e8f0; }
  td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  tr.tot td { font-weight: 800; background: #f8fafc; border-top: 2px solid #334155; border-bottom: none; }
  tr.sub td { background: #fafbfc; color: #334155; font-weight: 700; }
  .vpos { color: #15803d; font-weight: 700; }
  .vneg { color: #b91c1c; font-weight: 700; }
  .vok  { color: #0f172a; font-weight: 700; }
  .grades { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; margin-bottom: 10px; }
  .grade { border: 1px solid #e2e8f0; border-left: 4px solid #0e7490; border-radius: 6px; padding: 7px 10px; background: #fff; }
  .grade .name { font-size: 9.5px; font-weight: 800; color: #475569; text-transform: uppercase; letter-spacing: 0.06em; }
  .grade .l { font-size: 15px; font-weight: 800; color: #0f172a; font-variant-numeric: tabular-nums; margin-top: 2px; }
  .grade .k { font-size: 11px; font-weight: 700; color: #0e7490; font-variant-numeric: tabular-nums; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .box { border: 1px solid #e2e8f0; border-radius: 8px; padding: 9px 12px; background: #fff; }
  .box h2 { margin: 0 0 6px; border-left: 0; padding-left: 0; font-size: 11.5px; color: #0e7490; }
  .tvar { background: #f0f9ff; border: 1px solid #bae6fd; border-left: 4px solid #0e7490; padding: 7px 11px; margin: 8px 0 10px; border-radius: 6px; font-size: 11px; }
  .tvar b { display: inline-block; margin-right: 10px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #475569; }
  .shift-head { display: flex; align-items: center; gap: 10px; background: #0f172a; color: #fff; padding: 5px 10px; border-radius: 6px 6px 0 0; font-size: 11px; font-weight: 700; letter-spacing: 0.4px; }
  .shift-head.night { background: #1e293b; }
  .shift-head .appr { margin-left: auto; font-size: 10px; font-weight: 600; color: #bbf7d0; letter-spacing: 0.2px; }
  .shift-head .pend { margin-left: auto; font-size: 10px; font-weight: 600; color: #fde68a; letter-spacing: 0.2px; }
  .shift-body { border: 1px solid #e2e8f0; border-top: 0; border-radius: 0 0 6px 6px; margin-bottom: 10px; padding: 0; overflow: hidden; }
  .shift-body table { margin-bottom: 0; table-layout: fixed; width: 100%; font-size: 9.5px; }
  .shift-body th, .shift-body td { padding: 4px 4px; }
  .shift-body th.n, .shift-body td.n { white-space: nowrap; }
  .shift-body td { word-break: break-word; }
  /* Slimmer non-numeric columns so the money columns on the right get breathing room */
  .shift-body th:nth-child(1), .shift-body td:nth-child(1) { width: 6%; }
  .shift-body th:nth-child(2), .shift-body td:nth-child(2) { width: 14%; }
  .shift-body th:nth-child(3), .shift-body td:nth-child(3) { width: 9%; }
  .sig { margin-top: 24px; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 30px; }
  .sig .slot { border-top: 1px solid #94a3b8; padding-top: 4px; font-size: 9.5px; color: #64748b; text-align: center; }
  .foot { margin-top: 14px; font-size: 9px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 6px; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .foot .l { text-align: left; }
  .foot .r { text-align: right; color: #94a3b8; }
  .avoidbreak { page-break-inside: avoid; }
</style></head><body>
  <div class="lh">
    <div class="brand">
      ${logoUrl ? `<img src="${logoUrl}" alt="" onerror="this.style.display='none'" />` : ''}
      <div>
        <h1>KELETE INVESTMENT LIMITED</h1>
        ${branchForTitle ? `<div class="branch">${branchForTitle}</div>` : ''}
        <div class="sub">${[biz.business_address || biz.address, biz.business_phone || biz.phone, biz.tpin ? 'TPIN: ' + biz.tpin : ''].filter(Boolean).join('  ·  ')}</div>
      </div>
    </div>
    <div class="meta">
      <b>FUEL CASH REPORT</b>
      ${dateStr}<br/>${scopeLabel.toUpperCase()}
    </div>
  </div>

  ${gradeList.length ? `<div class="grades avoidbreak">
    ${gradeList.map(g => `<div class="grade" style="border-left-color:${g.grade_color || '#0e7490'}">
      <div class="name">${(g.grade_name || '').toUpperCase()} sold today</div>
      <div class="l">${fmtL(g.litres)}</div>
      <div class="k">${fmtK(g.amount)}</div>
    </div>`).join('')}
  </div>` : ''}

  ${shiftWindows.length ? shiftWindows.map(w => `
    <div class="avoidbreak">
      <div class="shift-head ${w.type === 'NIGHT' ? 'night' : ''}">${w.type === 'DAY' ? '☀' : '☾'} ${w.type} SHIFT · ${w.shifts.length} attendant${w.shifts.length !== 1 ? 's' : ''}
        ${w.shifts.find(s => s.approval) ? `<span class="appr">✓ Approved by ${w.shifts.find(s => s.approval).approval.approved_by_name || '—'}</span>` : `<span class="pend">Pending approval</span>`}
      </div>
      <div class="shift-body">
        <table>
          <thead><tr>
            <th>Shift</th><th>Attendant</th><th>Status</th>
            <th class="n">Gross</th><th class="n">Credit</th><th class="n">1Card</th><th class="n">Discount</th>
            <th class="n">Internal</th><th class="n">RTT</th>
            <th class="n">Mobile</th><th class="n">Swipes</th>
            <th class="n">Expected</th><th class="n">Counted</th><th class="n">Variance</th>
          </tr></thead>
          <tbody>
            ${w.shifts.map(s => { const x = shiftLine(s); return `<tr>
              <td>#${s.id}</td>
              <td>${(s.attendant_name || '—')}</td>
              <td>${s.status}${s.approval ? ' · 🔒' : ''}</td>
              <td class="n">${fmtK(x.gr)}</td>
              <td class="n">${x.credit > 0 ? fmtK(x.credit) : '—'}</td>
              <td class="n">${x.onecard > 0 ? fmtK(x.onecard) : '—'}</td>
              <td class="n">${x.discount > 0 ? fmtK(x.discount) : '—'}</td>
              <td class="n">${x.internal > 0 ? fmtK(x.internal) : '—'}</td>
              <td class="n">${x.rtt > 0 ? fmtK(x.rtt) : '—'}</td>
              <td class="n">${x.mobile > 0 ? fmtK(x.mobile) : '—'}</td>
              <td class="n">${x.swipes > 0 ? fmtK(x.swipes) : '—'}</td>
              <td class="n"><b>${fmtK(x.expected)}</b></td>
              <td class="n">${fmtK(x.counted)}</td>
              <td class="n ${x.vCls}">${(x.vari >= 0 ? '+' : '') + fmtK(x.vari)}</td>
            </tr>`; }).join('')}
          </tbody>
        </table>
      </div>
    </div>`).join('') : ''}

  <h2>Fuel Sales (Pump × Grade)</h2>
  <table class="avoidbreak">
    <thead><tr><th>Pump</th><th>Grade</th><th class="n">Litres</th><th class="n">Price/L</th><th class="n">Amount</th></tr></thead>
    <tbody>
      ${pumpList.flatMap(p => p.items.map(it => `<tr><td>${p.pump_code}</td><td>${it.grade_name || '—'}</td><td class="n">${fmtL(it.litres)}</td><td class="n">K${(Number(it.litres)>0?Number(it.amount)/Number(it.litres):0).toFixed(2)}</td><td class="n">${fmtK(it.amount)}</td></tr>`)).join('')}
      <tr class="tot"><td colspan="4">TOTAL FUEL SALES</td><td class="n">${fmtK(fuelTotal)}</td></tr>
    </tbody>
  </table>

  <h2>Dip vs Read (per grade)</h2>
  <table class="avoidbreak">
    <thead><tr><th>Grade</th><th class="n">Read (meter)</th><th class="n">Dip (physical)</th><th class="n">Variance L</th><th class="n">Variance Cost</th></tr></thead>
    <tbody>
      ${dips.map(d => {
        const hasDip = d.dip_total != null;
        const vL = Number(d.variance || 0);
        const vK = hasDip ? vL * (priceByGrade[d.grade_id] || 0) : 0;
        const cls = !hasDip ? 'vok' : (Math.abs(vL) < 0.5 ? 'vok' : (vL >= 0 ? 'vpos' : 'vneg'));
        return `<tr><td><b>${(d.grade_name || '').toUpperCase()}</b></td><td class="n">${fmtL(d.read_total)}</td><td class="n">${hasDip ? fmtL(d.dip_total) : '—'}</td><td class="n ${cls}">${hasDip ? (vL >= 0 ? '+' : '') + fmtL(vL) : '—'}</td><td class="n ${cls}">${hasDip ? (vK >= 0 ? '+' : '') + fmtK(vK) : '—'}</td></tr>`;
      }).join('') || '<tr><td colspan="5" style="text-align:center;color:#94a3b8">No readings</td></tr>'}
    </tbody>
  </table>
  ${dips.filter(d => d.dip_total != null).length > 1 ? `
    <div class="tvar avoidbreak">
      <b>Total Variance (all grades)</b>
      Litres: <span class="${Math.abs(totVarL)<0.5?'vok':(totVarL>=0?'vpos':'vneg')}">${(totVarL>=0?'+':'') + fmtL(totVarL)}</span>
      &nbsp;·&nbsp; Value: <span class="${Math.abs(totVarK)<0.5?'vok':(totVarK>=0?'vpos':'vneg')}">${(totVarK>=0?'+':'') + fmtK(totVarK)}</span>
    </div>` : ''}

  <h2>Tank Dips (per tank)</h2>
  <table class="avoidbreak">
    <thead><tr><th>Tank</th><th>Grade</th><th class="n">Book (L)</th><th class="n">Measured (L)</th></tr></thead>
    <tbody>
      ${tankRows.map(t => `<tr><td>${t.code}</td><td>${t.grade}</td><td class="n">${t.book != null ? fmtL(t.book) : '—'}</td><td class="n">${t.closing != null ? fmtL(t.closing) : '—'}</td></tr>`).join('') || '<tr><td colspan="4" style="text-align:center;color:#94a3b8">No tanks</td></tr>'}
    </tbody>
  </table>

  <div class="cols avoidbreak">
    <div class="box">
      <h2>Takings</h2>
      <table style="margin-bottom:0">
        <tbody>
          <tr><td>Fuel sales (meters)</td><td class="n">${fmtK(fuelTotal)}</td></tr>
          <tr class="sub"><td>Gross takings</td><td class="n">${fmtK(gross)}</td></tr>
          <tr><td>Credit tickets</td><td class="n">−${fmtK(creditTotal)}</td></tr>
          <tr><td>1Card tickets</td><td class="n">−${fmtK(onecardTotal)}</td></tr>
          <tr><td>Discounts given</td><td class="n">−${fmtK(discountTotal)}</td></tr>
          <tr><td>Internal use</td><td class="n">−${fmtK(internalTotal)}</td></tr>
          <tr><td>RTT (calibration)</td><td class="n">−${fmtK(rttTotal)}</td></tr>
          <tr><td>Mobile money</td><td class="n">−${fmtK(mobileMoney)}</td></tr>
          <tr><td>Swipes</td><td class="n">−${fmtK(swipesAmt)}</td></tr>
          <tr class="tot"><td>Cash that should be in hand</td><td class="n">${fmtK(expectedCash)}</td></tr>
        </tbody>
      </table>
    </div>
    <div class="box">
      <h2>Cash Reconciliation</h2>
      <table style="margin-bottom:0">
        <tbody>
          <tr><td>Expected cash</td><td class="n">${fmtK(expectedCash)}</td></tr>
          <tr><td>Cash counted</td><td class="n">${fmtK(cashInHand)}</td></tr>
          <tr class="tot"><td>Variance</td><td class="n ${Math.abs(variance)<0.5?'vok':(variance>=0?'vpos':'vneg')}">${(variance>=0?'+':'') + fmtK(variance)}</td></tr>
        </tbody>
      </table>
    </div>
  </div>

  <div class="sig avoidbreak">
    <div class="slot">Attendant signature</div>
    <div class="slot">Supervisor signature</div>
    <div class="slot">Manager signature</div>
  </div>

  <div class="foot">
    <span class="l">Printed ${printedAt} · ${scopeLabel}</span>
    <span class="r">Kelete Fuel Station Management</span>
  </div>
</body></html>`;

    // Hidden iframe approach: no popup blocker, no "screenshot of the live
    // page" look. The iframe stays on the document just long enough to be
    // printed, then is removed.
    try {
      const old = document.getElementById('__fcr_print_frame');
      if (old) old.remove();
      const f = document.createElement('iframe');
      f.id = '__fcr_print_frame';
      f.style.cssText = 'position:fixed;right:-10000px;bottom:-10000px;width:1px;height:1px;border:0;';
      document.body.appendChild(f);
      f.onload = () => {
        try {
          const w = f.contentWindow;
          w.focus();
          // Chrome/Edge grab the PARENT window's document.title as the
          // default filename on "Save as PDF", not the iframe's title.
          // Swap it for the length of the print dialog so the user sees
          // "Fuel Cash Report - DAY - 18 December 2026 - KELETE..." in
          // the Save As box, then restore when the dialog closes.
          const origTitle = document.title;
          document.title = titleParts;
          setTimeout(() => {
            try { w.print(); } catch (_) { /* ignore */ }
            // Restore after a tick; the print dialog captures the title
            // synchronously, so even a short delay is enough.
            setTimeout(() => {
              try { document.title = origTitle; } catch (_) {}
              try { f.remove(); } catch (_) {}
            }, 1500);
          }, 250);
        } catch (_) { /* ignore */ }
      };
      const doc = f.contentDocument || f.contentWindow.document;
      doc.open();
      doc.write(html);
      doc.close();
    } catch (ex) {
      // eslint-disable-next-line no-console
      console.error('Print failed', ex);
    }
  };

  // Expose openPrintReport to the parent so the Print button in the
  // PageHero can trigger it. Report "ready" when there's data worth
  // printing; disable the hero button otherwise.
  useEffect(() => {
    if (printFnRef) printFnRef.current = openPrintReport;
    if (onReady) onReady(true);
    return () => { if (onReady) onReady(false); if (printFnRef) printFnRef.current = null; };
    // eslint-disable-next-line
  }, [summary, rows, inputs, shiftFilter, date, businessInfo, logoUrl]);

  return (
    <div style={{ marginTop: 20 }}>
      <h3 className="k-cr-section" style={{ margin: '0 0 10px' }}>Day summary · {scopeLabel}</h3>

      {/* Per-grade totals banner — the 'how much Petrol / Diesel today' answer */}
      {(gradeList.length > 0 || posGrossDay > 0) && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 12 }}>
          {gradeList.map(g => (
            <div key={g.grade_id} className="k-cr-grade" style={{ '--k-g': g.grade_color || '#0e7490' }}>
              <div className="k-cr-grade-name"><i aria-hidden="true" />{g.grade_name} sold today</div>
              <div className="k-cr-grade-l k-fc-num">{fmtL(g.litres)}</div>
              <div className="k-cr-grade-k k-fc-num">{fmtK(g.amount)}</div>
            </div>
          ))}
          {/* 2026-12-31 — lubricants & other shop-till sales attached to any
              shift today. No litres line (amount only); amber accent so it
              reads distinctly from the fuel-grade cards. */}
          {posGrossDay > 0 && (
            <div className="k-cr-grade" style={{ '--k-g': '#d97706' }}>
              <div className="k-cr-grade-name"><i aria-hidden="true" />Lubricants & other</div>
              <div className="k-cr-grade-l k-fc-num" style={{ color: '#64748b', fontSize: 12 }}>on shifts</div>
              <div className="k-cr-grade-k k-fc-num">{fmtK(posGrossDay)}</div>
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>

        {/* Column 1: Fuel Sales per Pump × Grade */}
        <div style={col}>
          <div style={colTitle}>Fuel Sales</div>
          {pumpList.length === 0 ? <div style={{ fontSize: 13, color: '#475569' }}>No readings.</div> : pumpList.map(p => (
            <div key={p.pump_code} style={{ marginBottom: 8 }}>
              {p.items.map(it => (
                <div key={it.grade_id} style={line}>
                  <span>{p.pump_code} {it.grade_name}</span>
                  <span style={{ color: '#475569' }}>{fmtL(it.litres)}</span>
                  <span style={{ fontWeight: 600, minWidth: 90, textAlign: 'right' }}>{fmtK(it.amount)}</span>
                </div>
              ))}
            </div>
          ))}
          {/* 2026-12-31 — fuel-only subtotal, then the lubricant line, then
              the grand total. Lubricant line only renders when it's non-zero
              so a pure-fuel day keeps its old single-line look. */}
          <div style={{ ...line, marginTop: 8, paddingTop: 8, borderTop: '1px dashed #e2e8f0', fontWeight: 700 }}>
            <span>Fuel sales subtotal</span>
            <span style={{ color: '#0f172a' }}>{fmtK(fuelTotal)}</span>
          </div>
          {posGrossDay > 0 && (
            <div style={{ ...line, color: '#92400e' }}>
              <span>+ Lubricants & other</span>
              <span style={{ fontWeight: 700 }}>{fmtK(posGrossDay)}</span>
            </div>
          )}
          <div style={totLine}>
            <span>{posGrossDay > 0 ? 'TOTAL TAKINGS (today)' : 'TOTAL FUEL SALES'}</span>
            <span style={{ color: '#0e7490' }}>{fmtK(grandTotal)}</span>
          </div>
        </div>

        {/* Column 2: Dip vs Read reconciliation per grade + per-tank levels */}
        <div style={col}>
          <div style={colTitle}>Dip vs Read (per grade)</div>
          {dips.length === 0 ? <div style={{ fontSize: 13, color: '#475569', marginBottom: 10 }}>No readings or dips.</div> : (() => {
            // 2026-12-18 — enrich each grade with an average price-per-litre
            // (derived from today's sales of the same grade) so variance in
            // litres can be shown as a monetary figure. Totals row sums
            // both the litre variance and its cost across all grades.
            const priceByGrade = Object.fromEntries(gradeList.map(g => {
              const L = Number(g.litres || 0);
              const K = Number(g.amount || 0);
              return [g.grade_id, L > 0 ? K / L : 0];
            }));
            let totVarL = 0, totVarK = 0, anyDipped = false;
            const items = dips.map(d => {
              const hasDip = d.dip_total != null;
              const price = priceByGrade[d.grade_id] || 0;
              const varCost = hasDip ? Number(d.variance || 0) * price : 0;
              if (hasDip) { totVarL += Number(d.variance || 0); totVarK += varCost; anyDipped = true; }
              const varColor = !hasDip ? '#64748b' : (Math.abs(d.variance) < 0.5 ? '#0f172a' : (d.variance >= 0 ? '#15803d' : '#b91c1c'));
              return (
                <div key={d.grade_id} style={{ marginBottom: 12, paddingBottom: 10, borderBottom: '1px dashed #e2e8f0' }}>
                  <div style={{ fontWeight: 700, fontSize: 13, color: d.grade_color ? shade(d.grade_color, 0.42) : '#0f172a', marginBottom: 4 }}>{(d.grade_name || '').toUpperCase()}</div>
                  <div style={line}><span style={{ color: '#475569' }}>Read (meter)</span><span>{fmtL(d.read_total)}</span></div>
                  <div style={line}><span style={{ color: '#475569' }}>Dip (physical)</span><span>{hasDip ? fmtL(d.dip_total) : <span style={{ color: '#475569', fontSize: 11 }}>needs 2+ dips</span>}</span></div>
                  <div style={line}><span style={{ color: '#475569' }}>Variance (R-D)</span><span style={{ color: varColor, fontWeight: 700 }}>{hasDip ? ((d.variance >= 0 ? '+' : '') + fmtL(d.variance)) : '—'}</span></div>
                  {hasDip && price > 0 && (
                    <div style={{ ...line, fontSize: 11, color: '#64748b' }}>
                      <span>Variance cost</span>
                      <span style={{ color: varColor, fontWeight: 600 }}>{(varCost >= 0 ? '+' : '') + fmtK(varCost)}</span>
                    </div>
                  )}
                </div>
              );
            });
            // Total Variance block — both grades combined
            const totColor = Math.abs(totVarL) < 0.5 ? '#0f172a' : (totVarL >= 0 ? '#15803d' : '#b91c1c');
            return (
              <>
                {items}
                {anyDipped && dips.length > 1 && (
                  <div style={{ marginTop: 6, marginBottom: 10, padding: '8px 10px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8 }}>
                    <div style={{ fontSize: 10, fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>Total variance (all grades)</div>
                    <div style={{ ...line, padding: '2px 0' }}>
                      <span style={{ color: '#475569' }}>Litres</span>
                      <span style={{ color: totColor, fontWeight: 700 }}>{(totVarL >= 0 ? '+' : '') + fmtL(totVarL)}</span>
                    </div>
                    <div style={{ ...line, padding: '2px 0' }}>
                      <span style={{ color: '#475569' }}>Value</span>
                      <span style={{ color: totColor, fontWeight: 700 }}>{(totVarK >= 0 ? '+' : '') + fmtK(totVarK)}</span>
                    </div>
                  </div>
                )}
              </>
            );
          })()}

          <div style={{ ...colTitle, marginTop: 4 }}>Tank Dips (per tank)</div>
          {(() => {
            const list = summary.tank_dips_detail || [];
            if (list.length === 0) return <div style={{ fontSize: 13, color: '#475569' }}>No tanks.</div>;
            // Collapse plumbed group members (same group_code) into one
            // visual line — code list, sum of measured levels, grade.
            const groups = [];
            const singles = [];
            const byCode = {};
            for (const t of list) {
              const g = (t.group_code || '').trim();
              if (!g) { singles.push(t); continue; }
              if (!byCode[g]) {
                byCode[g] = { group_code: g, members: [] };
                groups.push(byCode[g]);
              }
              byCode[g].members.push(t);
            }
            const rows = [];
            for (const g of groups) {
              const anyDipped = g.members.some(m => m.closing_dip != null);
              const total = anyDipped ? g.members.reduce((s, m) => s + Number(m.closing_dip || 0), 0) : null;
              const codes = g.members.map(m => m.code || m.tank_code).join(' + ');
              const first = g.members[0];
              rows.push(
                <div key={`g-${g.group_code}`} style={{ ...line, borderBottom: '1px solid #f1f5f9', padding: '6px 0' }}>
                  <span>
                    <strong>{codes}</strong>
                    <span style={{ color: '#475569', fontSize: 11, marginLeft: 4 }}>{first.grade_name || ''} · Group {g.group_code}</span>
                  </span>
                  <span style={{ color: total == null ? '#64748b' : '#0f172a', fontWeight: total == null ? 400 : 600 }}>
                    {total != null ? fmtL(total) : <span style={{ fontSize: 11 }}>not dipped</span>}
                  </span>
                </div>
              );
            }
            for (const t of singles) {
              rows.push(
                <div key={`t-${t.tank_id}`} style={{ ...line, borderBottom: '1px solid #f1f5f9', padding: '6px 0' }}>
                  <span>
                    <strong>{t.tank_code}</strong>
                    <span style={{ color: '#475569', fontSize: 11, marginLeft: 4 }}>{t.grade_name || ''}</span>
                  </span>
                  <span style={{ color: t.closing_dip == null ? '#64748b' : '#0f172a', fontWeight: t.closing_dip == null ? 400 : 600 }}>
                    {t.closing_dip != null ? fmtL(t.closing_dip) : <span style={{ fontSize: 11 }}>not dipped</span>}
                  </span>
                </div>
              );
            }
            return rows;
          })()}
        </div>

        {/* Column 3: Deductions + Cash */}
        <div style={col}>
          <div style={colTitle}>Deductions &amp; Cash</div>
          <div style={line}><span>Swipes</span><span>{fmtK(swipesAmt)}</span></div>
          <div style={line}><span>Mobile Money</span><span>{fmtK(mobileMoney)}</span></div>

          <div style={{ ...line, marginTop: 6, color: '#475569', fontWeight: 600 }}><span>Engen 1Card</span><span>{fmtK(onecardTotal)}</span></div>
          {onecards.map((c, i) => (
            <div key={i} style={{ ...line, paddingLeft: 10, fontSize: 12, color: '#475569' }}>
              <span>{c.customer_name}{c.card_number ? ` (${c.card_number})` : ''}</span>
              <span>{fmtK(c.total)}</span>
            </div>
          ))}

          <div style={{ ...line, marginTop: 6, color: '#475569', fontWeight: 600 }}><span>Credit</span><span>{fmtK(creditTotal)}</span></div>
          {credits.map((c, i) => (
            <div key={i} style={{ ...line, paddingLeft: 10, fontSize: 12, color: '#475569' }}>
              <span>{c.customer_name}</span>
              <span>{fmtK(c.total)}</span>
            </div>
          ))}

          {discountTotal > 0 && (
            <>
              <div style={{ ...line, marginTop: 6, color: '#475569', fontWeight: 600 }}><span>Discounts given</span><span>{fmtK(discountTotal)}</span></div>
              {discounts.map((d, i) => (
                <div key={i} style={{ ...line, paddingLeft: 10, fontSize: 12, color: '#475569' }}>
                  <span>{d.customer_name}</span>
                  <span>{fmtK(d.total)}</span>
                </div>
              ))}
            </>
          )}

          {internalTotal > 0 && (
            <>
              <div style={{ ...line, marginTop: 6, color: '#475569', fontWeight: 600 }}><span>Internal use</span><span>{fmtK(internalTotal)}</span></div>
              {internals.map((d, i) => (
                <div key={i} style={{ ...line, paddingLeft: 10, fontSize: 12, color: '#475569' }}>
                  <span>{d.purpose || d.customer_name || 'Internal'}</span>
                  <span>{fmtK(d.total)}</span>
                </div>
              ))}
            </>
          )}

          {rttTotal > 0 && (
            <>
              <div style={{ ...line, marginTop: 6, color: '#475569', fontWeight: 600 }}><span>RTT (calibration)</span><span>{fmtK(rttTotal)}</span></div>
              {rtts.map((d, i) => (
                <div key={i} style={{ ...line, paddingLeft: 10, fontSize: 12, color: '#475569' }}>
                  <span>{d.inspector_body || d.inspector_name || d.doc_ref || 'RTT'}</span>
                  <span>{fmtK(d.total)}</span>
                </div>
              ))}
            </>
          )}

          <div style={totLine}><span>TOTAL DEDUCTIONS</span><span>{fmtK(totalDeductions)}</span></div>
          <div style={{ ...totLine, borderTop: 'none', marginTop: 4 }}>
            <span>EXPECTED CASH</span>
            <span style={{ color: '#0e7490' }}>{fmtK(expectedCash)}</span>
          </div>
          <div style={{ ...line, fontWeight: 700, fontSize: 14 }}><span>CASH IN HAND</span><span>{fmtK(cashInHand)}</span></div>

          {/* Variance called out so it's never missed below the fold */}
          <div style={{
            marginTop: 10, padding: '10px 12px', borderRadius: 8,
            background: Math.abs(variance) < 0.01 ? '#f1f5f9' : (variance < 0 ? '#fef2f2' : '#f0fdf4'),
            border: '1px solid ' + (Math.abs(variance) < 0.01 ? '#e2e8f0' : (variance < 0 ? '#fecaca' : '#bbf7d0')),
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          }}>
            <span style={{ fontWeight: 800, fontSize: 13, letterSpacing: '0.5px' }}>VARIANCE</span>
            <span style={{
              fontSize: 18, fontWeight: 800,
              color: Math.abs(variance) < 0.01 ? '#0f172a' : (variance < 0 ? '#b91c1c' : '#15803d'),
            }}>{variance > 0.004 ? '+' : ''}{fmtK(variance)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

// UX-10b — one line of the money flow: a figure, or (for tenders the
// cashier types) an input; "−" lines are taken off the gross.
function FlowRow({ label, hint, value, sign, input, onChange, locked, total, strong }) {
  return (
    <div className={`k-flow${total ? ' is-total' : ''}${strong ? ' is-strong' : ''}`}>
      <span className="k-flow-sign" aria-hidden="true">{sign || (total ? '=' : '')}</span>
      <span className="k-flow-label">{label}{hint && <em>{hint}</em>}</span>
      {input ? (
        <NumberField value={value || ''} readOnly={locked}
          onChange={v => onChange(v)} aria-label={label} placeholder="0.00"
          title={locked ? 'Shift approved — un-approve to edit' : ''} className="k-flow-input" />
      ) : (
        <span className="k-flow-value k-fc-num">{fmtK(value)}</span>
      )}
    </div>
  );
}
