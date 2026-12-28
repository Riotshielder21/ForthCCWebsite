import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Bell, RefreshCw, RotateCcw, Check, Mail, UserRound } from 'lucide-react';
import { apiUrl, apiFetch } from '../utils/api';

const when = (value) => value ? new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';

function ImportedIdentityForm({ entry, busy, onCancel, onSave }) {
  const [values, setValues] = useState({ firstName: entry.identityDetails?.firstName || '', lastName: entry.identityDetails?.lastName || '',
    dob: entry.identityDetails?.dob || '', email: entry.email || '', note: '', verified: false, guardianVerified: false });
  const set = (key) => (event) => setValues((current) => ({ ...current, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }));
  return <form className="NeedsAttentionResolve" onSubmit={(event) => { event.preventDefault(); onSave(values); }}>
    <p>Confirm the member's identity and contact email directly with them or their authorized guardian before updating record {entry.data.memberId}.</p>
    <label className="FormLabel">First name<input className="FormInput" required maxLength={80} value={values.firstName} onChange={set('firstName')} /></label>
    <label className="FormLabel">Last name<input className="FormInput" required maxLength={80} value={values.lastName} onChange={set('lastName')} /></label>
    <label className="FormLabel">Date of birth<input className="FormInput" type="date" required value={values.dob} onChange={set('dob')} /></label>
    <label className="FormLabel">Contact email<input className="FormInput" type="email" required maxLength={254} value={values.email} onChange={set('email')} /></label>
    <label className="FormLabel">How the member or guardian confirmed the details<input className="FormInput" required maxLength={500} value={values.note} onChange={set('note')} /></label>
    <label className="AdminCheckbox"><input type="checkbox" checked={values.verified} onChange={set('verified')} /> I directly confirmed the identity and email, and matched the name and date of birth to FCC records.</label>
    {entry.data.requiresGuardian && <label className="AdminCheckbox"><input type="checkbox" checked={values.guardianVerified} onChange={set('guardianVerified')} /> I verified the guardian.</label>}
    <button className="EditorCommand" type="submit" disabled={busy || !values.verified || (entry.data.requiresGuardian && !values.guardianVerified)}><Check size={18} /> Verify and activate</button>
    <button className="EditorCommand" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
  </form>;
}

function ImportedContactForm({ entry, busy, onCancel, onSave }) {
  const [values, setValues] = useState({ phone: entry.contactDetails?.phone || '', address: entry.contactDetails?.address || '',
    postcode: entry.contactDetails?.postcode || '', emergencyContact: { name: entry.contactDetails?.emergencyContact?.name || '',
      relationship: entry.contactDetails?.emergencyContact?.relationship || '', phone: entry.contactDetails?.emergencyContact?.phone || '' },
    note: '', verified: false });
  const set = (key) => (event) => setValues((current) => ({ ...current, [key]: event.target.value }));
  const setEmergency = (key) => (event) => setValues((current) => ({ ...current,
    emergencyContact: { ...current.emergencyContact, [key]: event.target.value } }));
  return <form className="NeedsAttentionResolve" onSubmit={(event) => { event.preventDefault(); onSave(values); }}>
    <p>Correct these details on member {entry.data.memberId}. Saving resolves this review once all contact details are valid.</p>
    <label className="FormLabel">Contact phone<input className="FormInput" type="tel" required maxLength={40} value={values.phone} onChange={set('phone')} /></label>
    <label className="FormLabel">Address<input className="FormInput" required maxLength={300} value={values.address} onChange={set('address')} /></label>
    <label className="FormLabel">Postcode<input className="FormInput" required maxLength={12} value={values.postcode} onChange={set('postcode')} /></label>
    <label className="FormLabel">Emergency contact name<input className="FormInput" required maxLength={120} value={values.emergencyContact.name} onChange={setEmergency('name')} /></label>
    <label className="FormLabel">Emergency contact relationship<input className="FormInput" required maxLength={60} value={values.emergencyContact.relationship} onChange={setEmergency('relationship')} /></label>
    <label className="FormLabel">Emergency contact phone<input className="FormInput" type="tel" required maxLength={40} value={values.emergencyContact.phone} onChange={setEmergency('phone')} /></label>
    <label className="FormLabel">How these details were checked<input className="FormInput" required maxLength={500} value={values.note} onChange={set('note')} /></label>
    <label className="AdminCheckbox"><input type="checkbox" checked={values.verified} onChange={(event) => setValues((current) => ({ ...current, verified: event.target.checked }))} /> I verified these contact details with the member or guardian.</label>
    <button className="EditorCommand" type="submit" disabled={busy || !values.verified}><Check size={18} /> Save and resolve</button>
    <button className="EditorCommand" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
  </form>;
}

/** Payment and subscription problems the website could not sort out by itself, newest first. */
export default function NeedsAttentionPanel({ adminUser, onOpenRecord, onOpenMember }) {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [resolving, setResolving] = useState(null);
  const [reconciling, setReconciling] = useState(null);
  const [confirmedNoSession, setConfirmedNoSession] = useState(false);
  const [confirmedReplacementReconciliation, setConfirmedReplacementReconciliation] = useState(false);
  const [note, setNote] = useState('');
  const [recovering, setRecovering] = useState(null);
  const [memberId, setMemberId] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoveryHint, setRecoveryHint] = useState('');
  const [identityReview, setIdentityReview] = useState(null);
  const [identityMemberId, setIdentityMemberId] = useState('');
  const [identityVerified, setIdentityVerified] = useState(false);
  const [importReview, setImportReview] = useState(null);
  const [importContactReview, setImportContactReview] = useState(null);
  const [open, setOpen] = useState(true);

  const request = useCallback(async (path, method = 'GET', body) => {
    const token = await adminUser.getIdToken();
    const response = await apiFetch(apiUrl(path), { method, cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'The request did not complete.');
    return result;
  }, [adminUser]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { setEntries((await request('/api/admin/attention')).entries || []); }
    catch (loadError) { setError(loadError.message); }
    finally { setLoading(false); }
  }, [request]);
  useEffect(() => { load(); }, [load]);

  const retry = async (entry) => {
    setBusy(entry.id);
    setError('');
    setMessage('');
    try {
      const result = await request(`/api/admin/attention/${encodeURIComponent(entry.id)}/retry`, 'POST', {});
      setMessage(result.message);
      await load();
    } catch (retryError) {
      setError(retryError.message);
      await load();
    } finally { setBusy(''); }
  };
  const reconcileCheckout = async (entry) => {
    setBusy(entry.id);
    setError('');
    setMessage('');
    try {
      const result = await request(`/api/admin/attention/${encodeURIComponent(entry.id)}/reconcile-checkout`, 'POST',
        entry.data?.checkoutNeedsReconciliation ? { confirmNoSession: true } : {});
      setReconciling(null);
      setConfirmedNoSession(false);
      setMessage(result.message);
      await load();
    } catch (reconcileError) {
      setError(reconcileError.message);
      await load();
    } finally { setBusy(''); }
  };
  const resolve = async (event) => {
    event.preventDefault();
    setBusy(resolving.id);
    setError('');
    try {
      await request(`/api/admin/attention/${encodeURIComponent(resolving.id)}/resolve`, 'POST', {
        note, ...(resolving.data?.erasureReconciliation ? { confirmReplacementReconciliation: true } : {})
      });
      setResolving(null);
      setConfirmedReplacementReconciliation(false);
      setNote('');
      setMessage('Marked resolved.');
      await load();
    } catch (resolveError) { setError(resolveError.message); }
    finally { setBusy(''); }
  };

  const sendRecoveryCode = async (event) => {
    event.preventDefault(); setBusy(recovering.id); setError(''); setMessage('');
    try {
      const result = await request(`/api/admin/attention/${encodeURIComponent(recovering.id)}/membership-code`, 'POST', { memberId });
      setRecoveryHint(result.hint); setRecoveryCode(''); setRecovering({ ...recovering, sent: true });
      await load();
    } catch (sendError) { setError(sendError.message); }
    finally { setBusy(''); }
  };
  const verifyRecoveryCode = async (event) => {
    event.preventDefault(); setBusy(recovering.id); setError('');
    try {
      await request(`/api/admin/attention/${encodeURIComponent(recovering.id)}/membership-code/verify`, 'POST', { code: recoveryCode });
      setRecovering(null); setRecoveryCode(''); setMessage('The existing membership email was verified.');
      await load();
    } catch (verifyError) { setError(verifyError.message); }
    finally { setBusy(''); }
  };

  const confirmJustgoIdentity = async (event) => {
    event.preventDefault(); setBusy(identityReview.id); setError(''); setMessage('');
    try {
      await request(`/api/admin/attention/${encodeURIComponent(identityReview.id)}/confirm-justgo-match`, 'POST', {
        memberId: identityMemberId, reviewRevision: identityReview.revision, verified: identityVerified
      });
      setIdentityReview(null); setIdentityMemberId(''); setIdentityVerified(false);
      setMessage('Identity confirmed. The next live JustGo sync will check it again before linking.');
      await load();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(''); }
  };

  const confirmImport = async (values) => {
    setBusy(importReview.id); setError(''); setMessage('');
    try {
      const result = await request(`/api/admin/attention/${encodeURIComponent(importReview.id)}/resolve-import`, 'POST', values);
      setImportReview(null);
      setMessage(result.contactPending ? 'Identity verified. Contact details still need attention.' : 'Imported membership verified.');
      await load();
    } catch (failure) { setError(failure.message); } finally { setBusy(''); }
  };

  const confirmImportContact = async (values) => {
    setBusy(importContactReview.id); setError(''); setMessage('');
    try {
      await request(`/api/admin/attention/${encodeURIComponent(importContactReview.id)}/resolve-import-contact`, 'POST', values);
      setImportContactReview(null); setMessage('Member contact details updated and review resolved.');
      await load();
    } catch (failure) { setError(failure.message); } finally { setBusy(''); }
  };
  if (!error && !entries.length) {
    return <section className="NeedsAttentionClear" aria-label="Needs attention">
      {message && <p className="StatusTextSuccess" role="status">{message}</p>}
      <button type="button" className="EditorIconButton NeedsAttentionBell" disabled={loading} onClick={load}
        title={loading ? 'Checking for alerts…' : 'Nothing needs attention. Check again'}
        aria-label={loading ? 'Checking for alerts' : 'Nothing needs attention. Check again'}><Bell size={16} /></button>
    </section>;
  }

  return <section className="NeedsAttention" aria-labelledby="needs-attention-heading">
    <header className="NeedsAttentionHeader">
      <button type="button" className="NeedsAttentionToggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <AlertTriangle size={20} /> <h3 id="needs-attention-heading">Needs attention ({loading ? 'checking' : error ? 'unavailable' : entries.length})</h3>
      </button>
      <button type="button" className="EditorIconButton" title="Refresh" aria-label="Refresh needs attention" disabled={loading} onClick={load}><RefreshCw size={18} /></button>
    </header>
    {message && <p className="StatusTextSuccess" role="status">{message}</p>}
    {error && <p className="StatusTextError" role="alert">{error}</p>}
    {open && entries.length > 0 && <ul className="NeedsAttentionList">
      {entries.map((entry) => <li key={entry.id} className="NeedsAttentionItem">
        <div>
          <strong>{entry.title}{entry.memberName ? `: ${entry.memberName}` : ''}</strong>{entry.occurrences > 1 && <span className="ReportWarning">seen {entry.occurrences} times</span>}
          <p>{entry.detail}</p>
          {entry.data?.checkoutSessionId && <p className="NeedsAttentionMeta">Stripe Checkout Session: {entry.data.checkoutSessionId}</p>}
          {entry.kind === 'membership-recovery' && entry.data?.recoveryVerification?.state === 'verified'
            && <p className="StatusTextSuccess">Existing email verified for member {entry.data.recoveryVerification.memberId}.</p>}
          {entry.kind === 'justgo-identity' && <ul className="ReportItems">{(entry.data?.candidates || []).map((candidate) => <li key={candidate.memberId}>
            {candidate.memberId}: matching {candidate.matched?.join(', ') || 'none'}; conflicting {candidate.conflicts?.join(', ') || 'none'}
          </li>)}</ul>}
          {entry.kind === 'justgo-identity' && entry.data?.candidateCount > (entry.data?.candidates?.length || 0)
            && <p className="StatusTextError">More possible matches exist than can be shown here. Reconcile them before confirming.</p>}
          <p className="NeedsAttentionMeta">{when(entry.createdAt)}
            {['membership-import', 'membership-import-consent'].includes(entry.kind) && entry.data?.memberId
              ? <> · Member {onOpenRecord ? <button type="button" className="ContentLink" onClick={() => onOpenRecord('members', entry.data.memberId)}>{entry.data.memberId}</button> : entry.data.memberId}</>
              : entry.orderRef && <> · Order {onOpenRecord ? <button type="button" className="ContentLink" onClick={() => onOpenRecord('orders', entry.orderRef)}>{entry.orderRef}</button> : entry.orderRef}</>}
            {entry.subscriptionId && <> · {entry.subscriptionId}</>}
            {entry.email && <> · {entry.email}</>}</p>
        </div>
        {importReview?.id === entry.id ? <ImportedIdentityForm entry={entry} busy={Boolean(busy)} onCancel={() => setImportReview(null)} onSave={confirmImport} />
          : importContactReview?.id === entry.id ? <ImportedContactForm entry={entry} busy={Boolean(busy)} onCancel={() => setImportContactReview(null)} onSave={confirmImportContact} />
          : identityReview?.id === entry.id ? <form className="NeedsAttentionResolve" onSubmit={confirmJustgoIdentity}>
          <label className="FormLabel">Suggested website record<select className="FormInput" required value={identityMemberId} disabled={Boolean(busy)} onChange={(event) => setIdentityMemberId(event.target.value)}>
            <option value="">Choose a record</option>{(entry.data?.candidates || []).map((candidate) => <option key={candidate.memberId} value={candidate.memberId}>{candidate.memberId}</option>)}
          </select></label>
          <label className="AdminCheckbox"><input type="checkbox" checked={identityVerified} disabled={Boolean(busy)} onChange={(event) => setIdentityVerified(event.target.checked)} /> I verified this is the same person in JustGo and the website record.</label>
            <button className="EditorCommand" type="submit" disabled={Boolean(busy) || !identityMemberId || !identityVerified}><Check size={18} /> Confirm match</button>
          <button className="EditorCommand" type="button" disabled={Boolean(busy)} onClick={() => setIdentityReview(null)}>Cancel</button>
        </form> : recovering?.id === entry.id ? <form className="NeedsAttentionResolve" onSubmit={recovering.sent ? verifyRecoveryCode : sendRecoveryCode}>
          {!recovering.sent ? <label className="FormLabel">Website member record ID
            <input className="FormInput" required maxLength={128} value={memberId} onChange={(event) => setMemberId(event.target.value)} />
          </label> : <>
            {recoveryHint && <p>Code sent to {recoveryHint}.</p>}
            <label className="FormLabel">Code read back by the member
              <input className="FormInput" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={recoveryCode}
                onChange={(event) => setRecoveryCode(event.target.value.replace(/\D/g, ''))} />
            </label>
          </>}
          <button className="EditorCommand" type="submit" disabled={Boolean(busy)}>{recovering.sent ? <Check size={18} /> : <Mail size={18} />}{recovering.sent ? 'Verify code' : 'Send code to email on record'}</button>
          <button className="EditorCommand" type="button" disabled={Boolean(busy)} onClick={() => setRecovering(null)}>Cancel</button>
        </form> : resolving?.id === entry.id
          ? <form className="NeedsAttentionResolve" onSubmit={resolve}>
            <label className="FormLabel">{entry.kind === 'membership-recovery' ? 'How identity was checked and what was done' : 'What was done'}<input className="FormInput" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} required autoFocus /></label>
            {entry.data?.erasureReconciliation && <label className="CheckoutCheck">
              <input type="checkbox" checked={confirmedReplacementReconciliation} onChange={(event) => setConfirmedReplacementReconciliation(event.target.checked)} />
              <span>I reconciled the checkout, old subscription and any outstanding credit in Stripe without contacting the erased member.</span>
            </label>}
            <button className="EditorCommand" type="submit" disabled={busy === entry.id || (entry.data?.erasureReconciliation && !confirmedReplacementReconciliation)}><Check size={18} /> Mark resolved</button>
            <button className="EditorCommand" type="button" onClick={() => { setResolving(null); setConfirmedReplacementReconciliation(false); }}>Cancel</button>
          </form>
          : reconciling?.id === entry.id
            ? <div className="NeedsAttentionResolve">
              <p>Check Stripe for order {entry.orderRef}. Continue only if you confirmed that no Checkout Session was created; if one exists or the result is uncertain, leave this entry open.</p>
              <label className="CheckoutCheck"><input type="checkbox" checked={confirmedNoSession} onChange={(event) => setConfirmedNoSession(event.target.checked)} />
                <span>I checked Stripe and confirmed there is no Checkout Session for this order.</span></label>
              <button className="EditorCommand" type="button" disabled={busy === entry.id || !confirmedNoSession} onClick={() => reconcileCheckout(entry)}>
                <Check size={18} /> {busy === entry.id ? 'Checking…' : 'Release invitation for retry'}
              </button>
              <button className="EditorCommand" type="button" disabled={busy === entry.id} onClick={() => { setReconciling(null); setConfirmedNoSession(false); }}>Cancel</button>
            </div>
          : <div className="ReportsRowActions">
            {entry.data?.erasureReconciliation
              ? <button className="EditorCommand" type="button" disabled={Boolean(busy)} onClick={() => { setResolving(entry); setNote(''); setConfirmedReplacementReconciliation(false); }}>Reconcile erasure…</button>
              : entry.data?.checkoutSessionNeedsReview
                ? <button className="EditorCommand" type="button" disabled={Boolean(busy)} onClick={() => reconcileCheckout(entry)}>Verify Stripe session</button>
                : entry.data?.checkoutNeedsReconciliation
              ? <button className="EditorCommand" type="button" disabled={Boolean(busy)} onClick={() => { setReconciling(entry); setConfirmedNoSession(false); }}>Reconcile checkout…</button>
              : entry.retry && <button className="EditorCommand" type="button" disabled={Boolean(busy)} onClick={() => retry(entry)}><RotateCcw size={18} /> {busy === entry.id ? 'Retrying…' : 'Retry'}</button>}
            {entry.kind === 'membership-recovery' && <button className="EditorCommand" type="button" disabled={Boolean(busy)} onClick={() => {
              setMemberId(entry.data?.recoveryVerification?.memberId || entry.data?.memberId || '');
              setRecoveryCode(''); setRecoveryHint(''); setRecovering({ id: entry.id, sent: entry.data?.recoveryVerification?.state === 'code-sent' });
            }}><Mail size={18} /> Verify existing email…</button>}
            {entry.kind === 'justgo-identity' && entry.data?.source === 'live' && <button className="EditorCommand" type="button" disabled={Boolean(busy) || entry.data?.candidateCount > (entry.data?.candidates?.length || 0)} onClick={() => {
              setIdentityMemberId(''); setIdentityVerified(false); setIdentityReview({ id: entry.id, revision: entry.data.reviewRevision });
            }}><Check size={18} /> Review suggested match…</button>}
            {entry.kind === 'justgo-renewal' && entry.data?.memberId && onOpenMember && <button className="EditorCommand" type="button" disabled={Boolean(busy)} onClick={() => onOpenMember(entry.data.memberId)}><UserRound size={18} /> Review member {entry.data.memberId}</button>}
            {entry.kind === 'membership-import' && entry.data?.requiresIdentity && <button className="EditorCommand" type="button" disabled={Boolean(busy)}
              onClick={() => setImportReview({ id: entry.id })}><Check size={18} /> Verify imported member…</button>}
            {entry.kind === 'membership-import' && entry.data?.requiresContact && <button className="EditorCommand" type="button" disabled={Boolean(busy)}
              onClick={() => setImportContactReview({ id: entry.id })}><Check size={18} /> Fix now…</button>}
            {!(entry.kind === 'membership-import' && (entry.data?.requiresIdentity || entry.data?.requiresContact))
              && <button className="EditorCommand" type="button" disabled={Boolean(busy)} onClick={() => { setResolving(entry); setNote(''); }}><Check size={18} /> Resolve…</button>}
          </div>}
      </li>)}
    </ul>}
  </section>;
}
