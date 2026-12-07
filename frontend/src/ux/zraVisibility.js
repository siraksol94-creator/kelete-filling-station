// ZRA Smart Invoice is kept off for now (decision 2026-12-07). Its menu
// entries (ZRA Smart Invoice, HQ ZRA Purchase / Import Queue) and the ZRA
// boxes on Item Details and Customers show only when
//   • System Settings → "Show ZRA Smart Invoice" is on (show_zra), or
//   • ZRA is already switched on for this branch (zra_enabled) — working
//     invoicing never disappears.
// The till's own ZRA parts already follow zra_enabled alone (POS.js).
// Pure; tested in tests/ux/zraVisibility.test.js.
const on = (v) => v === true || v === 1 || v === '1';

export function zraShown(business) {
  const b = business || {};
  return on(b.show_zra) || on(b.zra_enabled);
}
