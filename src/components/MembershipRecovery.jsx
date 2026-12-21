import React, { useState } from 'react';
import { Check, LifeBuoy, Search } from 'lucide-react';
import { apiFetch, apiUrl } from '../utils/api';

const post = async (path, body) => {
  const response = await apiFetch(apiUrl(path), { method: 'POST', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'The request did not complete. Please try again.');
  return result;
};

export default function MembershipRecovery({ person, junior, contactEmail, onVerified, onClear, onBusyChange }) {
  const [identity, setIdentity] = useState({ firstName: person.firstName || '', lastName: person.lastName || '', dob: person.dob || '',
    number: person.affiliationNumber || '', email: junior ? person.guardian?.email || '' : person.email || '' });
  const [replyEmail, setReplyEmail] = useState(contactEmail || '');
  const [recovery, setRecovery] = useState(null);
  const [code, setCode] = useState('');
  const [help, setHelp] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(Boolean(person.recoveryToken));

  const run = (action) => async (event) => {
    event.preventDefault();
    setBusy(true); onBusyChange(true); setError(''); setMessage('');
    try { await action(); } catch (requestError) { setError(requestError.message || 'The request did not complete.'); }
    finally { setBusy(false); onBusyChange(false); }
  };
  const change = (field) => (event) => setIdentity((current) => ({ ...current, [field]: event.target.value }));
  const find = run(async () => {
    const result = await post('/api/membership-recovery', identity);
    if (!result.found) { setMessage('We could not find one matching record. Check the details or request help.'); return; }
    setRecovery(result); setCode('');
  });
  const verify = run(async () => {
    const result = await post('/api/membership-recovery/verify', { token: recovery.token, code });
    onVerified({ ...identity, email: result.email, recoveryToken: result.recoveryToken });
    setDone(true);
  });
  const requestHelp = run(async () => {
    await post('/api/membership-recovery/help', { ...identity, contactEmail: replyEmail });
    setMessage('Your request has been sent to the club. We will contact you to check your details.');
    setHelp(false);
  });

  if (done) return <div><p className="StatusTextSuccess" role="status"><Check size={18} /> Membership email verified.</p>
    <button type="button" className="ContentLink" onClick={onClear}>Verify again</button></div>;
  return <div className="SpaceY2">
    {!recovery ? <form onSubmit={find} className="SpaceY2">
      <div className="CheckoutGrid">
        <label className="FormLabel">First name<input className="FormInput" required maxLength="80" value={identity.firstName} onChange={change('firstName')} /></label>
        <label className="FormLabel">Last name<input className="FormInput" required maxLength="80" value={identity.lastName} onChange={change('lastName')} /></label>
        <label className="FormLabel">Date of birth<input className="FormInput" type="date" required value={identity.dob} onChange={change('dob')} /></label>
        <label className="FormLabel">Membership number, if known<input className="FormInput" maxLength="40" value={identity.number} onChange={change('number')} /></label>
        <label className="FormLabel">Email on your membership, if known<input className="FormInput" type="email" maxLength="254" value={identity.email} onChange={change('email')} /></label>
      </div>
      <button type="submit" className="EditorCommand" disabled={busy}><Search size={18} /> {busy ? 'Checking…' : 'Find my membership'}</button>
    </form> : <form onSubmit={verify} className="SpaceY2">
      <p role="status">We sent a code to {recovery.hint}.</p>
      <label className="FormLabel">Six-digit code<input className="FormInput" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength="6" required value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} /></label>
      <button type="submit" className="EditorCommand" disabled={busy}><Check size={18} /> {busy ? 'Checking…' : 'Verify code'}</button>
      <button type="button" className="EditorCommand" disabled={busy} onClick={() => { setRecovery(null); setCode(''); }}>Change details</button>
    </form>}
    {!help ? <button type="button" className="ContentLink" disabled={busy} onClick={() => { setHelp(true); setError(''); setMessage(''); }}><LifeBuoy size={16} /> I need help accessing this membership</button>
      : <form onSubmit={requestHelp} className="SpaceY2">
        <div className="CheckoutGrid">
          <label className="FormLabel">First name for this request<input className="FormInput" required maxLength="80" value={identity.firstName} onChange={change('firstName')} /></label>
          <label className="FormLabel">Last name for this request<input className="FormInput" required maxLength="80" value={identity.lastName} onChange={change('lastName')} /></label>
        </div>
        <label className="FormLabel">Email for the club to contact you<input className="FormInput" type="email" required maxLength="254" value={replyEmail} onChange={(event) => setReplyEmail(event.target.value)} /></label>
        <button type="submit" className="EditorCommand" disabled={busy}><LifeBuoy size={18} /> {busy ? 'Sending…' : 'Request help'}</button>
        <button type="button" className="EditorCommand" disabled={busy} onClick={() => setHelp(false)}>Cancel</button>
      </form>}
    {error && <p className="StatusTextError" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </div>;
}