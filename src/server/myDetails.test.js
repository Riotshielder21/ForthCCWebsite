import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryIdentity, recoveryPersonMatches, registerMyDetailsRoutes, updateStripeCustomerEmails, verifiedRecoveryRecord } from './myDetails.js';
import { maskedRecoveryEmail } from '../utils/emailCodes.js';
import { registerAttentionRoutes } from './attention.js';
import { checkoutWording } from '../utils/consents.js';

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
      get: async () => ({ docs: [...documents.entries()].filter(([key]) => key.startsWith(`${collection}/`))
        .map(([key, data]) => ({ id: key.split('/')[1], data: () => data })) }),
      doc: (id = 'audit') => ({
        id,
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
    }),
    runTransaction: async (operation) => operation({
      get: async (reference) => reference.get(),
      getAll: async (...references) => Promise.all(references.map((reference) => reference.get())),
      update: (reference, value) => reference.update(value),
      set: (reference, value) => reference.set(value)
    })
  };
  const sent = [];
  const codes = new Map();
  const purposes = new Map();
  const session = { email: 'sam@example.test', householdId: 'H0001', expiresAt: Date.now() + 60000 };
  const emailCodes = {
    allowPurpose: (purpose, check) => purposes.set(purpose, check),
    requireEmailSession: async () => session,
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
  return { call, documents, sent, attention, database, purposes, session };
};

test('shared email sign-in selects only the household matching the date of birth', async () => {
  const { call, documents, purposes, session } = recoverySetup();
  documents.set('households/H0002', { email: 'sam@example.test', contactName: 'Alex' });
  documents.set('memberships/M0002', { firstName: 'Alex', lastName: 'Lee', dob: '1992-03-04', householdId: 'H0002' });
  const eligible = purposes.get('details');
  assert.deepEqual(await eligible(session.email, { body: { dob: '1990-01-02' } }), { householdId: 'H0001' });
  assert.deepEqual(await eligible(session.email, { body: { dob: '1992-03-04' } }), { householdId: 'H0002' });
  const result = await call('/api/my-details', {}, {}, 'GET');
  assert.deepEqual(result.body.households.map((household) => household.id), ['H0001']);
  for (const [method, path] of [['PATCH', '/api/my-details/:householdId'], ['POST', '/api/my-details/:householdId/email'],
    ['POST', '/api/my-details/:householdId/email/confirm'], ['PUT', '/api/my-details/:householdId/sex/:memberId'],
    ['PUT', '/api/my-details/:householdId/photo-consent/:memberId'], ['PUT', '/api/my-details/:householdId/emergency-contact/:memberId']]) {
    const response = await call(path, {}, { householdId: 'H0002', memberId: 'M0002' }, method);
    assert.equal(response.statusCode, 404, `${method} ${path}`);
  }
  documents.set('memberships/M0002', { ...documents.get('memberships/M0002'), dob: '1990-01-02' });
  assert.equal(await eligible(session.email, { body: { dob: '1990-01-02' } }), false);
  delete session.householdId;
  assert.equal((await call('/api/my-details', {}, {}, 'GET')).statusCode, 401);
});

test('an unverified imported junior remains staff-only within a family household', async () => {
  const { call, documents } = recoverySetup();
  documents.set('memberships/M0002', { firstName: '', lastName: '', dob: '', householdId: 'H0001', membershipTier: 'junior',
    status: 'pending-review', contactOnly: true, importReview: { identityUnconfirmed: true } });
  const shown = await call('/api/my-details', {}, {}, 'GET');
  const junior = shown.body.households[0].people.find((person) => person.memberId === 'M0002');
  assert.equal(junior.needsIdentityReview, true);
  assert.equal(junior.needsConsents, false);
  assert.equal(junior.membership, 'Needs staff review');
  const params = { householdId: 'H0001', memberId: 'M0002' };
  const consent = { disclaimerAccepted: true, noticesAccepted: true, photoConsent: false, wording: checkoutWording(), noticeVersions: {} };
  assert.equal((await call('/api/my-details/:householdId/consents/:memberId', consent, params, 'PUT')).statusCode, 404);
  assert.equal((await call('/api/my-details/:householdId/photo-consent/:memberId', { accepted: false }, params, 'PUT')).statusCode, 404);
  assert.equal((await call('/api/my-details/:householdId/sex/:memberId', { sex: 'other' }, params, 'PUT')).statusCode, 404);
  assert.equal((await call('/api/my-details/:householdId/emergency-contact/:memberId',
    { name: 'Bo', relationship: 'Friend', phone: '07911 123457' }, params, 'PUT')).statusCode, 404);
});

test('emergency contacts are saved per person and do not replace the household contact', async () => {
  const { call, documents } = recoverySetup();
  documents.set('households/H0001', { email: 'sam@example.test', emergencyContact: { name: 'Previous', phone: '123', relationship: 'Friend' } });
  const contact = { name: 'Alex Friend', relationship: 'Friend', phone: '07911 123457' };
  const result = await call('/api/my-details/:householdId/emergency-contact/:memberId', contact,
    { householdId: 'H0001', memberId: 'M0001' }, 'PUT');
  assert.equal(result.statusCode, 200);
  assert.equal(documents.get('memberships/M0001').emergencyContact.name, 'Alex Friend');
  assert.equal(documents.get('households/H0001').emergencyContact.name, 'Previous');
  assert.equal(result.body.household.people[0].emergencyContact.phone, '+447911123457');
});

test('imported members can explicitly answer current consents without accepting photos by default', async () => {
  const { call, documents } = recoverySetup();
  const params = { householdId: 'H0001', memberId: 'M0001' };
  const path = '/api/my-details/:householdId/consents/:memberId';
  const before = await call('/api/my-details', {}, {}, 'GET');
  assert.equal(before.body.households[0].people[0].needsConsents, true);
  const answer = { disclaimerAccepted: true, noticesAccepted: true, photoConsent: false, wording: checkoutWording(), noticeVersions: {} };
  assert.equal((await call(path, { ...answer, wording: {} }, params, 'PUT')).statusCode, 409);
  assert.equal((await call(path, { ...answer, photoConsent: undefined }, params, 'PUT')).statusCode, 400);
  assert.equal((await call(path, answer, { ...params, householdId: 'H0002' }, 'PUT')).statusCode, 404);
  documents.set('notices/privacy', { title: 'Privacy', currentVersion: 2 });
  assert.equal((await call(path, { ...answer, noticeVersions: { privacy: 1 } }, params, 'PUT')).statusCode, 409);
  documents.delete('notices/privacy');
  const saved = await call(path, answer, params, 'PUT');
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.household.people[0].needsConsents, false);
  const consent = documents.get('memberships/M0001').consents;
  assert.equal(consent.photoVideo.accepted, false);
  assert.equal(consent.photoVideo.source, 'my-details');
  assert.equal(consent.disclaimer.policyKey, 'participation-disclaimer');
  assert.deepEqual(consent.notices.versions, []);
});

test('updating the final contact detail clears only the contact review and its matching attention item', async () => {
  const { call, documents } = recoverySetup();
  documents.set('households/H0001', { email: 'sam@example.test', phone: '07911 123456', address: '1 Road', postcode: 'EH1 1AA',
    emergencyContact: { name: 'Bo', relationship: 'Friend', phone: '' } });
  documents.set('memberships/M0001', { ...documents.get('memberships/M0001'),
    importReview: { contactUnconfirmed: true, attentionId: 'membership-import-test' } });
  documents.set('attention/membership-import-test', { open: true, kind: 'membership-import', data: { memberId: 'M0001' } });
  const result = await call('/api/my-details/:householdId/emergency-contact/:memberId',
    { name: 'Bo', relationship: 'Friend', phone: '07911 123457' }, { householdId: 'H0001', memberId: 'M0001' }, 'PUT');
  assert.equal(result.statusCode, 200);
  assert.equal(documents.get('memberships/M0001').importReview.contactUnconfirmed, false);
  assert.equal(documents.get('attention/membership-import-test').open, false);
  assert.equal(result.body.household.people[0].needsContactReview, false);
});

test('a JustGo-linked imported member can fix flagged contacts but cannot change the JustGo email here', async () => {
  const { call, documents } = recoverySetup();
  documents.set('households/H0001', { email: 'sam@example.test', phone: '07911 123456', address: '1 Road', postcode: 'EH1 1AA' });
  documents.set('memberships/M0001', { ...documents.get('memberships/M0001'), justgoSyncStatus: 'synced',
    importReview: { contactUnconfirmed: true, attentionId: 'membership-import-test' } });
  documents.set('attention/membership-import-test', { open: true, kind: 'membership-import', data: { memberId: 'M0001' } });
  const before = await call('/api/my-details', {}, {}, 'GET');
  assert.equal(before.body.households[0].canEditContacts, true);
  assert.equal((await call('/api/my-details/:householdId/email', { newEmail: 'new@example.test' }, { householdId: 'H0001' })).statusCode, 409);
  const saved = await call('/api/my-details/:householdId/emergency-contact/:memberId',
    { name: 'Bo', relationship: 'Friend', phone: '07911 123457' }, { householdId: 'H0001', memberId: 'M0001' }, 'PUT');
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.household.canEditContacts, false);
});

test('updating a contact cannot close an unresolved identity review', async () => {
  const { call, documents } = recoverySetup();
  documents.set('households/H0001', { email: 'sam@example.test', phone: '07911 123456', address: '1 Road', postcode: 'EH1 1AA' });
  documents.set('memberships/M0001', { ...documents.get('memberships/M0001'),
    importReview: { contactUnconfirmed: true, dateOfBirthUnconfirmed: true, attentionId: 'membership-import-test' } });
  documents.set('attention/membership-import-test', { open: true, kind: 'membership-import', data: { memberId: 'M0001' } });
  const result = await call('/api/my-details/:householdId/emergency-contact/:memberId',
    { name: 'Bo', relationship: 'Friend', phone: '07911 123457' }, { householdId: 'H0001', memberId: 'M0001' }, 'PUT');
  assert.equal(result.statusCode, 200);
  assert.equal(documents.get('attention/membership-import-test').open, true);
  assert.equal(documents.get('memberships/M0001').importReview.dateOfBirthUnconfirmed, true);
});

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
