import { clubYearStart, renewalConfirmationOpen } from './membership.js';
import { clubYearOf } from './clubYear.js';
import { renewalLinkExpiresAt } from './renewals.js';
import { itemLabel } from './inventory.js';
import { memberIsJunior } from './households.js';
import { checkLabel, checksManagedByJustgo, justgoCheckLabel } from './safeguarding.js';
import { volunteerProfileLabels } from './volunteering.js';
import { hasKeyAccess } from './keyAccess.js';
import { orderLineId } from './itemActions.js';
import { eventSessions } from './catalogue.js';
import { creditMethodLabel } from './credits.js';

export const reportDate = (value) => {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (typeof value === 'string') {
    const british = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (british) {
      const [, day, month, year] = british;
      const parsed = new Date(`${year}-${month}-${day}T23:59:59.999Z`);
      if (parsed.getUTCDate() !== Number(day) || parsed.getUTCMonth() + 1 !== Number(month)) return null;
      return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
    }
    if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return null;
    const parsed = new Date(value.length === 10 ? `${value}T23:59:59.999Z` : value);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
  }
  return null;
};

const statusDate = (value) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value.toDate === 'function') return value.toDate();
  if (value instanceof Date) return value;
  if (typeof value === 'number') return new Date(value);
  const iso = reportDate(value);
  return iso ? new Date(iso) : null;
};

export const MEMBERSHIP_STATUSES = ['Active', 'Active (lifetime)', 'Active (no expiry)', 'Awaiting renewal', 'Pending', 'Unavailable', 'Expired', 'Suspended', 'No FCC membership', 'Revoked', 'No'];

const CONTROLLED_DETAIL_FIELDS = new Set(['items', 'people', 'history', 'keyAccess', 'keyAccessReason', 'lifetime', 'justgoImport', 'externalMembershipRenewal']);
export const reportDetailEntries = (record) => Object.entries(record || {}).filter(([key]) => !CONTROLLED_DETAIL_FIELDS.has(key));

/**
 * The one membership status shown to admins, on event rosters and at check-ins. Active stays Active even after a renewal
 * email is sent. Once cover ends, a member whose renewal link is still live is Awaiting renewal, then Expired when the
 * link expires. JustGo members the sync has not confirmed this club year are Pending if never synced, Awaiting renewal
 * during the confirmation window, then Expired if the sync is running, or Unavailable if it has stopped (`justgoSync`
 * comes from `justgoSyncHealth`), because then we cannot tell. Imported non-active statuses are shown as recorded.
 */
export const membershipStatus = (fields, now = new Date(), justgoSync = { healthy: false }) => {
  if (!fields || fields.contactOnly) return 'No';
  const accessEnds = statusDate(fields.membershipAccessEndsAt);
  if (accessEnds && accessEnds <= now) return 'Revoked';
  const recorded = String(fields.status || '');
  if (recorded && !/^(active|expired)$/i.test(recorded)) return recorded;
  if (fields.lifetimeMembership && /^active$/i.test(recorded)) return 'Active (lifetime)';
  const expiry = statusDate(fields.validUntil || fields.expiry);
  if (!recorded && !expiry) return 'No';
  const managedByJustgo = fields.renewalMethod === 'justgo' || (fields.renewalMethod !== 'website' && fields.justgoSyncStatus === 'synced');
  const lastSync = statusDate(fields.lastJustgoSync);
  if (managedByJustgo && !(lastSync >= clubYearStart(now))) {
    if (!lastSync) return 'Pending';
    if (renewalConfirmationOpen(now)) return 'Awaiting renewal';
    if (!justgoSync?.healthy) return 'Unavailable';
    if (!expiry || expiry > now) return 'Expired';
  }
  if (!/^expired$/i.test(recorded) && (!expiry || expiry > now)) return expiry ? 'Active' : 'Active (no expiry)';
  const clubYear = clubYearOf(now);
  const linkLive = (fields.renewalInviteSentFor || []).map(Number).includes(clubYear) && now < renewalLinkExpiresAt(clubYear);
  return linkLive ? 'Awaiting renewal' : 'Expired';
};

// Anything that may have recurring Stripe billing: older single subscriptions, monthly items and members' payments.
export const subscriptionWarning = (fields) => Boolean(fields.stripeSubscriptionId || fields.stripeSubscriptionIds?.length
  || fields.stripeMembershipSubscriptionId || fields.subscriptionIds?.length || fields.subscriptionPlan
  || (fields.items || []).some((item) => item.type === 'subscription' || item.monthly || item.yearly));

// `member` is the person's current membership record: existing members only confirm a few details at checkout,
// so the rest (contact, emergency, medical) is read from their record.
export const personReport = (person, items, member = {}) => {
  const household = member.household || {};
  const junior = person.junior === true || Boolean(member.emergencyNote) || memberIsJunior(member);
  const guardian = person.guardian || {};
  const emergency = person.emergencyContact || {};
  const memberEmergency = member.emergencyContact || {};
  const contact = (own, guardianValue, fromRecord, householdValue) => householdValue || (junior ? guardianValue : own) || fromRecord || '';
  const householdEmergency = household.emergencyContact || {};
  const juniorEmergency = [household.contactName, household.contactRelationship, household.phone].filter(Boolean).join(', ');
  const photoConsent = member.consents?.photoVideo?.accepted;
  return {
    name: `${person.firstName || ''} ${person.lastName || ''}`.trim(), dob: person.dob || member.dob || '',
    kind: junior ? 'Under 18' : 'Adult', returningMember: person.returning === true,
    items: (person.lineIds || []).map((lineId) => items.find((item) => item.lineId === lineId)).filter(Boolean).map(itemLabel),
    email: contact(person.email, guardian.email, member.email, household.email), phone: contact(person.phone, guardian.phone, member.phone, household.phone),
    address: [contact(person.address, guardian.address, member.address, household.address), contact(person.postcode, guardian.postcode, member.postcode, household.postcode)].filter(Boolean).join(', '),
    emergencyContact: person.emergencyNote || member.emergencyNote
      || (junior ? juniorEmergency : [householdEmergency.name || emergency.name || memberEmergency.name,
        householdEmergency.relationship || emergency.relationship || memberEmergency.relationship,
        householdEmergency.phone || emergency.phone || memberEmergency.phone].filter(Boolean).join(', ')),
    medical: person.medical || member.medical || '', swimming: person.swimming || member.swimming || '',
    photoConsent: typeof photoConsent === 'boolean' ? photoConsent : person.photoConsent === true || member.photoConsent === true,
    membershipId: person.membershipId || '', existingMember: person.existingMember === true,
    events: (person.lineIds || []).map((lineId) => items.find((item) => item.lineId === lineId)).filter((item) => item?.category === 'EVENTS')
      .filter((item) => !person.erased && !item.revokedAt && !item.attendeeErased)
      .map((item) => ({ name: String(item.name || item.id || ''), ...(item.eventSchedule ? { eventSchedule: item.eventSchedule } : {}) }))
  };
};

export const orderReport = (id, fields, members = new Map()) => ({
  id,
  email: fields.email || '',
  status: fields.status || 'unknown',
  total: Number.isFinite(Number(fields.totalPence)) ? Number(fields.totalPence) / 100 : 0,
  createdAt: reportDate(fields.createdAt),
  paidAt: reportDate(fields.paidAt),
  // Orders for several people hold one Stripe subscription per person (or family).
  stripeSubscriptionId: [...new Set([fields.stripeSubscriptionId, ...(Array.isArray(fields.stripeSubscriptionIds) ? fields.stripeSubscriptionIds : [])].filter(Boolean))].join(', '),
  ...(fields.subscriptionSetupNeedsStaff === true ? { monthlyPaymentSetupFailed: true } : {}),
  stripePaymentIntentId: fields.stripe?.paymentIntentId || '',
  // Credited orders were paid outside the website (or given free) and are not in Stripe's takings.
  paidVia: fields.payment ? creditMethodLabel(fields.payment.method) : fields.paymentMethod === 'free' ? 'Nothing to pay' : 'Stripe',
  ...(fields.payment ? {
    credited: true, amountReceived: (Number(fields.payment.amountPence) || 0) / 100, receivedAt: reportDate(fields.payment.receivedAt),
    paymentReference: fields.payment.reference || '', paymentNote: fields.payment.note || '', creditedBy: fields.payment.creditedBy || ''
  } : {}),
  subscriptionWarning: subscriptionWarning(fields),
  items: (Array.isArray(fields.items) ? fields.items : []).map((item, index) => ({
    lineId: orderLineId(item, index), productId: item.id || '',
    name: itemLabel(item), category: String(item.category || ''),
    type: String(item.type || ''), price: Number.isFinite(Number(item.pricePence)) ? Number(item.pricePence) / 100 : null,
    revokedAt: reportDate(item.revokedAt), revokedBy: item.revokedBy || '', revokeReason: item.revokeReason || '',
    ...(item.monthly ? { monthly: true } : {}),
    ...(item.yearly ? { yearly: true } : {}),
    ...(item.monthlyCancelledAt ? { monthlyCancelledAt: reportDate(item.monthlyCancelledAt) } : {}),
    ...(fields.itemActionPending?.lineId === orderLineId(item, index) ? { actionPending: true } : {}),
    ...(item.attendeeErased ? { attendeeErased: true } : {}),
    refunds: (item.refunds || []).map(({ amountPence, ...refund }) => ({ ...refund, amount: amountPence, at: reportDate(refund.at) })),
    ...(item.eventSchedule ? { eventSchedule: item.eventSchedule } : {})
  })),
  people: (Array.isArray(fields.people) ? fields.people : []).map((person) => personReport(person, Array.isArray(fields.items) ? fields.items : [], members.get(person.membershipId) || {}))
});


// One register for JustGo-synced and website members; legacy register rows (name, expiry) map onto the same shape.
export const JUSTGO_STATES = ['Awaiting upload', 'Submitted, awaiting sync', 'Needs staff upload', 'Added by staff, awaiting sync',
  'Suspended in JustGo', 'Not linked to FCC in JustGo', 'In JustGo (email not verified)', 'In JustGo', 'Not in JustGo'];

export const justgoHelpEmail = (record, associationLink) => {
  if (record?.justgoSync !== 'pending' || !['failed', 'review'].includes(record.uploadStatus)
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(record.email || '')) return '';
  let link;
  try {
    link = new URL(associationLink);
    if (link.protocol !== 'https:' || link.username || link.password) return '';
  } catch { return ''; }
  const subject = 'Your Forth Canoe Club JustGo account';
  const body = `Hello,\n\nWe could not complete setting up your JustGo account. If you already have a JustGo account, please use this link to connect it with Forth Canoe Club:\n\n${link.href}\n\nIf you need help, please contact the club before creating another account.\n\nForth Canoe Club`;
  return `mailto:${encodeURIComponent(record.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
};

const justgoState = (fields) => {
  const upload = fields.justgoUpload || {};
  const profile = fields.justgoProfile || {};
  if (profile.suspended === true) return 'Suspended in JustGo';
  if (fields.justgoSyncStatus === 'pending') {
    if (upload.needsStaff || upload.status === 'review' || upload.status === 'revoked') return 'Needs staff upload';
    if (upload.status === 'submitted') return 'Submitted, awaiting sync';
    if (upload.status === 'manual') return 'Added by staff, awaiting sync';
    return 'Awaiting upload';
  }
  if (profile.clubLinked === false) return 'Not linked to FCC in JustGo';
  if (fields.justgoSyncStatus === 'synced' || fields.affiliationNumber) return profile.emailVerified === false ? 'In JustGo (email not verified)' : 'In JustGo';
  return 'Not in JustGo';
};

export const membershipReport = (id, fields, now = new Date(), household = fields.household || {}, justgoSync) => {
  const upload = fields.justgoUpload || {};
  const emergency = fields.emergencyContact || {};
  const guardian = fields.guardian || {};
  const householdEmergency = household.emergencyContact || {};
  const junior = memberIsJunior(fields, now);
  const storedExpiry = reportDate(fields.validUntil || fields.expiry);
  const sandboxEnd = statusDate(fields.sandboxLastMembershipEnd);
  const accessExpiry = reportDate(fields.membershipAccessEndsAt);
  const expiry = accessExpiry && (!storedExpiry || accessExpiry < storedExpiry) ? accessExpiry : storedExpiry;
  const check = (type) => checksManagedByJustgo(fields)
    ? justgoCheckLabel(fields.checks?.[type], now)
    : checkLabel(fields.checks?.[type]?.expiresOn, now);
  return {
    id, name: `${fields.firstName || ''} ${fields.lastName || ''}`.trim() || fields.name || '', email: household.email || fields.email || '',
    keyAccess: hasKeyAccess(fields) ? 'Granted' : fields.keyAccess?.revokedAt ? 'Revoked' : 'Not granted',
    keyAccessReason: fields.keyAccess?.reason || '',
    lifetime: fields.lifetimeMembership ? { grantedAt: reportDate(fields.lifetimeMembership.grantedAt), grantedBy: fields.lifetimeMembership.grantedBy || '',
      reason: fields.lifetimeMembership.reason || '' } : null,
    externalMembershipRenewal: fields.externalMembershipRenewal ? { verifiedAt: reportDate(fields.externalMembershipRenewal.verifiedAt),
      verifiedBy: fields.externalMembershipRenewal.verifiedBy || '', reason: fields.externalMembershipRenewal.reason || '' } : null,
    affiliationNumber: fields.affiliationNumber || '', membershipNumber: fields.membershipNumber || '', tier: fields.membershipTier || '',
    includedWith: fields.membershipIncludedWith?.name || '',
    status: membershipStatus(fields, now, justgoSync),
    expiry, lastUpdated: reportDate(fields.updatedAt || fields.lastUpdated), lastJustgoSync: reportDate(fields.lastJustgoSync), source: fields.source || (fields.affiliationNumber ? 'justgo' : ''),
    justgoSync: fields.justgoSyncStatus || '', renewalMethod: fields.renewalMethod || '',
    contactOnly: fields.contactOnly === true, sandboxLastCoveredDay: sandboxEnd ? new Date(sandboxEnd.getTime() - 86400000).toISOString().slice(0, 10) : '',
    justgo: justgoState(fields),
    uploadStatus: upload.status || (fields.justgoSyncStatus === 'pending' ? 'queued' : ''),
    uploadAttempts: upload.attempts || 0, uploadFailures: upload.failures || 0, uploadError: upload.lastError || '',
    lastUploadAttempt: reportDate(upload.lastAttemptAt), justgoMemberId: fields.justgoMemberId || '',
    justgoMembership: [fields.justgoProfile?.membershipName, fields.justgoProfile?.membershipStatus].filter(Boolean).join(': '),
    justgoAccount: [fields.justgoProfile?.accountStatus, fields.justgoProfile?.suspension && `suspension ${fields.justgoProfile.suspension}`].filter(Boolean).join(', '),
    justgoClubRoles: fields.justgoProfile?.clubRoles || '', justgoReview: fields.justgoProfile?.reviewReason || '',
    firstName: fields.firstName || '', lastName: fields.lastName || '', postcode: household.postcode || fields.postcode || '',
    dob: fields.dob || '', phone: household.phone || fields.phone || '',
    justgoImport: { sex: fields.sex || '', junior, addressLine: household.address || fields.address || '',
      guardianName: junior ? household.contactName || guardian.name || '' : '', guardianEmail: junior ? household.email || guardian.email || '' : '',
      emergency: junior ? null : household.emergencyContact || fields.emergencyContact || null },
    address: [household.address || fields.address, household.postcode || fields.postcode].filter(Boolean).join(', '),
    emergencyContact: junior
      ? [household.contactName, household.contactRelationship, household.phone].filter(Boolean).join(', ')
      : [householdEmergency.name || emergency.name, householdEmergency.relationship || emergency.relationship,
        householdEmergency.phone || emergency.phone].filter(Boolean).join(', '),
    parent: [household.contactName || guardian.name, household.contactRelationship || guardian.relationship, household.phone || guardian.phone].filter(Boolean).join(', '),
    householdId: fields.householdId || '',
    medical: fields.medical || '', swimming: fields.swimming || '',
    photoConsent: fields.consents?.photoVideo?.accepted === true || fields.photoConsent === true,
    pvg: check('pvg'), safeguarding: check('safeguarding'),
    volunteer: volunteerProfileLabels(fields, now).join('; '),
    familyGroup: fields.familyGroup || '', stripeSubscriptionIds: (Array.isArray(fields.subscriptionIds) ? fields.subscriptionIds : []).join(', '), privileges: [...new Set([...(fields.entitlements || []).filter((item) => !item.endedAt).map((item) => String(item.name || item.productId || '')), ...volunteerProfileLabels(fields, now)])],
    history: (fields.purchases || []).map((entry) => ({ orderRef: entry.orderRef || '', paidAt: reportDate(entry.paidAt), items: (entry.items || []).map((item) => String(item.name || item.id || '')) }))
  };
};
export const memberReport = membershipReport;

export const eventAttendeeHeaders = ['Event', 'Schedule', 'Attendee', 'Date of birth', 'Phone', 'Email', 'Emergency contact', 'Medical', 'Swimming', 'Photo consent', 'Order ID', 'Order status', 'Paid'];

// One row per attendee per event ticket; orders without recorded people still list the ticket.
export const eventAttendeeRows = (records, scheduleLabel) => records.flatMap((record) => {
  const attendees = (record.people || []).flatMap((person) => (person.events || []).map((event) => [
    event.name, event.eventSchedule ? scheduleLabel(event.eventSchedule) : '', person.name, person.dob, person.phone, person.email,
    person.emergencyContact, person.medical, person.swimming, person.photoConsent ? 'Yes' : 'No', record.id, record.status, record.paidAt
  ]));
  return attendees.length || record.people?.length ? attendees : (record.items || []).filter((item) => !item.revokedAt && !item.attendeeErased && item.category === 'EVENTS').map((item) => [
    item.name, item.eventSchedule ? scheduleLabel(item.eventSchedule) : '', 'Attendee details not recorded', '', '', record.email, '', '', '', '', record.id, record.status, record.paidAt
  ]);
});

export const justgoUploadHeaders = ['Membership ID', 'First name', 'Last name', 'Date of birth', 'Email', 'Phone', 'Address', 'Postcode', 'Tier', 'Valid until', 'Affiliation number', 'Failed attempts', 'Last problem', 'Emergency contact', 'Parent or guardian', 'Medical'];

// The staff list: members the automatic upload could not complete, with everything needed to add them by hand.
export const justgoUploadRows = (records) => records.filter((record) => record.justgo === 'Needs staff upload').map((record) => [
  record.id, record.firstName, record.lastName, record.dob, record.email, record.phone, record.address.split(', ')[0] || '', record.postcode,
  record.tier, record.expiry, record.affiliationNumber, record.uploadFailures, record.uploadError, record.emergencyContact, record.parent, record.medical
]);

export const justgoImportHeaders = ['Firstname*', 'Lastname*', 'EmailAddress*', 'DOB*', 'Username*', 'Gender*', 'Title',
  'Address1', 'Address2', 'Town', 'County', 'PostCode', 'Country', 'Mobile Telephone', 'Home Telephone',
  'Emergency Contact First Name', 'Emergency Contact Surname', 'Emergency Contact Relationship', 'Emergency Contact Number',
  'Parent FirstName', 'Parent Surname', 'Parent EmailAddress'];

const splitImportName = (value) => {
  const parts = String(value || '').trim().split(/\s+/).filter(Boolean);
  return parts.length === 2 ? parts : ['', ''];
};

const justgoImportDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
};

export const justgoImportRows = (records) => {
  const rows = records.filter((record) => record.justgoSync === 'pending'
    && ['queued', 'failed', 'review'].includes(record.uploadStatus) && record.justgo !== 'Suspended in JustGo' && record.status !== 'Revoked').map((record) => {
    const data = record.justgoImport || {};
    const sex = { male: 'Male', female: 'Female', 'prefer-not-to-say': 'Prefer not to say' }[data.sex] || '';
    const email = data.junior ? '' : record.email;
    const [emergencyFirst, emergencyLast] = splitImportName(data.emergency?.name);
    const [parentFirst, parentLast] = splitImportName(data.guardianName);
    const issues = [];
    const missing = [['Firstname', record.firstName], ['Lastname', record.lastName], ['EmailAddress', email],
      ['DOB', justgoImportDate(record.dob)], ['Username', email], ['Gender', sex]].filter(([, value]) => !value).map(([field]) => field);
    if (missing.length) issues.push(`Missing required: ${missing.join(', ')}`);
    if (email && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) issues.push('Check the email address and username');
    if (data.junior) issues.push('Confirm the child email and username with JustGo');
    if (data.junior && data.guardianName && !parentFirst) issues.push('Check the parent first name and surname');
    if (data.emergency?.name && !emergencyFirst) issues.push('Check the emergency contact first name and surname');
    if (data.sex === 'prefer-not-to-say') issues.push('Confirm JustGo accepts Prefer not to say');
    if (record.uploadStatus === 'queued') issues.push('Awaiting automatic upload; pause uploads before importing');
    if (record.uploadStatus === 'review') issues.push('Reconcile the uncertain or duplicate account before import');
    return { id: record.id, review: record.uploadStatus === 'review', issues,
      values: [record.firstName, record.lastName, email, record.dob, email, sex, '', data.addressLine || '', '', '', '',
        record.postcode, '', record.phone, '', emergencyFirst, emergencyLast, data.emergency?.relationship || '', data.emergency?.phone || '',
        parentFirst, parentLast, data.guardianEmail || ''] };
  });
  const counts = new Map();
  for (const row of rows) {
    const email = String(row.values[2] || '').toLowerCase();
    if (email) counts.set(email, (counts.get(email) || 0) + 1);
  }
  for (const row of rows) {
    const email = String(row.values[2] || '').toLowerCase();
    if (email && counts.get(email) > 1) row.issues.push('Email and username appear in multiple rows; check with JustGo');
  }
  return rows;
};

export const justgoImportSheet = (rows) => [justgoImportHeaders, ...rows.map(({ values }) => values.map((value, index) =>
  index === 3 ? justgoImportDate(value) : String(value ?? '')))];

export const uniqueReportEmails = (records) => [...new Set(records.map((record) => String(record.email || '').trim().toLowerCase())
  .filter((email) => /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)))].sort();

export const reportCsv = (headers, rows) => [headers, ...rows].map((row) => row.map((value) => {
  const text = String(value ?? '');
  const safe = /^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}).join(',')).join('\r\n');
const TAKEN_STATUSES = ['paid', 'partially_refunded'];
/**
 * Paid orders' money split by where it went: Stripe (order totals, before any refunds) and credited by staff (the amount
 * received outside the website), so each reconciles with its own statement.
 */
export const takingsSummary = (records) => {
  const pence = (pounds) => Math.round((Number(pounds) || 0) * 100);
  const sum = { stripe: 0, stripeOrders: 0, credited: 0, creditedOrders: 0 };
  for (const record of records.filter((candidate) => TAKEN_STATUSES.includes(candidate.status))) {
    if (record.credited) { sum.credited += pence(record.amountReceived); sum.creditedOrders += 1; }
    else if (record.paidVia === 'Stripe') { sum.stripe += pence(record.total); sum.stripeOrders += 1; }
  }
  return { ...sum, stripe: sum.stripe / 100, credited: sum.credited / 100 };
};

export const PAID_VIA = [['stripe', 'Stripe'], ['credited', 'Credited by staff']];
export const paidViaMatches = (record, via) => via === 'all' || (via === 'credited' ? record.credited === true : record.paidVia === 'Stripe');

// Report filters. Each works on loaded records, so CSV and email exports follow whatever is shown.
export const PURCHASE_TYPES = [['membership', 'Membership'], ['subscriptions', 'Subscriptions'], ['events', 'Events'],
  ['merchandise', 'Merchandise'], ['services', 'Services'], ['vouchers', 'Vouchers']];

export const purchaseMatches = (record, type) => {
  if (type === 'all') return true;
  if (type === 'subscriptions') return Boolean(record.subscriptionWarning) || (record.items || []).some((item) => item.category === 'SUBSCRIPTIONS');
  return (record.items || []).some((item) => item.category === type.toUpperCase());
};

export const reportOptions = (records, values) => [...new Set(records.flatMap((record) => values(record)).filter(Boolean))]
  .sort((a, b) => a.localeCompare(b));

export const reportEventNames = (records) => reportOptions(records, (record) => (record.items || []).map((item) => item.name));

const filterEventTickets = (records, matches) => records.flatMap((record) => {
  const items = (record.items || []).filter(matches);
  if (!items.length) return [];
  return { ...record, items, total: items.reduce((sum, item) => sum + (item.price || 0), 0),
    people: (record.people || []).map((person) => ({ ...person, events: (person.events || []).filter(matches) }))
      .filter((person) => person.events.length) };
});

// Narrows event-ticket orders to one event, so totals, the table and the attendee export cover only that event.
export const onlyEvent = (records, name) => name === 'all' ? records : filterEventTickets(records, (item) => item.name === name);

export const onlyEventPeriod = (records, period, now = new Date()) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now).map(({ type, value }) => [type, value]));
  const currentTime = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  const isPast = (item) => {
    let sessions;
    try {
      sessions = eventSessions(item.eventSchedule);
    } catch {
      // Unusable schedules remain visible in Current events, with a notice in the report.
      return false;
    }
    const last = sessions.at(-1);
    return `${last.date}T${last.endTime}` <= currentTime;
  };
  return filterEventTickets(records, (item) => isPast(item) === (period === 'past'));
};
