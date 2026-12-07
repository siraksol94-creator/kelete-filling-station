// The Fuel | Shop | Whole station switch (ux/viewScope.js). Shown only where
// there is a choice (a fuel station); a shop is always "Shop". The choice is
// remembered per screen on this device — a convenience, never required.
import React, { useState } from 'react';
import { FiDroplet, FiShoppingBag, FiGrid } from 'react-icons/fi';
import { useCurrency } from '../context/CurrencyContext';
import { isHqHost } from '../services/api';
import { branchKind } from './branchType';
import { SCOPE_LABEL, scopesFor, pickScope } from './viewScope';

const ICON = { fuel: <FiDroplet aria-hidden="true" />, shop: <FiShoppingBag aria-hidden="true" />, station: <FiGrid aria-hidden="true" /> };
const keyOf = (screen) => `kelete.scope.${screen}`;
const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode etc. */ } };

// → [scope, setScope, kind, scopes]
export function useScope(screen) {
  const { businessType } = useCurrency();
  const kind = branchKind({ hq: isHqHost(), businessType });
  const [wanted, setWanted] = useState(() => read(keyOf(screen)));
  const scope = pickScope(kind, wanted);
  const setScope = (s) => { setWanted(s); write(keyOf(screen), s); };
  return [scope, setScope, kind, scopesFor(kind)];
}

export default function ScopeSwitch({ scope, setScope, scopes, label = 'Show' }) {
  if (!scopes || scopes.length < 2) return null;
  return (
    <div className="k-scope" role="radiogroup" aria-label={label}>
      {scopes.map((s) => (
        <button key={s} type="button" role="radio" aria-checked={scope === s}
          className={`k-scope-btn is-${s}${scope === s ? ' is-on' : ''}`} onClick={() => setScope(s)}>
          {ICON[s]} {SCOPE_LABEL[s]}
        </button>
      ))}
    </div>
  );
}
