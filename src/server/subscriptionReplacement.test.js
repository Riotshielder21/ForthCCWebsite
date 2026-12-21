import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { emailBlockId } from './emailSuppression.js';
import { applyReplacementCredit, gapPence, replacementCredit, replacementCreditPence } from './replacementCredit.js';
import { claimReplacement, completeReplacement, releaseUncertainReplacementCheckout, replacementDetails, replacementItems, replacementOffer, replacementSource, replacementTokenHash, stopReplacedSubscription } from './subscriptionReplacement.js';
import { subscriptionReplacementEmail } from '../utils/subscriptionReplacementEmail.js';

function fixture() {
  const email = 'subscriber@example.test';
  const quotedAt = Math.floor(Date.now() / 1000);
  const price = { id: 'price_old', recurring: { interval: 'month', interval_count: 1 } };
  const oldSubscription = { id: 'sub_old', livemode: false, status: 'active', customer: { email },
    items: { data: [{ id: 'si_old', price, quantity: 1 }] } };
  oldSubscription.latest_invoice = { ...paidInvoice(oldSubscription, price, quotedAt - day, quotedAt + 29 * day, 2500), id: 'in_old' };
  const oldCredit = replacementCredit(oldSubscription, oldSubscription.latest_invoice, quotedAt);
  const invite = { sourceAccount: 'acct_source', destinationAccount: 'acct_dest', sourceId: 'sub_old',
    orderRef: 'order', emailHash: emailBlockId(email), productIds: ['product'], sourceTerms: { itemId: 'si_old', priceId: 'price_old', quantity: 1 } };
  const order = { email, status: 'paid', stripe: { mode: 'test' }, replacementCredit: { ...oldCredit, sourceInvoiceId: 'in_old', quotedAt,
    sourceFirstChargeAt: oldCredit.firstChargeAt, sourcePaidPence: oldCredit.paidPence, sourcePaidUntil: oldCredit.paidUntil },
    items: [{ id: 'product', monthly: true, debits: 2, lineId: 'line', stripeSubscriptionItemId: 'si_new' }],
    subscriptionPlan: { status: 'active', groups: [{ lineIds: ['line'], recorded: true, created: true, stripeSubscriptionId: 'sub_new' }] } };
  const calls = [];
  const source = async (path, method, params) => {
    calls.push({ path, method, params });
    if (path === 'account') return { id: 'acct_source' };
    if (path.startsWith('invoices?')) return { data: [] };
    if (method === 'DELETE') return { id: 'sub_old', status: 'canceled' };
    return oldSubscription;
  };
  const destination = async path => path === 'account' ? { id: 'acct_dest' } : {
    livemode: false, status: 'active', items: { data: [{ id: 'si_new', metadata: { line_id: 'line', order_ref: 'order' } }] }
  };
  return { params: { order, orderRef: 'order', invite, source, destination }, calls };
}

test('only a verified new subscription cancels the matching old one immediately without invoicing', async () => {
  const { params, calls } = fixture();
  await stopReplacedSubscription(params);
  assert.deepEqual(calls.filter(call => call.method === 'DELETE'), [
    { path: 'subscriptions/sub_old', method: 'DELETE', params: { invoice_now: 'false', prorate: 'false' } }
  ]);
});

test('replacement Source key must match the configured live or test website mode', async t => {
  const previous = {
    WEBSITE_ISLIVE: process.env.WEBSITE_ISLIVE,
    LOCAL_FIREBASE_EMULATORS: process.env.LOCAL_FIREBASE_EMULATORS,
    STRIPE_REPLACEMENT_SOURCE_KEY: process.env.STRIPE_REPLACEMENT_SOURCE_KEY
  };
  process.env.WEBSITE_ISLIVE = 'true';
  process.env.LOCAL_FIREBASE_EMULATORS = 'false';
  process.env.STRIPE_REPLACEMENT_SOURCE_KEY = 'rk_live_fixture';
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    return { ok: true, json: async () => ({ id: 'acct_source' }) };
  });
  assert.deepEqual(await replacementSource('account'), { id: 'acct_source' });
  assert.match(requests[0].init.headers.Authorization, /rk_live_fixture/);
  process.env.STRIPE_REPLACEMENT_SOURCE_KEY = 'rk_test_fixture';
  await assert.rejects(replacementSource('account'), /Stripe live key/);
  assert.equal(requests.length, 1, 'a mismatched key is rejected before making a request');
});

test('a live replacement stops only a live Source subscription after a live replacement is verified', async () => {
  const { params, calls } = fixture();
  params.invite.livemode = true;
  params.order.stripe.mode = 'live';
  const source = params.source;
  params.source = async (...args) => {
    const result = await source(...args);
    return args[0] === 'account' || args[1] === 'DELETE' ? result : { ...result, livemode: true };
  };
  const destination = params.destination;
  params.destination = async (...args) => {
    const result = await destination(...args);
    return args[0] === 'account' ? result : { ...result, livemode: true };
  };
  await stopReplacedSubscription(params);
  assert.equal(calls.some(call => call.method === 'DELETE'), true);

  const mismatch = fixture();
  mismatch.params.invite.livemode = true;
  mismatch.params.order.stripe.mode = 'live';
  await assert.rejects(stopReplacedSubscription(mismatch.params), /old subscription stop|changed|paid replacement/i);
  assert.equal(mismatch.calls.some(call => call.method === 'DELETE'), false);
});

test('unpaid, unrelated, inactive, or misattributed checkouts cannot cancel Source', async () => {
  const cases = [
    params => { params.order.status = 'pending'; },
    params => { params.order.items[0].id = 'unrelated'; },
    params => { params.order.subscriptionPlan.status = 'failed'; },
    params => {
      const destination = params.destination;
      params.destination = async path => path === 'account' ? destination(path) : {
        livemode: false, status: 'active', items: { data: [{ id: 'si_new', metadata: { line_id: 'line', order_ref: 'another-order' } }] }
      };
    }
  ];
  for (const change of cases) {
    const { params, calls } = fixture();
    change(params);
    await assert.rejects(stopReplacedSubscription(params));
    assert.equal(calls.some(call => call.method === 'DELETE'), false);
  }
});

test('changed or unsupported source items and duplicate replacement lines never cancel Source', async () => {
  const cases = [
    params => { params.invite.sourceTerms.quantity = 2; },
    params => { params.invite.sourceTerms.itemId = 'si_changed'; },
    params => { delete params.invite.sourceTerms; },
    params => { params.order.items.push({ ...params.order.items[0], lineId: 'other' }); params.order.subscriptionPlan.groups[0].lineIds.push('other'); }
  ];
  for (const change of cases) {
    const { params, calls } = fixture();
    change(params);
    await assert.rejects(stopReplacedSubscription(params));
    assert.equal(calls.some(call => call.method === 'DELETE'), false);
  }
});

test('a later or refunded Source invoice prevents cancellation after checkout', async () => {
  for (const change of [
    params => { params.order.replacementCredit.sourceInvoiceId = 'in_previous'; },
    params => { params.order.replacementCredit.sourcePaidPence += 1; },
    params => { params.order.replacementCredit.sourcePaidUntil += day; },
    params => { delete params.order.replacementCredit.quotedAt; },
    params => {
      const source = params.source;
      params.source = async (...args) => {
        const result = await source(...args);
        if (args[0].startsWith('subscriptions/') && args[1] !== 'DELETE') {
          return { ...result, latest_invoice: { ...result.latest_invoice, charge: { ...result.latest_invoice.charge, amount_refunded: 1 } } };
        }
        return result;
      };
    }
  ]) {
    const { params, calls } = fixture();
    change(params);
    await assert.rejects(stopReplacedSubscription(params), /Source payment changed/);
    assert.equal(calls.some(call => call.method === 'DELETE'), false);
  }
});

test('dry-run emails have official HTML and text, and local preview links never store live billing identifiers', () => {
  const script = fileURLToPath(new URL('../../scripts/invite-subscription-replacements.mjs', import.meta.url));
  const fakeProvider = `
    import assert from 'node:assert/strict';
    import { google } from ${JSON.stringify(import.meta.resolve('googleapis'))};
    import { DocumentReference } from ${JSON.stringify(import.meta.resolve('firebase-admin/firestore'))};
    import { createHash } from 'node:crypto';
    let requests = 0;
    let invitation;
    let reads = 0;
    DocumentReference.prototype.create = async function(value) {
      assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8080');
      assert.equal(this.firestore.projectId, 'demo-fcc');
      assert.equal(value.previewOnly, true);
      assert.equal(value.sourceId, 'sub_preview');
      assert.doesNotMatch(JSON.stringify(value), /sub_real|cus_real|private-customer/);
      invitation = value;
    };
    globalThis.fetch = async (url, request) => {
      assert.equal(process.env.LOCAL_PREVIEW, 'yes');
      if (url === 'http://localhost:3000') return new Response('Local website');
      assert.equal(request.method, 'GET');
      const path = url.replace('https://api.stripe.com/v1/', '');
      let value;
      if (path === 'account') {
        value = { id: request.headers.Authorization === 'Bearer sk_test_dest' ? 'acct_destination' : 'acct_source' };
      } else if (path === 'subscriptions?status=active&limit=1') {
        value = {data:[{id:'sub_real',customer:'cus_real',livemode:true,items:{data:[{price:{product:'prod_old'}}]}}]};
      } else if (path === 'products/prod_old') value = {name:'Boat <storage>'};
      else throw new Error('Unexpected Stripe read: ' + path);
      reads++;
      return new Response(JSON.stringify(value));
    };
    google.gmail = ({ version, auth }) => {
      assert.equal(version, 'v1');
      assert.deepEqual(auth.scopes, ['https://www.googleapis.com/auth/gmail.send']);
      return { users: { messages: { send: async (request, options) => {
      requests++;
      assert.equal(request.userId, 'me');
      assert.equal(options.retry, false);
      const mail = Buffer.from(request.requestBody.raw, 'base64url').toString();
      assert.match(mail, /To: pilot@example.test/);
      assert.match(mail, /From: .*club@example.test/);
      assert.match(mail, /Subject: \\[TEST ONLY\\]/);
      assert.match(mail, /Content-Type: multipart\\/alternative/);
      const parts = [...mail.matchAll(/Content-Type: text\\/(plain|html); charset=UTF-8\\r\\nContent-Transfer-Encoding: base64\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+)/g)];
      assert.equal(parts.length, 2);
      const body = Buffer.from(parts[0][2].replace(/\\s/g, ''), 'base64').toString();
      const html = Buffer.from(parts[1][2].replace(/\\s/g, ''), 'base64').toString();
      assert.match(body, /Dear subscriber/);
      assert.match(html, /<h1[^>]*>Update your Forth Canoe Club subscription/);
      assert.doesNotMatch(body + html, /fictional|£120|300 days|Neither annual rule/);
      if (process.env.LOCAL_PREVIEW === 'yes') {
        const token = new URL(body.match(/http:\\/\\/localhost:3000\\/membership#replace=[a-f0-9.]+/)[0]).hash.slice('#replace='.length);
        assert.equal(createHash('sha256').update(token).digest('hex'), invitation.tokenHash);
        assert.equal(invitation.emailHash, createHash('sha256').update('pilot@example.test').digest('hex'));
        assert.match(html, /Boat &lt;storage&gt;/);
        assert.match(html, /href="http:\\/\\/localhost:3000\\/membership#replace=/);
      }
      if (process.env.MAIL_FAILURE === 'yes') throw new Error('Private provider error');
      if (process.env.MAIL_FAILURE === 'missing-id') return {data:{}};
      return {data:{id:'test-provider-receipt'}};
      } } } };
    };
    process.on('exit', () => {
      assert.equal(requests, 1);
      assert.equal(reads, process.env.LOCAL_PREVIEW === 'yes' ? 4 : 0);
    });
  `;
  for (const failure of ['no', 'yes', 'missing-id', 'local-preview']) {
    const local = failure === 'local-preview';
    const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(fakeProvider)}`, script, '--dry-run', ...(local ? ['--local-link'] : [])],
      { env: {
        GOOGLE_WORKSPACE_DELEGATED_USER: 'website@example.test', GOOGLE_WORKSPACE_SENDER: 'club@example.test',
        FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'fixture@example.test', private_key: 'fixture' }),
        STRIPE_REPLACEMENT_TEST_INBOX: 'pilot@example.test', MAIL_FAILURE: failure,
        ...(local ? { LOCAL_PREVIEW: 'yes', STRIPE_SECRET_KEY: 'sk_test_dest', STRIPE_REPLACEMENT_PREVIEW_SOURCE_KEY: 'rk_live_readonly' } : {})
      }, encoding: 'utf8' });
    assert.equal(result.status, failure === 'no' || local ? 0 : 1, result.stderr);
    if (local) assert.deepEqual(JSON.parse(result.stdout), {
      dryRun: true, previewSent: true, checked: 1, localLink: true, liveCancellationEnabled: false
    });
    else if (failure === 'no') assert.deepEqual(JSON.parse(result.stdout), { dryRun: true, previewSent: true, checked: 0 });
    else {
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /Sent folder before retrying/);
      assert.doesNotMatch(result.stderr, /Private provider error/);
    }
  }
});

test('local preview can claim and verify a sandbox order but can never cancel the live Source', async t => {
  const { params, calls } = fixture();
  const env = { LOCAL_FIREBASE_EMULATORS: 'true', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GCLOUD_PROJECT: 'demo-fcc' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const token = `${'a'.repeat(64)}.${'b'.repeat(64)}`;
  params.invite = { ...params.invite, previewOnly: true, productIds: [], sourceId: 'sub_preview',
    expiresAt: { toMillis: () => Date.now() + 60000 }, tokenHash: replacementTokenHash(token) };
  params.order = { ...params.order, replacementInvite: 'a'.repeat(64) };
  const updates = [];
  const reference = collection => ({
    get: async () => ({ data: () => collection === 'orders' ? params.order : params.invite })
  });
  const db = {
    collection: collection => ({ doc: () => reference(collection) }),
    getAll: async (...refs) => refs.map(() => ({ exists: false, data: () => undefined })),
    runTransaction: async action => action({ get: ref => ref.get(), update: () => {} }),
    batch: () => ({ update: (ref, fields) => updates.push(fields), commit: async () => {} })
  };
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Preview must not call Source'); });
  await claimReplacement(db, {
    token, email: params.order.email, orderRef: 'order', items: params.order.items,
    subscriptionPlan: params.order.subscriptionPlan, destination: params.destination
  });
  await completeReplacement(db, 'order', {
    destination: params.destination,
    attention: { settle: async () => {}, raise: () => assert.fail('Unexpected cancellation warning') }
  });
  assert.deepEqual(updates, [{ previewComplete: true }, { replacementStatus: 'preview-complete' }]);
  const now = Math.floor(Date.now() / 1000);
  params.invite.previewPlan = { paidPence: 2500, start: now - 2 * day, end: now + 28 * day + 3600 };
  const details = await replacementDetails(db, { token });
  assert.deepEqual([details.interval, details.credit.unusedDays, details.credit.paidPence], ['month', 28, 2500],
    'a local preview shows the credit from its stored amounts, from the link alone');
  assert.equal((await claimReplacement(db, { token, email: params.order.email, orderRef: 'order', items: params.order.items,
    subscriptionPlan: params.order.subscriptionPlan, destination: params.destination })).plan.unusedDays, 28);
  await assert.rejects(stopReplacedSubscription(params), /must never cancel/);
  assert.equal(calls.length, 0);
  params.invite.previewComplete = true;
  await assert.rejects(replacementDetails(db, { token }), /unavailable/, 'a completed preview link no longer opens');
  process.env.LOCAL_FIREBASE_EMULATORS = 'false';
  await assert.rejects(claimReplacement(db, { token, email: params.order.email }), /unavailable/);
});

test('a replacement retry requires a confirmed expired, unpaid Stripe checkout for the same order', async t => {
  for (const [key, value] of Object.entries({ LOCAL_FIREBASE_EMULATORS: 'true', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GCLOUD_PROJECT: 'demo-fcc' })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const { params } = fixture();
  const token = `${'a'.repeat(64)}.${'b'.repeat(64)}`;
  const id = 'a'.repeat(64);
  const originalInvite = { ...params.invite, previewOnly: true, productIds: [], sourceId: 'sub_preview', orderRef: 'old-order',
    expiresAt: { toMillis: () => Date.now() + 60000 }, tokenHash: replacementTokenHash(token) };
  const originalOrder = { email: params.order.email, status: 'failed', replacementInvite: id,
    stripe: { mode: 'test', sessionId: 'cs_test_old' } };
  const run = async (session, changeOrder = () => {}) => {
    const invite = { ...originalInvite };
    const order = structuredClone(originalOrder);
    const references = {
      subscriptionReplacementInvites: { get: async () => ({ data: () => invite }) },
      orders: { get: async () => ({ data: () => order }) }
    };
    const db = {
      collection: name => ({ doc: () => references[name] || {} }),
      getAll: async (...refs) => refs.map(() => ({ exists: false, data: () => undefined })),
      runTransaction: async action => action({ get: ref => ref.get(), update: (_ref, fields) => Object.assign(invite, fields) })
    };
    const destination = async path => {
      if (path === 'account') return { id: 'acct_dest' };
      changeOrder(order);
      return session;
    };
    await claimReplacement(db, { token, email: params.order.email, orderRef: 'new-order',
      items: params.order.items, subscriptionPlan: params.order.subscriptionPlan, destination });
    return invite.orderRef;
  };
  const expired = { id: 'cs_test_old', livemode: false, metadata: { order_ref: 'old-order' }, status: 'expired', payment_status: 'unpaid' };
  assert.equal(await run(expired), 'new-order');
  for (const session of [
    { ...expired, status: 'open' },
    { ...expired, status: 'complete', payment_status: 'paid' },
    { ...expired, metadata: { order_ref: 'another-order' } },
    { ...expired, livemode: true }
  ]) await assert.rejects(run(session), /not been confirmed expired/);
  await assert.rejects(run(expired, order => { order.status = 'paid'; }), /already started/);
  await assert.rejects(run(expired, order => { order.stripe.sessionId = 'cs_test_other'; }), /already started/);
});

test('staff can release an uncertain replacement only after confirming no Checkout Session was recorded', async t => {
  const previous = { WEBSITE_ISLIVE: process.env.WEBSITE_ISLIVE, LOCAL_FIREBASE_EMULATORS: process.env.LOCAL_FIREBASE_EMULATORS };
  process.env.WEBSITE_ISLIVE = 'false';
  process.env.LOCAL_FIREBASE_EMULATORS = 'false';
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const order = { status: 'failed', replacementStatus: 'needs-review', replacementInvite: 'invite', stripe: { mode: 'test' } };
  const invite = { orderRef: 'order' };
  const records = new Map([['orders/order', order], ['subscriptionReplacementInvites/invite', invite]]);
  const db = {
    collection: name => ({ doc: id => ({ path: `${name}/${id}` }) }),
    runTransaction: async action => action({
      get: async reference => ({ data: () => records.get(reference.path) }),
      update: (reference, fields) => Object.assign(records.get(reference.path), fields)
    })
  };
  await releaseUncertainReplacementCheckout(db, 'order', 'admin-uid');
  assert.equal(invite.orderRef, '');
  assert.equal(invite.lastRecoveredOrderRef, 'order');
  assert.equal(order.replacementStatus, 'retryable');
  assert.equal(order.replacementRecovery.confirmedNoCheckoutBy, 'admin-uid');
  order.replacementStatus = 'needs-review';
  order.stripe.sessionId = 'cs_test_present';
  await assert.rejects(releaseUncertainReplacementCheckout(db, 'order', 'admin-uid'), /not eligible/);
});

test('local link refuses live checkout keys and remote database or website targets before sending', () => {
  const script = fileURLToPath(new URL('../../scripts/invite-subscription-replacements.mjs', import.meta.url));
  for (const settings of [
    { STRIPE_REPLACEMENT_TEST_URL: 'https://club.example.test' },
    { FIRESTORE_EMULATOR_HOST: 'remote.example.test:8080' },
    { STRIPE_REPLACEMENT_TEST_PROJECT: 'real-project' }
  ]) {
    const result = spawnSync(process.execPath, [script, '--dry-run', '--local-link'], {
      env: { STRIPE_REPLACEMENT_PREVIEW_SOURCE_KEY: 'rk_live_fixture',
        STRIPE_REPLACEMENT_TEST_INBOX: 'pilot@example.test', ...settings }, encoding: 'utf8'
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /loopback/);
  }
});

test('live invitation preview reads only the named subscription and never sends mail', () => {
  const directory = mkdtempSync(join(tmpdir(), 'fcc-replacement-preview-'));
  try {
    const mapping = join(directory, 'mapping.json');
    writeFileSync(mapping, JSON.stringify({ price_monthly: { id: 'blue-sub', name: 'Monthly Club Subscription' } }));
    const script = fileURLToPath(new URL('../../scripts/invite-subscription-replacements.mjs', import.meta.url));
    const now = Math.floor(Date.now() / 1000);
    const fakeProvider = `
      import assert from 'node:assert/strict';
      const start = ${now} - 86400;
      const end = ${now} + 29 * 86400;
      const price = { id: 'price_monthly', recurring: { interval: 'month', interval_count: 1 } };
      const subscription = { id: 'sub_one', livemode: true, status: process.env.PREVIEW_STATUS || 'active', customer: { email: 'member@example.test' },
        items: { data: [{ id: 'si_source', price, quantity: 1 }] }, latest_invoice: 'in_one' };
      const invoice = { id: 'in_one', status: 'paid', currency: 'gbp', subscription: 'sub_one', amount_paid: 3000, amount_due: 3000,
        charge: { paid: true, currency: 'gbp', amount: 3000, amount_refunded: 0, disputed: false },
        lines: { data: [{ type: 'subscription', proration: false, quantity: 1, period: { start, end }, price }] } };
      const requests = [];
      globalThis.fetch = async (url, init) => {
        requests.push(String(url));
        if (String(url) === 'https://api.example.test/api/availability') return { ok: true, json: async () => ({ products: [
          { id: 'blue-sub', name: 'Blue', category: 'SUBSCRIPTIONS', pricingMode: 'subscription', allowMonthly: true, hasAnnualDiscount: true, basePrice: 35 }] }) };
        if (String(url) === 'https://api.example.test/api/volunteer-benefits') return { ok: true, json: async () => ({ tiers: [] }) };
        assert.match(init.headers.Authorization, /rk_live_fixture/);
        const path = new URL(url).pathname.replace('/v1/', '');
        if (path === 'account') return { ok: true, json: async () => ({ id: 'acct_source' }) };
        if (path === 'subscriptions/sub_one') return { ok: true, json: async () => subscription };
        if (path === 'invoices/in_one') return { ok: true, json: async () => invoice };
        throw new Error('Unexpected request: ' + path);
      };
      process.on('exit', () => assert.equal(requests.length, 5));
    `;
    for (const status of ['active', 'trialing']) {
      const result = spawnSync(process.execPath, [
        '--import', `data:text/javascript,${encodeURIComponent(fakeProvider)}`,
        script, '--preview-live', 'sub_one', mapping
      ], { env: {
        WEBSITE_ISLIVE: 'true', STRIPE_REPLACEMENT_ENABLED: 'true', PREVIEW_STATUS: status,
        STRIPE_REPLACEMENT_SOURCE_KEY: 'rk_live_fixture', STRIPE_REPLACEMENT_API_URL: 'https://api.example.test',
        STRIPE_SOURCE_ACCOUNT_ID: 'acct_source', STRIPE_DEST_ACCOUNT_ID: 'acct_destination'
      }, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const preview = JSON.parse(result.stdout);
      assert.equal(preview.previewOnly, true);
      assert.doesNotMatch(preview.subject, /TEST ONLY/);
      assert.match(preview.body, /Monthly Club Subscription\n\nYour replacement subscription and billing frequency are already set in your basket\..*continue to checkout to confirm\.\n\n- Original cost:/);
      assert.match(preview.html, /Monthly Club Subscription<\/li><\/ul>\s*<p>Your replacement subscription and billing frequency are already set in your basket\..*continue to checkout to confirm\.<\/p><ul><li>Original cost:/);
      assert.match(preview.body, /- Original cost: £30\.00 a month\n- Paid until .*: (\d+) days remaining\n- Credit: £\d+\.\d\d \(\1 days at £35\.00 a month\)/);
      assert.match(preview.body, /- Up £5\.00 a month from your current £30\.00 a month/);
      assert.match(preview.body, /replace=PREVIEW-ONLY/);
      assert.doesNotMatch(JSON.stringify(preview), /member@example\.test|sub_one|si_source/);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const paidInvoice = (subscription, price, start, end, amount) => ({
  status: 'paid', currency: 'gbp', subscription: subscription.id, amount_paid: amount, amount_due: amount,
  charge: { paid: true, currency: 'gbp', amount, amount_refunded: 0, disputed: false },
  lines: { data: [{ type: 'subscription', proration: false, quantity: 1, period: { start, end }, price }] }
});
const day = 86400;

test('yearly replacement: paid until after the coming 1 March is card only with exact credit for the covered days; before it, pay only the gap', () => {
  const price = { id: 'price_annual', recurring: { interval: 'year', interval_count: 1 } };
  const subscription = { id: 'sub_annual', items: { data: [{ price, quantity: 1 }] } };
  const at = (iso) => Date.parse(iso) / 1000;
  const now = at('2026-12-20T12:00:00Z');
  const into = paidInvoice(subscription, price, at('2026-03-15T00:00:00Z'), at('2027-03-15T00:00:00Z'), 15500);
  const plan = replacementCredit(subscription, into, now);
  assert.deepEqual(plan, { interval: 'year', coveredDays: 14, nextYearDays: 366, unusedDays: 84,
    paidPence: 15500, paidUntil: at('2027-03-15T00:00:00Z'), cardOnly: true, firstChargeAt: '2027-03-01T00:00:00.000Z' });
  assert.equal(replacementCreditPence(plan, 18000), 689, '14 days of the new £180 a year over the 366-day 2027 club year');
  const mostly = replacementCredit(subscription, paidInvoice(subscription, price, at('2027-02-01T00:00:00Z'), at('2028-02-01T00:00:00Z'), 15500),
    at('2027-02-10T12:00:00Z'));
  assert.deepEqual([mostly.coveredDays, replacementCreditPence(mostly, 18000)], [337, 16574], '300+ days of the new club year follow the same rule');
  assert.equal(replacementCreditPence({ ...mostly, coveredDays: 400 }, 18000), 18000, 'never more than a year');
  const before = replacementCredit(subscription, paidInvoice(subscription, price, at('2026-02-01T00:00:00Z'), at('2027-02-01T00:00:00Z'), 15500), now);
  assert.deepEqual([before.cardOnly, replacementCreditPence(before, 18000), before.gapDays, before.yearDays], [false, 0, 28, 365]);
  assert.equal(gapPence({ pricePence: 4800, yearlyPence: 24000 }, before), 1841, '28/365 of £240');
  assert.equal(gapPence({ pricePence: 1000, yearlyPence: 24000 }, before), 1000, 'never more than the usual rest-of-year charge');
  assert.equal(replacementCredit(subscription, { ...into, charge: { ...into.charge, amount_refunded: 1 } }, now), null);
});

test('monthly credit is the whole unused days of the last payment', () => {
  const price = { id: 'price_monthly', recurring: { interval: 'month', interval_count: 1 } };
  const subscription = { id: 'sub_monthly', items: { data: [{ price, quantity: 1 }] } };
  const start = Date.parse('2026-11-17T00:00:00Z') / 1000;
  const end = start + 30 * day;
  const plan = replacementCredit(subscription, paidInvoice(subscription, price, start, end, 2500), end - 27.5 * day);
  assert.deepEqual([plan.interval, plan.unusedDays, plan.yearDays, plan.cardOnly], ['month', 27, 365, false]);
  assert.equal(replacementCreditPence(plan, 1500), 1332, '27 days of the new £15 a month, annualised over 365 days');
  assert.equal(replacementCredit(subscription, paidInvoice(subscription, price, start, end, 2500), start - day), null, 'a payment for a future period is not checked');
  assert.equal(replacementCredit({ ...subscription, items: { data: [{ price, quantity: 2 }] } },
    paidInvoice(subscription, price, start, end, 2500), start), null);
  const invoice = paidInvoice(subscription, price, start, end, 2500);
  invoice.lines.data[0].quantity = 2;
  assert.equal(replacementCredit(subscription, invoice, start), null);
});

test('credits only the subscription on an independently allocated invoice, refusing ambiguous adjustments', () => {
  const price = { id: 'price_annual', recurring: { interval: 'year', interval_count: 1 } };
  const subscription = { id: 'sub_annual', items: { data: [{ price, quantity: 1 }] } };
  const start = Date.parse('2026-06-01T00:00:00Z') / 1000;
  const end = start + 365 * day;
  const invoice = paidInvoice(subscription, price, start, end, 15000);
  invoice.lines.data[0].amount = 12000;
  invoice.lines.data.unshift({ type: 'invoiceitem', proration: false, amount: 3000, discount_amounts: [] });
  Object.assign(invoice, { subtotal: 15000, total: 15000, discount: null, discounts: [], total_discount_amounts: [],
    tax: null, total_tax_amounts: [], starting_balance: 0, ending_balance: 0, pre_payment_credit_notes_amount: 0, post_payment_credit_notes_amount: 0 });
  const now = Date.parse('2026-12-01T00:00:00Z') / 1000;
  const credit = replacementCredit(subscription, invoice, now);
  assert.equal(credit.coveredDays, 92, '92 days after 1 March');
  assert.equal(credit.paidPence, 12000);
  for (const change of [
    copy => { copy.total_discount_amounts = [{ amount: 100 }]; },
    copy => { copy.lines.data[0].amount = 2999; },
    copy => { copy.lines.data[0].proration = true; },
    copy => { copy.lines.data.push({ ...copy.lines.data[1] }); },
    copy => { copy.charge.amount_refunded = 1; }
  ]) {
    const copy = structuredClone(invoice);
    change(copy);
    assert.equal(replacementCredit(subscription, copy, now), null);
  }
});

test('credit comes off the replaced lines\' first payments, and what is left is carried forward', () => {
  const items = [{ id: 'membership', pricePence: 3000 }, { id: 'blue', monthly: true, monthlyPence: 1000, pricePence: 1000 },
    { id: 'gold', monthly: true, monthlyPence: 1500, pricePence: 1500 }];
  const some = applyReplacementCredit(items, ['blue', 'gold'], { interval: 'month', unusedDays: 24, yearDays: 360 });
  assert.deepEqual([some.items.map((item) => item.pricePence), some.appliedPence, some.carryForwardPence], [[3000, 0, 500], 2000, 0]);
  const more = applyReplacementCredit(items, ['blue', 'gold'], { interval: 'month', unusedDays: 48, yearDays: 360 });
  assert.deepEqual([more.items.map((item) => item.pricePence), more.appliedPence, more.carryForwardPence], [[3000, 0, 0], 2500, 1500]);
  const yearly = [{ id: 'gold', yearly: true, pricePence: 11520, firstDebitAt: 'next March' }];
  const cardOnly = applyReplacementCredit(yearly, ['gold'], { cardOnly: true, firstChargeAt: '2028-03-01T00:00:00.000Z' }, { timestamp: (iso) => `at ${iso}` });
  assert.deepEqual([cardOnly.items[0].pricePence, cardOnly.items[0].firstDebitAt, cardOnly.appliedPence, cardOnly.carryForwardPence],
    [0, 'at 2028-03-01T00:00:00.000Z', 11520, 0], 'nothing now; the first yearly payment moves to the 1 March after the old year');
  const credited = applyReplacementCredit([{ ...yearly[0], yearlyPence: 18000 }], ['gold'],
    { interval: 'year', cardOnly: true, coveredDays: 14, nextYearDays: 366, firstChargeAt: '2027-03-01T00:00:00.000Z' });
  assert.deepEqual([credited.creditPence, credited.carryForwardPence], [689, 689], 'credit for covered days, at the new yearly price, comes off the 1 March payment');
  const gap = applyReplacementCredit([{ id: 'gold', yearly: true, yearlyPence: 24000, pricePence: 4800 }], ['gold'], { interval: 'year', gapDays: 28, yearDays: 365 });
  assert.deepEqual([gap.items[0].pricePence, gap.appliedPence, gap.carryForwardPence], [1841, 2959, 0]);
  assert.equal(applyReplacementCredit(items, ['blue'], null).items, items);
});

test('a yearly invitation needs the replacement paid yearly, and a monthly one monthly', () => {
  const order = (line) => ({ items: [{ id: 'gold', lineId: 'l1', ...line }], subscriptionPlan: { groups: [{ lineIds: ['l1'] }] } });
  assert.equal(replacementItems({ productIds: ['gold'] }, order({ monthly: true })), true, 'older invitations are monthly');
  assert.equal(replacementItems({ productIds: ['gold'], interval: 'year' }, order({ monthly: true })), false);
  assert.equal(replacementItems({ productIds: ['gold'], interval: 'year' }, order({ yearly: true })), true);
});

test('a chosen household line alone receives replacement credit and is verified for cancellation', async () => {
  const { params, calls } = fixture();
  const second = { ...params.order.items[0], lineId: 'other', stripeSubscriptionItemId: 'si_other', pricePence: 1500 };
  Object.assign(params.order.items[0], { pricePence: 1000, monthlyPence: 1000 });
  params.order.items.push({ ...second, monthlyPence: 1500 });
  params.order.subscriptionPlan.groups[0].lineIds.push('other');
  params.order.replacementLineId = 'line';
  const credit = applyReplacementCredit(params.order.items, ['product'], { interval: 'month', unusedDays: 12, yearDays: 120 }, { lineId: 'line' });
  assert.deepEqual(credit.items.map(item => item.pricePence), [0, 1500]);
  assert.equal(credit.carryForwardPence, 200);
  const yearly = [{ id: 'product', lineId: 'line', yearly: true, yearlyPence: 28800, pricePence: 4000 },
    { id: 'product', lineId: 'other', yearly: true, yearlyPence: 28800, pricePence: 4000 }];
  const delayed = applyReplacementCredit(yearly, ['product'], { cardOnly: true, firstChargeAt: '2028-03-01T00:00:00.000Z' }, { lineId: 'line' });
  assert.equal(delayed.items[1].pricePence, 4000);
  assert.match(delayed.items[0].label, /£288\.00 a year from 1 Mar 2028/);
  await stopReplacedSubscription(params);
  assert.equal(calls.filter(call => call.method === 'DELETE').length, 1);
  params.order.replacementLineId = 'not-a-line';
  await assert.rejects(stopReplacedSubscription(params), /not been verified/);
});

test('volunteer invitation explains its expiry and signup without claiming registration', () => {
  const mail = subscriptionReplacementEmail({ names: ['Gold'], link: 'https://club.example.test/membership#replace=test',
    volunteerHours: 40, volunteerYear: 2026, volunteeringUrl: 'https://club.example.test/volunteering' });
  for (const text of [mail.body, mail.html]) {
    assert.match(text, /40-hour volunteer rate/);
    assert.match(text, /1 March 2027/);
    assert.match(text, /does not sign anyone up/);
    assert.match(text, /https:\/\/club\.example\.test\/volunteering/);
  }
});

test('a migration offer requires the original email or a confirmed new one, valid unexpired token and supported volunteer terms', async t => {
  const previous = process.env.STRIPE_REPLACEMENT_ENABLED;
  process.env.STRIPE_REPLACEMENT_ENABLED = 'true';
  t.after(() => { if (previous === undefined) delete process.env.STRIPE_REPLACEMENT_ENABLED; else process.env.STRIPE_REPLACEMENT_ENABLED = previous; });
  const token = `${'a'.repeat(64)}.${'b'.repeat(64)}`;
  const email = 'subscriber@example.test';
  const invite = { sourceId: 'sub_old', emailHash: emailBlockId(email), tokenHash: replacementTokenHash(token),
    expiresAt: { toMillis: () => Date.now() + 60000 }, productIds: ['gold-sub'], volunteerHours: 40, volunteerYear: 2026 };
  const db = { collection: () => ({ doc: () => ({ get: async () => ({ data: () => invite }) }) }),
    getAll: async (...refs) => refs.map(() => ({ exists: false, data: () => undefined })) };
  assert.equal((await replacementOffer(db, { token, email })).invite.volunteerHours, 40);
  await assert.rejects(claimReplacement(db, { token, email, expectedVolunteerTerms: null }), /offer changed/);
  await assert.rejects(claimReplacement(db, { token, email,
    expectedVolunteerTerms: { productId: 'gold-sub', hours: 20, year: 2026 } }), /offer changed/);
  await assert.rejects(replacementOffer(db, { token, email: 'other@example.test' }), error => error.code === 'new-email');
  assert.equal((await replacementOffer(db, { token, email: 'other@example.test', confirmNewEmail: true })).newEmail, true,
    'a different email works once the subscriber ticks to confirm it');
  await assert.rejects(replacementOffer(db, { token: `${'a'.repeat(64)}.${'c'.repeat(64)}`, email }), /unavailable/);
  invite.volunteerHours = 60;
  await assert.rejects(replacementOffer(db, { token, email }), /staff review/);
  invite.volunteerHours = 40;
  invite.expiresAt = { toMillis: () => Date.now() - 1 };
  await assert.rejects(replacementOffer(db, { token, email }), /unavailable/);
});

test('credit left after the first payment is added once to the new subscription\'s customer, after the old one stops', async t => {
  const { params, calls } = fixture();
  const env = { STRIPE_REPLACEMENT_ENABLED: 'true', STRIPE_REPLACEMENT_SOURCE_KEY: 'sk_test_source' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = String(url).replace('https://api.stripe.com/v1/', '');
    const body = await params.source(path, init.method, init.body && Object.fromEntries(init.body));
    return { ok: true, json: async () => body };
  });
  const order = { ...params.order, replacementInvite: 'invite', replacementStatus: 'pending',
    replacementCredit: { ...params.order.replacementCredit, appliedPence: 1000, carryForwardPence: 1500 } };
  const posted = [];
  const destination = async (path, body, method, options) => {
    if (method === 'POST') { posted.push({ path, body, options }); return {}; }
    return path === 'account' ? params.destination(path) : { ...(await params.destination(path)), customer: 'cus_new' };
  };
  const updates = [];
  const reference = collection => ({
    get: async () => ({ data: () => collection === 'orders' ? order : params.invite }),
    update: async (fields) => updates.push(fields)
  });
  const db = {
    collection: collection => ({ doc: () => reference(collection) }),
    getAll: async (...refs) => refs.map(() => ({ exists: false, data: () => undefined })),
    runTransaction: async action => action({ get: ref => ref.get(), update: () => {} }),
    batch: () => ({ update: (ref, fields) => { updates.push(fields); if (fields.replacementStatus) Object.assign(order, fields); }, commit: async () => {} })
  };
  const attention = { settle: async () => {}, raise: () => assert.fail('Unexpected warning') };
  await completeReplacement(db, 'order', { destination, attention });
  assert.equal(calls.filter(call => call.method === 'DELETE').length, 1, 'the old subscription is stopped first');
  assert.deepEqual(posted, [{ path: 'customers/cus_new/balance_transactions',
    body: [['amount', '-1500'], ['currency', 'gbp'], ['description', 'Credit from your previous subscription'], ['metadata[order_ref]', 'order']],
    options: { idempotencyKey: 'order-replacement-credit' } }]);
  assert.ok(updates.some(fields => fields['replacementCredit.carriedForwardAt']));
  order.replacementCredit.carriedForwardAt = 'set';
  await completeReplacement(db, 'order', { destination, attention });
  assert.equal(posted.length, 1, 'a retry does not add the credit twice');
});

test('a replacement claimed with a confirmed new email completes and tells the original billing email once', async t => {
  const { params } = fixture();
  const env = { STRIPE_REPLACEMENT_ENABLED: 'true', STRIPE_REPLACEMENT_SOURCE_KEY: 'sk_test_source' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = String(url).replace('https://api.stripe.com/v1/', '');
    return { ok: true, json: async () => params.source(path, init.method, init.body && Object.fromEntries(init.body)) };
  });
  const order = { ...params.order, email: 'new@example.test', replacementInvite: 'invite', replacementStatus: 'pending' };
  await assert.rejects(stopReplacedSubscription({ ...params, order }), /not been verified/, 'an unclaimed different email cannot stop the old one');
  const invite = { ...params.invite, claimEmailHash: emailBlockId('new@example.test') };
  const reference = collection => ({
    get: async () => ({ data: () => collection === 'orders' ? order : invite }),
    update: async (fields) => { if (collection === 'orders') Object.assign(order, fields); }
  });
  const db = {
    collection: collection => ({ doc: () => reference(collection) }),
    getAll: async (...refs) => refs.map(() => ({ exists: false, data: () => undefined })),
    runTransaction: async action => action({ get: ref => ref.get(), update: () => {} }),
    batch: () => ({ update: (ref, fields) => { if (fields.replacementStatus) Object.assign(order, fields); }, commit: async () => {} })
  };
  const sent = [];
  const sendEmail = async message => { sent.push(message); return true; };
  const attention = { settle: async () => {}, raise: () => assert.fail('Unexpected warning') };
  await completeReplacement(db, 'order', { destination: params.destination, attention, sendEmail });
  assert.equal(order.replacementStatus, 'stopped');
  assert.deepEqual(sent.map(message => message.to), ['subscriber@example.test']);
  assert.match(sent[0].body, /using a different email: new@example\.test/);
  await completeReplacement(db, 'order', { destination: params.destination, attention, sendEmail });
  assert.equal(sent.length, 1, 'a retry does not send the notice twice');
});
