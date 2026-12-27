import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { membershipActivity } from '../src/utils/membership.js';
import { membershipReport, orderReport } from '../src/utils/adminReports.js';
import { needsRenewal, renewalBasket, renewalEmail } from '../src/utils/renewals.js';
import { registerAttentionRoutes } from '../src/server/attention.js';
import { registerMyDetailsRoutes } from '../src/server/myDetails.js';
import { checkoutWording } from '../src/utils/consents.js';

if (process.env.GCLOUD_PROJECT !== 'demo-fcc-import' || process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8080') {
  throw new Error('Refusing to run outside the isolated demo-fcc-import emulator.');
}
const database = getFirestore(initializeApp({ projectId: 'demo-fcc-import' }));
const member = await database.collection('memberships').doc('M0009').get();
const household = await database.collection('households').doc(member.data().householdId).get();
const term = await database.collection('membershipTerms').doc('M0009_2026').get();
const order = await database.collection('orders').doc(term.data().orderRef).get();
assert.equal(term.data().source, 'humanitix');
const fields = member.data();
const report = orderReport(order.id, order.data(), new Map([[member.id, { ...fields, household: household.data() }]]));
assert.equal(membershipActivity(fields, new Date('2026-12-27T18:00:00Z')), 'active');
assert.equal(membershipReport(member.id, fields, new Date('2026-12-27T18:00:00Z'), household.data()).source, 'humanitix');
assert.equal(report.credited, true);
assert.equal(report.amountReceived, 27);
assert.equal(report.paymentNote, 'Humanitix card payment; imported for local testing.');
assert.equal(fields.welcomeEmailDue, false);
assert.equal(fields.justgoSyncStatus, undefined);
const importedOrders = await database.collection('orders').where('importSource', '==', 'humanitix').get();
const freeOrder = importedOrders.docs.find((document) => document.data().payment?.reference === 'JBMC2JLN');
assert.ok(freeOrder, 'the confirmed free membership is imported');
assert.equal(freeOrder.data().payment.method, 'complimentary');
assert.equal(freeOrder.data().payment.amountPence, 0);
assert.equal(freeOrder.data().discountPence, 2700);
const freeMember = (await database.collection('memberships').doc(freeOrder.data().membershipIds[0]).get()).data();
assert.equal(needsRenewal(freeMember, new Date('2027-01-15T12:00:00Z')), true);
assert.equal(freeMember.stripeMembershipSubscriptionId, undefined);
const catalog = [{ id: 'membership-adult', name: 'Adult membership', category: 'MEMBERSHIP', membershipTier: 'adult', type: 'annual-oneoff' }];
let lineNumber = 0;
const basket = renewalBasket([{ ...freeMember, id: freeOrder.data().membershipIds[0] }], catalog, 2026, () => `test-${++lineNumber}`);
assert.deepEqual(basket.items.map((item) => item.id), ['membership-adult']);
assert.equal(basket.subscriptionsContinue, false);
const email = renewalEmail({ renewalYear: 2027, basket: { ...basket, catalog, link: 'https://example.test/membership?renew=test',
  expiresAt: new Date('2027-03-22T00:00:00Z') } });
assert.match(email.subject, /^Renew your Forth Canoe Club membership/);
assert.match(email.body, /Confirm: go to the basket/);
assert.doesNotMatch(email.body, /carries on into club year/);
const reviewOrder = importedOrders.docs.find((document) => document.data().payment?.reference === 'NPMP68SW');
assert.ok(reviewOrder, 'the unresolved junior payment is preserved');
const reviewMemberId = reviewOrder.data().membershipIds[0];
const reviewMember = (await database.collection('memberships').doc(reviewMemberId).get()).data();
assert.equal(reviewMember.contactOnly, true);
assert.equal(reviewMember.firstName, '');
assert.equal(reviewMember.dob, '');
assert.equal(membershipActivity(reviewMember), 'inactive');
const attention = await database.collection('attention').where('kind', '==', 'membership-import').get();
assert.ok(attention.docs.some((document) => document.data().open && document.data().data.memberId === reviewMemberId));
for (const reference of ['PC6A38NM', 'AYKBJY9X']) {
  const dateOrder = importedOrders.docs.find((document) => document.data().payment?.reference === reference);
  assert.ok(dateOrder, `the order ${reference} is preserved`);
  const dateMemberId = dateOrder.data().membershipIds[0];
  const dateMember = (await database.collection('memberships').doc(dateMemberId).get()).data();
  assert.equal(dateMember.contactOnly, true);
  assert.equal(dateMember.dob, '');
  assert.ok(dateMember.importReview.sourceDateOfBirth);
  assert.ok(attention.docs.some((document) => document.data().open && document.data().data.memberId === dateMemberId));
}
const danielleOrder = importedOrders.docs.find((document) => document.data().payment?.reference === 'NEXK7QET');
assert.ok(danielleOrder);
const danielle = await database.collection('memberships').doc(danielleOrder.data().membershipIds[0]).get();
assert.equal(danielle.data().lastName, 'Macleod');
assert.equal(membershipReport(danielle.id, danielle.data()).name, 'Danielle Macleod');
for (const reference of ['6NW26GQT', 'SXJAMCY3', 'E8E9L8W2', 'EDW853MY']) {
  const contactOrder = importedOrders.docs.find((document) => document.data().payment?.reference === reference);
  assert.ok(contactOrder, `the order ${reference} is preserved`);
  const contactMemberId = contactOrder.data().membershipIds[0];
  const contactMember = (await database.collection('memberships').doc(contactMemberId).get()).data();
  const contactHousehold = (await database.collection('households').doc(contactMember.householdId).get()).data();
  assert.equal(Boolean(contactMember.contactOnly), reference === 'EDW853MY');
  if (reference !== 'EDW853MY') assert.equal(membershipActivity(contactMember, new Date('2026-12-27T18:00:00Z')), 'active');
  assert.equal(contactHousehold.emergencyContact.phone, '');
  assert.ok(contactMember.importReview.sourceEmergencyPhone);
  assert.ok(attention.docs.some((document) => document.data().open && document.data().data.memberId === contactMemberId));
}
const taylorOrder = importedOrders.docs.find((document) => document.data().payment?.reference === '2VGT8AQN');
assert.ok(taylorOrder);
const taylorId = taylorOrder.data().membershipIds[0];
const taylor = (await database.collection('memberships').doc(taylorId).get()).data();
const taylorHousehold = (await database.collection('households').doc(taylor.householdId).get()).data();
assert.equal(taylorHousehold.contactName, 'Jane Fiddes');
assert.notEqual(taylorHousehold.phone, taylorHousehold.emergencyContact.phone);
assert.equal(taylor.contactOnly, true);
assert.equal(taylor.importReview.guardianUnconfirmed, true);
assert.ok(attention.docs.some((document) => document.data().open && document.data().data.memberId === taylorId));
const consentReviewOrder = importedOrders.docs.find((document) => document.data().payment?.reference === 'KUJ5S974');
assert.ok(consentReviewOrder);
const consentReviewMemberId = consentReviewOrder.data().membershipIds[0];
const consentReviewMember = (await database.collection('memberships').doc(consentReviewMemberId).get()).data();
assert.equal(membershipActivity(consentReviewMember, new Date('2026-12-27T18:00:00Z')), 'active');
assert.equal(consentReviewMember.consents, undefined, 'historical answers are not treated as consent to current wording');
const consentAttention = await database.collection('attention').where('kind', '==', 'membership-import-consent').get();
assert.ok(consentAttention.docs.some((document) => document.data().open && document.data().data.memberId === consentReviewMemberId));

const routes = new Map();
const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map((method) => [method,
  (path, ...handlers) => routes.set(`${method.toUpperCase()} ${path}`, handlers.at(-1))]));
const emailCodes = { allowPurpose() {}, requireEmailSession: async () => ({ email: 'import-test@example.test', householdId: 'H-TEST', expiresAt: Date.now() + 60000 }) };
registerAttentionRoutes(app, { db: () => database, retry: {}, emailCodes, requireAdmin: async () => ({ uid: 'local-test-admin' }) });
registerMyDetailsRoutes(app, { db: () => database, emailCodes, live: () => false, sendEmail: async () => { throw new Error('Unexpected email'); } });
const call = async (method, path, body, params = {}) => {
  const response = { statusCode: 200, set() { return this; }, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
  await routes.get(`${method} ${path}`)({ body, params, query: {} }, response);
  return response;
};
const paidAt = Timestamp.fromDate(new Date('2026-11-01T12:00:00Z'));
const end = Timestamp.fromDate(new Date('2027-03-01T00:00:00Z'));
const batch = database.batch();
batch.create(database.collection('households').doc('H-TEST'), { email: 'import-test@example.test', contactName: 'Sample Member', contactRelationship: 'Member', phone: '', address: '', postcode: '' });
batch.create(database.collection('memberships').doc('M-TEST'), { firstName: 'Sample', lastName: 'Member', dob: '', householdId: 'H-TEST',
  status: 'pending-review', contactOnly: true, source: 'humanitix', membershipTier: 'adult', validUntil: end, clubYears: [2026],
  importReview: { attentionId: 'review-test', dateOfBirthUnconfirmed: true, contactUnconfirmed: true } });
batch.create(database.collection('orders').doc('ORDER-TEST'), { status: 'paid', email: 'import-test@example.test', paidAt, createdAt: paidAt,
  membershipIds: ['M-TEST'], items: [], people: [{ membershipId: 'M-TEST', householdId: 'H-TEST', lineIds: [] }] });
batch.create(database.collection('membershipTerms').doc('M-TEST_2026'), { membershipId: 'M-TEST', orderRef: 'ORDER-TEST', clubYear: 2026 });
batch.create(database.collection('attention').doc('review-test'), { open: true, kind: 'membership-import', orderRef: 'ORDER-TEST',
  data: { memberId: 'M-TEST', requiresIdentity: true } });
await batch.commit();
const resolved = await call('POST', '/api/admin/attention/:id/resolve-import', { firstName: 'Sample', lastName: 'Member', dob: '1990-01-01',
  email: 'import-test@example.test', verified: true, note: 'Verified in local test' }, { id: 'review-test' });
assert.equal(resolved.statusCode, 200);
assert.equal(resolved.body.contactPending, true);
const details = await call('GET', '/api/my-details', {});
assert.equal(details.statusCode, 200);
assert.equal(details.body.households[0].people[0].needsConsents, true);
assert.equal(details.body.households[0].people[0].needsContactReview, true);
const params = { householdId: 'H-TEST', memberId: 'M-TEST' };
const consent = await call('PUT', '/api/my-details/:householdId/consents/:memberId', { disclaimerAccepted: true, noticesAccepted: true,
  photoConsent: false, wording: checkoutWording(), noticeVersions: {} }, params);
assert.equal(consent.statusCode, 200);
assert.equal(consent.body.household.people[0].needsConsents, false);
const contact = await call('PATCH', '/api/my-details/:householdId', { phone: '07911 123456', address: '1 Test Road', postcode: 'EH1 1AA' }, params);
assert.equal(contact.statusCode, 200);
const emergency = await call('PUT', '/api/my-details/:householdId/emergency-contact/:memberId',
  { name: 'Bo Friend', relationship: 'Friend', phone: '07911 123457' }, params);
assert.equal(emergency.statusCode, 200);
assert.equal(emergency.body.household.people[0].needsContactReview, false);
assert.equal((await database.collection('attention').doc('review-test').get()).data().open, false);
console.log('Admin resolution, explicit consents, and non-blocking contact updates passed.');
console.log('Website membership and credited-payment reporting checks passed.');