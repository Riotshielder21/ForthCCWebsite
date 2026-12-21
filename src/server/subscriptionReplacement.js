import { createHash } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { emailBlockId, normalEmailBlocked } from './emailSuppression.js';
import { replacementCredit } from './replacementCredit.js';
import { isRecurringLine } from '../utils/subscriptions.js';
import { stripeMode } from '../utils/live.js';
import { replacementNewEmailNotice } from '../utils/subscriptionReplacementEmail.js';

export const replacementInvites = 'subscriptionReplacementInvites';
export const replacementTokenId = (token) => typeof token === 'string' && /^[0-9a-f]{64}\.[0-9a-f]{64}$/.test(token) ? token.slice(0, 64) : '';
export const replacementTokenHash = token => createHash('sha256').update(token).digest('hex');
const subId = (value) => /^sub_[A-Za-z0-9]+$/.test(value || '');
const stripeId = (value) => typeof value === 'string' ? value : value?.id;
const refused = (message) => Object.assign(new Error(message), { status: 409 });
export const replacementSourceTerms = (subscription) => {
  const items = subscription?.items;
  if (items?.has_more || !Array.isArray(items?.data) || items.data.length !== 1) return null;
  const item = items.data[0];
  if (!/^si_[A-Za-z0-9]+$/.test(item.id || '') || !/^price_[A-Za-z0-9]+$/.test(stripeId(item.price) || '') || item.quantity !== 1) return null;
  return { itemId: item.id, priceId: stripeId(item.price), quantity: item.quantity };
};
const sameSourceTerms = (subscription, invite) => {
  const terms = replacementSourceTerms(subscription);
  return Boolean(terms && invite.sourceTerms && terms.itemId === invite.sourceTerms.itemId
    && terms.priceId === invite.sourceTerms.priceId && terms.quantity === invite.sourceTerms.quantity);
};
const localPreview = invite => invite.previewOnly === true && process.env.LOCAL_FIREBASE_EMULATORS === 'true' &&
  /^(?:localhost|127\.0\.0\.1):[0-9]+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') &&
  (process.env.GCLOUD_PROJECT || '').startsWith('demo-');

// An invitation replaces a monthly or a yearly subscription (`interval`, monthly for older invitations) with the same.
const replacementInterval = invite => invite.interval === 'year' ? 'year' : 'month';
const replacesLine = (invite, order) => item => isRecurringLine(item) && (item.yearly ? 'year' : 'month') === replacementInterval(invite) &&
  !item.revokedAt && order.subscriptionPlan?.groups?.some(group => group.lineIds.includes(item.lineId));

export function replacementItems(invite, order) {
  if (localPreview(invite)) return order.items.some(replacesLine(invite, order));
  const candidates = order.items.filter(item => item.id === invite.productIds?.[0] && replacesLine(invite, order)(item));
  return Array.isArray(invite.productIds) && invite.productIds.length === 1
    && (order.replacementLineId
      ? candidates.filter(item => item.lineId === order.replacementLineId).length === 1
      : candidates.length === 1);
}

export async function replacementSource(path, method = 'GET', params) {
  const key = process.env.STRIPE_REPLACEMENT_SOURCE_KEY || '';
  if (!new RegExp(`^(rk|sk)_${stripeMode()}_`).test(key)) throw new Error(`Replacement Source must use a Stripe ${stripeMode()} key.`);
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Stripe-Version': '2025-02-24.acacia' },
    ...(params ? { body: new URLSearchParams(params) } : {}), signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) throw new Error(`Replacement Source Stripe request failed (${response.status}).`);
  return response.json();
}

export async function verifyReplacementAccounts(invite, source, destination) {
  if (invite.previewOnly) {
    if (!localPreview(invite) || (await destination('account', null, 'GET')).id !== invite.destinationAccount) {
      throw new Error('Local preview requires its original sandbox account and demo Firebase emulators.');
    }
    return;
  }
  const [from, to] = await Promise.all([source('account'), destination('account', null, 'GET')]);
  if (from.id !== invite.sourceAccount || to.id !== invite.destinationAccount || from.id === to.id) {
    throw new Error('Replacement Stripe accounts do not match the invitation.');
  }
}

const replacementMode = invite => invite?.livemode === true ? 'live' : 'test';
const retryableOrder = (order, inviteId, email, mode) => order?.replacementInvite === inviteId
  && emailBlockId(order.email) === emailBlockId(email)
  && ['expired', 'payment_failed', 'cancelled', 'failed'].includes(order.status)
  && order.stripe?.mode === mode && new RegExp(`^cs_${mode}_[A-Za-z0-9]+$`).test(order.stripe?.sessionId || '');

async function verifiedExpiredCheckout(db, inviteId, orderRef, email, invite, destination) {
  const order = (await db.collection('orders').doc(orderRef).get()).data();
  const mode = replacementMode(invite);
  if (!retryableOrder(order, inviteId, email, mode)) throw refused('A previous checkout needs staff review before this link can be used again.');
  const sessionId = order.stripe.sessionId;
  const session = await destination(`checkout/sessions/${encodeURIComponent(sessionId)}`, null, 'GET');
  if (session.id !== sessionId || session.livemode !== (mode === 'live') || session.metadata?.order_ref !== orderRef
    || session.status !== 'expired' || !(session.payment_status === 'unpaid'
      || (session.mode === 'setup' && session.payment_status === 'no_payment_required'))) {
    throw refused('A previous checkout has not been confirmed expired. Contact the club before trying again.');
  }
  return sessionId;
}

async function openInvite(db, token) {
  const id = replacementTokenId(token);
  if (!id) throw refused('This replacement link is unavailable.');
  const invite = (await db.collection(replacementInvites).doc(id).get()).data();
  if (!invite || (invite.previewOnly ? !localPreview(invite) : process.env.STRIPE_REPLACEMENT_ENABLED !== 'true' ||
    replacementMode(invite) !== stripeMode()) || invite.erasurePending || invite.tokenHash !== replacementTokenHash(token) ||
    typeof invite.expiresAt?.toMillis !== 'function' || invite.expiresAt.toMillis() <= Date.now() || invite.stopped || invite.previewComplete || !subId(invite.sourceId)) {
    throw refused('This replacement link is unavailable.');
  }
  return { id, invite };
}

/**
 * The credit plan for the old subscription now. Live: from its last payment in Source. A local preview has no Source
 * subscription, so it uses the amounts stored on it (`previewPlan`: paidPence and the paid period), never Stripe.
 */
async function currentPlan(invite) {
  const quotedAt = Math.floor(Date.now() / 1000);
  if (invite.previewOnly) {
    const preview = localPreview(invite) ? invite.previewPlan : null;
    if (!preview) return null;
    const price = { id: 'price_preview', recurring: { interval: replacementInterval(invite), interval_count: 1 } };
    const subscription = { id: invite.sourceId, items: { data: [{ price, quantity: 1 }] } };
    const invoice = { status: 'paid', currency: 'gbp', subscription: invite.sourceId, amount_paid: preview.paidPence, amount_due: preview.paidPence,
      charge: { paid: true, currency: 'gbp', amount: preview.paidPence, amount_refunded: 0, disputed: false },
      lines: { data: [{ type: 'subscription', proration: false, quantity: 1, period: { start: preview.start, end: preview.end }, price }] } };
    const plan = replacementCredit(subscription, invoice, quotedAt);
    return plan && { ...plan, sourceInvoiceId: 'in_preview', quotedAt };
  }
  const original = await replacementSource(`subscriptions/${invite.sourceId}?expand%5B%5D=latest_invoice.charge`);
  const plan = original?.id === invite.sourceId && original.livemode === (replacementMode(invite) === 'live')
    && ['active', 'trialing'].includes(original.status) && sameSourceTerms(original, invite)
    ? replacementCredit(original, original.latest_invoice, quotedAt) : null;
  if (!plan || plan.interval !== replacementInterval(invite) || !/^in_[A-Za-z0-9]+$/.test(original.latest_invoice?.id || '')) {
    throw refused('We could not check the last payment on your current subscription, so nothing has been charged. Please contact the club.');
  }
  return { ...plan, sourceInvoiceId: original.latest_invoice.id, quotedAt };
}

/** What a replacement link offers, shown from the link alone before the email is asked for: no names or email. */
export async function replacementDetails(db, { token }) {
  const { invite } = await openInvite(db, token);
  const plan = await currentPlan(invite);
  return { productIds: invite.productIds || [], interval: replacementInterval(invite),
    ...(invite.volunteerHours ? { hours: invite.volunteerHours, year: invite.volunteerYear } : {}),
    ...(plan ? { credit: { interval: plan.interval, paidPence: plan.paidPence, paidUntil: new Date(plan.paidUntil * 1000).toISOString(),
      unusedDays: plan.unusedDays, cardOnly: plan.cardOnly, firstChargeAt: plan.firstChargeAt,
      ...(plan.cardOnly ? { coveredDays: plan.coveredDays, nextYearDays: plan.nextYearDays } : {}),
      ...(Number.isSafeInteger(plan.yearDays) ? { yearDays: plan.yearDays } : {}),
      ...(Number.isSafeInteger(plan.gapDays) ? { gapDays: plan.gapDays } : {}) } } : {}) };
}

/**
 * The offer for a link and email. An email other than the invitation's billing email is refused with
 * `code: 'new-email'` unless the subscriber has ticked to confirm it (`confirmNewEmail`); the original billing email
 * is then told once the replacement completes.
 */
export async function replacementOffer(db, { token, email, confirmNewEmail = false }) {
  const { id, invite } = await openInvite(db, token);
  const newEmail = invite.emailHash !== emailBlockId(email);
  if (newEmail && !confirmNewEmail) {
    throw Object.assign(refused('This is not the email your invitation was sent to.'), { code: 'new-email' });
  }
  if (await normalEmailBlocked(db, email, { subscriptionId: invite.sourceId })) {
    throw refused('Use the billing email that received your replacement invitation, or contact the club.');
  }
  if (invite.volunteerHours !== undefined && (![20, 40].includes(invite.volunteerHours) ||
    !Number.isInteger(invite.volunteerYear) || !Array.isArray(invite.productIds) ||
    invite.productIds.length !== 1 || !['blue-sub', 'gold-sub'].includes(invite.productIds[0]))) {
    throw refused('This replacement offer needs staff review before it can be used.');
  }
  return { id, invite, newEmail };
}

export async function claimReplacement(db, { token, email, confirmNewEmail = false, orderRef, items, subscriptionPlan, destination, expectedVolunteerTerms, replacementLineId }) {
  const { id, invite } = await replacementOffer(db, { token, email, confirmNewEmail });
  const ref = db.collection(replacementInvites).doc(id);
  if (expectedVolunteerTerms !== undefined && (invite.volunteerHours !== expectedVolunteerTerms?.hours ||
    invite.volunteerYear !== expectedVolunteerTerms?.year ||
    (expectedVolunteerTerms && invite.productIds?.[0] !== expectedVolunteerTerms.productId))) {
    throw refused('Your replacement offer changed. Please review the prices again.');
  }
  if (!replacementItems(invite, { items, subscriptionPlan, replacementLineId })) {
    throw refused(`Choose ${replacementInterval(invite) === 'year' ? 'yearly' : 'monthly'} payments for all the replacement products listed in your invitation.`);
  }
  await verifyReplacementAccounts(invite, replacementSource, destination);
  // The credit is worked out from the old subscription's last payment now, as checkout starts.
  const plan = await currentPlan(invite);
  const previousRef = invite.orderRef && invite.orderRef !== orderRef ? invite.orderRef : '';
  const expiredSessionId = previousRef ? await verifiedExpiredCheckout(db, id, previousRef, email, invite, destination) : '';
  await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (!current || current.tokenHash !== invite.tokenHash || current.stopped || current.previewComplete ||
      typeof current.expiresAt?.toMillis !== 'function' || current.expiresAt.toMillis() <= Date.now() ||
      current.emailHash !== invite.emailHash || current.sourceId !== invite.sourceId ||
      current.sourceAccount !== invite.sourceAccount || current.destinationAccount !== invite.destinationAccount ||
      current.previewOnly !== invite.previewOnly || current.interval !== invite.interval ||
      current.volunteerHours !== invite.volunteerHours || current.volunteerYear !== invite.volunteerYear ||
      JSON.stringify(current.productIds) !== JSON.stringify(invite.productIds) ||
      JSON.stringify(current.sourceTerms) !== JSON.stringify(invite.sourceTerms)) throw refused('This replacement link is unavailable.');
    if (current.orderRef && current.orderRef !== orderRef) {
      if (current.orderRef !== previousRef) throw refused('A checkout has already started for this link. Check its status before paying again.');
      const previous = (await tx.get(db.collection('orders').doc(current.orderRef))).data();
      if (!retryableOrder(previous, id, email, replacementMode(invite)) || previous.stripe.sessionId !== expiredSessionId) {
        throw refused('A checkout has already started for this link. Check its status before paying again.');
      }
    }
    tx.update(ref, { orderRef, claimEmailHash: emailBlockId(email) });
  });
  return { id, productIds: invite.productIds || [], plan };
}

export async function releaseReplacement(db, id, orderRef) {
  if (!id) return;
  const ref = db.collection(replacementInvites).doc(id);
  await db.runTransaction(async tx => {
    if ((await tx.get(ref)).data()?.orderRef === orderRef) tx.update(ref, { orderRef: '' });
  });
}

export async function releaseUncertainReplacementCheckout(db, orderRef, releasedBy) {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(orderRef || '')) throw refused('This replacement checkout is not eligible for recovery.');
  const orderRefDoc = db.collection('orders').doc(orderRef);
  return db.runTransaction(async tx => {
    const order = (await tx.get(orderRefDoc)).data();
    if (!order || order.status !== 'failed' || order.replacementStatus !== 'needs-review' ||
      order.stripe?.sessionId || order.stripe?.mode !== stripeMode() || !order.replacementInvite) {
      throw refused('This replacement checkout is not eligible for recovery.');
    }
    const inviteRef = db.collection(replacementInvites).doc(order.replacementInvite);
    const invite = (await tx.get(inviteRef)).data();
    if (!invite || invite.orderRef !== orderRef || invite.erasurePending) {
      throw refused('The invitation changed or requires separate reconciliation.');
    }
    const at = Timestamp.now();
    tx.update(inviteRef, { orderRef: '', lastRecoveredOrderRef: orderRef, lastRecoveredAt: at });
    tx.update(orderRefDoc, { replacementStatus: 'retryable',
      replacementRecovery: { confirmedNoCheckoutAt: at, confirmedNoCheckoutBy: releasedBy } });
  });
}

export async function resolveErasedReplacement(db, orderRef, resolvedBy) {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(orderRef || '')) throw refused('This replacement needs staff reconciliation.');
  const orderRefDoc = db.collection('orders').doc(orderRef);
  return db.runTransaction(async tx => {
    const order = (await tx.get(orderRefDoc)).data();
    if (!order || order.replacementStatus !== 'needs-review' || order.replacementErasurePending !== true ||
      !order.replacementInvite) throw refused('This replacement is not awaiting erasure reconciliation.');
    const inviteRef = db.collection(replacementInvites).doc(order.replacementInvite);
    const invite = (await tx.get(inviteRef)).data();
    if (!invite?.erasurePending || invite.orderRef !== orderRef) {
      throw refused('The erased invitation changed or is no longer available.');
    }
    const at = Timestamp.now();
    tx.delete(inviteRef);
    tx.update(orderRefDoc, { replacementStatus: 'erasure-reconciled', replacementErasurePending: false,
      replacementErasureResolvedAt: at, replacementErasureResolvedBy: resolvedBy });
  });
}

async function verifyNewSubscription({ order, orderRef, invite, source, destination }) {
  const mode = replacementMode(invite);
  if (invite.erasurePending) throw new Error('The invitation was erased and needs staff reconciliation.');
  if (invite.orderRef !== orderRef || order.status !== 'paid' || order.stripe?.mode !== mode ||
    ![invite.emailHash, invite.claimEmailHash].includes(emailBlockId(order.email)) || !subId(invite.sourceId) ||
    order.subscriptionPlan?.status !== 'active' || !replacementItems(invite, order)) {
    throw new Error('The paid replacement subscription has not been verified.');
  }
  await verifyReplacementAccounts(invite, source, destination);
  const lines = order.items.filter(item => (localPreview(invite) || invite.productIds.includes(item.id))
    && (!order.replacementLineId || item.lineId === order.replacementLineId) && replacesLine(invite, order)(item));
  const targets = new Map();
  for (const line of lines) {
    const group = order.subscriptionPlan.groups.find(value => value.lineIds.includes(line.lineId));
    const id = group?.stripeSubscriptionId;
    if (!group?.recorded || !group.created || !subId(id) || id === invite.sourceId || !line.stripeSubscriptionItemId) {
      throw new Error('The replacement Stripe subscription items are not recorded.');
    }
    if (!targets.has(id)) targets.set(id, await destination(`subscriptions/${id}`, null, 'GET'));
    const subscription = targets.get(id);
    if (subscription.livemode !== (mode === 'live') || !['active', 'trialing'].includes(subscription.status) ||
      subscription.cancel_at_period_end || subscription.pause_collection || subscription.items?.has_more ||
      !subscription.items?.data?.some(item => item.id === line.stripeSubscriptionItemId &&
        item.metadata?.line_id === line.lineId && item.metadata?.order_ref === orderRef)) {
      throw new Error('The replacement Stripe subscription is not active or has changed.');
    }
  }
  return targets;
}

export async function stopReplacedSubscription(params) {
  const { invite, source } = params;
  if (invite.previewOnly) throw new Error('Local previews must never cancel Source subscriptions.');
  if (invite.erasurePending) throw new Error('The invitation was erased and needs staff reconciliation.');
  const targets = await verifyNewSubscription(params);
  const path = `subscriptions/${invite.sourceId}`;
  const original = await source(`${path}?expand%5B%5D=customer&expand%5B%5D=latest_invoice.charge`);
  if (original.id !== invite.sourceId || original.livemode !== (replacementMode(invite) === 'live') || !original.customer?.email ||
    emailBlockId(original.customer.email) !== invite.emailHash) throw new Error('Source subscription or billing address changed.');
  const quoted = params.order.replacementCredit;
  const invoice = original.latest_invoice;
  const verifiedCredit = Number.isSafeInteger(quoted?.quotedAt) && invoice?.id === quoted.sourceInvoiceId
    ? replacementCredit(original, invoice, quoted.quotedAt) : null;
  if (!verifiedCredit || verifiedCredit.interval !== quoted.interval || verifiedCredit.paidPence !== quoted.sourcePaidPence
    || verifiedCredit.paidUntil !== quoted.sourcePaidUntil
    || verifiedCredit.cardOnly !== quoted.cardOnly || (verifiedCredit.firstChargeAt || null) !== (quoted.sourceFirstChargeAt || null)) {
    throw new Error('Source payment changed or could not be verified after checkout; review before cancellation.');
  }
  if (original.status === 'canceled') return targets;
  if (!['active', 'trialing'].includes(original.status) || original.schedule || !sameSourceTerms(original, invite)) {
    throw new Error('Source terms changed or the subscription needs manual cancellation.');
  }
  const [open, draft] = await Promise.all(['open', 'draft'].map(status =>
    source(`invoices?${new URLSearchParams({ subscription: invite.sourceId, status, limit: '1' })}`)));
  if (!Array.isArray(open.data) || !Array.isArray(draft.data) || open.data.length || draft.data.length) {
    throw new Error('Source has an open or draft invoice; review it before cancelling.');
  }
  const canceled = await source(path, 'DELETE', { invoice_now: 'false', prorate: 'false' });
  if (canceled.id !== invite.sourceId || canceled.status !== 'canceled') throw new Error('Stripe did not confirm Source cancellation.');
  return targets;
}

/**
 * Credit left after the first payment comes off the new subscription's next payments: a Stripe customer balance on the
 * Destination customer that pays for it. Added once, and only after the old subscription has stopped.
 */
async function carryForwardCredit(db, orderRefDoc, orderRef, order, destination) {
  const credit = order.replacementCredit;
  if (!(credit?.carryForwardPence > 0) || credit.carriedForwardAt) return;
  const subscriptionId = (order.subscriptionPlan?.groups || []).find(group => group.stripeSubscriptionId)?.stripeSubscriptionId;
  const customer = subscriptionId ? stripeId((await destination(`subscriptions/${subscriptionId}`, null, 'GET')).customer) : '';
  if (!/^cus_[A-Za-z0-9]+$/.test(customer || '')) throw new Error('The new subscription has no Stripe customer to hold the credit.');
  await destination(`customers/${customer}/balance_transactions`, [['amount', String(-credit.carryForwardPence)], ['currency', 'gbp'],
    ['description', 'Credit from your previous subscription'], ['metadata[order_ref]', orderRef]], 'POST', { idempotencyKey: `${orderRef}-replacement-credit` });
  await orderRefDoc.update({ 'replacementCredit.carriedForwardAt': Timestamp.now() });
}

/**
 * When checkout used a different email from the invitation's, tells the old subscription's billing email, once.
 * A failure is raised for staff and does not undo the replacement.
 */
async function noticeOriginalEmail(orderRefDoc, orderRef, order, invite, sendEmail, attention) {
  if (!sendEmail || invite.previewOnly || order.replacementNoticeAt || emailBlockId(order.email) === invite.emailHash) return;
  try {
    const original = await replacementSource(`subscriptions/${invite.sourceId}?expand%5B%5D=customer`);
    const to = original?.id === invite.sourceId && emailBlockId(original.customer?.email) === invite.emailHash ? original.customer.email : '';
    if (!to) throw new Error('The old billing email could not be confirmed.');
    await sendEmail({ to, ...replacementNewEmailNotice({ newEmail: order.email }), record: { kind: 'subscription-replacement-notice', orderRef } });
    await orderRefDoc.update({ replacementNoticeAt: Timestamp.now() });
  } catch (error) {
    await attention.raise('subscription-replacement-notice', orderRef, { orderRef, subscriptionId: invite.sourceId, alert: false,
      detail: `The replacement used a different email, but the original billing email was not told: ${error.message} Tell them directly.` });
  }
}

export async function completeReplacement(db, orderRef, { destination, attention, sendEmail }) {
  const orderRefDoc = db.collection('orders').doc(orderRef);
  const order = (await orderRefDoc.get()).data();
  if (order?.replacementStatus === 'erasure-reconciled') return attention.settle('subscription-replacement', orderRef);
  if (!order?.replacementInvite || order.replacementStatus === 'preview-complete') return;
  if (order.replacementStatus === 'stopped') {
    const invite = (await db.collection(replacementInvites).doc(order.replacementInvite).get()).data();
    if (invite) await noticeOriginalEmail(orderRefDoc, orderRef, order, invite, sendEmail, attention);
    await carryForwardCredit(db, orderRefDoc, orderRef, order, destination);
    await attention.settle('subscription-replacement', orderRef);
    return;
  }
  const ref = db.collection(replacementInvites).doc(order.replacementInvite);
  const invite = (await ref.get()).data();
  try {
    if (!invite || invite.erasurePending || (invite.previewOnly ? !localPreview(invite) : process.env.STRIPE_REPLACEMENT_ENABLED !== 'true' ||
      replacementMode(invite) !== stripeMode()) ||
      await normalEmailBlocked(db, order.email, { subscriptionId: invite.sourceId, orderRef })) {
      throw new Error('Replacement is disabled, missing or suppressed.');
    }
    if (invite.orderRef !== orderRef) throw new Error('Replacement invitation is bound to another order.');
    const params = { order, orderRef, invite, source: replacementSource, destination };
    if (invite.previewOnly) await verifyNewSubscription(params);
    else if (!invite.stopped) await stopReplacedSubscription(params);
    const batch = db.batch();
    batch.update(ref, invite.previewOnly ? { previewComplete: true } : { stopped: true });
    batch.update(orderRefDoc, { replacementStatus: invite.previewOnly ? 'preview-complete' : 'stopped' });
    await batch.commit();
  } catch (error) {
    const pending = await db.runTransaction(async tx => {
      if (['stopped', 'preview-complete'].includes((await tx.get(orderRefDoc)).data()?.replacementStatus)) return false;
      tx.update(orderRefDoc, { replacementStatus: 'needs-review' });
      return true;
    });
    if (!pending) return;
    await attention.raise('subscription-replacement', orderRef, { orderRef, subscriptionId: invite?.sourceId || '',
      detail: `New checkout exists, but the old subscription stop needs review: ${error.message}` });
    throw error;
  }
  if (invite.previewOnly) return attention.settle('subscription-replacement', orderRef);
  await noticeOriginalEmail(orderRefDoc, orderRef, order, invite, sendEmail, attention);
  try {
    await carryForwardCredit(db, orderRefDoc, orderRef, order, destination);
    await attention.settle('subscription-replacement', orderRef);
  } catch (error) {
    await attention.raise('subscription-replacement', orderRef, { orderRef, subscriptionId: invite.sourceId,
      detail: `The old subscription is stopped, but £${(order.replacementCredit.carryForwardPence / 100).toFixed(2)} of credit could not be added to the new one: ${error.message} Retry here, or add it in Stripe as a customer balance.` });
    throw error;
  }
}
