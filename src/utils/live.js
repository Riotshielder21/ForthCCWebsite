/** Live mode: once WEBSITE_ISLIVE is true the site is collecting real customers' data and the record keeping below applies. */
export const isLive = (env = process.env) => String(env.WEBSITE_ISLIVE ?? '').trim().toLowerCase() === 'true';

/**
 * The Stripe mode the site must use: live keys only once WEBSITE_ISLIVE is true, test keys only before.
 * Local emulators always use test keys, so live record keeping can be tested without real payments.
 */
export const stripeMode = (env = process.env) => (isLive(env) && env.LOCAL_FIREBASE_EMULATORS !== 'true' ? 'live' : 'test');

/** Secret (`sk_`) or restricted (`rk_`) key of the site's Stripe mode, else empty so callers report it as not configured. */
export const stripeKey = (name, env = process.env) => {
  const key = String(env[name] || '').trim();
  return new RegExp(`^(sk|rk)_${stripeMode(env)}_`).test(key) ? key : '';
};

const STRIPE_KEYS = [['STRIPE_SECRET_KEY', true], ['STRIPE_SUBSCRIPTION_ADMIN_KEY', true], ['STRIPE_REPORT_SECRET_KEY', false]];

/** Stripe keys that are missing, or belong to the other mode and so will be refused. */
export const stripeKeyProblems = (env = process.env) => STRIPE_KEYS.flatMap(([name, required]) => {
  const value = String(env[name] || '').trim();
  if (!value) return required ? [`${name} is not set.`] : [];
  return stripeKey(name, env) ? [] : [`${name} is not a ${stripeMode(env)}-mode Stripe key, so it will be refused.`];
});

/** What consent records hold for the wording version before the site is live. */
export const PRE_LIVE_VERSION = 'pre-live';

/** Policies that must be written and recorded before real customers' data is collected. */
export const REQUIRED_LIVE_POLICIES = [
  ['privacy-notice', 'privacy notice'],
  ['data-retention', 'data retention policy'],
  ['first-aid-and-safety', 'first aid and safety statement'],
  ['terms-of-sale', 'terms of sale'],
  ['participation-disclaimer', 'participation disclaimer']
];

/**
 * Warnings for a live site that is not ready to hold real data. Advisory only: they are logged at start up,
 * checkout is not blocked. `currentVersions` maps policy key to its current version number.
 */
export const liveReadinessProblems = ({ env = process.env, currentVersions = {} } = {}) => {
  if (!isLive(env)) return [];
  const problems = [...stripeKeyProblems(env)];
  if (String(env.STRIPE_REPLACEMENT_ENABLED || '').trim() === 'true' &&
    !new RegExp(`^(rk|sk)_${stripeMode(env)}_`).test(String(env.STRIPE_REPLACEMENT_SOURCE_KEY || '').trim())) {
    problems.push(`STRIPE_REPLACEMENT_SOURCE_KEY is not a ${stripeMode(env)}-mode Stripe key.`);
  }
  if (!String(env.STRIPE_WEBHOOK_SECRET || '').trim()) problems.push('STRIPE_WEBHOOK_SECRET is not set, so paid orders are never confirmed.');
  if (!String(env.AUDIT_LOOKUP_SECRET || '').trim()) problems.push('AUDIT_LOOKUP_SECRET is not set, so deletions are refused and GDPR erasure cannot find earlier deletions.');
  for (const [key, label] of REQUIRED_LIVE_POLICIES) {
    if (!(currentVersions[key] > 0)) problems.push(`The ${label} has no recorded wording yet.`);
  }
  return problems;
};
