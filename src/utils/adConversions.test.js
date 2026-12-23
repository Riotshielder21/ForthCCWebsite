import assert from 'node:assert/strict';
import test from 'node:test';
import { DONATION_ITEM_NAME, donationPurchaseEvent, shopPurchaseEvent } from './adConversions.js';

const receipt = {
  orderRef: 'FCC-1234', payerEmail: 'payer@example.com', total: 57.5,
  people: [{ name: 'Alex Paddler', email: 'alex@example.com', details: [{ label: 'Date of birth', value: '2010-01-01' }],
    memberships: [{ name: 'Junior membership', personNames: ['Alex Paddler'], price: 40 }],
    addOns: [{ name: 'Club hoodie', price: 12.5 }], events: [] }],
  otherItems: [{ name: 'Gift voucher', price: 5 }]
};

test('a paid order sends its reference, total and item names and prices, and no personal details', () => {
  const event = shopPurchaseEvent(receipt);
  assert.deepEqual(event, {
    transaction_id: 'FCC-1234', value: 57.5, currency: 'GBP',
    items: [{ item_name: 'Junior membership', price: 40, quantity: 1 }, { item_name: 'Club hoodie', price: 12.5, quantity: 1 },
      { item_name: 'Gift voucher', price: 5, quantity: 1 }]
  });
  assert.doesNotMatch(JSON.stringify(event), /Alex|example\.com|2010/);
});

test('free or unreferenced orders are not conversions', () => {
  assert.equal(shopPurchaseEvent({ ...receipt, total: 0 }), null);
  assert.equal(shopPurchaseEvent({ ...receipt, orderRef: '' }), null);
  assert.equal(shopPurchaseEvent(null), null);
});

test('a donation is a separate item keyed by its JustGiving reference, and needs an amount', () => {
  assert.deepEqual(donationPurchaseEvent({ donationId: '987', amount: 25 }), {
    transaction_id: 'JG-987', value: 25, currency: 'GBP',
    items: [{ item_name: DONATION_ITEM_NAME, item_category: 'Donation', price: 25, quantity: 1 }]
  });
  assert.equal(donationPurchaseEvent({ donationId: '987', amount: null }), null);
});
