// HR & Payroll (decision 2026-12-07). Needs the HR permission (Administrators
// have it; others only if granted in Users). Tabs: Payroll, Staff, Advances &
// loans, Leave. Payroll arithmetic is on the server (services/hrPayroll.js):
// shortages from cash reports and fuel shifts come off pay automatically, a
// manager can waive them with a reason, advances come back in instalments,
// and pay is approved per person (or all at once): approving freezes that
// person's month and pays the net through the Cash Book as a payment voucher
// (category Salaries). Advances leave the Cash Book when they are given.
//
// 2026-12-28 — at a branch (pay.book === 'branch') this page prepares: HR marks
// attendance, checks the payroll sheet and sends the month to HQ. HQ approves
// and pays (pages/HqPayroll.js, the same menu at HQ); the branch then sees that it is approved. An
// advance is a request until HQ approves it. HQ's own staff are paid as before.
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { FiUsers, FiPrinter, FiPlus, FiX, FiCheckCircle, FiRotateCcw, FiTrash2, FiEdit2, FiShield, FiBookOpen, FiEye, FiSend, FiUserX, FiArrowLeft, FiDollarSign } from 'react-icons/fi';
import { useNavigate } from 'react-router-dom';
import {
  hrStaff, hrAddStaff, hrUpdateStaff, hrPayroll, hrReopen, hrApprove, hrUndoApproval, hrAddAdjustment, hrDeleteAdjustment,
  hrWaive, hrDeleteWaiver, hrAdvances, hrAddAdvance, hrDeleteAdvance, hrLeave, hrAddLeave, hrDeleteLeave,
  hrUsersAvailable, hrRemittances, hrRemit, hrUndoRemit,
  hrUploadStaffPhoto, hrDeleteStaffPhoto, hrBanks,
  hrAddShortagePlan, hrDeleteShortagePlan, hrShortages,
  hrSubmitPayroll, hrWithdrawPayroll, hrAttendance, hrMarkAttendance,
} from '../services/api';
import { useAuth } from '../context/AuthContext';
import { PageHero, useDialog } from '../ux/ForecourtKit';
import Portal from '../utils/Portal';
import printHtml from '../utils/printHtml';
import { businessToday } from '../utils/businessDate';
import { periodLabel, shiftPeriod, kwacha, payslipsHtml, batchTotals, bankListHtml, fullPayrollHtml, payrollState, suggestAbsence, missingDetails, additionBody, daysAway } from '../ux/hrModel';
import PrintPreview from '../components/hr/PrintPreview';
import PayrollTable, { PayrollTotals } from '../components/hr/PayrollTable';
import Attendance from '../components/hr/Attendance';
import { Additions, newAddition } from '../components/hr/PayWorking';
import PayProgress from '../components/hr/PayProgress';
import PayBack from '../components/hr/PayBack';
import StaffDetails from '../components/hr/StaffDetails';

const errText = (e, fallback) => e?.response?.data?.error || fallback;

// Live preview mirrors backend normalisation (routes/hr.js). Return shape:
//   { ok: true,  preview: '+260…' }   normalised form to show
//   { ok: null,  preview: '' }        still typing — don't show an error yet
//   { ok: false, preview: 'reason' }  clearly invalid — show the reason
function checkPhone(raw) {
  if (!raw) return { ok: null, preview: '' };
  const clean = String(raw).replace(/[\s\-.()]/g, '');
  if (/^\+260\d{9}$/.test(clean)) return { ok: true, preview: `Saves as ${clean}` };
  if (/^260\d{9}$/.test(clean)) return { ok: true, preview: `Saves as +${clean}` };
  if (/^0\d{9}$/.test(clean)) return { ok: true, preview: `Saves as +260${clean.slice(1)}` };
  if (/^\d{9}$/.test(clean)) return { ok: true, preview: `Saves as +260${clean}` };
  if (/[^0-9+]/.test(clean)) return { ok: false, preview: 'Only digits (and a leading +).' };
  if (clean.length < 9) return { ok: null, preview: '' };
  return { ok: false, preview: 'Use 0971234567 or +260971234567.' };
}
function checkNrc(raw) {
  if (!raw) return { ok: null, preview: '' };
  const digits = String(raw).replace(/[\s\-/]/g, '');
  if (/^\d{9}$/.test(digits)) return { ok: true, preview: `Saves as ${digits.slice(0, 6)}/${digits.slice(6, 8)}/${digits.slice(8, 9)}` };
  if (/[^0-9]/.test(digits)) return { ok: false, preview: 'Only digits and / allowed.' };
  if (digits.length < 9) return { ok: null, preview: '' };
  return { ok: false, preview: 'NRC must be exactly 9 digits.' };
}

// The digits the input shows beside the +26 chip. The chip IS +26, so the
// stored value is always "+26" + whatever the user typed. We return exactly
// what follows +26 — no re-derivation, no silent padding, so deletes don't
// grow phantom zeros.
function phoneSuffix(stored) {
  const s = String(stored || '');
  if (s.startsWith('+26')) return s.slice(3).replace(/\D/g, '').slice(0, 10);
  // Legacy rows without the +26 prefix: surface digits in local form so the
  // user sees them, but never invent a leading 0.
  const clean = s.replace(/\D/g, '');
  if (clean.startsWith('260')) return clean.slice(2, 12);       // 260971234567 → 0971234567
  if (clean.length === 9) return `0${clean}`;                   // 971234567 → 0971234567
  return clean.slice(0, 10);
}
// Keystroke sanitizer for the Zambia phone input: digits only, must start
// with 0, caps at 10 digits. Anything typed before a leading 0 is dropped.
function sanitizePhoneDigits(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  const i = digits.indexOf('0');
  if (i < 0) return '';
  return digits.slice(i).slice(0, 10);
}
// Live check: valid only when empty OR exactly 10 digits starting with 0.
// The message rejects partial / wrong-prefix input as the user types.
function phoneError(digits) {
  if (!digits) return '';
  if (digits[0] !== '0') return 'Phone must start with 0 (e.g. 0971234567).';
  if (digits.length < 10) return `${10 - digits.length} more digit${10 - digits.length === 1 ? '' : 's'} to go.`;
  return '';
}
// Insert NRC slashes while typing: "12345678" → "123456/78", "123456781" →
// "123456/78/1". Caps at 9 digits so further keystrokes don't register.
function formatNrcLive(raw) {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 9);
  if (digits.length <= 6) return digits;
  if (digits.length <= 8) return `${digits.slice(0, 6)}/${digits.slice(6)}`;
  return `${digits.slice(0, 6)}/${digits.slice(6, 8)}/${digits.slice(8)}`;
}

// Months between two YYYY-MM strings (b − a). shiftYm('2026-01', 3) = '2026-04'.
function shiftYm(ym, delta) {
  const [y, m] = String(ym).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// Each time money was paid back in cash, with its receipt.
const Receipts = ({ list }) => (list || []).map((p, i) => <div key={`${p.cr_number}-${i}`} className="k-hr-inline k-hr-back">Paid back {kwacha(p.amount)} on {p.date} ({p.cr_number})</div>);

// What is left of a shortage after waivers and cash paid back.
const owes = (x) => Math.round(((Number(x.amount) || 0) - (Number(x.waived) || 0) - (Number(x.paid) || 0)) * 100) / 100;

// Read a File into an Image for the cropper.
async function readImage(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('Could not read the image.'));
    r.readAsDataURL(file);
  });
  return new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('That file is not an image.'));
    i.src = dataUrl;
  });
}

// Strict combobox: shows up to 7 banks at a time with a scroll, filters live
// as you type, but refuses to save a name that isn't on the list. Blurring
// with a non-match reverts to the last valid value (empty is valid).
function BankPicker({ value, onChange, banks }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(null);     // null = showing the committed value
  const [hover, setHover] = useState(0);
  const boxRef = useRef(null);
  const shown = typed !== null ? typed : (value || '');
  const q = shown.toLowerCase();
  const list = !q ? banks : banks.filter((b) => b.toLowerCase().includes(q));

  const commit = (bank) => { onChange(bank); setTyped(null); setOpen(false); };

  const onBlur = () => {
    // Give an item's mousedown a chance to fire first.
    setTimeout(() => {
      if (typed === null) { setOpen(false); return; }
      const exact = banks.find((b) => b.toLowerCase() === typed.toLowerCase());
      if (exact) onChange(exact);
      else if (typed === '') onChange('');
      // else: non-match, revert by discarding typed state
      setTyped(null);
      setOpen(false);
    }, 150);
  };

  const onKey = (e) => {
    if (!open) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setHover((h) => Math.min(list.length - 1, h + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHover((h) => Math.max(0, h - 1)); }
    else if (e.key === 'Enter' && list[hover]) { e.preventDefault(); commit(list[hover]); }
    else if (e.key === 'Escape') { setTyped(null); setOpen(false); }
  };

  return (
    <div style={{ position: 'relative' }} ref={boxRef}>
      <input type="text" value={shown} autoComplete="off" placeholder="Type or pick…"
        onFocus={() => { setOpen(true); setHover(0); }}
        onBlur={onBlur}
        onChange={(e) => { setTyped(e.target.value); setOpen(true); setHover(0); }}
        onKeyDown={onKey}
        style={{ width: '100%' }} />
      {open && list.length > 0 && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: '#fff',
          border: '1px solid #cbd5e1', borderTop: 'none', borderRadius: '0 0 6px 6px',
          maxHeight: 7 * 34, overflowY: 'auto', zIndex: 20, boxShadow: '0 8px 24px rgba(15, 23, 42, 0.12)' }}>
          {list.map((b, i) => (
            <div key={b} role="option" aria-selected={i === hover}
              onMouseDown={(e) => { e.preventDefault(); commit(b); }}
              onMouseEnter={() => setHover(i)}
              style={{ padding: '7px 10px', cursor: 'pointer', fontSize: 13,
                background: i === hover ? '#f1f5f9' : '#fff', color: '#0f172a' }}>
              {b}
            </div>
          ))}
        </div>
      )}
      {open && list.length === 0 && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: '#fff',
          border: '1px solid #cbd5e1', borderTop: 'none', borderRadius: '0 0 6px 6px',
          zIndex: 20, padding: '7px 10px', fontSize: 12, color: '#64748b' }}>
          No match. Pick a listed bank.
        </div>
      )}
    </div>
  );
}

// Square photo adjuster: drag the picture inside the frame, zoom with the
// slider, then Save. Output is a 512×512 JPEG blob the upload endpoint takes
// like any other file.
function PhotoCropper({ file, saving, onCancel, onSave }) {
  const FRAME = 300;         // viewport size in the modal
  const OUT = 512;           // final uploaded size
  const canvasRef = useRef(null);
  const [img, setImg] = useState(null);
  const [scale, setScale] = useState(1);
  const [minScale, setMinScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    readImage(file).then((i) => {
      if (cancelled) return;
      const fit = FRAME / Math.min(i.naturalWidth, i.naturalHeight);
      setImg(i); setMinScale(fit); setScale(fit);
      setOffset({ x: (FRAME - i.naturalWidth * fit) / 2, y: (FRAME - i.naturalHeight * fit) / 2 });
    }).catch((e) => setErr(e.message));
    return () => { cancelled = true; };
  }, [file]);

  // Keep the image covering the frame so there's no empty border.
  const clamp = useCallback((o, s) => {
    const w = img.naturalWidth * s, h = img.naturalHeight * s;
    return {
      x: Math.min(0, Math.max(FRAME - w, o.x)),
      y: Math.min(0, Math.max(FRAME - h, o.y)),
    };
  }, [img]);

  useEffect(() => {
    if (!img || !canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    ctx.fillStyle = '#f1f5f9'; ctx.fillRect(0, 0, FRAME, FRAME);
    ctx.drawImage(img, offset.x, offset.y, img.naturalWidth * scale, img.naturalHeight * scale);
  }, [img, scale, offset]);

  const startDrag = (clientX, clientY) => setDrag({ x: clientX, y: clientY, ox: offset.x, oy: offset.y });
  const moveDrag = (clientX, clientY) => {
    if (!drag || !img) return;
    setOffset(clamp({ x: drag.ox + (clientX - drag.x), y: drag.oy + (clientY - drag.y) }, scale));
  };
  const endDrag = () => setDrag(null);
  const onWheel = (e) => {
    if (!img) return;
    e.preventDefault();
    const next = Math.max(minScale, Math.min(minScale * 5, scale * (e.deltaY < 0 ? 1.07 : 0.93)));
    setScale(next);
    setOffset((o) => clamp(o, next));
  };

  const confirm = () => {
    if (!img) return;
    const canvas = document.createElement('canvas');
    canvas.width = OUT; canvas.height = OUT;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, OUT, OUT);
    const k = OUT / FRAME;
    ctx.drawImage(img, offset.x * k, offset.y * k, img.naturalWidth * scale * k, img.naturalHeight * scale * k);
    canvas.toBlob((blob) => {
      if (!blob) { setErr('Could not crop the image.'); return; }
      onSave(new File([blob], 'photo.jpg', { type: 'image/jpeg' }));
    }, 'image/jpeg', 0.9);
  };

  return (
    <Modal title="Adjust photo" onClose={onCancel} saving={saving} saveLabel="Save photo" onSave={confirm}>
      {err && <p className="k-hr-error" role="alert">{err}</p>}
      <div style={{ display: 'flex', justifyContent: 'center', margin: '4px 0 10px' }}>
        <canvas ref={canvasRef} width={FRAME} height={FRAME}
          onMouseDown={(e) => startDrag(e.clientX, e.clientY)}
          onMouseMove={(e) => moveDrag(e.clientX, e.clientY)}
          onMouseUp={endDrag} onMouseLeave={endDrag}
          onTouchStart={(e) => startDrag(e.touches[0].clientX, e.touches[0].clientY)}
          onTouchMove={(e) => moveDrag(e.touches[0].clientX, e.touches[0].clientY)}
          onTouchEnd={endDrag}
          onWheel={onWheel}
          style={{ border: '2px solid #cbd5e1', borderRadius: 8, cursor: drag ? 'grabbing' : 'grab',
            background: '#f1f5f9', touchAction: 'none' }} />
      </div>
      <label>
        Zoom
        <input type="range" min={minScale} max={minScale * 5} step={0.01} value={scale}
          onChange={(e) => { const s = Number(e.target.value); setScale(s); setOffset((o) => clamp(o, s)); }}
          style={{ width: '100%' }} />
      </label>
      <p className="k-sup-sub" style={{ margin: '4px 0 0' }}>Drag the picture to position the face inside the square. Scroll or use the slider to zoom. Then save.</p>
    </Modal>
  );
}

function Modal({ title, onClose, children, onSave, saving, saveLabel = 'Save', wide, hideCancel }) {
  return (
    <Portal>
      <div className="k-sup-overlay" role="dialog" aria-modal="true" aria-label={title}>
        <div className="k-sup-modal" style={wide ? { maxWidth: 'min(960px, 95vw)', width: 'min(960px, 95vw)' } : undefined}>
          <header className="k-sup-modal-head"><h3>{title}</h3><button type="button" onClick={onClose} aria-label="Close"><FiX /></button></header>
          <div className="k-sup-modal-body k-hr-form">{children}</div>
          <footer className="k-hr-modal-foot">
            {!hideCancel && <button type="button" className="btn" onClick={onClose}>Cancel</button>}
            <button type="button" className="btn btn-primary" onClick={onSave} disabled={saving}>{saving ? 'Saving…' : saveLabel}</button>
          </footer>
        </div>
      </div>
    </Portal>
  );
}

// onBack / title: opened from HQ's list of branches (pages/HqPayroll.js).
export default function HR({ onBack, title = 'HR & Payroll' }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isAdmin = user?.role === 'Administrator';
  const [dialog, ui] = useDialog();
  const [tab, setTab] = useState('attendance');
  const [period, setPeriod] = useState(businessToday().slice(0, 7));
  const [pay, setPay] = useState(null);
  const [staff, setStaff] = useState([]);
  const [advances, setAdvances] = useState([]);
  const [shortages, setShortages] = useState([]);
  const [leave, setLeave] = useState([]);
  const [modal, setModal] = useState(null);         // { kind, ... }
  const [form, setForm] = useState({});
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [availableUsers, setAvailableUsers] = useState([]);
  const [banks, setBanks] = useState([]);
  const [filling, setFilling] = useState(false);          // the payslip-details table is open
  const [remittances, setRemittances] = useState(null);
  const [photoFile, setPhotoFile] = useState(null);     // picked file waiting for the cropper
  const [photoSaving, setPhotoSaving] = useState(false);
  const [register, setRegister] = useState(null);       // the month's attendance
  const [preview, setPreview] = useState(null);         // { title, html }
  const year = period.slice(0, 4);

  const load = useCallback(async () => {
    try {
      const s = await hrStaff(year);      // first: it adds a staff record for any new login
      const [p, a, l, r, reg, sh] = await Promise.all([hrPayroll(period), hrAdvances(), hrLeave(year), hrRemittances(period).catch(() => ({ data: null })), hrAttendance(period), hrShortages(period)]);
      setShortages(sh.data || []); setPay(p.data); setRegister(reg.data); setStaff(s.data || []); setAdvances(a.data || []); setLeave(l.data || []); setRemittances(r.data || null);
    } catch (e) {
      setPay({ error: errText(e, 'HR could not be loaded.') });
    }
  }, [period, year]);
  useEffect(() => { load(); }, [load]);
  const business = pay?.business_name || 'Kelete';

  // 'final' is a month finalised the old way (before pay was approved per person).
  const final = pay?.status === 'final';
  const unpaid = (pay?.lines || []).filter((l) => !l.paid);
  const unpaidNet = unpaid.reduce((t, l) => t + Math.max(0, Number(l.net) || 0), 0);
  // 2026-12-09 — batch salary payment: tick the people to pay, then pay them
  // together (one Cash Book payment each, from the same place on the same day).
  const [picked, setPicked] = useState([]);
  useEffect(() => { setPicked([]); }, [period]);
  const batch = batchTotals(pay?.lines, picked);
  const togglePick = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const allPicked = unpaid.length > 0 && unpaid.every((l) => picked.includes(l.staff_sync_id));
  const pickAll = () => setPicked(allPicked ? [] : unpaid.map((l) => l.staff_sync_id));
  const printBankList = (lines, paidFrom) => printHtml(bankListHtml(lines, staff, { business, period, paidFrom }));
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const openModal = (kind, initial = {}) => {
    setForm(initial); setError(''); setModal({ kind });
    if (kind === 'staff') {
      hrUsersAvailable(initial.sync_id)
        .then((res) => setAvailableUsers(Array.isArray(res.data) ? res.data : []))
        .catch(() => setAvailableUsers([]));
      // Re-fetch the bank list every time the modal opens — picks up any
      // bank a different user typed on another PC without a refresh click.
      hrBanks()
        .then((res) => setBanks(Array.isArray(res.data) ? res.data : []))
        .catch(() => setBanks([]));
    }
  };
  const save = async (fn, okText) => {
    setSaving(true); setError('');
    try { await fn(); setModal(null); await load(); if (okText) await ui.alert({ title: 'Done', text: okText }); }
    catch (e) { setError(errText(e, 'Could not be saved.')); }
    finally { setSaving(false); }
  };

  // Approve pay: one person (line) or everyone not yet paid (no line).
  // form.batch: the picked people (batch payment); form.line: one person;
  // neither: everyone not yet paid.
  const openApprove = (line, batchLines = null) => openModal('approve', { line, batch: batchLines, paid_from: 'Bank', date: businessToday() });
  const approve = async () => {
    const group = form.batch || (form.line ? null : unpaid);
    const ids = form.line ? [form.line.staff_sync_id] : form.batch ? form.batch.map((l) => l.staff_sync_id) : null;
    const total = (group || []).reduce((t, l) => t + Math.max(0, Number(l.net) || 0), 0);
    const body = { ...(ids ? { staff_sync_ids: ids } : { all: true }), paid_from: form.paid_from, date: form.date };
    const okText = form.line
      ? `${form.line.name}'s pay is approved and ${kwacha(form.line.net)} is recorded in the Cash Book.`
      : `${group.length} ${group.length === 1 ? 'person is' : 'people are'} paid: ${kwacha(total)} from ${form.paid_from}, one payment each in the Cash Book. Use "Bank list" to print the payment list.`;
    setSaving(true); setError('');
    try {
      await hrApprove(period, body);
      setModal(null); await load();
      if (okText) await ui.alert({ title: 'Done', text: okText });
    } catch (e) {
      // 409 from the drawer guard: show a confirm and resend with force.
      if (e?.response?.status === 409 && /force_overdraw/i.test(e.response.data?.error || '')) {
        const msg = e.response.data.error.replace(', or re-send with force_overdraw: true to pay anyway.', '');
        const ok = await ui.confirm({ title: 'Account would be overdrawn', text: `${msg}\n\nPay anyway?`, okLabel: 'Pay anyway' });
        if (!ok) { setSaving(false); return; }
        try {
          await hrApprove(period, { ...body, force_overdraw: true });
          setModal(null); await load();
          if (okText) await ui.alert({ title: 'Done', text: okText });
        } catch (e2) { setError(errText(e2, 'Could not be saved.')); }
      } else {
        setError(errText(e, 'Could not be saved.'));
      }
    } finally { setSaving(false); }
    setPicked([]);
  };
  const undo = async (l) => {
    const ok = await ui.confirm({ title: `Undo ${l.name}'s pay?`, text: `The payment ${l.paid?.pv_number || ''} is cancelled in the Cash Book and ${l.name}'s pay for ${periodLabel(period)} becomes a draft again.`, okLabel: 'Undo approval' });
    if (!ok) return;
    try { await hrUndoApproval(period, l.staff_sync_id); await load(); } catch (e) { await ui.alert({ title: 'Not undone', text: errText(e, 'It could not be undone.') }); }
  };
  const reopen = async () => {
    const ok = await ui.confirm({ title: `Reopen ${periodLabel(period)}?`, text: 'The frozen figures are removed and the month becomes a draft again. Advance repayments taken by this month are undone.', okLabel: 'Reopen' });
    if (!ok) return;
    try { await hrReopen(period); await load(); } catch (e) { await ui.alert({ title: 'Not reopened', text: errText(e, 'The month could not be reopened.') }); }
  };
  const remove = async (what, fn) => {
    if (!(await ui.confirm({ title: `Remove ${what}?`, okLabel: 'Remove' }))) return;
    try { await fn(); await load(); } catch (e) { await ui.alert({ title: 'Not removed', text: errText(e, 'It could not be removed.') }); }
  };
  const viewSlips = (lines) => setPreview({ title: lines.length === 1 ? `Payslip · ${lines[0].name}` : `Payslips · ${periodLabel(period)}`, html: payslipsHtml(lines, { business, period, staff, final: final || (lines.length > 0 && lines.every((l) => l.paid)) }) });
  const viewSheet = () => setPreview({ title: `Payroll · ${periodLabel(period)}`, html: fullPayrollHtml(pay, { business, period, staff, final }) });

  // ── Branch: prepare and send to HQ ────────────────────────────────────────
  const branch = pay?.book === 'branch';
  const state = pay && !pay.error ? payrollState(pay) : null;
  const locked = final || ['waiting', 'accounts', 'approved'].includes(state?.key);
  // While it is with HQ or Accounts, their next step shows here by itself.
  const away = branch && !modal && !preview && ['waiting', 'accounts'].includes(state?.key);
  useEffect(() => {
    if (!away) return undefined;
    const look = () => { if (!document.hidden) load(); };
    const timer = setInterval(look, 20000);
    window.addEventListener('focus', look);
    return () => { clearInterval(timer); window.removeEventListener('focus', look); };
  }, [away, load]);
  const mark = async (date, marks) => {
    setSaving(true);
    try { const r = await hrMarkAttendance({ date, marks }); setRegister(r.data); const [p, s] = await Promise.all([hrPayroll(period), hrStaff(year)]); setPay(p.data); setStaff(s.data || []); }
    catch (e) { await ui.alert({ title: 'Not marked', text: errText(e, 'Attendance could not be saved.') }); }
    finally { setSaving(false); }
  };
  // Days away without pay are settled here, in the same step as sending.
  const send = () => openModal('send', { rows: pay.lines.filter((l) => !l.paid && !(l.absence > 0) && daysAway(l) > 0)
    .map((l) => ({ staff_sync_id: l.staff_sync_id, name: l.name, days: daysAway(l), basic: l.basic, take: true, amount: String(suggestAbsence(l.basic, daysAway(l))) })) });
  const takeBack = async () => {
    if (!(await ui.confirm({ title: 'Take it back from HQ?', text: 'It becomes a draft again so you can change it. Send it again when it is ready.', okLabel: 'Take it back' }))) return;
    try { await hrWithdrawPayroll(period); } catch (e) { await ui.alert({ title: 'Not taken back', text: errText(e, 'It could not be taken back.') }); }
    await load();
  };

  // Everything Add can do for one person. Only what applies is offered.
  const addChoices = (l) => {
    const d = l.details || {}, who = { staff_sync_id: l.staff_sync_id, name: l.name, fromAdd: true }, out = [];
    const waivable = (d.shortages || []).filter((x) => x.deducted > 0), absent = d.attendance?.absent || 0;
    if (!locked && !l.paid) {
      out.push({ kind: 'adjust', label: 'Allowance or deduction', icon: <FiPlus />, form: { ...who, line: l, rows: [newAddition()], existing: [...(d.additions || []), ...(d.other_deductions || []), ...(d.absences || [])] } });
      if (absent > 0 && !(l.absence > 0)) out.push({ kind: 'absence', label: 'Absence', icon: <FiUserX />, form: { ...who, basic: l.basic, days: absent, amount: String(suggestAbsence(l.basic, absent)), note: `${absent} ${absent === 1 ? 'day' : 'days'} absent` } });
      if (waivable.length) out.push({ kind: 'waive', label: 'Waive', icon: <FiShield />, form: { ...who, options: waivable, source_key: waivable[0].source_key, amount: String(waivable[0].deducted), reason: '' } });
    }
    if (!final && ((d.shortages || []).some((x) => x.deducted > 0 || x.paid > 0 || x.plan) || d.shortage_plans?.length > 0 || d.advances?.length > 0 || d.other_deductions?.length > 0)) out.push({ kind: 'payback', label: 'Pay back', icon: <FiDollarSign />, form: who });
    return out;
  };
  const addLine = modal && form.fromAdd ? (pay?.lines || []).find((l) => l.staff_sync_id === form.staff_sync_id) : null;
  const chooser = addLine && addChoices(addLine).length > 1 ? (
    <div className="k-hr-choose" role="group" aria-label="What to add">
      {addChoices(addLine).map((c) => <button key={c.kind} type="button" aria-pressed={modal.kind === c.kind} onClick={() => { if (modal.kind !== c.kind) openModal(c.kind, c.form); }}>{c.icon} {c.label}</button>)}
    </div>) : null;

  const activeStaff = staff.filter((s) => s.status === 'Active');
  const incomplete = activeStaff.filter((s) => missingDetails(s).length).length;
  const tabs = [['attendance', 'Attendance'], ['payroll', 'Payroll'], ['staff', `Staff (${activeStaff.length})`], ['advances', 'Advances & loans'], ['leave', 'Leave']];

  return (
    <div className="page-content k-hr">
      {dialog}
      {onBack && <div className="k-hr-back"><button type="button" className="btn" onClick={onBack}><FiArrowLeft /> All branches</button></div>}
      <PageHero icon={<FiUsers />} title={title} subtitle="Attendance, pay, advances and leave. Only people with the HR permission see this page." />

      <div className="k-sup-chips" role="tablist" aria-label="HR" style={{ marginBottom: 14 }}>
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      {pay?.error && <div className="k-hr-error" role="alert">{pay.error}</div>}

      {/* ── Attendance ──────────────────────────────────────────────────── */}
      {tab === 'attendance' && register && pay && !pay.error && (
        <>
          <div className="k-hr-bar">
            <div className="k-hr-month">
              <button type="button" onClick={() => setPeriod(shiftPeriod(period, -1))} aria-label="Previous month">‹</button>
              <input type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} aria-label="Month" />
              <button type="button" onClick={() => setPeriod(shiftPeriod(period, 1))} aria-label="Next month">›</button>
            </div>
          </div>
          <Attendance data={register} business={business} onMark={mark} saving={saving} />
        </>
      )}

      {/* ── Payroll ─────────────────────────────────────────────────────── */}
      {tab === 'payroll' && pay && !pay.error && (
        <>
          <div className="k-hr-bar">
            <div className="k-hr-month">
              <button type="button" onClick={() => setPeriod(shiftPeriod(period, -1))} aria-label="Previous month">‹</button>
              <input type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} aria-label="Month" />
              <button type="button" onClick={() => setPeriod(shiftPeriod(period, 1))} aria-label="Next month">›</button>
              <span className={`k-hr-badge ${state.key === 'approved' ? 'is-final' : state.key === 'returned' ? 'is-returned' : 'is-draft'}`}>{final ? `Finalised${pay.run?.finalised_by ? ` by ${pay.run.finalised_by}` : ''}` : !branch && pay.status === 'part' ? `${pay.totals.paid_people} of ${pay.lines.length} paid` : state.label}</span>
              {state.by && <span className="k-sup-sub">{state.by}</span>}
            </div>
            <div className="k-hr-actions">
              <button type="button" className="btn" onClick={viewSheet} disabled={!pay.lines.length}><FiEye /> View payroll</button>
              <button type="button" className="btn" onClick={() => viewSlips(pay.lines)} disabled={!pay.lines.length}><FiEye /> View payslips</button>
              {branch && !locked && pay.lines.some((l) => !l.paid) && <button type="button" className="btn btn-primary" onClick={send}><FiSend /> Send to HQ for approval</button>}
              {branch && state.key === 'waiting' && <button type="button" className="btn" onClick={takeBack}><FiRotateCcw /> Take it back</button>}
              {!branch && <button type="button" className="btn" onClick={() => navigate('/accounting/cash-book')} title="Approved pay and advances are payment vouchers in the Cash Book"><FiBookOpen /> Cash Book</button>}
              {!branch && pay.lines.some((l) => l.paid) && <button type="button" className="btn" onClick={() => printBankList(pay.lines.filter((l) => l.paid), '')} title="Who was paid, their bank and account, and the amount: for the bank or for paying out"><FiPrinter /> Bank list</button>}
              {!branch && !final && batch.count > 0 && <button type="button" className="btn btn-primary" onClick={() => openApprove(null, batch.chosen)}><FiCheckCircle /> Pay selected ({batch.count}) · {kwacha(batch.total)}</button>}
              {!branch && !final && unpaid.length > 0 && batch.count === 0 && <button type="button" className="btn btn-primary" onClick={() => openApprove(null)}><FiCheckCircle /> Approve &amp; pay all ({unpaid.length})</button>}
              {!branch && final && isAdmin && <button type="button" className="btn" onClick={reopen}><FiRotateCcw /> Reopen</button>}
            </div>
          </div>

          {state.key === 'returned' && <p className="k-hr-note"><b>HQ returned this payroll:</b> {pay.submission.decision_note} Fix it, then send it again.</p>}
          {incomplete > 0 && <p className="k-hr-note">{incomplete === 1 ? 'One person has' : `${incomplete} people have`} details missing from the payslip (NRC, NAPSA, TPIN or bank). <button type="button" className="k-hr-link" onClick={() => { setTab('staff'); setFilling(true); }}>Fill them in</button></p>}
          {branch && <PayProgress pay={pay} />}
          <PayrollTotals pay={pay} />

          {pay.unassigned?.length > 0 && (
            <p className="k-hr-note">{pay.unassigned.length} shortage{pay.unassigned.length === 1 ? '' : 's'} ({kwacha(pay.unassigned.reduce((t, u) => t + u.amount, 0))}) came from "All cashiers" cash reports, so nobody can be charged for {pay.unassigned.length === 1 ? 'it' : 'them'}. Save cash reports per cashier to charge the right person.</p>
          )}

          {pay.lines.length === 0 ? <div className="k-sup-empty">Nobody to pay. Add staff on the Staff tab and give them a salary.</div> : (
            <>
              <PayrollTable pay={pay}
                onShortages={(l) => openModal('shortages', { staff_sync_id: l.staff_sync_id, name: l.name, shortages: l.details.shortages || [], plans: l.details.shortage_plans || [], locked: locked || !!l.paid, period, user_sync_id: l.user_sync_id })}
                pick={!branch && !final && unpaid.length > 0 ? {
                  head: <input type="checkbox" checked={allPicked} onChange={pickAll} aria-label="Pick everyone not yet paid" />,
                  isPicked: (l) => picked.includes(l.staff_sync_id),
                  cell: (l) => !l.paid && <input type="checkbox" checked={picked.includes(l.staff_sync_id)} onChange={() => togglePick(l.staff_sync_id)} aria-label={`Pick ${l.name} for this payment`} />,
                } : null}
                actions={(l) => {
                  const choices = addChoices(l);
                  return (
                    <>
                      {choices.length > 0 && <button type="button" onClick={() => openModal(choices[0].kind, choices[0].form)} title={choices.map((c) => c.label).join(', ')}><FiPlus /> Add</button>}
                      {!branch && !final && !l.paid && <button type="button" className="k-hr-approve" onClick={() => openApprove(l)} title="Approve and pay through the Cash Book"><FiCheckCircle /> Approve</button>}
                      {l.paid && (branch
                        ? <span className="k-hr-inline k-hr-ok" title={`Paid ${l.paid.pay_date || ''} from ${l.paid.paid_from || ''}, approved by ${l.paid.approved_by || ''}`}><FiCheckCircle /> Paid</span>
                        : <button type="button" className="k-hr-paid" onClick={() => navigate('/accounting/cash-book')}
                          title={`${l.paid.pv_number || 'No voucher (nothing to pay)'} · approved by ${l.paid.approved_by || '—'} · paid ${l.paid.pay_date || ''} from ${l.paid.paid_from || 'Cash'} · open the Cash Book`}><FiCheckCircle /> Paid</button>)}
                      {!branch && l.paid && isAdmin && <button type="button" onClick={() => undo(l)} title="Undo this approval (cancels the Cash Book payment)" aria-label={`Undo ${l.name}'s approval`}><FiRotateCcw /></button>}
                      <button type="button" onClick={() => viewSlips([l])} title="See the payslip" aria-label={`Payslip for ${l.name}`}><FiEye /></button>
                    </>
                  );
                }} />
              <p className="k-hr-note k-hr-formula"><b>Gross pay</b> = Basic salary <b>+</b> Allowances, overtime and bonuses <b>−</b> Absence, if approved. <b>Net pay</b> = Gross pay <b>−</b> NAPSA, NHIMA and PAYE <b>−</b> Shortages <b>−</b> Advances and other deductions. Money paid back in cash is shown with a + and clears the shortage. Click anyone's net pay to see each step.{branch && ' HQ approves it and Accounts pays it; after that you can view and print it but not change it.'}</p>
            </>
          )}

          {/* Statutory remittances — pay NAPSA / NHIMA / PAYE across. Each
              tile shows what's owed from the month's approved payslips and
              whether it has been remitted yet. */}
          {!branch && remittances && remittances.kinds && remittances.kinds.some((k) => k.total > 0 || k.paid) && (
            <section className="k-hr-remit" aria-label="Statutory remittances">
              <h3 className="k-section-title" style={{ margin: '14px 0 8px' }}>Remit to the authority · {periodLabel(period)}</h3>
              <div className="k-sup-kpis" style={{ marginTop: 0 }}>
                {remittances.kinds.map((k) => {
                  const remitted = !!k.paid;
                  const hasWork = k.total > 0.004;
                  return (
                    <div key={k.kind} className={`k-sup-kpi${remitted ? ' is-net' : hasWork ? ' is-late' : ''}`}>
                      <span>{k.kind}{k.kind !== 'PAYE' ? ' (employee + employer)' : ' (employee only)'}</span>
                      <strong>{kwacha(k.total)}</strong>
                      <em>
                        employee {kwacha(k.employee)}
                        {k.employer > 0 && <> · employer {kwacha(k.employer)}</>}
                      </em>
                      <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {remitted ? (
                          <>
                            <span style={{ fontSize: 11, color: '#166534' }}>
                              Remitted {k.paid.paid_at || ''} · {k.paid.pv_number || 'no voucher'} · from {k.paid.paid_from || 'Cash'}
                              {k.paid.reference && <> · Ref {k.paid.reference}</>}
                            </span>
                            {isAdmin && (
                              <button type="button" className="btn btn-sm" onClick={() => save(() => hrUndoRemit(k.paid.sync_id), `${k.kind} remittance undone.`)}>
                                <FiRotateCcw /> Undo
                              </button>
                            )}
                          </>
                        ) : (
                          <button type="button" className="btn btn-primary btn-sm" disabled={!hasWork}
                            onClick={() => openModal('remit', { kind: k.kind, employee: k.employee, employer: k.employer, total: k.total, paid_from: 'Bank', date: businessToday(), reference: '' })}>
                            <FiCheckCircle /> Remit {kwacha(k.total)}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="k-hr-note" style={{ marginTop: 6 }}>
                Only pay that has been approved counts. Remitting NAPSA / NHIMA / PAYE posts a Cash Book payment voucher (category NAPSA / NHIMA / PAYE) for the full amount. NAPSA and NHIMA include the employer-match; PAYE is employee only.
              </p>
            </section>
          )}
        </>
      )}

      {/* ── Staff ───────────────────────────────────────────────────────── */}
      {tab === 'staff' && filling && <StaffDetails staff={activeStaff} onSaved={load} onClose={() => setFilling(false)} />}
      {tab === 'staff' && !filling && (
        <>
          <div className="k-hr-bar">
            <p className="k-sup-sub" style={{ margin: 0 }}>Everyone with a login is listed automatically. Add guards, cleaners and others by hand.</p>
            <div className="k-hr-actions">
              <button type="button" className={incomplete ? 'btn btn-primary' : 'btn'} disabled={!activeStaff.length} onClick={() => setFilling(true)}><FiEdit2 /> Payslip details{incomplete ? ` (${incomplete} incomplete)` : ''}</button>
              <button type="button" className={incomplete ? 'btn' : 'btn btn-primary'} onClick={() => openModal('staff', { status: 'Active', annual_leave_days: '24', basic_salary: '' })}><FiPlus /> Add person</button>
            </div>
          </div>
          <div className="table-container">
            <table className="data-table k-hr-table">
              <thead><tr><th></th><th>Employee ID</th><th>Name</th><th>Job</th><th>Phone</th><th>NRC</th><th>Login</th><th className="r">Basic salary</th><th className="r">Annual leave left</th><th>Status</th><th className="r">Edit</th></tr></thead>
              <tbody>{staff.map((s) => (
                <tr key={s.sync_id} className={s.status === 'Active' ? '' : 'is-inactive'}>
                  <td style={{ width: 44 }}>
                    <div style={{ width: 36, height: 36, borderRadius: 6, overflow: 'hidden', background: '#f1f5f9', color: '#64748b', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, border: '1px solid #e2e8f0' }}>
                      {s.photo_url ? <img src={s.photo_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : (s.name || '?').split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase()}
                    </div>
                  </td>
                  <td style={{ fontFamily: 'var(--k-font-mono, monospace)', fontWeight: 700, color: '#0f172a' }}>{s.employee_code || '—'}</td>
                  <td><b>{s.name}</b></td>
                  <td>{s.job_title || '—'}</td>
                  <td>{s.phone || '—'}</td>
                  <td>{s.nrc || '—'}</td>
                  <td className="k-sup-sub">{s.login_email || 'no login'}</td>
                  <td className={`r k-num${!(s.basic_salary > 0) ? ' k-hr-warn' : ''}`}>{s.basic_salary > 0 ? kwacha(s.basic_salary) : 'not set'}</td>
                  <td className="r k-num">{s.annual_left} of {s.annual_leave_days} days</td>
                  <td>{s.status === 'Active' ? 'Active' : `Left${s.end_date ? ` ${s.end_date}` : ''}`}</td>
                  <td className="r"><div className="k-sup-actions"><button type="button" onClick={() => openModal('staff', { ...s, basic_salary: String(s.basic_salary ?? ''), annual_leave_days: String(s.annual_leave_days ?? '24') })} aria-label={`Edit ${s.name}`}><FiEdit2 /></button></div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}

      {/* ── Advances & loans ───────────────────────────────────────────── */}
      {tab === 'advances' && (
        <>
          <div className="k-hr-bar">
            <p className="k-sup-sub" style={{ margin: 0 }}>{branch ? 'HQ approves every advance, then Accounts pays it. Once paid, it comes back from pay in equal monthly instalments.' : 'The money leaves the Cash Book when it is given, and comes back from pay in equal monthly instalments.'}</p>
            <button type="button" className="btn btn-primary" onClick={() => openModal('advance', { kind: 'Advance', instalments: '1', start_period: period, date: businessToday(), paid_from: 'Cash' })}><FiPlus /> {branch ? 'Ask HQ for an advance or loan' : 'Give an advance or loan'}</button>
          </div>
          {advances.length + shortages.length === 0 ? <div className="k-sup-empty">No advances, loans or shortages.</div> : (
            <div className="table-container">
              <table className="data-table k-hr-table">
                <thead><tr><th>Person</th><th>What</th><th>Date</th><th>Status</th><th className="r">Amount</th><th className="r">Repaid</th><th className="r">Left</th><th>Plan</th><th className="r"></th></tr></thead>
                <tbody>{shortages.map((x) => (
                  <tr key={x.key}>
                    <td><b>{x.name}</b></td><td>{x.what}{x.waived > 0 && <span className="k-hr-inline"> · {kwacha(x.waived)} waived</span>}<Receipts list={x.payments} /></td><td>{x.date}</td>
                    <td><span className={`k-hr-badge ${x.left > 0 ? 'is-returned' : 'is-final'}`}>{x.left > 0 ? 'Owed' : 'Cleared'}</span></td>
                    <td className="r k-num">{kwacha(x.amount)}</td><td className="r k-num">{kwacha(x.repaid)}</td>
                    <td className={`r k-num${x.left > 0 ? ' k-hr-neg' : ''}`}>{x.left > 0 ? kwacha(x.left) : 'cleared'}{x.waiting > 0 && <div className="k-hr-inline">{kwacha(x.waiting)} in a payroll already sent</div>}</td>
                    <td className="k-sup-sub">{x.plan ? `${x.plan.instalments} × ${kwacha(x.plan.each)} from ${periodLabel(x.plan.start_period)}` : `From ${periodLabel(x.date.slice(0, 7))} pay`}</td>
                    <td className="r">{x.left - x.waiting > 0.01 && <div className="k-sup-actions"><button type="button" onClick={() => openModal('payback', { staff_sync_id: x.staff_sync_id, name: x.name })} title="They bring money for what they owe"><FiDollarSign /> Pay back</button></div>}</td>
                  </tr>))}
                {advances.map((a) => (
                  <tr key={a.sync_id}>
                    <td><b>{a.name}</b></td><td>{a.kind}{a.reason ? ` — ${a.reason}` : ''}{a.pv_number && <span className="k-hr-inline"> · paid {a.paid_from ? `from ${a.paid_from} ` : ''}({a.pv_number})</span>}<Receipts list={a.payments} /></td><td>{a.date}</td>
                    <td><span className={`k-hr-badge ${['Requested', 'ToPay'].includes(a.status) ? 'is-draft' : a.status === 'Declined' ? 'is-returned' : 'is-final'}`}>{a.status === 'Requested' ? 'Waiting for HQ' : a.status === 'ToPay' ? 'Approved, with Accounts' : a.status === 'Declined' ? 'Declined' : 'Paid'}</span>{a.status === 'Declined' && a.decision_note && <div className="k-hr-inline">{a.decision_note}</div>}</td>
                    <td className="r k-num">{kwacha(a.amount)}</td><td className="r k-num">{kwacha(a.repaid)}</td>
                    <td className={`r k-num${a.remaining > 0 ? ' k-hr-neg' : ''}`}>{['Requested', 'ToPay', 'Declined'].includes(a.status) ? '—' : a.remaining > 0 ? kwacha(a.remaining) : 'repaid'}</td>
                    <td className="k-sup-sub">{a.instalments} × {kwacha(a.amount / a.instalments)} from {periodLabel(a.start_period)}</td>
                    <td className="r">{a.remaining > 0 && !['Requested', 'ToPay', 'Declined'].includes(a.status) && <div className="k-sup-actions"><button type="button" onClick={() => openModal('payback', { staff_sync_id: a.staff_sync_id, name: a.name })} title="They bring money for what they owe"><FiDollarSign /> Pay back</button></div>}{a.repaid === 0 && !(branch && ['ToPay', 'Approved'].includes(a.status)) && <div className="k-sup-actions"><button type="button" onClick={() => remove('this advance', () => hrDeleteAdvance(a.sync_id))} aria-label="Remove"><FiTrash2 /></button></div>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* ── Leave ───────────────────────────────────────────────────────── */}
      {tab === 'leave' && (
        <>
          <div className="k-hr-bar">
            <p className="k-sup-sub" style={{ margin: 0 }}>{year}. Annual leave, and days marked Leave in the attendance register, come off each person's yearly days; sick, unpaid and other leave do not.</p>
            <button type="button" className="btn btn-primary" onClick={() => openModal('leave', { kind: 'Annual', from_date: businessToday(), to_date: businessToday() })}><FiPlus /> Record leave</button>
          </div>
          <section className="k-sup-kpis" aria-label="Annual leave left">
            {activeStaff.map((s) => (
              <div key={s.sync_id} className="k-sup-kpi"><span>{s.name}</span><strong>{s.annual_left} days</strong><em>left of {s.annual_leave_days} · {s.annual_taken} taken{s.annual_register > 0 ? ` (${s.annual_register} from the register)` : ''}</em></div>
            ))}
          </section>
          {leave.length === 0 ? <div className="k-sup-empty">No leave recorded in {year}.</div> : (
            <div className="table-container">
              <table className="data-table k-hr-table">
                <thead><tr><th>Person</th><th>Kind</th><th>From</th><th>To</th><th className="r">Days</th><th>Note</th><th className="r"></th></tr></thead>
                <tbody>{leave.map((l) => (
                  <tr key={l.sync_id}><td><b>{l.name}</b></td><td>{l.kind}</td><td>{l.from_date}</td><td>{l.to_date}</td><td className="r k-num">{l.days}</td><td className="k-sup-sub">{l.note || ''}</td>
                    <td className="r"><div className="k-sup-actions"><button type="button" onClick={() => remove('this leave', () => hrDeleteLeave(l.sync_id))} aria-label="Remove"><FiTrash2 /></button></div></td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* ── Forms ──────────────────────────────────────────────────────── */}
      {modal?.kind === 'send' && (() => {
        const a = pay.totals.attendance, today = businessToday();
        const row = (id, v) => setForm((f) => ({ ...f, rows: f.rows.map((r) => (r.staff_sync_id === id ? { ...r, ...v } : r)) }));
        const early = period === today.slice(0, 7) && register && today < register.days[register.days.length - 1];
        return (
          <Modal title={`Send ${periodLabel(period)} to HQ`} onClose={() => setModal(null)} saving={saving} saveLabel={form.allow_zero ? 'Send anyway' : 'Send to HQ'}
            onSave={async () => {
              setSaving(true); setError('');
              try {
                await hrSubmitPayroll(period, { allow_zero: form.allow_zero, absences: form.rows.map((r) => ({ staff_sync_id: r.staff_sync_id, amount: r.take ? Number(r.amount) : 0 })) });
                setModal(null); await load();
              } catch (e) {
                const msg = errText(e, 'It could not be sent.');
                if (/send anyway/.test(msg)) setForm((f) => ({ ...f, allow_zero: true }));
                setError(msg);
              } finally { setSaving(false); }
            }}>
            {form.rows.length > 0 && (
              <div className="k-send">
                <h4>Take off pay for days away</h4>
                <p className="k-sup-sub">Basic salary ÷ 26 working days × days away. Untick anyone who should still be paid in full.</p>
                {form.rows.map((r) => (
                  <div key={r.staff_sync_id}>
                    <label className="k-send-who"><input type="checkbox" checked={r.take} onChange={() => row(r.staff_sync_id, { take: !r.take })} /><span><b>{r.name}</b><small>{r.days} {r.days === 1 ? 'day' : 'days'} away, basic {kwacha(r.basic)}</small></span></label>
                    {r.take ? <input type="number" min="0" max={r.basic} step="0.01" value={r.amount} aria-label={`Amount to take off ${r.name}, in Kwacha`} onChange={(e) => row(r.staff_sync_id, { amount: e.target.value })} /> : <em>Nothing off</em>}
                  </div>))}
              </div>)}
            <p style={{ margin: 0 }}>{pay.totals.people} {pay.totals.people === 1 ? 'person' : 'people'}. NAPSA, NHIMA, PAYE, shortages and advances are already taken off. After you send it, HQ approves and Accounts pays, and you can follow each step here.</p>
            {(a.unmarked > 0 || early) && <p className="k-hr-note" style={{ margin: 0 }}>{a.unmarked > 0 ? `${a.unmarked} attendance ${a.unmarked === 1 ? 'day is' : 'days are'} not marked. ` : ''}{early ? 'The month is not over: shortages and attendance after today will not be in it.' : ''}</p>}
            {error && <p className="k-hr-error" role="alert">{error}</p>}
          </Modal>
        );
      })()}
      {modal?.kind === 'adjust' && (
        <Modal title={`${form.name}, ${periodLabel(period)}`} onClose={() => { setModal(null); load(); }} saving={saving}
          onSave={() => save(async () => {
            const wrong = form.rows.find((r) => !(additionBody(r, form.line.basic).amount > 0));
            if (wrong) throw Object.assign(new Error(), { response: { data: { error: `Give an amount for ${wrong.what.toLowerCase()}, or remove it.` } } });
            // One at a time; whatever is saved leaves the list, so trying again never adds it twice.
            for (const r of form.rows) {
              await hrAddAdjustment({ staff_sync_id: form.staff_sync_id, period, ...additionBody(r, form.line.basic) });
              setForm((f) => ({ ...f, rows: f.rows.filter((x) => x.id !== r.id) }));
            }
          })}>
          {chooser}
          <Additions line={(pay?.lines || []).find((x) => x.staff_sync_id === form.staff_sync_id) || form.line} rates={pay?.rates} rows={form.rows} setRows={(rows) => setForm((f) => ({ ...f, rows }))} />
          {(form.existing || []).length > 0 && (
            <div className="k-hr-existing">
              <span>Already this month</span>
              {form.existing.map((a) => (
                <div key={a.sync_id}>
                  <span>{a.kind}{a.note ? ` — ${a.note}` : ''}</span><b>{['Deduction', 'Absence'].includes(a.kind) ? '−' : '+'}{kwacha(a.amount)}</b>
                  <button type="button" aria-label="Remove" onClick={async () => { await remove(`this ${a.kind.toLowerCase()}`, () => hrDeleteAdjustment(a.sync_id)); setForm((f) => ({ ...f, existing: (f.existing || []).filter((x) => x.sync_id !== a.sync_id) })); }}><FiTrash2 /></button>
                </div>
              ))}
            </div>
          )}
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'absence' && (
        <Modal title={`Approve an absence deduction · ${form.name}`} onClose={() => setModal(null)} saving={saving} saveLabel="Approve deduction"
          onSave={() => save(() => hrAddAdjustment({ staff_sync_id: form.staff_sync_id, period, kind: 'Absence', amount: form.amount, note: form.note }))}>
          {chooser}
          <p className="k-sup-sub">{form.days} {form.days === 1 ? 'day' : 'days'} absent in {periodLabel(period)}. The suggestion is basic salary {kwacha(form.basic)} ÷ 26 working days × {form.days}. Change it if you agreed something else, or cancel to take nothing.</p>
          <label>Amount to take off (K)<input type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} /></label>
          <label>Note<input type="text" value={form.note} onChange={set('note')} /></label>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'waive' && (
        <Modal title={`Waive a shortage · ${form.name}`} onClose={() => setModal(null)} saving={saving} saveLabel="Waive"
          onSave={() => save(() => hrWaive({ staff_sync_id: form.staff_sync_id, source_key: form.source_key, period, amount: form.amount, reason: form.reason }))}>
          {chooser}
          <label>Shortage<select value={form.source_key} onChange={(e) => { const o = (form.options || []).find((x) => x.source_key === e.target.value); setForm((f) => ({ ...f, source_key: e.target.value, amount: o ? String(o.deducted) : f.amount })); }}>
            {(form.options || []).map((o) => <option key={o.source_key} value={o.source_key}>{o.kind} {o.date} — {kwacha(o.deducted)} still deducted</option>)}
          </select></label>
          <p className="k-sup-sub">What is waived is not taken from pay.</p>
          <label>Amount to waive (K)<input type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} /></label>
          <label>Reason (required)<input type="text" value={form.reason} onChange={set('reason')} placeholder="e.g. till miscount confirmed by manager" /></label>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'payback' && <PayBack Modal={Modal} top={chooser} person={form} period={period} isAdmin={isAdmin} ui={ui} onClose={() => setModal(null)} onChanged={load} />}
      {modal?.kind === 'shortages' && (() => {
        const unplanned = (form.shortages || []).filter((x) => {
          const planLine = (form.plans || []).find((p) => p.source_key === x.source_key) || x.plan;
          return !planLine && owes(x) > 0.004;
        });
        const spreadAllTotal = unplanned.reduce((t, x) => t + owes(x), 0);
        return (
          <Modal wide hideCancel title={`Shortages · ${form.name} · ${periodLabel(form.period || period)}`} onClose={() => setModal(null)} saving={false} saveLabel="Close" onSave={() => setModal(null)}>
            <p className="k-sup-sub" style={{ marginTop: 0 }}>
              Every cash report with a shortage on {form.name}'s name. A waiver removes it from pay; a plan spreads it over several months; Pay back takes the money now.
            </p>
            <div style={{ marginBottom: 8 }}><button type="button" className="btn" onClick={() => openModal('payback', { staff_sync_id: form.staff_sync_id, name: form.name })}><FiDollarSign /> Pay back</button></div>
            {!form.locked && unplanned.length > 0 && (
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                <button type="button" className="btn btn-primary"
                  onClick={() => openModal('plan_all', { staff_sync_id: form.staff_sync_id, name: form.name,
                    sources: unplanned.map((x) => ({ source_key: x.source_key, amount: owes(x) })),
                    total: spreadAllTotal, instalments: '4', start_period: form.period || period, note: '' })}>
                  Spread {unplanned.length === 1 ? 'this shortage' : `all ${unplanned.length} shortages`} ({kwacha(spreadAllTotal)}) over months
                </button>
              </div>
            )}
            <div className="table-container" style={{ maxHeight: 420, overflow: 'auto' }}>
              <table className="data-table">
                <thead><tr><th>Date</th><th>Where</th><th className="r">Amount</th><th className="r">Waived</th><th className="r">Paid back</th><th className="r">Plan</th><th className="r">Deducted</th><th className="r">Actions</th></tr></thead>
                <tbody>
                  {(form.shortages || []).map((x) => {
                    const planLine = (form.plans || []).find((p) => p.source_key === x.source_key) || x.plan || null;
                    const stillOwed = owes(x);
                    return (
                      <tr key={x.source_key}>
                        <td>{x.date}</td>
                        <td>{x.kind}</td>
                        <td className="r k-num">{kwacha(x.amount)}</td>
                        <td className="r k-num">{x.waived > 0 ? kwacha(x.waived) : '—'}</td>
                        <td className="r k-num">{x.paid > 0 ? kwacha(x.paid) : '—'}</td>
                        <td className="r k-num">{planLine ? `${planLine.instalments} × ${kwacha(planLine.total / planLine.instalments)}` : '—'}</td>
                        <td className={`r k-num${x.deducted > 0 ? ' k-hr-neg' : ''}`}>{x.deducted > 0 ? `−${kwacha(x.deducted)}` : '—'}</td>
                        <td className="r">
                          <div className="k-sup-actions">
                            {!form.locked && stillOwed > 0.004 && !planLine && (
                              <button type="button" onClick={() => openModal('waive', { staff_sync_id: form.staff_sync_id, name: form.name, options: [x], source_key: x.source_key, amount: String(stillOwed), reason: '' })} title="Waive this shortage"><FiShield /> Waive</button>
                            )}
                            {!form.locked && (x.waiver_sync_ids || []).length > 0 && (
                              <button type="button" onClick={async () => {
                                const ok = await ui.confirm({ title: 'Remove the waiver?', text: `The ${kwacha(x.waived)} waiver on this shortage is undone — the full amount comes back on pay.`, okLabel: 'Remove waiver' });
                                if (!ok) return;
                                try {
                                  for (const sid of (x.waiver_sync_ids || [])) await hrDeleteWaiver(sid);
                                  setModal(null); await load();
                                } catch (e) { await ui.alert({ title: 'Not removed', text: errText(e, 'It could not be removed.') }); }
                              }} title="Remove the waiver"><FiTrash2 /> Remove waiver</button>
                            )}
                            {!form.locked && planLine && planLine.plan_sync_id && (
                              <button type="button" onClick={async () => {
                                const ok = await ui.confirm({ title: 'Remove this plan?', text: 'The full shortage comes back on pay.', okLabel: 'Remove' });
                                if (!ok) return;
                                try { await hrDeleteShortagePlan(planLine.plan_sync_id); setModal(null); await load(); }
                                catch (e) { await ui.alert({ title: 'Not removed', text: errText(e, 'It could not be removed.') }); }
                              }} title="Remove the plan"><FiTrash2 /> Remove plan</button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {(form.plans || []).length > 0 && (
              <p className="k-sup-sub">
                This month's plan instalments are listed in the Deductions column. A plan freezes into pay once that month is approved — undo the approval to change it. To remove a plan, use the <b>Remove plan</b> button on that row.
              </p>
            )}
          </Modal>
        );
      })()}
      {modal?.kind === 'plan_all' && (() => {
        const n = Math.max(1, parseInt(form.instalments, 10) || 1);
        const total = (form.sources || []).reduce((t, s) => t + (Number(s.amount) || 0), 0);
        const perMonth = total / n;
        const endPeriod = shiftYm(form.start_period || period, n - 1);
        const count = (form.sources || []).length;
        return (
          <Modal title={`Spread ${count} shortages over months · ${form.name}`} onClose={() => setModal(null)} saving={saving} saveLabel={`Create ${count} plans`}
            onSave={() => save(
              async () => {
                // One plan row per shortage — the server rejects a second
                // plan on the same source_key, so a half-way failure can be
                // re-tried without duplicates.
                for (const s of (form.sources || [])) {
                  await hrAddShortagePlan({ staff_sync_id: form.staff_sync_id, source_key: s.source_key, total: s.amount, instalments: form.instalments, start_period: form.start_period, note: form.note });
                }
              },
              `${form.name}'s ${count} shortages are now spread over ${n} month${n === 1 ? '' : 's'} — ${kwacha(perMonth)} comes off each month in total.`
            )}>
            <div className="k-hr-sum">
              <div><span>Shortages combined</span><b>{count}</b></div>
              <div><span>Total to recover</span><b>{kwacha(total)}</b></div>
              <div className="is-net"><span>Each month (all together)</span><b>{kwacha(perMonth)}</b></div>
            </div>
            <label>Pay back over (months)<input type="number" min="1" max="60" value={form.instalments} onChange={set('instalments')} /></label>
            <label>First month<input type="month" min={period} value={form.start_period || period}
              onChange={(e) => {
                // The browser's Clear button sets this to '' — treat that and
                // any earlier month as "snap back to the current month", so
                // the field is never empty and never points at history.
                const v = e.target.value;
                setForm((f) => ({ ...f, start_period: (!v || v < period) ? period : v }));
              }} />
              <small style={{ color: '#64748b', fontSize: 11 }}>A plan starts from this month or later — past months are history.</small>
            </label>
            <label>Note (applied to every plan)<input type="text" value={form.note || ''} onChange={set('note')} placeholder="e.g. agreed with manager" /></label>
            <p className="k-sup-sub">
              Each shortage becomes its own plan with the same months. {kwacha(perMonth)} total comes off each month from {periodLabel(form.start_period || period)} through {periodLabel(endPeriod)}. The full shortages are <b>not</b> deducted until the plans are removed from the shortage list.
            </p>
            {error && <p className="k-hr-error" role="alert">{error}</p>}
          </Modal>
        );
      })()}
      {modal?.kind === 'plan' && (() => {
        const n = Math.max(1, parseInt(form.instalments, 10) || 1);
        const total = Math.max(0, Number(form.total) || 0);
        const perMonth = total / n;
        const endPeriod = shiftYm(form.start_period || period, n - 1);
        return (
          <Modal title={`Spread shortage over several months · ${form.name}`} onClose={() => setModal(null)} saving={saving} saveLabel="Create plan"
            onSave={() => save(
              () => hrAddShortagePlan({ staff_sync_id: form.staff_sync_id, source_key: form.source_key, total: form.total, instalments: form.instalments, start_period: form.start_period, note: form.note }),
              `${form.name}'s shortage is now spread over ${n} month${n === 1 ? '' : 's'} — ${kwacha(perMonth)} comes off each month.`
            )}>
            <div className="k-hr-sum">
              <div><span>Shortage</span><b>{form.kind} {form.date}</b></div>
              <div><span>Total to recover</span><b>{kwacha(total)}</b></div>
              <div className="is-net"><span>Each month</span><b>{kwacha(perMonth)}</b></div>
            </div>
            <label>Pay back over (months)<input type="number" min="1" max="60" value={form.instalments} onChange={set('instalments')} /></label>
            <label>First month<input type="month" min={period} value={form.start_period || period}
              onChange={(e) => {
                const v = e.target.value;
                setForm((f) => ({ ...f, start_period: (!v || v < period) ? period : v }));
              }} /></label>
            <label>Note<input type="text" value={form.note || ''} onChange={set('note')} placeholder="e.g. agreed with manager 2026-12-15" /></label>
            <p className="k-sup-sub">
              {kwacha(perMonth)} comes off each month from {periodLabel(form.start_period || period)} through {periodLabel(endPeriod)}. Until then the full shortage is <b>not</b> deducted. Remove the plan from the shortage list to bring it back.
            </p>
            {error && <p className="k-hr-error" role="alert">{error}</p>}
          </Modal>
        );
      })()}
      {modal?.kind === 'staff' && (
        <Modal title={form.sync_id ? `Edit ${form.name}` : 'Add a person'} onClose={() => setModal(null)} saving={saving}
          onSave={() => save(() => {
            const body = {};
            for (const k of ['employee_code', 'name', 'job_title', 'phone', 'nrc', 'napsa_no', 'nhima_no', 'tpin', 'bank_name', 'bank_account',
              'next_of_kin', 'next_of_kin_phone', 'start_date', 'status', 'basic_salary', 'annual_leave_days', 'notes',
              'napsa_exempt', 'nhima_exempt', 'paye_exempt', 'user_sync_id']) {
              if (form[k] !== undefined) body[k] = form[k];
            }
            if (body.basic_salary === '') body.basic_salary = 0;
            if (body.user_sync_id === '') body.user_sync_id = null;
            return form.sync_id ? hrUpdateStaff(form.sync_id, body) : hrAddStaff(body);
          })}>
          <div className="k-hr-grid">
            {/* Photo + Employee ID row */}
            <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 16, alignItems: 'center', padding: '8px 10px', borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
              <div style={{ width: 84, height: 84, borderRadius: 8, overflow: 'hidden', border: '1px solid #cbd5e1', background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8', fontSize: 11, textAlign: 'center', flexShrink: 0, position: 'relative' }}>
                <span>No photo</span>
                {form.photo_url && (
                  <img src={form.photo_url} alt=""
                    onError={(e) => { e.currentTarget.style.display = 'none'; }}
                    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
                )}
              </div>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 11, color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.4 }}>Employee ID</div>
                <input type="text" value={form.employee_code || ''} onChange={set('employee_code')} placeholder={form.sync_id ? '' : '(leave blank for auto: EMP0004, EMP0005…)'} style={{ fontFamily: 'var(--k-font-mono, monospace)', textTransform: 'uppercase' }} />
                {form.sync_id && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 4, alignItems: 'center' }}>
                    <label className="btn btn-sm" style={{ cursor: 'pointer', marginBottom: 0 }}>
                      {form.photo_url ? 'Change photo' : 'Upload photo'}
                      <input type="file" accept="image/*" style={{ display: 'none' }}
                        onChange={(e) => {
                          const picked = e.target.files && e.target.files[0];
                          e.target.value = '';
                          if (picked) setPhotoFile(picked);     // opens the cropper
                        }} />
                    </label>
                    {form.photo_url && (
                      <button type="button" className="btn btn-sm" onClick={async () => {
                        try { await hrDeleteStaffPhoto(form.sync_id); setForm((x) => ({ ...x, photo_url: null })); await load(); }
                        catch (err) { setError(errText(err, 'Could not remove the photo.')); }
                      }}>Remove</button>
                    )}
                    <small style={{ color: '#64748b', fontSize: 11 }}>Drag and zoom to frame.</small>
                  </div>
                )}
                {!form.sync_id && <small style={{ color: '#64748b', fontSize: 11 }}>Save first — you can upload a photo once the person exists.</small>}
              </div>
            </div>
            <label>Name<input type="text" value={form.name || ''} onChange={set('name')} disabled={!!form.user_sync_id} title={form.user_sync_id ? 'Change the name in Users' : undefined} /></label>
            <label>Job title<input type="text" value={form.job_title || ''} onChange={set('job_title')} placeholder="Cashier, Attendant, Guard…" /></label>
            <label>Basic salary per month (K)<input type="number" min="0" step="0.01" value={form.basic_salary || ''} onChange={set('basic_salary')} /></label>
            <label>Annual leave days per year<input type="number" min="0" step="0.5" value={form.annual_leave_days || ''} onChange={set('annual_leave_days')} /></label>
            <label>Phone
              {(() => {
                const digits = phoneSuffix(form.phone);
                const err = phoneError(digits);
                const bad = !!err && digits.length > 0 && digits[0] !== '0';
                return <>
                <div style={{ display: 'flex', alignItems: 'stretch', border: `1px solid ${bad ? '#dc2626' : '#cbd5e1'}`, borderRadius: 6, overflow: 'hidden', background: '#fff' }}>
                  <span style={{ padding: '0 10px', display: 'flex', alignItems: 'center', background: '#f1f5f9', color: '#334155', fontFamily: 'var(--k-font-mono, monospace)', fontSize: 13, borderRight: '1px solid #e2e8f0' }}>+26</span>
                  <input type="tel" inputMode="numeric" maxLength={10}
                    value={digits}
                    onChange={(e) => {
                      const d = sanitizePhoneDigits(e.target.value);
                      setForm((f) => ({ ...f, phone: d ? `+26${d}` : '' }));
                    }}
                    placeholder="0971234567"
                    style={{ border: 'none', outline: 'none', flex: 1, padding: '6px 10px', fontFamily: 'var(--k-font-mono, monospace)' }} />
                </div>
                {err && <small style={{ color: bad ? '#dc2626' : '#b45309', fontSize: 11 }}>{err}</small>}
                </>;
              })()}
            </label>
            <label>NRC
              <input type="text" inputMode="numeric"
                value={form.nrc || ''}
                onChange={(e) => setForm((f) => ({ ...f, nrc: formatNrcLive(e.target.value) }))}
                placeholder="123456/78/1"
                style={{ fontFamily: 'var(--k-font-mono, monospace)' }} />
            </label>
            <label style={{ gridColumn: '1 / -1' }}>Linked login
              <select value={form.user_sync_id || ''} onChange={set('user_sync_id')}>
                <option value="">— none (hand-added person, no login) —</option>
                {availableUsers.map((u) => (
                  <option key={u.sync_id} value={u.sync_id}>{u.label}{u.role ? ` · ${u.role}` : ''}{u.email ? ` · ${u.email}` : ''}</option>
                ))}
              </select>
              <small style={{ display: 'block', color: '#64748b', marginTop: 4, fontSize: 11 }}>
                Link to a Users login so shortages (cash reports / fuel shifts) come off their pay automatically.
              </small>
            </label>
            <label>NAPSA number<input type="text" value={form.napsa_no || ''} onChange={set('napsa_no')} /></label>
            <label>NHIMA number<input type="text" value={form.nhima_no || ''} onChange={set('nhima_no')} /></label>
            <label>TPIN<input type="text" value={form.tpin || ''} onChange={set('tpin')} placeholder="For PAYE" /></label>
            <label>Start date<input type="date" value={form.start_date || ''} onChange={set('start_date')} /></label>
            <label>Bank
              <BankPicker value={form.bank_name || ''} onChange={(v) => setForm((f) => ({ ...f, bank_name: v }))} banks={banks} />
            </label>
            <label>Account number<input type="text" value={form.bank_account || ''} onChange={set('bank_account')} /></label>
            <label>Next of kin<input type="text" value={form.next_of_kin || ''} onChange={set('next_of_kin')} /></label>
            <label>Next of kin phone
              {(() => {
                const digits = phoneSuffix(form.next_of_kin_phone);
                const err = phoneError(digits);
                const bad = !!err && digits.length > 0 && digits[0] !== '0';
                return <>
                <div style={{ display: 'flex', alignItems: 'stretch', border: `1px solid ${bad ? '#dc2626' : '#cbd5e1'}`, borderRadius: 6, overflow: 'hidden', background: '#fff' }}>
                  <span style={{ padding: '0 10px', display: 'flex', alignItems: 'center', background: '#f1f5f9', color: '#334155', fontFamily: 'var(--k-font-mono, monospace)', fontSize: 13, borderRight: '1px solid #e2e8f0' }}>+26</span>
                  <input type="tel" inputMode="numeric" maxLength={10}
                    value={digits}
                    onChange={(e) => {
                      const d = sanitizePhoneDigits(e.target.value);
                      setForm((f) => ({ ...f, next_of_kin_phone: d ? `+26${d}` : '' }));
                    }}
                    placeholder="0971234567"
                    style={{ border: 'none', outline: 'none', flex: 1, padding: '6px 10px', fontFamily: 'var(--k-font-mono, monospace)' }} />
                </div>
                {err && <small style={{ color: bad ? '#dc2626' : '#b45309', fontSize: 11 }}>{err}</small>}
                </>;
              })()}
            </label>
            <label>Status<select value={form.status || 'Active'} onChange={set('status')}><option value="Active">Active</option><option value="Left">Left</option></select></label>
            <label>Notes<input type="text" value={form.notes || ''} onChange={set('notes')} /></label>
            <div style={{ gridColumn: '1 / -1', padding: '8px 10px', borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a', marginBottom: 6 }}>Statutory deductions</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input type="checkbox" checked={!form.napsa_exempt} onChange={(e) => setForm((f) => ({ ...f, napsa_exempt: e.target.checked ? 0 : 1 }))} />
                  Deduct NAPSA (5%, cap K1,221.80)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input type="checkbox" checked={!form.nhima_exempt} onChange={(e) => setForm((f) => ({ ...f, nhima_exempt: e.target.checked ? 0 : 1 }))} />
                  Deduct NHIMA (1%)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input type="checkbox" checked={!form.paye_exempt} onChange={(e) => setForm((f) => ({ ...f, paye_exempt: e.target.checked ? 0 : 1 }))} />
                  Deduct PAYE (0 / 20 / 30 / 37% bands)
                </label>
              </div>
              <small style={{ display: 'block', color: '#64748b', marginTop: 6, fontSize: 11 }}>
                Untick a box for anyone exempt. PAYE is on (gross − NAPSA). First K5,100 is tax-free.
              </small>
            </div>
          </div>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'advance' && (
        <Modal title={branch ? 'Ask HQ for an advance or loan' : 'Give an advance or loan'} onClose={() => setModal(null)} saving={saving} saveLabel={branch ? 'Send to HQ' : 'Save'}
          onSave={() => save(() => hrAddAdvance({ staff_sync_id: form.staff_sync_id, kind: form.kind, amount: form.amount, instalments: form.instalments, start_period: form.start_period, date: form.date, reason: form.reason, paid_from: form.paid_from }))}>
          <label>Person<select value={form.staff_sync_id || ''} onChange={set('staff_sync_id')}><option value="">— pick —</option>{activeStaff.map((s) => <option key={s.sync_id} value={s.sync_id}>{s.name}</option>)}</select></label>
          <label>What<select value={form.kind} onChange={set('kind')}><option>Advance</option><option>Loan</option></select></label>
          <label>Amount (K)<input type="number" min="0" step="0.01" value={form.amount || ''} onChange={set('amount')} /></label>
          <label>Pay back over (months)<input type="number" min="1" max="60" value={form.instalments} onChange={set('instalments')} /></label>
          <label>First repayment month<input type="month" value={form.start_period} onChange={set('start_period')} /></label>
          <label>{branch ? 'Reason (required)' : 'Reason'}<input type="text" value={form.reason || ''} onChange={set('reason')} /></label>
          {!branch && <label>Paid from<select value={form.paid_from || 'Cash'} onChange={set('paid_from')}>{['Cash', 'Bank', 'Mobile money'].map((m) => <option key={m} value={m}>{m === 'Mobile money' ? 'Mobile Money' : m}</option>)}</select></label>}
          <p className="k-sup-sub">{branch ? 'Nothing is paid until HQ approves it.' : 'Recorded in the Cash Book as a payment (Staff advances).'}</p>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'approve' && (
        <Modal title={form.line ? `Approve pay · ${form.line.name}` : form.batch ? `Pay selected · ${periodLabel(period)}` : `Approve & pay all · ${periodLabel(period)}`} onClose={() => setModal(null)} saving={saving}
          saveLabel={form.line ? 'Approve & pay' : `Pay ${(form.batch || unpaid).length} ${(form.batch || unpaid).length === 1 ? 'person' : 'people'}`} onSave={approve}>
          {form.line ? (
            <div className="k-hr-sum">
              <div><span>Basic salary</span><b>{kwacha(form.line.basic)}</b></div>
              {form.line.additions > 0 && <div><span>Extra pay</span><b>+{kwacha(form.line.additions)}</b></div>}
              {form.line.absence > 0 && <div><span>Absence</span><b className="k-hr-neg">−{kwacha(form.line.absence)}</b></div>}
              {form.line.napsa > 0 && <div><span>NAPSA (5%)</span><b className="k-hr-neg">−{kwacha(form.line.napsa)}</b></div>}
              {form.line.nhima > 0 && <div><span>NHIMA (1%)</span><b className="k-hr-neg">−{kwacha(form.line.nhima)}</b></div>}
              {form.line.paye > 0 && <div><span>PAYE</span><b className="k-hr-neg">−{kwacha(form.line.paye)}</b></div>}
              {form.line.shortages > 0 && <div><span>Shortages</span><b className="k-hr-neg">−{kwacha(form.line.shortages)}</b></div>}
              {form.line.advance > 0 && <div><span>Advance repaid</span><b className="k-hr-neg">−{kwacha(form.line.advance)}</b></div>}
              {form.line.other_deductions > 0 && <div><span>Other deductions</span><b className="k-hr-neg">−{kwacha(form.line.other_deductions)}</b></div>}
              <div className="is-net"><span>Net pay</span><b>{kwacha(form.line.net)}</b></div>
            </div>
          ) : (
            <div className="k-hr-sum">
              {(form.batch || unpaid).map((l) => <div key={l.staff_sync_id}><span>{l.name}{l.shortages > 0 && <em className="k-hr-inline"> · shortages −{kwacha(l.shortages)}</em>}</span><b>{kwacha(l.net)}</b></div>)}
              <div className="is-net"><span>Total to pay</span><b>{kwacha(form.batch ? batchTotals(form.batch, form.batch.map((l) => l.staff_sync_id)).total : unpaidNet)}</b></div>
            </div>
          )}
          <label>Paid from<select value={form.paid_from} onChange={set('paid_from')}>{['Cash', 'Bank', 'Mobile money'].map((m) => <option key={m}>{m}</option>)}</select></label>
          <label>Date paid<input type="date" value={form.date} onChange={set('date')} /></label>
          <p className="k-sup-sub">Each person's net pay is recorded in the Cash Book as a payment (Salaries), and their figures for {periodLabel(period)} can no longer change. An Administrator can undo it.</p>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'remit' && (
        <Modal title={`Remit ${form.kind} · ${periodLabel(period)}`} onClose={() => setModal(null)} saving={saving}
          saveLabel={`Pay ${kwacha(form.total)}`}
          onSave={() => save(() => hrRemit(period, { kind: form.kind, paid_from: form.paid_from, date: form.date, reference: form.reference || null }), `${form.kind} remittance recorded in the Cash Book.`)}>
          <div className="k-hr-sum">
            <div><span>Employee portion</span><b>{kwacha(form.employee)}</b></div>
            {form.employer > 0 && <div><span>Employer portion (match)</span><b>+{kwacha(form.employer)}</b></div>}
            <div className="is-net"><span>Total to remit</span><b>{kwacha(form.total)}</b></div>
          </div>
          <label>Paid from<select value={form.paid_from} onChange={set('paid_from')}>{['Cash', 'Bank', 'Mobile money'].map((m) => <option key={m}>{m}</option>)}</select></label>
          <label>Date paid<input type="date" value={form.date} onChange={set('date')} /></label>
          <label>Reference (optional)<input type="text" value={form.reference || ''} onChange={set('reference')} placeholder="Bank receipt / ZRA ack / NAPSA ref" /></label>
          <p className="k-sup-sub">Recorded in the Cash Book as a payment (category {form.kind}). Only an Administrator can undo it.</p>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {modal?.kind === 'leave' && (
        <Modal title="Record leave" onClose={() => setModal(null)} saving={saving}
          onSave={() => save(() => hrAddLeave({ staff_sync_id: form.staff_sync_id, kind: form.kind, from_date: form.from_date, to_date: form.to_date, days: form.days, note: form.note }))}>
          <label>Person<select value={form.staff_sync_id || ''} onChange={set('staff_sync_id')}><option value="">— pick —</option>{activeStaff.map((s) => <option key={s.sync_id} value={s.sync_id}>{s.name} ({s.annual_left} days left)</option>)}</select></label>
          <label>Kind<select value={form.kind} onChange={set('kind')}>{['Annual', 'Sick', 'Unpaid', 'Other'].map((k) => <option key={k}>{k}</option>)}</select></label>
          <label>First day<input type="date" value={form.from_date} onChange={set('from_date')} /></label>
          <label>Last day<input type="date" value={form.to_date} onChange={set('to_date')} /></label>
          <label>Working days off (blank = every day)<input type="number" min="0.5" step="0.5" value={form.days || ''} onChange={set('days')} /></label>
          <label>Note<input type="text" value={form.note || ''} onChange={set('note')} /></label>
          {error && <p className="k-hr-error" role="alert">{error}</p>}
        </Modal>
      )}
      {preview && <PrintPreview title={preview.title} html={preview.html} onClose={() => setPreview(null)} />}
      {photoFile && (
        <PhotoCropper file={photoFile} saving={photoSaving}
          onCancel={() => setPhotoFile(null)}
          onSave={async (croppedFile) => {
            setPhotoSaving(true); setError('');
            try {
              const res = await hrUploadStaffPhoto(form.sync_id, croppedFile);
              setForm((x) => ({ ...x, photo_url: res.data?.photo_url || x.photo_url }));
              setPhotoFile(null);
              await load();
            } catch (err) {
              setError(errText(err, err?.message || 'Could not upload the photo.'));
            } finally {
              setPhotoSaving(false);
            }
          }} />
      )}
    </div>
  );
}
