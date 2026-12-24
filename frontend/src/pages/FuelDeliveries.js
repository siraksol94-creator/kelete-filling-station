import React, { useEffect, useMemo, useState } from 'react';
import { FiPlus, FiX, FiDownloadCloud, FiAlertTriangle, FiCheckCircle } from 'react-icons/fi';
// UX-8 — Forecourt kit: delivery timeline, three-way check, "will it fit?".
import { PageHero, EmptyState, useDialog } from '../ux/ForecourtKit';
import { fmtK, fmtL, fmtSignedL, fmtDay, daysAgo, deliveryCheck, fitCheck } from '../ux/forecourt';
import Tank3D from '../ux/Tank3D';
import TankerArt from '../ux/TankerArt';
import { getFuelDeliveries, createFuelDelivery, getTanks, getFuelGrades, getFuelDeliveriesPending, receiveFuelDelivery } from '../services/fuelApi';
import NumberField from '../ux/NumberField';
import { costSuggestions } from '../ux/deliveryCost';
import { groupTanks, groupLabel } from '../ux/tankGroups';
import { getSuppliers } from '../services/api';
import { fuelSuppliers } from '../ux/supplierRules';
import { S } from './fuelStyles';
import { businessToday } from '../utils/businessDate';

const emptyForm = {
  supplier_id: '', tank_id: '', delivery_date: businessToday(),
  litres_ordered: '', litres_delivered: '', dip_before: '', dip_after: '',
  cost_per_litre: '', invoice_number: '', notes: ''
};

export default function FuelDeliveries() {
  const [rows, setRows] = useState([]);
  const [tanks, setTanks] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [grades, setGrades] = useState([]);
  const [form, setForm] = useState(null);
  const [err, setErr] = useState('');
  const [dialog, ui] = useDialog();
  // 2026-12-18 Phase 2 — HQ POs sitting waiting for this branch to receive.
  const [pending, setPending] = useState([]);
  const [receive, setReceive] = useState(null);   // { po_item, tank_id, dip_before, dip_after, invoice_number, notes }
  const [recMsg, setRecMsg] = useState('');
  const today = businessToday();
  // Date + grade filters above the list. Defaults match the Fuel Bin Card —
  // first-of-month → today, all grades.
  const firstOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().split('T')[0];
  const [fromDate, setFromDate] = useState(firstOfMonth);
  const [toDate,   setToDate]   = useState(today);
  const [gradeFilter, setGradeFilter] = useState('all');

  const load = async () => {
    try {
      const [d, t, s] = await Promise.all([getFuelDeliveries(), getTanks(), getSuppliers()]);
      setRows(d.data || []); setTanks(t.data || []); setSuppliers(fuelSuppliers(s.data)); /* fuel suppliers only (2026-11-28) */
    } catch (e) {}
    // the grades' average cost, for the cost-per-litre suggestion (extra, never required)
    getFuelGrades().then((g) => setGrades(g.data || [])).catch(() => {});
    // Phase 2 — pending fuel POs awaiting receive at this branch.
    getFuelDeliveriesPending().then((p) => setPending(p.data?.items || [])).catch(() => setPending([]));
  };

  // Receive a pending PO fuel line — asks for tank + dips + invoice, then
  // submits; actual litres = dip_after − dip_before. Auto CN on short.
  const openReceive = (po) => {
    // 2026-12-24 — pre-pick a tank whose grade matches the PO's fuel
    // (e.g. DIESEL PO → first active DIESEL tank). Falls back to blank
    // when nothing matches so the user picks explicitly.
    const poGrade = String(po.product_name || '').trim().toLowerCase();
    const t = tanks.find((x) =>
      String(x.status || '').toLowerCase() === 'active'
      && poGrade && String(x.grade_name || '').trim().toLowerCase() === poGrade);
    setReceive({
      po_item: po,
      tank_id: t ? String(t.id) : '',
      dip_before: '',
      dip_after: '',
      invoice_number: po.invoice_number || '',
      notes: '',
    });
    setRecMsg('');
  };
  const submitReceive = async (e) => {
    e.preventDefault(); setRecMsg('');
    if (!receive.tank_id) { setRecMsg('Pick the tank the fuel went into.'); return; }
    const dipB = Number(receive.dip_before), dipA = Number(receive.dip_after);
    if (!Number.isFinite(dipB) || !Number.isFinite(dipA) || dipA <= dipB) {
      setRecMsg('Enter a valid dip before and dip after — dip after must be bigger.'); return;
    }
    try {
      const r = await receiveFuelDelivery({
        hq_purchase_item_id: receive.po_item.hq_purchase_item_id,
        tank_id: Number(receive.tank_id),
        dip_before: dipB,
        dip_after: dipA,
        invoice_number: receive.invoice_number || '',
        notes: receive.notes || '',
      });
      setReceive(null);
      await load();
      const v = r.data?.variance_litres || 0;
      const note = r.data?.auto_note;
      const msg = Math.abs(v) < 0.001
        ? `Delivery ${r.data?.delivery?.delivery_number} saved — exactly ${r.data?.actual_litres} L as ordered.`
        : v < 0
          ? `Delivery ${r.data?.delivery?.delivery_number} saved — short ${Math.abs(v)} L.${note ? ` Credit Note ${note.number} raised on the supplier for K${note.amount}.` : ''}`
          : `Delivery ${r.data?.delivery?.delivery_number} saved — over ${v} L. Recorded; raise a debit note on the supplier if the surplus is yours to keep.`;
      await ui.alert({ title: 'Fuel received', text: msg });
    } catch (ex) { setRecMsg(ex.response?.data?.error || 'Save failed'); }
  };
  useEffect(() => {
    load();
    // 2026-12-24 — poll every 15 s like /stock/incoming so the page picks
    // up a new HQ PO (fuel line → Pending from HQ strip) or a Confirmed
    // GRN flip without the user mashing refresh.
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, []);

  const save = async (e) => {
    e.preventDefault(); setErr('');
    // 2026-12-09 — every delivery is owed to someone: the supplier is required.
    if (!form.supplier_id) { setErr('Pick the supplier who delivered this fuel.'); return; }
    if (!(Number(form.litres_delivered) > 0)) { setErr('Enter the litres delivered.'); return; }
    if (!(Number(form.cost_per_litre) > 0)) { setErr('Enter the cost per litre (pick a suggestion under the box, or type the invoice price).'); return; }
    try {
      const { cost_auto, ...body } = form;
      await createFuelDelivery({
        ...body,
        supplier_id: form.supplier_id || null,
      });
      setForm(null); await load();
    } catch (ex) { setErr(ex.response?.data?.error || 'Save failed'); }
  };


  const total = form ? (Number(form.litres_delivered || 0) * Number(form.cost_per_litre || 0)) : 0;
  // Filtered rows feed both the summary tiles and the list, so the two always
  // agree — pick June and the counters move to June with it.
  const filteredRows = useMemo(() => rows.filter((r) => {
    const d = String(r.delivery_date || '').slice(0, 10);
    if (fromDate && d < fromDate) return false;
    if (toDate   && d > toDate)   return false;
    if (gradeFilter !== 'all' && String(r.grade_name || '').toLowerCase() !== gradeFilter.toLowerCase()) return false;
    return true;
  }), [rows, fromDate, toDate, gradeFilter]);
  const monthLitres = filteredRows.reduce((a, r) => a + Number(r.litres_delivered || 0), 0);
  const monthCost   = filteredRows.reduce((a, r) => a + Number(r.total_cost || 0), 0);
  const checked     = filteredRows.map(deliveryCheck).filter((c) => c.band);
  const formTank = form ? tanks.find((t) => String(t.id) === String(form.tank_id)) : null;
  const fit = formTank ? fitCheck(formTank.capacity_litres, formTank.current_volume, form.litres_delivered) : null;
  const formCheck = form ? deliveryCheck(form) : null;
  // 2026-12-09 — cost per litre: what this grade cost before (last delivery
  // from this supplier, the last delivery at all, the grade's average cost).
  const suggestions = useMemo(() => (form && formTank ? costSuggestions({ tank: formTank, supplierId: form.supplier_id, deliveries: rows, grades, suppliers }) : []),
    [form, formTank, rows, grades, suppliers]);
  // Pick the tank (or supplier) and the best suggestion is filled in, unless
  // a price was typed by hand.
  const pickTankOrSupplier = (patch) => {
    const next = { ...form, ...patch };
    const tank = tanks.find((t) => String(t.id) === String(next.tank_id));
    const sug = tank ? costSuggestions({ tank, supplierId: next.supplier_id, deliveries: rows, grades, suppliers }) : [];
    if (sug.length && (!form.cost_per_litre || form.cost_auto)) { next.cost_per_litre = String(sug[0].value); next.cost_auto = true; }
    setForm(next);
  };

  return (
    <div style={S.page} className="k-page">
      <PageHero icon={<FiDownloadCloud />} title="Fuel Deliveries" date={today}
        subtitle="Tanker deliveries into the tanks — checked against the order and the dips"
        actions={<>
          <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)}
            className="k-fc-hero-date" aria-label="From date" />
          <input type="date" value={toDate} onChange={e => setToDate(e.target.value)}
            className="k-fc-hero-date" aria-label="To date" />
          <select value={gradeFilter} onChange={e => setGradeFilter(e.target.value)}
            className="k-fc-hero-date" aria-label="Fuel grade">
            <option value="all">All grades</option>
            {grades.map(g => <option key={g.id} value={g.name}>{g.name}</option>)}
          </select>
        </>} />

      {pending.length > 0 && (
        <div className="k-panel" style={{ marginBottom: 16, borderLeft: '4px solid #0e7490', background: '#f0f9ff' }}>
          <div className="k-panel-row" style={{ marginBottom: 8 }}>
            <span className="k-panel-title" style={{ color: '#0e7490' }}>
              Pending from HQ · {pending.length} fuel order{pending.length === 1 ? '' : 's'} awaiting receive
            </span>
            <span className="k-muted" style={{ fontSize: 12 }}>Pick the tank + dip before/after to record the actual litres</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 10, marginTop: 10 }}>
            {pending.map((po) => (
              <article key={po.hq_purchase_item_id}
                style={{ background: '#fff', border: '1px solid #bae6fd', borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong style={{ fontSize: 14 }}>{po.product_name}</strong>
                  <span style={{ fontSize: 11, color: '#64748b' }}>PO {po.purchase_number}</span>
                </div>
                <div style={{ fontSize: 12, color: '#475569' }}>
                  {po.supplier_name || 'No supplier'} · {fmtDay(po.purchase_date)}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                  <div>
                    <div style={{ fontSize: 11, color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.4 }}>Ordered</div>
                    <div className="k-fc-num" style={{ fontSize: 18, fontWeight: 800 }}>{fmtL(po.ordered_litres)}</div>
                    <div style={{ fontSize: 11, color: '#64748b' }}>@ K{Number(po.cost_price || 0).toFixed(4)}/L</div>
                  </div>
                  <button type="button" onClick={() => openReceive(po)}
                    style={{ ...S.btnPrimary, background: '#0e7490', padding: '8px 14px' }}>
                    <FiDownloadCloud /> Receive
                  </button>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      {filteredRows.length > 0 && (
        <div className="k-dl-summary" aria-label="In range">
          <div><span>In range</span><strong className="k-fc-num">{filteredRows.length}</strong><em>deliver{filteredRows.length === 1 ? 'y' : 'ies'}</em></div>
          <div><span>Litres in</span><strong className="k-fc-num">{fmtL(monthLitres)}</strong></div>
          <div><span>Cost</span><strong className="k-fc-num">{fmtK(monthCost)}</strong></div>
          <div><span>Checked against dips</span><strong className="k-fc-num">{checked.length} of {filteredRows.length}</strong>
            <em>{checked.filter((c) => c.band.level !== 'ok').length} outside 0.5%</em></div>
        </div>
      )}

      {rows.length === 0 ? (
        <div style={{ ...S.card, padding: 0 }}>
          <EmptyState art={<TankerArt width={150} moving />} title="No deliveries yet"
            text="Deliveries start from an HQ purchase order — once HQ raises one for this branch, it shows up above in Pending from HQ. Click Receive to record the dip before and after." />
        </div>
      ) : filteredRows.length === 0 ? (
        <div style={{ ...S.card, padding: 0 }}>
          <EmptyState art={<TankerArt width={150} />} title="No deliveries in this range"
            text="Widen the date range or pick a different grade." />
        </div>
      ) : (
        <ol className="k-dl-list">
          {filteredRows.map((r) => {
            const c = deliveryCheck(r);
            const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(r.delivery_date || '')) || [];
            const mon = d[2] ? new Date(Date.UTC(+d[1], +d[2] - 1, 1)).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }) : '';
            return (
              <li key={r.id} className="k-dl-item">
                <div className="k-dl-when" aria-hidden="true"><b>{d[3] ? +d[3] : '—'}</b><span>{mon}</span></div>
                <article className="k-dl-card" aria-label={`Delivery ${r.delivery_number}, ${fmtDay(r.delivery_date)}, ${fmtL(r.litres_delivered)} into ${r.tank_code}`}>
                  <header className="k-dl-head">
                    <div>
                      <div className="k-dl-num">{r.delivery_number}<span> · {fmtDay(r.delivery_date)} · {daysAgo(r.delivery_date, today)}</span></div>
                      <div className="k-dl-meta">
                        <span className="k-dl-tank"><i style={{ background: r.grade_color || '#64748b' }} aria-hidden="true" />{r.tank_code} · {r.grade_name || '—'}</span>
                        <span>{r.supplier_name || 'No supplier'}</span>
                        {/* PO (always when we have it), GRN (once HQ confirms), supplier invoice from the
                            HQ GRN (preferred), else what the user typed on Receive. */}
                        {r.po_number && (
                          <span style={{ background: '#e0f2fe', color: '#075985', padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700 }}>
                            PO {r.po_number}
                          </span>
                        )}
                        {r.grn_number && (
                          <span style={{ background: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700 }}>
                            GRN {r.grn_number}
                          </span>
                        )}
                        {(r.supplier_invoice_number || r.invoice_number) && (
                          <span>Invoice {r.supplier_invoice_number || r.invoice_number}</span>
                        )}
                        {(() => {
                          const ord = Number(r.litres_ordered || 0);
                          const del = Number(r.litres_delivered || 0);
                          if (!ord) return null;
                          const v = Number((del - ord).toFixed(3));
                          if (Math.abs(v) < 0.5) return null;
                          const over = v > 0;
                          return (
                            <span style={{
                              background: over ? '#fef9c3' : '#fee2e2',
                              color: over ? '#854d0e' : '#b91c1c',
                              padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700,
                            }}>
                              Variance {over ? '+' : ''}{v} L
                            </span>
                          );
                        })()}
                        {String(r.status || 'Confirmed').toLowerCase() === 'pending'
                          ? <span style={{ background: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700 }}>Pending HQ GRN</span>
                          : <span style={{ background: '#dcfce7', color: '#166534', padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 700 }}>Confirmed</span>}
                      </div>
                    </div>
                  </header>
                  <div className="k-dl-body">
                    <div className="k-dl-main">
                      <TankerArt width={86} color={r.grade_color || '#0e7490'} />
                      <div>
                        <div className="k-dl-litres k-fc-num">{fmtL(r.litres_delivered)}</div>
                        <div className="k-dl-cost k-fc-num">K{Number(r.cost_per_litre || 0).toLocaleString('en-ZM', { minimumFractionDigits: 4, maximumFractionDigits: 4 })} /L · <b>{fmtK(r.total_cost)}</b></div>
                      </div>
                    </div>
                    <dl className="k-dl-check">
                      <div><dt>Ordered</dt><dd className="k-fc-num">{c.ordered == null ? '—' : fmtL(c.ordered)}</dd>
                        {c.vsOrdered != null && c.vsOrdered !== 0 && <span className="k-dl-diff">{fmtSignedL(c.vsOrdered)} vs order</span>}</div>
                      <div><dt>Invoice</dt><dd className="k-fc-num">{fmtL(c.delivered)}</dd><span className="k-dl-diff">delivered</span></div>
                      <div><dt>Dips show</dt><dd className="k-fc-num">{c.dipped == null ? '—' : fmtL(c.dipped)}</dd>
                        {c.vsDipped != null && <span className="k-dl-diff">{fmtSignedL(c.vsDipped)} vs invoice</span>}
                        {c.band ? <span className={`k-fc-band k-fc-band-${c.band.level}`}>{c.band.level === 'ok' ? <FiCheckCircle aria-hidden="true" /> : <FiAlertTriangle aria-hidden="true" />}{c.band.label}</span>
                          : <span className="k-dl-diff">no dip before/after</span>}
                      </div>
                    </dl>
                  </div>
                  {r.notes && <p className="k-dl-notes">{r.notes}</p>}
                </article>
              </li>
            );
          })}
        </ol>
      )}

      {form && (
        <div style={S.backdrop} className="k-modal-backdrop" onClick={() => setForm(null)}>
          <div style={{ ...S.modal, width: 'min(920px, 96vw)' }} className="k-modal" role="dialog" aria-modal="true" aria-label="New Fuel Delivery" onClick={e => e.stopPropagation()}>
            <div style={S.modalHeader}><h3 style={{ margin: 0 }}>New Fuel Delivery</h3><button onClick={() => setForm(null)} style={S.iconBtn} aria-label="Close"><FiX /></button></div>
            <form onSubmit={save}>
              {err && <div style={S.errBox}>{err}</div>}
              <div className="k-dl-form">
              <div style={S.formGrid} className="k-form-grid">
                <label style={S.lbl}>Date *<input type="date" value={form.delivery_date} onChange={e => setForm({ ...form, delivery_date: e.target.value })} required style={S.input} /></label>
                <label style={S.lbl}>Supplier *
                  <select value={form.supplier_id} onChange={e => pickTankOrSupplier({ supplier_id: e.target.value })} required style={S.input}>
                    <option value="">-- select --</option>
                    {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
                <label style={S.lbl}>Tank *
                  <select value={form.tank_id} onChange={e => pickTankOrSupplier({ tank_id: e.target.value })} required style={S.input}>
                    <option value="">-- select --</option>
                    {tanks.map(t => <option key={t.id} value={t.id}>{t.code} - {t.grade_name}</option>)}
                  </select>
                </label>
                <label style={S.lbl}>Invoice #<input value={form.invoice_number} onChange={e => setForm({ ...form, invoice_number: e.target.value })} style={S.input} /></label>
                <label style={S.lbl}>Litres Ordered<NumberField value={form.litres_ordered} onChange={v => setForm({ ...form, litres_ordered: v })} style={S.input} suffix="L" /></label>
                <label style={S.lbl}>Litres Delivered *<NumberField value={form.litres_delivered} onChange={v => setForm({ ...form, litres_delivered: v })} required style={S.input} suffix="L" /></label>
                <label style={S.lbl}>Dip Before<NumberField value={form.dip_before} onChange={v => setForm({ ...form, dip_before: v })} style={S.input} suffix="L" /></label>
                <label style={S.lbl}>Dip After<NumberField value={form.dip_after} onChange={v => setForm({ ...form, dip_after: v })} style={S.input} suffix="L" /></label>
                <div style={S.lbl}>
                  <label htmlFor="dl-cpl">Cost per litre *</label>
                  <NumberField id="dl-cpl" decimals={4} value={form.cost_per_litre} onChange={v => setForm({ ...form, cost_per_litre: v, cost_auto: false })} required style={S.input} prefix="K" suffix="/L" />
                  {suggestions.length > 0 && (
                    <div className="k-dl-sugg" role="group" aria-label="Suggested cost per litre">
                      {suggestions.map((g) => (
                        <button type="button" key={g.key} className={Number(form.cost_per_litre) === g.value ? 'on' : ''}
                          onClick={() => setForm({ ...form, cost_per_litre: String(g.value), cost_auto: false })}
                          title={g.hint}>
                          <span>{g.label}</span> <b className="k-fc-num">K{g.value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</b>
                        </button>
                      ))}
                    </div>
                  )}
                  {formTank && suggestions.length === 0 && <small style={{ color: '#64748b', fontWeight: 500 }}>No earlier price for {formTank.grade_name || 'this grade'}: type the price on the invoice.</small>}
                </div>
                <label style={S.lbl}>Total<span className="k-numf"><span className="k-numf-pre" aria-hidden="true">K</span><input value={fmtK(total).replace(/^K/, '')} readOnly style={{ ...S.input, paddingLeft: 29, background: '#f1f5f9', fontWeight: 800 }} /></span></label>
                <label style={{ ...S.lbl, gridColumn: '1 / -1' }}>Notes<input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} style={S.input} /></label>
              </div>
              <aside className="k-dl-preview" aria-live="polite">
                <h4>Will it fit?</h4>
                {!formTank ? <p className="k-muted">Pick the tank to see it fill.</p> : (
                  <>
                    <Tank3D width={120} showLabel={false} tank={{
                      code: formTank.code, grade: formTank.grade_name, color: formTank.grade_color || '#0e7490',
                      capacity: Number(formTank.capacity_litres) || 0, volume: Math.min(fit.after, Number(formTank.capacity_litres) || fit.after),
                      low_level: formTank.low_stock_litres == null ? null : Number(formTank.low_stock_litres),
                    }} />
                    <dl className="k-dl-fit">
                      <div><dt>In the tank now</dt><dd className="k-fc-num">{fmtL(formTank.current_volume)}</dd></div>
                      <div><dt>Space left</dt><dd className="k-fc-num">{fmtL(fit.space)}</dd></div>
                      <div><dt>After this delivery</dt><dd className="k-fc-num">{fmtL(fit.after)} <span>of {fmtL(formTank.capacity_litres)}</span></dd></div>
                    </dl>
                    {fit.fits
                      ? (Number(form.litres_delivered) > 0 && <div className="k-dl-ok"><FiCheckCircle aria-hidden="true" /> Fits, with {fmtL(fit.space - Number(form.litres_delivered || 0))} to spare</div>)
                      : <div className="k-dl-over" role="alert"><FiAlertTriangle aria-hidden="true" /> Won't fit: {fmtL(fit.over)} more than the space left. Check the litres and the tank.</div>}
                  </>
                )}
                {formCheck && formCheck.dipped != null && Number(form.litres_delivered) > 0 && (
                  <div className="k-dl-live">
                    Dips show <b className="k-fc-num">{fmtL(formCheck.dipped)}</b> went in — <b className="k-fc-num">{fmtSignedL(formCheck.vsDipped)}</b> vs the invoice
                    {formCheck.band && <span className={`k-fc-band k-fc-band-${formCheck.band.level}`}>{formCheck.band.label}</span>}
                  </div>
                )}
              </aside>
              </div>
              <div style={S.modalFooter}>
                <button type="button" onClick={() => setForm(null)} style={S.btnSecondary}>Cancel</button>
                <button type="submit" style={S.btnPrimary}>Save Delivery</button>
              </div>
            </form>
          </div>
        </div>
      )}
      {receive && (() => {
        const po = receive.po_item;
        const dipB = Number(receive.dip_before);
        const dipA = Number(receive.dip_after);
        const actual = Number.isFinite(dipA - dipB) && dipA > dipB ? Number((dipA - dipB).toFixed(3)) : 0;
        const variance = actual ? Number((actual - Number(po.ordered_litres || 0)).toFixed(3)) : 0;
        const varianceK = variance ? Number((variance * Number(po.cost_price || 0)).toFixed(2)) : 0;
        const vcol = Math.abs(variance) < 0.5 ? '#0f172a' : (variance < 0 ? '#b91c1c' : '#15803d');
        return (
          <div style={S.backdrop} className="k-modal-backdrop" onClick={() => setReceive(null)}>
            <div style={{ ...S.modal, width: 'min(560px, 96vw)' }} className="k-modal" role="dialog" aria-modal="true" aria-label="Receive fuel delivery" onClick={(e) => e.stopPropagation()}>
              <div style={S.modalHeader}>
                <h3 style={{ margin: 0 }}>Receive fuel delivery</h3>
                <button onClick={() => setReceive(null)} style={S.iconBtn} aria-label="Close"><FiX /></button>
              </div>
              <form onSubmit={submitReceive}>
                <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ padding: 10, background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: 8, fontSize: 13 }}>
                    <div><strong>{po.product_name}</strong> · PO {po.purchase_number}</div>
                    <div style={{ color: '#475569', fontSize: 12, marginTop: 2 }}>
                      {po.supplier_name || 'No supplier'} · ordered {fmtL(po.ordered_litres)} @ K{Number(po.cost_price || 0).toFixed(4)}/L
                    </div>
                  </div>
                  <label style={S.lbl}>Tank *
                    <select value={receive.tank_id} onChange={(e) => setReceive({ ...receive, tank_id: e.target.value })} required style={S.input}>
                      <option value="">— pick the tank —</option>
                      {/* 2026-12-24 — only tanks whose grade matches the PO's
                          fuel (e.g. a DIESEL PO shows only DIESEL tanks); the
                          backend enforces the same rule. Grouped picker —
                          plumbed tanks share fluid so a delivery is one
                          reading across the group (e.g. "A · T1+T4"). */}
                      {(() => {
                        const poGrade = String(po.product_name || '').trim().toLowerCase();
                        const matches = tanks.filter((t) =>
                          String(t.status || '').toLowerCase() === 'active'
                          && poGrade && String(t.grade_name || '').trim().toLowerCase() === poGrade);
                        return groupTanks(matches).map((item) => {
                          if (item.kind === 'single') {
                            const t = item.tank;
                            return (
                              <option key={`t${t.id}`} value={t.id}>
                                {t.code}{t.name ? ` · ${t.name}` : ''}{t.grade_name ? ` (${t.grade_name})` : ''}
                              </option>
                            );
                          }
                          const first = item.tanks[0];
                          const label = groupLabel(item);
                          const grade = item.tanks.find((t) => t.grade_name)?.grade_name;
                          return (
                            <option key={`g${item.code}`} value={first.id}>
                              {item.code} · {label}{grade ? ` (${grade})` : ''}
                            </option>
                          );
                        });
                      })()}
                    </select>
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <label style={S.lbl}>Dip before (L) *
                      <NumberField value={receive.dip_before} onChange={(v) => setReceive({ ...receive, dip_before: v })} placeholder="0.00" style={S.input} suffix="L" />
                    </label>
                    <label style={S.lbl}>Dip after (L) *
                      <NumberField value={receive.dip_after} onChange={(v) => setReceive({ ...receive, dip_after: v })} placeholder="0.00" style={S.input} suffix="L" />
                    </label>
                  </div>
                  <div style={{ padding: 10, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 13, display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 11, color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.4 }}>Actual litres</div>
                      <div className="k-fc-num" style={{ fontSize: 18, fontWeight: 800 }}>{actual ? fmtL(actual) : '—'}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.4 }}>Variance</div>
                      <div className="k-fc-num" style={{ fontSize: 18, fontWeight: 800, color: vcol }}>
                        {actual ? `${variance > 0 ? '+' : ''}${fmtL(variance)}` : '—'}
                      </div>
                      {actual && Math.abs(variance) >= 0.5 && (
                        <div style={{ fontSize: 11, color: vcol }}>
                          {variance < 0
                            ? `short → auto CN K${Math.abs(varianceK)}`
                            : `over → raise DN K${Math.abs(varianceK)} if kept`}
                        </div>
                      )}
                    </div>
                  </div>
                  <label style={S.lbl}>Invoice number
                    <input type="text" value={receive.invoice_number} onChange={(e) => setReceive({ ...receive, invoice_number: e.target.value })} placeholder="supplier invoice #" style={S.input} />
                  </label>
                  <label style={S.lbl}>Notes
                    <input type="text" value={receive.notes} onChange={(e) => setReceive({ ...receive, notes: e.target.value })} placeholder="optional" style={S.input} />
                  </label>
                  {recMsg && <div style={S.errBox}>{recMsg}</div>}
                </div>
                <div style={S.modalFooter}>
                  <button type="button" onClick={() => setReceive(null)} style={S.btnSecondary}>Cancel</button>
                  <button type="submit" style={{ ...S.btnPrimary, background: '#0e7490' }}>Save Delivery</button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}
      {dialog}
    </div>
  );
}
