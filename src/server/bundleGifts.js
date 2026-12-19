import { bundleGiftCode } from '../utils/bundleGifts.js';
import { rateLimit } from './rateLimit.js';

const unavailable = () => Object.assign(new Error('This gift code is unavailable, expired or already in checkout. Contact the club if a previous checkout is uncertain.'), { status: 409 });

export async function loadBundleGift(db, value, now = new Date()) {
  const code = bundleGiftCode(value);
  if (!code) throw unavailable();
  const ref = db.collection('discountCodes').doc(code);
  const document = await ref.get();
  const gift = document.data();
  if (!gift?.bundleGift || gift.status !== 'active' || gift.reservedByOrder
    || typeof gift.expiresAt?.toMillis !== 'function' || gift.expiresAt.toMillis() <= now.getTime()) throw unavailable();
  const order = (await db.collection('orders').doc(gift.orderRef).get()).data();
  if (order?.status !== 'paid' || order.itemActionPending?.lineId === gift.sourceLineId || !order.items?.some((item) => item.bundleGift && !item.revokedAt
    && item.lineId === gift.sourceLineId)) throw unavailable();
  return { ref, gift };
}

export async function reserveBundleGifts(db, references, orderRef, now = new Date()) {
  if (!references.length) return;
  if (new Set(references.map((ref) => ref.id)).size !== references.length) throw unavailable();
  await db.runTransaction(async (tx) => {
    const documents = await tx.getAll(...references);
    for (const document of documents) {
      const gift = document.data();
      if (!gift?.bundleGift || gift.status !== 'active' || gift.reservedByOrder || gift.expiresAt.toMillis() <= now.getTime()) throw unavailable();
    }
    const sources = await tx.getAll(...documents.map((document) => db.collection('orders').doc(document.data().orderRef)));
    sources.forEach((source, index) => {
      const order = source.data();
      const gift = documents[index].data();
      if (order?.status !== 'paid' || order.itemActionPending?.lineId === gift.sourceLineId
        || !order.items?.some((item) => item.lineId === gift.sourceLineId && item.bundleGift && !item.revokedAt)) throw unavailable();
    });
    // No timed lease: a delayed or uncertain payment must not let the same gift fund a second checkout.
    references.forEach((ref) => tx.update(ref, { reservedByOrder: orderRef }));
  });
}

export function registerBundleGiftRoutes(app, { db }) {
  app.post('/api/bundle-gifts/offer', rateLimit(10, 60 * 1000), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!db()) return res.status(503).json({ error: 'Gift storage is unavailable.' });
    try {
      const { gift } = await loadBundleGift(db(), req.body?.code);
      return res.json({ bundle: gift.bundleGift });
    } catch (error) {
      console.error('Could not check bundle gift:', error.message);
      return res.status(error.status || 503).json({ error: error.status ? error.message : 'The gift could not be checked. Please try again.' });
    }
  });
}
