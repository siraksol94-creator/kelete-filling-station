// A ticket's litres and money. The one typed stays as typed; the other is
// worked out from the price, also when the price or grade changes after.
const num = (v) => Number(v) || 0;
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

export const litresFor = (amount, price) => (num(amount) > 0 && num(price) > 0 ? r2(num(amount) / num(price)).toFixed(2) : '');
export const amountFor = (litres, price) => (num(litres) > 0 && num(price) > 0 ? r2(num(litres) * num(price)).toFixed(2) : '');

const workOut = (t) => (t.typed === 'amount' ? { ...t, litres: litresFor(t.amount, t.price_per_litre) } : { ...t, amount: amountFor(t.litres, t.price_per_litre) });
export const typeLitres = (t, litres) => workOut({ ...t, litres, typed: 'litres' });
export const typeAmount = (t, amount) => workOut({ ...t, amount, typed: 'amount' });
export const setPrice = (t, price) => workOut({ ...t, price_per_litre: price });
export const setGrade = (t, id, price) => workOut({ ...t, fuel_grade_id: id, price_per_litre: price ? String(price) : t.price_per_litre });
