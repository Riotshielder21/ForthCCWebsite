import test from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase-admin/firestore';
import { createMembershipRenewalGraceSender } from './membershipRenewalGrace.js';
import { membershipRenewalGraceEnd } from '../utils/membershipRenewal.js';

const setPath = (target, key, value) => {
  const parts = key.split('.');
  let current = target;
  for (const part of parts.slice(0, -1)) current = current[part] ||= {};
  current[parts.at(-1)] = value;
};

test('grace-end job cancels/voids an unpaid renewal and sends one expiry email', async () => {
  const memberData = new Map(['m1', 'm2'].map((id) => [id, { id, email: `${id}@example.org`, membershipRenewalGrace: {
    invoiceId: 'in_1', subscriptionId: 'sub_1', renewalYear: 2027, endsAt: Timestamp.fromDate(membershipRenewalGraceEnd(2027))
  } }]));
  const memberRefs = new Map([...memberData].map(([id, member]) => [id, {
    id,
    get: async () => ({ exists: true, id, ref: memberRefs.get(id), data: () => member }),
    update: async (fields) => Object.entries(fields).forEach(([key, value]) => setPath(member, key, value))
  }]));
  const subscriptionRecord = { email: 'payer@example.org', orderRef: 'ord_1', membershipIds: ['m1', 'm2'] };
  const subscriptionRef = {
    get: async () => ({ data: () => subscriptionRecord }),
    set: async (fields) => Object.assign(subscriptionRecord, fields),
    update: async (fields) => Object.entries(fields).forEach(([key, value]) => setPath(subscriptionRecord, key, value))
  };
  const calls = [];
  const emails = [];
  const fakeDb = {
    collection(name) {
      if (name === 'memberships') return {
        doc: (id) => memberRefs.get(id),
        where: () => {
          const query = { orderBy: () => query, limit: () => query, startAfter: () => ({ ...query, get: async () => ({ size: 0, docs: [] }) }),
            get: async () => ({ size: memberRefs.size, docs: [...memberRefs.values()].map((ref) => ({ ref })) }) };
          return query;
        }
      };
      if (name === 'subscriptions') return { doc: () => subscriptionRef };
      if (name === 'orders') return { doc: () => ({ get: async () => ({ data: () => ({ siteUrl: 'https://club.example' }) }) }) };
      throw new Error(`Unexpected collection: ${name}`);
    },
    getAll: async (...refs) => Promise.all(refs.map((ref) => ref.get())),
    batch: () => {
      const operations = [];
      return { update: (ref, fields) => operations.push(() => ref.update(fields)),
        commit: async () => Promise.all(operations.map((operation) => operation())) };
    },
    runTransaction: async (callback) => callback({
      get: (reference) => reference.get(),
      update: (reference, fields) => reference.update(fields),
      set: (reference, fields) => reference.set(fields)
    })
  };
  const send = createMembershipRenewalGraceSender({
    db: () => fakeDb,
    stripeRequest: async (path, _body, method) => {
      calls.push([path, method]);
      if (path === 'invoices/in_1') return { id: 'in_1', status: 'open' };
      if (path === 'subscriptions/sub_1') return { id: 'sub_1', status: 'canceled' };
      return {};
    },
    sendEmail: async (email) => { emails.push(email); return true; },
    attention: { settle: async () => {}, raise: async () => {} },
    publicSite: (url) => url,
    recordInvoicePaid: async () => {},
    contact: 'secretary@example.org',
    now: () => new Date('2027-04-01T05:00:00Z').getTime()
  });

  assert.deepEqual(await send(), { sent: 1, failures: 0, checked: 2 });
  assert.ok(calls.some(([path]) => path === 'invoices/in_1/void'));
  assert.equal(emails.length, 1);
  assert.match(emails[0].body, /membership access has now ended/);
  assert.equal(emails[0].to, 'payer@example.org');
  for (const member of memberData.values()) {
    assert.equal(member.membershipRenewalGrace.noticeSentAt.toMillis(), new Date('2027-04-01T05:00:00Z').getTime());
  }
  assert.deepEqual(await send(), { sent: 0, failures: 0, checked: 2 });
  assert.equal(emails.length, 1);
});
