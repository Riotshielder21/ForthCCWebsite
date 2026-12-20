import test from 'node:test';
import assert from 'node:assert/strict';
import { orderLinePrice, priceChangeText, pricedLinePrice } from './linkPrices.js';

test('a replacement states the current and new price and how much it has gone up', () => {
  const next = pricedLinePrice([{ interval: 'year', yearlyAmount: 240, firstDebit: new Date('2027-03-01T00:00:00Z'), displayPrice: 48 }]);
  assert.deepEqual(priceChangeText('replace', { paidPence: 15500, interval: 'year' }, next), [
    'Your current price: £155.00 a year.',
    'New price: £240.00 a year from 1 March 2027 until you cancel.',
    'The price has gone up by £85.00 a year.'
  ]);
  const monthly = pricedLinePrice([{ interval: 'month', monthlyBilling: true, monthlyAmount: 15, firstDebit: new Date('2027-01-01T00:00:00Z') }]);
  assert.deepEqual(priceChangeText('restart', { paidPence: 1500, interval: 'month' }, monthly).length, 2, 'no rise sentence when the price is the same');
});

test('a renewal rise is measured from this year\'s full price, not a part-year payment', () => {
  const next = pricedLinePrice([{ clubYear: 2027, clubYearPart: 'next', displayPrice: 90 }]);
  assert.deepEqual(priceChangeText('renew', { paidPence: 5100, fullPence: 8500, interval: 'clubYear' }, next), [
    'Last year you paid £51.00 (full price £85.00).',
    'Next year\'s price: £90.00.',
    'The price has gone up by £5.00 a year.'
  ]);
  assert.deepEqual(priceChangeText('renew', { paidPence: 5100, interval: 'clubYear' }, next), ['Last year you paid £51.00.', 'Next year\'s price: £90.00.'],
    'without this year\'s full price, a part-year payment does not read as a rise');
  const autoRenew = pricedLinePrice([{ clubYearPart: 'next', interval: 'year', yearlyAmount: 25, displayPrice: 25, firstDebit: new Date('2028-03-01T00:00:00Z') }]);
  assert.deepEqual(priceChangeText('renew', { paidPence: 1500, fullPence: 2000, interval: 'clubYear' }, autoRenew), [
    'Last year you paid £15.00 (full price £20.00).',
    'Next year\'s price: £25.00, then £25.00 a year from 1 March 2028 until you cancel.',
    'The price has gone up by £5.00 a year.'
  ], 'an auto-renewing renewal pays next year now, then yearly');
});

test('stored order lines give the recurring amount for a subscription, otherwise the one-off price', () => {
  assert.deepEqual(orderLinePrice([{ interval: 'year', yearlyPence: 24000, pricePence: 4800 }]), { paidPence: 24000, interval: 'year' });
  assert.deepEqual(orderLinePrice([{ monthly: true, interval: 'month', monthlyPence: 3000, pricePence: 1200 }]), { paidPence: 3000, interval: 'month' });
  assert.deepEqual(orderLinePrice([{ clubYear: 2026, pricePence: 2500 }]), { paidPence: 2500, interval: 'clubYear' });
});
