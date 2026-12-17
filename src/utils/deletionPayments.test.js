import test from 'node:test';
import assert from 'node:assert/strict';
import { deletionPaymentItems, deletionPaymentRecordUnclear, linkedSubscriptionIds, sharedDeletionItems, subscriptionSetupUnfinished } from './deletionPayments.js';

test('deletion identifies linked subscriptions and only the selected record’s active items', () => {
  const record = { orderRef: 'O1', membershipIds: ['M1', 'M2'], items: [
    { lineId: 'one', status: 'active', membershipIds: ['M1'], orderRef: 'O1' },
    { lineId: 'shared', status: 'active', membershipIds: ['M1', 'M2'], orderRef: 'O2' },
    { lineId: 'ended', status: 'cancelled', membershipIds: ['M1'], orderRef: 'O1' }
  ] };
  assert.deepEqual(linkedSubscriptionIds({ stripeSubscriptionId: 'sub_1', subscriptionIds: ['sub_1', 'sub_2'] }), ['sub_1', 'sub_2']);
  const memberItems = deletionPaymentItems('members', 'M1', record);
  assert.deepEqual(memberItems.map((item) => item.lineId), ['one', 'shared']);
  assert.deepEqual(sharedDeletionItems('members', 'M1', record, memberItems).map((item) => item.lineId), ['shared']);
  assert.deepEqual(deletionPaymentItems('orders', 'O1', record).map((item) => item.lineId), ['one']);
});

test('unfinished or failed subscription setup prevents deletion and erasure', () => {
  for (const status of ['pending', 'failed']) assert.equal(subscriptionSetupUnfinished({ subscriptionPlan: { status } }), true);
  assert.equal(subscriptionSetupUnfinished({ subscriptionPlan: { status: 'active' } }), false);
  assert.equal(subscriptionSetupUnfinished({}), false);
});

test('unclear active subscription records cannot be treated as stopped', () => {
  assert.equal(deletionPaymentRecordUnclear('members', 'M1', { status: 'active', items: [] }), true);
  assert.equal(deletionPaymentRecordUnclear('members', 'M1', { status: 'active', items: [{ membershipIds: ['M1'] }] }), true);
  assert.equal(deletionPaymentRecordUnclear('members', 'M1', { status: 'cancelled', items: [] }), false);
});
