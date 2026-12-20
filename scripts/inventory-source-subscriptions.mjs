import { pathToFileURL } from 'node:url';
import path from 'node:path';

const stripeId = value => typeof value === 'string' ? value : value?.id;

export async function inventorySource({ key, accountId, request = fetch }) {
  if (!/^rk_live_[A-Za-z0-9]+$/.test(key || '')) throw new Error('Provide a restricted live read-only Source key.');
  if (!/^acct_[A-Za-z0-9]+$/.test(accountId || '')) throw new Error('Provide the expected Source account ID.');
  const get = async endpoint => {
    const response = await request(`https://api.stripe.com/v1/${endpoint}`, {
      method: 'GET', headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': '2025-02-24.acacia' },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`Stripe inventory read failed (${response.status}); check the restricted key permissions.`);
    return response.json();
  };
  if ((await get('account')).id !== accountId) throw new Error('Source key does not match the expected account.');
  const rows = new Map();
  const products = new Map();
  let reviewed = 0;
  for (const status of ['active', 'trialing']) {
    let cursor = '';
    do {
      const query = new URLSearchParams({ status, limit: '100' });
      if (cursor) query.set('starting_after', cursor);
      const page = await get(`subscriptions?${query}`);
      if (!Array.isArray(page.data)) throw new Error('Stripe returned an invalid subscription list.');
      for (const subscription of page.data) {
        reviewed += 1;
        if (subscription.livemode !== true) throw new Error('Stripe returned a non-live Source subscription.');
        if (subscription.items?.has_more || !Array.isArray(subscription.items?.data) || !subscription.items.data.length) {
          const previous = rows.get('unsupported-items') || { reason: 'Missing or paginated items', count: 0 };
          previous.count += 1;
          rows.set('unsupported-items', previous);
          continue;
        }
        for (const item of subscription.items.data) {
          const price = item.price;
          const priceId = stripeId(price);
          const productId = stripeId(price?.product);
          if (!/^price_[A-Za-z0-9]+$/.test(priceId || '') || !/^prod_[A-Za-z0-9]+$/.test(productId || '')) {
            throw new Error('A Source item has an invalid price or product; inspect it in Stripe.');
          }
          if (!products.has(productId)) {
            const product = await get(`products/${productId}`);
            if (product.id !== productId || typeof product.name !== 'string') throw new Error('Stripe returned an invalid product.');
            products.set(productId, product.name);
          }
          const quantity = Number.isSafeInteger(item.quantity) ? item.quantity : null;
          const discounted = Boolean(subscription.discount || subscription.discounts?.length || item.discounts?.length);
          const group = JSON.stringify([priceId, quantity, subscription.items.data.length, status, discounted]);
          const row = rows.get(group) || { priceId, productId, productName: products.get(productId),
            priceNickname: typeof price.nickname === 'string' ? price.nickname : '',
            currency: price.currency || '', unitAmount: price.unit_amount ?? null,
            interval: price.recurring?.interval || '', intervalCount: price.recurring?.interval_count ?? null,
            quantity, itemsPerSubscription: subscription.items.data.length, status, discounted, count: 0 };
          row.count += 1;
          rows.set(group, row);
        }
      }
      const next = page.has_more ? page.data.at(-1)?.id : '';
      if (page.has_more && (!next || next === cursor)) throw new Error('Stripe pagination did not advance.');
      cursor = next;
    } while (cursor);
  }
  return { sourceAccount: accountId, subscriptionsChecked: reviewed,
    priceGroups: [...rows.values()].sort((a, b) => (a.productName || '').localeCompare(b.productName || '') || (a.priceId || '').localeCompare(b.priceId || '')) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  inventorySource({ key: process.env.STRIPE_REPLACEMENT_PREVIEW_SOURCE_KEY, accountId: process.env.STRIPE_SOURCE_ACCOUNT_ID })
    .then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
