import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { rateLimit } from './rateLimit.js';
import { membershipActivity } from '../utils/membership.js';
import { memberIsJunior } from '../utils/households.js';
import { CODE_TTL_MS, createSessionToken, isCodeEmail, maskedRecoveryEmail, normaliseCodeEmail, sha256 } from '../utils/emailCodes.js';
import { validateDetailsUpdate, validateEmergencyContact, contactReviewComplete, importedIdentityNeedsStaff, changedFields, managedByJustgo } from '../utils/myDetails.js';
import { buildLinkedReceipt } from '../utils/receipt.js';
import { clubYearDates, clubYearOf } from '../utils/clubYear.js';
import { activeSubscriptionItems, continuationLabel, itemPrice } from '../utils/subscriptions.js';
import { resolveOrderPeople } from './orderPeople.js';
import { loadCheckoutConsent } from './policies.js';
import { loadNotices } from './notices.js';
import { checkNoticeAgreement, noticeVersionMap } from '../utils/notices.js';
import { consentPrefill, noticeVersionEntries, photoConsentRecord, photoHistoryAdditions, wordingMatches } from '../utils/consents.js';
import { cancellationRequestEmail } from '../utils/subscriptionCancellationEmails.js';
import { isSexOption } from '../utils/sex.js';
import { isValidPersonName, normaliseName } from '../utils/personalDetails.js';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9_-]+$/;

export const recoveryIdentity = (body = {}) => {
  const firstName = normaliseName(body.firstName);
  const lastName = normaliseName(body.lastName);
  const dob = typeof body.dob === 'string' ? body.dob.trim() : '';
  const number = typeof body.number === 'string' ? body.number.trim().toUpperCase() : '';
  const email = normaliseCodeEmail(body.email);
  if (!isValidPersonName(firstName) || !isValidPersonName(lastName) || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  if (number.length > 40) return null;
  if (number && !/^(?:M\d{4,}|(?:FCC-)?\d{1,8})$/.test(number)) return null;
  if (email && !isCodeEmail(email)) return null;
  if (!number && !email) return null;
  return { firstName, lastName, dob, number, email };
};

export const recoveryPersonMatches = (person, identity) => normaliseName(person.firstName).toLowerCase() === identity.firstName.toLowerCase()
  && normaliseName(person.lastName).toLowerCase() === identity.lastName.toLowerCase() && person.dob === identity.dob;

export const recoveryNumberMatches = (person, id, number) => !number || (number.startsWith('M')
  ? id.toUpperCase() === number : String(person.affiliationNumber || '') === number.replace(/^FCC-/, ''));

export const findRecoveryCandidate = async (database, identity) => {
  const memberships = database.collection('memberships');
  const households = database.collection('households');
  let candidates = [];
  if (identity.number.startsWith('M')) {
    const document = await memberships.doc(identity.number).get();
    if (document.exists) candidates = [document];
  } else if (identity.number) {
    candidates = (await memberships.where('affiliationNumber', '==', identity.number.replace(/^FCC-/, '')).limit(3).get()).docs;
    if (candidates.length > 1) return null;
  } else {
    const householdDocs = (await households.where('email', '==', identity.email).limit(11).get()).docs;
    if (householdDocs.length > 10) return null;
    for (const household of householdDocs) {
      const members = (await memberships.where('householdId', '==', household.id).limit(21).get()).docs;
      if (members.length > 20) return null;
      candidates.push(...members);
    }
  }
  candidates = candidates.filter((document) => recoveryPersonMatches(document.data(), identity)
    && recoveryNumberMatches(document.data(), document.id, identity.number));
  if (candidates.length !== 1) return null;
  const member = candidates[0];
  const householdId = member.data().householdId;
  if (!ID.test(householdId || '')) return null;
  const household = await households.doc(householdId).get();
  const email = normaliseCodeEmail(household.data()?.email);
  if (!household.exists || !isCodeEmail(email) || (!identity.number && email !== identity.email)) return null;
  return { memberId: member.id, householdId, email };
};

export const verifiedRecoveryRecord = async (database, token, person) => {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
  const session = (await database.collection('emailSessions').doc(sha256(token)).get()).data();
  if (!session || session.purpose !== 'membership-recovery' || !session.verifiedAt || session.expiresAt <= Date.now()
      || !recoveryPersonMatches(person, session.identity)) return null;
  const candidate = await findRecoveryCandidate(database, session.identity);
  if (!candidate || candidate.memberId !== session.memberId || candidate.householdId !== session.householdId || candidate.email !== session.email) return null;
  const member = await database.collection('memberships').doc(session.memberId).get();
  return member.exists ? member : null;
};

export const updateStripeCustomerEmails = async (request, subscriptions, email) => {
  const customerIds = new Set();
  for (const document of subscriptions) {
    const subscription = await request(`subscriptions/${encodeURIComponent(document.id)}`, null, 'GET');
    const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
    if (!CUSTOMER_ID.test(customerId || '')) throw new Error(`Stripe subscription ${document.id} has no valid customer.`);
    customerIds.add(customerId);
  }
  for (const customerId of customerIds) {
    await request(`customers/${encodeURIComponent(customerId)}`, [['email', email]], 'POST');
  }
  return [...customerIds];
};

/** Members verify their email with a code, then view and update their household's contact details. */
export const registerMyDetailsRoutes = (app, { db, sendEmail, emailCodes, stripeRequest, raiseAttention = async () => {}, live = () => false }) => {
  const households = () => db().collection('households');
  const householdsFor = async (email) => (await households().where('email', '==', email).limit(11).get()).docs;
  const peopleIn = async (householdId) => (await db().collection('memberships').where('householdId', '==', householdId).limit(20).get()).docs;
  // A code is only sent when the date of birth matches someone in a household that uses this email.
  emailCodes.allowPurpose('details', async (email, req) => {
    const dob = typeof req.body?.dob === 'string' ? req.body.dob : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return false;
    const candidates = await householdsFor(email);
    if (candidates.length > 10) return false;
    const matches = [];
    for (const household of candidates) {
      if ((await peopleIn(household.id)).some((person) => person.data().dob === dob)) matches.push(household.id);
    }
    return matches.length === 1 ? { householdId: matches[0] } : false;
  }, 'The email address and/or date of birth do not match a membership or purchase record. Use the email you joined or bought with, and your date of birth or the attendee’s (for example your child’s).');

  app.post('/api/membership-recovery', rateLimit(5, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Membership recovery is unavailable.' });
      const identity = recoveryIdentity(req.body);
      if (!identity) return res.status(400).json({ error: 'Enter the name, date of birth and membership number or email.' });
      res.set('Cache-Control', 'no-store');
      const candidate = await findRecoveryCandidate(db(), identity);
      if (!candidate) return res.json({ found: false });
      const token = createSessionToken();
      const sent = await emailCodes.sendCode('membership-recovery', candidate.email);
      if (!sent) return res.status(429).json({ error: 'A code could not be sent. Try again later or request help.' });
      const expiresAt = Date.now() + CODE_TTL_MS;
      await db().collection('emailSessions').doc(sha256(token)).set({ purpose: 'membership-recovery', ...candidate, identity,
        expiresAt, ttlAt: Timestamp.fromMillis(expiresAt) });
      return res.json({ found: true, hint: maskedRecoveryEmail(candidate.email), token });
    } catch (error) {
      console.error('Membership recovery could not start:', error.message);
      return res.status(500).json({ error: 'Membership recovery is unavailable. Please try again.' });
    }
  });

  app.post('/api/membership-recovery/verify', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Membership recovery is unavailable.' });
      const token = typeof req.body?.token === 'string' ? req.body.token : '';
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      if (!/^[a-f0-9]{64}$/.test(token) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'Enter the six-digit code.' });
      res.set('Cache-Control', 'no-store');
      const reference = db().collection('emailSessions').doc(sha256(token));
      const session = (await reference.get()).data();
      if (!session || session.purpose !== 'membership-recovery' || session.verifiedAt || session.expiresAt <= Date.now()) {
        return res.status(400).json({ error: 'That request has expired. Start again.' });
      }
      const candidate = await findRecoveryCandidate(db(), session.identity);
      if (!candidate || candidate.memberId !== session.memberId || candidate.householdId !== session.householdId || candidate.email !== session.email) {
        await reference.delete();
        return res.status(409).json({ error: 'The membership details changed. Start again or request help.' });
      }
      if (!await emailCodes.consumeCode('membership-recovery', session.email, code)) return res.status(400).json({ error: 'That code is wrong or has expired.' });
      const verifiedAt = Date.now();
      const expiresAt = verifiedAt + 30 * 60 * 1000;
      await reference.update({ verifiedAt, expiresAt, ttlAt: Timestamp.fromMillis(expiresAt) });
      return res.json({ success: true, email: session.email, recoveryToken: token });
    } catch (error) {
      console.error('Membership recovery verification failed:', error.message);
      return res.status(500).json({ error: 'Could not verify the code. Please try again.' });
    }
  });

  app.post('/api/membership-recovery/help', rateLimit(3, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Membership help is unavailable.' });
      const contactEmail = normaliseCodeEmail(req.body?.contactEmail);
      const firstName = normaliseName(req.body?.firstName);
      const lastName = normaliseName(req.body?.lastName);
      const number = typeof req.body?.number === 'string' ? req.body.number.trim().toUpperCase() : '';
      if (!isValidPersonName(firstName) || !isValidPersonName(lastName) || !isCodeEmail(contactEmail)
          || number.length > 40 || (number && !/^(?:M\d{4,}|(?:FCC-)?\d{1,8})$/.test(number))) {
        return res.status(400).json({ error: 'Enter the name, a valid contact email and, if known, a valid membership number.' });
      }
      const identity = recoveryIdentity({ ...req.body, email: contactEmail });
      const candidate = identity ? await findRecoveryCandidate(db(), identity) : null;
      await raiseAttention('membership-recovery', createSessionToken().slice(0, 32), {
        detail: `Unverified request from ${firstName} ${lastName}${number ? `, membership number ${number}` : ''}. Contact the person and verify their identity before changing or linking records.`,
        email: contactEmail,
        data: candidate ? { memberId: candidate.memberId } : {}
      });
      res.set('Cache-Control', 'no-store');
      return res.json({ success: true });
    } catch (error) {
      console.error('Membership recovery help request failed:', error.message);
      return res.status(500).json({ error: 'Could not request help. Please try again.' });
    }
  });
  /** Paid orders with this email since renewals opened for the current club year, as the same limited receipt the emailed link shows. */
  const purchasesFor = async (email, memberIds) => {
    const start = clubYearDates(clubYearOf() - 1).renewalOpens;
    const orders = (await db().collection('orders').where('email', '==', email).limit(100).get()).docs
      .filter((order) => order.data().status === 'paid' && order.data().createdAt?.toDate?.() >= start
        && order.data().people?.length && order.data().people.every((person) => memberIds.has(person.membershipId)))
      .sort((a, b) => b.data().createdAt.toMillis() - a.data().createdAt.toMillis());
    const resolved = await resolveOrderPeople(db(), orders.map((order) => order.data()));
    return orders.map((order, index) => ({ ...buildLinkedReceipt(order.id, resolved[index]), createdAt: order.data().createdAt.toDate() }));
  };
  /**
   * Active subscription payments (monthly or yearly) this email pays for, and any that pay for people in its households.
   * Another payer's email is not shown; the member can still ask the club to stop items they receive.
   */
  const monthlyPaymentsFor = async (email, householdDocs) => {
    const memberIds = new Set((await Promise.all(householdDocs.map((household) => peopleIn(household.id)))).flat().map((person) => person.id));
    const subscriptions = db().collection('subscriptions');
    const found = new Map((await subscriptions.where('email', '==', email).limit(30).get()).docs.map((document) => [document.id, document]));
    for (const ids of [...memberIds].reduce((chunks, id, index) => { if (index % 30 === 0) chunks.push([]); chunks.at(-1).push(id); return chunks; }, [])) {
      (await subscriptions.where('membershipIds', 'array-contains-any', ids).limit(30).get()).docs.forEach((document) => found.set(document.id, document));
    }
    return [...found.values()].filter((document) => document.data().status === 'active').map((document) => {
      const data = document.data();
      const pays = data.email === email;
      const items = activeSubscriptionItems(data).filter((item) => item.membershipIds?.length && item.membershipIds.every((id) => memberIds.has(id)));
      const requested = new Set((data.cancelRequests || []).flatMap((request) => request.lineKeys || []));
      return { subscriptionId: document.id, paidByYou: pays, continuation: pays ? continuationLabel(data) : '',
        items: items.map((item) => ({ key: `${item.orderRef || data.orderRef || ''}/${item.lineId}`, name: item.name || '', names: item.names || [],
          price: itemPrice(item), clubYear: item.clubYear || data.clubYear || null })).map((item) => ({ ...item, cancelRequested: requested.has(item.key) })) };
    }).filter((subscription) => subscription.items.length);
  };
  const describe = async (household) => {
    const [people, consent, notices] = await Promise.all([peopleIn(household.id), loadCheckoutConsent(db(), live()), loadNotices(db())]);
    const noticeVersions = noticeVersionMap(notices);
    const data = household.data();
    return {
      id: household.id, contactName: data.contactName || '', contactRelationship: data.contactRelationship || '', email: data.email || '',
      phone: data.phone || '', address: data.address || '', postcode: data.postcode || '', emergencyContact: data.emergencyContact || null,
      justgo: people.some((person) => managedByJustgo(person.data())),
      canEditContacts: people.every((person) => !managedByJustgo(person.data()) || person.data().importReview?.contactUnconfirmed === true),
      people: people.map((person) => {
        const member = person.data();
        const photo = member.consents?.photoVideo?.accepted;
        const prefill = consentPrefill(member, consent.policies, noticeVersions);
        const photoCurrent = typeof photo === 'boolean' && member.consents?.photoVideo?.version === consent.policies.photoVideo.version;
        const needsIdentityReview = importedIdentityNeedsStaff(member);
        return { memberId: person.id, firstName: member.firstName || '', lastName: member.lastName || '', dob: member.dob || '',
          junior: memberIsJunior(member), swimming: member.swimming || '', sex: isSexOption(member.sex) ? member.sex : '',
          photoConsent: typeof photo === 'boolean' ? photo : null, needsContactReview: member.importReview?.contactUnconfirmed === true,
          needsIdentityReview, needsConsents: !needsIdentityReview && (!prefill.disclaimer || !prefill.notices || !photoCurrent),
          emergencyContact: member.emergencyContact || (memberIsJunior(member) ? { name: data.contactName || '', relationship: data.contactRelationship || '', phone: data.phone || '' } : data.emergencyContact || null),
          membership: needsIdentityReview ? 'Needs staff review' : member.contactOnly ? 'Not a member' : membershipActivity(member) === 'active' ? 'Active member' : 'Membership not active' };
      })
    };
  };
  /** The household, if the verified email is its contact address and it may be edited here. */
  const scopedHousehold = async (session) => {
    if (!ID.test(session.householdId || '')) return null;
    const household = await households().doc(session.householdId).get();
    return household.exists && household.data().email === session.email ? household : null;
  };
  const ownedHousehold = async (req, res, session, { allowImportedContactReview = false } = {}) => {
    if (!ID.test(req.params.householdId) || req.params.householdId !== session.householdId) { res.status(404).json({ error: 'Household not found.' }); return null; }
    const reference = households().doc(req.params.householdId);
    const household = await reference.get();
    if (!household.exists || household.data().email !== session.email) { res.status(404).json({ error: 'Household not found.' }); return null; }
    if ((await peopleIn(household.id)).some((person) => managedByJustgo(person.data())
      && !(allowImportedContactReview && person.data().importReview?.contactUnconfirmed === true))) {
      res.status(409).json({ error: 'Your membership is managed in JustGo. Please update your details in JustGo.' });
      return null;
    }
    return { reference, household };
  };
  const resolveContactReview = async (session, memberId) => db().runTransaction(async (transaction) => {
    const householdReference = households().doc(session.householdId);
    const memberReference = db().collection('memberships').doc(memberId);
    const [household, member] = await transaction.getAll(householdReference, memberReference);
    if (!household.exists || household.data().email !== session.email || !member.exists || member.data().householdId !== household.id
      || !contactReviewComplete(member.data(), household.data())) return;
    const review = member.data().importReview;
    const attentionReference = ID.test(review.attentionId || '') ? db().collection('attention').doc(review.attentionId) : null;
    const attention = attentionReference ? await transaction.get(attentionReference) : null;
    const at = Timestamp.now();
    transaction.update(memberReference, { 'importReview.contactUnconfirmed': false, 'importReview.sourceEmergencyPhone': FieldValue.delete(),
      'importReview.sourceBuyerPhone': FieldValue.delete(), updatedAt: at });
    if (attention?.exists && attention.data().open && attention.data().kind === 'membership-import' && attention.data().data?.memberId === memberId
      && !review.identityUnconfirmed && !review.dateOfBirthUnconfirmed && !review.emailUnconfirmed && !review.guardianUnconfirmed) {
      transaction.update(attentionReference, { open: false, resolvedAt: at, resolvedBy: 'member', resolutionNote: 'Contact details updated by the member.' });
    }
  });

  app.get('/api/my-details', rateLimit(30, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Member details are not available right now.' });
      const session = await emailCodes.requireEmailSession(req, res, 'details');
      if (!session) return;
      res.set('Cache-Control', 'no-store');
      const household = await scopedHousehold(session);
      if (!household) return res.status(401).json({ error: 'Your code session has ended. Request a new email code.', sessionExpired: true });
      const householdDocs = [household];
      const memberIds = new Set((await peopleIn(household.id)).map((person) => person.id));
      res.json({ email: session.email, expiresAt: session.expiresAt, households: await Promise.all(householdDocs.map(describe)),
        purchases: await purchasesFor(session.email, memberIds), monthlyPayments: await monthlyPaymentsFor(session.email, householdDocs) });
    } catch (error) {
      console.error('Could not load member details:', error.message);
      res.status(500).json({ error: 'Could not load your details.' });
    }
  });

  app.put('/api/my-details/:householdId/consents/:memberId', rateLimit(20, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Member details are not available right now.' });
      const session = await emailCodes.requireEmailSession(req, res, 'details');
      if (!session) return;
      if (!ID.test(req.params.memberId || '') || req.params.householdId !== session.householdId) return res.status(404).json({ error: 'Person not found.' });
      if (req.body?.disclaimerAccepted !== true || req.body?.noticesAccepted !== true || typeof req.body?.photoConsent !== 'boolean') {
        return res.status(400).json({ error: 'Accept the disclaimer and notices, and choose a photo consent answer.' });
      }
      const consent = await loadCheckoutConsent(db(), live());
      if (Object.values(consent.policies).some((policy) => !(typeof policy.version === 'string' && policy.version)
        && !(Number.isInteger(policy.version) && policy.version > 0))) {
        return res.status(503).json({ error: 'Consent wording is not available yet. Please try again later.' });
      }
      if (!wordingMatches(req.body.wording, consent.wording)) return res.status(409).json({ code: 'wording_changed', error: 'The consent wording has changed. Reload the page and try again.' });
      const notices = checkNoticeAgreement(await loadNotices(db()), req.body.noticeVersions);
      if (notices.error) return res.status(409).json({ code: notices.code, error: notices.error });
      const householdReference = households().doc(req.params.householdId);
      const memberReference = db().collection('memberships').doc(req.params.memberId);
      const at = Timestamp.now();
      const saved = await db().runTransaction(async (transaction) => {
        const [household, member] = await transaction.getAll(householdReference, memberReference);
        if (!household.exists || household.data().email !== session.email || !member.exists || member.data().householdId !== household.id || importedIdentityNeedsStaff(member.data())) return false;
        const by = memberIsJunior(member.data()) ? 'guardian' : 'household-contact';
        const photo = photoConsentRecord({ policy: consent.policies.photoVideo, accepted: req.body.photoConsent, at, by,
          source: 'my-details', notices: notices.versions });
        const history = photoHistoryAdditions(member.data().consents, photo);
        transaction.update(memberReference, { 'consents.disclaimer': { ...consent.policies.disclaimer, acceptedAt: at, by },
          'consents.notices': { versions: notices.versions, by }, 'consents.photoVideo': photo,
          ...(history.length ? { 'consents.photoVideoHistory': FieldValue.arrayUnion(...history) } : {}), updatedAt: at });
        transaction.set(db().collection('selfServiceChanges').doc(), { householdId: household.id, memberId: member.id, fields: ['consents'], at });
        return true;
      });
      if (!saved) return res.status(404).json({ error: 'Person not found in this household.' });
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, household: await describe(await householdReference.get()) });
    } catch (error) {
      console.error('Could not save member consents:', error.message);
      res.status(500).json({ error: 'Could not save your consent answers.' });
    }
  });

  // Members ask the club to stop subscription payments; staff make the change, so nothing is cancelled by mistake.
  app.post('/api/my-details/monthly/:subscriptionId/cancel-request', rateLimit(5, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Member details are not available right now.' });
      const session = await emailCodes.requireEmailSession(req, res, 'details');
      if (!session) return;
      const household = await scopedHousehold(session);
      if (!household) return res.status(401).json({ error: 'Your code session has ended. Request a new email code.', sessionExpired: true });
      const subscription = (await monthlyPaymentsFor(session.email, [household]))
        .find((candidate) => candidate.subscriptionId === req.params.subscriptionId);
      if (!subscription) return res.status(404).json({ error: 'Those subscription payments were not found.' });
      const keys = Array.isArray(req.body?.itemKeys) ? req.body.itemKeys.filter((key) => typeof key === 'string').slice(0, 20) : [];
      const items = subscription.items.filter((item) => keys.includes(item.key) && !item.cancelRequested);
      if (!items.length) return res.status(400).json({ error: 'Choose what you would like to stop.' });
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
      const at = Timestamp.now();
      await db().collection('subscriptions').doc(subscription.subscriptionId).update({
        cancelRequests: FieldValue.arrayUnion({ at, by: session.email, lineKeys: items.map((item) => item.key), reason }) });
      const summary = items.map((item) => `${item.name}${item.names.length ? ` for ${item.names.join(', ')}` : ''} (${item.price})`);
      await raiseAttention('cancel-request', `${subscription.subscriptionId}-${at.toMillis()}`, { subscriptionId: subscription.subscriptionId, email: session.email,
        data: { itemKeys: items.map((item) => item.key) },
        detail: `${session.email} asked to stop: ${summary.join('; ')}.${subscription.paidByYou ? '' : ' They receive these items but someone else pays.'}${reason ? ` Reason: ${reason}` : ''} Cancel them under the member's Monthly payments, then resolve this with a note.` });
      await sendEmail({ to: session.email, subject: 'We have your request to stop subscription payments',
        ...cancellationRequestEmail(summary), record: { kind: 'cancel-request', subscriptionId: subscription.subscriptionId } })
        .catch((error) => console.error('Could not confirm the cancellation request by email:', error.message));
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, message: 'Your request has been sent to the club. We will email you when the payments are stopped.' });
    } catch (error) {
      console.error('Could not record the cancellation request:', error.message);
      res.status(500).json({ error: 'Could not send your request. Please email secretary@forthcanoeclub.co.uk.' });
    }
  });

  /**
   * Gives or withdraws photo and video consent for someone in the household. The club holds this answer, not JustGo, so
   * JustGo-managed households can change it too. Withdrawing always works; giving consent must be to the current wording.
   */
  app.put('/api/my-details/:householdId/photo-consent/:memberId', rateLimit(20, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Member details are not available right now.' });
      const session = await emailCodes.requireEmailSession(req, res, 'details');
      if (!session) return;
      if (!ID.test(req.params.householdId) || !ID.test(req.params.memberId)) return res.status(400).json({ error: 'Choose a person.' });
      if (req.params.householdId !== session.householdId) return res.status(404).json({ error: 'Household not found.' });
      if (typeof req.body?.accepted !== 'boolean') return res.status(400).json({ error: 'Choose whether to give photo and video consent.' });
      const { accepted } = req.body;
      const consent = await loadCheckoutConsent(db(), live());
      if (accepted && !wordingMatches(req.body.wording, consent.wording)) {
        return res.status(409).json({ code: 'wording_changed', error: 'The photo consent wording has changed since this page loaded. Reload the page and try again.' });
      }
      const household = await households().doc(req.params.householdId).get();
      if (!household.exists || household.data().email !== session.email) return res.status(404).json({ error: 'Household not found.' });
      const { policies } = consent;
      const noticeVersions = noticeVersionMap(await loadNotices(db()));
      const reference = db().collection('memberships').doc(req.params.memberId);
      const at = Timestamp.now();
      const changed = await db().runTransaction(async (transaction) => {
        const member = await transaction.get(reference);
        if (!member.exists || member.data().householdId !== household.id || importedIdentityNeedsStaff(member.data())) return null;
        const record = photoConsentRecord({ policy: policies.photoVideo, accepted, at, by: memberIsJunior(member.data()) ? 'guardian' : 'household-contact',
          source: 'my-details', notices: noticeVersionEntries(noticeVersions) });
        const additions = photoHistoryAdditions(member.data().consents, record);
        if (!additions.length) return false;
        transaction.update(reference, { 'consents.photoVideo': record, 'consents.photoVideoHistory': FieldValue.arrayUnion(...additions), updatedAt: at });
        transaction.set(db().collection('selfServiceChanges').doc(), { householdId: household.id, memberId: member.id, fields: ['photoConsent'], at });
        return true;
      });
      if (changed === null) return res.status(404).json({ error: 'Person not found in this household.' });
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, changed, household: await describe(await households().doc(household.id).get()) });
    } catch (error) {
      console.error('Could not update photo consent:', error.message);
      res.status(500).json({ error: 'Could not save your photo consent choice. Please try again.' });
    }
  });

  app.put('/api/my-details/:householdId/emergency-contact/:memberId', rateLimit(20, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Member details are not available right now.' });
      const session = await emailCodes.requireEmailSession(req, res, 'details');
      if (!session) return;
      if (!ID.test(req.params.memberId || '') || req.params.householdId !== session.householdId) return res.status(404).json({ error: 'Person not found.' });
      const owned = await ownedHousehold(req, res, session, { allowImportedContactReview: true });
      if (!owned) return;
      const contact = validateEmergencyContact(req.body);
      if (contact.error) return res.status(400).json({ error: contact.error });
      const reference = db().collection('memberships').doc(req.params.memberId);
      const at = Timestamp.now();
      const changed = await db().runTransaction(async (transaction) => {
        const [household, member] = await transaction.getAll(owned.reference, reference);
        if (!household.exists || household.data().email !== session.email || !member.exists || member.data().householdId !== household.id || importedIdentityNeedsStaff(member.data())) return null;
        if (JSON.stringify(member.data().emergencyContact || null) === JSON.stringify(contact.value)) return false;
        transaction.update(reference, { emergencyContact: contact.value, updatedAt: at });
        transaction.set(db().collection('selfServiceChanges').doc(), { householdId: household.id, memberId: member.id, fields: ['emergencyContact'], at });
        return true;
      });
      if (changed === null) return res.status(404).json({ error: 'Person not found.' });
      await resolveContactReview(session, req.params.memberId).catch((error) => console.error('Could not complete contact review:', error.message));
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, changed, household: await describe(await owned.reference.get()) });
    } catch (error) {
      console.error('Could not update emergency contact:', error.message);
      res.status(500).json({ error: 'Could not save the emergency contact.' });
    }
  });

  app.put('/api/my-details/:householdId/sex/:memberId', rateLimit(20, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Member details are not available right now.' });
      const session = await emailCodes.requireEmailSession(req, res, 'details');
      if (!session) return;
      if (!ID.test(req.params.householdId) || !ID.test(req.params.memberId)) return res.status(400).json({ error: 'Choose a person.' });
      if (req.params.householdId !== session.householdId) return res.status(404).json({ error: 'Household not found.' });
      if (typeof req.body?.sex !== 'string' || (req.body.sex !== '' && !isSexOption(req.body.sex))) {
        return res.status(400).json({ error: 'Choose one of the listed Sex options or leave it blank.' });
      }

      const householdReference = households().doc(req.params.householdId);
      const memberReference = db().collection('memberships').doc(req.params.memberId);
      const at = Timestamp.now();
      const changed = await db().runTransaction(async (transaction) => {
        const [household, member] = await transaction.getAll(householdReference, memberReference);
        if (!household.exists || household.data().email !== session.email) return null;
        if (!member.exists || member.data().householdId !== household.id || importedIdentityNeedsStaff(member.data())) return null;
        if ((member.data().sex || '') === req.body.sex) return false;
        transaction.update(memberReference, {
          sex: req.body.sex ? req.body.sex : FieldValue.delete(),
          updatedAt: at
        });
        transaction.set(db().collection('selfServiceChanges').doc(), {
          householdId: household.id, memberId: member.id, fields: ['sex'], at
        });
        return true;
      });
      if (changed === null) return res.status(404).json({ error: 'Person not found in this household.' });
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, changed, household: await describe(await householdReference.get()) });
    } catch (error) {
      console.error('Could not update member Sex:', error.message);
      res.status(500).json({ error: 'Could not save your Sex answer. Please try again.' });
    }
  });

  app.patch('/api/my-details/:householdId', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Member details are not available right now.' });
      const session = await emailCodes.requireEmailSession(req, res, 'details');
      if (!session) return;
      const owned = await ownedHousehold(req, res, session, { allowImportedContactReview: true });
      if (!owned) return;
      const { error, value } = validateDetailsUpdate(req.body, owned.household.data());
      if (error) return res.status(400).json({ error });
      const fields = changedFields(owned.household.data(), value);
      if (fields.length) {
        await owned.reference.update({ ...value, updatedAt: Timestamp.now(), updatedBy: 'self-service' });
        await db().collection('selfServiceChanges').add({ householdId: owned.household.id, fields, at: Timestamp.now() });
      }
      await Promise.all((await peopleIn(owned.household.id)).map((person) => resolveContactReview(session, person.id)
        .catch((error) => console.error('Could not complete contact review:', error.message))));
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, changed: fields, household: await describe(await owned.reference.get()) });
    } catch (error) {
      console.error('Could not update member details:', error.message);
      res.status(500).json({ error: 'Could not save your details.' });
    }
  });

  app.post('/api/my-details/:householdId/email', rateLimit(5, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Member details are not available right now.' });
      const session = await emailCodes.requireEmailSession(req, res, 'details');
      if (!session) return;
      const owned = await ownedHousehold(req, res, session);
      if (!owned) return;
      const newEmail = normaliseCodeEmail(req.body?.newEmail);
      if (!isCodeEmail(newEmail) || newEmail === session.email) return res.status(400).json({ error: 'Enter a different, valid email address.' });
      const sent = await emailCodes.sendCode('email-change', newEmail, { householdId: owned.household.id, fromEmail: session.email });
      if (!sent) return res.status(429).json({ error: 'A code was sent to that address recently. Wait a minute and try again.' });
      res.json({ success: true, message: `We have sent a 6-digit code to ${newEmail}. Enter it to confirm the change.` });
    } catch (error) {
      console.error('Could not start email change:', error.message);
      res.status(500).json({ error: 'Could not send the confirmation code.' });
    }
  });

  app.post('/api/my-details/:householdId/email/confirm', rateLimit(10, 60 * 1000), async (req, res) => {
    try {
      if (!db()) return res.status(503).json({ error: 'Member details are not available right now.' });
      const session = await emailCodes.requireEmailSession(req, res, 'details');
      if (!session) return;
      const owned = await ownedHousehold(req, res, session);
      if (!owned) return;
      const newEmail = normaliseCodeEmail(req.body?.newEmail);
      const record = isCodeEmail(newEmail) ? await emailCodes.consumeCode('email-change', newEmail, String(req.body?.code || '').trim()) : null;
      if (!record || record.householdId !== owned.household.id || record.fromEmail !== session.email) {
        return res.status(400).json({ error: 'That code is wrong or has expired. Request a new code if needed.' });
      }
      const people = await peopleIn(owned.household.id);
      const memberIds = new Set(people.map((person) => person.id));
      const activePayerSubscriptions = (await db().collection('subscriptions').where('email', '==', session.email).limit(100).get()).docs
        .filter((document) => document.data().status === 'active');
      if (activePayerSubscriptions.length && (await householdsFor(session.email)).some((household) => household.id !== owned.household.id)) {
        return res.status(409).json({ error: 'This email is shared with another household and has active payments. Please contact the club to change it.' });
      }
      const payerSubscriptions = activePayerSubscriptions.filter((document) => (document.data().membershipIds || []).some((id) => memberIds.has(id)));
      if (payerSubscriptions.some((document) => document.data().membershipIds.some((id) => !memberIds.has(id)))) {
        return res.status(409).json({ error: 'A subscription also covers another household. Please contact the club to change this email.' });
      }
      if (payerSubscriptions.length) {
        try {
          if (!stripeRequest) throw new Error('Stripe is not configured.');
          await updateStripeCustomerEmails(stripeRequest, payerSubscriptions, newEmail);
        } catch (stripeError) {
          await raiseAttention('stripe-email-update', `${owned.household.id}-${Date.now()}`, { email: session.email,
            detail: `Stripe could not change the billing email from ${session.email} to ${newEmail}: ${stripeError.message}. Confirm the Stripe customer email, then resolve this item.` })
            .catch((attentionError) => console.error('Could not flag the Stripe email-change failure:', attentionError.message));
          throw Object.assign(new Error(`Could not update the Stripe customer email: ${stripeError.message}`),
            { publicMessage: 'Could not update the billing email. Request a new code and try again, or contact the club.' });
        }
      }
      // Keep the club record and its active billing mirrors consistent after Stripe accepts the new email.
      const at = Timestamp.now();
      const batch = db().batch();
      batch.update(owned.reference, { email: newEmail, updatedAt: at, updatedBy: 'self-service' });
      people.filter((person) => person.data().email === session.email).forEach((person) => batch.update(person.ref, { email: newEmail }));
      payerSubscriptions.forEach((document) => batch.update(document.ref, { email: newEmail, updatedAt: at }));
      batch.set(db().collection('selfServiceChanges').doc(), { householdId: owned.household.id, fields: ['email'], at });
      await batch.commit();
      await sendEmail({ to: session.email, subject: 'Your Forth Canoe Club contact email has changed',
        body: `The contact email for your Forth Canoe Club membership has been changed to ${newEmail}.\n\nIf you did not make this change, contact secretary@forthcanoeclub.co.uk straight away.`,
        record: { kind: 'email-changed', householdId: owned.household.id } }).catch((error) => console.error('Could not send email-change notice:', error.message));
      res.json({ success: true, email: newEmail, message: 'Your contact email has been changed. Sign in again with the new address to make further changes.' });
    } catch (error) {
      console.error('Could not confirm email change:', error.message);
      res.status(500).json({ error: error.publicMessage || 'Could not change your email address.' });
    }
  });
};
