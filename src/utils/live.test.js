import test from 'node:test';
import assert from 'node:assert/strict';
import { isLive, liveReadinessProblems, stripeKey } from './live.js';

const LIVE_STRIPE = { STRIPE_SECRET_KEY: 'rk_live_site', STRIPE_SUBSCRIPTION_ADMIN_KEY: 'rk_live_admin', STRIPE_WEBHOOK_SECRET: 'whsec_live' };

test('only an explicit true turns live mode on', () => {
  assert.equal(isLive({ WEBSITE_ISLIVE: 'true' }), true);
  assert.equal(isLive({ WEBSITE_ISLIVE: ' TRUE ' }), true);
  for (const value of ['false', '', '1', 'yes', undefined]) assert.equal(isLive({ WEBSITE_ISLIVE: value }), false, String(value));
});

test('readiness warnings only apply to a live site and list what is missing', () => {
  assert.deepEqual(liveReadinessProblems({ env: { WEBSITE_ISLIVE: 'false' } }), []);
  const live = liveReadinessProblems({ env: { WEBSITE_ISLIVE: 'true', ...LIVE_STRIPE }, currentVersions: { 'participation-disclaimer': 3 } });
  assert.equal(live.length, 5);
  assert.match(live[0], /AUDIT_LOOKUP_SECRET/);
  assert.ok(live.some((problem) => /privacy notice/.test(problem)));
  assert.ok(!live.some((problem) => /participation disclaimer/.test(problem)));
  const ready = liveReadinessProblems({ env: { WEBSITE_ISLIVE: 'true', AUDIT_LOOKUP_SECRET: 'x', ...LIVE_STRIPE },
    currentVersions: { 'privacy-notice': 1, 'data-retention': 1, 'first-aid-and-safety': 1, 'terms-of-sale': 1, 'participation-disclaimer': 2 } });
  assert.deepEqual(ready, []);
});

test('Stripe keys are accepted only in their own mode', () => {
  const keys = { STRIPE_SECRET_KEY: 'sk_test_a', STRIPE_SUBSCRIPTION_ADMIN_KEY: 'rk_live_b', STRIPE_REPORT_SECRET_KEY: 'pk_test_c' };
  assert.equal(stripeKey('STRIPE_SECRET_KEY', keys), 'sk_test_a');
  assert.equal(stripeKey('STRIPE_SUBSCRIPTION_ADMIN_KEY', keys), '');
  assert.equal(stripeKey('STRIPE_REPORT_SECRET_KEY', keys), '');
  const live = { ...keys, WEBSITE_ISLIVE: 'true' };
  assert.equal(stripeKey('STRIPE_SECRET_KEY', live), '');
  assert.equal(stripeKey('STRIPE_SUBSCRIPTION_ADMIN_KEY', live), 'rk_live_b');
  assert.equal(stripeKey('STRIPE_SECRET_KEY', { ...live, LOCAL_FIREBASE_EMULATORS: 'true' }), 'sk_test_a');
  const problems = liveReadinessProblems({ env: { ...live, AUDIT_LOOKUP_SECRET: 'x' } }).join('\n');
  assert.match(problems, /STRIPE_SECRET_KEY is not a live-mode/);
  assert.match(problems, /STRIPE_REPORT_SECRET_KEY is not a live-mode/);
  assert.match(problems, /STRIPE_WEBHOOK_SECRET is not set/);
  assert.doesNotMatch(problems, /STRIPE_SUBSCRIPTION_ADMIN_KEY/);
});

test('enabled live subscription replacement requires a matching Source Stripe key', () => {
  const live = { WEBSITE_ISLIVE: 'true', STRIPE_REPLACEMENT_ENABLED: 'true', AUDIT_LOOKUP_SECRET: 'x', ...LIVE_STRIPE };
  assert.ok(liveReadinessProblems({ env: live }).some((problem) => /STRIPE_REPLACEMENT_SOURCE_KEY.*live-mode/.test(problem)));
  assert.ok(liveReadinessProblems({ env: { ...live, STRIPE_REPLACEMENT_SOURCE_KEY: 'rk_test_source' } })
    .some((problem) => /STRIPE_REPLACEMENT_SOURCE_KEY.*live-mode/.test(problem)));
  assert.ok(!liveReadinessProblems({ env: { ...live, STRIPE_REPLACEMENT_SOURCE_KEY: 'rk_live_source' } })
    .some((problem) => /STRIPE_REPLACEMENT_SOURCE_KEY/.test(problem)));
});
