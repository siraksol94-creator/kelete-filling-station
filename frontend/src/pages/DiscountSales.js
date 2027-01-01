import React from 'react';
import { TicketsPage } from './CreditSales';

// Discount Sales — fuel sold at a cut price. Customer is optional (walk-in
// allowed) and the ticket is saved paid: no receivable is created. Shares the
// whole TicketsPage implementation; the method prop flips the per-line
// Disc K/L column and the gross/discount/net summary on.
export default function DiscountSales() {
  return <TicketsPage method="Discount" />;
}
