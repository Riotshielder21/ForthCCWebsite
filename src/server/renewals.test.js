import test from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase-admin/firestore';
import { registerRenewalRoutes } from './renewals.js';

const setup = (allowed = true, now = new Date('2027-02-10T12:00:00Z')) => {
  const routes = new Map();
  const members = new Map([['M1', { status: 'active', renewalMethod: 'website' }]]);
  const households = new Map([['H1', { email: 'member@example.test' }]]);
  const terms = [];
  const catalogue = [];
  const audit = [];
  const updates = [];
  const emails = [];
  const memberDocument = (id) => ({ id, exists: members.has(id), data: () => members.get(id) });
  const householdDocument = (id) => ({ id, exists: households.has(id), data: () => households.get(id) });
  const database = {
    collection: (name) => {
      const query = { where: () => query, limit: () => query, get: async () => ({ docs: name === 'memberships'
        ? [...members].map(([id]) => memberDocument(id)) : name === 'membershipTerms' ? terms.map((data) => ({ data: () => data })) : [] }) };
      return { get: async () => ({ docs: [] }), where: () => query, limit: () => query, doc: (id) => ({ id, collection: name,
        get: async () => name === 'renewalInvites' ? { data: () => ({ renewalYear: 2027, membershipIds: ['M1'], expiresAt: Timestamp.fromDate(new Date('2027-03-22T00:00:00Z')) }) }
          : name === 'households' ? householdDocument(id) : memberDocument(id),
        create: async () => {}, delete: async () => {} }) };
    },
    getAll: async (...references) => references.map((reference) => reference.collection === 'households' ? householdDocument(reference.id) : memberDocument(reference.id)),
    runTransaction: async (run) => run({ get: async (reference) => reference.collection === 'households' ? householdDocument(reference.id) : memberDocument(reference.id),
      getAll: async (...references) => references.map((reference) => memberDocument(reference.id)), create: () => {},
      update: (reference, fields) => { updates.push(fields); members.set(reference.id, { ...members.get(reference.id), ...fields }); },
      set: (_reference, fields) => audit.push(fields) })
  };
  const app = Object.fromEntries(['get', 'post'].map((method) => [method, (path, ...handlers) => routes.set(`${method.toUpperCase()} ${path}`, handlers.at(-1))]));
  registerRenewalRoutes(app, { requireAdmin: async (_req, res) => {
    if (!allowed) { res.status(403).json({ error: 'Admin access required.' }); return null; }
    return { uid: 'staff-1', email: 'staff@example.test' };
  }, db: () => database, loadCatalogue: async () => catalogue, requestNow: () => new Date('2027-02-10T12:00:00Z'),
  siteUrl: () => 'https://example.test', requestNow: () => now, volunteerRenewalContent: async () => ({ entries: [] }),
  sendEmail: async (email) => { emails.push(email); return true; } });
  const call = async (method, path, body = {}, params = {}, query = {}) => {
    const response = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await routes.get(`${method} ${path}`)({ body, params, query }, response);
    return response;
  };
  return { members, terms, catalogue, audit, updates, emails, call };
};

test('external renewal is an admin-only and audited membership setting', async () => {
  const path = '/api/admin/memberships/:id/external-renewal';
  const params = { id: 'M1' };
  const denied = setup(false);
  assert.equal((await denied.call('POST', path, { external: true, reason: 'Verified' }, params)).statusCode, 403);
  assert.equal(denied.updates.length, 0);
  const { call, members, audit, updates } = setup();
  assert.equal((await call('POST', path, { external: 'true', reason: 'Verified' }, params)).statusCode, 400);
  assert.equal((await call('POST', path, { external: true, reason: 'Verified' }, { id: 'missing' })).statusCode, 404);
  members.set('contact', { contactOnly: true });
  assert.equal((await call('POST', path, { external: true }, { id: 'contact' })).statusCode, 200);
  assert.equal(members.get('contact').externalMembershipRenewal.verifiedBy, 'staff@example.test');
  members.set('recurring', { status: 'active', subscriptionItems: [{ membershipAutoRenew: true, status: 'active' }] });
  const recurring = await call('POST', path, { external: true, reason: 'Verified' }, { id: 'recurring' });
  assert.equal(recurring.statusCode, 409);
  assert.match(recurring.body.error, /website membership auto-renewal/);
  assert.equal((await call('POST', path, { external: true }, params)).statusCode, 200);
  assert.equal(members.get('M1').externalMembershipRenewal.verifiedBy, 'staff@example.test');
  assert.equal(members.get('M1').renewalMethod, 'website');
  assert.equal(audit[1].action, 'external-renewal-set');
  assert.equal(audit[1].reason, 'External renewal marked by staff');
  assert.equal((await call('POST', path, { external: true, reason: 'Repeated' }, params)).statusCode, 200);
  assert.equal(updates.length, 2, 'repeating the same setting does not write or duplicate the audit');
  assert.equal((await call('POST', path, { external: false, reason: 'Mandate ended' }, params)).statusCode, 200);
  assert.equal(audit[2].action, 'external-renewal-remove');
});

test('external renewal is verified separately for each family member', async () => {
  const { call, members, audit } = setup();
  const path = '/api/admin/memberships/:id/external-renewal';
  members.set('M1', { status: 'active', membershipTier: 'family', householdId: 'H1' });
  members.set('M2', { status: 'active', membershipTier: 'family', householdId: 'H1' });
  assert.equal((await call('POST', path, { external: true }, { id: 'M1' })).statusCode, 200);
  assert.equal(members.get('M1').externalMembershipRenewal.verifiedBy, 'staff@example.test');
  assert.equal(members.get('M2').externalMembershipRenewal, undefined, 'another family member is not marked automatically');
  assert.equal(audit[0].membershipId, 'M1');
  assert.equal((await call('POST', path, { external: true }, { id: 'M2' })).statusCode, 200);
  assert.equal(members.get('M2').externalMembershipRenewal.verifiedBy, 'staff@example.test');
  assert.equal(audit[1].membershipId, 'M2');
});

test('a renewal link sent before external renewal was verified keeps services but removes membership', async () => {
  const { call, members, terms, catalogue } = setup();
  members.set('M1', { status: 'active', externalMembershipRenewal: { reason: 'Verified' } });
  const response = await call('GET', '/api/renewals/:token', {}, { token: 'a'.repeat(64) });
  assert.equal(response.statusCode, 410);
  assert.equal(response.body.code, 'renewal_done');
  catalogue.push({ id: 'locker', name: 'Locker', category: 'SERVICES', pricingMode: 'fixed', basePrice: 20 });
  terms.push({ membershipId: 'M1', clubYear: 2026, items: [{ productId: 'locker' }] });
  const services = await call('GET', '/api/renewals/:token', {}, { token: 'a'.repeat(64) });
  assert.equal(services.statusCode, 200);
  assert.deepEqual(services.body.items.map((item) => item.id), ['locker']);
});

test('staff can activate an imported contact only with a verified current expiry and tier', async () => {
  const { call, members, audit } = setup();
  const path = '/api/admin/memberships/:id/activate-import';
  const params = { id: 'M1' };
  members.set('M1', { source: 'justgo-sandbox', contactOnly: true });
  assert.equal((await call('POST', path, { tier: 'adult', expiresOn: '2027-02-30' }, params)).statusCode, 400);
  assert.equal((await call('POST', path, { tier: 'adult', expiresOn: '2026-02-28' }, params)).statusCode, 400);
  assert.equal((await call('POST', path, { tier: 'other', expiresOn: '2027-02-28' }, params)).statusCode, 400);
  const activated = await call('POST', path, { tier: 'adult', expiresOn: '2027-02-28' }, params);
  assert.equal(activated.statusCode, 200);
  assert.equal(members.get('M1').status, 'active');
  assert.equal(members.get('M1').membershipTier, 'adult');
  assert.equal(members.get('M1').validUntil.toDate().toISOString(), '2027-03-01T00:00:00.000Z');
  assert.equal(members.get('M1').renewalMethod, undefined, 'activation does not infer a payment route');
  assert.equal(audit[0].action, 'activate-imported-membership');
  members.set('M1', { source: 'justgo-sandbox', contactOnly: true, membershipAccessEndsAt: Timestamp.now() });
  assert.equal((await call('POST', path, { tier: 'adult', expiresOn: '2027-02-28' }, params)).statusCode, 409);
  members.set('M1', { source: 'website', contactOnly: true });
  assert.equal((await call('POST', path, { tier: 'adult', expiresOn: '2027-02-28' }, params)).statusCode, 409);
});

test('manual groups require reviewed addresses and receive one email per household', async () => {
  const { call, members, emails } = setup();
  const old = { source: 'justgo-sandbox', contactOnly: true, firstName: 'Alex', lastName: 'Member', householdId: 'H1',
    sandboxLastMembershipEnd: Timestamp.fromDate(new Date('2025-03-01T00:00:00Z')) };
  members.set('M1', old);
  members.set('M2', { ...old, firstName: 'Jamie' });
  members.set('M3', { ...old, externalMembershipRenewal: { verifiedBy: 'staff' } });
  members.set('M4', { ...old, sandboxLastMembershipEnd: Timestamp.fromDate(new Date('2026-03-01T00:00:00Z')) });
  members.set('M5', { firstName: 'Active', status: 'active', renewalMethod: 'website', householdId: 'H1', validUntil: Timestamp.fromDate(new Date('2027-03-01T00:00:00Z')) });
  const path = '/api/admin/renewals/manual-contacts';
  const groups = { groups: 'expired-old,active' };
  assert.equal((await call('GET', path)).statusCode, 400);
  const preview = await call('GET', path, {}, {}, groups);
  assert.deepEqual(preview.body.contacts.map((entry) => entry.id), ['M1', 'M2', 'M3', 'M5']);
  assert.equal(preview.body.contacts.find((entry) => entry.id === 'M3').externalRenewal, true);
  assert.equal(preview.body.contacts.find((entry) => entry.id === 'M5').group, 'active');
  assert.equal((await call('POST', path, { contacts: preview.body.contacts })).statusCode, 400);
  const changed = await call('POST', path, { verifiedAddresses: true, contacts: [{ id: 'M1', email: 'old@example.test', group: 'expired-old' }] });
  assert.deepEqual(changed.body, { sent: 0, skipped: 1, failures: 0 });
  const selected = preview.body.contacts.filter((entry) => ['M1', 'M2'].includes(entry.id));
  const sent = await call('POST', path, { verifiedAddresses: true, contacts: selected });
  assert.deepEqual(sent.body, { sent: 1, skipped: 0, failures: 0 });
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, 'member@example.test');
  assert.match(emails[0].body, /Direct Debit/);
  assert.ok(members.get('M1').manualRenewalEmailSentAt && members.get('M2').manualRenewalEmailSentAt);
  const repeated = await call('GET', path, {}, {}, groups);
  assert.ok(repeated.body.contacts.find((entry) => entry.id === 'M1').lastSent, 'staff can see when a manual email was previously sent');
  members.set('M1', { ...old, sandboxLastMembershipEnd: Timestamp.fromDate(new Date('2026-03-01T00:00:00Z')) });
  assert.deepEqual((await call('POST', path, { verifiedAddresses: true, contacts: [selected[0]] })).body,
    { sent: 0, skipped: 1, failures: 0 }, 'records changing group after review are skipped');
  const denied = setup(false);
  assert.equal((await denied.call('GET', path)).statusCode, 403);
  assert.equal((await denied.call('POST', path, { verifiedAddresses: true, contacts: preview.body.contacts })).statusCode, 403);
});

test('manual recipient review can page through every matching record', async () => {
  const { call, members } = setup();
  members.clear();
  for (let index = 1; index <= 105; index += 1) members.set(`M${String(index).padStart(4, '0')}`,
    { source: 'justgo-sandbox', contactOnly: true, householdId: 'H1', sandboxLastMembershipEnd: Timestamp.fromDate(new Date('2025-03-01T00:00:00Z')) });
  const path = '/api/admin/renewals/manual-contacts';
  const first = await call('GET', path, {}, {}, { groups: 'expired-old' });
  assert.equal(first.body.contacts.length, 100);
  assert.equal(first.body.remaining, 5);
  const second = await call('GET', path, {}, {}, { groups: 'expired-old', cursor: first.body.nextCursor });
  assert.equal(second.body.contacts.length, 5);
  assert.equal(second.body.remaining, 0);
  assert.equal(new Set([...first.body.contacts, ...second.body.contacts].map((entry) => entry.id)).size, 105);
});

test('unknown renewal reviews recheck recipients and send a neutral method enquiry', async () => {
  const { call, members, emails } = setup();
  members.clear();
  const unknown = { status: 'expired', validUntil: '2026-03-01', householdId: 'H1' };
  members.set('M1', unknown);
  members.set('M2', { ...unknown, externalMembershipRenewal: { verifiedBy: 'staff' } });
  members.set('M3', { ...unknown, renewalMethod: 'website' });
  const path = '/api/admin/renewals/manual-contacts';
  const preview = await call('GET', path, {}, {}, { groups: 'unknown-method,expired-recent' });
  const recipient = preview.body.contacts.find((entry) => entry.id === 'M1');
  assert.equal(recipient.group, 'unknown-method');
  const knownRecipient = preview.body.contacts.find((entry) => entry.id === 'M2');
  assert.equal(knownRecipient.group, 'expired-recent');
  members.set('M1', { ...unknown, externalMembershipRenewal: { verifiedBy: 'staff' } });
  assert.deepEqual((await call('POST', path, { verifiedAddresses: true, contacts: [recipient] })).body, { sent: 0, skipped: 1, failures: 0 });
  members.set('M1', { ...unknown, status: 'active', validUntil: '2028-03-01', justgoSyncStatus: 'synced',
    lastJustgoSync: '2027-02-01', justgoProfile: { membershipActive: true } });
  assert.deepEqual((await call('POST', path, { verifiedAddresses: true, contacts: [recipient] })).body, { sent: 0, skipped: 1, failures: 0 },
    'current JustGo membership invalidates an earlier unknown-method selection');
  members.set('M1', unknown);
  assert.deepEqual((await call('POST', path, { verifiedAddresses: true, contacts: [knownRecipient, recipient] })).body, { sent: 1, skipped: 0, failures: 0 });
  assert.equal(emails.length, 1, 'a shared household receives the unknown-method enquiry only once');
  assert.match(emails[0].body, /do not show how one or more memberships/);
  assert.match(emails[0].body, /please do not buy another membership/);
});

test('manual normal renewals use the verified basket flow and skip uncertain or stale selections', async () => {
  const { call, members, catalogue, emails } = setup();
  const active = { status: 'active', renewalMethod: 'website', membershipTier: 'adult', clubYears: [2026], householdId: 'H1',
    validUntil: Timestamp.fromDate(new Date('2027-03-01T00:00:00Z')) };
  members.set('M6', active);
  members.set('M7', { ...active, status: 'expired' });
  catalogue.push({ id: 'adult-membership', category: 'MEMBERSHIP', membershipTier: 'adult', type: 'annual-oneoff', basePrice: 50, nextYearPrice: 50, name: 'Adult membership' });
  const path = '/api/admin/renewals/manual-contacts';
  const result = await call('POST', path, { mode: 'renewal', verifiedAddresses: true, contacts: [
    { id: 'M6', email: 'member@example.test', group: 'active' },
    { id: 'M6', email: 'member@example.test', group: 'unknown-method' }
  ] });
  assert.equal(result.statusCode, 400, 'duplicate selections are rejected');
  const sent = await call('POST', path, { mode: 'renewal', verifiedAddresses: true, contacts: [
    { id: 'M6', email: 'member@example.test', group: 'active' },
    { id: 'M7', email: 'member@example.test', group: 'expired-recent' },
    { id: 'M8', email: 'member@example.test', group: 'unknown-method' }
  ] });
  assert.deepEqual(sent.body, { sent: 1, skipped: 2, failures: 0, mode: 'renewal' });
  assert.equal(emails.length, 1);
  assert.equal(emails[0].record.kind, 'renewal');
  assert.match(emails[0].body, /basket/);
  assert.ok(members.get('M6').renewalInviteSentFor, 'normal renewal markers are used');
  const early = setup(true, new Date('2026-12-27T12:00:00Z'));
  assert.equal((await early.call('POST', path, { mode: 'renewal', verifiedAddresses: true,
    contacts: [{ id: 'M1', email: 'member@example.test', group: 'active' }] })).body.code, 'renewals_closed');
});

test('external membership is contacted only when an eligible annual service needs renewal', async () => {
  const { call, members, terms, catalogue, emails } = setup();
  members.set('M1', { status: 'active', renewalMethod: 'justgo', externalMembershipRenewal: { reason: 'Verified' },
    householdId: 'H1', validUntil: Timestamp.fromDate(new Date('2027-03-01T00:00:00Z')) });
  const path = '/api/admin/renewals';
  assert.equal((await call('GET', path)).body.members, 0);
  catalogue.push({ id: 'locker', name: 'Locker', category: 'SERVICES', pricingMode: 'fixed', basePrice: 20 });
  terms.push({ membershipId: 'M1', clubYear: 2026, items: [{ productId: 'locker' }] });
  const response = await call('GET', path);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.members, 1);
  assert.equal(response.body.contacts, 1);
  const sent = await call('POST', '/api/admin/renewals/send');
  assert.equal(sent.statusCode, 200);
  assert.equal(sent.body.emails, 1);
  assert.match(emails[0].body, /Locker/);
  assert.doesNotMatch(emails[0].body, /Ignore the basket|Adult membership/);
  assert.ok(members.get('M1').externalServiceInviteSentFor, 'service invitations use their own send marker');
  assert.equal(members.get('M1').renewalInviteSentFor, undefined, 'service invitations do not count as membership invitations');
});