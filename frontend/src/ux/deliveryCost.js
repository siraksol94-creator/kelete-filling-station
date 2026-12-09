// 2026-12-09 — New Fuel Delivery: a cost per litre to start from, taken only
// from the grade in the chosen tank. Kept free of React for the tests.
//   1. the last delivery of this grade from the chosen supplier
//   2. the last delivery of this grade from anyone (if it differs)
//   3. the grade's average cost (Fuel Grades / Item Details, re-averaged by
//      every delivery) — if it differs from both
// Newest first by delivery date, then by id. Nothing is suggested for another
// grade, so a petrol price is never offered for a diesel tank.
const r4 = (n) => Math.round(Number(n) * 10000) / 10000;

export function costSuggestions({ tank, supplierId, deliveries, grades, suppliers }) {
  if (!tank) return [];
  const gradeId = String(tank.fuel_grade_id ?? '');
  if (!gradeId) return [];
  const same = (deliveries || [])
    .filter((d) => String(d.fuel_grade_id ?? '') === gradeId && Number(d.cost_per_litre) > 0 && !d.deleted_at)
    .sort((a, b) => String(b.delivery_date || '').localeCompare(String(a.delivery_date || '')) || Number(b.id) - Number(a.id));
  const out = [];
  const add = (key, label, value, hint) => {
    const v = r4(value);
    if (!(v > 0) || out.some((o) => o.value === v)) return;
    out.push({ key, label, value: v, hint });
  };
  const nameOf = (id) => (suppliers || []).find((s) => String(s.id) === String(id))?.name;
  if (supplierId) {
    const fromThem = same.find((d) => String(d.supplier_id) === String(supplierId));
    if (fromThem) add('supplier', `Last from ${nameOf(supplierId) || fromThem.supplier_name || 'this supplier'}`, fromThem.cost_per_litre, `${fromThem.delivery_number || 'Delivery'} on ${fromThem.delivery_date}`);
  }
  if (same[0]) add('last', `Last delivery${same[0].supplier_name ? ` (${same[0].supplier_name})` : ''}`, same[0].cost_per_litre, `${same[0].delivery_number || 'Delivery'} on ${same[0].delivery_date}`);
  const grade = (grades || []).find((g) => String(g.id) === gradeId);
  if (grade && Number(grade.cost_price) > 0) add('average', `Average cost of ${grade.name || grade.code || 'this grade'}`, grade.cost_price, 'What the litres in stock cost on average');
  return out;
}
