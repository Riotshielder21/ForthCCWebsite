import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { membershipRenewalFailureEmail } from '../utils/membershipRenewal.js';
import { subscriptionLive } from '../utils/subscriptions.js';

const SEND_LEASE_MS = 5 * 60 * 1000;

export const createMembershipRenewalGraceSender = ({ db, stripeRequest, sendEmail, attention, publicSite, recordInvoicePaid, contact, now = Date.now }) => {
  const memberships = () => db().collection('memberships');
  const subscriptions = () => db().collection('subscriptions');
  const markLinkedMembers = async (subscriptionRecord, invoiceId, at) => {
    const memberIds = subscriptionRecord.membershipIds || [];
    if (!memberIds.length) return;
    const documents = await db().getAll(...memberIds.map((id) => memberships().doc(id)));
    const matching = documents.filter((document) => document.exists && document.data().membershipRenewalGrace?.invoiceId === invoiceId);
    if (!matching.length) return;
    const batch = db().batch();
    matching.forEach((document) => batch.update(document.ref, { 'membershipRenewalGrace.noticeSentAt': Timestamp.fromMillis(at),
      'membershipRenewalGrace.noticeSendingUntil': FieldValue.delete() }));
    await batch.commit();
  };

  const sendOne = async (reference, at) => {
    const member = await db().runTransaction(async (transaction) => {
      const document = await transaction.get(reference);
      if (!document.exists) return null;
      const current = document.data();
      const grace = current.membershipRenewalGrace;
      if (!grace?.endsAt || grace.endsAt.toMillis() > at || grace.noticeSentAt
        || grace.noticeSendingUntil?.toMillis() > at) return null;
      transaction.update(reference, { 'membershipRenewalGrace.noticeSendingUntil': Timestamp.fromMillis(at + SEND_LEASE_MS) });
      return { ...current, id: document.id };
    });
    if (!member) return false;
    const grace = member.membershipRenewalGrace;
    let subscriptionReference;
    try {
      const invoice = await stripeRequest(`invoices/${encodeURIComponent(grace.invoiceId)}`, null, 'GET');
      if (invoice.status === 'paid') {
        await recordInvoicePaid(invoice);
        const latest = (await reference.get()).data()?.membershipRenewalGrace;
        if (!latest || latest.invoiceId !== grace.invoiceId) return false;
      }
      subscriptionReference = subscriptions().doc(grace.subscriptionId);
      const notice = await db().runTransaction(async (transaction) => {
        const document = await transaction.get(subscriptionReference);
        const current = document.data()?.membershipRenewalGraceNotice;
        if (current?.invoiceId === grace.invoiceId && current.sentAt) return 'sent';
        if (current?.invoiceId === grace.invoiceId && current.sendingUntil?.toMillis() > at) return 'busy';
        transaction.set(subscriptionReference, { membershipRenewalGraceNotice: { invoiceId: grace.invoiceId,
          sendingUntil: Timestamp.fromMillis(at + SEND_LEASE_MS) } }, { merge: true });
        return 'claimed';
      });
      if (notice === 'sent') {
        await reference.update({ 'membershipRenewalGrace.noticeSentAt': Timestamp.fromMillis(at),
          'membershipRenewalGrace.noticeSendingUntil': FieldValue.delete() });
        return false;
      }
      if (notice === 'busy') return false;
      if (invoice.status === 'open') {
        await stripeRequest(`invoices/${encodeURIComponent(invoice.id)}/void`, [], 'POST', { idempotencyKey: `${invoice.id}-membership-grace-void` });
      }
      const subscriptionRecord = await subscriptionReference.get();
      const subscription = await stripeRequest(`subscriptions/${encodeURIComponent(grace.subscriptionId)}`, null, 'GET');
      if (subscriptionLive(subscription)) {
        await subscriptionReference.set({ finalFailureEmailedAt: Timestamp.fromMillis(at), finalFailedInvoiceId: grace.invoiceId }, { merge: true });
        await stripeRequest(`subscriptions/${encodeURIComponent(grace.subscriptionId)}`, null, 'DELETE',
          { idempotencyKey: `${grace.subscriptionId}-membership-grace-end` });
      }
      const membershipIds = subscriptionRecord.data()?.membershipIds || [];
      const linkedMembers = membershipIds.length ? await db().getAll(...membershipIds.map((id) => memberships().doc(id))) : [];
      const allRenewedManually = linkedMembers.length === membershipIds.length && linkedMembers.every((document) => {
        const linkedGrace = document.data()?.membershipRenewalGrace;
        return linkedGrace?.invoiceId === grace.invoiceId && linkedGrace.membershipRenewedManually === true;
      });
      if (allRenewedManually) {
        await subscriptionReference.update({ 'membershipRenewalGraceNotice.sentAt': Timestamp.fromMillis(at),
          'membershipRenewalGraceNotice.sendingUntil': FieldValue.delete() });
        await markLinkedMembers(subscriptionRecord.data() || {}, grace.invoiceId, at);
        await attention.settle('membership-renewal-grace', member.id);
        return false;
      }
      const email = subscriptionRecord.data()?.email || member.email || member.guardian?.email;
      if (!email) throw new Error(`Membership ${member.id} has no email address for its renewal failure notice.`);
      const orderRef = subscriptionRecord.data()?.orderRef;
      const order = orderRef ? (await db().collection('orders').doc(orderRef).get()).data() : null;
      const membershipUrl = new URL('/membership', publicSite(order?.siteUrl)).toString();
      const sent = await sendEmail({ to: email, ...membershipRenewalFailureEmail({ renewalYear: grace.renewalYear,
        graceEnd: grace.endsAt.toDate(), membershipUrl, contact }),
      record: { kind: 'membership-renewal-failed', membershipId: member.id, invoiceId: grace.invoiceId } });
      if (!sent) throw new Error('Email sending is not configured.');
      await subscriptionReference.update({ 'membershipRenewalGraceNotice.sentAt': Timestamp.fromMillis(at),
        'membershipRenewalGraceNotice.sendingUntil': FieldValue.delete() });
      await markLinkedMembers(subscriptionRecord.data() || {}, grace.invoiceId, at);
      await attention.settle('membership-renewal-grace', member.id);
      return true;
    } catch (error) {
      if (subscriptionReference) await subscriptionReference.update({ 'membershipRenewalGraceNotice.sendingUntil': FieldValue.delete() });
      await reference.update({ 'membershipRenewalGrace.noticeSendingUntil': FieldValue.delete(),
        'membershipRenewalGrace.noticeFailures': FieldValue.increment(1) });
      await attention.raise('membership-renewal-grace', member.id, { email: member.email || '', alert: true,
        detail: `The one-month grace period ended for membership ${member.id}, but its failure notice could not be completed: ${error.message}` });
      throw error;
    }
  };

  return async () => {
    const at = now();
    let query = memberships().where('membershipRenewalGrace.endsAt', '<=', Timestamp.fromMillis(at)).orderBy('membershipRenewalGrace.endsAt').limit(200);
    let sent = 0;
    let failures = 0;
    let checked = 0;
    while (true) {
      const due = await query.get();
      checked += due.size;
      for (const document of due.docs) {
        try {
          if (await sendOne(document.ref, at)) sent += 1;
        } catch {
          failures += 1;
        }
      }
      if (due.size < 200) break;
      query = query.startAfter(due.docs.at(-1));
    }
    return { sent, failures, checked };
  };
};
