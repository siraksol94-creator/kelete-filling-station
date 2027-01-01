import React from 'react';
import { TicketsPage } from './CreditSales';

// Internal Use — fuel drawn for the station's own consumption (genset,
// workshop, staff vehicles, demos). No cash, no receivable; the stock is
// still dropped by the nozzle close, and the drawer deducts the amount.
export default function InternalUse() {
  return <TicketsPage method="Internal" />;
}
