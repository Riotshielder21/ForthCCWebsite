import { isValidPersonName, normalisePhoneNumber, normaliseUkPostcode } from './personalDetails.js';
import { memberIsJunior } from './households.js';
import { SWIMMING_LEVELS } from './checkout.js';
import { isSexOption } from './sex.js';

const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export const validateEmergencyContact = (contact = {}) => {
  if (typeof contact.name === 'string' && contact.name.length > 120) return { error: 'Emergency contact name must be 120 characters or fewer.' };
  if (typeof contact.relationship === 'string' && contact.relationship.length > 60) return { error: 'Emergency contact relationship must be 60 characters or fewer.' };
  if (typeof contact.phone === 'string' && contact.phone.length > 40) return { error: 'Emergency contact phone number must be 40 characters or fewer.' };
  const phone = normalisePhoneNumber(text(contact.phone, 40));
  const value = { name: text(contact.name, 120), relationship: text(contact.relationship, 60), phone: phone || text(contact.phone, 40) };
  if (!value.name || !value.relationship || !value.phone) return { error: 'Enter the emergency contact name, relationship and phone.' };
  if (!isValidPersonName(value.name)) return { error: 'Enter a valid emergency contact name.' };
  if (!phone) return { error: 'Enter a valid emergency contact phone number.' };
  return { value };
};

/** Self-service contact changes. Names and dates of birth stay with staff; email changes are confirmed separately. */
export const validateDetailsUpdate = (body, household) => {
  if (typeof body?.phone === 'string' && body.phone.length > 40) return { error: 'Phone number must be 40 characters or fewer.' };
  if (typeof body?.address === 'string' && body.address.length > 300) return { error: 'Address must be 300 characters or fewer.' };
  if (typeof body?.postcode === 'string' && body.postcode.length > 12) return { error: 'Postcode must be 12 characters or fewer.' };
  const phone = normalisePhoneNumber(text(body?.phone, 40));
  const postcode = normaliseUkPostcode(text(body?.postcode, 12));
  const value = { phone: phone || text(body?.phone, 40), address: text(body?.address, 300), postcode: postcode || text(body?.postcode, 12) };
  if (!phone) return { error: 'Enter a valid phone number.' };
  if (!value.address) return { error: 'Enter the address.' };
  if (!postcode) return { error: 'Enter a valid UK postcode.' };
  if (household?.emergencyContact && Object.hasOwn(body || {}, 'emergencyContact')) {
    const contact = validateEmergencyContact(body?.emergencyContact || {});
    if (contact.error) return contact;
    value.emergencyContact = contact.value;
  }
  return { value };
};

export const contactReviewComplete = (member, household) => {
  if (!member?.importReview?.contactUnconfirmed || member.importReview.guardianUnconfirmed) return false;
  if (validateDetailsUpdate(household, null).error) return false;
  const emergency = member.emergencyContact || household.emergencyContact || (memberIsJunior(member)
    ? { name: household.contactName, relationship: household.contactRelationship, phone: household.phone } : null);
  return !validateEmergencyContact(emergency || {}).error;
};

export const importedIdentityNeedsStaff = (member) => Boolean(member?.contactOnly && (member.importReview?.identityUnconfirmed
  || member.importReview?.dateOfBirthUnconfirmed || member.importReview?.emailUnconfirmed || member.importReview?.guardianUnconfirmed));

export const missingMemberDetails = (member, household = {}) => {
  if (!member || importedIdentityNeedsStaff(member)) return [];
  const missing = [];
  if (!normalisePhoneNumber(household.phone || '')) missing.push('phone');
  if (!String(household.address || '').trim()) missing.push('address');
  if (!normaliseUkPostcode(household.postcode || '')) missing.push('postcode');
  const emergency = member.emergencyContact || (memberIsJunior(member)
    ? { name: household.contactName, relationship: household.contactRelationship, phone: household.phone } : household.emergencyContact);
  if (validateEmergencyContact(emergency || {}).error) missing.push('emergency contact');
  if (!SWIMMING_LEVELS.some(([value]) => value === member.swimming)) missing.push('swimming ability');
  if (!String(member.medical || '').trim() && !member.medicalReviewedAt) missing.push('medical or support information');
  if (!isSexOption(member.sex)) missing.push('sex answer');
  return missing;
};

export const importedReviewDescription = (member, household = {}) => {
  const review = member?.importReview || {};
  const details = [];
  if (review.identityUnconfirmed) details.push('The junior name is unconfirmed; the ticket uses the purchaser’s name.');
  if (review.dateOfBirthUnconfirmed) details.push(review.sourceDateOfBirth
    ? `Reported date of birth ${review.sourceDateOfBirth} is invalid or does not match the ${member.membershipTier || ''} ticket.`
    : `Date of birth was not provided.${review.sourceAge ? ` Source age band: ${review.sourceAge}.` : ''}`);
  if (review.emailUnconfirmed) details.push('Email is missing or invalid.');
  if (review.guardianUnconfirmed) details.push('Confirm the guardian and the different contact numbers.');
  if (review.contactUnconfirmed) {
    if (!normalisePhoneNumber(household.phone || '')) details.push('Contact phone is missing or unverified.');
    if (!String(household.address || '').trim()) details.push('Address is missing.');
    if (!normaliseUkPostcode(household.postcode || '')) details.push('Postcode is missing or invalid.');
    const emergency = member.emergencyContact || household.emergencyContact || {};
    if (!emergency.name || !emergency.relationship) details.push('Emergency contact name or relationship is missing.');
    if (!normalisePhoneNumber(emergency.phone || '')) details.push('Emergency contact phone is missing or invalid.');
    if (!details.length) details.push('Contact details need checking.');
  }
  return details.join(' ');
};

/** Field names that differ, for the audit record (values are not copied into the audit). */
export const changedFields = (before, after) => Object.keys(after)
  .filter((key) => JSON.stringify(before?.[key] ?? null) !== JSON.stringify(after[key]));

export const managedByJustgo = (member) => member?.justgoSyncStatus === 'synced' || member?.renewalMethod === 'justgo';
