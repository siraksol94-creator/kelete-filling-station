// Gratuity as the screens show it. The sum itself is done on the server
// (backend/services/hrGratuity.js).
import { kwacha, periodLabel, dayLabel } from './hrModel';

const c2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export const GRATUITY_STATUS = { Requested: ['Waiting for HQ', 'is-draft'], ToPay: ['With Accounts', 'is-draft'], Paid: ['Paid', 'is-final'], Declined: ['Declined', 'is-returned'] };

// "K96,000.00 basic × 25%"
export const working = (g) => `${kwacha(g.basic)} basic × ${g.percent}%`;

// ["Dec 2026", ...] shortened: the first two, then how many more.
export function missingText(periods) {
  if (!periods?.length) return '';
  const names = periods.slice(0, 2).map(periodLabel), more = periods.length - names.length;
  return `No paid payroll for ${names.join(more ? ', ' : ' and ')}${more ? ` and ${more} more` : ''}`;
}

// What the person gets once Accounts has typed the tax; null while it cannot be paid.
export function netAfterTax(amount, tax) {
  const text = String(tax ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text) || Number(text) >= Number(amount)) return null;
  return c2(amount - Number(text));
}

// Everyone's parts in one list: what is due first, then by date.
export function partRows(people) {
  const rank = { due: 0, building: 1, later: 2 };
  return (people || []).flatMap((p) => p.parts.map((x) => ({ ...x, person: p })))
    .sort((a, b) => rank[a.state] - rank[b.state] || a.to.localeCompare(b.to) || a.person.name.localeCompare(b.person.name));
}
export const endsSoon = (part, today, days = 60) => part.state === 'building' && (Date.parse(part.to) - Date.parse(today)) / 86400000 <= days;

// One line under the staff form: what a full contract comes to at today's salary.
export function contractSummary(f) {
  const basic = Number(f.basic_salary), pct = Number(f.gratuity_percent ?? 25);
  if (!(basic > 0) || !(pct > 0) || !f.contract_start || !f.contract_end || f.contract_end <= f.contract_start) return '';
  const [y, m] = f.contract_start.split('-').map(Number), next = new Date(Date.parse(`${f.contract_end}T00:00:00Z`) + 86400000);
  const months = (next.getUTCFullYear() - y) * 12 + (next.getUTCMonth() + 1 - m);
  if (months < 1) return '';
  return `About ${kwacha(c2(basic * months * pct / 100))} for the whole contract: ${kwacha(basic)} × ${months} months × ${pct}%, before tax.${pct < 25 ? ' Zambian fixed contracts normally need at least 25%. Check this with your accountant.' : ''}`;
}
export const partLabel = (g) => `${dayLabel(g.from || g.from_date)} to ${dayLabel(g.to || g.to_date)}`;
