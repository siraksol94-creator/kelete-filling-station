// 2026-12-09 — ZRA & Smart Invoicing is hidden everywhere (decision 2026-12-09).
//
// One switch for every screen: menus, badges ("awaiting ZRA"), receipt
// numbers, item and customer ZRA fields, ZRA buttons and columns. Nothing is
// deleted — the ZRA screens, routes and server code stay as they are — so
// turning it back on is this one line. Server-side signing only happens when
// ZRA has been configured (VSDC URL, TPIN, branch), which these screens no
// longer offer.
export const SHOW_ZRA = false;
