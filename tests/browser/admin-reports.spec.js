import { test, expect } from '@playwright/test';

test('reports reuse fresh tokens and require a successful refresh once expired', async ({ page }) => {
  await page.clock.install();
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    aud: 'demo-fcc-browser',
    iss: 'https://securetoken.google.com/demo-fcc-browser',
    sub: 'browser-test-admin',
    user_id: 'browser-test-admin',
    email: 'browser-test@forthcanoeclub.co.uk',
    email_verified: true,
    admin: true,
    iat: now,
    exp: now + 3600,
    auth_time: now,
    firebase: { sign_in_provider: 'google.com', identities: {} }
  };
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode(claims)}.synthetic-signature`;
  let currentToken = token;
  let refreshBlocked = true;
  let tokenRefreshes = 0;
  let reportRequests = 0;
  let coreMissing = true;
  let restoreCalls = 0;
  let members = [];
  let bulkRequest;
  let erasureRequest;

  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'securetoken.googleapis.com') {
      tokenRefreshes += 1;
      return refreshBlocked ? route.abort() : route.fulfill({ json: {
        access_token: currentToken,
        expires_in: '3600',
        refresh_token: 'synthetic-refresh-token',
        token_type: 'Bearer',
        user_id: claims.sub,
        project_id: 'demo-fcc-browser'
      } });
    }
    if (url.hostname === 'identitytoolkit.googleapis.com' && url.pathname.endsWith('/accounts:lookup')) {
      return route.fulfill({ json: { users: [{
        localId: claims.sub,
        email: claims.email,
        emailVerified: true,
        providerUserInfo: [{ providerId: 'google.com', rawId: claims.sub, email: claims.email }]
      }] } });
    }
    return url.origin === 'http://127.0.0.1:4175' ? route.fallback() : route.abort();
  });
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/admin/reports') {
      reportRequests += 1;
      expect(route.request().headers().authorization).toBe(`Bearer ${currentToken}`);
      return route.fulfill({ json: { records: members, nextCursor: null } });
    }
    if (path === '/api/admin/records/members/bulk-delete') {
      bulkRequest = route.request().postDataJSON();
      return route.fulfill({ json: { results: [
        { id: 'M1', success: true }, { id: 'M2', status: 409, error: 'Shared item needs review.' }
      ] } });
    }
    if (path === '/api/admin/gdpr/preview') return route.fulfill({ json: {
      family: [], remaining: [], people: [{ id: 'M2', name: 'Test Member', junior: false }],
      deletedRecords: [], ordersRedacted: 0, subscriptionsToCancel: ['sub_test'], subscriptionItemsToStop: [],
      related: { discountCodes: 0, lists: 0, stripeRecords: 0 }, warnings: []
    } });
    if (path === '/api/admin/gdpr/erase') {
      erasureRequest = route.request().postDataJSON();
      return route.fulfill({ json: { erased: 1, ordersRedacted: 0, subscriptionsCancelled: 1, earlierDeletionsPurged: 0, warnings: [], manual: [] } });
    }
    if (path === '/api/admin/core-products/restore') {
      restoreCalls += 1;
      coreMissing = false;
      return route.fulfill({ json: { restored: [{ id: 'gold-sub', status: 'created' }], problems: [] } });
    }
    if (path === '/api/admin/core-products') {
      return route.fulfill({ json: { problems: coreMissing ? [{ id: 'gold-sub', name: 'GOLD SUBSCRIPTION', status: 'missing' }] : [] } });
    }
    return route.fulfill({ json: { products: [], availability: {}, items: [], pages: {}, tiers: [], rules: [] } });
  });
  await page.route('**/content/pages/*.json', (route) => route.fulfill({ json: {} }));

  await page.goto('/');
  await page.evaluate(async ({ claims, token }) => {
    const database = await new Promise((resolve, reject) => {
      const request = window.indexedDB.open('firebaseLocalStorageDb', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('firebaseLocalStorage', { keyPath: 'fbase_key' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise((resolve, reject) => {
        const transaction = database.transaction('firebaseLocalStorage', 'readwrite');
        transaction.objectStore('firebaseLocalStorage').put({
          fbase_key: 'firebase:authUser:browser-tests:[DEFAULT]',
          value: {
            uid: claims.sub,
            email: claims.email,
            emailVerified: true,
            isAnonymous: false,
            providerData: [{ providerId: 'google.com', uid: claims.sub, email: claims.email }],
            stsTokenManager: { refreshToken: 'synthetic-refresh-token', accessToken: token, expirationTime: claims.exp * 1000 },
            createdAt: String(claims.iat * 1000),
            lastLoginAt: String(claims.iat * 1000),
            apiKey: 'browser-tests',
            appName: '[DEFAULT]'
          }
        });
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      database.close();
    }
  }, { claims, token });

  await page.goto('/admin/reports');
  await expect.poll(() => reportRequests).toBe(1);
  await expect(page.getByText('No matching records.', { exact: true })).toBeVisible();
  expect(reportRequests).toBe(1);
  expect(tokenRefreshes).toBe(0);

  const refresh = page.getByRole('button', { name: 'Refresh report', exact: true });
  await refresh.click();
  await expect(refresh).toBeEnabled();
  expect(reportRequests).toBe(2);
  expect(tokenRefreshes).toBe(0);

  await page.clock.setFixedTime(new Date((now + 7200) * 1000));
  await refresh.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Firebase could not refresh your session.' })).toBeVisible();
  expect(tokenRefreshes).toBeGreaterThan(0);
  expect(reportRequests).toBe(2);

  refreshBlocked = false;
  currentToken = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ ...claims, iat: now + 7200, exp: now + 10800 })}.synthetic-signature`;
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(page.getByRole('alert').filter({ hasText: 'Firebase could not refresh your session.' })).toHaveCount(0);
  expect(reportRequests).toBe(3);

  members = ['M1', 'M2'].map((id) => ({ id, name: id, email: `${id}@example.test`, status: 'Active', tier: 'adult', privileges: [], justgo: 'Not linked' }));
  await refresh.click();
  await page.getByRole('checkbox', { name: 'Select matching loaded records for deletion' }).check();
  await page.getByRole('button', { name: 'Delete selected (2)' }).click();
  const deletion = page.getByRole('dialog', { name: 'Delete record' });
  await expect(deletion.getByText('Check Stripe for subscriptions set up outside the website.')).toHaveCount(0);
  const submit = deletion.getByRole('button', { name: 'Delete selected records' });
  await expect(submit).toBeDisabled();
  await deletion.getByRole('checkbox', { name: 'I confirm deletion of the selected records.' }).check();
  await deletion.getByLabel('Reason (required, kept in the audit log)').fill('Duplicate records');
  await expect(submit).toBeDisabled();
  await deletion.getByRole('checkbox', { name: /I confirm stopping their future recurring payments/ }).check();
  await submit.click();
  await expect.poll(() => bulkRequest).toEqual({ ids: ['M1', 'M2'], confirmDeletion: true, confirmCancellation: true, reason: 'Duplicate records' });
  await expect(deletion.getByRole('alert')).toContainText('M2: Shared item needs review.');
  await expect(deletion.getByRole('status')).toContainText('1 record deleted');
  await expect(page.getByRole('checkbox', { name: 'Select M1 for deletion' })).toHaveCount(0);
  await deletion.getByRole('button', { name: 'Close record dialog' }).click();

  await page.getByRole('button', { name: 'GDPR erasure lookup' }).click();
  const gdpr = page.getByRole('dialog', { name: 'GDPR erasure' });
  await gdpr.getByLabel('Email', { exact: true }).fill('test@example.test');
  await gdpr.getByLabel('First name').fill('Test');
  await gdpr.getByLabel('Last name').fill('Member');
  await gdpr.getByLabel('Date of birth').fill('1990-01-01');
  await gdpr.getByRole('button', { name: 'Look up' }).click();
  await gdpr.getByLabel('Type ERASE to confirm').fill('ERASE');
  await gdpr.getByLabel('Reason (required, kept in the audit log)').fill('Requested by member');
  const erase = gdpr.getByRole('button', { name: 'Erase personal data' });
  await expect(erase).toBeDisabled();
  await gdpr.getByRole('checkbox', { name: /I confirm stopping future recurring payments/ }).check();
  await erase.click();
  await expect(gdpr.getByRole('status')).toContainText('cancelled 1 Stripe subscription');
  expect(erasureRequest.confirmCancellation).toBe(true);
  await gdpr.getByRole('button', { name: 'Close', exact: true }).first().click();

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: /Catalogue/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add missing starter products' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New', exact: true })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'GOLD SUBSCRIPTION (missing)' })).toBeVisible();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Restore protected products' }).click();
  await expect(page.getByText('Protected products restored. Check their prices and details.')).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'GOLD SUBSCRIPTION (missing)' })).toHaveCount(0);
  expect(restoreCalls).toBe(1);
});
