import assert from 'node:assert/strict';
import test from 'node:test';
import { inventorySource } from './inventory-source-subscriptions.mjs';

test('live inventory only reads Stripe and reports grouped prices, never subscriber details', async () => {
  const requests = [];
  const request = async (url, options) => {
    requests.push({ url, method: options.method });
    const endpoint = url.replace('https://api.stripe.com/v1/', '');
    let result;
    if (endpoint === 'account') result = { id: 'acct_source' };
    else if (endpoint === 'products/prod_blue') result = { id: 'prod_blue', name: 'Blue Volunteer' };
    else if (endpoint.startsWith('subscriptions?status=active')) result = { data: [{
      id: 'sub_private', customer: 'cus_private', livemode: true,
      items: { data: [{ quantity: 1, price: { id: 'price_blue', product: 'prod_blue', currency: 'gbp', unit_amount: 2000,
        recurring: { interval: 'month', interval_count: 1 } } }] }
    }], has_more: false };
    else if (endpoint.startsWith('subscriptions?status=trialing')) result = { data: [], has_more: false };
    else throw new Error('Unexpected request');
    return { ok: true, json: async () => result };
  };
  const result = await inventorySource({ key: 'rk_live_fixture', accountId: 'acct_source', request });
  assert.equal(result.subscriptionsChecked, 1);
  assert.deepEqual(result.priceGroups.map(({ priceId, count, quantity }) => ({ priceId, count, quantity })),
    [{ priceId: 'price_blue', count: 1, quantity: 1 }]);
  assert.doesNotMatch(JSON.stringify(result), /sub_private|cus_private|rk_live/);
  assert.ok(requests.every(({ method }) => method === 'GET'));
});

test('live inventory refuses wrong key, account, and unexpected test subscriptions', async () => {
  await assert.rejects(inventorySource({ key: 'sk_live_fixture', accountId: 'acct_source' }), /restricted live read-only/);
  const account = async () => ({ ok: true, json: async () => ({ id: 'acct_other' }) });
  await assert.rejects(inventorySource({ key: 'rk_live_fixture', accountId: 'acct_source', request: account }), /does not match/);
  const request = async url => ({ ok: true, json: async () => url.endsWith('/account')
    ? { id: 'acct_source' } : { data: [{ livemode: false }], has_more: false } });
  await assert.rejects(inventorySource({ key: 'rk_live_fixture', accountId: 'acct_source', request }), /non-live/);
});
