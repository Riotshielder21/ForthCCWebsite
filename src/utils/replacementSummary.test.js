import test from 'node:test';
import assert from 'node:assert/strict';
import { replacementPriceText, replacementSummary } from './replacementSummary.js';
import { calculateCart } from './pricing.js';

const march = '2027-03-01T00:00:00.000Z';
const yearlyLine = { displayPrice: 48, yearlyAmount: 240, firstDebit: march };

test('a yearly replacement paid past 1 March saves the card and takes the overlap off the first payment', () => {
  const [blue] = calculateCart([{ category: 'SUBSCRIPTIONS', pricingMode: 'subscription', basePrice: 25, hasAnnualDiscount: true }],
    true, null, new Date('2026-12-20T12:00:00Z')).items;
  const summary = replacementSummary({ interval: 'year', credit: { cardOnly: true, creditPence: 595, coveredDays: 14, firstChargeAt: march } }, blue);
  assert.equal(summary.nowPence, 0);
  assert.match(summary.text[1], /covers 14 days after 1 March 2027, so £5\.95 comes off .*£174\.05 on 1 March 2027, then £180\.00 every 1 March/);
});

test('a yearly replacement ending before 1 March pays only for the gap, capped at the line price', () => {
  const gap = replacementSummary({ interval: 'year', credit: { cardOnly: false, creditPence: 0, gapDays: 28, yearDays: 365 } }, yearlyLine);
  assert.equal(gap.nowPence, 1841);
  assert.match(gap.text[0], /£18\.41 for the 28 days/);
  const long = replacementSummary({ interval: 'year', credit: { cardOnly: false, creditPence: 0, gapDays: 200, yearDays: 365 } }, yearlyLine);
  assert.equal(long.nowPence, 4800);
});

test('monthly credit comes off today and any excess carries to later payments', () => {
  const summary = replacementSummary({ interval: 'month', credit: { creditPence: 2000, unusedDays: 40 } }, { displayPrice: 15 });
  assert.equal(summary.nowPence, 0);
  assert.match(summary.text[0], /£20\.00 of credit .* and £5\.00 more comes off your next payments/);
});

test('the invitation email compares the current price with the website price, including the volunteer rate', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const products = [{ id: 'blue-sub', name: 'Blue', category: 'SUBSCRIPTIONS', pricingMode: 'subscription', allowMonthly: true, hasAnnualDiscount: true, basePrice: 25 },
    { id: 'gold-sub', name: 'Gold', category: 'SUBSCRIPTIONS', pricingMode: 'subscription', allowMonthly: true, hasAnnualDiscount: true, basePrice: 30 }];
  const tiers = [{ id: '40', hours: 40, monthlyDiscount: 0, monthlyCap: 15, freeProductIds: [] }];
  assert.equal(replacementPriceText({ products, productId: 'blue-sub', interval: 'year', paidPence: 15500, now }),
    'Your current price: £155.00 a year. New price: £180.00 a year from 1 March 2027 until you cancel. The price has gone up by £25.00 a year.');
  assert.equal(replacementPriceText({ products, tiers, productId: 'gold-sub', interval: 'month', volunteerHours: 40, paidPence: 1500, now }),
    'Your current price: £15.00 a month. New price: £15.00 a month from 1 January 2027 until you cancel.');
});
