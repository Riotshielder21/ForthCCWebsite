import test from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from 'firebase-admin/firestore';
import { registerAttentionRoutes } from './attention.js';

const setup = (allowed = true) => {
  const routes = new Map();
  const memberVersion = Timestamp.fromMillis(1000);
  const householdVersion = Timestamp.fromMillis(2000);
  const state = {
    review: { open: true, kind: 'justgo-identity', data: { source: 'live', reviewRevision: 'a'.repeat(32),
      justgoMemberId: '00000000-0000-4000-8000-000000000001', justgoNumber: '12345', identityVersion: 'b'.repeat(64), candidateCount: 1,
      candidates: [{ memberId: 'M0009', memberVersion, householdId: 'H00009', householdVersion,
        localIdentityVersion: 'c'.repeat(64), matched: ['name'], conflicts: [] }] } },
    member: { householdId: 'H00009' }, household: { email: 'member@example.test' }, memberVersion, householdVersion,
    duplicate: false, updates: [], audit: []
  };
  const snapshot = (value, version) => ({ exists: Boolean(value), data: () => value, updateTime: version });
  const reference = (collection, id) => ({ collection, id, get: async () => snapshot(collection === 'attention' ? state.review : state.member) });
  const db = {
    collection: (collection) => ({ doc: (id) => reference(collection, id), where: () => ({ limit: () => ({ collection, query: true }) }) }),
    runTransaction: async (run) => run({
      get: async (ref) => ref.query ? { docs: state.duplicate ? [{ id: 'MOTHER' }] : [] }
        : ref.collection === 'attention' ? snapshot(state.review) : ref.collection === 'households'
          ? snapshot(state.household, state.householdVersion) : snapshot(state.member, state.memberVersion),
      update: (_ref, fields) => state.updates.push(fields), set: (_ref, value) => state.audit.push(value)
    })
  };
  const app = Object.fromEntries(['get', 'post'].map((method) => [method, (path, ...handlers) => routes.set(`${method.toUpperCase()} ${path}`, handlers.at(-1))]));
  registerAttentionRoutes(app, { db: () => db, requireAdmin: async (_req, res) => {
    if (!allowed) { res.status(403).json({ error: 'Admin access required.' }); return null; }
    return { uid: 'staff-1', email: 'staff@example.test' };
  } });
  const call = async (body) => {
    const res = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await routes.get('POST /api/admin/attention/:id/confirm-justgo-match')({ params: { id: 'review' }, body }, res);
    return res;
  };
  return { state, call };
};

test('only an admin who explicitly verifies a current suggested match can approve it', async () => {
  const body = { memberId: 'M0009', reviewRevision: 'a'.repeat(32), verified: true };
  assert.equal((await setup(false).call(body)).statusCode, 403);
  const { call, state } = setup();
  assert.equal((await call({ ...body, verified: false })).statusCode, 400);
  assert.equal((await call({ ...body, reviewRevision: 'd'.repeat(32) })).statusCode, 409);
  assert.equal((await call({ ...body, memberId: 'MOTHER' })).statusCode, 409);
  state.review.data.source = 'sandbox';
  assert.equal((await call(body)).statusCode, 409);
  state.review.data.source = 'live';
  state.review.data.candidateCount = 2;
  assert.equal((await call(body)).statusCode, 409, 'truncated candidate lists cannot be approved');
  state.review.data.candidateCount = 1;
  state.member.justgoMemberId = 'different-account';
  assert.equal((await call(body)).statusCode, 409);
  delete state.member.justgoMemberId;
  state.memberVersion = Timestamp.fromMillis(1001);
  assert.equal((await call(body)).statusCode, 409);
  state.memberVersion = Timestamp.fromMillis(1000);
  state.householdVersion = Timestamp.fromMillis(2001);
  assert.equal((await call(body)).statusCode, 409);
  state.householdVersion = Timestamp.fromMillis(2000);
  state.duplicate = true;
  assert.equal((await call(body)).statusCode, 409);
  state.duplicate = false;
  state.review.data.candidates.push({ memberId: 'MOTHER', memberVersion: Timestamp.fromMillis(999), householdId: '', householdVersion: null });
  state.review.data.candidateCount = 2;
  assert.equal((await call(body)).statusCode, 409, 'another suggested record changed after review');
  state.review.data.candidates.pop();
  state.review.data.candidateCount = 1;
  assert.equal((await call(body)).statusCode, 200);
  assert.equal(state.updates.length, 1);
  assert.equal(state.updates[0]['data.approvedMatch'].memberId, 'M0009');
  assert.equal(state.updates[0]['data.approvedMatch'].localIdentityVersion, 'c'.repeat(64));
  assert.deepEqual(state.updates[0]['data.approvedMatch'].candidateIds, ['M0009']);
  assert.equal(state.audit[0].action, 'confirm-justgo-identity');
});

test('a different-person decision requires verification and current, unlinked candidates', async () => {
  const body = { separate: true, reviewRevision: 'a'.repeat(32), verified: true };
  assert.equal((await setup(false).call(body)).statusCode, 403);
  const { call, state } = setup();
  assert.equal((await call({ ...body, verified: false })).statusCode, 400);
  assert.equal((await call({ ...body, memberId: 'M0009' })).statusCode, 400);
  state.householdVersion = Timestamp.fromMillis(2001);
  assert.equal((await call(body)).statusCode, 409);
  state.householdVersion = Timestamp.fromMillis(2000);
  state.duplicate = true;
  assert.equal((await call(body)).statusCode, 409);
  state.duplicate = false;
  state.review.data.source = 'sandbox';
  assert.equal((await call(body)).statusCode, 409);
  state.review.data.source = 'live';
  assert.equal((await call(body)).statusCode, 200);
  assert.deepEqual(state.updates[0]['data.approvedSeparate'].candidates, { M0009: 'c'.repeat(64) });
  assert.equal(state.audit[0].action, 'confirm-justgo-separate');
});