import assert from 'node:assert/strict';
import test from 'node:test';
import { bundleLines, bundleProducts, checkoutChargeLines } from './bundles.js';
import { retryBasket } from './failedPayments.js';
import { calculateCart, expandClubYearLines } from './pricing.js';

const now = new Date('2026-03-01T12:00:00Z');
const products = [
  { id: 'hire', name: 'Kit hire', category: 'SERVICES', pricingMode: 'subscription', allowMonthly: true, basePrice: 10 },
  { id: 'tee', name: 'Club tee', category: 'MERCHANDISE', pricingMode: 'fixed', basePrice: 20 },
  { id: 'coaching', name: 'Coaching', category: 'SUBSCRIPTIONS', pricingMode: 'subscription', allowMonthly: true, basePrice: 8 }
];
const bundle = { id: 'starter', name: 'Starter', category: 'BUNDLES', bundleTerm: 'annual', bundleItems: ['hire', 'tee'], basePrice: 10.01 };
const selection = { lineId: 'purchase', bundleSizes: { tee: 'M' }, clubYearChoice: 'this' };

test('one annual bundle charge lists each item and allocates its discount without changing renewals', () => {
  const lines = bundleLines(bundle, bundleProducts(bundle, products), selection, now);
  const parts = expandClubYearLines([...lines, { ...products[2], lineId: 'separate' }]);
  const priced = calculateCart(parts, false, null, now);
  assert.deepEqual(priced.items.map((item) => item.interval), ['year', undefined, 'month']);
  assert.equal(priced.items[0].yearlyAmount, 120);
  assert.equal(priced.bundleDiscountValue, 10.01);
  assert.deepEqual(priced.items.slice(0, 2).map((item) => item.displayPrice), [111.42, 18.57]);
  const stored = priced.items.map((item) => ({ ...item, pricePence: Math.round(item.displayPrice * 100) }));
  assert.deepEqual(checkoutChargeLines(stored)[0], {
    lineId: 'purchase', name: 'Starter (annual bundle)', description: 'Kit hire, Club tee (M)', pricePence: 12999
  });
  assert.equal(checkoutChargeLines(stored).length, 2);
});

test('monthly bundles override the basket terms, cap the discount at checkout and reject incompatible components', () => {
  const monthly = { ...bundle, bundleTerm: 'monthly', basePrice: 100 };
  const lines = bundleLines(monthly, bundleProducts(monthly, products), selection, now);
  const priced = calculateCart(expandClubYearLines(lines), true, null, now);
  assert.equal(priced.total, 0);
  assert.equal(priced.items[0].monthlyAmount, 10);
  assert.equal(priced.items[0].interval, 'month');
  assert.throws(() => bundleProducts(monthly, [{ ...products[0], allowMonthly: false }, products[1]]), /billing terms/);
  assert.throws(() => bundleProducts(bundle, [products[0], { ...products[1], active: false }]), /unavailable/);
  assert.throws(() => bundleLines(bundle, bundleProducts(bundle, products), { ...selection, clubYearChoice: 'both' }, now), /club year/);
});

test('a failed payment restores the whole bundle, its sizes and its person assignments', () => {
  const lines = bundleLines(bundle, bundleProducts(bundle, products), selection, now);
  const stored = calculateCart(expandClubYearLines(lines), true, null, now).items;
  const order = { items: stored, people: [{ id: 'member', lineIds: [stored[0].lineId] }] };
  const retry = retryBasket(order, 2026);
  assert.deepEqual(retry.items, [{
    id: 'starter', ...selection, bundleTerm: 'annual', bundleItems: ['hire', 'tee']
  }]);
  assert.deepEqual(retry.people[0].lineIds, [stored[0].lineId]);
  assert.deepEqual(retryBasket(order, 2027), { items: [], people: [] });
});
