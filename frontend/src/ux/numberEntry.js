// 2026-12-09 — numbers typed into fuel screens (litres, meters, prices, cash)
// are grouped as they are typed, so 1000000 reads 1,000,000 and a missing or
// extra 0 is seen at once. The value kept in the form stays a plain number
// string ("1000000.5"), so nothing that reads it changes. Kept free of React
// for the tests.

export const GROUP = ','; // the separator shown, as everywhere else in the app

// What the user typed → the plain number string: digits and one point, at most
// `decimals` places. Separators, spaces and anything else are dropped.
export function cleanNumber(text, decimals = 2) {
  let s = String(text ?? '').replace(/[^\d.]/g, '');
  const dot = s.indexOf('.');
  if (dot !== -1) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '');
  if (decimals <= 0) return s.replace(/\./g, '');
  if (dot !== -1) s = s.slice(0, dot + 1 + decimals);
  // no run of leading zeros ("0007" → "7"), but "0" and "0.5" stay
  s = s.replace(/^0+(?=\d)/, '');
  return s;
}

// "1000000.5" → "1,000,000.5" (a trailing point is kept while typing: "12." )
export function groupDigits(raw) {
  const s = String(raw ?? '');
  if (s === '') return '';
  const [int, frac] = s.split('.');
  const g = int.replace(/\B(?=(\d{3})+(?!\d))/g, GROUP);
  return frac !== undefined ? `${g}.${frac}` : g;
}

// Where the caret goes after regrouping: after the same number of digits
// (and point) as before it, so typing in the middle does not jump to the end.
export function caretAfter(formatted, significantBefore) {
  if (significantBefore <= 0) return 0;
  let n = 0;
  for (let i = 0; i < formatted.length; i++) {
    if (/[\d.]/.test(formatted[i])) n += 1;
    if (n === significantBefore) return i + 1;
  }
  return formatted.length;
}
export const significantCount = (text, upTo) => (String(text).slice(0, upTo).match(/[\d.]/g) || []).length;
