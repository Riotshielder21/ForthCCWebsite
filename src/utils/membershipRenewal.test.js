import test from 'node:test';
import assert from 'node:assert/strict';
import { membershipRenewalFailureEmail, membershipRenewalGraceEnd } from './membershipRenewal.js';

test('membership renewal grace ends one month after 1 March in London time', () => {
  assert.equal(membershipRenewalGraceEnd(2027).toISOString(), '2027-03-31T23:00:00.000Z');
});

test('grace-end email states access has ended and links to renew', () => {
  const email = membershipRenewalFailureEmail({ renewalYear: 2027, graceEnd: membershipRenewalGraceEnd(2027),
    membershipUrl: 'https://club.example/membership?renew=abc&source=email', contact: 'secretary@example.org' });
  assert.match(email.subject, /payment failed/);
  assert.match(email.body, /one-month grace period ended on 1 April 2027/);
  assert.match(email.body, /access has now ended/);
  assert.match(email.html, /renew=abc&amp;source=email/);
});
