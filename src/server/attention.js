import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { rateLimit } from './rateLimit.js';
import { staffCancellationAlertEmail } from '../utils/subscriptionCancellationEmails.js';
import { isCodeEmail, maskedRecoveryEmail, normaliseCodeEmail, sha256 } from '../utils/emailCodes.js';
import { auditEntry } from '../utils/auditLog.js';

// What each kind of problem means for staff, and whether the website can safely redo it.
export const ATTENTION_KINDS = {
  'scheduled-job': { title: 'Scheduled job failed or missed', retry: false },
  'order-unrecorded': { title: 'Paid order not recorded', retry: true },
  'subscription-setup': { title: 'Monthly payments not set up', retry: true },
  'subscription-replacement': { title: 'Old subscription stop or credit not confirmed', retry: true },
  'receipt-email': { title: 'Receipt email not sent', retry: true },
  'payment-failed': { title: 'Payment did not clear', retry: false },
  'invoice-failed': { title: 'Monthly debits failed and Stripe stopped retrying', retry: false },
  'subscription-ended': { title: 'Monthly payments ended unexpectedly', retry: false },
  'subscription-price': { title: 'Subscription not moved to the new club year price', retry: false },
  'cancel-request': { title: 'Member asked to cancel monthly payments', retry: false },
  'discount-reused': { title: 'Single-use code used twice', retry: false },
  'membership-renewal-grace': { title: 'Membership renewal grace period needs attention', retry: false },
  'membership-recovery': { title: 'Member needs help accessing their record', retry: false },
  'justgo-identity': { title: 'JustGo identity needs review', retry: false },
  'welcome-email': { title: 'Welcome email not sent', retry: false }
};

const safeId = (value) => String(value).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 200);

/**
 * One open entry per problem: raising the same problem again updates it rather than adding another, and the club is
 * emailed only when the entry is first opened. A successful retry (or the problem clearing itself) settles it.
 */
export const createAttention = ({ db, sendEmail, alertEmail }) => {
  const collection = () => db().collection('attention');

  const raise = async (kind, key, { detail = '', orderRef = '', subscriptionId = '', email = '', alert = true, data = {} } = {}) => {
    if (!db() || !ATTENTION_KINDS[kind]) return;
    const reference = collection().doc(safeId(`${kind}-${key}`));
    const now = Timestamp.now();
    const opened = await db().runTransaction(async (transaction) => {
      const current = await transaction.get(reference);
      if (current.exists && current.data().open) {
        transaction.update(reference, { detail: String(detail).slice(0, 1000), lastSeenAt: now, occurrences: FieldValue.increment(1),
          ...(Object.keys(data).length ? { data: { ...(current.data().data || {}), ...data } } : {}) });
        return false;
      }
      transaction.set(reference, { kind, key: String(key), title: ATTENTION_KINDS[kind].title, detail: String(detail).slice(0, 1000),
        orderRef, subscriptionId, email, data, open: true, createdAt: now, lastSeenAt: now, occurrences: 1,
        resolvedAt: null, resolvedBy: '', resolutionNote: '' });
      return true;
    });
    if (opened && alert && alertEmail) {
      const message = staffCancellationAlertEmail({ title: ATTENTION_KINDS[kind].title, detail, orderRef, subscriptionId, email });
      await sendEmail({ to: alertEmail, subject: `Website needs attention: ${ATTENTION_KINDS[kind].title}`, ...message,
        record: { kind: 'staff-alert', attentionId: reference.id } }).catch((error) => console.error('Could not email staff alert:', error.message));
    }
  };

  const settle = async (kind, key, by = 'website', note = 'Resolved automatically.') => {
    if (!db()) return;
    const reference = collection().doc(safeId(`${kind}-${key}`));
    const current = await reference.get();
    if (current.exists && current.data().open) {
      await reference.update({ open: false, resolvedAt: Timestamp.now(), resolvedBy: by, resolutionNote: note });
    }
  };

  return { raise, settle };
};

export const registerAttentionRoutes = (app, { requireAdmin, db, retry, emailCodes, reconcileReplacementCheckout, resolveReplacementErasure }) => {
  const view = (document) => {
    const data = document.data();
    const time = (value) => value?.toDate ? value.toDate().toISOString() : null;
    return { id: document.id, ...data, retry: Boolean(ATTENTION_KINDS[data.kind]?.retry),
      createdAt: time(data.createdAt), lastSeenAt: time(data.lastSeenAt), resolvedAt: time(data.resolvedAt) };
  };

  app.get('/api/admin/attention', rateLimit(60, 60 * 1000), async (req, res) => {
    try {
      if (!await requireAdmin(req, res)) return;
      if (!db()) return res.status(503).json({ error: 'Record storage is not configured.' });
      res.set('Cache-Control', 'no-store');
      const snapshot = await db().collection('attention').where('open', '==', true).limit(200).get();
      const entries = snapshot.docs.map(view).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      res.json({ entries, count: entries.length });
    } catch (error) {
      console.error('Could not load the needs-attention list:', error.message);
      res.status(500).json({ error: 'Could not load the needs-attention list.' });
    }
  });

  const load = async (req, res) => {
    const admin = await requireAdmin(req, res);
    if (!admin) return null;
    if (!db()) { res.status(503).json({ error: 'Record storage is not configured.' }); return null; }
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(req.params.id)) { res.status(400).json({ error: 'Choose an entry.' }); return null; }
    const reference = db().collection('attention').doc(req.params.id);
    const document = await reference.get();
    if (!document.exists) { res.status(404).json({ error: 'Entry not found.' }); return null; }
    if (!document.data().open) { res.status(409).json({ error: 'This entry is already resolved.' }); return null; }
    return { admin, reference, entry: document.data() };
  };

  app.post('/api/admin/attention/:id/resolve', rateLimit(30, 60 * 1000), async (req, res) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
      if (loaded.entry.data?.erasureReconciliation) {
        if (req.body?.confirmReplacementReconciliation !== true) {
          return res.status(400).json({ error: 'Confirm that the checkout, old subscription and any outstanding credit were reconciled in Stripe.' });
        }
        if (!note) return res.status(400).json({ error: 'Record what was reconciled before completing erasure.' });
        if (!resolveReplacementErasure) return res.status(503).json({ error: 'Replacement erasure reconciliation is not configured.' });
        await resolveReplacementErasure(loaded.entry, loaded.admin);
      }
      if (loaded.entry.kind === 'membership-recovery' && !note) return res.status(400).json({ error: 'Record how the identity was checked and what was done.' });
      await loaded.reference.update({ open: false, resolvedAt: Timestamp.now(), resolvedBy: loaded.admin.email || loaded.admin.uid, resolutionNote: note });
      res.json({ success: true });
    } catch (error) {
      console.error('Could not resolve needs-attention entry:', error.message);
      res.status(500).json({ error: 'Could not mark the entry resolved.' });
    }
  });

  app.post('/api/admin/attention/:id/confirm-justgo-match', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const memberId = typeof req.body?.memberId === 'string' ? req.body.memberId : '';
      const revision = typeof req.body?.reviewRevision === 'string' ? req.body.reviewRevision : '';
      if (!/^[\w-]{1,128}$/.test(memberId) || !/^[a-f0-9]{32}$/.test(revision) || req.body?.verified !== true) {
        return res.status(400).json({ error: 'Choose a suggested record and confirm that you verified the identity.' });
      }
      await db().runTransaction(async (transaction) => {
        const review = await transaction.get(loaded.reference);
        const entry = review.data();
        const data = entry?.data || {};
        if (!review.exists || !entry.open || entry.kind !== 'justgo-identity' || data.source !== 'live' || data.reviewRevision !== revision) {
          throw Object.assign(new Error('The review changed. Refresh it before confirming.'), { status: 409 });
        }
        const candidate = (data.candidates || []).find((item) => item.memberId === memberId);
        if (!candidate || data.candidateCount !== data.candidates?.length || !/^[a-f0-9]{64}$/.test(String(data.identityVersion || '')) || !/^[a-f0-9]{64}$/.test(String(candidate.localIdentityVersion || ''))) {
          throw Object.assign(new Error('That record is no longer a suggested match.'), { status: 409 });
        }
        const reference = db().collection('memberships').doc(memberId);
        const member = await transaction.get(reference);
        if (!member.exists || !member.updateTime?.isEqual(candidate.memberVersion) || (member.data().householdId || '') !== (candidate.householdId || '')) {
          throw Object.assign(new Error('The member record changed. Wait for the next sync and review it again.'), { status: 409 });
        }
        if (member.data().justgoMemberId && member.data().justgoMemberId !== data.justgoMemberId) {
          throw Object.assign(new Error('This record is already linked to a different JustGo identity.'), { status: 409 });
        }
        if (candidate.householdId) {
          const household = await transaction.get(db().collection('households').doc(candidate.householdId));
          if (!household.exists || !household.updateTime?.isEqual(candidate.householdVersion)) {
            throw Object.assign(new Error('The household changed. Wait for the next sync and review it again.'), { status: 409 });
          }
        }
        for (const other of data.candidates.filter((item) => item.memberId !== memberId)) {
          const otherMember = await transaction.get(db().collection('memberships').doc(other.memberId));
          if (!otherMember.exists || !otherMember.updateTime?.isEqual(other.memberVersion) || (otherMember.data().householdId || '') !== (other.householdId || '')) {
            throw Object.assign(new Error('A suggested record changed. Wait for the next sync and review it again.'), { status: 409 });
          }
          if (other.householdId) {
            const otherHousehold = await transaction.get(db().collection('households').doc(other.householdId));
            if (!otherHousehold.exists || !otherHousehold.updateTime?.isEqual(other.householdVersion)) {
              throw Object.assign(new Error('A suggested household changed. Wait for the next sync and review it again.'), { status: 409 });
            }
          }
        }
        const [byId, byNumber] = await Promise.all([
          transaction.get(db().collection('memberships').where('justgoMemberId', '==', data.justgoMemberId).limit(2)),
          transaction.get(db().collection('memberships').where('affiliationNumber', '==', data.justgoNumber).limit(2))
        ]);
        if ([...byId.docs, ...byNumber.docs].some((document) => document.id !== memberId)) {
          throw Object.assign(new Error('Another record already holds that JustGo identity or number. Reconcile it before confirming.'), { status: 409 });
        }
        const at = Timestamp.now();
        transaction.update(loaded.reference, { open: false, resolvedAt: at, resolvedBy: loaded.admin.email || loaded.admin.uid,
          resolutionNote: 'Identity verified by staff; awaiting the next live sync.', 'data.approvedMatch': { memberId,
            memberVersion: candidate.memberVersion, householdId: candidate.householdId || '', householdVersion: candidate.householdVersion || null,
            localIdentityVersion: candidate.localIdentityVersion, candidateIds: data.candidates.map((item) => item.memberId) } });
        transaction.set(db().collection('auditLog').doc(), auditEntry({ kind: 'item', action: 'confirm-justgo-identity',
          reason: 'Identity verified by staff', actor: loaded.admin, at, membershipId: memberId, justgoMemberId: data.justgoMemberId }));
      });
      res.set('Cache-Control', 'no-store');
      res.json({ success: true });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      console.error('Could not confirm JustGo identity:', error.message);
      res.status(500).json({ error: 'Could not confirm the JustGo identity.' });
    }
  });

  app.post('/api/admin/attention/:id/membership-code', rateLimit(5, 60 * 1000), async (req, res) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      if (loaded.entry.kind !== 'membership-recovery' || !emailCodes) return res.status(400).json({ error: 'Choose a membership recovery request.' });
      const memberId = typeof req.body?.memberId === 'string' ? req.body.memberId.trim() : '';
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(memberId)) return res.status(400).json({ error: 'Enter the website member record ID.' });
      const member = await db().collection('memberships').doc(memberId).get();
      const householdId = member.data()?.householdId;
      if (!member.exists || !/^[A-Za-z0-9_-]{1,128}$/.test(householdId || '')) return res.status(404).json({ error: 'Member or household not found.' });
      const household = await db().collection('households').doc(householdId).get();
      const email = normaliseCodeEmail(household.data()?.email);
      if (!household.exists || !isCodeEmail(email)) return res.status(409).json({ error: 'No valid email is on this household. Verify identity with the member manually.' });
      const sent = await emailCodes.sendCode('membership-recovery-admin', email, { attentionId: req.params.id, memberId, householdId });
      if (!sent) return res.status(429).json({ error: 'A code could not be sent. Try again later.' });
      await loaded.reference.update({ 'data.recoveryVerification': { memberId, householdId, emailHash: sha256(email), state: 'code-sent',
        sentBy: loaded.admin.email || loaded.admin.uid, sentAt: Timestamp.now() } });
      res.set('Cache-Control', 'no-store');
      return res.json({ success: true, hint: maskedRecoveryEmail(email) });
    } catch (error) {
      console.error('Could not send membership recovery code:', error.message);
      return res.status(500).json({ error: 'Could not send the verification code.' });
    }
  });

  app.post('/api/admin/attention/:id/membership-code/verify', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const verification = loaded.entry.data?.recoveryVerification;
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      if (loaded.entry.kind !== 'membership-recovery' || !verification || verification.state !== 'code-sent' || !emailCodes || !/^\d{6}$/.test(code)) {
        return res.status(400).json({ error: 'Send a code and enter its six digits.' });
      }
      const member = await db().collection('memberships').doc(verification.memberId).get();
      const household = await db().collection('households').doc(verification.householdId).get();
      const email = normaliseCodeEmail(household.data()?.email);
      if (!member.exists || member.data().householdId !== verification.householdId || !household.exists
          || !isCodeEmail(email) || sha256(email) !== verification.emailHash) {
        return res.status(409).json({ error: 'The member or contact email changed. Check the record and send a new code.' });
      }
      const codeRecord = await emailCodes.consumeCode('membership-recovery-admin', email, code);
      if (!codeRecord || codeRecord.attentionId !== req.params.id || codeRecord.memberId !== verification.memberId
          || codeRecord.householdId !== verification.householdId) return res.status(400).json({ error: 'That code is wrong or has expired.' });
      await loaded.reference.update({ 'data.recoveryVerification.state': 'verified', 'data.recoveryVerification.verifiedAt': Timestamp.now(),
        'data.recoveryVerification.verifiedBy': loaded.admin.email || loaded.admin.uid });
      res.set('Cache-Control', 'no-store');
      return res.json({ success: true });
    } catch (error) {
      console.error('Could not verify membership recovery code:', error.message);
      return res.status(500).json({ error: 'Could not verify the code.' });
    }
  });

  app.post('/api/admin/attention/:id/retry', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const handler = ATTENTION_KINDS[loaded.entry.kind]?.retry && retry[loaded.entry.kind];
      if (!handler) return res.status(400).json({ error: 'This entry cannot be retried from the website.' });
      const message = await handler(loaded.entry, loaded.admin);
      await loaded.reference.update({ open: false, resolvedAt: Timestamp.now(), resolvedBy: loaded.admin.email || loaded.admin.uid,
        resolutionNote: message || 'Retried successfully.' });
      res.json({ success: true, message: message || 'Retried successfully.' });
    } catch (error) {
      console.error('Needs-attention retry failed:', error.message);
      await db().collection('attention').doc(req.params.id).update({ detail: `Retry failed: ${error.message}`.slice(0, 1000), lastSeenAt: Timestamp.now() })
        .catch(() => {});
      res.status(error.status || 502).json({ error: `Retry did not complete: ${error.message}` });
    }
  });

  app.post('/api/admin/attention/:id/reconcile-checkout', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      const loaded = await load(req, res);
      if (!loaded) return;
      const noSession = loaded.entry.data?.checkoutNeedsReconciliation === true;
      const knownSession = loaded.entry.data?.checkoutSessionNeedsReview === true;
      if (loaded.entry.kind !== 'subscription-replacement' || (!noSession && !knownSession) ||
        loaded.entry.data?.erasureReconciliation) {
        return res.status(409).json({ error: 'This entry is not an uncertain replacement checkout.' });
      }
      if (noSession && req.body?.confirmNoSession !== true) {
        return res.status(400).json({ error: 'Confirm that Stripe has no Checkout Session for this order.' });
      }
      if (!reconcileReplacementCheckout) return res.status(503).json({ error: 'Replacement checkout recovery is not configured.' });
      const message = await reconcileReplacementCheckout(loaded.entry, loaded.admin);
      await loaded.reference.update({ open: false, resolvedAt: Timestamp.now(),
        resolvedBy: loaded.admin.email || loaded.admin.uid, resolutionNote: message || 'No Checkout Session was confirmed in Stripe; invitation released for retry.' });
      res.json({ success: true, message: message || 'Invitation released for a safe retry.' });
    } catch (error) {
      console.error('Could not reconcile an uncertain replacement checkout:', error.message);
      res.status(error.status || 500).json({ error: error.message || 'Could not reconcile the replacement checkout.' });
    }
  });
};
