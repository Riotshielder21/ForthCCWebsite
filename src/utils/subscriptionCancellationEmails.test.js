import test from 'node:test';
import assert from 'node:assert/strict';
import { cancellationRequestEmail, staffCancellationAlertEmail } from './subscriptionCancellationEmails.js';

test('member cancellation confirmation has a formatted item list and readable text alternative', () => {
  const email = cancellationRequestEmail(['BLUE SUBSCRIPTION for Jack Watt (£25.00 a month)', 'GOLD SUBSCRIPTION (£30.00 a month)']);
  assert.match(email.body, /We have received your request to stop these subscription payments:/);
  assert.match(email.body, /- BLUE SUBSCRIPTION for Jack Watt/);
  assert.match(email.body, /Payments continue until then/);
  assert.match(email.html, /<ul/);
  assert.match(email.html, /BLUE SUBSCRIPTION for Jack Watt/);
  assert.match(email.html, /What happens next/);
  assert.match(email.html, /mailto:secretary@forthcanoeclub\.co\.uk/);
});

test('staff alert formats the cancellation details and escapes dynamic content', () => {
  const email = staffCancellationAlertEmail({
    title: 'Member asked to cancel monthly payments',
    detail: '<script>stop</script> asked to stop: GOLD SUBSCRIPTION.',
    subscriptionId: 'sub_<unsafe>',
    email: 'member+<unsafe>@example.test'
  });
  assert.match(email.body, /<script>stop<\/script> asked to stop/);
  assert.match(email.body, /Stripe subscription: sub_<unsafe>/);
  assert.match(email.body, /Review it under Reports & records/);
  assert.match(email.html, /&lt;script&gt;stop&lt;\/script&gt;/);
  assert.match(email.html, /sub_&lt;unsafe&gt;/);
  assert.match(email.html, /member\+&lt;unsafe&gt;@example\.test/);
  assert.match(email.html, /Needs attention/);
});
