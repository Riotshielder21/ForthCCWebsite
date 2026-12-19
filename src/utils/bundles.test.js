import assert from 'node:assert/strict';
import test from 'node:test';
import { bundleLines, bundleProducts, checkoutChargeLines } from './bundles.js';
import { retryBasket } from './failedPayments.js';
import { calculateCart, expandClubYearLines } from './pricing.js';
import { withMembershipAutoRenew } from './pricing.js';
import { bundleGiftLine, redeemedBundleLines } from './bundleGifts.js';
import { entitlementFor, termEntitlements } from './membershipTerms.js';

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

test('non-recurring bundles charge once, expire at the term end and leave separate subscriptions recurring', () => {
  const monthly = { ...bundle, bundleTerm: 'monthly', bundleRecurring: false, basePrice: 1 };
  const date = new Date('2026-10-20T12:00:00Z');
  const lines = bundleLines(monthly, bundleProducts(monthly, products), selection, date);
  const priced = calculateCart(expandClubYearLines([...lines, { ...products[2], lineId: 'separate' }]), false, null, date);
  assert.equal(priced.items[0].displayPrice, 9.67);
  assert.equal(priced.items[0].interval, undefined);
  assert.equal(priced.items[0].monthlyAmount, undefined);
  assert.equal(priced.items[0].accessEndsAt.toISOString(), '2026-11-01T00:00:00.000Z');
  assert.equal(priced.items[2].interval, 'month');
  assert.match(priced.items[0].label, /no renewal/);
  assert.equal(entitlementFor(priced.items[0], 'order', date).expiresAt.toISOString(), '2026-11-01T00:00:00.000Z');
  const term = { clubYear: 2026, items: [entitlementFor(priced.items[0], 'order', date)] };
  assert.equal(termEntitlements([term], date).length, 1);
  assert.equal(termEntitlements([term], new Date('2026-11-01T00:00:00Z')).length, 0);
  assert.throws(() => bundleLines(monthly, products.slice(0, 2), { ...selection, clubYearChoice: 'next' }, date), /calendar month/);
  assert.throws(() => bundleLines(monthly, products.slice(0, 2), { ...selection, clubYearChoice: undefined }, new Date('2027-02-20T12:00:00Z')), /calendar month/);
  assert.throws(() => bundleProducts(monthly, products, { ...selection, bundleItems: monthly.bundleItems,
    bundleTerm: 'monthly', bundleRecurring: true }), /has changed/);
  const membership = { id: 'membership', category: 'MEMBERSHIP', lineId: 'member', type: 'annual-oneoff',
    pricingMode: 'fixed', basePrice: 30, bundle: { recurring: false, term: 'annual' } };
  assert.equal(calculateCart(withMembershipAutoRenew([membership], [{ lineIds: ['member'] }], true, date), true, null, date).items[0].interval, undefined);
});

test('gift purchase charges the full term without access; redemption is free and never recurring', () => {
  const gift = { ...bundle, bundleGiftEnabled: true, basePrice: 10 };
  const giftSelection = { ...selection, bundleItems: gift.bundleItems, bundleTerm: gift.bundleTerm };
  const date = new Date('2026-12-19T12:00:00Z');
  const purchased = bundleGiftLine(gift, products, giftSelection, date);
  assert.equal(purchased.basePrice, 130);
  assert.equal(purchased.type, 'voucher');
  assert.equal(purchased.bundle, undefined);
  assert.equal(calculateCart([purchased], false, null, date).recurringSchedule.length, 0);
  const redeemed = redeemedBundleLines(purchased.bundleGift, products, { ...giftSelection, bundleRecurring: false, giftCode: 'code' }, date);
  const priced = calculateCart(expandClubYearLines(redeemed), false, null, date);
  assert.equal(priced.total, 0);
  assert.equal(priced.recurringSchedule.length, 0);
  assert.equal(priced.items[0].accessEndsAt.toISOString(), '2027-03-01T00:00:00.000Z');
  assert.throws(() => bundleGiftLine(bundle, products, selection, date), /cannot be bought as a gift/);
  assert.throws(() => bundleProducts(gift, [products[0], { ...products[1], category: 'VOUCHERS' }]), /cannot contain/);
});
