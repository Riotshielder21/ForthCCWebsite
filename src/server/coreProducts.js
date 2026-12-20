import { FieldValue } from 'firebase-admin/firestore';
import { CORE_PRODUCT_DEFAULTS, CORE_PRODUCT_IDS } from '../constants/coreProducts.js';
import { rateLimit } from './rateLimit.js';

export async function coreProductProblems(db) {
  const refs = CORE_PRODUCT_IDS.map((id) => db.collection('products').doc(id));
  const documents = await db.getAll(...refs);
  return documents.flatMap((document) => !document.exists
    ? [{ id: document.id, name: CORE_PRODUCT_DEFAULTS[document.id].name, status: 'missing' }] : []);
}

export async function restoreCoreProducts(db) {
  return db.runTransaction(async (transaction) => {
    const refs = CORE_PRODUCT_IDS.map((id) => db.collection('products').doc(id));
    const documents = await transaction.getAll(...refs);
    const restored = [];
    for (const document of documents) {
      if (!document.exists) {
        transaction.create(document.ref, { ...CORE_PRODUCT_DEFAULTS[document.id], updatedAt: FieldValue.serverTimestamp() });
        restored.push({ id: document.id, status: 'created' });
      }
    }
    return restored;
  });
}

export function registerCoreProductRoutes(app, { requireAdmin, db }) {
  app.get('/api/admin/core-products', rateLimit(30, 60 * 1000), async (req, res) => {
    try {
      if (!await requireAdmin(req, res)) return;
      if (!db()) return res.status(503).json({ error: 'Product storage is not configured.' });
      res.set('Cache-Control', 'no-store');
      res.json({ problems: await coreProductProblems(db()) });
    } catch (error) {
      console.error('Could not check core products:', error.message);
      res.status(500).json({ error: 'Could not check protected products.' });
    }
  });
  app.post('/api/admin/core-products/restore', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      if (!await requireAdmin(req, res)) return;
      if (!db()) return res.status(503).json({ error: 'Product storage is not configured.' });
      const restored = await restoreCoreProducts(db());
      res.set('Cache-Control', 'no-store');
      res.json({ restored, problems: await coreProductProblems(db()) });
    } catch (error) {
      console.error('Could not restore core products:', error.message);
      res.status(500).json({ error: 'Restore could not be confirmed. Check the catalogue before retrying.' });
    }
  });
}
