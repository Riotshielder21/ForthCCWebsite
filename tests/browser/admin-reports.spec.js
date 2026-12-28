import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';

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
  let recoveryRequest;
  let recoveryVerification;
  let externalRenewalRequest;
  let activationRequest;
  let manualEmailRequest;
  let manualGroupsQuery;
  let identityRequest;
  let identityOpen = true;
  let contactRequest;
  let contactOpen = true;
  let importIdentityRequest;
  let importIdentityOpen = true;
  let refundResolution;
  let refundOpen = true;
  const recoveryEntry = { id: 'recovery-1', kind: 'membership-recovery', title: 'Member needs help accessing their record',
    detail: 'Unverified request from Sam Lee.', email: 'contact@example.test', data: { memberId: 'M0001' }, open: true };
  const identityEntry = { id: 'identity-1', kind: 'justgo-identity', title: 'JustGo identity needs review', detail: 'Check the suggested record.', open: true,
    data: { source: 'live', reviewRevision: 'a'.repeat(32), candidates: [{ memberId: 'M0042', matched: ['name'], conflicts: [] }] } };
  const renewalEntry = { id: 'renewal-1', kind: 'justgo-renewal', title: 'Check external renewal',
    detail: 'Verify whether this membership renews by Direct Debit.', data: { memberId: 'M1' }, open: true };
  const contactEntry = { id: 'contact-1', kind: 'membership-import', title: 'Imported membership details need review', memberName: 'Sam Member',
    detail: 'Emergency contact phone is missing or invalid.', data: { memberId: 'M0103', requiresContact: true },
    contactDetails: { phone: '07911123456', address: '1 Test Road', postcode: 'EH1 1AA',
      emergencyContact: { name: 'Bo Member', relationship: 'Friend', phone: '' } }, open: true };
  const importIdentityEntry = { id: 'import-identity-1', kind: 'membership-import', title: 'Imported identity details need review',
    memberName: "Sam Alex O'Neill", email: 'guardian@example.test', detail: 'Date of birth was not provided. Confirm the guardian.',
    data: { memberId: 'M0104', requiresIdentity: true, requiresGuardian: true },
    identityDetails: { firstName: 'Sam Alex', lastName: "O'Neill", dob: '' }, open: true };
  const refundEntry = { id: 'refund-1', kind: 'payment-failed', title: 'Refund requested', detail: 'Member asked staff to review a refund.', open: true };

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
    if (path === '/api/admin/memberships/M1/external-renewal') {
      externalRenewalRequest = route.request().postDataJSON();
      members = members.map((member) => member.id === 'M1' ? { ...member, externalMembershipRenewal: externalRenewalRequest.external
        ? { verifiedBy: claims.email } : null } : member);
      return route.fulfill({ json: { success: true } });
    }
    if (path === '/api/admin/memberships/M3/activate-import') {
      activationRequest = route.request().postDataJSON();
      members = members.map((member) => member.id === 'M3' ? { ...member, status: 'Active', contactOnly: false, tier: activationRequest.tier } : member);
      return route.fulfill({ json: { success: true } });
    }
    if (path === '/api/admin/renewals/manual-contacts') {
      if (route.request().method() === 'POST') {
        manualEmailRequest = route.request().postDataJSON();
        return route.fulfill({ json: { sent: 1, skipped: 0, failures: 0 } });
      }
      manualGroupsQuery = new URL(route.request().url()).searchParams.get('groups');
      const group = manualGroupsQuery.includes('unknown-method') ? 'unknown-method' : manualGroupsQuery === 'active' ? 'active' : 'expired-old';
      return route.fulfill({ json: { contacts: [{ id: 'M3', name: 'Sandbox Member', email: 'sandbox@example.test', group, sandbox: true,
        end: Date.parse('2025-03-01T00:00:00Z') }], remaining: 0, nextCursor: '' } });
    }
    if (path === '/api/admin/receipt-email') return route.fulfill({ json: { personFields: [] } });
    if (path === '/api/admin/attention') {
      const entries = [recoveryEntry, renewalEntry, ...(identityOpen ? [identityEntry] : []), ...(contactOpen ? [contactEntry] : []),
        ...(importIdentityOpen ? [importIdentityEntry] : []), ...(refundOpen ? [refundEntry] : [])];
      return route.fulfill({ json: { entries, count: entries.length } });
    }
    if (path === '/api/admin/attention/identity-1/confirm-justgo-match') {
      identityRequest = route.request().postDataJSON();
      identityOpen = false;
      return route.fulfill({ json: { success: true } });
    }
    if (path === '/api/admin/attention/contact-1/resolve-import-contact') {
      contactRequest = route.request().postDataJSON(); contactOpen = false;
      return route.fulfill({ json: { success: true } });
    }
    if (path === '/api/admin/attention/import-identity-1/resolve-import') {
      importIdentityRequest = route.request().postDataJSON(); importIdentityOpen = false;
      return route.fulfill({ json: { success: true } });
    }
    if (path === '/api/admin/attention/refund-1/resolve') {
      refundResolution = route.request().postDataJSON(); refundOpen = false;
      return route.fulfill({ json: { success: true } });
    }
    if (path === '/api/admin/attention/recovery-1/membership-code') {
      recoveryRequest = route.request().postDataJSON();
      recoveryEntry.data.recoveryVerification = { memberId: 'M0001', state: 'code-sent' };
      return route.fulfill({ json: { success: true, hint: 's***@example.test' } });
    }
    if (path === '/api/admin/attention/recovery-1/membership-code/verify') {
      recoveryVerification = route.request().postDataJSON();
      recoveryEntry.data.recoveryVerification.state = 'verified';
      return route.fulfill({ json: { success: true } });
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
    return route.fulfill({ json: { products: [], availability: {}, items: [], pages: {}, tiers: [], rules: [], vouchers: [], subscriptions: [], failed: [] } });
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
  const recovery = page.locator('.NeedsAttentionItem').filter({ hasText: 'Member needs help accessing their record' });
  await recovery.getByRole('button', { name: 'Verify existing email…' }).click();
  await expect(recovery.locator('input').first()).toHaveValue('M0001');
  await recovery.getByRole('button', { name: 'Send code to email on record' }).click();
  expect(recoveryRequest).toEqual({ memberId: 'M0001' });
  await expect(recovery.getByText('Code sent to s***@example.test.')).toBeVisible();
  await recovery.getByLabel('Code read back by the member').fill('123456');
  await recovery.getByRole('button', { name: 'Verify code' }).click();
  expect(recoveryVerification).toEqual({ code: '123456' });
  await expect(recovery.getByText('Existing email verified for member M0001.')).toBeVisible();
  const contact = page.locator('.NeedsAttentionItem').filter({ hasText: 'Imported membership details need review' });
  await contact.getByRole('button', { name: 'Fix now…' }).click();
  await expect(contact.getByLabel('Emergency contact phone')).toHaveValue('');
  await contact.getByLabel('Emergency contact phone').fill('07911 123457');
  await contact.getByLabel('How these details were checked').fill('Confirmed with member');
  await contact.getByRole('checkbox', { name: 'I verified these contact details with the member or guardian.' }).check();
  await contact.getByRole('button', { name: 'Save and resolve' }).click();
  expect(contactRequest.emergencyContact.phone).toBe('07911 123457');
  expect(contactRequest.verified).toBe(true);
  await expect(page.getByText('Member contact details updated and review resolved.')).toBeVisible();
  const importedIdentity = page.locator('.NeedsAttentionItem').filter({ hasText: 'Imported identity details need review' });
  await importedIdentity.getByRole('button', { name: 'Verify imported member…' }).click();
  await expect(importedIdentity.getByLabel('First name', { exact: true })).toHaveValue('Sam Alex');
  await expect(importedIdentity.getByLabel('Last name', { exact: true })).toHaveValue("O'Neill");
  await expect(importedIdentity.getByLabel('Date of birth', { exact: true })).toHaveValue('');
  await expect(importedIdentity.getByLabel('Contact email', { exact: true })).toHaveValue('guardian@example.test');
  await expect(importedIdentity.getByLabel('How the member or guardian confirmed the details')).toHaveValue('');
  await expect(importedIdentity.getByRole('checkbox', { name: /I directly confirmed/ })).not.toBeChecked();
  await expect(importedIdentity.getByRole('checkbox', { name: 'I verified the guardian.' })).not.toBeChecked();
  await expect(importedIdentity.getByRole('button', { name: 'Verify and activate' })).toBeDisabled();
  await importedIdentity.getByLabel('First name', { exact: true }).fill('Unsaved edit');
  await importedIdentity.getByRole('button', { name: 'Cancel', exact: true }).click();
  await importedIdentity.getByRole('button', { name: 'Verify imported member…' }).click();
  await expect(importedIdentity.getByLabel('First name', { exact: true })).toHaveValue('Sam Alex');
  await importedIdentity.getByLabel('Date of birth', { exact: true }).fill('2015-01-01');
  await importedIdentity.getByLabel('How the member or guardian confirmed the details').fill('Confirmed directly with guardian');
  await importedIdentity.getByRole('checkbox', { name: /I directly confirmed/ }).check();
  await expect(importedIdentity.getByRole('button', { name: 'Verify and activate' })).toBeDisabled();
  await importedIdentity.getByRole('checkbox', { name: 'I verified the guardian.' }).check();
  await importedIdentity.getByRole('button', { name: 'Verify and activate' }).click();
  await expect.poll(() => importIdentityRequest).toEqual({ firstName: 'Sam Alex', lastName: "O'Neill", dob: '2015-01-01',
    email: 'guardian@example.test', note: 'Confirmed directly with guardian', verified: true, guardianVerified: true });
  await expect(importedIdentity).toHaveCount(0);
  expect(refundOpen).toBe(true);
  const refund = page.locator('.NeedsAttentionItem').filter({ hasText: 'Refund requested' });
  await refund.getByRole('button', { name: 'Resolve…' }).click();
  await refund.getByLabel('What was done').fill('Reviewed and refunded');
  await refund.getByRole('button', { name: 'Mark resolved' }).click();
  expect(refundResolution).toEqual({ note: 'Reviewed and refunded' });
  const identity = page.locator('.NeedsAttentionItem').filter({ hasText: 'JustGo identity needs review' });
  await expect(identity.getByText('M0042: matching name; conflicting none')).toBeVisible();
  await identity.getByRole('button', { name: 'Review suggested match…' }).click();
  await identity.getByLabel('Suggested website record').selectOption('M0042');
  await expect(identity.getByRole('button', { name: 'Confirm match' })).toBeDisabled();
  await identity.getByRole('checkbox', { name: /I verified this is the same person/ }).check();
  await identity.getByRole('button', { name: 'Confirm match' }).click();
  await expect.poll(() => identityRequest).toEqual({ memberId: 'M0042', reviewRevision: 'a'.repeat(32), verified: true });
  await expect(page.getByText('Identity confirmed. The next live JustGo sync will check it again before linking.')).toBeVisible();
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

  members = ['M1', 'M2'].map((id) => ({ id, name: id, firstName: 'Sam', lastName: id, dob: '1990-01-02',
    email: `${id}@example.test`, address: '1 Test Road, EH1 1AA', postcode: 'EH1 1AA', phone: '07123456789', status: 'Active',
    tier: 'adult', privileges: [], justgo: id === 'M2' ? 'Awaiting upload' : 'Needs staff upload', justgoSync: 'pending', uploadStatus: id === 'M1' ? 'failed' : 'review',
    reviewFields: id === 'M1' ? { name: 'The member name needs staff verification.', dob: 'The date of birth belongs to an unconfirmed identity.' } : {},
    justgoImport: { sex: 'male', junior: false, addressLine: '1 Test Road' } }));
  await refresh.click();
  const memberRow = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Details for M2' }) });
  await expect(page.getByRole('columnheader', { name: 'Affiliation Number' })).toBeVisible();
  await expect(memberRow).toContainText('Sync Pending');
  await expect(memberRow).toContainText('Awaiting upload');
  await page.getByRole('button', { name: 'Review member M1' }).click();
  const memberDetails = page.getByRole('dialog', { name: 'Record details' });
  await expect(memberDetails.getByRole('img', { name: 'Name needs attention: The member name needs staff verification.' })).toBeVisible();
  await expect(memberDetails.getByRole('img', { name: 'Date of birth needs attention: The date of birth belongs to an unconfirmed identity.' })).toBeVisible();
  await expect(memberDetails.getByRole('img', { name: /Email needs attention/ })).toHaveCount(0);
  await expect(memberDetails.getByLabel('Verified JustGo club-association link')).toHaveValue('https://sca.justgo.com/?club=AC79795F5AF105002EEC015A298AC0C97BBD0E8B');
  const draft = memberDetails.getByRole('link', { name: 'Open email draft' });
  await expect(draft).toHaveAttribute('href', /mailto:M1%40example\.test/);
  expect(decodeURIComponent(await draft.getAttribute('href'))).toContain('https://sca.justgo.com/?club=AC79795F5AF105002EEC015A298AC0C97BBD0E8B');
  const external = memberDetails.locator('form').filter({ has: page.getByRole('heading', { name: 'Membership renewal', exact: true }) });
  await external.getByRole('checkbox', { name: 'Membership renews externally' }).check();
  await external.getByRole('button', { name: 'Save renewal setting' }).click();
  await expect.poll(() => externalRenewalRequest).toEqual({ external: true });
  await expect(external.getByText('Marked by browser-test@forthcanoeclub.co.uk')).toBeVisible();
  await external.getByRole('checkbox', { name: 'Membership renews externally' }).uncheck();
  await external.getByRole('button', { name: 'Save renewal setting' }).click();
  await expect.poll(() => externalRenewalRequest).toEqual({ external: false });
  await expect(external.getByText('External renewal setting saved.')).toBeVisible();
  await memberDetails.getByRole('button', { name: 'Close record dialog' }).click();
  await page.getByRole('button', { name: 'Prepare JustGo import (2)' }).click();
  const importReview = page.getByRole('region', { name: 'JustGo import review' });
  await expect(importReview.getByText(/Reconcile the uncertain or duplicate account/)).toBeVisible();
  const downloadOne = importReview.getByRole('button', { name: 'Download Excel (1)' });
  const [download] = await Promise.all([page.waitForEvent('download'), downloadOne.click()]);
  expect(download.suggestedFilename()).toMatch(/^fcc-justgo-import-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const files = unzipSync(new Uint8Array(await readFile(await download.path())));
  expect(strFromU8(files['xl/workbook.xml'])).toContain('name="Members"');
  expect(strFromU8(files['xl/sharedStrings.xml'])).toContain('Firstname*');
  expect(strFromU8(files['xl/worksheets/sheet1.xml'])).toContain('r="D2"');
  expect(strFromU8(files['xl/worksheets/sheet1.xml'])).not.toContain('r="D3"');
  await importReview.getByRole('checkbox', { name: 'Include review cases only after checking them in JustGo' }).check();
  const [downloadBoth] = await Promise.all([page.waitForEvent('download'), importReview.getByRole('button', { name: 'Download Excel (2)' }).click()]);
  const bothFiles = unzipSync(new Uint8Array(await readFile(await downloadBoth.path())));
  expect(strFromU8(bothFiles['xl/worksheets/sheet1.xml'])).toContain('r="D3"');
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

  members.push({ id: 'M3', name: 'Sandbox Member', source: 'justgo-sandbox', contactOnly: true, status: 'No', email: 'sandbox@example.test',
    firstName: 'Sandbox', lastName: 'Member', privileges: [], justgo: 'Not in JustGo', tier: '' });
  await refresh.click();
  await page.getByRole('combobox', { name: 'JustGo', exact: true }).selectOption('sandbox');
  await page.getByRole('button', { name: 'Details for M3' }).click();
  const activation = memberDetails.locator('form').filter({ has: page.getByRole('heading', { name: 'Activate verified membership' }) });
  await activation.getByLabel('Membership tier').selectOption('adult');
  await activation.getByLabel('Last day of membership').fill('2027-02-28');
  await expect(activation.getByRole('button', { name: 'Activate membership' })).toBeDisabled();
  await activation.getByRole('checkbox', { name: /I have verified the current membership/ }).check();
  await activation.getByRole('button', { name: 'Activate membership' }).click();
  await expect.poll(() => activationRequest).toEqual({ tier: 'adult', expiresOn: '2027-02-28' });
  await expect(activation).toHaveCount(0);
  await memberDetails.getByRole('button', { name: 'Close record dialog' }).click();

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
  await gdpr.getByRole('button', { name: 'Close', exact: true }).last().click();

  await page.getByRole('tab', { name: 'Emails' }).click();
  await page.getByRole('tab', { name: 'Renewal emails' }).click();
  await page.getByRole('checkbox', { name: 'Active members', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Expired over a year ago' }).check();
  await page.getByRole('button', { name: 'Review selected groups' }).click();
  await expect.poll(() => manualGroupsQuery).toBe('active,expired-old');
  await page.getByRole('checkbox', { name: /Sandbox Member/ }).check();
  await expect(page.getByRole('button', { name: 'Send review email (1)' })).toBeDisabled();
  await page.getByRole('checkbox', { name: 'I have checked the selected contact addresses are current.' }).check();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Send review email (1)' }).click();
  await expect.poll(() => manualEmailRequest).toEqual({ contacts: [{ id: 'M3', email: 'sandbox@example.test', group: 'expired-old' }], verifiedAddresses: true, mode: 'review' });
  await page.getByRole('checkbox', { name: 'Expired over a year ago', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Review selected groups' }).click();
  await expect.poll(() => manualGroupsQuery).toBe('active');
  await page.getByRole('checkbox', { name: /Sandbox Member/ }).check();
  await page.getByRole('checkbox', { name: 'I have checked the selected contact addresses are current.' }).check();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Send normal renewal to eligible selected' }).click();
  await expect.poll(() => manualEmailRequest).toEqual({ contacts: [{ id: 'M3', email: 'sandbox@example.test', group: 'active' }], verifiedAddresses: true, mode: 'renewal' });
  await page.getByRole('checkbox', { name: 'Active members', exact: true }).uncheck();
  await page.getByRole('checkbox', { name: 'Renewal method unknown', exact: true }).check();
  await page.getByRole('button', { name: 'Review selected groups' }).click();
  await expect.poll(() => manualGroupsQuery).toBe('unknown-method');
  await page.getByRole('checkbox', { name: /Sandbox Member/ }).check();
  await page.getByRole('checkbox', { name: 'I have checked the selected contact addresses are current.' }).check();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Send review email (1)' }).click();
  await expect.poll(() => manualEmailRequest).toEqual({ contacts: [{ id: 'M3', email: 'sandbox@example.test', group: 'unknown-method' }], verifiedAddresses: true, mode: 'review' });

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
