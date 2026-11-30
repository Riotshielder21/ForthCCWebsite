import { FieldValue } from 'firebase-admin/firestore';
import { CORE_PRODUCT_IDS } from '../constants/coreProducts.js';
import { rateLimit } from './rateLimit.js';

const definitions = {
  'boat-hire': {
    name: 'ANNUAL BOAT & KIT HIRE', category: 'SERVICES', basePrice: 85,
    description: 'Unlimited kit hire for the club year.', type: 'yearly-service', pricingMode: 'prorated',
    allowMonthly: false, active: true, sortOrder: 10
  },
  'blue-sub': {
    name: 'BLUE SUBSCRIPTION', category: 'SUBSCRIPTIONS', basePrice: 25,
    description: 'One (1) coached session per week. Covers Polo, Slalom, or Sprint, River Trips and more.',
    hasAnnualDiscount: true, type: 'subscription', pricingMode: 'subscription', allowMonthly: true, active: true, sortOrder: 60
  },
  'gold-sub': {
    name: 'GOLD SUBSCRIPTION', category: 'SUBSCRIPTIONS', basePrice: 30,
    description: 'Unlimited coached sessions. Ideal for competitive Sprint and Marathon paddlers, Canoe polo and more.',
    hasAnnualDiscount: true, type: 'subscription', pricingMode: 'subscription', allowMonthly: true, active: true, sortOrder: 70
  }
};

export async function coreProductProblems(db) {
  const refs = CORE_PRODUCT_IDS.map((id) => db.collection('products').doc(id));
  const documents = await db.getAll(...refs);
  return documents.flatMap((document) => !document.exists
    ? [{ id: document.id, name: definitions[document.id].name, status: 'missing' }]
    : document.data().active === false ? [{ id: document.id, name: document.data().name || definitions[document.id].name, status: 'inactive' }] : []);
}

export async function restoreCoreProducts(db) {
  return db.runTransaction(async (transaction) => {
    const refs = CORE_PRODUCT_IDS.map((id) => db.collection('products').doc(id));
    const documents = await transaction.getAll(...refs);
    const restored = [];
    for (const document of documents) {
      if (!document.exists) {
        transaction.create(document.ref, { ...definitions[document.id], updatedAt: FieldValue.serverTimestamp() });
        restored.push({ id: document.id, status: 'created' });
      } else if (document.data().active === false) {
        transaction.update(document.ref, { active: true, updatedAt: FieldValue.serverTimestamp() });
        restored.push({ id: document.id, status: 'reactivated' });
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
