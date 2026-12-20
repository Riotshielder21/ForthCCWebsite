import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBundleGift, reserveBundleGifts } from './bundleGifts.js';

function fixture() {
  const code = `FCC-GIFT-${'A'.repeat(32)}`;
  const gift = { bundleGift: { id: 'bundle' }, status: 'active', expiresAt: { toMillis: () => 200000 }, orderRef: 'paid', sourceLineId: 'line' };
  const order = { status: 'paid', items: [{ lineId: 'line', bundleGift: { id: 'bundle' } }] };
  const ref = { id: code, get: async () => ({ ref, data: () => gift }) };
  const db = {
    collection: (name) => ({ doc: () => name === 'orders' ? { get: async () => ({ data: () => order }) } : ref }),
    runTransaction: async (action) => action({ getAll: async (...refs) => Promise.all(refs.map((reference) => reference.get())),
      update: (_ref, fields) => Object.assign(gift, fields) })
  };
  return { code, gift, order, ref, db };
}

test('only a paid, unrevoked and unexpired bundle gift can be loaded', async () => {
  const { code, gift, order, ref, db } = fixture();
  assert.equal((await loadBundleGift(db, code.toLowerCase(), new Date(100000))).gift, gift);
  await assert.rejects(loadBundleGift(db, code, new Date(200000)), /expired/);
  order.status = 'pending';
  await assert.rejects(loadBundleGift(db, code, new Date(100000)), /unavailable/);
  order.status = 'paid';
  order.items[0].revokedAt = new Date();
  await assert.rejects(loadBundleGift(db, code, new Date(100000)), /unavailable/);
  delete order.items[0].revokedAt;
  order.itemActionPending = { lineId: 'line' };
  await assert.rejects(reserveBundleGifts(db, [ref], 'first', new Date(100000)), /unavailable/);
});

test('a gift is reserved only once, with no timed retry that could spend it twice', async () => {
  const { code, gift, ref, db } = fixture();
  await assert.rejects(reserveBundleGifts(db, [ref, ref], 'first', new Date(100000)), /unavailable/);
  await reserveBundleGifts(db, [ref], 'first', new Date(100000));
  assert.equal(gift.reservedByOrder, 'first');
  await assert.rejects(reserveBundleGifts(db, [ref], 'second', new Date(100000)), /unavailable/);
  await assert.rejects(loadBundleGift(db, code, new Date(100000)), /checkout/);
});
