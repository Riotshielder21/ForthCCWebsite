import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDetailsUpdate, changedFields, managedByJustgo, contactReviewComplete, importedReviewDescription, missingMemberDetails } from './myDetails.js';

test('contact updates need phone and address, and an emergency contact when the household has one', () => {
  const body = { phone: ' 07911 123456 ', address: '1 Road', postcode: 'eh1 1aa', emergencyContact: { name: 'Bo', relationship: 'Friend', phone: '07911 123457' }, email: 'ignored@example.test' };
  assert.deepEqual(validateDetailsUpdate(body, { emergencyContact: {} }).value,
    { phone: '+447911123456', address: '1 Road', postcode: 'EH1 1AA', emergencyContact: { name: 'Bo', relationship: 'Friend', phone: '+447911123457' } });
  assert.equal(validateDetailsUpdate(body, { emergencyContact: null }).value.emergencyContact, undefined, 'junior households use the guardian');
  assert.ok(validateDetailsUpdate({ ...body, phone: '' }, {}).error);
  assert.ok(validateDetailsUpdate({ ...body, emergencyContact: { name: 'Bo' } }, { emergencyContact: {} }).error);
});

test('only changed field names are audited', () => {
  assert.deepEqual(changedFields({ phone: '1', address: 'a' }, { phone: '2', address: 'a' }), ['phone']);
});

test('contact review is complete only after contact and emergency details are valid', () => {
  const household = { phone: '07911 123456', address: '1 Road', postcode: 'EH1 1AA',
    emergencyContact: { name: 'Bo', relationship: 'Friend', phone: '' } };
  const member = { dob: '1990-01-01', importReview: { contactUnconfirmed: true } };
  assert.equal(contactReviewComplete(member, household), false);
  const fixed = { ...member, emergencyContact: { name: 'Bo', relationship: 'Friend', phone: '07911 123457' } };
  assert.equal(contactReviewComplete(fixed, household), true);
  assert.equal(contactReviewComplete({ ...fixed, importReview: { contactUnconfirmed: true, guardianUnconfirmed: true } }, household), false);
  assert.equal(contactReviewComplete(fixed, { ...household, postcode: '' }), false);
  assert.equal(validateDetailsUpdate({ phone: household.phone, address: household.address, postcode: household.postcode }, household).error, undefined);
});

test('import review descriptions identify the specific missing or conflicting fields', () => {
  const member = { membershipTier: 'adult', importReview: { dateOfBirthUnconfirmed: true, sourceDateOfBirth: '2026-01-01', contactUnconfirmed: true } };
  const text = importedReviewDescription(member, { phone: '', address: '', postcode: '', emergencyContact: { name: 'Bo', relationship: 'Friend', phone: '' } });
  assert.match(text, /2026-01-01.*adult ticket/);
  assert.match(text, /Contact phone/);
  assert.match(text, /Address is missing/);
  assert.match(text, /Postcode/);
  assert.match(text, /Emergency contact phone/);
  assert.match(importedReviewDescription({ importReview: { identityUnconfirmed: true } }), /junior name is unconfirmed/i);
  assert.match(importedReviewDescription({ importReview: { dateOfBirthUnconfirmed: true, sourceAge: '16-17 years' } }), /Source age band: 16-17 years/);
});

test('missing member-provided details are prompted without treating an adult as needing a parent', () => {
  const household = { phone: '07911 123456', address: '1 Road', postcode: 'EH1 1AA',
    emergencyContact: { name: 'Bo', relationship: 'Friend', phone: '07911 123457' } };
  const member = { membershipTier: 'adult', dob: '1990-01-01' };
  assert.deepEqual(missingMemberDetails(member, household), ['swimming ability', 'medical or support information', 'sex answer']);
  assert.deepEqual(missingMemberDetails({ ...member, swimming: 'basic', medicalReviewedAt: 1, sex: 'prefer-not-to-say' }, household), []);
  assert.deepEqual(missingMemberDetails({ ...member, contactOnly: true, importReview: { dateOfBirthUnconfirmed: true } }, household), []);
});

test('JustGo-managed members update their details in JustGo', () => {
  assert.equal(managedByJustgo({ justgoSyncStatus: 'synced' }), true);
  assert.equal(managedByJustgo({ renewalMethod: 'justgo' }), true);
  assert.equal(managedByJustgo({ renewalMethod: 'website', justgoSyncStatus: 'pending' }), false);
});
