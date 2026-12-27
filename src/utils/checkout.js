import { productMembershipRule } from './catalogue.js';
import { clubYearDates, clubYearOf } from './clubYear.js';
import {
  isValidPersonName, normaliseAffiliationNumber, normaliseName as normalisePersonName, normalisePhoneNumber, normaliseUkPostcode
} from './personalDetails.js';
import { DISCLAIMER, PHOTO_CONSENT, tickWording } from '../constants/consentWording.js';
import { isSexOption } from './sex.js';
// The full wording ticked: changing either is recorded as the next policy version after release.
export const DISCLAIMER_TEXT = tickWording(DISCLAIMER);
export const PHOTO_CONSENT_TEXT = tickWording(PHOTO_CONSENT);
export const SWIMMING_LEVELS = [
  ['non-swimmer', 'Non-swimmer'],
  ['basic', 'Can swim a short distance'],
  ['confident', 'Confident swimmer']
];
export const FAMILY_MAX = 5;
export const FAMILY_ADULT_MAX = 2;
export const FAMILY_DEFAULT = 3;

export const needsPerson = (item) => item.type !== 'voucher' && item.type !== 'external' && item.category !== 'MERCHANDISE';
export const isMembership = (item) => item.category === 'MEMBERSHIP';
export const isFamilyMembership = (item) => item.membershipTier === 'family';

export const blankPerson = (id) => ({
  id, lineIds: [], returning: false, junior: false, firstName: '', lastName: '', dob: '', email: '', phone: '', address: '', postcode: '',
  affiliationNumber: '', sex: '', swimming: '', medical: '', photoConsent: false, disclaimerAccepted: false,
  emergencyContact: { name: '', phone: '', relationship: '' },
  guardian: { name: '', phone: '', email: '', relationship: '', address: '', postcode: '' }
});

export const ageOn = (dob, now = new Date()) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob || '');
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const birth = new Date(year, month - 1, day);
  if (birth.getFullYear() !== year || birth.getMonth() !== month - 1 || birth.getDate() !== day || birth > now) return null;
  let age = now.getFullYear() - year;
  if (now.getMonth() < month - 1 || (now.getMonth() === month - 1 && now.getDate() < day)) age -= 1;
  return age;
};

// Junior or adult comes from the membership held, never from the date of birth, so the form does not change while a date is typed.
// Family memberships (and add-ons for existing members) use the person's own choice.
export const personKind = (person, lines) => {
  const tiers = person.lineIds.map((id) => lines.find((line) => line.lineId === id)?.membershipTier);
  if (tiers.includes('junior')) return 'junior';
  if (tiers.includes('adult')) return 'adult';
  return person.junior === true ? 'junior' : 'adult';
};

export const contactEmail = (person) =>
  String((person.junior ? person.guardian?.email : person.email) || '').trim().toLowerCase();

const holdsEquivalent = (person, line, lines) => person.lineIds.some((id) => {
  const held = lines.find((candidate) => candidate.lineId === id);
  return held && (isMembership(line) ? isMembership(held) : held.id === line.id);
});

// Keeps every per-person basket line assigned to a person, creating people as needed.
export const assignLines = (people, lines, makeId) => {
  const personLines = lines.filter(needsPerson);
  const valid = new Set(personLines.map((line) => line.lineId));
  // A person goes with the membership they were created for, even if already filled in; their add-ons are reassigned below.
  // People with no basket items go too, unless they were added by hand and are still waiting for one.
  const keepsMembership = (person) => person.lineIds.some((id) => isMembership(lines.find((line) => line.lineId === id)));
  const next = people
    .map((person) => ({ ...person, lineIds: person.lineIds.filter((id) => valid.has(id)) }))
    .filter((person) => person.manual === true || (person.lineIds.length > 0 && !(person.ownsMembership && !keepsMembership(person))));
  const assigned = new Set(next.flatMap((person) => person.lineIds));
  for (const line of personLines) {
    if (assigned.has(line.lineId)) continue;
    let target = next.find((person) => !holdsEquivalent(person, line, lines));
    const created = !target;
    if (created) {
      target = blankPerson(makeId());
      next.push(target);
    }
    target.lineIds = [...target.lineIds, line.lineId];
    // Only someone created for the membership leaves with it; a person already filled in for an add-on stays.
    if (isMembership(line) && created) target.ownsMembership = true;
    assigned.add(line.lineId);
    // A new family membership starts as two adults and a child; later edits are never reseeded.
    if (isFamilyMembership(line)) {
      for (let seat = 1; seat < FAMILY_DEFAULT; seat += 1) next.push({ ...blankPerson(makeId()), lineIds: [line.lineId], ownsMembership: true, junior: seat >= 2 });
    }
  }
  return next;
};

export const addFamilyMember = (people, familyLineId, makeId) => {
  if (people.filter((person) => person.lineIds.includes(familyLineId)).length >= FAMILY_MAX) return people;
  return [...people, { ...blankPerson(makeId()), lineIds: [familyLineId], ownsMembership: true, junior: true }];
};

export const assignLine = (people, lineId, personId) => people.map((person) => {
  const without = person.lineIds.filter((id) => id !== lineId);
  return { ...person, lineIds: person.id === personId ? [...without, lineId] : without };
});

export const toggleFamilyLine = (people, lineId, personId) => people.map((person) => person.id === personId
  ? { ...person, lineIds: person.lineIds.includes(lineId) ? person.lineIds.filter((id) => id !== lineId) : [...person.lineIds, lineId] }
  : person);

export const returningVerificationMatches = (person, email) => !person.returning || Boolean(
  person.verifiedDob && person.verifiedDob === person.dob
  && person.verifiedEmail === email.trim().toLowerCase()
  && person.verifiedName === normaliseName(`${person.firstName} ${person.lastName}`)
);

// Boxes ticked from the matched record go with the match, so they never carry over to someone else.
export const invalidatePersonVerification = (person) => ({
  ...person, verifiedDob: '', verifiedEmail: '', verifiedName: '', volunteerPreview: null, tripHeld: [], sex: '', needsContactReview: false,
  ...(person.prefill ? { prefill: null, disclaimerAccepted: false, photoConsent: false } : {})
});

// Item assignments have their own step; person steps validate details and the applicable family/tier rules.
export const checkoutStepSnapshot = (step, email, people, lines) => {
  if (step === 'email') return JSON.stringify(email);
  if (step === 'assign') return JSON.stringify({
    lines: lines.map((line) => line.lineId),
    people: people.map(({ id, lineIds, ownKitLineIds }) => ({ id, lineIds, ownKitLineIds }))
  });
  const person = people.find((candidate) => step === `person:${candidate.id}`);
  if (!person) return null;
  const familyLine = person.lineIds.map((id) => lines.find((line) => line.lineId === id)).find(isFamilyMembership);
  return JSON.stringify(people.filter((candidate) => candidate.id === person.id || (familyLine && candidate.lineIds.includes(familyLine.lineId)))
    .map((candidate) => {
      const { lineIds, ownKitLineIds, ...details } = candidate;
      return { ...details, role: familyRole(candidate, people, lines), kind: resolvedKind(candidate, people, lines) };
    }));
};

/** A returning member's name came from our records, so it stays masked (`J*** S***`) unless the date of birth that unlocked it is entered. */
export const displayName = (person) => {
  const name = [person?.firstName, person?.lastName].filter(Boolean).join(' ');
  if (!person?.returning || (person.verifiedDob && person.dob === person.verifiedDob)) return name;
  return name.split(/\s+/).filter(Boolean).map((word) => `${word[0]}***`).join(' ');
};

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

const sanitizePhone = (value) => {
  const phone = text(value, 40);
  return normalisePhoneNumber(phone) || phone;
};

const sanitizePostcode = (value) => {
  const postcode = text(value, 12);
  return normaliseUkPostcode(postcode) || postcode;
};

export const sanitizePerson = (person) => ({
  id: text(person?.id, 64),
  lineIds: Array.isArray(person?.lineIds)
    ? person.lineIds.filter((id) => typeof id === 'string').map((id) => id.slice(0, 64))
    : [],
  returning: person?.returning === true,
  junior: person?.junior === true,
  firstName: normalisePersonName(text(person?.firstName, 80)),
  lastName: normalisePersonName(text(person?.lastName, 80)),
  dob: text(person?.dob, 10),
  email: text(person?.email, 254).toLowerCase(),
  phone: sanitizePhone(person?.phone),
  address: text(person?.address, 300),
  postcode: sanitizePostcode(person?.postcode),
  affiliationNumber: text(person?.affiliationNumber, 40),
  recoveryToken: text(person?.recoveryToken, 64),
  ...(isSexOption(person?.sex) ? { sex: person.sex } : {}),
  swimming: text(person?.swimming, 20),
  medical: text(person?.medical, 1000),
  photoConsent: person?.photoConsent === true,
  disclaimerAccepted: person?.disclaimerAccepted === true,
  ownKitLineIds: Array.isArray(person?.ownKitLineIds)
    ? person.ownKitLineIds.filter((id) => typeof id === 'string').map((id) => id.slice(0, 64)).slice(0, 20)
    : [],
  emergencyContact: {
    name: normalisePersonName(text(person?.emergencyContact?.name, 120)),
    phone: sanitizePhone(person?.emergencyContact?.phone),
    relationship: text(person?.emergencyContact?.relationship, 60)
  },
  guardian: {
    name: normalisePersonName(text(person?.guardian?.name, 120)),
    phone: sanitizePhone(person?.guardian?.phone),
    email: text(person?.guardian?.email, 254).toLowerCase(),
    relationship: text(person?.guardian?.relationship, 60),
    address: text(person?.guardian?.address, 300),
    postcode: sanitizePostcode(person?.guardian?.postcode)
  }
});

const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

const PERSON_TEXT_FIELDS = {
  firstName: ['first name', 80], lastName: ['last name', 80], dob: ['date of birth', 10],
  email: ['email', 254], phone: ['phone number', 40], address: ['address', 300], postcode: ['postcode', 12],
  affiliationNumber: ['Paddle Scotland number', 40], recoveryToken: ['membership recovery token', 64], swimming: ['swimming ability', 20], medical: ['medical notes', 1000]
};
const CONTACT_TEXT_FIELDS = {
  name: ['name', 120], phone: ['phone number', 40], relationship: ['relationship', 60],
  email: ['email', 254], address: ['address', 300], postcode: ['postcode', 12]
};

/** Reject malformed raw API values before sanitization can turn them into blanks or truncate them. */
export const personInputErrors = (people) => {
  if (!Array.isArray(people)) return ['Add the details for each person in your basket.'];
  const errors = [];
  people.forEach((person, index) => {
    const label = `Person ${index + 1}`;
    if (!person || typeof person !== 'object' || Array.isArray(person)) {
      errors.push(`${label}: invalid details.`);
      return;
    }
    if (person.sex !== undefined && person.sex !== '' && !isSexOption(person.sex)) {
      errors.push(`${label}: choose a listed option for Sex or leave it blank.`);
    }
    for (const [field, [description, max]] of Object.entries(PERSON_TEXT_FIELDS)) {
      if (person[field] === undefined) continue;
      if (typeof person[field] !== 'string') errors.push(`${label}: ${description} must be text.`);
      else if (person[field].length > max) errors.push(`${label}: ${description} must be ${max} characters or fewer.`);
    }
    for (const group of ['emergencyContact', 'guardian']) {
      if (person[group] === undefined) continue;
      if (!person[group] || typeof person[group] !== 'object' || Array.isArray(person[group])) {
        errors.push(`${label}: ${group === 'guardian' ? 'parent/guardian' : 'emergency contact'} details are invalid.`);
        continue;
      }
      for (const [field, [description, max]] of Object.entries(CONTACT_TEXT_FIELDS)) {
        if (person[group][field] === undefined) continue;
        if (typeof person[group][field] !== 'string') errors.push(`${label}: ${group === 'guardian' ? 'parent/guardian' : 'emergency contact'} ${description} must be text.`);
        else if (person[group][field].length > max) errors.push(`${label}: ${group === 'guardian' ? 'parent/guardian' : 'emergency contact'} ${description} must be ${max} characters or fewer.`);
      }
    }
  });
  return errors;
};

// The first age-related problem for a person, or '' (also shown inline next to the date of birth).
export const ageProblem = (person, lines, role = null, now = new Date()) => {
  const age = ageOn(person.dob, now);
  if (age === null) return '';
  const tiers = person.lineIds.map((id) => lines.find((line) => line.lineId === id)?.membershipTier);
  if (role === 'primary' && age < 18) return 'The family contact must be an adult (18 or over).';
  if (tiers.includes('junior') && !(age >= 8 && age < 18)) return 'Junior membership is for ages 8-17.';
  if (tiers.includes('adult') && age < 18) return 'Adult membership is for ages 18 and over.';
  if (role !== 'primary' && !tiers.some((tier) => ['junior', 'adult'].includes(tier))) {
    const kind = personKind(person, lines);
    if (kind === 'junior' && age >= 18) return 'Only people under 18 can be registered as juniors.';
    if (kind === 'adult' && age < 18) return 'Choose "Under 18" for anyone under 18.';
  }
  return '';
};

// The first person on a family membership gives the contact details the whole family shares.
export const familyRole = (person, people, lines) => {
  const line = person.lineIds.map((id) => lines.find((candidate) => candidate.lineId === id)).find((candidate) => candidate && isFamilyMembership(candidate));
  if (!line) return null;
  return people.find((candidate) => candidate.lineIds.includes(line.lineId))?.id === person.id ? 'primary' : 'member';
};

export const resolvedKind = (person, people, lines) => familyRole(person, people, lines) === 'primary' ? 'adult' : personKind(person, lines);

// Family members copy the primary's contact details; children are noted as having their parents as emergency contact.
export const withFamilyContacts = (people, lines) => people.map((person) => {
  const role = familyRole(person, people, lines);
  if (!role) return person;
  const familyLine = person.lineIds.map((id) => lines.find((line) => line.lineId === id)).find((line) => line && isFamilyMembership(line));
  if (role === 'primary') return { ...person, familyGroup: familyLine.lineId };
  const primary = people.find((candidate) => candidate.lineIds.includes(familyLine.lineId));
  const contact = { phone: primary.phone, email: primary.email, address: primary.address, postcode: primary.postcode };
  return {
    ...person, ...contact, familyGroup: familyLine.lineId, emergencyContact: primary.emergencyContact,
    guardian: { name: `${primary.firstName} ${primary.lastName}`.trim(), relationship: 'Parent', ...contact },
    ...(person.junior ? { emergencyNote: 'Parents are the emergency contact' } : {})
  };
});

// Detail problems for one person. Returning members need not re-enter contact details. Family members share the
// primary's contact details.
export const personDetailErrors = (person, label, lines, now = new Date(), role = null) => {
  const errors = [];
  if (!person.firstName || !person.lastName) errors.push(`${label}: first and last name are required.`);
  else if (!person.returning && !isValidPersonName(person.firstName)) errors.push(`${label}: enter a valid first name using letters, spaces, apostrophes or hyphens.`);
  else if (!person.returning && !isValidPersonName(person.lastName)) errors.push(`${label}: enter a valid last name using letters, spaces, apostrophes or hyphens.`);
  if (person.affiliationNumber && normaliseAffiliationNumber(person.affiliationNumber) === null) {
    errors.push(`${label}: Paddle Scotland number must be a number from 1 to 999999.`);
  }
  const age = ageOn(person.dob, now);
  if (age === null) errors.push(`${label}: enter a valid date of birth.`);
  if (!person.disclaimerAccepted) errors.push(`${label}: the disclaimer must be accepted.`);
  const kind = role === 'primary' ? 'adult' : personKind(person, lines);
  const problem = ageProblem(person, lines, role, now);
  if (problem) errors.push(`${label}: ${problem.charAt(0).toLowerCase()}${problem.slice(1)}`);
  if (!person.returning && !SWIMMING_LEVELS.some(([value]) => value === person.swimming)) errors.push(`${label}: choose a swimming ability.`);
  if (!person.returning && role !== 'member') {
    if (kind === 'junior') {
      const { name, phone, email, address, postcode } = person.guardian;
      if (!name || !person.guardian.relationship || !phone || !address || !postcode || !EMAIL.test(email)) errors.push(`${label}: parent/guardian name, relationship, phone, email, address and postcode are required.`);
      if (name && !isValidPersonName(name)) errors.push(`${label}: enter a valid parent/guardian name.`);
      if (phone && !normalisePhoneNumber(phone)) errors.push(`${label}: enter a valid parent/guardian phone number.`);
      if (postcode && !normaliseUkPostcode(postcode)) errors.push(`${label}: enter a valid UK postcode for the parent/guardian.`);
    } else {
      if (!person.phone) errors.push(`${label}: phone number is required.`);
      if (!person.address || !person.postcode) errors.push(`${label}: address and postcode are required.`);
      if (person.phone && !normalisePhoneNumber(person.phone)) errors.push(`${label}: enter a valid phone number.`);
      if (person.postcode && !normaliseUkPostcode(person.postcode)) errors.push(`${label}: enter a valid UK postcode.`);
      if (!EMAIL.test(person.email)) errors.push(`${label}: a valid email is required.`);
      if (!person.emergencyContact.name || !person.emergencyContact.relationship || !person.emergencyContact.phone) errors.push(`${label}: emergency contact name, relationship and phone are required.`);
      if (person.emergencyContact.name && !isValidPersonName(person.emergencyContact.name)) errors.push(`${label}: enter a valid emergency contact name.`);
      if (person.emergencyContact.phone && !normalisePhoneNumber(person.emergencyContact.phone)) errors.push(`${label}: enter a valid emergency contact phone number.`);
    }
  }
  return errors;
};

// Returns human-readable problems; an empty array means the details are complete.
export const validateCheckout = ({ lines, people, now = new Date() }) => {
  const errors = [];
  const inputErrors = personInputErrors(people);
  errors.push(...inputErrors);
  if (inputErrors.length) return errors;
  const personLines = lines.filter(needsPerson);
  const lineMap = new Map(lines.map((line) => [line.lineId, line]));
  const ids = new Set();
  people.forEach((person, index) => {
    const label = `Person ${index + 1}`;
    if (!person.id || ids.has(person.id)) errors.push(`${label}: invalid entry.`);
    ids.add(person.id);
    if (!person.lineIds.length) errors.push(`${label}: has no items. Remove them or assign an item.`);
    if (person.lineIds.some((id) => !lineMap.has(id) || !needsPerson(lineMap.get(id)))) errors.push(`${label}: assigned an invalid item.`);
    errors.push(...personDetailErrors(person, label, lines, now, familyRole(person, people, lines)));
  });
  for (const line of personLines) {
    const holders = people.filter((person) => person.lineIds.includes(line.lineId));
    if (isFamilyMembership(line)) {
      if (holders.length < 1 || holders.length > FAMILY_MAX) errors.push(`${line.name}: assign 1 to ${FAMILY_MAX} people.`);
      if (holders.filter((person) => resolvedKind(person, people, lines) === 'adult').length > FAMILY_ADULT_MAX) errors.push(`${line.name}: a family can have at most ${FAMILY_ADULT_MAX} adults.`);
    } else if (holders.length !== 1) {
      errors.push(`${line.name}: assign to exactly one person.`);
    }
  }
  return errors;
};

// Membership lines never need one. Events, services and subscriptions follow their membership rule; anything else does.
export const lineMembershipRule = (line) => isMembership(line) ? null : productMembershipRule(line) || 'required';
export const requiresMembership = (line) => !isMembership(line) && lineMembershipRule(line) === 'required';
export const grantsMembership = (line) => !isMembership(line) && lineMembershipRule(line) === 'included';

// People buying items that need membership who have no membership line (or membership-included item) of their own.
// Lines are per club year (see expandClubYearLines): a next-year add-on needs a next-year membership. Once this year's
// membership is no longer sold (from 8 February), next year's membership in the basket also covers this year's items.
const partOf = (line) => line.clubYearPart === 'next' ? 'next' : 'this';
export const membershipPartsNeeded = (lines, person, now = new Date()) => {
  const held = person.lineIds.map((id) => lines.find((line) => line.lineId === id)).filter(Boolean);
  const covered = new Set(held.filter((line) => isMembership(line) || grantsMembership(line)).map(partOf));
  if (covered.has('next') && now >= clubYearDates(clubYearOf(now)).membershipSaleEnds) covered.add('this');
  return [...new Set(held.filter(requiresMembership).map(partOf))].filter((part) => !covered.has(part));
};
export const peopleNeedingMembership = (lines, people, now = new Date()) => people.filter((person) => membershipPartsNeeded(lines, person, now).length > 0);

// People who become members through a membership-included item rather than a membership line for the same club year.
export const peopleGrantedMembership = (lines, people) => people.filter((person) => {
  const held = person.lineIds.map((id) => lines.find((line) => line.lineId === id)).filter(Boolean);
  const bought = new Set(held.filter(isMembership).map(partOf));
  return held.some((line) => grantsMembership(line) && !bought.has(partOf(line)));
});

export const normaliseName = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
const recordName = (record) => normaliseName(`${record.firstName || ''} ${record.lastName || ''}`);

export const importReviewRequiresStaff = (person, records, matchedId, householdIds = []) => {
  const name = normaliseName(`${person.firstName || ''} ${person.lastName || ''}`);
  const email = contactEmail(person);
  return records.some((record) => {
    const review = record.importReview || {};
    if (record.contactOnly !== true || !(review.identityUnconfirmed || review.dateOfBirthUnconfirmed || review.emailUnconfirmed || review.guardianUnconfirmed)) return false;
    if (matchedId === record.id) return true;
    if (review.emailUnconfirmed && name && recordName(record) === name) return true;
    if (matchedId) return false;
    const sameContact = (email && normaliseName(record.email) === email) || householdIds.includes(record.householdId);
    return Boolean(sameContact && (review.identityUnconfirmed || (name && recordName(record) === name)));
  });
};

const bestRecord = (records, now) => records.find((record) => record.status === 'active' && !(record.validUntil && record.validUntil <= now)) || records[0] || null;

// Email addresses are shared (families, guardians), so a match needs the date of birth and name too.
// Membership number is primary but must agree with the date of birth and email when the record has them.
// `conflict` means the same name is on this email with another date of birth: likely a typo, not a new person.
export const matchMembership = (person, { byNumber = [], byEmail = [] }, now = Date.now()) => {
  if (person.affiliationNumber && byNumber.length) {
    const email = contactEmail(person);
    const agreeing = byNumber.filter((record) => (!record.dob || record.dob === person.dob) && (!record.email || !email || record.email === email));
    if (!agreeing.length) return { match: null, conflict: byNumber[0], reason: 'number' };
    return { match: bestRecord(agreeing, now), conflict: null };
  }
  const name = normaliseName(`${person.firstName} ${person.lastName}`);
  const sameDob = byEmail.filter((record) => record.dob === person.dob && (!recordName(record) || recordName(record) === name));
  if (sameDob.length) return { match: bestRecord(sameDob, now), conflict: null };
  const conflict = byEmail.find((record) => recordName(record) === name && record.dob !== person.dob);
  return { match: null, conflict: conflict || null, reason: conflict ? 'dob' : undefined };
};

export const DRAFT_KEY = 'fcc-checkout-draft';

// sessionStorage keeps personal data in this tab only and drops it when the tab closes.
export const DRAFT_MAX_AGE = 2 * 60 * 60 * 1000;

export const loadDraft = (storage = globalThis.sessionStorage, now = Date.now()) => {
  try {
    const draft = JSON.parse(storage?.getItem(DRAFT_KEY) || 'null');
    if (!draft || !Array.isArray(draft.people)) return null;
    return typeof draft.savedAt === 'number' && now - draft.savedAt > DRAFT_MAX_AGE ? null : draft;
  } catch {
    return null;
  }
};
export const saveDraft = (draft, storage = globalThis.sessionStorage) => {
  try { storage?.setItem(DRAFT_KEY, JSON.stringify({ ...draft, savedAt: Date.now() })); } catch { /* storage unavailable */ }
};
export const clearDraft = (storage = globalThis.sessionStorage) => {
  try { storage?.removeItem(DRAFT_KEY); } catch { /* storage unavailable */ }
};

/** A saved basket's lines that `products` has, in order, and whether every line was found. */
export const restoreDraftLines = (draftLines, products, toLine) => {
  const lines = (Array.isArray(draftLines) ? draftLines : []).map((line) => {
    const product = products.find((candidate) => candidate.id === line?.id);
    return product ? toLine(product, line) : null;
  });
  return { lines: lines.filter(Boolean), complete: lines.every(Boolean) };
};
