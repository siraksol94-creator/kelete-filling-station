# Kelete — Pending design discussions

Items we talked through but did not build yet. Pick these up when you want to move from UI polish to real behavior changes.

## 1. Bank-tender → direct-to-bank posting on POS

**Today:** when a customer pays by Bank (card swipe or direct deposit) at the POS, the money is treated as if it landed in the Cash drawer, and later a deposit entry has to be made from drawer → bank.

**Problem:** the money never physically touched the drawer. If the drawer is K0, the auto-deposit tries to pull from an empty drawer → phantom overdraw.

**Agreed design:** on Complete Sale, split the sale by tender and post each tender to its own ledger directly:
- CASH portion → Cash drawer
- MOMO portion → MoMo wallet
- BANK portion → Bank ledger (no drawer hop)

Cash Report's drawer count only ever covers cash tendered. Deposits to the bank stay manual for the cash + MoMo amount only.

Open question: on a Bank-tender refund, do we refund via bank or always cash from drawer? Decide before wiring.

## 2. Cash Report save → split auto-CRs

**Agreed design:** on Cash Report save, auto-create two Cash Receipts:
- **CR-A:** Cash + MoMo (what the cashier still holds; needs physical deposit later)
- **CR-B:** Bank (card swipes / direct bank pays; already in the bank)

CR-B also auto-creates the bank deposit entry (the money is already there, the books just catch up).

**CR-B is protected from deletion** (bank movement is real and reconcilable). CR-A stays deletable within normal rules.

Top-of-report totals still include bank for expected/variance math.

Physical deposit run only covers CR-A.

## 3. Cashier PV → hide Bank from "Paid From"

**Agreed design:** on the cashier role, the Payment Voucher (and APV / PCV) "Paid From" should only list:
- Cash Drawer
- Mobile Money

Bank is hidden/disabled for the cashier role. Only HQ / Accountant can create bank-paid expenses. Same rule for APV and PCV.

---

Status: design discussed, nothing in code.
