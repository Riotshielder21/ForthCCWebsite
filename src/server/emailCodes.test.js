import test from 'node:test';
import assert from 'node:assert/strict';
import { registerEmailCodeRoutes } from './emailCodes.js';
import { codeDocumentId, hashCode, nextCodeRecord, MAX_CODE_ATTEMPTS, RESEND_AFTER_MS } from '../utils/emailCodes.js';

const createRoutes = (records) => {
  const ref = (collection, id) => ({ key: `${collection}/${id}` });
  const app = { post() {}, delete() {} };
  const database = {
    collection: (name) => ({ doc: (id) => ref(name, id) }),
    runTransaction: (operation) => operation({
      get: async (document) => ({ data: () => records.get(document.key) }),
      set: (document, value) => records.set(document.key, value),
      update: (document, value) => records.set(document.key, { ...records.get(document.key), ...value }),
      delete: (document) => records.delete(document.key)
    })
  };
  return registerEmailCodeRoutes(app, { db: () => database, sendEmail: async () => true });
};

test('locked, expired, and consumed codes retain their per-address send limit', async () => {
  const originalNow = Date.now;
  let now = 1_800_000_000_000;
  Date.now = () => now;
  try {
    for (const scenario of ['locked', 'expired', 'consumed']) {
      const email = `${scenario}@example.test`;
      const records = new Map();
      const key = `emailCodes/${codeDocumentId('details', email)}`;
      const sent = nextCodeRecord(null, {
        codeHash: hashCode('123456', 'salt'), salt: 'salt', now,
        extra: { attempts: 0, sendCount: 4 }
      });
      records.set(key, scenario === 'expired' ? { ...sent, expiresAt: now - 1 } : sent);
      const routes = createRoutes(records);

      if (scenario === 'locked') {
        for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) await routes.consumeCode('details', email, '000000');
      } else if (scenario === 'expired') {
        await routes.consumeCode('details', email, '123456');
      } else {
        await routes.consumeCode('details', email, '123456');
      }

      assert.equal(records.get(key).sendCount, 4, `${scenario} verification keeps the current hourly count`);
      now += RESEND_AFTER_MS;
      assert.equal(await routes.sendCode('details', email), true, `${scenario} code can use the remaining hourly send`);
      assert.equal(records.get(key).sendCount, 5);
      now += RESEND_AFTER_MS;
      assert.equal(await routes.sendCode('details', email), false, `${scenario} code cannot reset the hourly limit`);
      now -= RESEND_AFTER_MS;
    }
  } finally {
    Date.now = originalNow;
  }
});
