import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { assertLocalFirebase } from '../src/utils/localFirebase.js';
import { deleteReportRecord } from '../src/server/recordDeletion.js';

const projectId = 'demo-fcc-deletion-tests';
assertLocalFirebase({ ...process.env, GCLOUD_PROJECT: projectId });
const app = initializeApp({ projectId }, 'deletion-tests');
const db = getFirestore(app);
const prefix = Date.now().toString(36);
const member = `${prefix}-member`, other = `${prefix}-other`, order = `${prefix}-order`, subscription = `sub_${prefix}`;
const admin = { uid: `admin-${prefix}`, email: 'admin@example.test' };
const put = (path, data) => db.doc(path).set(data);
const calls = [];
let fail = false;
const options = {
  db, admin, reason: 'Duplicate record', auditSecret: 'test-secret',
  stopSubscriptionItems: async (ref, data, items, actor, action, reason) => {
    calls.push({ ids: items.map((item) => item.lineId), action, reason });
    if (fail) throw new Error('Stripe unavailable');
    await ref.update({ items: data.items.map((item) => items.includes(item) ? { ...item, status: 'cancelled' } : item) });
  },
  resolveOrderPeople: async () => ({ people: [] }),
  readStock: async () => [], limitedProductIds: () => [], dropHold: () => {}
};
const remove = (kind, id) => deleteReportRecord({ ...options, kind, id });
const items = [
  { lineId: 'mine', orderRef: order, membershipIds: [member], status: 'active', name: 'Mine' },
  { lineId: 'theirs', orderRef: `${order}-other`, membershipIds: [other], status: 'active', name: 'Theirs' }
];

try {
  await put(`memberships/${member}`, { firstName: 'Test', lastName: 'Member', subscriptionIds: [subscription] });
  await put(`subscriptions/${subscription}`, { status: 'active', membershipIds: [member, other], orderRefs: [order, `${order}-other`], items });
  fail = true;
  await assert.rejects(remove('members', member), /Stripe unavailable/);
  assert.equal((await db.doc(`memberships/${member}`).get()).exists, true);
  fail = false;
  const removed = await remove('members', member);
  assert.equal(removed.status, 200);
  assert.deepEqual(calls.at(-1), { ids: ['mine'], action: 'cancel-member', reason: 'Member record deleted: Duplicate record' });
  const remaining = (await db.doc(`subscriptions/${subscription}`).get()).data().items;
  assert.deepEqual(remaining.map((item) => item.status), ['cancelled', 'active']);
  const audit = await db.collection('auditLog').where('byUid', '==', admin.uid).get();
  assert.equal(audit.size, 1);
  assert.equal(audit.docs[0].data().reason, 'Duplicate record');

  await put(`memberships/${member}`, { subscriptionIds: [subscription] });
  await db.doc(`subscriptions/${subscription}`).update({ items: [{ ...items[0], membershipIds: [member, other] }, items[1]] });
  assert.equal((await remove('members', member)).status, 409);
  assert.equal((await db.doc(`memberships/${member}`).get()).exists, true);
  await db.doc(`subscriptions/${subscription}`).update({ items });

  await put(`orders/${order}`, { email: 'test@example.test', stripeSubscriptionIds: [subscription], items: [] });
  assert.equal((await remove('orders', order)).status, 200);
  assert.deepEqual(calls.at(-1).ids, ['mine']);
  assert.deepEqual((await db.doc(`subscriptions/${subscription}`).get()).data().items.map((item) => item.status), ['cancelled', 'active']);

  const missing = `${prefix}-missing`;
  await put(`memberships/${missing}`, { subscriptionIds: ['sub_missing'] });
  assert.equal((await remove('members', missing)).status, 409);
  assert.equal((await db.doc(`memberships/${missing}`).get()).exists, true);
  await put(`orders/${prefix}-pending`, { membershipIds: [missing], subscriptionPlan: { status: 'pending' } });
  assert.match((await remove('members', missing)).error, /unfinished/);
  console.log('Record deletion checks passed: cancellation, isolation, failures, audit and reconciliation.');
} finally {
  await deleteApp(app);
}
