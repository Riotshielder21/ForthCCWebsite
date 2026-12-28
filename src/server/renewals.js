import crypto from 'crypto';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { clubYearDates, clubYearOf, londonMidnight } from '../utils/clubYear.js';
import { ageOn } from '../utils/checkout.js';
import { needsRenewal, needsExternalServiceRenewal, manualRenewalMatchesGroup, MANUAL_RENEWAL_GROUPS, renewalBasket, renewalChoice, renewalPreviousPrices, renewalEmail, renewalLinkExpiresAt, renewalRound, renewalWindow } from '../utils/renewals.js';
import { rateLimit } from './rateLimit.js';
import { needsVolunteerRenewal, volunteerYear } from '../utils/volunteering.js';
import { loadEntitlements, loadPurchases } from './membershipTerms.js';
import { currentCheckoutPolicies } from './policies.js';
import { loadNotices } from './notices.js';
import { noticeVersionMap } from '../utils/notices.js';
import { consentPrefill } from '../utils/consents.js';
import { auditEntry } from '../utils/auditLog.js';

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const normaliseEmail = (value) => String(value || '').trim().toLowerCase();
const DAY = 24 * 60 * 60 * 1000;

/**
 * Renewal emails: one per contact address, with a separate Confirm for each part (see renewalEmail): a link that fills
 * the basket with next year's membership and the services held this year, each volunteer signing up again, and each
 * subscription the address pays for (`continuations`, see subscriptionContinuation.js), plus Confirm all and a Cancel
 * for the subscriptions. Staff can send them from 1 January. The scheduled job sends on 1 February to anyone not yet
 * emailed and a reminder on 15 February to anyone not yet reminded; members who have renewed are never emailed, and
 * payers with nothing to renew are asked about their subscriptions on their own. Each run from 2 February also moves
 * subscriptions to the new club year's prices (`reprice`). Links are random tokens stored hashed in `renewalInvites`
 * (and `renewalConfirmations` for Confirm all) and expire at the start of 22 March.
 */
const SENT = 'renewalInviteSentFor';
const REMINDED = 'renewalReminderSentFor';
const SERVICE_SENT = 'externalServiceInviteSentFor';
const SERVICE_REMINDED = 'externalServiceReminderSentFor';
const renewalMarker = (member, field) => member.externalMembershipRenewal ? (field === SENT ? SERVICE_SENT : SERVICE_REMINDED) : field;
export const registerRenewalRoutes = (app, { requireAdmin, db, loadCatalogue, sendEmail, siteUrl, requestNow, volunteerRenewalContent, sendVolunteerRenewals,
  live = () => false, continuations = null, contact = '', renewVolunteering = null, reprice = null, replacementVolunteerReminders = null }) => {
  const memberships = () => db().collection('memberships');

  app.post('/api/admin/memberships/:id/basket-renewal', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      const admin = await requireAdmin(req, res);
      if (!admin) return;
      if (!db()) return res.status(503).json({ error: 'Membership storage is not configured.' });
      const { basket, verified } = req.body || {};
      if (!/^[\w-]{1,128}$/.test(req.params.id) || typeof basket !== 'boolean' || (basket && verified !== true)) {
        return res.status(400).json({ error: 'Confirm that the membership has no automatic renewal.' });
      }
      const reference = memberships().doc(req.params.id);
      await db().runTransaction(async (transaction) => {
        const document = await transaction.get(reference);
        if (!document.exists) throw Object.assign(new Error('Member not found.'), { status: 404 });
        const member = document.data();
        if (basket && (member.externalMembershipRenewal || member.stripeMembershipSubscriptionId
            || (member.subscriptionItems || []).some((item) => item.membershipAutoRenew === true && !['cancelled', 'canceled', 'ended'].includes(String(item.status || '').toLowerCase())))) {
          throw Object.assign(new Error('An automatic membership renewal is recorded. Reconcile it before marking this member for a basket renewal.'), { status: 409 });
        }
        if (Boolean(member.basketMembershipRenewal?.verifiedBy) === basket) return;
        const at = Timestamp.now();
        transaction.update(reference, { basketMembershipRenewal: basket ? { verifiedAt: at, verifiedBy: admin.email || admin.uid } : FieldValue.delete(), updatedAt: at });
        transaction.set(db().collection('auditLog').doc(), auditEntry({ kind: 'item', action: basket ? 'basket-renewal-set' : 'basket-renewal-remove',
          reason: basket ? 'Staff verified membership requires a basket renewal' : 'Basket renewal verification removed', actor: admin, at, membershipId: document.id }));
      });
      res.set('Cache-Control', 'no-store');
      res.json({ success: true });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      console.error('Could not update basket renewal:', error.message);
      res.status(500).json({ error: 'Could not update basket renewal.' });
    }
  });

  app.post('/api/admin/memberships/:id/external-renewal', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      const admin = await requireAdmin(req, res);
      if (!admin) return;
      if (!db()) return res.status(503).json({ error: 'Membership storage is not configured.' });
      const external = req.body?.external;
      if (!/^[\w-]{1,128}$/.test(req.params.id) || typeof external !== 'boolean') return res.status(400).json({ error: 'Choose whether membership renews externally.' });
      const reference = memberships().doc(req.params.id);
      await db().runTransaction(async (transaction) => {
        const document = await transaction.get(reference);
        if (!document.exists) throw Object.assign(new Error('Member not found.'), { status: 404 });
        if (document.data().expiredContactEmailClaim?.until?.toMillis?.() > Date.now()) throw Object.assign(new Error('An email is being sent for this record. Try again shortly.'), { status: 409 });
        if (Boolean(document.data().externalMembershipRenewal) === external) return;
        if (external && (document.data().subscriptionItems || []).some((item) => item.membershipAutoRenew === true && !['cancelled', 'canceled', 'ended'].includes(String(item.status || '').toLowerCase()))) {
          throw Object.assign(new Error('A website membership auto-renewal is recorded. Reconcile or stop it before marking this membership as externally renewed.'), { status: 409 });
        }
        const at = Timestamp.now();
        transaction.update(reference, { externalMembershipRenewal: external ? { verifiedAt: at, verifiedBy: admin.email || admin.uid } : FieldValue.delete(),
          ...(external ? { basketMembershipRenewal: FieldValue.delete() } : {}), updatedAt: at });
        transaction.set(db().collection('auditLog').doc(), auditEntry({ kind: 'item', action: external ? 'external-renewal-set' : 'external-renewal-remove',
          reason: external ? 'External renewal marked by staff' : 'External renewal unmarked by staff', actor: admin, at, membershipId: document.id }));
      });
      res.set('Cache-Control', 'no-store');
      res.json({ success: true });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      console.error('Could not update external renewal:', error.message);
      res.status(500).json({ error: 'Could not update external renewal.' });
    }
  });

  app.post('/api/admin/memberships/:id/activate-import', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      const admin = await requireAdmin(req, res);
      if (!admin) return;
      if (!db()) return res.status(503).json({ error: 'Membership storage is not configured.' });
      const { tier, expiresOn } = req.body || {};
      const match = typeof expiresOn === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiresOn);
      if (!/^[\w-]{1,128}$/.test(req.params.id) || !['adult', 'junior', 'family'].includes(tier) || !match) {
        return res.status(400).json({ error: 'Choose a membership tier and a valid expiry date.' });
      }
      const [, yearText, monthText, dayText] = match;
      const year = Number(yearText), month = Number(monthText) - 1, day = Number(dayText);
      const date = new Date(Date.UTC(year, month, day));
      if (year < 2000 || year > 2100 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) {
        return res.status(400).json({ error: 'Choose a valid expiry date.' });
      }
      const validUntil = londonMidnight(year, month, day + 1);
      const now = requestNow(req);
      if (validUntil <= now) return res.status(400).json({ error: 'An active membership must expire in the future.' });
      const reference = memberships().doc(req.params.id);
      await db().runTransaction(async (transaction) => {
        const document = await transaction.get(reference);
        if (!document.exists) throw Object.assign(new Error('Member not found.'), { status: 404 });
        const member = document.data();
        if (member.expiredContactEmailClaim?.until?.toMillis?.() > Date.now()) throw Object.assign(new Error('An email is being sent for this record. Try again shortly.'), { status: 409 });
        if (member.source !== 'justgo-sandbox' || member.contactOnly !== true) throw Object.assign(new Error('Only unactivated sandbox contact records can be activated here.'), { status: 409 });
        if (member.membershipAccessEndsAt || member.justgoProfile?.suspended || /^suspended$/i.test(String(member.status || ''))) {
          throw Object.assign(new Error('This record needs staff reconciliation before activation.'), { status: 409 });
        }
        const at = Timestamp.now();
        transaction.update(reference, { contactOnly: FieldValue.delete(), status: 'active', membershipTier: tier,
          validUntil: Timestamp.fromDate(validUntil), importedMembershipVerified: { at, by: admin.email || admin.uid }, updatedAt: at });
        transaction.set(db().collection('auditLog').doc(), auditEntry({ kind: 'item', action: 'activate-imported-membership',
          reason: 'Membership verified by staff', actor: admin, at, membershipId: document.id }));
      });
      res.set('Cache-Control', 'no-store');
      res.json({ success: true });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      console.error('Could not activate imported membership:', error.message);
      res.status(500).json({ error: 'Could not activate imported membership.' });
    }
  });

  app.get('/api/admin/renewals/manual-contacts', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      if (!await requireAdmin(req, res)) return;
      if (!db()) return res.status(503).json({ error: 'Membership storage is not configured.' });
      const groups = typeof req.query?.groups === 'string' ? req.query.groups.split(',').filter(Boolean) : [];
      if (!groups.length || groups.some((group) => !MANUAL_RENEWAL_GROUPS.includes(group))) return res.status(400).json({ error: 'Choose at least one valid renewal group.' });
      const cursor = req.query?.cursor || '';
      if (typeof cursor !== 'string' || (cursor && !/^[\w-]{1,128}$/.test(cursor))) return res.status(400).json({ error: 'Invalid review cursor.' });
      const snapshot = await memberships().limit(5001).get();
      if (snapshot.docs.length > 5000) return res.status(409).json({ error: 'Too many records for this review. Contact the website administrator.' });
      const now = requestNow(req);
      const groupFor = (member) => groups.includes('unknown-method') && manualRenewalMatchesGroup(member, 'unknown-method', now)
        ? 'unknown-method' : groups.find((group) => manualRenewalMatchesGroup(member, group, now));
      const eligible = snapshot.docs.filter((document) => groupFor(document.data()));
      const householdIds = [...new Set(eligible.map((document) => document.data().householdId).filter(Boolean))];
      const households = new Map();
      for (let index = 0; index < householdIds.length; index += 200) {
        const found = await db().getAll(...householdIds.slice(index, index + 200).map((id) => db().collection('households').doc(id)));
        found.filter((document) => document.exists).forEach((document) => households.set(document.id, document.data()));
      }
      const contacts = eligible.flatMap((document) => {
        const member = document.data();
        const email = normaliseEmail(households.get(member.householdId)?.email || member.email);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return [];
        const sandbox = member.source === 'justgo-sandbox' && member.contactOnly === true;
        const end = sandbox ? member.sandboxLastMembershipEnd : member.validUntil;
        return [{ id: document.id, name: [member.firstName, member.lastName].filter(Boolean).join(' '), email,
          group: groupFor(member), sandbox, end: end?.toMillis?.() || null,
          externalRenewal: Boolean(member.externalMembershipRenewal), lastSent: member.manualRenewalEmailSentAt?.toMillis?.() || null }];
      });
      contacts.sort((first, second) => first.id < second.id ? -1 : first.id > second.id ? 1 : 0);
      const after = cursor ? contacts.filter((entry) => entry.id > cursor) : contacts;
      const page = after.slice(0, 100);
      res.set('Cache-Control', 'no-store');
      res.json({ contacts: page, remaining: Math.max(0, after.length - page.length), nextCursor: after.length > page.length ? page.at(-1).id : '' });
    } catch (error) {
      console.error('Could not review renewal contacts:', error.message);
      res.status(500).json({ error: 'Could not review renewal contacts.' });
    }
  });

  app.post('/api/admin/renewals/manual-contacts', rateLimit(3, 60 * 1000), async (req, res) => {
    try {
      if (!await requireAdmin(req, res)) return;
      if (!db()) return res.status(503).json({ error: 'Membership storage is not configured.' });
      const contacts = req.body?.contacts;
      const mode = req.body?.mode || 'review';
      if (req.body?.verifiedAddresses !== true || !Array.isArray(contacts) || !contacts.length || contacts.length > 100
        || !['review', 'renewal'].includes(mode)
        || contacts.some((entry) => typeof entry?.id !== 'string' || !/^[\w-]{1,128}$/.test(entry.id)
          || typeof entry.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry.email) || !MANUAL_RENEWAL_GROUPS.includes(entry.group))
        || new Set(contacts.map((entry) => entry.id)).size !== contacts.length) {
        return res.status(400).json({ error: 'Select up to 100 records and confirm their contact addresses were checked.' });
      }
      if (mode === 'renewal') {
        const now = requestNow(req);
        if (now < renewalWindow(now).opens) return res.status(400).json({ code: 'renewals_closed', error: 'Renewal emails can be sent from 1 January.' });
        const catalog = await loadCatalogue(now);
        let sent = 0, skipped = 0, failures = 0;
        const handledAddresses = new Set();
        for (const entry of contacts) {
          if (['unconfirmed', 'unknown-method'].includes(entry.group)) { skipped += 1; continue; }
          const reference = memberships().doc(entry.id);
          const document = await reference.get();
          const member = document.data();
          if (!document.exists || !manualRenewalMatchesGroup(member, entry.group, now) || member.expiredContactEmailClaim?.until?.toMillis?.() > Date.now()) {
            skipped += 1; continue;
          }
          const household = member.householdId ? await db().collection('households').doc(member.householdId).get() : null;
          const email = normaliseEmail(household?.data()?.email || member.email);
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email !== normaliseEmail(entry.email)) { skipped += 1; continue; }
          if (handledAddresses.has(email)) { skipped += 1; continue; }
          const group = (await renewalGroups(now, { membershipId: entry.id })).find((candidate) => candidate.email === email
            && candidate.members.some((candidateMember) => candidateMember.id === entry.id));
          if (!group) { skipped += 1; continue; }
          handledAddresses.add(email);
          try {
            if (await sendGroup(group, now, catalog)) sent += 1;
            else skipped += 1;
          } catch (error) {
            failures += 1;
            console.error('Could not send a selected renewal email:', error.message);
          }
        }
        res.set('Cache-Control', 'no-store');
        return res.json({ sent, skipped, failures, mode });
      }
      let sent = 0, skipped = 0, failures = 0;
      const deliveredAddresses = new Set();
      const orderedContacts = [...contacts].sort((first, second) => Number(second.group === 'unknown-method') - Number(first.group === 'unknown-method'));
      for (const { id, email: reviewedEmail, group } of orderedContacts) {
        const reference = memberships().doc(id);
        const claimId = crypto.randomUUID();
        const claim = await db().runTransaction(async (transaction) => {
          const document = await transaction.get(reference);
          const member = document.data();
          if (!document.exists || !manualRenewalMatchesGroup(member, group, requestNow(req)) || member.expiredContactEmailClaim?.until?.toMillis?.() > Date.now()) return null;
          const household = member.householdId ? await transaction.get(db().collection('households').doc(member.householdId)) : null;
          const email = normaliseEmail(household?.data()?.email || member.email);
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email !== normaliseEmail(reviewedEmail)) return null;
          transaction.update(reference, { expiredContactEmailClaim: { id: claimId, until: Timestamp.fromMillis(Date.now() + 5 * 60 * 1000) } });
          return { email };
        });
        if (!claim) { skipped += 1; continue; }
        let delivered = deliveredAddresses.has(claim.email);
        const alreadyDelivered = delivered;
        try {
          if (!alreadyDelivered) delivered = Boolean(await sendEmail({ to: claim.email, subject: 'Your Forth Canoe Club membership',
            body: group === 'unknown-method'
              ? `Hello,\n\nOur records do not show how one or more memberships associated with this email address will be renewed. Please contact the club so we can check.\n\nIf you have already renewed or pay by Direct Debit or another recurring payment, please do not buy another membership.\n\nYou can check your details at ${siteUrl()}/my-details.\n\nForth Canoe Club`
              : `Hello,\n\nWe are reviewing our membership records. Please check your details at ${siteUrl()}/my-details.\n\nIf you already pay by Direct Debit or have a recurring membership, please do not buy another membership. Contact the club if you are unsure.\n\nIf your membership has ended and you wish to join or renew, visit ${siteUrl()}/membership.\n\nForth Canoe Club`,
            record: { kind: 'manual-membership-review', membershipId: id } }));
        } catch (error) { console.error('Could not email a renewal contact:', error.message); }
        await db().runTransaction(async (transaction) => {
          const document = await transaction.get(reference);
          if (document.data()?.expiredContactEmailClaim?.id !== claimId) return;
          transaction.update(reference, { expiredContactEmailClaim: FieldValue.delete(), ...(delivered ? { manualRenewalEmailSentAt: Timestamp.now() } : {}) });
        });
        if (delivered) { deliveredAddresses.add(claim.email); if (!alreadyDelivered) sent += 1; } else failures += 1;
      }
      res.set('Cache-Control', 'no-store');
      res.json({ sent, skipped, failures });
    } catch (error) {
      console.error('Could not send manual renewal emails:', error.message);
      res.status(500).json({ error: 'Could not send membership review emails. Check delivery records before retrying.' });
    }
  });

  /** Members needing renewal grouped by contact email; `onlyUnsent` leaves out anyone whose `field` already has this year. */
  const renewalGroups = async (now, { onlyUnsent = false, membershipId = '', field = SENT } = {}) => {
    const window = renewalWindow(now);
    const snapshot = await memberships().where('validUntil', '>', Timestamp.fromDate(now))
      .where('validUntil', '<=', Timestamp.fromMillis(window.closes.getTime() + DAY)).get();
    const candidates = snapshot.docs.map((document) => ({ ...document.data(), id: document.id }));
    const external = candidates.filter((member) => needsExternalServiceRenewal(member, now));
    const externalWithServices = new Set();
    if (external.length) {
      const [catalog, entitlements] = await Promise.all([loadCatalogue(now), loadEntitlements(db(), external.map((member) => member.id), null,
        { members: new Map(external.map((member) => [member.id, member])), now })]);
      for (const member of external) {
        let index = 0;
        if (renewalBasket([{ ...member, entitlements: entitlements.get(member.id) || [] }], catalog, window.clubYear, () => `s${++index}`).items.length) externalWithServices.add(member.id);
      }
    }
    const members = candidates.filter((member) => needsRenewal(member, now) || externalWithServices.has(member.id));
    const householdIds = [...new Set(members.map((member) => member.householdId).filter(Boolean))];
    const households = new Map(householdIds.length
      ? (await db().getAll(...householdIds.map((id) => db().collection('households').doc(id)))).filter((document) => document.exists).map((document) => [document.id, document.data()])
      : []);
    const groups = new Map();
    for (const member of members) {
      const email = normaliseEmail(households.get(member.householdId)?.email || member.email || member.guardian?.email);
      if (!email) continue;
      if (!groups.has(email)) groups.set(email, []);
      groups.get(email).push(member);
    }
    const done = (member) => (member[renewalMarker(member, field)] || []).includes(window.renewalYear);
    const sent = (member) => (member[renewalMarker(member, SENT)] || []).includes(window.renewalYear);
    return [...groups].map(([email, group]) => ({ email, members: onlyUnsent ? group.filter((member) => !done(member)) : group,
      externalServiceIds: group.filter((member) => externalWithServices.has(member.id)).map((member) => member.id), sentCount: group.filter(sent).length, total: group.length }))
      .filter((group) => group.members.length && (!membershipId || group.members.some((member) => member.id === membershipId)));
  };

  /** Records what a renewal email's Confirm all covers, and returns its link and how to remove it if the email fails. */
  const confirmAllFor = async ({ email, now, volunteerMemberIds = [], subscriptionIds = [], basketToken = '' }) => {
    const window = renewalWindow(now);
    const key = crypto.randomBytes(32).toString('hex');
    const reference = db().collection('renewalConfirmations').doc(hashToken(key));
    await reference.create({ email, renewalYear: window.renewalYear, volunteerMemberIds, subscriptionIds,
      expiresAt: Timestamp.fromDate(window.expiresAt), createdAt: Timestamp.now() });
    return { url: `${siteUrl()}/subscription?all=${key}${basketToken ? `&basket=${basketToken}` : ''}`, remove: () => reference.delete() };
  };
  const subscriptionsOnly = (now, reminder) => continuations.send(now, { reminder,
    confirmAll: (email, subscriptionIds) => confirmAllFor({ email, now, subscriptionIds }) });

  /**
   * Marks the group's members as sent in a transaction first, so overlapping runs never email anyone twice. A reminder
   * also counts as their first email if they never had one. A failed send undoes only the marks it added.
   */
  const sendGroup = async (group, now, catalog, { resend = false, reminder = false } = {}) => {
    const window = renewalWindow(now);
    const token = crypto.randomBytes(32).toString('hex');
    const invite = db().collection('renewalInvites').doc(hashToken(token));
    const field = reminder ? REMINDED : SENT;
    const has = (member, name) => (member[name] || []).includes(window.renewalYear);
    let added = [];
    const members = await db().runTransaction(async (transaction) => {
      const current = (await transaction.getAll(...group.members.map((member) => memberships().doc(member.id))))
        .filter((document) => document.exists).map((document) => ({ ...document.data(), id: document.id }))
        .filter((member) => (needsRenewal(member, now) || (group.externalServiceIds.includes(member.id) && needsExternalServiceRenewal(member, now)))
          && (resend || !has(member, renewalMarker(member, field))));
      if (!current.length) return [];
      added = current.map((member) => ({ id: member.id, fields: [...new Set([renewalMarker(member, field), renewalMarker(member, SENT)])].filter((name) => !has(member, name)),
        volunteerMark: needsVolunteerRenewal(member, window.renewalYear)
          && !(member.volunteerRenewalSentFor || []).includes(`${window.renewalYear}:${reminder ? 'reminder' : 'first'}`) }));
      current.forEach((member) => transaction.update(memberships().doc(member.id), {
        [renewalMarker(member, SENT)]: FieldValue.arrayUnion(window.renewalYear),
        ...(reminder ? { [renewalMarker(member, REMINDED)]: FieldValue.arrayUnion(window.renewalYear) } : {}),
        ...(needsVolunteerRenewal(member, window.renewalYear) ? { volunteerRenewalSentFor: FieldValue.arrayUnion(`${window.renewalYear}:${reminder ? 'reminder' : 'first'}`) } : {}),
        renewalInviteSentAt: Timestamp.fromDate(now) }));
      transaction.create(invite, { email: group.email, renewalYear: window.renewalYear, membershipIds: current.map((member) => member.id),
        expiresAt: Timestamp.fromDate(window.expiresAt), createdAt: Timestamp.now() });
      return current;
    });
    if (!members.length) return 0;
    let index = 0;
    const entitlements = await loadEntitlements(db(), members.map((member) => member.id), null, { members: new Map(members.map((member) => [member.id, member])) });
    const basket = renewalBasket(members.map((member) => ({ ...member, entitlements: entitlements.get(member.id) || [] })), catalog, window.clubYear, () => `r${++index}`);
    let parts = [];
    let confirmation = null;
    try {
      const site = siteUrl();
      const volunteers = (await volunteerRenewalContent(members, window.renewalYear, site)).entries || [];
      parts = continuations ? await continuations.forPayer(group.email, now, { reminder }) : [];
      if (volunteers.length || parts.length) {
        confirmation = await confirmAllFor({ email: group.email, now, volunteerMemberIds: volunteers.map((entry) => entry.memberId),
          subscriptionIds: parts.map((part) => part.id), basketToken: basket.items.length ? token : null });
      }
      // The catalogue is priced at `now`: next club year's price is quoted until the renewal year has started.
      const yearPrice = (product) => Number(window.renewalYear > clubYearOf(now) ? product?.nextYearPrice ?? product?.basePrice : product?.basePrice);
      const email = renewalEmail({ renewalYear: window.renewalYear, reminder, contact, volunteers, subscriptions: parts, confirmAllUrl: confirmation?.url || '',
        basket: basket.items.length ? { ...basket, catalog, link: `${site}/membership?renew=${token}`, expiresAt: window.expiresAt,
          items: basket.items.map((item) => ({ ...item, price: yearPrice(catalog.find((product) => product.id === item.id)) })) } : null });
      if (!await sendEmail({ to: group.email, ...email, record: { kind: 'renewal', membershipIds: members.map((member) => member.id),
        ...(parts.length ? { subscriptionIds: parts.map((part) => part.id) } : {}) } })) throw new Error('Email is not configured.');
    } catch (error) {
      await Promise.all([invite.delete(), ...(confirmation ? [confirmation.remove()] : []), ...parts.map((part) => part.undo()),
        ...added.filter((entry) => entry.fields.length || entry.volunteerMark).map((entry) => memberships().doc(entry.id)
        .update({ ...Object.fromEntries(entry.fields.map((name) => [name, FieldValue.arrayRemove(window.renewalYear)])),
          ...(entry.volunteerMark ? { volunteerRenewalSentFor: FieldValue.arrayRemove(`${window.renewalYear}:${reminder ? 'reminder' : 'first'}`) } : {}) }))]);
      throw error;
    }
    return members.length;
  };

  const sendAll = async (now, options = {}) => {
    const catalog = await loadCatalogue(now);
    const reminder = options.round === 'reminder';
    const groups = await renewalGroups(now, { onlyUnsent: !options.membershipId, membershipId: options.membershipId, field: reminder ? REMINDED : SENT });
    let emails = 0, members = 0, failures = 0;
    for (const group of groups) {
      try {
        const count = await sendGroup(group, now, catalog, { resend: Boolean(options.membershipId), reminder });
        if (count) { emails += 1; members += count; }
      } catch (error) {
        failures += 1;
        console.error('Could not send a renewal email:', error.message);
      }
    }
    return { emails, members, failures };
  };

  const adminRenewalsLimiter = rateLimit(30, 60 * 1000);
  const adminRenewalsSendLimiter = rateLimit(5, 60 * 1000);
  app.get('/api/admin/renewals', adminRenewalsLimiter, async (req, res) => {
    try {
      if (!await requireAdmin(req, res)) return;
      const now = requestNow(req);
      const window = renewalWindow(now);
      const groups = await renewalGroups(now);
      res.set('Cache-Control', 'no-store');
      res.json({ renewalYear: window.renewalYear, opens: window.opens.getTime(), scheduledFrom: window.scheduledFrom.getTime(), reminderFrom: window.reminderFrom.getTime(), closes: window.closes.getTime(),
        open: now >= window.opens, contacts: groups.length, members: groups.reduce((sum, group) => sum + group.total, 0),
        unsentContacts: groups.filter((group) => group.sentCount < group.total).length, subscriptions: continuations ? await continuations.summary(now) : null });
    } catch (error) {
      console.error('Could not load renewals:', error.message);
      res.status(500).json({ error: 'Could not load renewals.' });
    }
  });

  /** Sends to everyone not yet emailed, or with `membershipId` (re)sends the email for that member's contact address. */
  app.post('/api/admin/renewals/send', adminRenewalsSendLimiter, async (req, res) => {
    try {
      if (!await requireAdmin(req, res)) return;
      const now = requestNow(req);
      if (now < renewalWindow(now).opens) return res.status(400).json({ code: 'renewals_closed', error: 'Renewal emails can be sent from 1 January.' });
      const membershipId = typeof req.body?.membershipId === 'string' ? req.body.membershipId.slice(0, 128) : '';
      const result = await sendAll(now, { membershipId });
      const subscriptions = continuations && !membershipId ? await subscriptionsOnly(now, false) : { emails: 0, failures: 0 };
      res.json({ ...result, subscriptionEmails: subscriptions.emails, subscriptionFailures: subscriptions.failures });
    } catch (error) {
      console.error('Could not send renewal emails:', error.message);
      res.status(500).json({ error: 'Could not send renewal emails.' });
    }
  });

  /**
   * The scheduled job (Cloud Scheduler job fcc-renewals, on 1, 15 and 27 February), authorised by RENEWAL_JOB_TOKEN. From 1
   * February it sends the first email to anyone not yet emailed; from 15 February the reminder to anyone not yet reminded.
   * Running it again in the same round sends nothing new. From 2 February each run also moves subscriptions to the new
   * club year's prices, so the 27 February run picks up volunteers who signed up since. Outside February it does nothing.
   */
  app.post('/api/jobs/renewals', rateLimit(5, 60 * 1000), async (req, res) => {
    try {
      const expected = process.env.RENEWAL_JOB_TOKEN || '';
      const given = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : '';
      if (expected.length < 32 || given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
        return res.status(401).json({ error: 'Job authentication required.' });
      }
      const now = requestNow(req);
      const round = renewalRound(now);
      if (!round) return res.json({ emails: 0, members: 0, failures: 0, waiting: true });
      const result = await sendAll(now, { round });
      const volunteers = await sendVolunteerRenewals(now, round, siteUrl());
      const replacementVolunteers = replacementVolunteerReminders ? await replacementVolunteerReminders(now, round) : { emails: 0, failures: 0 };
      const subscriptions = continuations ? await subscriptionsOnly(now, round === 'reminder') : { emails: 0, failures: 0 };
      const prices = reprice ? await reprice(now) : { changed: 0, failures: 0 };
      if (result.failures || volunteers.failures || replacementVolunteers.failures || subscriptions.failures || prices.failures) {
        console.error(JSON.stringify({ severity: 'ERROR', event: 'fcc-job-problems', job: 'fcc-renewals' }));
      }
      res.json({ round, ...result, volunteerEmails: volunteers.emails, volunteerFailures: volunteers.failures,
        replacementVolunteerEmails: replacementVolunteers.emails, replacementVolunteerFailures: replacementVolunteers.failures,
        subscriptionEmails: subscriptions.emails, subscriptionFailures: subscriptions.failures, pricesChanged: prices.changed, priceFailures: prices.failures });
    } catch (error) {
      console.error('Renewal job failed:', error.message);
      console.error(JSON.stringify({ severity: 'ERROR', event: 'fcc-job-problems', job: 'fcc-renewals' }));
      res.status(500).json({ error: 'Renewal job failed.' });
    }
  });

  const confirmationFor = async (key, now) => {
    if (!/^[a-f0-9]{64}$/.test(key)) return null;
    const data = (await db().collection('renewalConfirmations').doc(hashToken(key)).get()).data();
    return data && data.expiresAt.toMillis() > now.getTime() && renewalLinkExpiresAt(data.renewalYear) > now ? data : null;
  };
  const volunteersOn = async (data) => (data.volunteerMemberIds || []).length
    ? (await db().getAll(...data.volunteerMemberIds.map((id) => memberships().doc(id)))).filter((document) => document.exists)
      .map((document) => ({ ...document.data(), id: document.id })) : [];
  /** What Confirm all covers: each volunteer (and whether they are signed up for next year) and each subscription. */
  const confirmationView = async (data, now) => ({ renewalYear: data.renewalYear,
    volunteers: (await volunteersOn(data)).map((member) => ({ name: `${member.firstName || ''} ${member.lastName || ''}`.trim(),
      renewed: Boolean(volunteerYear(member, data.renewalYear)) })),
    subscriptions: continuations ? (await Promise.all((data.subscriptionIds || []).map((id) => continuations.view(id, now)))).filter(Boolean) : [] });
  const expiredConfirmation = { error: 'This link has expired or is not valid. Please contact the club if you need help.' };

  app.get('/api/renewal-confirmation/:key', rateLimit(20, 60 * 1000), async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      const now = requestNow(req);
      const data = await confirmationFor(String(req.params.key), now);
      if (!data) return res.status(404).json(expiredConfirmation);
      res.json(await confirmationView(data, now));
    } catch (error) {
      console.error('Could not load a renewal confirmation:', error.message);
      res.status(500).json({ error: 'Could not load this link. Please try again.' });
    }
  });

  /**
   * Confirm all: signs each volunteer up again with this year's hours and confirms each subscription. The basket is then
   * opened by the page. Anything that could not be confirmed is listed in `problems`; the rest still counts.
   */
  app.post('/api/renewal-confirmation/:key', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      const now = requestNow(req);
      const data = await confirmationFor(String(req.params.key), now);
      if (!data) return res.status(404).json(expiredConfirmation);
      const problems = [];
      for (const member of renewVolunteering ? await volunteersOn(data) : []) {
        if (!needsVolunteerRenewal(member, data.renewalYear)) continue;
        try { await renewVolunteering(member.id, data.renewalYear, volunteerYear(member, data.renewalYear - 1).tier, now); }
        catch (error) {
          console.error('Could not renew volunteering from Confirm all:', error.message);
          problems.push(`${member.firstName || 'A volunteer'}'s volunteering could not be renewed. Use the volunteering button in your email instead.`);
        }
      }
      for (const id of continuations ? data.subscriptionIds || [] : []) {
        const [status, body] = await continuations.confirm(id, now);
        if (status !== 200) problems.push(body.error);
      }
      res.json({ ...await confirmationView(data, now), confirmed: true, problems });
    } catch (error) {
      console.error('Could not confirm a renewal:', error.message);
      res.status(500).json({ error: 'Could not save your answers. Please try again, or use the separate buttons in your email.' });
    }
  });

  /** The basket a renewal link fills. Members who have since renewed are left out. */
  app.get('/api/renewals/:token', rateLimit(20, 60 * 1000), async (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      const token = String(req.params.token || '');
      if (!/^[a-f0-9]{64}$/.test(token)) return res.status(404).json({ error: 'This renewal link is not valid.' });
      const now = requestNow(req);
      const document = await db().collection('renewalInvites').doc(hashToken(token)).get();
      const invite = document.data();
      if (!invite || invite.expiresAt.toMillis() <= now.getTime() || renewalLinkExpiresAt(invite.renewalYear) <= now) return res.status(404).json({ code: 'renewal_expired', error: 'This renewal link has expired. Add your membership to the basket instead.' });
      const choice = renewalChoice(invite.renewalYear, now);
      if (!choice) return res.status(404).json({ code: 'renewal_expired', error: 'This renewal link has expired. Add your membership to the basket instead.' });
      const renewedBy = clubYearDates(invite.renewalYear).end.getTime();
      const members = (await db().getAll(...invite.membershipIds.map((id) => memberships().doc(id))))
        .filter((member) => member.exists).map((member) => ({ ...member.data(), id: member.id }))
        .filter((member) => member.contactOnly !== true && /^active$/i.test(String(member.status || ''))
          && (member.renewalMethod === 'website' || member.basketMembershipRenewal?.verifiedBy || member.externalMembershipRenewal)
          && !(member.clubYears || []).includes(invite.renewalYear) && !((member.validUntil?.toMillis() || 0) >= renewedBy));
      if (!members.length) return res.status(410).json({ code: 'renewal_done', error: 'No one on this renewal link currently needs a website membership renewal.' });
      let index = 0;
      const entitlements = await loadEntitlements(db(), members.map((member) => member.id), null, { members: new Map(members.map((member) => [member.id, member])) });
      const catalogue = await loadCatalogue(now);
      const basket = renewalBasket(members.map((member) => ({ ...member, entitlements: entitlements.get(member.id) || [] })), catalogue,
        invite.renewalYear - 1, () => `renew-${++index}`);
      if (!basket.items.length) return res.status(410).json({ code: 'renewal_done', error: 'There is nothing to renew through this link.' });
      // The price comparison is information only, so a failed order read leaves it out rather than blocking the renewal.
      const purchases = await loadPurchases(db(), members.map((member) => member.id)).catch((error) => {
        console.error('Could not load renewal price comparison:', error.message);
        return new Map();
      });
      const previous = renewalPreviousPrices(basket, purchases, catalogue, invite.renewalYear - 1, choice === 'next');
      // The link went to the household's contact email, so checkout can tick what each person agreed to the current wording.
      const [policies, noticeVersions] = await Promise.all([currentCheckoutPolicies(db(), live()), loadNotices(db()).then(noticeVersionMap)]);
      const byId = new Map(members.map((member) => [member.id, member]));
      res.json({ email: invite.email, renewalYear: invite.renewalYear, clubYearChoice: choice, billingMode: basket.billingMode,
        items: basket.items.map((item) => ({ ...item, clubYearChoice: choice, ...(previous.has(item.lineId) ? { previousPrice: previous.get(item.lineId) } : {}) })),
        people: basket.people.map(({ membershipId, ...person }) => ({ ...person, junior: (ageOn(person.dob, now) ?? 18) < 18,
          prefill: consentPrefill(byId.get(membershipId), policies, noticeVersions) })) });
    } catch (error) {
      console.error('Could not load a renewal link:', error.message);
      res.status(500).json({ error: 'Could not load this renewal link.' });
    }
  });
};
