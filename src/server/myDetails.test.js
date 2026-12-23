import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryIdentity, recoveryPersonMatches, registerMyDetailsRoutes, updateStripeCustomerEmails, verifiedRecoveryRecord } from './myDetails.js';
import { maskedRecoveryEmail } from '../utils/emailCodes.js';
import { registerAttentionRoutes } from './attention.js';

const document = (id) => ({ id });

const recoverySetup = (adminAllowed = true) => {
  const routes = new Map();
  const documents = new Map([
    ['memberships/M0001', { firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02', affiliationNumber: '12345', householdId: 'H0001' }],
    ['households/H0001', { email: 'sam@example.test' }],
    ['attention/recovery-1', { open: true, kind: 'membership-recovery', data: {} }]
  ]);
  const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map((method) => [method, (path, ...handlers) => routes.set(`${method.toUpperCase()} ${path}`, handlers.at(-1))]));
  const database = {
    collection: (collection) => ({
      doc: (id) => ({
        get: async () => ({ id, exists: documents.has(`${collection}/${id}`), data: () => documents.get(`${collection}/${id}`) }),
        set: async (value) => documents.set(`${collection}/${id}`, value),
        delete: async () => documents.delete(`${collection}/${id}`),
        update: async (updates) => {
          const value = documents.get(`${collection}/${id}`);
          for (const [path, next] of Object.entries(updates)) {
            const parts = path.split('.');
            const field = parts.pop();
            const target = parts.reduce((parent, part) => parent[part] ||= {}, value);
            target[field] = next;
          }
        }
      }),
      where: (field, operator, value) => ({ limit: (limit) => ({ get: async () => ({ docs: [...documents.entries()]
        .filter(([key, data]) => key.startsWith(`${collection}/`) && data[field] === value).slice(0, limit)
        .map(([key, data]) => ({ id: key.split('/')[1], data: () => data })) }) }) })
    })
  };
  const sent = [];
  const codes = new Map();
  const emailCodes = {
    allowPurpose: () => {},
    requireEmailSession: async () => ({ email: 'sam@example.test', expiresAt: Date.now() + 60000 }),
    sendCode: async (purpose, email, extra = {}) => { sent.push({ purpose, email }); codes.set(`${purpose}:${email}`, { code: '123456', ...extra }); return true; },
    consumeCode: async (purpose, email, code) => {
      const key = `${purpose}:${email}`;
      const record = codes.get(key);
      if (record?.code !== code) return null;
      codes.delete(key);
      return record;
    }
  };
  const attention = [];
  registerMyDetailsRoutes(app, { db: () => database, emailCodes, sendEmail: async () => true,
    raiseAttention: async (kind, key, details) => attention.push({ kind, key, details }) });
  registerAttentionRoutes(app, { db: () => database, emailCodes, retry: {}, requireAdmin: async (req, res) => {
    if (!adminAllowed) { res.status(403).json({ error: 'Admin access required.' }); return null; }
    return { uid: 'staff-1' };
  } });
  const call = async (path, body, params = {}, method = 'POST') => {
    const response = { statusCode: 200, headers: {}, set(name, value) { this.headers[name] = value; return this; },
      status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await routes.get(`${method} ${path}`)({ body, params }, response);
    return response;
  };
  return { call, documents, sent, attention, database };
};

test('membership recovery needs a name, date of birth and either number or valid email', () => {
  const identity = recoveryIdentity({ firstName: '  Sam ', lastName: ' Lee ', dob: '1990-01-02', number: 'fcc-12345' });
  assert.deepEqual(identity, { firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02', number: 'FCC-12345', email: '' });
  assert.equal(recoveryPersonMatches({ firstName: 'sam', lastName: 'LEE', dob: '1990-01-02' }, identity), true);
  assert.equal(recoveryPersonMatches({ firstName: 'Sam', lastName: 'Lee', dob: '1991-01-02' }, identity), false);
  assert.equal(recoveryIdentity({ firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02' }), null);
  assert.equal(recoveryIdentity({ firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02', number: '../bad' }), null);
  assert.equal(recoveryIdentity({ firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02', email: 'bad' }), null);
  assert.equal(recoveryIdentity({ firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02', email: 'S@example.test' }).email, 's@example.test');
  assert.equal(maskedRecoveryEmail('sam@example.test'), 's***@example.test');
});

test('membership recovery sends to the stored email and releases it only after the code', async () => {
  const { call, sent, database, documents } = recoverySetup();
  const identity = { firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02', number: 'FCC-12345' };
  const start = await call('/api/membership-recovery', identity);
  assert.equal(start.statusCode, 200);
  assert.equal(start.headers['Cache-Control'], 'no-store');
  assert.equal(start.body.hint, 's***@example.test');
  assert.equal(JSON.stringify(start.body).includes('sam@example.test'), false);
  assert.deepEqual(sent, [{ purpose: 'membership-recovery', email: 'sam@example.test' }]);
  const wrong = await call('/api/membership-recovery/verify', { token: start.body.token, code: '000000' });
  assert.equal(wrong.statusCode, 400);
  assert.equal(wrong.body.email, undefined);
  const verified = await call('/api/membership-recovery/verify', { token: start.body.token, code: '123456' });
  assert.deepEqual(verified.body, { success: true, email: 'sam@example.test', recoveryToken: start.body.token });
  assert.equal((await verifiedRecoveryRecord(database, start.body.token, identity)).id, 'M0001');
  assert.equal(await verifiedRecoveryRecord(database, start.body.token, { ...identity, dob: '1991-01-02' }), null);
  assert.equal((await call('/api/membership-recovery/verify', { token: start.body.token, code: '123456' })).statusCode, 400);
  documents.set('households/H0001', { email: 'changed@example.test' });
  assert.equal(await verifiedRecoveryRecord(database, start.body.token, identity), null);
});

test('a contact-only record can be recovered without becoming a membership', async () => {
  const { call, database, documents } = recoverySetup();
  documents.set('memberships/M0001', { ...documents.get('memberships/M0001'), contactOnly: true, source: 'justgo-sandbox' });
  const identity = { firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02', number: 'FCC-12345' };
  const start = await call('/api/membership-recovery', identity);
  assert.equal(start.body.hint, 's***@example.test');
  await call('/api/membership-recovery/verify', { token: start.body.token, code: '123456' });
  const recovered = await verifiedRecoveryRecord(database, start.body.token, identity);
  assert.equal(recovered.data().contactOnly, true);
  assert.equal(recovered.data().status, undefined);
  assert.equal(recovered.data().renewalMethod, undefined);
  const details = await call('/api/my-details', {}, {}, 'GET');
  assert.equal(details.statusCode, 200);
  assert.equal(details.body.households[0].people[0].membership, 'Not a member');
  assert.deepEqual(details.body.monthlyPayments, []);
});

test('membership recovery rejects ambiguous, unmatched and changed records', async () => {
  const { call, documents, sent } = recoverySetup();
  const identity = { firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02', email: 'sam@example.test' };
  assert.equal((await call('/api/membership-recovery', { ...identity, dob: '1991-01-02' })).body.found, false);
  documents.set('memberships/M0002', { ...documents.get('memberships/M0001') });
  assert.equal((await call('/api/membership-recovery', identity)).body.found, false);
  assert.equal(sent.length, 0);
  documents.delete('memberships/M0002');
  const start = await call('/api/membership-recovery', identity);
  documents.set('households/H0001', { email: 'changed@example.test' });
  const verified = await call('/api/membership-recovery/verify', { token: start.body.token, code: '123456' });
  assert.equal(verified.statusCode, 409);
  assert.equal(verified.body.email, undefined);
});

test('a duplicated membership number always requires staff review', async () => {
  const { call, documents, sent } = recoverySetup();
  documents.set('memberships/M0002', { firstName: 'Different', lastName: 'Person', dob: '1992-01-01', affiliationNumber: '12345', householdId: 'H0001' });
  const result = await call('/api/membership-recovery', { firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02', number: '12345' });
  assert.equal(result.body.found, false);
  assert.equal(sent.length, 0);
});

test('membership help creates a staff task without recording the date of birth', async () => {
  const { call, attention } = recoverySetup();
  const response = await call('/api/membership-recovery/help', { firstName: 'Sam', lastName: 'Lee', dob: '1990-01-02',
    number: '12345', contactEmail: 'new@example.test' });
  assert.deepEqual(response.body, { success: true });
  assert.equal(attention.length, 1);
  assert.equal(attention[0].kind, 'membership-recovery');
  assert.equal(attention[0].details.email, 'new@example.test');
  assert.equal(attention[0].details.data.memberId, 'M0001');
  assert.equal(JSON.stringify(attention).includes('1990-01-02'), false);
  const withoutDob = await call('/api/membership-recovery/help', { firstName: 'Sam', lastName: 'Lee', contactEmail: 'new@example.test' });
  assert.deepEqual(withoutDob.body, { success: true });
  assert.deepEqual(attention[1].details.data, {});
});

test('staff can verify a code sent to the recorded email, but not after the address changes', async () => {
  const { call, documents, sent } = recoverySetup();
  const params = { id: 'recovery-1' };
  const start = await call('/api/admin/attention/:id/membership-code', { memberId: 'M0001' }, params);
  assert.equal(start.body.hint, 's***@example.test');
  assert.deepEqual(sent, [{ purpose: 'membership-recovery-admin', email: 'sam@example.test' }]);
  assert.equal((await call('/api/admin/attention/:id/membership-code/verify', { code: '000000' }, params)).statusCode, 400);
  documents.set('households/H0001', { email: 'changed@example.test' });
  assert.equal((await call('/api/admin/attention/:id/membership-code/verify', { code: '123456' }, params)).statusCode, 409);
  documents.set('households/H0001', { email: 'sam@example.test' });
  assert.equal((await call('/api/admin/attention/:id/membership-code/verify', { code: '123456' }, params)).body.success, true);
  assert.equal(documents.get('attention/recovery-1').data.recoveryVerification.state, 'verified');
  assert.equal(documents.get('attention/recovery-1').data.recoveryVerification.verifiedBy, 'staff-1');
  assert.equal((await call('/api/admin/attention/:id/membership-code/verify', { code: '123456' }, params)).statusCode, 400);
});

test('staff-assisted recovery cannot send codes without admin authorization', async () => {
  const { call, sent } = recoverySetup(false);
  const response = await call('/api/admin/attention/:id/membership-code', { memberId: 'M0001' }, { id: 'recovery-1' });
  assert.equal(response.statusCode, 403);
  assert.equal(sent.length, 0);
});

test('Stripe billing customers follow a confirmed member email change once each', async () => {
  const calls = [];
  const request = async (path, params, method) => {
    calls.push({ path, params, method });
    if (path === 'subscriptions/sub_one') return { customer: 'cus_shared' };
    if (path === 'subscriptions/sub_two') return { customer: { id: 'cus_shared' } };
    if (path === 'subscriptions/sub_three') return { customer: 'cus_other' };
    return { id: path.split('/').at(-1) };
  };

  const customers = await updateStripeCustomerEmails(request,
    [document('sub_one'), document('sub_two'), document('sub_three')], 'new@example.test');

  assert.deepEqual(customers, ['cus_shared', 'cus_other']);
  assert.deepEqual(calls, [
    { path: 'subscriptions/sub_one', params: null, method: 'GET' },
    { path: 'subscriptions/sub_two', params: null, method: 'GET' },
    { path: 'subscriptions/sub_three', params: null, method: 'GET' },
    { path: 'customers/cus_shared', params: [['email', 'new@example.test']], method: 'POST' },
    { path: 'customers/cus_other', params: [['email', 'new@example.test']], method: 'POST' }
  ]);
});

test('Stripe billing email updates reject subscriptions without a valid customer', async () => {
  const calls = [];
  await assert.rejects(updateStripeCustomerEmails(async (path) => {
    calls.push(path);
    return { customer: 'invalid' };
  }, [document('sub_missing')], 'new@example.test'), /no valid customer/);
  assert.deepEqual(calls, ['subscriptions/sub_missing']);
});

test('an email change without active payer subscriptions makes no Stripe requests', async () => {
  let called = false;
  assert.deepEqual(await updateStripeCustomerEmails(async () => { called = true; }, [], 'new@example.test'), []);
  assert.equal(called, false);
});
