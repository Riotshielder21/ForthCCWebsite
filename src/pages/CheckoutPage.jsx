import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import {
  addFamilyMember, assignLine, blankPerson, isFamilyMembership, isMembership, needsPerson, familyRole, resolvedKind, FAMILY_ADULT_MAX,
  displayName, normaliseName, personDetailErrors, ageProblem, FAMILY_MAX, SWIMMING_LEVELS, requiresMembership, grantsMembership,
  returningVerificationMatches, invalidatePersonVerification, checkoutStepSnapshot, validateCheckout
} from '../utils/checkout';
import { apiUrl, apiFetch } from '../utils/api';
import { tripDiscountText } from '../utils/tripDiscount';
import { bundleTermLabel, groupBundleLines } from '../utils/bundles';
import { clubYearOf } from '../utils/clubYear';

const money = (value) => `£${value.toFixed(2)}`;
import { noticeVersionMap } from '../utils/notices';
import { applyConsentPrefill, sameNoticeVersions } from '../utils/consents';
import { watchPublishedNotices } from '../utils/noticesClient';
import { useConsentWording } from '../utils/consentWordingClient';
import { PolicyTick } from '../components/NoticeDocument';
import { SEX_OPTIONS } from '../utils/sex';
import MembershipRecovery from '../components/MembershipRecovery';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function CheckoutPage({ lines, people, onPeopleChange, email, onEmailChange, serverErrors, focusPersonId, busy, total, pricedItems = [], tripDiscounts = [], membershipAutoRenew = true, onMembershipAutoRenewChange, onBack, onReset, onPay, makeId, labels = {},
  replacementToken = '', replacementOffer = null, replacementOfferError = '', replacementCandidates = [], replacementLineId = '', replacement = null, replacementNeedsNewEmail = false, onReplacementConfirmNewEmail, onReplacementLineChange, onReplacementOfferRetry }) {
  const { disclaimer: DISCLAIMER, photoVideo: PHOTO_CONSENT } = useConsentWording();
  const text = { back: 'Back to basket', review: 'Review and pay', submit: 'Continue to payment', submitting: 'Starting payment…', ...labels };
  const addOnLines = lines.filter((line) => needsPerson(line) && !isMembership(line));
  const openToNonMembers = addOnLines.some((line) => !requiresMembership(line));
  const [stepKey, setStepKey] = useState('email');
  const [errors, setErrors] = useState([]);
  const [emailKnown, setEmailKnown] = useState(false);
  // Per person: the date of birth typed to unlock matching names, and what the lookup found.
  const [dobChecks, setDobChecks] = useState({});
  const [checking, setChecking] = useState(false);
  const [recoveryPersonId, setRecoveryPersonId] = useState('');
  const validatedSteps = useRef({});
  const lookupVersion = useRef(0);
  const receiptEmailCopied = useRef(false);
  const [noticeState, setNoticeState] = useState({ notices: null, error: '' });
  // The tick belongs to the exact versions shown; a notice published or changed meanwhile clears it. Until it is
  // touched (null) it is ticked when everyone in the basket has agreed to exactly these versions before.
  const [agreedNotices, setAgreedNotices] = useState(null);
  useEffect(() => watchPublishedNotices(setNoticeState), []);
  const noticeVersions = noticeState.notices ? noticeVersionMap(noticeState.notices) : null;
  const noticeKey = JSON.stringify(noticeVersions);
  const noticesPrefilled = people.length > 0 && people.every((candidate) => sameNoticeVersions(candidate.prefill?.notices, noticeVersions)
    && returningVerificationMatches(candidate, email));
  const noticesTicked = agreedNotices === null ? noticesPrefilled : agreedNotices === noticeKey;
  const noticesAgreed = Boolean(noticeVersions) && (!noticeState.notices.length || noticesTicked);

  // Family members are filled in on their family membership's page, so they get no step of their own.
  const stepPeople = useMemo(() => people.filter((candidate) => familyRole(candidate, people, lines) !== 'member'), [people, lines]);
  const steps = useMemo(() => ['email', ...stepPeople.map((candidate) => `person:${candidate.id}`), ...(addOnLines.length ? ['assign'] : []), 'review'], [stepPeople, addOnLines.length]);
  const current = steps.includes(stepKey) ? stepKey : steps[0];
  const index = steps.indexOf(current);
  const person = current.startsWith('person:') ? people.find((candidate) => `person:${candidate.id}` === current) : null;

  useEffect(() => {
    if (!focusPersonId) return;
    const target = people.find((candidate) => candidate.id === focusPersonId);
    const familyLineId = target?.lineIds.find((id) => lines.find((line) => line.lineId === id && isFamilyMembership(line)));
    const owner = familyLineId && familyRole(target, people, lines) === 'member' ? people.find((candidate) => candidate.lineIds.includes(familyLineId)) : target;
    setStepKey(`person:${owner?.id || focusPersonId}`);
  }, [focusPersonId, serverErrors]);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [current]);
  useEffect(() => () => { lookupVersion.current += 1; }, []);

  const personLabel = (candidate) => displayName(candidate) || `Person ${people.indexOf(candidate) + 1}`;
  const held = (candidate) => candidate.lineIds.map((id) => lines.find((line) => line.lineId === id)).filter(Boolean);
  const lineLabel = (line) => {
    const same = lines.filter((candidate) => candidate.id === line.id);
    return same.length > 1 ? `${line.name} (${same.indexOf(line) + 1} of ${same.length})` : line.name;
  };
  const update = (id, change) => {
    lookupVersion.current += 1;
    const candidate = people.find((entry) => entry.id === id);
    const owner = familyRole(candidate, people, lines) === 'member'
      ? people.find((entry) => familyRole(entry, people, lines) === 'primary' && entry.lineIds.some((lineId) => candidate.lineIds.includes(lineId)))
      : candidate;
    delete validatedSteps.current[`person:${owner?.id || id}`];
    delete validatedSteps.current.assign;
    onPeopleChange(people.map((candidate) => {
      if (candidate.id !== id) return candidate;
      const updated = change(candidate);
      if (candidate.recoveryToken && updated.recoveryToken === candidate.recoveryToken
        && (updated.dob !== candidate.dob || updated.firstName !== candidate.firstName || updated.lastName !== candidate.lastName)) updated.recoveryToken = '';
      return candidate.returning && updated.returning && (updated.dob !== candidate.dob || updated.firstName !== candidate.firstName || updated.lastName !== candidate.lastName
        || updated.email !== candidate.email || updated.guardian.email !== candidate.guardian.email)
        ? invalidatePersonVerification(updated) : updated;
    }));
  };
  const changeEmail = (value) => {
    lookupVersion.current += 1;
    validatedSteps.current = {};
    setDobChecks({});
    setEmailKnown(false);
    onPeopleChange(people.map((candidate) => candidate.returning ? invalidatePersonVerification(candidate) : candidate));
    onEmailChange(value);
  };
  const field = (key) => (event) => update(person.id, (candidate) => ({ ...candidate, [key]: event.target.value }));
  const nested = (group, key) => (event) => update(person.id, (candidate) => ({ ...candidate, [group]: { ...candidate[group], [key]: event.target.value } }));
  const check = (key) => (event) => update(person.id, (candidate) => ({ ...candidate, [key]: event.target.checked }));

  const lookupMembers = async (dob = '') => {
    const response = await apiFetch(apiUrl('/api/membership-names'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email.trim(), ...(dob ? { dob } : {}) }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Membership lookup is unavailable. Please try again.');
    if (typeof result.exists !== 'boolean' || !Array.isArray(result.names)) throw new Error('Membership lookup returned an invalid response. Please try again.');
    return result;
  };

  const checkDob = async (personId) => {
    const candidate = people.find((entry) => entry.id === personId);
    const dob = candidate?.returning ? candidate.dob : dobChecks[personId]?.dob;
    if (!dob) return;
    const version = ++lookupVersion.current;
    setDobChecks((current) => ({ ...current, [personId]: { ...current[personId], busy: true } }));
    setChecking(true);
    setErrors([]);
    try {
      const { names } = await lookupMembers(dob);
      if (version !== lookupVersion.current) return;
      setDobChecks((current) => ({ ...current, [personId]: { dob, names, checked: true } }));
      if (candidate.returning) {
        const match = names.find((name) => normaliseName(`${name.firstName} ${name.lastName}`) === normaliseName(`${candidate.firstName} ${candidate.lastName}`));
        if (!match) {
          setErrors(['We could not match this person with that email and date of birth. Check them and press Verify, or enter full details instead.']);
          return;
        }
        delete validatedSteps.current[`person:${personId}`];
        onPeopleChange(people.map((entry) => entry.id === personId ? applyConsentPrefill({
          ...entry, email: email.trim().toLowerCase(), guardian: { ...entry.guardian, email: email.trim().toLowerCase() },
          verifiedDob: dob, verifiedEmail: email.trim().toLowerCase(), verifiedName: normaliseName(`${match.firstName} ${match.lastName}`),
          volunteerPreview: match.volunteer ? { volunteer: match.volunteer, firstName: match.firstName, lastName: match.lastName, dob } : null,
          tripHeld: match.tripHeld || [], needsContactReview: match.needsContactReview === true
        }, match.prefill) : entry));
      }
    } catch (error) {
      console.error('Checkout membership lookup failed:', error);
      if (version === lookupVersion.current) setErrors([error.message || 'Membership lookup is unavailable. Please try again.']);
    } finally {
      setChecking(false);
      setDobChecks((current) => ({ ...current, [personId]: { ...current[personId], busy: false } }));
    }
  };

  // The receipt email is offered once as the first person's membership email; after that it is their own field.
  const copyReceiptEmail = () => {
    const first = stepPeople[0];
    if (!first || first.returning || receiptEmailCopied.current) return;
    receiptEmailCopied.current = true;
    const receipt = email.trim();
    update(first.id, (candidate) => resolvedKind(candidate, people, lines) === 'junior'
      ? (candidate.guardian.email ? candidate : { ...candidate, guardian: { ...candidate.guardian, email: receipt } })
      : (candidate.email ? candidate : { ...candidate, email: receipt }));
  };

  const go = async (direction) => {
    if (direction > 0) {
      let problems = [];
      if (current === 'email') {
        if (!EMAIL.test(email.trim())) problems = ['Enter a valid email address to receive your receipt.'];
        else if (people.length) {
          const version = ++lookupVersion.current;
          setChecking(true);
          try {
            const result = await lookupMembers();
            if (version !== lookupVersion.current) return;
            setEmailKnown(result.exists);
          } catch (error) {
            console.error('Checkout membership lookup failed:', error);
            if (version === lookupVersion.current) setErrors([error.message || 'Membership lookup is unavailable. Please try again.']);
            return;
          } finally {
            setChecking(false);
          }
          copyReceiptEmail();
        }
      } else if (person) {
        problems = [
          ...personDetailErrors(person, personLabel(person), lines, new Date(), role),
          ...[person, ...familyMembers].filter((candidate) => !returningVerificationMatches(candidate, email)).map(() => 'The email or date of birth has changed. Press Verify to check it again before continuing.'),
          ...familyMembers.flatMap((member, seat) => personDetailErrors(member, `Family member ${seat + 2}`, lines, new Date(), 'member')),
          ...(familyAdults > FAMILY_ADULT_MAX ? [`A family can have at most ${FAMILY_ADULT_MAX} adults.`] : [])
        ];
      } else if (current === 'assign') {
        problems = [
          ...addOnLines.filter((line) => !people.some((candidate) => candidate.lineIds.includes(line.lineId))).map((line) => `${lineLabel(line)}: choose who it is for.`),
          ...people.filter((candidate) => !candidate.lineIds.length).map((candidate) => `${personLabel(candidate)} has no items. Choose their items or remove them.`)
        ];
      }
      setErrors(problems);
      if (problems.length) return;
      if (current === 'review') {
        const unvalidated = steps.slice(0, -1).find((step) => validatedSteps.current[step] !== checkoutStepSnapshot(step, email, people, lines));
        if (unvalidated) {
          setStepKey(unvalidated);
          setErrors(['Your details have changed. Check this step and press Next again before continuing to payment.']);
          return;
        }
        const finalErrors = [
          ...(!EMAIL.test(email.trim()) ? ['Enter a valid receipt email address.'] : []),
          ...validateCheckout({ lines, people }),
          ...people.filter((candidate) => !returningVerificationMatches(candidate, email)).map(() => 'Verify the email and date of birth again before continuing.'),
          ...(noticeState.error ? []
            : !noticeVersions ? ['The club notices are still loading. Try again in a moment.']
              : !noticesAgreed ? ['Tick to agree to the club notices before continuing to payment.'] : [])
        ];
        if (finalErrors.length) { setErrors(finalErrors); return; }
        // If the notices could not be loaded here, the server still refuses payment while any are unagreed.
        return onPay(noticeVersions || {});
      }
      validatedSteps.current[current] = checkoutStepSnapshot(current, email, people, lines);
    } else {
      setErrors([]);
    }
    setStepKey(steps[Math.min(steps.length - 1, Math.max(0, index + direction))]);
  };

  const removePerson = (target) => {
    const remaining = people.filter((candidate) => candidate.id !== target.id);
    onPeopleChange(remaining);
    setStepKey(steps.includes('assign') ? 'assign' : index > 1 ? steps[index - 1] : 'email');
  };

  const addPerson = (lineIds = []) => {
    const id = makeId();
    onPeopleChange([...people, { ...blankPerson(id), lineIds, manual: true }]);
    setStepKey(`person:${id}`);
  };

  const familyLine = person && held(person).find(isFamilyMembership);
  const familyMembers = familyLine ? people.filter((candidate) => candidate.id !== person.id && candidate.lineIds.includes(familyLine.lineId)) : [];
  const familyCount = familyMembers.length + (familyLine ? 1 : 0);
  // Whoever holds a membership in the basket is required; remove the membership from the basket to drop them.
  const canRemove = person && !held(person).some(isMembership) && (!person.lineIds.length || people.length > 1);
  const removeMember = (id) => onPeopleChange(people.filter((candidate) => candidate.id !== id));
  const taken = new Set(people.filter((candidate) => candidate.returning && candidate.id !== person?.id).map((candidate) => normaliseName(`${candidate.firstName} ${candidate.lastName}`)));
  const dobCheck = (person && dobChecks[person.id]) || {};
  const choices = (dobCheck.names || []).filter((name) => !taken.has(normaliseName(`${name.firstName} ${name.lastName}`)));
  const role = person ? familyRole(person, people, lines) : null;
  const minor = person ? resolvedKind(person, people, lines) === 'junior' : false;
  const fixedTier = person ? role === 'primary' || held(person).some((line) => ['junior', 'adult'].includes(line.membershipTier)) : true;
  const familyAdults = familyLine ? people.filter((candidate) => candidate.lineIds.includes(familyLine.lineId) && resolvedKind(candidate, people, lines) === 'adult').length : 0;
  const memberships = person ? held(person).filter(isMembership) : [];
  const membershipSteps = stepPeople.filter((candidate) => held(candidate).some(isMembership));
  const tierName = (line) => ({ adult: 'Adult', junior: 'Junior', family: 'Family' })[line?.membershipTier] || 'Membership';
  const heading = !person ? '' : memberships.length
    ? `Membership ${membershipSteps.indexOf(person) + 1} of ${membershipSteps.length} (${tierName(memberships[0])})`
    : held(person).some(grantsMembership) ? 'Attendee (club membership included)'
    : openToNonMembers && !held(person).some(requiresMembership) ? 'Attendee' : 'Member Details';
  const memberField = (id, key) => (event) => update(id, (candidate) => ({ ...candidate, [key]: event.target.value }));
  const memberCheck = (id, key) => (event) => update(id, (candidate) => ({ ...candidate, [key]: event.target.checked }));
  const sexField = (candidate) => <label className="FormLabel">Sex
    <select className="FormInput" value={candidate.sex ?? ''} onChange={memberField(candidate.id, 'sex')}>
      <option value="">Choose</option>
      {SEX_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  </label>;
  const shownErrors = [...errors, ...(serverErrors || []).filter((message) => !errors.includes(message))];
  // Optional photo consent and the required disclaimer; a disclaimer whose wording changed must be ticked again.
  const consentChecks = (candidate, onCheck) => {
    const { prefill } = candidate;
    return (
      <>
        <PolicyTick wording={DISCLAIMER} checked={candidate.disclaimerAccepted} onChange={onCheck('disclaimerAccepted')} />
        <PolicyTick wording={PHOTO_CONSENT} checked={candidate.photoConsent} onChange={onCheck('photoConsent')} />
        {prefill?.disclaimerChanged && !candidate.disclaimerAccepted && <p className="CartItemMeta">The wording has changed, so please read it and tick it again.</p>}
        {prefill?.photoChanged && !candidate.photoConsent && <p className="CartItemMeta">The photo and video consent wording has changed, so it is no longer ticked. Read it and tick it again if you agree.</p>}
      </>
    );
  };
  const verificationButton = (candidate) => returningVerificationMatches(candidate, email)
    ? <p className="VerifiedStatus" role="status"><Check className="IconSm" aria-hidden="true" /> Verified</p>
    : (
      <>
        <button type="button" className="PrimaryActionButtonCompact" disabled={checking || !candidate.dob || !EMAIL.test(email.trim())}
          onClick={() => checkDob(candidate.id)}>
          {dobChecks[candidate.id]?.busy ? 'Checking…' : 'Verify'}
        </button>
        <p className="CartItemMeta" role="status">Verify this date of birth with your receipt email again before continuing.</p>
      </>
    );

  const recoveryControl = (candidate) => <details className="CheckoutRecovery" onToggle={(event) => setRecoveryPersonId(event.currentTarget.open ? candidate.id : '')}>
    <summary onClick={(event) => { if (checking) event.preventDefault(); }}>Find my membership</summary>
    {recoveryPersonId === candidate.id && <MembershipRecovery key={`${candidate.id}-${candidate.recoveryToken ? 'verified' : 'new'}`} person={candidate}
      junior={resolvedKind(candidate, people, lines) === 'junior'} contactEmail={email}
      onBusyChange={setChecking} onClear={() => update(candidate.id, (currentPerson) => ({ ...currentPerson, recoveryToken: '' }))} onVerified={(recovered) => {
      update(candidate.id, (currentPerson) => ({ ...currentPerson, firstName: recovered.firstName, lastName: recovered.lastName,
        dob: recovered.dob, recoveryToken: recovered.recoveryToken,
        ...(resolvedKind(currentPerson, people, lines) === 'junior'
          ? { guardian: { ...currentPerson.guardian, email: recovered.email } } : { email: recovered.email }) }));
    }} />}
  </details>;

  return (
    <div className="CheckoutPage PageFadeIn">
      <div className="CheckoutPageTop">
        <button type="button" className="PrimaryActionButtonCompact" onClick={onBack} disabled={busy || checking}><ArrowLeft className="IconSm" /> {text.back}</button>
        <button type="button" className="CartRemoveButton" onClick={() => { setErrors([]); setStepKey('email'); onReset(); }} disabled={busy || checking}>Clear my details</button>
        <span className="tile_eyebrow">Step {index + 1} of {steps.length}</span>
      </div>

      <div className="main_tile">
        {current === 'email' && (
          <div className="CheckoutDetails">
            <h1 className="page_heading_bold_1">Your receipt email</h1>
            <p className="text_container">We send your receipt and any voucher codes here. This is only the receipt address, so it can be different from the email on your membership. You will be asked for the membership email next.</p>
            <label className="FormLabel">Receipt email<span aria-hidden="true"> *</span>
              <input className="FormInput" type="email" required maxLength={254} autoComplete="email" value={email} onChange={(event) => changeEmail(event.target.value)} placeholder="you@example.com" />
            </label>
          </div>
        )}

        {person && (
          <div className="CheckoutDetails">
            <h1 className="page_heading_bold_1">{heading}</h1>
            {canRemove && <button type="button" className="PrimaryActionButtonCompact" disabled={busy || checking} onClick={() => removePerson(person)}>Cancel and remove this person</button>}
            {heading !== 'Member Details' && <p className="CartItemMeta">{memberships.length ? memberships.map(lineLabel).join(', ') : heading === 'Attendee'
              ? 'Tickets are assigned on a later step.'
              : 'Club membership until 1 March is included for non-members. Items are assigned on a later step.'}</p>}

            {!person.returning && !person.firstName && emailKnown && (
              <div className="CheckoutSection">
                <h4 className="CartItemTitle">We already hold details under this email</h4>
                <p className="text_container">If that is you (including if you have checked in at club night or booked an event before), enter your date of birth and we will show your name so you do not have to type everything again. This may not be you, for example someone else could share this email. If so, just fill in the form below as a new entry.</p>
                <label className="FormLabel">Date of birth
                  <input className="FormInput" type="date" value={dobCheck.dob || ''} onChange={(event) => {
                    lookupVersion.current += 1;
                    setDobChecks((current) => ({ ...current, [person.id]: { dob: event.target.value, names: [], checked: false } }));
                  }} />
                </label>
                <button type="button" className="PrimaryActionButtonCompact" disabled={!dobCheck.dob || checking} onClick={() => checkDob(person.id)}>{dobCheck.busy ? 'Checking…' : 'Check'}</button>
                {dobCheck.checked && choices.length > 0 && (
                  <div className="CheckoutNames">
                    {choices.map((name) => (
                      <button key={`${name.firstName} ${name.lastName}`} type="button" className="PrimaryActionButtonCompact"
                        onClick={() => update(person.id, (candidate) => applyConsentPrefill({ ...candidate, returning: true, firstName: name.firstName, lastName: name.lastName, dob: dobCheck.dob, verifiedDob: dobCheck.dob, sex: '',
                          email: email.trim().toLowerCase(), guardian: { ...candidate.guardian, email: email.trim().toLowerCase() },
                          verifiedEmail: email.trim().toLowerCase(), verifiedName: normaliseName(`${name.firstName} ${name.lastName}`),
                          volunteerPreview: name.volunteer ? { volunteer: name.volunteer, firstName: name.firstName, lastName: name.lastName, dob: dobCheck.dob } : null,
                          tripHeld: name.tripHeld || [], needsContactReview: name.needsContactReview === true }, name.prefill))}>
                        {name.firstName} {name.lastName}
                      </button>
                    ))}
                  </div>
                )}
                {dobCheck.checked && !choices.length && <p className="CartItemMeta" role="status">No membership matches that date of birth. Carry on with the form below.</p>}
                <p className="CartItemMeta">Someone new? Just fill in the form below.</p>
              </div>
            )}

            {person.returning ? (
              <>
                <p className="text_container"><strong>{displayName(person)}</strong></p>
                <label className="FormLabel">Confirm date of birth<span aria-hidden="true"> *</span>
                  <input className="FormInput" type="date" required value={person.dob} onChange={field('dob')} />
                </label>
                <p className="CartItemMeta">We match this with your membership record. We never show other details.</p>
                {verificationButton(person)}
                {person.needsContactReview && returningVerificationMatches(person, email) && <p className="StatusText" role="status">Please check your contact and emergency details in <a href="/my-details" target="_blank" rel="noopener noreferrer">My details</a>. You can continue this purchase.</p>}
                <button type="button" className="PrimaryActionButtonCompact" onClick={() => update(person.id, (candidate) => ({ ...invalidatePersonVerification(candidate), returning: false, firstName: '', lastName: '', dob: '' }))}>This is not me / enter full details</button>
              </>
            ) : (
              <>
                {!fixedTier && (
                  <fieldset className="CheckoutFieldset">
                    <legend>This person is</legend>
                    <label className="CheckoutCheck"><input type="radio" name={`kind-${person.id}`} checked={!person.junior} disabled={role === 'member' && person.junior === true && familyAdults >= FAMILY_ADULT_MAX} onChange={() => update(person.id, (candidate) => ({ ...candidate, junior: false }))} /> An adult (18 or over)</label>
                    <label className="CheckoutCheck"><input type="radio" name={`kind-${person.id}`} checked={person.junior === true} onChange={() => update(person.id, (candidate) => ({ ...candidate, junior: true }))} /> Under 18</label>
                  </fieldset>
                )}
                {role === 'primary' && <p className="CartItemMeta">The first person is the family contact and must be an adult (18 or over). Their phone, email, address and emergency contact below are shared by everyone on this family membership (up to {FAMILY_MAX} people, at most {FAMILY_ADULT_MAX} adults).</p>}
                <div className="CheckoutGrid">
                  <label className="FormLabel">First name<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={80} autoComplete="off" value={person.firstName} onChange={field('firstName')} /></label>
                  <label className="FormLabel">Last name<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={80} autoComplete="off" value={person.lastName} onChange={field('lastName')} /></label>
                  <label className="FormLabel">Date of birth<span aria-hidden="true"> *</span><input className="FormInput" type="date" required aria-label="Date of birth" aria-invalid={Boolean(ageProblem(person, lines, role))} value={person.dob} onChange={field('dob')} />{ageProblem(person, lines, role) && <span className="StatusText StatusTextError">{ageProblem(person, lines, role)}</span>}</label>
                  {(memberships.length > 0 || held(person).some(grantsMembership)) && !person.returning && sexField(person)}
                  {role !== 'member' && !minor && <label className="FormLabel">Phone<span aria-hidden="true"> *</span><input className="FormInput" type="tel" required maxLength={40} value={person.phone} onChange={field('phone')} /></label>}
                  {role !== 'member' && !minor && <label className="FormLabel">Membership email<span aria-hidden="true"> *</span><input className="FormInput" type="email" required maxLength={254} value={person.email} onChange={field('email')} /></label>}
                  {role !== 'member' && !minor && <label className="FormLabel">Address<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={300} value={person.address} onChange={field('address')} /></label>}
                  {role !== 'member' && !minor && <label className="FormLabel">Postcode<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={12} value={person.postcode} onChange={field('postcode')} /></label>}
                  {!role && <label className="FormLabel CheckoutWideField">Paddle Scotland Number<input className="FormInput" type="text" maxLength={40} value={person.affiliationNumber} onChange={field('affiliationNumber')} /></label>}
                  <label className="FormLabel">Swimming ability<span aria-hidden="true"> *</span>
                    <select className="FormInput" required value={person.swimming} onChange={field('swimming')}>
                      <option value="">Choose</option>
                      {SWIMMING_LEVELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                </div>
                {recoveryControl(person)}
                <label className="FormLabel">Medical conditions or notes<textarea className="FormInput" rows="2" maxLength={1000} value={person.medical} onChange={field('medical')} /></label>
                {role === 'member' ? (
                  <p className="CartItemMeta">{minor ? 'Parents are their emergency contact.' : 'Shares the family contact details and family emergency contact.'}</p>
                ) : minor ? (
                  <fieldset className="CheckoutFieldset">
                    <legend>Parent / guardian (contact details and emergency contact)</legend>
                    <div className="CheckoutGrid">
                      <label className="FormLabel">Name<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={120} value={person.guardian.name} onChange={nested('guardian', 'name')} /></label>
                      <label className="FormLabel">Relationship<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={60} value={person.guardian.relationship} onChange={nested('guardian', 'relationship')} /></label>
                      <label className="FormLabel">Phone<span aria-hidden="true"> *</span><input className="FormInput" type="tel" required maxLength={40} value={person.guardian.phone} onChange={nested('guardian', 'phone')} /></label>
                      <label className="FormLabel">Membership email<span aria-hidden="true"> *</span><input className="FormInput" type="email" required maxLength={254} value={person.guardian.email} onChange={nested('guardian', 'email')} /></label>
                      <label className="FormLabel">Address<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={300} value={person.guardian.address} onChange={nested('guardian', 'address')} /></label>
                      <label className="FormLabel">Postcode<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={12} value={person.guardian.postcode} onChange={nested('guardian', 'postcode')} /></label>
                    </div>
                  </fieldset>
                ) : (
                  <fieldset className="CheckoutFieldset">
                    <legend>{role === 'primary' ? 'Family emergency contact' : 'Emergency contact'}</legend>
                    <div className="CheckoutGrid">
                      <label className="FormLabel">Name<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={120} value={person.emergencyContact.name} onChange={nested('emergencyContact', 'name')} /></label>
                      <label className="FormLabel">Relationship<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={60} value={person.emergencyContact.relationship} onChange={nested('emergencyContact', 'relationship')} /></label>
                      <label className="FormLabel">Phone<span aria-hidden="true"> *</span><input className="FormInput" type="tel" required maxLength={40} value={person.emergencyContact.phone} onChange={nested('emergencyContact', 'phone')} /></label>
                    </div>
                  </fieldset>
                )}
              </>
            )}
            {consentChecks(person, check)}

            {familyLine && (
              <>
                {familyMembers.map((member, seat) => (
                  <section key={member.id} className="CheckoutPerson">
                    <div className="CheckoutPersonHeader">
                      <h4 className="CartItemTitle">Family member {seat + 2}</h4>
                      {familyCount > 1 && <button type="button" className="CartRemoveButton" disabled={busy || checking} onClick={() => removeMember(member.id)}>Remove</button>}
                    </div>
                    {member.returning ? <>
                      <p className="text_container"><strong>{displayName(member)}</strong> (existing member)</p>
                      <label className="FormLabel">Confirm date of birth<span aria-hidden="true"> *</span>
                        <input className="FormInput" type="date" required value={member.dob} onChange={memberField(member.id, 'dob')} />
                      </label>
                      {verificationButton(member)}
                      {member.needsContactReview && returningVerificationMatches(member, email) && <p className="StatusText" role="status">Please check this person's contact and emergency details in <a href="/my-details" target="_blank" rel="noopener noreferrer">My details</a>. You can continue this purchase.</p>}
                      <button type="button" className="PrimaryActionButtonCompact" onClick={() => update(member.id, (candidate) => ({ ...invalidatePersonVerification(candidate), returning: false, firstName: '', lastName: '', dob: '' }))}>Not them / enter full details</button>
                    </> : <>
                    <fieldset className="CheckoutFieldset">
                      <legend>This person is</legend>
                      <label className="CheckoutCheck"><input type="radio" name={`kind-${member.id}`} checked={!member.junior} disabled={member.junior === true && familyAdults >= FAMILY_ADULT_MAX} onChange={() => update(member.id, (candidate) => ({ ...candidate, junior: false }))} /> An adult (18 or over)</label>
                      <label className="CheckoutCheck"><input type="radio" name={`kind-${member.id}`} checked={member.junior === true} onChange={() => update(member.id, (candidate) => ({ ...candidate, junior: true }))} /> Under 18</label>
                    </fieldset>
                    <div className="CheckoutGrid">
                      <label className="FormLabel">First name<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={80} autoComplete="off" value={member.firstName} onChange={memberField(member.id, 'firstName')} /></label>
                      <label className="FormLabel">Last name<span aria-hidden="true"> *</span><input className="FormInput" required maxLength={80} autoComplete="off" value={member.lastName} onChange={memberField(member.id, 'lastName')} /></label>
                      <label className="FormLabel">Date of birth<span aria-hidden="true"> *</span><input className="FormInput" type="date" required aria-label="Date of birth" aria-invalid={Boolean(ageProblem(member, lines, 'member'))} value={member.dob} onChange={memberField(member.id, 'dob')} />{ageProblem(member, lines, 'member') && <span className="StatusText StatusTextError">{ageProblem(member, lines, 'member')}</span>}</label>
                      {sexField(member)}
                      <label className="FormLabel">Swimming ability<span aria-hidden="true"> *</span>
                        <select className="FormInput" required value={member.swimming} onChange={memberField(member.id, 'swimming')}>
                          <option value="">Choose</option>
                          {SWIMMING_LEVELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      </label>
                    </div>
                    {recoveryControl(member)}
                    <label className="FormLabel">Medical conditions or notes<textarea className="FormInput" rows="2" maxLength={1000} value={member.medical} onChange={memberField(member.id, 'medical')} /></label>
                    <p className="CartItemMeta">{member.junior ? 'Parents are their emergency contact.' : 'Shares the family contact details and family emergency contact.'}</p>
                    </>}
                    {consentChecks(member, (key) => memberCheck(member.id, key))}
                  </section>
                ))}
                <button type="button" className="PrimaryActionButtonCompact" disabled={busy || checking || familyCount >= FAMILY_MAX}
                  onClick={() => onPeopleChange(addFamilyMember(people, familyLine.lineId, makeId))}>
                  Add another family member ({familyCount}/{FAMILY_MAX})
                </button>
              </>
            )}
          </div>
        )}

        {current === 'assign' && (
          <div className="CheckoutDetails">
            <h1 className="page_heading_bold_1">Who are the add-ons for?</h1>
            <p className="text_container">Memberships are already assigned. Choose who each add-on is for.{addOnLines.some((line) => line.category === 'EVENTS') ? ' Without their own kit, event attendees need annual boat hire; the leader will be told who needs it.' : ''}</p>
            {addOnLines.map((line) => {
              const holder = people.find((candidate) => candidate.lineIds.includes(line.lineId));
              const ownKit = Boolean(holder?.ownKitLineIds?.includes(line.lineId));
              return (
                <div key={line.lineId} className="CheckoutSection">
                  <label className="FormLabel">{lineLabel(line)}
                    <select className="FormInput" value={holder?.id || ''} onChange={(event) => onPeopleChange(assignLine(people, line.lineId, event.target.value))}>
                      <option value="">Choose…</option>
                      {people.map((candidate) => <option key={candidate.id} value={candidate.id}>{personLabel(candidate)}</option>)}
                    </select>
                  </label>
                  {line.category === 'EVENTS' && (
                    <label className="FormLabel AdminCheckbox">
                      <input type="checkbox" disabled={!holder} checked={ownKit} onChange={(event) => update(holder.id, (candidate) => ({ ...candidate,
                        ownKitLineIds: event.target.checked ? [...(candidate.ownKitLineIds || []), line.lineId] : (candidate.ownKitLineIds || []).filter((id) => id !== line.lineId) }))} />
                      I have my own kit (boat, paddle and buoyancy aid) for this event
                    </label>
                  )}
                  {line.leaderName && <p className="CartItemMeta">Led by {line.leaderName}{line.leaderEmail ? ` (${line.leaderEmail})` : ''}</p>}
                </div>
              );
            })}
            <button type="button" className="PrimaryActionButtonCompact" onClick={() => addPerson()}>{openToNonMembers ? 'Add another person' : 'Add another person (existing member)'}</button>
          </div>
        )}

        {current === 'review' && (
          <div className="CheckoutDetails">
            <h1 className="page_heading_bold_1">{text.review}</h1>
            <p className="text_container">Receipt email: <strong>{email}</strong></p>
            {replacementToken && <div className="CheckoutSection">
              <h2 className="CartItemTitle">Your replacement subscription</h2>
              {replacementNeedsNewEmail ? <div role="alert">
                <p className="StatusText">This is not the email your invitation was sent to.</p>
                <label className="CheckoutCheck">
                  <input type="checkbox" onChange={(event) => event.target.checked && onReplacementConfirmNewEmail()} />
                  <span>I am the subscriber and want to use <strong>{email}</strong> for my new subscription and receipts. We will let the original billing email know.</span>
                </label>
              </div>
                : replacementOfferError ? <p role="alert" className="StatusText StatusTextError">{replacementOfferError}{' '}
                <button type="button" className="EditorCommand" onClick={onReplacementOfferRetry}>Retry</button></p>
                : !replacementOffer ? <p className="CartItemMeta" role="status">Checking your invitation…</p>
                  : <>
                    {replacementOffer.newEmail && <p className="CartItemMeta">Using {email} for your new subscription. We will let the original billing email know.</p>}
                    {replacementOffer.productId && <label className="FormLabel">Apply the replacement to
                      <select className="FormInput" value={replacementLineId} onChange={(event) => onReplacementLineChange(event.target.value)}>
                        <option value="">Choose one subscription and person…</option>
                        {replacementCandidates.map((line) => <option key={line.lineId} value={line.lineId}>
                          {lineLabel(line)} — {personLabel(people.find((candidate) => candidate.lineIds.includes(line.lineId)))}
                        </option>)}
                      </select>
                    </label>}
                    {replacementOffer.hours && <p className="CartItemMeta">
                      {replacementOffer.year < clubYearOf() ? `Your invitation's ${replacementOffer.hours}-hour volunteer rate ended on 1 March ${replacementOffer.year + 1}.`
                        : `Your invitation includes the ${replacementOffer.hours}-hour volunteer rate for this subscription until 1 March ${replacementOffer.year + 1}.`}
                      {' '}It applies to one person only and does not sign them up as a volunteer.{' '}
                      <a href="/volunteering" target="_blank" rel="noopener">Find out about volunteering</a>.
                    </p>}
                    {replacement && <ul className="LinkBasketPoints">{replacement.lines.map((line) => <li key={line}>{line}</li>)}</ul>}
                    <p className="CartItemMeta">Your unused payment credit is checked again and shown on the secure payment page before you confirm.</p>
                  </>}
            </div>}
            <div className="CheckoutSection ReviewItems">
              {groupBundleLines(lines).map(({ key, bundle, items: group }) => {
                const bundleParts = bundle ? pricedItems.filter((item) => item.bundle?.lineId === key) : [];
                const discount = bundleParts.reduce((sum, item) => sum + (item.bundleSaving || 0), 0);
                return <React.Fragment key={key}>
                  {bundle && <div className="ReviewRow">
                    <strong className="CartItemTitle">{bundle.name} ({bundleTermLabel(bundle.term).toLowerCase()})</strong>
                    <strong className="ReviewPrice">{money(bundleParts.reduce((sum, item) => sum + item.displayPrice, 0))}</strong>
                  </div>}
                  {group.map((line) => {
                    const parts = pricedItems.filter((item) => item.sourceLineId === line.lineId);
                    const trip = parts.reduce((sum, item) => sum + (item.tripSaving || 0), 0);
                    const promo = parts.reduce((sum, item) => sum + (item.promoSaving || 0), 0);
                    const replaced = replacement?.lineId === line.lineId ? replacement : null;
                    const price = replaced ? replaced.nowPence / 100 : parts.reduce((sum, item) => sum + item.displayPrice, 0) + trip + promo;
                    const monthly = parts.reduce((sum, item) => sum + (item.recurringMonthlyCost || 0), 0);
                    const yearly = parts.reduce((sum, item) => sum + (item.recurringYearlyCost || 0), 0);
                    const holders = people.filter((candidate) => candidate.lineIds.includes(line.lineId)).map(personLabel);
                    return (
                      <div key={line.lineId} className="ReviewItem">
                        <div className="ReviewRow">
                          <span className="CartItemTitle">{lineLabel(line)}{line.size ? ` (${line.size})` : ''}</span>
                          <span className="ReviewPrice">{money(price)}</span>
                        </div>
                        {(holders.length > 0 || monthly > 0 || yearly > 0) && <p className="CartItemMeta">{[holders.join(', '), monthly > 0 ? `then ${money(monthly)} a month until you cancel` : '',
                          replaced?.label ? `then ${replaced.label} until you cancel` : yearly > 0 ? `then ${money(yearly)} a year from ${parts.find((item) => item.interval === 'year')?.firstDebit?.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' }) || '1 March'} until you cancel` : ''].filter(Boolean).join(' · ')}</p>}
                        {line.lineId === replacementLineId && !replaced && parts.map((part) => <p key={part.lineId} className="CartItemMeta">{part.label}</p>)}
                        {line.bundle?.recurring === false && parts.map((part) => <p key={part.lineId} className="CartItemMeta">{part.label}</p>)}
                        {line.bundleGift && <p className="CartItemMeta">Gift code valid for 12 months, emailed after payment. No recurring payments. Stock is checked when the recipient redeems.</p>}
                        {trip > 0 && <div className="ReviewRow ReviewDiscount"><span>{tripDiscountText(parts.flatMap((item) => item.tripDiscountReasons || []), tripDiscounts)}</span><span>-{money(trip)}</span></div>}
                        {promo > 0 && <div className="ReviewRow ReviewDiscount"><span>Discount code applied</span><span>-{money(promo)}</span></div>}
                      </div>
                    );
                  })}
                  {discount > 0 && <p className="CartItemMeta">Includes a {money(discount)} bundle discount on the first payment.</p>}
                </React.Fragment>;
              })}
            </div>
            {lines.some((line) => isMembership(line) && line.bundle?.recurring !== false) && <div className="CheckoutSection">
              <label className="CheckoutCheck">
                <input type="checkbox" checked={membershipAutoRenew} disabled={busy}
                  onChange={(event) => onMembershipAutoRenewChange?.(event.target.checked)} />
                <span>Automatically renew these memberships each year on 1 March. The first renewal date and amount are shown above. We will use the payment method from this checkout; you can request cancellation in My details before renewal.</span>
              </label>
            </div>}
            {noticeState.notices?.length > 0 && <div className="CheckoutSection">
              <label className="CheckoutCheck"><input type="checkbox" checked={noticesAgreed} onChange={(event) => setAgreedNotices(event.target.checked ? noticeKey : '')} />
                <span>I have read and agree to the club's Notices listed below, for myself and everyone I am booking for.</span></label>
              <ul className="NoticeAgreementList">{noticeState.notices.map((notice) => <li key={notice.id}>
                <a href={`/notices#${encodeURIComponent(notice.id)}`} target="_blank" rel="noopener">View the {notice.title}</a> (version {notice.currentVersion})
              </li>)}</ul>
              {agreedNotices === null && noticesPrefilled && <p className="CartItemMeta">Ticked because everyone in this basket has agreed to these versions before. It is required, so it must stay ticked.</p>}
            </div>}
            {noticeState.notices === null && !noticeState.error && <p className="CartItemMeta" role="status">Loading the club notices…</p>}
            {noticeState.error && <p className="CartItemMeta" role="status">The club notices could not be loaded. If payment is refused, reload the page and agree to the <a href="/notices" target="_blank" rel="noopener">Notices</a>.</p>}
            <p className="CartSummaryTotal">Total {money(total)}</p>
          </div>
        )}

        {shownErrors.length > 0 && <div role="alert">
          <ul className="StatusText StatusTextError CheckoutErrors">{shownErrors.map((message) => <li key={message}>{message}</li>)}</ul>
        </div>}

        <div className="CheckoutNav">
          <button type="button" className="PrimaryActionButtonCompact" onClick={() => go(-1)} disabled={busy || checking || index === 0}><ArrowLeft className="IconSm" /> Previous</button>
          <button type="button" className="CheckoutButton" onClick={() => go(1)} disabled={busy || checking || Boolean(person && [person, ...familyMembers].some((candidate) => !returningVerificationMatches(candidate, email)))}>
            {current === 'review' ? (busy ? text.submitting : text.submit) : checking ? 'Checking…' : <>Next <ArrowRight className="IconSm" /></>}
          </button>
        </div>
      </div>
    </div>
  );
}
