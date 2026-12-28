import React, { useCallback, useEffect, useState } from 'react';
import { Mail } from 'lucide-react';
import { apiUrl, apiFetch } from '../utils/api';
import { clubYearLabel } from '../utils/clubYear';

const dayLabel = (millis) => new Date(millis).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
const MANUAL_GROUPS = [['active', 'Active members'], ['expired-recent', 'Expired within a year'], ['expired-old', 'Expired over a year ago'], ['unconfirmed', 'Membership unconfirmed'], ['unknown-method', 'Renewal method unknown']];

/** Renewal emails for next club year: who still needs one and a button to send them now rather than waiting for 1 February. */
export default function RenewalsPanel({ adminUser }) {
  const [summary, setSummary] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [oldContacts, setOldContacts] = useState(null);
  const [selectedContacts, setSelectedContacts] = useState([]);
  const [addressesVerified, setAddressesVerified] = useState(false);
  const [manualGroups, setManualGroups] = useState([]);
  const [manualCursor, setManualCursor] = useState('');

  const request = useCallback(async (path, options = {}) => {
    const token = await adminUser.getIdToken();
    const response = await apiFetch(apiUrl(path), { ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });
    const result = await response.json().catch(() => null);
    if (!result) throw new Error('The API server did not respond. For local development set VITE_API_BASE_URL (see DEVELOPMENT.md).');
    if (!response.ok) throw new Error(result.error || 'Request failed.');
    return result;
  }, [adminUser]);

  const load = useCallback(() => request('/api/admin/renewals').then(setSummary).catch((loadError) => setError(loadError.message)), [request]);
  useEffect(() => { load(); }, [load]);

  const send = async () => {
    const payers = summary.subscriptions?.notEmailed || 0;
    if (!window.confirm(`Email a renewal link to ${summary.unsentContacts} contact address${summary.unsentContacts === 1 ? '' : 'es'}${payers ? `, including ${payers} subscription${payers === 1 ? '' : 's'} to confirm or cancel` : ''} now?`)) return;
    setError('');
    setMessage('');
    setSending(true);
    try {
      const result = await request('/api/admin/renewals/send', { method: 'POST', body: '{}' });
      const failures = (result.failures || 0) + (result.subscriptionFailures || 0);
      setMessage(`Sent ${result.emails} renewal email${result.emails === 1 ? '' : 's'} covering ${result.members} member${result.members === 1 ? '' : 's'}, and ${result.subscriptionEmails || 0} email${result.subscriptionEmails === 1 ? '' : 's'} about subscriptions only.${failures ? ` ${failures} could not be sent; try again later.` : ''}`);
      await load();
    } catch (sendError) {
      setError(sendError.message);
    } finally {
      setSending(false);
    }
  };

  const reviewOldContacts = async (cursor = '') => {
    setError(''); setSending(true);
    try {
      const query = new URLSearchParams({ groups: manualGroups.join(','), ...(cursor ? { cursor } : {}) });
      setOldContacts(await request(`/api/admin/renewals/manual-contacts?${query}`));
      setManualCursor(cursor);
      setSelectedContacts([]); setAddressesVerified(false);
    } catch (failure) { setError(failure.message); }
    finally { setSending(false); }
  };

  const sendOldContacts = async (mode = 'review') => {
    const contacts = oldContacts.contacts.filter((entry) => selectedContacts.includes(entry.id)).map(({ id, email, group }) => ({ id, email, group }));
    const action = mode === 'renewal' ? 'Send normal renewal links to eligible selected members' : 'Email selected records for review';
    if (!window.confirm(`${action}? Shared addresses receive one email.`)) return;
    setError(''); setMessage(''); setSending(true);
    try {
      const result = await request('/api/admin/renewals/manual-contacts', { method: 'POST', body: JSON.stringify({ contacts, verifiedAddresses: addressesVerified, mode }) });
      setMessage(`${mode === 'renewal' ? 'Renewal' : 'Review'} emails sent: ${result.sent}; ${result.skipped} skipped as changed or ineligible; ${result.failures} failed.`);
      const query = new URLSearchParams({ groups: manualGroups.join(','), ...(manualCursor ? { cursor: manualCursor } : {}) });
      setOldContacts(await request(`/api/admin/renewals/manual-contacts?${query}`));
      setSelectedContacts([]); setAddressesVerified(false);
    } catch (failure) { setError(failure.message); }
    finally { setSending(false); }
  };

  return (
    <section className="main_tile SpaceT6">
      <div className="AdminListHeader"><div><span className="tile_eyebrow">Membership</span><h3 className="tile_heading_bold_2">Renewal emails</h3></div></div>
      <p className="text_container SpaceB4">One email per address covers any website renewals, volunteering and subscriptions. Subscriptions continue at the new price from 1 March unless cancelled.</p>
      {summary && <p className="text_container SpaceB4">
        {summary.renewalYear && `For ${clubYearLabel(summary.renewalYear)}: `}{summary.members} member{summary.members === 1 ? '' : 's'} at {summary.contacts} contact address{summary.contacts === 1 ? '' : 'es'} still to renew; {summary.unsentContacts} not yet emailed.
        {' '}Automatic send: {dayLabel(summary.scheduledFrom)}. Reminder if not renewed: {dayLabel(summary.reminderFrom)}. Basket, volunteer and Confirm all links expire after 21 March.
      </p>}
      {summary?.subscriptions && <p className="text_container SpaceB4">
        Subscriptions for {clubYearLabel(summary.subscriptions.renewalYear)}: {summary.subscriptions.confirmed} confirmed, {summary.subscriptions.unconfirmed} unconfirmed (carrying on), {summary.subscriptions.cancelled} cancelled; {summary.subscriptions.notEmailed} payer{summary.subscriptions.notEmailed === 1 ? '' : 's'} not yet emailed.
      </p>}
      {summary && !summary.open && <p className="text_container text_container_note">Staff can send renewal emails from {dayLabel(summary.opens)}.</p>}
      {message && <p className="StatusText StatusTextSuccess">{message}</p>}{error && <p className="StatusText StatusTextError">{error}</p>}
      <button className="FormSubmitButton" type="button" onClick={send} disabled={sending || !summary?.open || !(summary.unsentContacts || summary.subscriptions?.notEmailed)}><Mail className="IconMd" /> {sending ? 'Sending…' : 'Send renewal emails now'}</button>
      <p className="text_container text_container_note">To resend one member's email, open them in Reports.</p>
      <h4 className="CartItemTitle SpaceT6">Manual membership review</h4>
      <p className="text_container_note">Choose a neutral review message for uncertain records, or a normal renewal link for eligible confirmed members.</p>
      {MANUAL_GROUPS.map(([value, label]) => <label key={value} className="AdminCheckbox"><input type="checkbox" checked={manualGroups.includes(value)} disabled={sending} onChange={(event) => {
        setManualGroups((current) => event.target.checked ? [...current, value] : current.filter((group) => group !== value));
        setOldContacts(null); setSelectedContacts([]); setAddressesVerified(false); setManualCursor('');
      }} /> {label}</label>)}
      <button className="EditorCommand" type="button" disabled={sending || !manualGroups.length} onClick={() => reviewOldContacts()}><Mail size={18} /> Review selected groups</button>
      {oldContacts && <div className="SpaceT4">
        <p className="text_container_note">Check each address before selecting it. Sandbox dates and addresses may be outdated; external renewals are identified below.</p>
        {oldContacts.contacts.length > 0 && <label className="AdminCheckbox"><input type="checkbox" checked={oldContacts.contacts.every((entry) => selectedContacts.includes(entry.id))} disabled={sending} onChange={(event) => {
          setSelectedContacts(event.target.checked ? oldContacts.contacts.map((entry) => entry.id) : []); setAddressesVerified(false);
        }} /> Select all shown</label>}
        {oldContacts.contacts.length ? <ul className="ReportItems">{oldContacts.contacts.map((entry) => <li key={entry.id}>
          <label className="AdminCheckbox"><input type="checkbox" checked={selectedContacts.includes(entry.id)} disabled={sending} onChange={(event) => {
            setSelectedContacts((current) => event.target.checked ? [...current, entry.id] : current.filter((id) => id !== entry.id));
            setAddressesVerified(false);
          }} /> {entry.name || entry.id} ({entry.id}), {entry.email}, {MANUAL_GROUPS.find(([value]) => value === entry.group)?.[1]}
            {entry.end ? `, ${entry.sandbox ? 'sandbox last day' : 'last covered day'} ${new Date(entry.end - (entry.sandbox ? 86400000 : 1)).toLocaleDateString('en-GB', { timeZone: entry.sandbox ? 'UTC' : 'Europe/London' })}` : ''}
            {entry.externalRenewal ? ', external renewal marked' : ''}{entry.lastSent ? `, emailed ${dayLabel(entry.lastSent)}` : ''}</label>
        </li>)}</ul> : <p className="text_container_note">No eligible contacts to review.</p>}
        {oldContacts.remaining > 0 && <button className="EditorCommand" type="button" disabled={sending} onClick={() => reviewOldContacts(oldContacts.nextCursor)}>Next {Math.min(oldContacts.remaining, 100)} records</button>}
        {manualCursor && <button className="EditorCommand" type="button" disabled={sending} onClick={() => reviewOldContacts()}>First page</button>}
        {oldContacts.contacts.length > 0 && <><label className="AdminCheckbox"><input type="checkbox" checked={addressesVerified} disabled={sending} onChange={(event) => setAddressesVerified(event.target.checked)} /> I have checked the selected contact addresses are current.</label>
          <button className="EditorCommand" type="button" disabled={sending || !addressesVerified || !selectedContacts.length} onClick={() => sendOldContacts('review')}><Mail size={18} /> Send review email ({selectedContacts.length})</button>
          <button className="EditorCommand" type="button" disabled={sending || !addressesVerified || !selectedContacts.some((id) => {
            const group = oldContacts.contacts.find((entry) => entry.id === id)?.group;
            return group && !['unconfirmed', 'unknown-method'].includes(group);
          })} onClick={() => sendOldContacts('renewal')}><Mail size={18} /> Send normal renewal to eligible selected</button></>}
      </div>}
    </section>
  );
}
