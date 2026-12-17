import { activeSubscriptionItems } from './subscriptions.js';

export const subscriptionSetupUnfinished = (order) => Boolean(order.subscriptionPlan && order.subscriptionPlan.status !== 'active');

export const linkedSubscriptionIds = (fields) => [...new Set([
  fields.stripeSubscriptionId, fields.stripeMembershipSubscriptionId,
  ...(Array.isArray(fields.stripeSubscriptionIds) ? fields.stripeSubscriptionIds : []),
  ...(Array.isArray(fields.subscriptionIds) ? fields.subscriptionIds : [])
].filter(Boolean))];

const appliesTo = (kind, id, record, item) => kind === 'orders'
  ? (item.orderRef || record.orderRef) === id
  : (item.membershipIds || record.membershipIds || []).includes(id);

export const deletionPaymentItems = (kind, id, record) => activeSubscriptionItems(record).filter((item) => appliesTo(kind, id, record, item));

export const deletionPaymentRecordUnclear = (kind, id, record) => {
  if (!['active', 'cancelled'].includes(record.status)) return true;
  if (record.status === 'cancelled') return false;
  const items = (record.items || []).filter((item) => appliesTo(kind, id, record, item));
  return !items.length || items.some((item) => !['active', 'cancelled'].includes(item.status));
};

export const sharedDeletionItems = (kind, id, record, items) => kind === 'members'
  ? items.filter((item) => (item.membershipIds || record.membershipIds || []).some((memberId) => memberId !== id))
  : [];
