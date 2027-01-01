// 2026-12-09 — till (POS) sales made during a pump shift: lubricants, drinks…
// The attendant hands in that money with the fuel money, so the Fuel Cash
// Report has always added it to what the shift should hold (gross) and taken
// its non-cash part off. The server's own figures — the expected cash and
// variance saved when a shift is closed or its cash is entered, the shift
// report, and the day's fuel receipt in the Cash Book — left it out, so a
// shift that sold oil showed "over" in Attendant Shifts while the Fuel Cash
// Report showed it right, and till mobile money / card sales on a shift never
// reached the Cash Book. Everything now counts it the same way, here.
//
// Fuel credit tickets also create orders on the shift; those are already in
// shift_credit_sales, so they are left out (as the Fuel Cash Report does).
const MOMO = "('MoMo', 'Mobile Money', 'Airtel', 'MTN')";
const BANK = "('Bank', 'Card', 'Swipe', 'POS Card')";

function posOnShifts(db, shiftIds) {
  const ids = (shiftIds || []).map(Number).filter((n) => Number.isFinite(n));
  const zero = { gross: 0, credit: 0, momo: 0, bank: 0, cash: 0, change: 0 };
  if (!ids.length) return zero;
  const ph = ids.map(() => '?').join(',');
  // 2026-12-16 — read what was actually paid on each method. The till's Pay
  // screen saves every walk-in sale as payment_method 'Cash' and puts the
  // split in cash_received / momo_received / bank_received, so classifying by
  // payment_method counted a mobile money sale as cash the attendant must
  // hand in. A customer who pays MORE on mobile money and takes the
  // difference as cash change (K200 on MoMo for a K150 sale, K50 cash back)
  // put K200 on the phone and took K50 out of the drawer: the shift now
  // takes the full K200 off and the drawer's share of that sale is −K50.
  // Rows with no split saved (older tills, typed fuel tickets) keep the
  // payment_method rule.
  const SPLIT = '(COALESCE(cash_received, 0) + COALESCE(momo_received, 0) + COALESCE(bank_received, 0)) > 0';
  const r = db.prepare(`
    SELECT COALESCE(SUM(total_amount), 0) AS gross,
           COALESCE(SUM(CASE WHEN payment_method = 'Credit' THEN total_amount
                             WHEN payment_method = 'Partial-Credit' THEN MAX(0, total_amount - COALESCE(amount_received, 0))
                             ELSE 0 END), 0) AS credit,
           COALESCE(SUM(CASE WHEN ${SPLIT} THEN COALESCE(momo_received, 0)
                             WHEN payment_method IN ${MOMO} THEN total_amount ELSE 0 END), 0) AS momo,
           COALESCE(SUM(CASE WHEN ${SPLIT} THEN COALESCE(bank_received, 0)
                             WHEN payment_method IN ${BANK} THEN total_amount ELSE 0 END), 0) AS bank,
           COALESCE(SUM(CASE WHEN ${SPLIT} THEN COALESCE(change_amount, 0) ELSE 0 END), 0) AS change
      FROM orders
     WHERE shift_id IN (${ph})
       AND COALESCE(deleted_at, '') = ''
       AND (status IS NULL OR status != 'Reversed')
       AND id NOT IN (SELECT linked_order_id FROM shift_credit_sales WHERE shift_id IN (${ph}) AND linked_order_id IS NOT NULL)
  `).get(...ids, ...ids);
  const n = (v) => Number(Number(v || 0).toFixed(2));
  // Cash is what is left: the sale total less every non-cash tender. It goes
  // below zero when mobile money / bank paid more than the sale and the
  // change came out of the drawer.
  const cash = n(r.gross) - n(r.credit) - n(r.momo) - n(r.bank);
  return { gross: n(r.gross), credit: n(r.credit), momo: n(r.momo), bank: n(r.bank), cash: n(cash), change: n(r.change) };
}

// Expected cash for a shift: fuel at the meters + till sales, less every
// non-cash tender (typed mobile money / swipes / other are the fuel part; the
// till's own mobile money, card and credit sales are added from the orders).
function shiftExpectedCash({ fuelGross, credit = 0, onecard = 0, discount = 0, internal = 0, rtt = 0, mobile = 0, swipes = 0, other = 0, pos }) {
  const p = pos || { gross: 0, credit: 0, momo: 0, bank: 0 };
  // discount  = K given away on Discount tickets (gross − net).
  // internal  = K fuel value drawn for station's own use (Internal tickets) —
  //             no cash came in, so treat it as a non-cash tender.
  // rtt       = K fuel value pumped out + returned to the same tank during a
  //             calibration test. Same deduction logic: drawer doesn't hold it.
  const nonCash = Number(mobile) + Number(swipes) + Number(other)
    + Number(credit) + Number(onecard) + Number(discount)
    + Number(internal) + Number(rtt)
    + p.credit + p.momo + p.bank;
  return Number((Number(fuelGross) + p.gross - nonCash).toFixed(2));
}

module.exports = { posOnShifts, shiftExpectedCash };
