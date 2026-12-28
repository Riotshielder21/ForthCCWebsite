import test from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase-admin/firestore';
import { registerAttentionRoutes } from './attention.js';

const setup = (allowed = true, contactUnconfirmed = false) => {
  const routes = new Map();
  const records = new Map([
    ['attention/review', { open: true, kind: 'membership-import', orderRef: 'order-1', data: { memberId: 'M1', requiresIdentity: true } }],
    ['memberships/M1', { status: 'pending-review', contactOnly: true, householdId: 'H1', clubYears: [2026], membershipTier: 'adult',
      validUntil: Timestamp.fromDate(new Date('2027-03-01T00:00:00Z')), importReview: { attentionId: 'review', dateOfBirthUnconfirmed: true, contactUnconfirmed } }],
    ['households/H1', { email: 'member@example.test' }],
    ['orders/order-1', { status: 'paid', paidAt: Timestamp.fromDate(new Date('2026-05-01T12:00:00Z')), membershipIds: ['M1'] }],
    ['membershipTerms/M1_2026', { membershipId: 'M1', orderRef: 'order-1' }]
  ]);
  const snapshot = (key) => ({ id: key.split('/').at(-1), exists: records.has(key), data: () => records.get(key) });
  const reference = (key) => ({ key, id: key.split('/').at(-1), get: async () => snapshot(key), update: async (fields) => update(key, fields) });
  const update = (key, fields) => {
    const data = records.get(key);
    for (const [path, value] of Object.entries(fields)) {
      const parts = path.split('.');
      const field = parts.pop();
      const target = parts.reduce((parent, part) => parent[part] ||= {}, data);
      target[field] = value;
    }
  };
  const queryResult = (query) => {
    const docs = [...records.entries()].filter(([key, data]) => key.startsWith(`${query.collection}/`) && data[query.field] === query.value)
      .slice(0, query.limit).map(([key]) => snapshot(key));
    return { docs, size: docs.length };
  };
  const database = { collection: (collection) => ({
    doc: (id = 'audit') => reference(`${collection}/${id}`),
    where: (field, _operator, value) => ({ limit: (limit) => {
      const query = { query: true, collection, field, value, limit };
      return { ...query, get: async () => queryResult(query) };
    } })
  }), getAll: async (...refs) => Promise.all(refs.map((ref) => ref.get())), runTransaction: async (callback) => callback({
    getAll: async (...refs) => Promise.all(refs.map((ref) => ref.get())),
    get: async (query) => query.query ? queryResult(query) : query.get(),
    update: (ref, fields) => update(ref.key, fields),
    set: (ref, value) => records.set(ref.key, value)
  }) };
  const app = Object.fromEntries(['get', 'post'].map((method) => [method, (path, ...handlers) => routes.set(`${method.toUpperCase()} ${path}`, handlers.at(-1))]));
  registerAttentionRoutes(app, { db: () => database, retry: {}, emailCodes: {}, requireAdmin: async (_req, res) => {
    if (!allowed) { res.status(403).json({ error: 'Admin access required.' }); return null; }
    return { uid: 'staff-1', email: 'staff@example.test' };
  } });
  const call = async (path, body = {}, method = 'POST') => {
    const response = { statusCode: 200, set() { return this; }, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
    await routes.get(`${method} ${path}`)({ body, params: { id: 'review' } }, response);
    return response;
  };
  return { call, records };
};

const valid = { firstName: 'Sam', lastName: 'Member', dob: '1990-01-01', email: 'member@example.test', verified: true, note: 'Verified with member' };

test('import attention entries show the member name and specific missing details', async () => {
  const { call, records } = setup();
  records.set('memberships/M1', { ...records.get('memberships/M1'), firstName: 'Sam', lastName: 'Member', membershipTier: 'adult',
    importReview: { attentionId: 'review', dateOfBirthUnconfirmed: true, sourceDateOfBirth: '2026-01-01', contactUnconfirmed: true } });
  const response = await call('/api/admin/attention', {}, 'GET');
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.entries[0].memberName, 'Sam Member');
  assert.deepEqual(response.body.entries[0].identityDetails, { firstName: 'Sam', lastName: 'Member', dob: '' });
  assert.match(response.body.entries[0].detail, /2026-01-01.*adult ticket/);
  assert.match(response.body.entries[0].detail, /Address is missing/);
});

test('import identity prefills retain recorded name parts and a DOB that is not flagged', async () => {
  const { call, records } = setup();
  Object.assign(records.get('memberships/M1'), { firstName: 'Sam Alex', lastName: "O'Neill", dob: '1990-01-01',
    importReview: { attentionId: 'review', emailUnconfirmed: true } });
  const response = await call('/api/admin/attention', {}, 'GET');
  assert.deepEqual(response.body.entries[0].identityDetails, { firstName: 'Sam Alex', lastName: "O'Neill", dob: '1990-01-01' });
  assert.equal(records.get('memberships/M1').status, 'pending-review');
});

test('unidentified imported members do not prefill a guardian name or unconfirmed source identity', async () => {
  const { call, records } = setup();
  Object.assign(records.get('memberships/M1'), { membershipTier: 'junior',
    importReview: { attentionId: 'review', identityUnconfirmed: true, sourceFirstName: 'Unconfirmed', sourceLastName: 'Person',
      sourceDateOfBirth: '2015-01-01' } });
  records.get('households/H1').contactName = 'Pat Guardian';
  const response = await call('/api/admin/attention', {}, 'GET');
  assert.match(response.body.entries[0].memberName, /Junior of Pat Guardian/);
  assert.deepEqual(response.body.entries[0].identityDetails, { firstName: '', lastName: '', dob: '' });
});

test('only staff can verify an imported identity and an unresolved item cannot simply be closed', async () => {
  assert.equal((await setup(false).call('/api/admin/attention/:id/resolve-import', valid)).statusCode, 403);
  const { call, records } = setup();
  assert.equal((await call('/api/admin/attention/:id/resolve', { note: 'Done' })).statusCode, 409);
  assert.equal((await call('/api/admin/attention/:id/resolve-import', { ...valid, verified: false })).statusCode, 400);
  assert.equal(records.get('memberships/M1').status, 'pending-review');
});

test('verified identity activates the paid record, leaving an unrelated contact review open', async () => {
  const { call, records } = setup(true, true);
  const response = await call('/api/admin/attention/:id/resolve-import', valid);
  assert.deepEqual(response.body, { success: true, contactPending: true });
  assert.equal(records.get('memberships/M1').firstName, 'Sam');
  assert.equal(records.get('memberships/M1').lastName, 'Member');
  assert.equal(records.get('memberships/M1').status, 'active');
  assert.equal(records.get('memberships/M1').importReview.dateOfBirthUnconfirmed, false);
  assert.equal(records.get('attention/review').open, true);
  assert.equal(records.get('attention/review').data.requiresIdentity, false);
  assert.equal(records.get('auditLog/audit').action, 'resolve-import-identity');
});

const contactValues = { phone: '07911 123456', address: '1 Test Road', postcode: 'EH1 1AA',
  emergencyContact: { name: 'Bo Member', relationship: 'Friend', phone: '07911 123457' }, note: 'Checked with the member', verified: true };

test('staff can correct imported contact details and resolve the contact review', async () => {
  const { call, records } = setup(true, true);
  Object.assign(records.get('memberships/M1'), { firstName: 'Sam', lastName: 'Member', dob: '1990-01-01', contactOnly: false });
  Object.assign(records.get('memberships/M1').importReview, { identityUnconfirmed: false, dateOfBirthUnconfirmed: false,
    emailUnconfirmed: false, guardianUnconfirmed: false });
  Object.assign(records.get('households/H1'), { phone: '', address: '', postcode: '', emergencyContact: { name: 'Bo Member', relationship: 'Friend', phone: '' } });
  const response = await call('/api/admin/attention/:id/resolve-import-contact', contactValues);
  assert.equal(response.statusCode, 200);
  assert.equal(records.get('households/H1').phone, '+447911123456');
  assert.equal(records.get('households/H1').postcode, 'EH1 1AA');
  assert.equal(records.get('households/H1').emergencyContact.phone, '+447911123457');
  assert.equal(records.get('memberships/M1').importReview.contactUnconfirmed, false);
  assert.equal(records.get('attention/review').open, false);
  assert.deepEqual(records.get('auditLog/audit').fields, ['phone', 'address', 'postcode', 'emergencyContact']);
  assert.equal(JSON.stringify(records.get('auditLog/audit')).includes('+447911123457'), false);
});

test('invalid contact corrections and unresolved identity reviews remain open', async () => {
  const invalid = setup(true, true);
  Object.assign(invalid.records.get('memberships/M1'), { firstName: 'Sam', lastName: 'Member', dob: '1990-01-01', contactOnly: false });
  Object.assign(invalid.records.get('memberships/M1').importReview, { identityUnconfirmed: false, dateOfBirthUnconfirmed: false,
    emailUnconfirmed: false, guardianUnconfirmed: false });
  Object.assign(invalid.records.get('households/H1'), { phone: '', address: '', postcode: '', emergencyContact: {} });
  const result = await invalid.call('/api/admin/attention/:id/resolve-import-contact', { ...contactValues,
    emergencyContact: { ...contactValues.emergencyContact, phone: 'not a phone' } });
  assert.equal(result.statusCode, 400);
  assert.equal(invalid.records.get('attention/review').open, true);
  assert.equal(invalid.records.get('memberships/M1').importReview.contactUnconfirmed, true);
  const unresolved = setup(true, true);
  assert.equal((await unresolved.call('/api/admin/attention/:id/resolve-import-contact', contactValues)).statusCode, 409);
  assert.equal(unresolved.records.get('attention/review').open, true);
  assert.equal((await invalid.call('/api/admin/attention/:id/resolve', { note: 'Done' })).statusCode, 409,
    'generic resolution cannot bypass the contact correction form');
});

test('a junior contact correction does not replace the household emergency contact', async () => {
  const { call, records } = setup(true, true);
  const member = records.get('memberships/M1');
  Object.assign(member, { membershipTier: 'junior', firstName: 'Sam', lastName: 'Member', dob: '2010-01-01', contactOnly: false,
    emergencyContact: { name: 'Child Contact', relationship: 'Coach', phone: '' } });
  Object.assign(member.importReview, { identityUnconfirmed: false, dateOfBirthUnconfirmed: false, emailUnconfirmed: false, guardianUnconfirmed: false });
  Object.assign(records.get('households/H1'), { phone: '07911 123456', address: '1 Test Road', postcode: 'EH1 1AA',
    emergencyContact: { name: 'Parent Contact', relationship: 'Parent', phone: '07911 123458' } });
  const response = await call('/api/admin/attention/:id/resolve-import-contact', contactValues);
  assert.equal(response.statusCode, 200);
  assert.equal(records.get('memberships/M1').emergencyContact.phone, '+447911123457');
  assert.equal(records.get('households/H1').emergencyContact.name, 'Parent Contact');
});

test('duplicate identities, shared emails, and unconfirmed guardians stop activation', async () => {
  const duplicate = setup();
  duplicate.records.set('memberships/M2', { firstName: 'Sam', lastName: 'Member', dob: '1990-01-01' });
  assert.equal((await duplicate.call('/api/admin/attention/:id/resolve-import', valid)).statusCode, 409);
  const shared = setup();
  shared.records.set('households/H2', { email: valid.email });
  assert.equal((await shared.call('/api/admin/attention/:id/resolve-import', valid)).statusCode, 409);
  const guardian = setup();
  guardian.records.get('memberships/M1').importReview.guardianUnconfirmed = true;
  assert.equal((await guardian.call('/api/admin/attention/:id/resolve-import', valid)).statusCode, 400);
  assert.equal(guardian.records.get('memberships/M1').status, 'pending-review');
  const tier = setup();
  assert.equal((await tier.call('/api/admin/attention/:id/resolve-import', { ...valid, dob: '2015-01-01' })).statusCode, 409);
  assert.equal(tier.records.get('memberships/M1').status, 'pending-review');
});

test('staff verification restores a missing order email without replacing an existing payer address', async () => {
  const missing = setup();
  missing.records.get('orders/order-1').email = '';
  missing.records.get('memberships/M1').importReview.emailUnconfirmed = true;
  assert.equal((await missing.call('/api/admin/attention/:id/resolve-import', valid)).statusCode, 200);
  assert.equal(missing.records.get('orders/order-1').email, valid.email);
  const existing = setup();
  existing.records.get('orders/order-1').email = 'payer@example.test';
  existing.records.get('memberships/M1').importReview.emailUnconfirmed = true;
  assert.equal((await existing.call('/api/admin/attention/:id/resolve-import', valid)).statusCode, 200);
  assert.equal(existing.records.get('orders/order-1').email, 'payer@example.test');
});

test('historical consent review requires a staff note and does not invent a current consent answer', async () => {
  const { call, records } = setup();
  records.set('attention/review', { open: true, kind: 'membership-import-consent', data: { memberId: 'M1' } });
  assert.equal((await call('/api/admin/attention/:id/resolve', {})).statusCode, 400);
  assert.equal((await call('/api/admin/attention/:id/resolve', { note: 'Confirmed with member' })).statusCode, 200);
  assert.equal(records.get('attention/review').open, false);
  assert.equal(records.get('memberships/M1').consents, undefined);
});