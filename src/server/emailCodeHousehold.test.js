import test from 'node:test';
import assert from 'node:assert/strict';
import { registerEmailCodeRoutes } from './emailCodes.js';

const setup = () => {
  const routes = new Map();
  const records = new Map();
  const app = { post: (path, ...handlers) => routes.set(path, handlers.at(-1)), delete() {} };
  const reference = (key) => ({ key, get: async () => ({ data: () => records.get(key) }),
    set: async (value) => records.set(key, value), delete: async () => records.delete(key) });
  const database = { collection: (name) => ({ doc: (id) => reference(`${name}/${id}`) }),
    runTransaction: async (callback) => callback({
      get: async (document) => document.get(),
      set: (document, value) => records.set(document.key, value),
      update: (document, value) => records.set(document.key, { ...records.get(document.key), ...value })
    }) };
  let code = '';
  const emailCodes = registerEmailCodeRoutes(app, { db: () => database, sendEmail: async ({ body }) => {
    code = body.match(/\b\d{6}\b/)[0];
    return true;
  } });
  emailCodes.allowPurpose('details', async (_email, req) => ({ householdId: req.body.dob === '1990-01-01' ? 'H1' : 'H2' }));
  const call = async (path, body) => {
    const response = { statusCode: 200, set() { return this; }, status(value) { this.statusCode = value; return this; },
      json(value) { this.body = value; return this; } };
    await routes.get(path)({ body }, response);
    return response;
  };
  return { call, records, getCode: () => code };
};

test('a verification code cannot be switched to another household', async () => {
  const { call, records, getCode } = setup();
  const body = { email: 'shared@example.test', purpose: 'details', dob: '1990-01-01' };
  await call('/api/email-codes', body);
  const response = await call('/api/email-codes/verify', { ...body, dob: '1991-01-01', code: getCode() });
  assert.equal(response.statusCode, 403);
  assert.equal([...records.keys()].filter((key) => key.startsWith('emailSessions/')).length, 0);
});

test('a verified code creates a household-scoped session', async () => {
  const { call, records, getCode } = setup();
  const body = { email: 'shared@example.test', purpose: 'details', dob: '1990-01-01' };
  await call('/api/email-codes', body);
  const response = await call('/api/email-codes/verify', { ...body, code: getCode() });
  assert.equal(response.statusCode, 200);
  const sessions = [...records.entries()].filter(([key]) => key.startsWith('emailSessions/'));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0][1].householdId, 'H1');
});