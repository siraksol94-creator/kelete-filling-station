import React from 'react';
import { TicketsPage } from './CreditSales';

// RTT — Return To Tank. A regulatory calibration test: fuel is pumped out
// through a nozzle and then poured back into the same tank. The nozzle
// close drops the stock; saving the RTT ticket posts a matching
// return_to_tank movement (+litres) so the tank volume nets to zero, and
// the drawer deducts the amount (no cash).
export default function RttReturns() {
  return <TicketsPage method="RTT" />;
}
