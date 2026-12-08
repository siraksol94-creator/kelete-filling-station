// ZRA Smart Invoice is kept off for now (decision 2026-12-07). Its menu
// entries (ZRA Smart Invoice, HQ ZRA Purchase / Import Queue) and the ZRA
// boxes on Item Details and Customers show only when
//   • System Settings → "Show ZRA Smart Invoice" is on (show_zra), or
//   • ZRA is already switched on for this branch (zra_enabled) — working
//     invoicing never disappears.
// The till's own ZRA parts already follow zra_enabled alone (POS.js).
// Pure; tested in tests/ux/zraVisibility.test.js.
//
// 2026-12-08 — the owner decided ZRA stays on at all times: its menus and
// boxes always show, and the System Settings switch is gone. show_zra is
// kept in the database (nothing is removed) but no longer read.
export function zraShown() {
  return true;
}
