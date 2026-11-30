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

test('restoring missing and inactive core products preserves existing prices and settings', async () => {
  const db = fakeDb({
    'boat-hire': { name: 'Edited hire', basePrice: 123, active: true },
    'blue-sub': { name: 'Edited blue', basePrice: 42, active: false }
  });
  assert.deepEqual((await coreProductProblems(db)).map(({ id, status }) => [id, status]), [['blue-sub', 'inactive'], ['gold-sub', 'missing']]);
  assert.deepEqual(await restoreCoreProducts(db), [{ id: 'blue-sub', status: 'reactivated' }, { id: 'gold-sub', status: 'created' }]);
  assert.deepEqual(db.records.get('boat-hire'), { name: 'Edited hire', basePrice: 123, active: true });
  assert.equal(db.records.get('blue-sub').basePrice, 42);
  assert.equal(db.records.get('blue-sub').active, true);
  assert.equal(db.records.get('gold-sub').basePrice, 30);
  assert.equal(db.records.get('gold-sub').active, true);
  assert.deepEqual(await coreProductProblems(db), []);
  assert.deepEqual(await restoreCoreProducts(db), []);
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
    assert.equal((await (await fetch(url, { headers })).json()).problems.length, 3);
    const restored = await (await fetch(`${url}/restore`, { method: 'POST', headers })).json();
    assert.equal(restored.restored.length, 3);
    assert.deepEqual(restored.problems, []);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
