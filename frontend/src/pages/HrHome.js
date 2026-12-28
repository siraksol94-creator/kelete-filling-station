// The HR & Payroll menu. Head Office gets the list of branches (and its own
// staff); a branch, or HQ looking into one branch's books, gets that book's HR.
import React from 'react';
import { isHqHost, getHqBranch } from '../services/api';
import HR from './HR';
import HqPayroll from './HqPayroll';

export default function HrHome() {
  return isHqHost() && !getHqBranch() ? <HqPayroll /> : <HR />;
}
