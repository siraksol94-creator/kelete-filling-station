import React, { useLayoutEffect, useRef } from 'react';
import { cleanNumber, groupDigits, caretAfter, significantCount } from './numberEntry';

// 2026-12-09 — a number box that groups digits as they are typed (1,000,000)
// and can show what the number is in front or behind it: K for money, L for
// litres. onChange gets the plain number string ("1000000.5").
//   <NumberField value={form.litres} onChange={(v) => setForm({ ...form, litres: v })} suffix="L" />
export default function NumberField({ value, onChange, decimals = 2, prefix, suffix, style, className, wrapClassName, readOnly, disabled, ...rest }) {
  const ref = useRef(null);
  const caret = useRef(null);
  const shown = groupDigits(value == null ? '' : String(value));

  useLayoutEffect(() => {
    if (caret.current == null || !ref.current || document.activeElement !== ref.current) return;
    const pos = caretAfter(ref.current.value, caret.current);
    try { ref.current.setSelectionRange(pos, pos); } catch (_) { /* not a text box */ }
    caret.current = null;
  });

  const handle = (e) => {
    const text = e.target.value;
    const at = e.target.selectionStart ?? text.length;
    const raw = cleanNumber(text, decimals);
    caret.current = significantCount(text, at);
    if (onChange) onChange(raw);
  };

  const pad = (side) => (side ? `${Math.max(1, String(side).length) * 9 + 20}px` : undefined);
  const input = (
    <input
      ref={ref}
      type="text"
      inputMode={decimals > 0 ? 'decimal' : 'numeric'}
      autoComplete="off"
      value={shown}
      onChange={readOnly || disabled ? undefined : handle}
      readOnly={readOnly}
      disabled={disabled}
      className={className}
      style={{ ...style, ...(prefix ? { paddingLeft: pad(prefix) } : null), ...(suffix ? { paddingRight: pad(suffix) } : null), fontVariantNumeric: 'tabular-nums' }}
      {...rest}
    />
  );
  if (!prefix && !suffix) return input;
  return (
    <span className={`k-numf${wrapClassName ? ` ${wrapClassName}` : ''}`}>
      {prefix && <span className="k-numf-pre" aria-hidden="true">{prefix}</span>}
      {input}
      {suffix && <span className="k-numf-suf" aria-hidden="true">{suffix}</span>}
    </span>
  );
}
