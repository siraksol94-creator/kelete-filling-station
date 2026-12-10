// Uniform tables (decision 2026-12-07): number and money columns are right
// aligned on every screen, without each screen marking them. Layout.js reads
// each .data-table's cells and calls numericColumns; the columns it returns
// get data-k-num, which the shared table style aligns right.
// Pure; tested in tests/ux/tableModel.test.js.

// "K2,500.00", "−K500.00", "-12", "20.0%", "1,234 L", "$10.50", "0.21".
// Not: item codes (RS9001), dates, phones, TPINs ("1000000002 · 14 days"),
// words, mixed text.
const NUM = /^[−\-+]?\s?(?:K|\$|USD|ZMW)?\s?\d[\d,]*(?:\.\d+)?\s?(?:%|L|kg)?$/i;
const BLANK = /^(?:|—|–|-|n\/a)$/i;

export function isNumericText(s) {
  const t = String(s == null ? '' : s).trim();
  return !BLANK.test(t) && NUM.test(t);
}

// rows: array of rows, each an array of cell texts (the first line of each
// cell; a second line such as "we owe" does not count). Returns the column
// indexes where every non-blank cell is a number and at least one is not
// blank. The first column (the row's name) is never treated as numbers.
export function numericColumns(rows) {
  const cols = new Map();
  for (const row of rows || []) {
    (row || []).forEach((cell, i) => {
      if (i === 0) return;
      const t = String(cell == null ? '' : cell).split('\n')[0].trim();
      if (BLANK.test(t)) return;
      const c = cols.get(i) || { num: 0, other: 0 };
      if (NUM.test(t)) c.num += 1; else c.other += 1;
      cols.set(i, c);
    });
  }
  return [...cols.entries()].filter(([, c]) => c.num > 0 && c.other === 0).map(([i]) => i).sort((a, b) => a - b);
}
