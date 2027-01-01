# Kelete Filling Station Management System

**Company:** KELETE Investment Limited (K-E-L-E-T-E)
**Live:** https://keletezm.com
**Status:** LIVE (Lumumba branch — first site)
**Last updated:** 2026-11-20

---

## 1. Deployment

| Item | Value |
|------|-------|
| Domain | `keletezm.com` (Cloudflare + Let's Encrypt wildcard) |
| VPS | Hostinger, `72.62.155.68`, SSH port `2222` |
| App port | `5303` |
| PM2 process | `kelete-fuel` |
| Auto-deploy | cron pulls from GitHub every minute |
| Branch DBs | `backend/tenants/<slug>.db` + `master.db` registry |

**Build command:** `npm run build:web` (NOT plain `npm run build` — breaks Cash Report).

---

## 2. Stack

- **Backend:** Node.js + Express, better-sqlite3 (per-tenant SQLite), bcrypt, JWT
- **Frontend:** React (CRA), react-router, react-icons (Feather), Axios
- **Deployment:** PM2 + nginx + Cloudflare + Let's Encrypt
- **CI:** GitHub Actions (Electron installer builds on tag push)
- **Origin:** fork of `Redsea-POS-Tenant` (which forks Sosna POS), kickoff 2026-10-06

---

## 3. Tank Model — Bin-Card Ledger

Tanks are tracked as a **ledger**, not a running balance.

### Tables
- **`tank_movements`** — source of truth. Rows: `opening`, `delivery`, `sale`, `dip`, `dip_adjustment`.
- **`tanks.current_volume`** — cached SUM(litres) from `tank_movements`.
- **`tank_dips`** — separate table per tank per shift (has `shift_id` + `shift_type`).

### Helper
`recordTankMovement(db, {tank_id, litres, type, ref_table, ref_id, notes, created_by, movement_date})` in `backend/config/fuelSchema.js` — inserts ledger row AND updates `current_volume` cache atomically.

### Plumbing groups
Tanks share a `group_code` column. Two tanks with the same `group_code` render as **one card** in the UI but are stored as separate rows. Group bin-card endpoint: `GET /tanks/group/:code/bin-card`.

### Inactive tanks
Setting a tank `status = 'Inactive'` actually filters it from:
- Pump nozzle dropdown (`/pumps` + `/pumps/nozzles/list`)
- Dip grid
- Tank picker
A "Show inactive" toggle on the Tanks page reveals them (dimmed card + `INACTIVE` pill).

### Opening Balance correction
Editable directly from the **Edit Tank** modal. Updates the first `opening` ledger row AND re-syncs `current_volume`. **No adjustment row written** (keeps profit calc clean later).

### UI
- `/fuel/tanks` → Tanks tab
- `/fuel/tank-dips` → Tank Dips tab
- `/fuel/tank-ledger` → Tank Ledger tab (picker format: `g:A` for group, `t:5` for single tank)

---

## 4. Shift Model — DAY / NIGHT per Date

**Not per attendant.** One DAY shift + one NIGHT shift per date, each containing multiple attendants.

### Convention
- **DAY** = 06:00–17:59
- **NIGHT** = 18:00–05:59
- `attendant_shifts.shift_type` column (auto-inferred from current hour if not supplied)
- `fuel_shift_approvals` keyed on `(date, shift_type)`

### Routes
- `POST /fuel-shift-approvals/:date/:shiftType/approve`
- `POST /fuel-shift-approvals/:date/:shiftType/un-approve`

### Approve logic
1. Refuses if any `attendant_shift` in the window is still `Open`.
2. Loops all pending `tank_dips` for (date, shift_type).
3. For each, writes a `dip_adjustment` via `recordTankMovement`.

### Features
- **Reopen** a closed shift (prefills last values, idempotent re-close).
- **Delete** a shift with admin password (cascading cleanup).
- Opening reading is **snapshotted** at shift-open time (stale frontend may show cached value if nozzle meter was later edited).

---

## 5. Fuel Cash Report

Main daily operator view. File: `frontend/src/pages/FuelCashReport.js`.

### Layout
- Shifts grouped under headers: `DAY SHIFT · N attendants` / `NIGHT SHIFT · N attendants`.
- Per-group Approve / Un-approve buttons.
- Per-shift card has two gross tiles: **Fuel Gross** and **POS Sales (lube etc.)**.
- Non-cash tenders show `+K X POS` when POS tenders landed in the same shift.

### Day Summary panel
Live-updating as operator types.
- Fuel sales per pump × grade
- DIP vs READING per grade
- Deductions
- Expected cash
- Variance (highlighted callout: red / green / grey)
- Per-grade totals banner ("TOTAL PETROL SOLD", "TOTAL DIESEL SOLD")

### DIP formula per grade
```
DIP (physical) = (prior dip + deliveries) − closing tank level
```
With ledger-balance fallback when no prior dip exists.

### Variance sign convention
```
VARIANCE = READ − DIP     (positive when meter > tank)
```

### Shift Report split
Credit vs 1Card tickets rendered separately so admin can reconcile them against bank/card acquirer statements.

---

## 6. POS / Lubricants Integration

Lubricants, kiosk stock, etc. sell through the normal `/pos` page (no separate Fuel POS for them). Sales roll into the Fuel Cash Report via `orders.shift_id`.

### Gate
`POST /orders` has a pre-flight check:
- If `req.headers['x-skip-shift-gate'] !== '1'` → look up current user's open `attendant_shift`.
- If none → `400 { code: 'NO_OPEN_SHIFT' }`.
- If found → stores `req._keleteShiftId`; after INSERT, stamps `UPDATE orders SET shift_id = ?`.

### Rollup
Fuel Cash Report daily-rollup appends per-shift POS totals:
`pos_gross`, `pos_credit`, `pos_momo`, `pos_bank`, `pos_cash`.

### Order-number generation
```sql
MAX(CAST(SUBSTR(order_number, 6) AS INTEGER)) + 1
```
Avoids UNIQUE collision when a credit sale is deleted (old `COUNT(*)+1` would drop and collide).

---

## 7. Grade Price Auto-Sync

`PUT /fuel-grades/:id` — when `selling_price` changes:
```sql
UPDATE shift_nozzle_readings
SET price_per_litre = ?
WHERE <joins grade → tank → nozzle → open shift>
```

Applies to ALL open shifts simultaneously. Response includes `{ grade, synced_open_shift_readings }`. Frontend alerts the user with the count.

---

## 8. Credit / 1Card Invoice Printing

- A4 invoice (not thermal ticket) for Credit and 1Card sales.
- Branding pulled from Profile settings: logo, business name, address, TPIN, phone.
- Layout: seller block, logo, Bill To block, item line, totals, signature lines.
- **TPIN field** added to Profile → `business_settings`.

---

## 9. Audit Log

**ZRA Audit Log** lives inside the **ZRA Config page** (not a separate menu item).
- Frontend: `frontend/src/pages/ZraConfig.js` (bottom of page)
- Backend: `GET /zra/audit-log`
- Rows are clickable → opens detail modal with full request/response payload.

---

## 10. Fresh-Start Wipe

A SQL wipe script is available to clear all sales / cash reports / reconciliation data while keeping masters (tanks, pumps, grades, attendants, prices).
Already run on Lumumba for the live cutover.

---

## 11. Known Gaps (TODO)

- [ ] No sync columns on fuel tables (`tenant_id`, `sync_id`, `deleted_at`) — fine for single-site; needed for multi-site
- [ ] No permission entries on fuel menu — any logged-in user sees it
- [ ] No Dashboard integration (fuel sales not surfaced on main dashboard)
- [ ] No thermal receipt print for fuel sales (A4 exists only for Credit/1Card)
- [ ] HR / Payroll module
- [ ] Multi-site rollout (second branch)

---

## 12. Key File Paths

### Backend
- `backend/config/fuelSchema.js` — schema init + `recordTankMovement` helper
- `backend/config/migrations.js` — idempotent back-migrations (incl. `orders.shift_id`)
- `backend/routes/tanks.js` — tanks, groups, opening balance edit
- `backend/routes/attendantShifts.js` — open/close, finalize, daily rollup
- `backend/routes/fuelShiftApprovals.js` — DAY/NIGHT approve + dip posting
- `backend/routes/tankDips.js` — per-shift dips with group proportional allocation
- `backend/routes/orders.js` — POS pre-flight shift gate
- `backend/routes/fuelGrades.js` — price auto-sync
- `backend/routes/pumps.js` — active-tank filter

### Frontend
- `frontend/src/pages/FuelCashReport.js` — main daily view
- `frontend/src/pages/Tanks.js` — Tanks / Tank Dips / Tank Ledger (3 tabs)
- `frontend/src/pages/TankDips.js` — DAY/NIGHT dip entry
- `frontend/src/pages/TankLedger.js` — bin-card view
- `frontend/src/pages/AttendantShifts.js` — open/close shift with DAY/NIGHT
- `frontend/src/pages/CreditSales.js` + `ticketPrint.js` — A4 invoice
- `frontend/src/services/fuelApi.js` — all fuel endpoints

---

## 13. Fork Lineage

```
Sosna POS
   └── Redsea-POS-Tenant
           ├── Redsea-Transport-POS
           └── Kelete-FillingStation   ← you are here
```

Many Kelete-specific improvements can port back to Redsea / Transport cleanly.
