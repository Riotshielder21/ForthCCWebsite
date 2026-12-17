import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ShieldX, X } from 'lucide-react';
import { apiUrl, apiFetch } from '../utils/api';
import ReasonInput from './ReasonInput';
import { sharedDetailsErrors } from '../utils/erasure';

const money = (pence) => `£${(pence / 100).toFixed(2)}`;
const formatDay = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

const EMPTY_LOOKUP = { email: '', firstName: '', lastName: '', dob: '', affiliationNumber: '' };
const EMPTY_SHARED = { contactName: '', contactRelationship: 'Parent', phone: '', email: '', address: '', postcode: '', emergencyName: '', emergencyPhone: '', emergencyRelationship: '' };
const SHARED_FIELDS = [['contactName', 'Contact name'], ['contactRelationship', 'Relationship to the children'], ['phone', 'Phone'], ['email', 'Email'], ['address', 'Address'], ['postcode', 'Postcode'],
  ['emergencyName', 'Emergency contact name'], ['emergencyPhone', 'Emergency contact phone'], ['emergencyRelationship', 'Emergency contact relationship']];

/**
 * GDPR erasure for one person (from the member register) or anyone found by email, name and date of birth, which also
 * reaches records that were already deleted. Shows exactly what will happen before anything is erased.
 */
export default function GdprErasurePanel({ adminUser, start, onClose, onErased }) {
  const [lookup, setLookup] = useState(EMPTY_LOOKUP);
  const [query, setQuery] = useState(start.membershipId ? { membershipId: start.membershipId } : null);
  const [scope, setScope] = useState('');
  const [preview, setPreview] = useState(null);
  const [shared, setShared] = useState(EMPTY_SHARED);
  const [confirmation, setConfirmation] = useState('');
  const [paymentsConfirmed, setPaymentsConfirmed] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const closeButton = useRef(null);

  const post = useCallback(async (path, body) => {
    const token = await adminUser.getIdToken(true);
    const response = await apiFetch(apiUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed.'), { data });
    return data;
  }, [adminUser]);

  useEffect(() => {
    if (!query) return undefined;
    let active = true;
    setBusy(true);
    setError('');
    post('/api/admin/gdpr/preview', { ...query, scope: scope || 'person' })
      .then((data) => { if (active) setPreview(data); })
      .catch((previewError) => { if (active) { setPreview(null); setError(previewError.message); } })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [query, scope, post]);

  useEffect(() => {
    closeButton.current?.focus();
    const onKey = (event) => { if (event.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const hasFamily = preview?.family.length > 1;
  const adultsErased = preview?.people.some((person) => !person.junior);
  const needsShared = scope === 'person' && preview?.remaining.length > 0 && adultsErased;
  const sharedProblems = needsShared ? sharedDetailsErrors(shared) : [];
  const nothingFound = preview && !preview.people.length && !preview.deletedRecords.length;
  const familyChoiceMissing = hasFamily && !scope;
  const ready = preview && !nothingFound && !familyChoiceMissing && !sharedProblems.length && !preview.warnings.length
    && confirmation === 'ERASE' && paymentsConfirmed && Boolean(reason.trim()) && !busy;

  const submit = async (event) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      const data = await post('/api/admin/gdpr/erase', { ...query, scope: scope || 'person', confirm: 'ERASE', confirmCancellation: paymentsConfirmed, reason, ...(scope === 'person' && preview.remaining.length ? { sharedDetails: shared } : {}) });
      setResult(data);
      onErased?.();
    } catch (eraseError) {
      setError(eraseError.message);
    } finally {
      setBusy(false);
    }
  };

  const lookupChange = (key) => (event) => setLookup((current) => ({ ...current, [key]: event.target.value }));
  const sharedChange = (key) => (event) => setShared((current) => ({ ...current, [key]: event.target.value }));

  return <div className="ReportsModalBackdrop"><section className="ReportsDialog" role="dialog" aria-modal="true" aria-labelledby="gdpr-title">
    <div className="AdminListHeader"><h3 id="gdpr-title" className="tile_heading_bold_1"><ShieldX size={22} /> GDPR erasure</h3>
      <button ref={closeButton} type="button" className="EditorIconButton" onClick={onClose} disabled={busy} aria-label="Close"><X size={18} /></button></div>

    {result ? <>
      <p className="StatusText StatusTextSuccess" role="status">Erased {result.erased} member {result.erased === 1 ? 'record' : 'records'}, redacted {result.ordersRedacted} {result.ordersRedacted === 1 ? 'order' : 'orders'},
        cancelled {result.subscriptionsCancelled} Stripe {result.subscriptionsCancelled === 1 ? 'subscription' : 'subscriptions'}, stopped {result.subscriptionItemsStopped || 0} shared-subscription items,
        freed {result.eventTicketsReleased || 0} event {result.eventTicketsReleased === 1 ? 'place' : 'places'}, deleted {result.stripeCustomersDeleted || 0} Stripe customers,
        removed {result.justgoUnlinked || 0} FCC links from JustGo ({result.justgoAlreadyUnlinked || 0} already removed) and purged {result.earlierDeletionsPurged} earlier deleted {result.earlierDeletionsPurged === 1 ? 'record' : 'records'}.</p>
      <p className="ReportNotice">Still to do by hand:</p>
      <ul className="ReportItems">{[...result.warnings, ...result.manual].map((step) => <li key={step}>{step}</li>)}</ul>
      <button className="EditorCommand" type="button" onClick={onClose}>Close</button>
    </> : <>
      {!start.membershipId && <form className="CheckoutDetails" onSubmit={(event) => { event.preventDefault(); setScope(''); setConfirmation(''); setPaymentsConfirmed(false); setQuery({ ...lookup, affiliationNumber: lookup.affiliationNumber || undefined }); }}>
        <p className="ReportNotice">Find the person by email, name and date of birth. This also finds records that were deleted earlier. The membership number is optional.</p>
        <div className="CheckoutGrid">
          <label className="FormLabel">Email<input className="FormInput" type="email" required value={lookup.email} onChange={lookupChange('email')} /></label>
          <label className="FormLabel">First name<input className="FormInput" required value={lookup.firstName} onChange={lookupChange('firstName')} /></label>
          <label className="FormLabel">Last name<input className="FormInput" required value={lookup.lastName} onChange={lookupChange('lastName')} /></label>
          <label className="FormLabel">Date of birth<input className="FormInput" type="date" required value={lookup.dob} onChange={lookupChange('dob')} /></label>
          <label className="FormLabel">Membership number (optional)<input className="FormInput" value={lookup.affiliationNumber} onChange={lookupChange('affiliationNumber')} /></label>
        </div>
        <button className="EditorCommand" type="submit" disabled={busy}>{busy ? 'Looking up…' : 'Look up'}</button>
      </form>}

      {start.membershipId && <p className="ReportNotice">Erasing {start.name || 'this member'}.</p>}
      {error && <p className="StatusText StatusTextError" role="alert">{error}</p>}
      {nothingFound && <p className="ReportNotice" role="status">No member record or deleted record matches those details.</p>}

      {preview && !nothingFound && <form onSubmit={submit}>
        <div className="ReportDeleteWarning"><AlertTriangle size={22} /><div><strong>This cannot be undone.</strong>
          <p>Member details are removed from club records; anonymised financial records stay for the accounts. Their recurring items stop immediately, without stopping other members' payments. Complete any refunds before erasing; no refunds are made here.
            Stripe customer details are cleared and unused customers deleted. Stripe can retain historical invoices, payments and mandates; review these separately before treating the erasure as complete.</p></div></div>

        <h4 className="CartItemTitle">Member records to erase</h4>
        {preview.people.length ? <ul className="ReportItems">{preview.people.map((person) => <li key={person.id}>{person.name} ({person.junior ? 'junior' : person.tier || 'member'}, {person.status || 'no status'})</li>)}</ul> : <p className="text_container">None on the register.</p>}

        {preview.refundChecks?.length > 0 && <fieldset className="CheckoutFieldset">
          <legend>Check refunds first</legend>
          <p className="text_container">These event tickets are for events that have not finished. Once erased, the person is removed from the attendee list and their place is freed, but the club can no longer contact them about a refund. If a refund is due, make it from the order's Purchased item actions before erasing.</p>
          <ul className="ReportItems">{preview.refundChecks.map((ticket) => <li key={`${ticket.orderRef}-${ticket.lineId}`}>
            {ticket.attendee || 'Attendee'}: {ticket.name}{ticket.lastDate ? ` (ends ${formatDay(ticket.lastDate)})` : ''}, paid {money(ticket.pricePence)}{ticket.refundedPence ? `, ${money(ticket.refundedPence)} already refunded` : ''}. Order {ticket.orderRef}.
          </li>)}</ul>
        </fieldset>}

        {hasFamily && <fieldset className="CheckoutFieldset">
          <legend>This person is part of a family membership</legend>
          <p className="text_container">{preview.family.map((member) => member.name).join(', ')}. Choose how to handle the family.</p>
          <label className="CheckoutCheck"><input type="radio" name="gdpr-scope" checked={scope === 'family'} onChange={() => { setScope('family'); setConfirmation(''); setPaymentsConfirmed(false); }} /> Erase the whole family ({preview.family.length} people)</label>
          <label className="CheckoutCheck"><input type="radio" name="gdpr-scope" checked={scope === 'person'} onChange={() => { setScope('person'); setConfirmation(''); setPaymentsConfirmed(false); }} /> Erase only {start.membershipId ? (start.name || 'this person') : 'the matched person'} and keep the rest of the family</label>
        </fieldset>}

        {needsShared && <fieldset className="CheckoutFieldset">
          <legend>New shared details for the family who stay</legend>
          <p className="text_container">The remaining members shared this person's address, email and emergency contact, so each of their records needs these replaced.</p>
          <div className="CheckoutGrid">{SHARED_FIELDS.map(([key, label]) => <label className="FormLabel" key={key}>{label}<input className="FormInput" type={key === 'email' ? 'email' : 'text'} value={shared[key]} onChange={sharedChange(key)} /></label>)}</div>
          {sharedProblems.length > 0 && confirmation && <p className="StatusText StatusTextError" role="alert">{sharedProblems[0]}</p>}
        </fieldset>}

        <ul className="ReportItems">
          <li>{preview.ordersRedacted} {preview.ordersRedacted === 1 ? 'order' : 'orders'} will have personal details removed (amounts and items are kept).</li>
          <li>Their event tickets are removed from attendee lists and check-in, and their places freed; what was paid stays on the order as a financial record.</li>
          <li>{preview.subscriptionsToCancel.length} Stripe {preview.subscriptionsToCancel.length === 1 ? 'subscription' : 'subscriptions'} will be cancelled.</li>
          {(preview.subscriptionItemsToStop || []).map((stop) => <li key={stop.id}>Monthly payments stop for {stop.itemNames.join(', ')} on {stop.id}; the payer keeps paying for everyone else.</li>)}
          <li>{preview.related.discountCodes} voucher or discount {preview.related.discountCodes === 1 ? 'code' : 'codes'}, {preview.related.lists} form {preview.related.lists === 1 ? 'submission' : 'submissions'} and {preview.related.stripeRecords} Stripe mirror {preview.related.stripeRecords === 1 ? 'record' : 'records'} will be cleared.</li>
          <li>{preview.deletedRecords.length} earlier deleted {preview.deletedRecords.length === 1 ? 'record' : 'records'} will be permanently purged{preview.deletedRecords.length ? `: ${preview.deletedRecords.map((entry) => entry.summary?.label).join(', ')}` : ''}.</li>
          {preview.people.some((person) => person.justgo) && <li>FCC will be unlinked from their JustGo accounts, with removal confirmed before erasure completes. Their JustGo accounts and other clubs remain; wider erasure must be requested separately from JustGo.</li>}
          {preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>

        <label className="FormLabel SpaceT4">Type ERASE to confirm<input className="FormInput" autoComplete="off" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={busy || familyChoiceMissing} /></label>
        <label className="AdminCheckbox SpaceT4"><input type="checkbox" checked={paymentsConfirmed} onChange={(event) => setPaymentsConfirmed(event.target.checked)} disabled={busy || familyChoiceMissing} /> I confirm stopping future recurring payments and have handled any refunds first.</label>
        <ReasonInput value={reason} onChange={setReason} disabled={busy || familyChoiceMissing} />
        {familyChoiceMissing && <p className="StatusText" role="status">Choose how to handle the family first.</p>}
        {preview.warnings.length > 0 && <p className="StatusTextError" role="alert">Resolve the subscription warnings above before erasing.</p>}
        <button className="EditorCommand TileRemove" type="submit" disabled={!ready}><ShieldX size={18} /> {busy ? 'Working…' : 'Erase personal data'}</button>
      </form>}
    </>}
  </section></div>;
}
