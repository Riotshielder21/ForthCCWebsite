import test from 'node:test';
import assert from 'node:assert/strict';
import writeExcelFile from 'write-excel-file/node';
import { strFromU8, unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { membershipStatus, MEMBERSHIP_STATUSES, memberReport, membershipReport, personReport, includeMemberInReport, memberReviewFields, orderReport, reportCsv, reportDate, reportDetailEntries, uniqueReportEmails, subscriptionWarning, eventAttendeeRows, eventAttendeeHeaders, justgoUploadRows, justgoUploadHeaders, justgoImportRows, justgoImportHeaders, justgoImportSheet, justgoHelpEmail, onlyEventPeriod, onlyEvent, reportEventNames, takingsSummary, paidViaMatches } from './adminReports.js';

test('a failed JustGo upload can prepare a manual email with a verified HTTPS link', () => {
  const record = { justgoSync: 'pending', uploadStatus: 'failed', email: 'parent@example.test' };
  const draft = justgoHelpEmail(record, 'https://example.test/club?invite=123');
  assert.ok(draft.startsWith('mailto:parent%40example.test?'));
  assert.match(decodeURIComponent(draft), /If you already have a JustGo account/);
  assert.match(decodeURIComponent(draft), /https:\/\/example\.test\/club\?invite=123/);
  const createdDraft = justgoHelpEmail({ ...record, uploadStatus: 'submitted', createdAccount: true, needsStaffUpload: true }, 'https://example.test/club');
  assert.match(decodeURIComponent(createdDraft), /Your JustGo account has been created/);
  assert.match(decodeURIComponent(createdDraft), /club will add your FCC membership/);
  assert.ok(justgoHelpEmail({ ...record, uploadStatus: 'review' }, 'https://example.test/club'));
  for (const link of ['', 'http://example.test', 'javascript:alert(1)', 'https://user:pass@example.test']) assert.equal(justgoHelpEmail(record, link), '');
  assert.equal(justgoHelpEmail({ ...record, uploadStatus: 'queued' }, 'https://example.test'), '');
  assert.equal(justgoHelpEmail({ ...record, justgoSync: 'synced' }, 'https://example.test'), '');
  assert.equal(justgoHelpEmail({ ...record, email: '' }, 'https://example.test'), '');
});

test('membership status is one of No, Active, Awaiting renewal, Expired or Revoked, or a raw imported status', () => {
  const now = new Date('2026-10-10T12:00:00Z');
  assert.equal(membershipStatus({ status: 'Active', expiry: '01/03/2026' }, now), 'Expired');
  assert.equal(membershipStatus({ status: 'Active', expiry: '01/03/2027' }, now), 'Active');
  assert.equal(membershipStatus({ status: 'Active' }, now), 'Active (no expiry)', 'lifetime members have no expiry');
  assert.equal(membershipStatus({ status: 'active', renewalMethod: 'justgo', lifetimeMembership: { reason: 'x' } }, now), 'Active (lifetime)');
  assert.equal(membershipStatus({ status: 'Suspended', lifetimeMembership: { reason: 'x' } }, now), 'Suspended');
  assert.ok(MEMBERSHIP_STATUSES.includes('Active (lifetime)'));
  assert.deepEqual(membershipReport('M1', { status: 'active', lifetimeMembership: { grantedBy: 'a@b.c', reason: 'Founder' } }, now).lifetime,
    { grantedAt: reportDate(undefined), grantedBy: 'a@b.c', reason: 'Founder' });
  assert.equal(membershipStatus({ status: 'Cancelled', expiry: '01/03/2027' }, now), 'Cancelled');
  assert.equal(membershipStatus(null, now), 'No');
  assert.equal(membershipStatus({ contactOnly: true, status: 'active' }, now), 'No');
  assert.equal(membershipStatus({ status: 'active', validUntil: '2099-03-01', membershipAccessEndsAt: '2026-05-01T00:00:00Z' }, now), 'Revoked');
  assert.equal(membershipStatus({ status: 'active', renewalMethod: 'website', justgoSyncStatus: 'synced',
    lastJustgoSync: '2026-02-28T12:00:00Z', validUntil: '2027-03-01' }, now), 'Active',
  'website-paid cover remains active even when the JustGo sync has not run this club year');
  const priorJustgoActive = { status: 'active', renewalMethod: 'justgo', justgoSyncStatus: 'synced',
    lastJustgoSync: '2027-02-25T04:00:00Z', validUntil: '2027-03-01' };
  assert.equal(membershipStatus(priorJustgoActive, new Date('2027-03-01T05:00:00Z'), { healthy: false }), 'Awaiting renewal');
  assert.equal(membershipStatus(priorJustgoActive, new Date('2027-03-15T05:00:00Z'), { healthy: false }), 'Unavailable');
  const invited = { status: 'active', validUntil: '2026-02-28T23:59:59Z', renewalInviteSentFor: [2026] };
  assert.equal(membershipStatus({ ...invited, validUntil: '2027-02-28T23:59:59Z', renewalInviteSentFor: [2027] }, new Date('2027-02-10T12:00:00Z')), 'Active',
    'a renewal email does not change an Active membership');
  assert.equal(membershipStatus(invited, new Date('2026-03-10T12:00:00Z')), 'Awaiting renewal', 'cover ended but the renewal link is live');
  assert.equal(membershipStatus(invited, new Date('2026-03-21T23:59:59Z')), 'Awaiting renewal');
  assert.equal(membershipStatus(invited, new Date('2026-03-22T00:00:00Z')), 'Expired');
  assert.equal(membershipStatus(invited, new Date('2026-04-02T12:00:00Z')), 'Expired', 'the renewal link has expired');
  assert.equal(membershipStatus({ ...invited, renewalInviteSentFor: [] }, new Date('2026-03-10T12:00:00Z')), 'Expired');
  for (const status of ['Active', 'Active (no expiry)', 'Awaiting renewal', 'Expired', 'Revoked', 'No']) assert.ok(MEMBERSHIP_STATUSES.includes(status));
  assert.equal(reportDate('31/02/2027'), null);
  assert.equal(memberReport('member-1', {}).email, '');
});

test('member details leave key access state and its reason to the single access control', () => {
  const details = reportDetailEntries({ id: 'M1', name: 'Casey Member', keyAccess: 'Revoked', keyAccessReason: 'Key returned', items: [], people: [], history: [] });
  assert.deepEqual(details, [['id', 'M1'], ['name', 'Casey Member']]);
});

test('member details put identity and contact fields before system statuses without an empty adult parent field', () => {
  const record = membershipReport('M1', { firstName: 'Alex', lastName: 'Member', membershipTier: 'adult', status: 'active',
    affiliationNumber: '12345', source: 'humanitix' }, new Date(), { contactName: 'Alex Member', contactRelationship: 'Member' });
  const keys = reportDetailEntries(record).map(([key]) => key);
  assert.deepEqual(keys.slice(0, 4), ['name', 'id', 'membershipNumber', 'affiliationNumber']);
  assert.equal(keys.includes('parent'), false);
  assert.ok(keys.indexOf('name') < keys.indexOf('status'));
  assert.ok(keys.indexOf('emergencyContact') < keys.indexOf('justgoSync'));
  const junior = membershipReport('M2', { membershipTier: 'junior' });
  assert.equal(reportDetailEntries(junior).some(([key]) => key === 'parent'), true);
});

test('sandbox contacts are distinguishable from active memberships and retain historical expiry', () => {
  const record = membershipReport('M0009', { contactOnly: true, source: 'justgo-sandbox', sandboxLastMembershipEnd: '2025-03-01' });
  assert.equal(record.status, 'No');
  assert.equal(record.contactOnly, true);
  assert.equal(record.sandboxLastCoveredDay, '2025-02-28');
});

test('paid imports awaiting identity review appear as pending in the member register', () => {
  const pending = { source: 'humanitix', contactOnly: true, importReview: { attentionId: 'review', identityUnconfirmed: true } };
  assert.equal(includeMemberInReport(pending), true);
  assert.equal(membershipStatus(pending), 'Pending verification');
  assert.equal(membershipReport('M1', pending).name, 'Name awaiting staff review');
  assert.equal(includeMemberInReport({ contactOnly: true, source: 'club-night' }), false);
  assert.equal(includeMemberInReport({ contactOnly: true, source: 'justgo-sandbox' }), true);
});

test('import review markers identify each affected field without flagging unrelated fields', () => {
  const member = { membershipTier: 'junior', importReview: { identityUnconfirmed: true, contactUnconfirmed: true },
    emergencyContact: { name: 'Pat', relationship: 'Mother', phone: '' } };
  const household = { phone: '07911 123456', address: '1 Road', postcode: 'EH1 1AA' };
  const fields = memberReviewFields(member, household);
  assert.deepEqual(Object.keys(fields).sort(), ['dob', 'emergencyContact', 'firstName', 'lastName', 'name']);
  assert.match(fields.dob, /unconfirmed identity/);
  assert.equal(reportDetailEntries(membershipReport('M1', member, new Date(), household)).some(([key]) => key === 'reviewFields'), false);
  assert.ok(memberReviewFields({ openImportConsentReview: true }).medical);
  assert.ok(memberReviewFields({ importReview: { guardianUnconfirmed: true } }).parent);
  assert.ok(memberReviewFields({ importReview: { guardianUnconfirmed: true } }).phone);
  const junior = { membershipTier: 'junior', importReview: { contactUnconfirmed: true } };
  assert.equal(memberReviewFields(junior, { ...household, contactName: 'Pat Member', contactRelationship: 'Mother' }).emergencyContact, undefined);
  const combined = memberReviewFields({ importReview: { identityUnconfirmed: true, dateOfBirthUnconfirmed: true, sourceDateOfBirth: '2010-01-02' } });
  assert.match(combined.dob, /unconfirmed identity.*2010-01-02/);
});

test('record detail controls have distinct React keys for the same record', () => {
  const source = readFileSync(new URL('../pages/AdminReportsPage.jsx', import.meta.url), 'utf8');
  const keys = ['PurchasedItemActions', 'KeyAccessControl', 'MonthlyPayments'].map((component) => {
    const match = source.match(new RegExp('<' + component + ' key=\\{`([^`]+)`\\}'));
    assert.ok(match, `${component} must have a record-specific key`);
    assert.ok(match[1].includes('${selected.id}'), `${component} must reset when switching records`);
    return match[1];
  });
  assert.equal(new Set(keys).size, keys.length, 'sibling controls must not reuse the same key');
});

test('order reports expose purchases but not receipt access credentials', () => {
  const fields = { email: 'test@example.com', receiptTokenHash: 'private', totalPence: 2500, status: 'paid', stripe: { paymentIntentId: 'pi_1' },
    createdAt: { toDate: () => new Date('2026-10-10') }, items: [{ name: 'Gold', type: 'subscription', pricePence: 2500,
      refunds: [{ id: 're_1', amountPence: 500 }] }] };
  const report = orderReport('order-1', fields);
  assert.equal(report.total, 25);
  assert.equal(report.subscriptionWarning, true);
  assert.equal(Object.hasOwn(report, 'receiptTokenHash'), false);
  assert.equal(report.stripePaymentIntentId, 'pi_1');
  assert.equal(report.items[0].price, 25, 'line prices are reported in pounds');
  assert.equal(report.items[0].refunds[0].amount, 500, 'refunds are reported in pence');
  assert.equal(subscriptionWarning({ stripeSubscriptionId: 'sub_123' }), true);
  assert.equal(subscriptionWarning({ items: [{ type: 'annual-oneoff' }] }), false);
  assert.equal(subscriptionWarning({ items: [{ type: 'annual-oneoff', monthly: true }] }), true);
  assert.equal(subscriptionWarning({ stripeSubscriptionIds: ['sub_1'] }), true);
  assert.equal(subscriptionWarning({ stripeMembershipSubscriptionId: 'sub_2' }), true);
  assert.equal(subscriptionWarning({ subscriptionIds: ['sub_3'] }), true);
  assert.equal(subscriptionWarning({ stripeSubscriptionIds: [] }), false);
});

test('CSV quotes values and neutralizes spreadsheet formulas; emails deduplicate', () => {
  assert.equal(reportCsv(['Name'], [['=HYPERLINK("url")'], ['a,b'], ['\t@unsafe']]),
    '"Name"\r\n"\'=HYPERLINK(""url"")"\r\n"a,b"\r\n"\'\t@unsafe"');
  assert.deepEqual(uniqueReportEmails([{ email: ' Test@Example.com ' }, { email: 'test@example.com' }, { email: '' }, { email: 'invalid' }]), ['test@example.com']);
});
test('event export lists every attendee with the details a leader needs', () => {
  const order = orderReport('O1', {
    email: 'buyer@example.com', status: 'paid', paidAt: '2026-10-01',
    items: [{ lineId: 'a', name: 'Five-day course', category: 'EVENTS', price: 50, eventSchedule: { startDate: '2027-04-05' } }, { lineId: 'b', name: 'Five-day course', category: 'EVENTS', price: 50 }, { lineId: 'm', name: 'Adult', category: 'MEMBERSHIP', price: 30 }],
    people: [
      { firstName: 'Ann', lastName: 'One', dob: '1990-01-01', email: 'ann@example.com', phone: '1', lineIds: ['a', 'm'], emergencyContact: { name: 'E', phone: '9', relationship: 'Friend' }, medical: 'Asthma', swimming: 'basic', photoConsent: true },
      { firstName: 'Kid', lastName: 'Two', dob: '2015-01-01', junior: true, lineIds: ['b'], emergencyNote: 'Parents are the emergency contact', guardian: { phone: '7', email: 'p@example.com' } }
    ]
  });
  const rows = eventAttendeeRows([order], (schedule) => `from ${schedule.startDate}`);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].length, eventAttendeeHeaders.length);
  assert.deepEqual(rows[0].slice(0, 3), ['Five-day course', 'from 2027-04-05', 'Ann One']);
  assert.equal(rows[0][6], 'E, Friend, 9');
  assert.equal(rows[1][6], 'Parents are the emergency contact');
  assert.equal(rows[1][4], '7', 'a child is reached through the parent phone');
  const legacy = eventAttendeeRows([orderReport('O2', { email: 'old@example.com', status: 'paid', items: [{ name: 'Course', category: 'EVENTS' }] })], () => '');
  assert.equal(legacy[0][2], 'Attendee details not recorded');
  const revoked = orderReport('O3', { people: [{ firstName: 'Ann', lineIds: ['ticket'] }],
    items: [{ lineId: 'ticket', name: 'Course', category: 'EVENTS', revokedAt: '2026-10-01' }] });
  assert.deepEqual(eventAttendeeRows([revoked], () => ''), [], 'revoked attendees must not reappear as legacy fallback rows');
  assert.deepEqual(eventAttendeeRows([{ ...revoked, people: [] }], () => ''), [], 'revoked legacy tickets are omitted too');
});

test('attendee reports use versioned photo consent with legacy and checkout fallbacks', () => {
  const items = [{ lineId: 'ticket', name: 'Course', category: 'EVENTS', price: 20 }];
  const person = { firstName: 'Returning', lastName: 'Member', membershipId: 'M1', returning: true, lineIds: ['ticket'], photoConsent: false };
  for (const [member, checkoutConsent, expected] of [
    [{ consents: { photoVideo: { accepted: true } } }, false, true],
    [{ consents: { photoVideo: { accepted: false } }, photoConsent: true }, true, false],
    [{ photoConsent: true }, false, true],
    [{}, true, true],
    [{}, false, false]
  ]) {
    const report = orderReport('O1', { items, people: [{ ...person, photoConsent: checkoutConsent }] }, new Map([['M1', member]]));
    assert.equal(report.people[0].photoConsent, expected);
    assert.equal(eventAttendeeRows([report], () => '')[0][9], expected ? 'Yes' : 'No');
  }
});

test('unanswered photo consent remains unknown in membership and purchase reports', () => {
  assert.equal(membershipReport('M1', {}).photoConsent, null);
  assert.equal(personReport({ firstName: 'Sam', lastName: 'Member', lineIds: [] }, [], {}).photoConsent, null);
  assert.equal(membershipReport('M1', { consents: { photoVideo: { accepted: false } } }).photoConsent, false);
});

test('one membership report covers JustGo and website records', () => {
  const synced = membershipReport('sca-1', { affiliationNumber: '1', firstName: 'Jo', lastName: 'Sync', source: 'justgo', status: 'active', validUntil: '2099-03-01' });
  assert.equal(synced.name, 'Jo Sync');
  assert.equal(synced.status, 'Active');
  const awaitingRenewal = membershipReport('sca-2', {
    affiliationNumber: '2', firstName: 'Sam', lastName: 'Renewal', status: 'active', validUntil: '2099-03-01',
    renewalMethod: 'justgo', justgoSyncStatus: 'synced', lastJustgoSync: '2026-02-28T12:00:00.000Z'
  }, new Date('2026-03-05T12:00:00Z'));
  assert.equal(awaitingRenewal.status, 'Awaiting renewal', 'JustGo has not confirmed the renewal yet');
  const unconfirmed = { status: 'active', validUntil: '2099-03-01', renewalMethod: 'justgo', lastJustgoSync: '2026-02-28T12:00:00.000Z' };
  const october = new Date('2026-10-10T12:00:00Z');
  assert.equal(membershipReport('sca-2', unconfirmed, october, {}, { healthy: true }).status, 'Expired', 'the sync is running and did not confirm a renewal');
  assert.equal(membershipReport('sca-2', unconfirmed, october, {}, { healthy: false }).status, 'Unavailable', 'the sync has stopped, so we cannot tell');
  assert.equal(membershipReport('sca-2', unconfirmed, october).status, 'Unavailable', 'unknown sync health is not treated as working');
  assert.equal(membershipStatus({ ...unconfirmed, lastJustgoSync: undefined }, october, { healthy: true }), 'Pending', 'never synced');
  assert.equal(membershipStatus({ ...unconfirmed, lastJustgoSync: '2026-10-09T02:00:00Z' }, october), 'Active', 'confirmed this club year');
  assert.equal(membershipStatus({ ...unconfirmed, status: 'expired', validUntil: '2026-02-28', lastJustgoSync: '2026-10-09T02:00:00Z' }, october), 'Expired',
    'the sync\'s own expired status reads as Expired');
  assert.equal(awaitingRenewal.lastJustgoSync, '2026-02-28T12:00:00.000Z');
  assert.equal(awaitingRenewal.renewalMethod, 'justgo');
  const legacy = membershipReport('L1', { affiliationNumber: 'L1', name: 'Legacy Name', expiry: '01/03/2020', status: 'Active' });
  assert.equal(legacy.status, 'Expired');
  assert.equal(legacy.affiliationNumber, 'L1');
  assert.equal(legacy.source, 'justgo');
  const website = membershipReport('MEM-1', { firstName: 'Ann', lastName: 'Web', emergencyContact: { name: 'E', phone: '9', relationship: 'Friend' }, guardian: { name: 'P', phone: '7', relationship: 'Parent' }, validUntil: '2099-03-01', status: 'active', source: 'website' });
  assert.equal(website.emergencyContact, 'E, Friend, 9');
  assert.equal(website.parent, 'P, Parent, 7');
  const normalized = membershipReport('MEM-2', { firstName: 'Kit', lastName: 'Web', dob: '2015-01-01', membershipTier: 'junior',
    householdId: 'H1', validUntil: '2099-03-01', status: 'active' }, new Date('2026-10-10T12:00:00Z'),
  { contactName: 'Pat Web', contactRelationship: 'Parent', email: 'pat@example.com', phone: '7', address: '2 Road', postcode: 'EH2' });
  assert.equal(normalized.email, 'pat@example.com');
  assert.equal(normalized.parent, 'Pat Web, Parent, 7');
  assert.equal(normalized.address, '2 Road, EH2');
  const included = membershipReport('MEM-3', { firstName: 'Cal', lastName: 'Course', membershipTier: 'adult', status: 'active', validUntil: '2099-03-01',
    membershipIncludedWith: { productId: 'course', name: 'Beginner course', orderRef: 'FCC-1' } });
  assert.deepEqual([included.tier, included.includedWith], ['adult', 'Beginner course']);
});

test('event attendee exports use the linked household as the canonical source of contact details', () => {
  const report = orderReport('O3', {
    email: 'receipt@example.com', status: 'paid',
    items: [{ lineId: 'event', name: 'Paddling', category: 'EVENTS' }],
    people: [{ firstName: 'Kit', lastName: 'Web', junior: true, membershipId: 'M3', lineIds: ['event'], events: [{ name: 'Paddling' }] }]
  }, new Map([['M3', { household: { email: 'parent@example.com', phone: '0777', emergencyContact: {} } }]]));
  const [row] = eventAttendeeRows([report], () => '');
  assert.equal(row[4], '0777');
  assert.equal(row[5], 'parent@example.com');
});

test('mixed shop orders retain individual prices, sizes, quantities, and event schedules in reports', () => {
  const report = orderReport('MIXED-1', {
    email: 'buyer@example.test', status: 'paid', totalPence: 15500,
    items: [
      { lineId: 'tee-s', name: 'Club shirt', category: 'MERCHANDISE', type: 'merchandise', size: 'S', pricePence: 2000 },
      { lineId: 'tee-m', name: 'Club shirt', category: 'MERCHANDISE', type: 'merchandise', size: 'M', pricePence: 2000 },
      { lineId: 'course-1', name: 'Week-long course', category: 'EVENTS', type: 'event-ticket', pricePence: 11500,
        eventSchedule: { mode: 'consecutive', startDate: '2027-07-12', days: 5 } }
    ],
    people: [{ firstName: 'Alex', lastName: 'Example', lineIds: ['course-1'], events: [{ name: 'Week-long course',
      eventSchedule: { mode: 'consecutive', startDate: '2027-07-12', days: 5 } }] }]
  });
  assert.equal(report.total, 155);
  assert.deepEqual(report.items.map(({ name, price }) => [name, price]), [
    ['Club shirt (S)', 20], ['Club shirt (M)', 20], ['Week-long course', 115]
  ]);
  const rows = eventAttendeeRows([report], (schedule) => `${schedule.days} days from ${schedule.startDate}`);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].slice(0, 3), ['Week-long course', '5 days from 2027-07-12', 'Alex Example']);
  assert.equal(rows[0][10], 'MIXED-1');
});

test('adult and junior attendees in one household use different emergency-contact rules', () => {
  const household = {
    email: 'parent@example.test', phone: '07700 900111', address: '1 Shared Road', postcode: 'EH1 1AA',
    contactName: 'Pat Guardian', contactRelationship: 'Parent',
    emergencyContact: { name: 'Lee Friend', relationship: 'Friend', phone: '07700 900222' }
  };
  const report = orderReport('FAMILY-1', {
    email: 'receipt@example.test', status: 'paid',
    items: [{ lineId: 'adult-course', name: 'Open-water course', category: 'EVENTS' },
      { lineId: 'junior-course', name: 'Open-water course', category: 'EVENTS' }],
    people: [
      { firstName: 'Pat', lastName: 'Guardian', dob: '1988-04-10', membershipId: 'ADULT-1', lineIds: ['adult-course'], events: [{ name: 'Open-water course' }] },
      { firstName: 'Kit', lastName: 'Guardian', dob: '2013-09-03', junior: true, membershipId: 'JUNIOR-1', lineIds: ['junior-course'], events: [{ name: 'Open-water course' }] }
    ]
  }, new Map([
    ['ADULT-1', { household }],
    ['JUNIOR-1', { household }]
  ]));
  assert.equal(report.people[0].email, 'parent@example.test');
  assert.equal(report.people[0].phone, '07700 900111');
  assert.equal(report.people[0].emergencyContact, 'Lee Friend, Friend, 07700 900222');
  assert.equal(report.people[1].email, 'parent@example.test');
  assert.equal(report.people[1].phone, '07700 900111');
  assert.equal(report.people[1].emergencyContact, 'Pat Guardian, Parent, 07700 900111');
  assert.deepEqual(eventAttendeeRows([report], () => '').map((row) => row[6]), [
    'Lee Friend, Friend, 07700 900222', 'Pat Guardian, Parent, 07700 900111'
  ]);
});

test('separate households may share an external emergency contact without sharing parent contacts', () => {
  const order = {
    email: 'order@example.test', status: 'paid', items: [],
    people: [
      { firstName: 'One', lastName: 'Adult', membershipId: 'H-1' },
      { firstName: 'Two', lastName: 'Adult', membershipId: 'H-2' }
    ]
  };
  const report = orderReport('SHARED-EMERGENCY', order, new Map([
    ['H-1', { household: { contactName: 'Parent One', email: 'one@example.test', phone: '1',
      emergencyContact: { name: 'Same Friend', relationship: 'Friend', phone: '999' } } }],
    ['H-2', { household: { contactName: 'Parent Two', email: 'two@example.test', phone: '2',
      emergencyContact: { name: 'Same Friend', relationship: 'Friend', phone: '999' } } }]
  ]));
  assert.deepEqual(report.people.map(({ email, phone, emergencyContact }) => [email, phone, emergencyContact]), [
    ['one@example.test', '1', 'Same Friend, Friend, 999'],
    ['two@example.test', '2', 'Same Friend, Friend, 999']
  ]);
});

test('a member-specific emergency contact takes precedence over the shared household contact', () => {
  const member = { firstName: 'Ann', lastName: 'Example', dob: '1990-01-01', emergencyContact: { name: 'Individual', relationship: 'Friend', phone: '123' } };
  const household = { emergencyContact: { name: 'Shared', relationship: 'Partner', phone: '456' } };
  assert.equal(membershipReport('M1', member, new Date('2026-01-01'), household).emergencyContact, 'Individual, Friend, 123');
  assert.equal(personReport({ firstName: 'Ann', lastName: 'Example', lineIds: [] }, [], { ...member, household }).emergencyContact, 'Individual, Friend, 123');
});

test('only juniors display the household contact as their parent or guardian', () => {
  const household = { contactName: 'Alex Parent', contactRelationship: 'Parent', phone: '07911123456',
    emergencyContact: { name: 'Bo Friend', relationship: 'Friend', phone: '07911123457' } };
  assert.equal(membershipReport('M1', { firstName: 'Alex', lastName: 'Parent', membershipTier: 'adult' }, new Date(), household).parent, '');
  assert.equal(membershipReport('M2', { firstName: 'Sam', lastName: 'Child', membershipTier: 'junior',
    emergencyContact: { name: 'Casey', relationship: 'Aunt', phone: '07911123458' } }, new Date(), household).parent, 'Alex Parent, Parent, 07911123456');
  assert.equal(membershipReport('M2', { membershipTier: 'junior', emergencyContact: { name: 'Casey', relationship: 'Aunt', phone: '07911123458' } },
    new Date(), household).emergencyContact, 'Casey, Aunt, 07911123458');
});

test('an incomplete individual emergency contact is not replaced by a different household contact', () => {
  const member = { firstName: 'Sam', lastName: 'Child', membershipTier: 'junior',
    emergencyContact: { name: 'Casey', relationship: 'Aunt', phone: '' } };
  const household = { contactName: 'Alex Parent', contactRelationship: 'Parent', phone: '07911123456' };
  const expected = 'Casey, Aunt, Phone not recorded';
  assert.equal(membershipReport('M1', member, new Date(), household).emergencyContact, expected);
  assert.equal(personReport({ firstName: 'Sam', lastName: 'Child', lineIds: [] }, [], { ...member, household }).emergencyContact, expected);
});

test('JustGo status follows the upload attempts, and the staff list holds only members needing staff', () => {
  const base = { firstName: 'Ann', lastName: 'Web', dob: '1990-01-01', email: 'a@example.com', phone: '1', address: '1 Road', postcode: 'EH1', membershipTier: 'adult', justgoSyncStatus: 'pending', validUntil: '2099-03-01', status: 'active', medical: 'Asthma' };
  const waiting = membershipReport('M1', { ...base, justgoUpload: { status: 'queued' } });
  const submitted = membershipReport('M2', { ...base, justgoUpload: { status: 'submitted', clubLinkReference: 'R1' } });
  const created = membershipReport('M2A', { ...base, justgoUpload: { status: 'submitted', createdAccount: true, needsStaff: true,
    lastError: 'JustGo account created. Staff must add the FCC club link and membership manually.' } });
  const failed = membershipReport('M3', { ...base, affiliationNumber: 'PS123', justgoUpload: { status: 'failed', needsStaff: true, failures: 3, lastError: 'JustGo said no' } });
  const manual = membershipReport('M4', { ...base, justgoUpload: { status: 'manual' } });
  const synced = membershipReport('sca-1', { affiliationNumber: '1', firstName: 'Jo', lastName: 'Sync', justgoSyncStatus: 'synced', status: 'active', validUntil: '2099-03-01' });
  const review = membershipReport('M5', { ...base, justgoUpload: { status: 'review' } });
  assert.deepEqual([waiting, submitted, created, failed, manual, review, synced].map((record) => record.justgo),
    ['Awaiting upload', 'Submitted, awaiting sync', 'Account created; staff setup required', 'Needs staff upload', 'Added by staff, awaiting sync', 'Needs staff upload', 'In JustGo']);
  assert.equal(created.createdAccount, true);
  assert.equal(created.needsStaffUpload, true);
  assert.equal(reportDetailEntries(created).some(([key]) => ['createdAccount', 'needsStaffUpload'].includes(key)), false);
  assert.equal(failed.uploadFailures, 3);
  assert.equal(failed.uploadError, 'JustGo said no');
  const rows = justgoUploadRows([waiting, submitted, failed, manual, synced]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].length, justgoUploadHeaders.length);
  assert.deepEqual([rows[0][0], rows[0][1], rows[0][10], rows[0][11], rows[0][12]], ['M3', 'Ann', 'PS123', 3, 'JustGo said no']);
});

test('JustGo import rows use the supplied template columns and omit unsafe queue states', () => {
  const base = { firstName: 'Sam', lastName: 'Member', dob: '1990-01-02', email: 'sam@example.test', phone: '07123456789',
    address: '1 Test Road', postcode: 'EH1 1AA', justgoSyncStatus: 'pending', sex: 'male', medical: 'private' };
  const failed = membershipReport('M1', { ...base, justgoUpload: { status: 'failed', failures: 1 } });
  const review = membershipReport('M2', { ...base, justgoUpload: { status: 'review', needsStaff: true } });
  const processing = membershipReport('M3', { ...base, justgoUpload: { status: 'processing', needsStaff: true } });
  const revoked = membershipReport('M4', { ...base, justgoUpload: { status: 'revoked', needsStaff: true } });
  const suspended = membershipReport('M7', { ...base, justgoProfile: { suspended: true }, justgoUpload: { status: 'review' } });
  const queued = membershipReport('M8', { ...base, email: 'queued@example.test' });
  const rows = justgoImportRows([failed, review, processing, revoked, suspended, queued]);
  assert.deepEqual(rows.map(({ id, review: needsReview }) => [id, needsReview]), [['M1', false], ['M2', true], ['M8', false]]);
  assert.equal(rows[0].values.length, justgoImportHeaders.length);
  assert.deepEqual(rows[0].values.slice(0, 6), ['Sam', 'Member', 'sam@example.test', '1990-01-02', 'sam@example.test', 'Male']);
  assert.equal(rows[0].values.includes('private'), false);
  assert.equal(rows[0].values[7], '1 Test Road');
  assert.ok(rows[0].issues.some((issue) => /multiple rows/.test(issue)));
  assert.ok(rows[1].issues.some((issue) => /Reconcile/.test(issue)));
  assert.ok(rows[2].issues.some((issue) => /Awaiting automatic upload/.test(issue)));
  for (const [sex, expected] of [['female', 'Female'], ['prefer-not-to-say', 'Prefer not to say'], ['other', ''], ['', '']]) {
    const record = membershipReport('M5', { ...base, sex, justgoUpload: { status: 'failed' } });
    assert.equal(justgoImportRows([record])[0].values[5], expected);
  }
  const junior = membershipReport('M6', { ...base, dob: '2015-01-02', membershipTier: 'junior', sex: 'female',
    justgoUpload: { status: 'failed' } }, new Date('2026-01-01'), { contactName: 'Pat Parent', email: 'parent@example.test' });
  const child = justgoImportRows([junior])[0];
  assert.equal(child.values[2], '');
  assert.equal(child.values[4], '');
  assert.deepEqual(child.values.slice(19), ['Pat', 'Parent', 'parent@example.test']);
  assert.ok(child.issues.some((issue) => /child email/.test(issue)));
  assert.ok(child.issues.some((issue) => /EmailAddress, Username/.test(issue)));
  const invalidEmail = membershipReport('M9', { ...base, email: 'not-an-email', justgoUpload: { status: 'failed' } });
  assert.ok(justgoImportRows([invalidEmail])[0].issues.some((issue) => /Check the email address/.test(issue)));
  const sheet = justgoImportSheet(rows);
  assert.deepEqual(sheet[0], justgoImportHeaders);
  assert.equal(sheet[1][3].toISOString(), '1990-01-02T00:00:00.000Z');
  assert.equal(justgoImportSheet([{ values: ['', '', '', '2026-02-31'] }])[1][3], null);
});

test('JustGo workbook uses the Members sheet, Excel dates and text rather than formulas', async () => {
  const values = ['=1+1', 'Member', 'sam@example.test', '1990-01-02', 'sam@example.test', 'Male', ...Array(16).fill('')];
  const workbook = await writeExcelFile(justgoImportSheet([{ values }]), { sheet: 'Members', dateFormat: 'dd/mm/yyyy' }).toBuffer();
  const files = unzipSync(new Uint8Array(workbook));
  const workbookXml = strFromU8(files['xl/workbook.xml']);
  const sheetXml = strFromU8(files['xl/worksheets/sheet1.xml']);
  const stringsXml = strFromU8(files['xl/sharedStrings.xml']);
  assert.match(workbookXml, /name="Members"/);
  assert.match(stringsXml, /Firstname\*/);
  assert.match(stringsXml, /EmailAddress\*/);
  assert.match(stringsXml, /=1\+1/);
  assert.doesNotMatch(sheetXml, /<f(?:\s|>)/);
  assert.match(sheetXml, /r="D2"[^>]*><v>32875<\/v>/);
});

test('the JustGo profile shows suspensions, unlinks and unverified emails', () => {
  const synced = { affiliationNumber: '1', firstName: 'Jo', lastName: 'Sync', justgoSyncStatus: 'synced', status: 'active', validUntil: '2099-03-01' };
  const suspended = membershipReport('s1', { ...synced, status: 'Suspended', justgoProfile: { suspended: true, suspension: 'Full', accountStatus: 'Active' } });
  assert.equal(suspended.justgo, 'Suspended in JustGo');
  assert.equal(suspended.status, 'Suspended');
  assert.equal(suspended.justgoAccount, 'Active, suspension Full');
  assert.ok(MEMBERSHIP_STATUSES.includes('Suspended'));
  const pendingWithSuspension = membershipReport('s2', { ...synced, justgoSyncStatus: 'pending', justgoProfile: { suspended: true } });
  assert.equal(pendingWithSuspension.justgo, 'Suspended in JustGo', 'a suspension outranks a website renewal awaiting upload');
  const unlinked = membershipReport('u1', { ...synced, justgoProfile: { clubLinked: false, reviewReason: 'No longer linked' } });
  assert.deepEqual([unlinked.justgo, unlinked.justgoReview], ['Not linked to FCC in JustGo', 'No longer linked']);
  assert.equal(membershipReport('e1', { ...synced, justgoProfile: { clubLinked: true, emailVerified: false } }).justgo, 'In JustGo (email not verified)');
  const pending = membershipReport('p1', { ...synced, status: 'JustGo Pending', justgoProfile: { membershipName: 'FCC Adult', membershipStatus: 'Pending' } });
  assert.deepEqual([pending.status, pending.justgoMembership], ['JustGo Pending', 'FCC Adult: Pending'], 'a join request made on JustGo is visible');
});

test('the member register shows PVG and safeguarding status with expiry dates', () => {
  const now = new Date('2026-06-15T12:00:00Z');
  const record = membershipReport('pvg-1', { firstName: 'Pat', lastName: 'Volunteer', checks: { pvg: { expiresOn: '2026-08-01' }, safeguarding: { expiresOn: '2026-01-01' } } }, now);
  assert.equal(record.pvg, 'Due to expire (01/08/2026)');
  assert.equal(record.safeguarding, 'Expired (01/01/2026)');
  assert.equal(membershipReport('pvg-2', {}, now).pvg, 'Not recorded');
});

test('report filters narrow purchases, events, and options', async () => {
  const { purchaseMatches, reportOptions, reportEventNames, onlyEvent } = await import('./adminReports.js');
  const membership = { items: [{ category: 'MEMBERSHIP' }], subscriptionWarning: true };
  const shop = { items: [{ category: 'MERCHANDISE' }, { category: 'SUBSCRIPTIONS' }] };
  assert.equal(purchaseMatches(membership, 'all'), true);
  assert.equal(purchaseMatches(membership, 'subscriptions'), true);
  assert.equal(purchaseMatches(shop, 'subscriptions'), true);
  assert.equal(purchaseMatches(shop, 'merchandise'), true);
  assert.equal(purchaseMatches(shop, 'membership'), false);
  assert.equal(purchaseMatches({ items: [{ category: 'MERCHANDISE' }] }, 'subscriptions'), false);
  assert.deepEqual(reportOptions([{ p: ['b', 'a'] }, { p: ['a', ''] }], (record) => record.p), ['a', 'b']);

  const records = [
    { id: 'o1', total: 30, items: [{ name: 'Pool session', price: 10 }, { name: 'Intro course', price: 20 }],
      people: [{ name: 'Ann', events: [{ name: 'Pool session' }] }, { name: 'Bob', events: [{ name: 'Intro course' }] }] },
    { id: 'o2', total: 20, items: [{ name: 'Intro course', price: 20 }], people: [] }
  ];
  assert.deepEqual(reportEventNames(records), ['Intro course', 'Pool session']);
  assert.equal(onlyEvent(records, 'all'), records);
  const pool = onlyEvent(records, 'Pool session');
  assert.deepEqual(pool.map((record) => [record.id, record.total, record.people.map((person) => person.name)]), [['o1', 10, ['Ann']]]);
  assert.equal(onlyEvent(records, 'Intro course').length, 2);
});


const ticketSchedule = (startDate, extra = {}) => ({
  mode: 'single', startDate, startTime: '15:00', endTime: '17:00', timeZone: 'Europe/London', ...extra
});

test('event periods archive single events and courses only when their final session ends', () => {
  const records = [{
    id: 'mixed', items: [
      { name: 'Past day', price: 10, eventSchedule: ticketSchedule('2026-10-30') },
      { name: 'Ongoing weekly course', price: 60, eventSchedule: ticketSchedule('2026-10-19', { mode: 'weekly', weeks: 6 }) },
      { name: 'Completed daily course', price: 30, eventSchedule: ticketSchedule('2026-10-29', { mode: 'consecutive', days: 3 }) },
      { name: 'Future day', price: 20, eventSchedule: ticketSchedule('2026-11-03') }
    ]
  }];
  const now = new Date('2026-11-02T10:25:00Z');
  assert.deepEqual(onlyEventPeriod(records, 'current', now)[0].items.map((item) => item.name), ['Ongoing weekly course', 'Future day']);
  assert.deepEqual(onlyEventPeriod(records, 'past', now)[0].items.map((item) => item.name), ['Past day', 'Completed daily course']);

  const course = [{ id: 'course', items: [records[0].items[1]] }];
  assert.equal(onlyEventPeriod(course, 'past', new Date('2026-11-23T16:59:59Z')).length, 0);
  assert.equal(onlyEventPeriod(course, 'past', new Date('2026-11-23T17:00:00Z')).length, 1);
  assert.equal(onlyEventPeriod(course, 'current', new Date('2026-11-23T17:00:00Z')).length, 0);
});

test('event periods use London time across BST, GMT, midnight and course clock changes', () => {
  for (const [schedule, end] of [
    [ticketSchedule('2026-07-01'), '2026-07-01T16:00:00Z'],
    [ticketSchedule('2026-11-02'), '2026-11-02T17:00:00Z'],
    [ticketSchedule('2026-07-01', { startTime: '00:00', endTime: '00:30' }), '2026-06-30T23:30:00Z'],
    [ticketSchedule('2026-10-18', { mode: 'weekly', weeks: 2 }), '2026-10-25T17:00:00Z'],
    [ticketSchedule('2026-03-28', { mode: 'consecutive', days: 2 }), '2026-03-29T16:00:00Z']
  ]) {
    const records = [{ items: [{ eventSchedule: schedule }] }];
    assert.equal(onlyEventPeriod(records, 'past', new Date(new Date(end).getTime() - 1)).length, 0);
    assert.equal(onlyEventPeriod(records, 'past', new Date(end)).length, 1);
  }
});

test('event periods scope totals, attendee exports, emails and event options without changing purchases', () => {
  const old = ticketSchedule('2026-10-30');
  const upcoming = ticketSchedule('2026-11-10');
  const report = orderReport('mixed', {
    email: 'buyer@example.com', status: 'paid', totalPence: 9000,
    items: [
      { lineId: 'old', name: 'Course', category: 'EVENTS', pricePence: 1000, eventSchedule: old },
      { lineId: 'new', name: 'Course', category: 'EVENTS', pricePence: 5000, eventSchedule: upcoming },
      { lineId: 'other', name: 'Future trip', category: 'EVENTS', pricePence: 3000, eventSchedule: upcoming }
    ],
    people: [
      { firstName: 'Past', lastName: 'Attendee', lineIds: ['old'] },
      { firstName: 'Current', lastName: 'Attendee', lineIds: ['new', 'other'] }
    ]
  });
  const records = [report, { id: 'old-only', email: 'past@example.com', items: [report.items[0]] }];
  const before = structuredClone(records);
  const now = new Date('2026-11-02T10:25:00Z');
  const current = onlyEventPeriod(records, 'current', now);
  const past = onlyEventPeriod(records, 'past', now);
  assert.deepEqual(current.map((record) => [record.id, record.total]), [['mixed', 80]]);
  assert.deepEqual(past.map((record) => [record.id, record.total]), [['mixed', 10], ['old-only', 10]]);
  assert.deepEqual(reportEventNames(current), ['Course', 'Future trip']);
  assert.deepEqual(reportEventNames(past), ['Course']);
  assert.deepEqual(uniqueReportEmails(current), ['buyer@example.com']);
  const selectedCourse = onlyEvent(current, 'Course');
  assert.equal(selectedCourse[0].total, 50);
  const rows = eventAttendeeRows(selectedCourse, (schedule) => schedule.startDate);
  assert.deepEqual(rows.map((row) => row.slice(0, 3)), [['Course', '2026-11-10', 'Current Attendee']]);
  assert.deepEqual(eventAttendeeRows(past, (schedule) => schedule.startDate).map((row) => row[2]), ['Past Attendee', 'Attendee details not recorded']);
  assert.deepEqual(records, before);
});

test('missing and invalid event schedules stay visible for staff review, never silently archived', () => {
  const records = [{ items: [
    { name: 'Legacy ticket', price: 10 },
    { name: 'Invalid ticket', price: 20, eventSchedule: ticketSchedule('2026-02-30') },
    { name: 'Incomplete ticket', eventSchedule: { startDate: '2020-01-01' } }
  ] }];
  const now = new Date('2026-11-02T10:25:00Z');
  assert.equal(onlyEventPeriod(records, 'current', now)[0].items.length, 3);
  assert.deepEqual(onlyEventPeriod(records, 'past', now), []);
  assert.deepEqual(onlyEventPeriod([], 'past', now), []);
});

test('JustGo check statuses remain authoritative while a future membership awaits upload', () => {
  const fields = { justgoSyncStatus: 'pending', lastJustgoSync: 1, checks: { pvg: { source: 'justgo', label: 'Current' }, safeguarding: { expiresOn: '2030-01-01' } } };
  const report = membershipReport('pending-volunteer', fields);
  assert.equal(report.pvg, 'Current');
  assert.equal(report.safeguarding, 'Not supplied by JustGo');
});

test('JustGo credentials show their own status with our expiry warning', () => {
  const now = new Date('2026-06-15T12:00:00Z');
  const fields = { justgoSyncStatus: 'synced', checks: {
    pvg: { source: 'justgo', status: 'Approved', expiresOn: '2026-08-01' }, safeguarding: { source: 'justgo', status: 'Completed', expiresOn: '2026-01-01' } } };
  const report = membershipReport('cred-1', fields, now);
  assert.equal(report.pvg, 'Approved, Due to expire (01/08/2026)');
  assert.equal(report.safeguarding, 'Completed, Expired (01/01/2026)');
});

test('credited orders show how and when they were paid and are kept apart from Stripe takings', () => {
  const at = { toDate: () => new Date('2026-05-09T12:00:00Z') };
  const credited = orderReport('FCC-2', { status: 'paid', totalPence: 4500, paymentMethod: 'credit',
    payment: { method: 'cash', amountPence: 4000, receivedAt: at, reference: '', note: 'Paid at the club night', creditedBy: 'a@forthcanoeclub.co.uk' } });
  assert.equal(credited.paidVia, 'Cash');
  assert.equal(credited.credited, true);
  assert.equal(credited.amountReceived, 40);
  assert.equal(credited.paymentNote, 'Paid at the club night');
  assert.equal(credited.creditedBy, 'a@forthcanoeclub.co.uk');
  const stripe = orderReport('FCC-1', { status: 'paid', totalPence: 2010 });
  const free = orderReport('FCC-3', { status: 'paid', totalPence: 0, paymentMethod: 'free' });
  assert.equal(stripe.paidVia, 'Stripe');
  assert.equal(free.paidVia, 'Nothing to pay');
  assert.equal('credited' in stripe, false);
  const pending = orderReport('FCC-4', { status: 'pending', totalPence: 999 });
  assert.deepEqual(takingsSummary([credited, stripe, free, pending, { ...stripe, total: 0.1 }]),
    { stripe: 20.2, stripeOrders: 2, credited: 40, creditedOrders: 1 });
  assert.equal(paidViaMatches(credited, 'credited'), true);
  assert.equal(paidViaMatches(credited, 'stripe'), false);
  assert.equal(paidViaMatches(stripe, 'stripe'), true);
  assert.equal(paidViaMatches(free, 'all'), true);
});
