import test from 'node:test';
import assert from 'node:assert/strict';
import { replacementSummary } from './replacementSummary.js';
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
