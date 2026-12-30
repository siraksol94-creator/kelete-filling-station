// Users → Permissions: every page in the menu can be given or taken away there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FUEL_PAGES, PAGE_GROUPS, filterGroupsForContext, expandOldPerms, pagesInRoutes, allPageGroups } from '../../src/ux/permissionPages';

const keys = (isHq, opts) => filterGroupsForContext(PAGE_GROUPS, isHq, opts).flatMap((g) => g.pages.map((p) => p.key));

test('fuel can be given at a fuel station, not at a shop or for head office', () => {
  for (const k of FUEL_PAGES) {
    assert.ok(keys(false).includes(k), k);
    assert.ok(!keys(false, { forecourt: false }).includes(k), k);
    assert.ok(!keys(true).includes(k), k);
  }
  assert.ok(!keys(false).includes('Fuel'), 'the old single right is not offered');
});

test('Currency Rates is listed only where two currencies are used', () => {
  assert.ok(!keys(false).includes('FxRates'));
  assert.ok(keys(false, { dualCurrency: true }).includes('FxRates'));
});

test('Account Receivables and Customers are listed at HQ and at a branch', () => {
  for (const isHq of [true, false]) {
    assert.ok(keys(isHq).includes('AccountReceivables'));
    assert.ok(keys(isHq).includes('Customers'));
  }
});

test('a switched-off page is listed only for someone who still has it', () => {
  for (const [k, isHq] of [['VATReport', false], ['EmptyVouchers', false], ['HQVatReport', true], ['HQDeposits', true]]) {
    assert.ok(!keys(isHq).includes(k), k);
    assert.ok(keys(isHq, { held: [`${k}:View`] }).includes(k), k);
  }
});

test('old-style Fuel and HR rights are kept when permissions are opened and saved', () => {
  const all = (p) => ['View', 'Add', 'Edit', 'Delete'].map((a) => `${p}:${a}`);
  assert.deepEqual(expandOldPerms(['Fuel', 'HR']), [...FUEL_PAGES.flatMap(all), ...all('HR')]);
  assert.deepEqual(expandOldPerms(['Fuel:View']), FUEL_PAGES.map((p) => `${p}:View`), 'the old right becomes a tick on each page');
  assert.deepEqual(expandOldPerms(['FuelTanks:View']), ['FuelTanks:View']);
});

const root = () => [process.cwd(), path.join(process.cwd(), 'frontend')].find((d) => fs.existsSync(path.join(d, 'src/App.js')));

test('a new page gets its own tick without being listed by hand', () => {
  const HqRoute = () => null;
  const el = (type, props) => ({ type, props });
  const perm = (key) => el('PermRoute', { perms: [key, `${key}:View`, `${key}:Add`], children: el('Page', {}) });
  const routes = el('Routes', { children: [
    el('Route', { path: '/', element: el('Layout', {}), children: [
      el('Route', { path: 'fuel/car-wash', element: perm('CarWash') }),
      el('Route', { path: 'hq/tyre-report', element: el(HqRoute, { children: perm('HQTyres') }) }),
      el('Route', { path: 'stock/items', element: perm('Items') }),
      el('Route', { path: 'stock/grn', element: perm('GRN') }),
    ] }),
  ] });
  const groups = allPageGroups(pagesInRoutes(routes, HqRoute));
  assert.deepEqual(groups.at(-1), { group: 'New pages', pages: [
    { key: 'CarWash', label: 'Car wash', context: 'both' },
    { key: 'HQTyres', label: 'Tyre report', context: 'hq' },
  ] });
  const shown = (isHq) => filterGroupsForContext(groups, isHq).flatMap((g) => g.pages.map((p) => p.key));
  assert.ok(shown(false).includes('CarWash') && !shown(false).includes('HQTyres') && shown(true).includes('HQTyres'));
  assert.equal(allPageGroups([]), PAGE_GROUPS);
});

test('every page asks for a right, and any one tick of its row opens it', () => {
  const app = fs.readFileSync(path.join(root(), 'src/App.js'), 'utf8');
  // Open to everyone who signs in, or no page of their own.
  const OPEN = ['/customer-display', '/login', '/setup', '/', 'messages', 'no-access', '*'];
  const listed = new Set(PAGE_GROUPS.flatMap((g) => g.pages.filter((p) => !p.retired).map((p) => p.key)));
  const bad = [];
  const opens = new Set();
  let seen = 0;
  for (const line of app.split('\n')) {
    const m = /<Route\s+path="([^"]+)"(.*)/.exec(line);
    if (!m || OPEN.includes(m[1]) || /element=\{<Navigate /.test(m[2])) continue;
    seen += 1;
    if (!/<PermRoute (perms=\{\[|allAccessOnly|adminOnly)/.test(m[2])) { bad.push(`${m[1]}: no right`); continue; }
    const perms = [...((/perms=\{\[(.*?)\]\}/.exec(m[2]) || [])[1] || '').matchAll(/'([^']+)'/g)].map((x) => x[1]);
    perms.forEach((k) => opens.add(k));
  }
  assert.ok(seen > 50, `only ${seen} pages found`);
  // These add a tab to a page that has its own tick.
  for (const key of listed) {
    if (['PvTypes', 'APPaid', 'APAll'].includes(key)) continue;
    for (const a of ['View', 'Add', 'Edit', 'Delete']) if (!opens.has(`${key}:${a}`)) bad.push(`${key}:${a} opens nothing`);
  }
  assert.deepEqual(bad, []);
});

test('every page shown in the side menu is on the Permissions screen', () => {
  const menu = fs.readFileSync(path.join(root(), 'src/components/Layout.js'), 'utf8');
  const missing = new Set();
  const atBranch = keys(false, { dualCurrency: true });
  let seen = 0;
  // Menu entries look like: {hq && hasPageAccess('X') && ( — `false &&` is off.
  for (const line of menu.split('\n')) {
    const m = /^\s*\{(.*?)hasPageAccess\('(\w+)'\) && \(\s*$/.exec(line);
    if (!m || /\bfalse &&/.test(m[1])) continue;
    seen += 1;
    const [, cond, key] = m;
    const atBranchOnly = /!hq/.test(cond);
    const atHqOnly = /(^|[^!])\bhq &&/.test(cond) || /!branchOnly/.test(cond);
    if (atBranchOnly && atHqOnly) continue; // can never show
    if (!atBranchOnly && !keys(true).includes(key)) missing.add(`HQ: ${key}`);
    if (!atHqOnly && !atBranch.includes(key)) missing.add(`branch: ${key}`);
  }
  assert.ok(seen > 20, `only ${seen} menu entries found`);
  assert.deepEqual([...missing], []);
});
