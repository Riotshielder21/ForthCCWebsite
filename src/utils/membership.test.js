import test from 'node:test';
import assert from 'node:assert/strict';
import { membershipActivity, clubYearStart, renewalConfirmationOpen, justgoSyncHealth } from './membership.js';

const synced = { status: 'active', renewalMethod: 'justgo', justgoSyncStatus: 'synced', validUntil: '2027-06-01' };

test('the club year starts on 1 March', () => {
  assert.equal(clubYearStart(new Date(2026, 9, 11)).getTime(), new Date(2026, 2, 1).getTime());
  assert.equal(clubYearStart(new Date(2027, 1, 20)).getTime(), new Date(2026, 2, 1).getTime());
});

test('JustGo members are inactive from 1 March until the sync confirms them', () => {
  const day = new Date(2027, 2, 1, 1, 0);
  assert.equal(membershipActivity({ ...synced, lastJustgoSync: new Date(2027, 1, 28, 4, 0) }, day), 'awaiting-renewal');
  assert.equal(membershipActivity({ ...synced, lastJustgoSync: new Date(2027, 2, 1, 4, 0) }, new Date(2027, 2, 1, 5, 0)), 'active');
  assert.equal(membershipActivity(synced, day), 'awaiting-renewal', 'never synced means unconfirmed');
});

test('previously active JustGo members keep a 14-day access grace while confirmation is pending', () => {
  const member = { ...synced, validUntil: '2027-03-01', lastJustgoSync: new Date('2027-02-25T04:00:00Z'),
    justgoProfile: { membershipActive: true, suspended: false } };
  assert.equal(membershipActivity(member, new Date('2027-03-01T05:00:00Z')), 'active');
  assert.equal(membershipActivity(member, new Date('2027-03-14T05:00:00Z')), 'active');
  assert.equal(membershipActivity(member, new Date('2027-03-15T05:00:00Z')), 'expired');
  assert.equal(membershipActivity({ ...member, lastJustgoSync: new Date('2027-02-20T04:00:00Z') }, new Date('2027-03-01T05:00:00Z')), 'active',
    'a previously active member still gets the grace if the sync is already stale');
  assert.equal(membershipActivity({ ...member, justgoProfile: { membershipActive: false } }, new Date('2027-03-01T05:00:00Z')), 'awaiting-renewal',
    'a member not confirmed active last year does not receive access grace');
  assert.equal(membershipActivity({ ...member, status: 'Suspended' }, new Date('2027-03-01T05:00:00Z')), 'inactive');
});

test('a member confirmed this club year stays active all year', () => {
  assert.equal(membershipActivity({ ...synced, lastJustgoSync: new Date(2026, 3, 2) }, new Date(2026, 9, 11)), 'active');
});

test('website members and unlinked purchases are active by their paid-until date', () => {
  const website = { status: 'active', renewalMethod: 'website', justgoSyncStatus: 'pending', validUntil: '2027-03-01' };
  assert.equal(membershipActivity(website, new Date(2026, 9, 11)), 'active');
  assert.equal(membershipActivity(website, new Date(2027, 2, 1, 0, 1)), 'expired');
  assert.equal(membershipActivity({ ...website, justgoSyncStatus: 'synced', validUntil: '2028-03-01',
    lastJustgoSync: new Date(2027, 1, 28) }, new Date(2027, 2, 1, 0, 1)), 'active',
  'website-paid cover does not require a JustGo sync after 1 March');
});

test('an expired or cancelled record is never active, whatever the sync says', () => {
  assert.equal(membershipActivity({ ...synced, validUntil: '2020-03-01', lastJustgoSync: new Date() }, new Date()), 'expired');
  assert.equal(membershipActivity({ ...synced, status: 'cancelled', lastJustgoSync: new Date() }, new Date()), 'inactive');
});

test('a contact-only record never grants membership access, even if a sync wrote active status', () => {
  const now = new Date(2027, 2, 1, 5, 0);
  const contact = { ...synced, contactOnly: true, lastJustgoSync: new Date(2027, 2, 1, 4, 0) };
  assert.equal(membershipActivity(contact, now), 'inactive');
  assert.equal(membershipActivity({ ...contact, lifetimeMembership: { reason: 'Committee' } }, now), 'inactive');
  assert.equal(membershipActivity({ ...contact, contactOnly: false }, now), 'active');
});

test('the confirmation window covers the first two weeks of the club year', () => {
  assert.equal(renewalConfirmationOpen(new Date(2027, 2, 5)), true);
  assert.equal(renewalConfirmationOpen(new Date(2027, 2, 20)), false);
  assert.equal(renewalConfirmationOpen(new Date(2026, 9, 11)), false);
});

test('a lifetime membership is always active, even when JustGo has not confirmed it, unless revoked or not active', () => {
  const lifetime = { ...synced, validUntil: undefined, lifetimeMembership: { reason: 'Committee' } };
  assert.equal(membershipActivity(lifetime, new Date(2030, 2, 2)), 'active');
  assert.equal(membershipActivity({ ...lifetime, status: 'Suspended' }, new Date()), 'inactive');
  assert.equal(membershipActivity({ ...lifetime, membershipAccessEndsAt: new Date(2020, 0, 1) }, new Date()), 'inactive');
});

test('Firestore timestamps and millisecond values are understood', () => {
  const stamp = { toMillis: () => new Date(2027, 5, 1).getTime() };
  assert.equal(membershipActivity({ ...synced, validUntil: stamp, lastJustgoSync: new Date(2026, 4, 1).getTime() }, new Date(2026, 6, 1)), 'active');
});

test('the weekly JustGo sync counts as stopped when no run has completed for eight days', () => {
  const now = new Date('2026-10-10T12:00:00Z');
  assert.deepEqual(justgoSyncHealth(undefined, now), { lastSuccessAt: null, healthy: false });
  assert.equal(justgoSyncHealth({ lastSuccessAt: new Date('2026-10-03T02:00:00Z') }, now).healthy, true, 'a week since the last run is normal');
  assert.equal(justgoSyncHealth({ lastSuccessAt: { toMillis: () => Date.parse('2026-10-02T11:00:00Z') } }, now).healthy, false);
});
