import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { coreProductProblems, registerCoreProductRoutes, restoreCoreProducts } from './coreProducts.js';

function fakeDb(initial) {
  const records = new Map(Object.entries(initial));
  const doc = (id) => ({ id });
  const getAll = async (...refs) => refs.map((ref) => ({
    id: ref.id, ref, exists: records.has(ref.id), data: () => records.get(ref.id)
  }));
  return {
    records, collection: () => ({ doc }), getAll,
    runTransaction: async (fn) => fn({
      getAll,
      create: (ref, fields) => { assert.equal(records.has(ref.id), false); records.set(ref.id, fields); },
      update: (ref, fields) => { assert.ok(records.has(ref.id)); records.set(ref.id, { ...records.get(ref.id), ...fields }); }
    })
  };
}

test('restoring missing core products leaves edited prices and inactive products unchanged', async () => {
  const existing = {
    'boat-hire': { name: 'Edited hire', basePrice: 123, active: true },
    'blue-sub': { name: 'Edited blue', basePrice: 42, active: false },
    'membership-adult': { name: 'Edited adult membership', basePrice: 28, active: true },
    keyhire: { name: 'Edited access', basePrice: 45, active: false }
  };
  const db = fakeDb(existing);
  const missingIds = ['membership-junior', 'membership-family', 'gold-sub'];
  assert.deepEqual((await coreProductProblems(db)).map(({ id, status }) => [id, status]), missingIds.map((id) => [id, 'missing']));
  assert.deepEqual(await restoreCoreProducts(db), missingIds.map((id) => ({ id, status: 'created' })));
  for (const [id, fields] of Object.entries(existing)) assert.deepEqual(db.records.get(id), fields);
  assert.equal(db.records.get('gold-sub').basePrice, 30);
  assert.equal(db.records.get('gold-sub').active, true);
  assert.deepEqual(await coreProductProblems(db), []);
  assert.deepEqual(await restoreCoreProducts(db), []);
});

test('missing memberships and boathouse access are restored with the annual prices and product types', async () => {
  const db = fakeDb({});
  await restoreCoreProducts(db);
  const restored = ['membership-adult', 'membership-junior', 'membership-family', 'keyhire'].map((id) => {
    const { basePrice, category, membershipTier, type, pricingMode, allowMonthly } = db.records.get(id);
    return [basePrice, category, membershipTier, type, pricingMode, allowMonthly];
  });
  assert.deepEqual(restored, [
    [25, 'MEMBERSHIP', 'adult', 'annual-oneoff', 'fixed', false],
    [12.50, 'MEMBERSHIP', 'junior', 'annual-oneoff', 'fixed', false],
    [50, 'MEMBERSHIP', 'family', 'annual-oneoff', 'fixed', false],
    [40, 'SERVICES', undefined, 'yearly-service', 'fixed', false]
  ]);
});

test('only admins can check and restore missing products', async () => {
  const db = fakeDb({});
  const app = express();
  registerCoreProductRoutes(app, { db: () => db, requireAdmin: async (req, res) => {
    if (req.headers.authorization === 'Bearer admin') return { uid: 'admin' };
    res.status(401).json({ error: 'Admin required.' });
    return null;
  } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/admin/core-products`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(`${url}/restore`, { method: 'POST' })).status, 401);
    assert.equal(db.records.size, 0);
    const headers = { Authorization: 'Bearer admin' };
    const { problems } = await (await fetch(url, { headers })).json();
    assert.ok(problems.length > 0);
    const restored = await (await fetch(`${url}/restore`, { method: 'POST', headers })).json();
    assert.deepEqual(restored.restored, problems.map(({ id }) => ({ id, status: 'created' })));
    assert.deepEqual(restored.problems, []);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
