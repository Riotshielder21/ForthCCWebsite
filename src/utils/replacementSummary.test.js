import test from 'node:test';
import assert from 'node:assert/strict';
import { replacementEmailDetails, replacementSummary } from './replacementSummary.js';
import { calculateCart } from './pricing.js';

const march = '2027-03-01T00:00:00.000Z';
const yearlyLine = { displayPrice: 48, yearlyAmount: 180, firstDebit: march };

test('a yearly replacement paid past 1 March saves the card and credits the overlap at the new annualised price', () => {
  const [blue] = calculateCart([{ category: 'SUBSCRIPTIONS', pricingMode: 'subscription', basePrice: 25, hasAnnualDiscount: true }],
    true, null, new Date('2026-12-20T12:00:00Z')).items;
  const summary = replacementSummary({ interval: 'year', credit: { cardOnly: true, paidPence: 15500, paidUntil: '2027-03-15T00:00:00.000Z',
    unusedDays: 84, coveredDays: 14, nextYearDays: 366, firstChargeAt: march } }, blue);
  assert.deepEqual([summary.nowPence, summary.creditPence], [0, 689]);
  assert.deepEqual(summary.lines, [
    'Original cost: £155.00 a year',
    'Paid until 15 March 2027: 84 days remaining',
    '14 days in the new club year from 1 March 2027',
    'Credit: £6.89 (14 days at £180.00 a year)',
    'Cost for next year: £173.11 on 1 March 2027 (£180.00 less credit)'
  ]);
  assert.equal(summary.label, '£180.00 a year from 1 March 2027');
});

test('a yearly replacement ending before 1 March pays only for the gap at the new price, capped at the line price', () => {
  const credit = { cardOnly: false, paidPence: 15500, paidUntil: '2027-02-01T00:00:00.000Z', unusedDays: 42, gapDays: 28, yearDays: 365 };
  const gap = replacementSummary({ interval: 'year', credit }, yearlyLine);
  assert.equal(gap.nowPence, 1381, '28 days of £180 over 365');
  assert.deepEqual(gap.lines.slice(2), [
    'Not paid into the new club year: 28 days to cover to 1 March 2027',
    'Cost to cover 28 days: £13.81 today (at £180.00 a year)',
    'Cost for next year: £180.00 on 1 March 2027'
  ]);
  assert.equal(replacementSummary({ interval: 'year', credit: { ...credit, gapDays: 300 } }, yearlyLine).nowPence, 4800);
});

test('monthly credit is the unused days at the new monthly price annualised; any excess carries to later payments', () => {
  const summary = replacementSummary({ interval: 'month', credit: { paidPence: 3000, paidUntil: '2027-01-15T00:00:00.000Z', unusedDays: 40, yearDays: 365 } },
    { displayPrice: 15, monthlyAmount: 15 });
  assert.deepEqual([summary.nowPence, summary.creditPence], [0, 1973], '40 days of £15 × 12 over 365');
  assert.deepEqual(summary.lines.slice(2), ['Credit: £19.73 (40 days at £15.00 a month)', 'Cost today: £0.00 (£15.00 less credit)',
    '£4.73 more credit comes off your next payments']);
});

test('the invitation email lists the link\'s points from the website price, including the volunteer rate', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const products = [{ id: 'blue-sub', name: 'Blue', category: 'SUBSCRIPTIONS', pricingMode: 'subscription', allowMonthly: true, hasAnnualDiscount: true, basePrice: 25 },
    { id: 'gold-sub', name: 'Gold', category: 'SUBSCRIPTIONS', pricingMode: 'subscription', allowMonthly: true, hasAnnualDiscount: true, basePrice: 30 }];
  const tiers = [{ id: '40', hours: 40, monthlyDiscount: 0, monthlyCap: 15, freeProductIds: [] }];
  const yearly = replacementEmailDetails({ products, productId: 'blue-sub', now, plan: { interval: 'year', cardOnly: true, paidPence: 15500,
    paidUntil: Date.parse('2027-03-15T00:00:00Z') / 1000, unusedDays: 84, coveredDays: 14, nextYearDays: 366, firstChargeAt: march } });
  assert.equal(yearly.creditPence, 689);
  assert.equal(yearly.lines.at(-1), 'Up £25.00 a year from your current £155.00 a year');
  const monthly = replacementEmailDetails({ products, tiers, productId: 'gold-sub', volunteerHours: 40, now, plan: { interval: 'month', paidPence: 1500,
    paidUntil: Date.parse('2027-01-10T00:00:00Z') / 1000, unusedDays: 20, yearDays: 365 } });
  assert.equal(monthly.lines[2], 'Credit: £9.86 (20 days at £15.00 a month)');
  assert.equal(monthly.lines.at(-1), 'No change from your current £15.00 a month');
});
