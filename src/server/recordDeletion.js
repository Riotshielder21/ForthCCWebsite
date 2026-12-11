import { Timestamp } from 'firebase-admin/firestore';
import { deletionAuditEntry } from '../utils/privacy.js';
import { auditEntry } from '../utils/auditLog.js';
import { deletionPaymentItems, deletionPaymentRecordUnclear, linkedSubscriptionIds, sharedDeletionItems, subscriptionSetupUnfinished } from '../utils/deletionPayments.js';
import { memberOrders } from './membershipTerms.js';

export async function deleteReportRecord({ db, kind, id, reason, admin, auditSecret, stopSubscriptionItems, resolveOrderPeople, readStock, limitedProductIds, dropHold }) {
  const collection = kind === 'orders' ? db.collection('orders') : kind === 'members' ? db.collection('memberships') : null;
  if (!collection || typeof id !== 'string' || !id || id.includes('/') || id.length > 1500) return { status: 400, error: 'Invalid report record.' };
  const reference = collection.doc(id);
  const initial = await reference.get();
  if (!initial.exists) return { status: 404, error: 'Record not found.' };
  const fields = initial.data();
  if (fields.itemActionPending) return { status: 409, error: 'An item action is unfinished. Resume it before deleting this order.' };
  const orders = kind === 'members' ? await memberOrders(db, id) : [initial];
  if (orders.some((order) => subscriptionSetupUnfinished(order.data()))) {
    return { status: 409, error: 'Subscription setup is unfinished. Resolve it before deleting this record.' };
  }
  const linkedQuery = db.collection('subscriptions').where(kind === 'orders' ? 'orderRefs' : 'membershipIds', 'array-contains', id);
  const linked = (await linkedQuery.get()).docs;
  const known = new Set(linked.map((document) => document.id));
  if (linkedSubscriptionIds(fields).some((subscriptionId) => !known.has(subscriptionId))) {
    return { status: 409, error: 'A linked subscription is missing from website records. Reconcile it before deleting this record.' };
  }
  if (linked.some((document) => deletionPaymentRecordUnclear(kind, id, document.data()))) {
    return { status: 409, error: 'A linked subscription has unclear payment items or status. Reconcile it before deleting this record.' };
  }
  const active = linked.filter((document) => document.data().status === 'active').map((document) => ({
    document, items: deletionPaymentItems(kind, id, document.data())
  })).filter((entry) => entry.items.length);
  if (active.some(({ document, items }) => sharedDeletionItems(kind, id, document.data(), items).length)) {
    return { status: 409, error: 'A recurring item also covers another member. Resolve it before deleting this member.' };
  }
  for (const { document } of active) {
    const current = await document.ref.get();
    if (!current.exists) return { status: 409, error: 'A subscription record disappeared. Reconcile it before deleting.' };
    const record = current.data();
    const ending = record.status === 'active' ? deletionPaymentItems(kind, id, record) : [];
    if (sharedDeletionItems(kind, id, record, ending).length) return { status: 409, error: 'A recurring item also covers another member. Resolve it before deleting this member.' };
    if (ending.length) await stopSubscriptionItems(document.ref, record, ending, admin, kind === 'members' ? 'cancel-member' : 'cancel-items',
      `${kind === 'members' ? 'Member' : 'Order'} record deleted: ${reason}`);
  }
  const result = await db.runTransaction(async (transaction) => {
    const document = await transaction.get(reference);
    if (!document.exists) return { status: 404, error: 'Record not found.' };
    const currentFields = document.data();
    if (currentFields.itemActionPending) return { status: 409, error: 'An item action is unfinished. Use Resume unfinished action under Purchased item actions before deleting this order.' };
    const currentOrders = kind === 'members' ? await memberOrders(db, id, transaction) : [document];
    if (currentOrders.some((order) => subscriptionSetupUnfinished(order.data()))) return { status: 409, error: 'Subscription setup is unfinished. Resolve it before deleting this record.' };
    const latest = (await transaction.get(linkedQuery)).docs;
    const latestIds = new Set(latest.map((entry) => entry.id));
    if (linkedSubscriptionIds(currentFields).some((subscriptionId) => !latestIds.has(subscriptionId))
      || latest.some((entry) => deletionPaymentRecordUnclear(kind, id, entry.data()))
      || latest.some((entry) => entry.data().status === 'active' && deletionPaymentItems(kind, id, entry.data()).length)) {
      return { status: 409, error: 'Recurring payments changed or could not be verified. Reload and retry deletion.' };
    }
    const orderPeople = kind === 'orders' ? (await resolveOrderPeople(db, currentFields)).people : undefined;
    const stock = kind === 'orders' ? await readStock(transaction, limitedProductIds(currentFields.items || [])) : [];
    stock.forEach((snapshot) => dropHold(transaction, snapshot, id));
    transaction.delete(reference);
    transaction.create(db.collection('auditLog').doc(), auditEntry({ kind: 'deletion', action: 'delete-record', reason, actor: admin, at: Timestamp.now(),
      ...deletionAuditEntry({ kind, id, fields: currentFields, orderPeople, secret: auditSecret }) }));
    return { status: 200, success: true };
  });
  return { ...result, ...(result.success ? { stoppedMonthly: active.map(({ document }) => ({ id: document.id })) } : {}) };
}
