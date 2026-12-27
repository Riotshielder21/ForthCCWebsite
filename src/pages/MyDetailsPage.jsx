import React, { useEffect, useState } from 'react';
import { loadEmailSession, clearEmailSession, sessionRequest } from '../utils/emailSession';
import { validateDetailsUpdate } from '../utils/myDetails';
import { checkoutWording } from '../utils/consents';
import { useConsentWording } from '../utils/consentWordingClient';
import { NoticeDocument, PolicyTick } from '../components/NoticeDocument';
import EmailCodeSignIn from '../components/EmailCodeSignIn';
import PurchaseReceipt from '../components/PurchaseReceipt';
import { SEX_OPTIONS } from '../utils/sex';
import { watchPublishedNotices } from '../utils/noticesClient';
import { noticeVersionMap } from '../utils/notices';

const formFor = (household) => ({
  phone: household.phone, address: household.address, postcode: household.postcode
});

/** Each person's photo and video consent, saved as soon as it changes. JustGo households answer here too. */
function PhotoConsentChoices({ household, onSaved }) {
  const { photoVideo: PHOTO_CONSENT } = useConsentWording();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const people = household.people.filter((person) => !person.needsConsents && !person.needsIdentityReview);
  const change = (person) => async (event) => {
    const accepted = event.target.checked;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await sessionRequest('details', `/api/my-details/${encodeURIComponent(household.id)}/photo-consent/${encodeURIComponent(person.memberId)}`,
        { method: 'PUT', body: { accepted, wording: checkoutWording() } });
      onSaved(result.household);
      setMessage(`${person.firstName} ${person.lastName}: photo and video consent ${accepted ? 'given' : 'withdrawn'}.`);
    } catch (saveError) { setError(saveError.message); } finally { setBusy(false); }
  };
  if (!people.length) return null;
  return <fieldset className="CheckoutFieldset SpaceT4">
    <legend>{PHOTO_CONSENT.title}</legend>
    <p className="text_container">{PHOTO_CONSENT.label} Tick or untick each person; the change is saved straight away.</p>
    <details className="PolicyTickView SpaceB2">
      <summary>View the {PHOTO_CONSENT.title}</summary>
      <div className="PolicyTickBody"><NoticeDocument body={PHOTO_CONSENT.body} /></div>
    </details>
    <p className="CartItemMeta">How the club uses your information: <a href="/notices#privacy-notice">Privacy Notice</a> · <a href="/notices">all notices</a>.</p>
    {people.map((person) => <label key={person.memberId} className="CheckoutCheck">
      <input type="checkbox" checked={person.photoConsent === true} disabled={busy} onChange={change(person)} />
      {' '}{person.firstName} {person.lastName}{person.junior ? ' (under 18)' : ''}{person.photoConsent === null ? ' (not answered yet)' : ''}
    </label>)}
    {error && <p className="StatusTextError" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </fieldset>;
}

function MemberConsentForm({ household, person, onSaved }) {
  const { disclaimer, photoVideo } = useConsentWording();
  const [disclaimerAccepted, setDisclaimerAccepted] = useState(false);
  const [photo, setPhoto] = useState('');
  const [notices, setNotices] = useState({ notices: null, error: '' });
  const [agreedVersions, setAgreedVersions] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => watchPublishedNotices(setNotices), []);
  const versions = notices.notices ? noticeVersionMap(notices.notices) : null;
  const versionKey = versions ? JSON.stringify(versions) : '';
  const noticesAccepted = Boolean(versionKey) && agreedVersions === versionKey;
  const submit = async (event) => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const result = await sessionRequest('details', `/api/my-details/${encodeURIComponent(household.id)}/consents/${encodeURIComponent(person.memberId)}`,
        { method: 'PUT', body: { disclaimerAccepted, noticesAccepted, photoConsent: photo === 'yes', noticeVersions: versions,
          wording: checkoutWording({ disclaimer, photoVideo }) } });
      onSaved(result.household);
    } catch (saveError) { setError(saveError.message); } finally { setBusy(false); }
  };
  return <form className="FormContainer FormBody SpaceT4" onSubmit={submit}>
    <h4 className="FormLabel">Consents for {person.firstName} {person.lastName}</h4>
    <PolicyTick wording={disclaimer} checked={disclaimerAccepted} onChange={(event) => setDisclaimerAccepted(event.target.checked)} required disabled={busy} />
    <fieldset className="CheckoutFieldset">
      <legend>{photoVideo.title}</legend>
      <p className="text_container">{photoVideo.label}</p>
      <details className="PolicyTickView"><summary>View the {photoVideo.title}</summary><div className="PolicyTickBody"><NoticeDocument body={photoVideo.body} /></div></details>
      <label className="CheckoutCheck"><input type="radio" name={`photo-${person.memberId}`} value="yes" checked={photo === 'yes'} onChange={() => setPhoto('yes')} required disabled={busy} /> Yes</label>
      <label className="CheckoutCheck"><input type="radio" name={`photo-${person.memberId}`} value="no" checked={photo === 'no'} onChange={() => setPhoto('no')} disabled={busy} /> No</label>
    </fieldset>
    <label className="CheckoutCheck"><input type="checkbox" checked={noticesAccepted} disabled={!versions || busy} required
      onChange={(event) => setAgreedVersions(event.target.checked ? versionKey : '')} /> I have read and agree to the club notices.</label>
    {notices.notices?.length > 0 && <ul className="NoticeAgreementList">{notices.notices.map((notice) => <li key={notice.id}>
      <a href={`/notices#${encodeURIComponent(notice.id)}`} target="_blank" rel="noopener noreferrer">View the {notice.title}</a> (version {notice.currentVersion})
    </li>)}</ul>}
    {notices.error && <p className="StatusTextError" role="alert">The club notices could not be loaded. Please try again later.</p>}
    {error && <p className="StatusTextError" role="alert">{error}</p>}
    <button className="FormSubmitButton" type="submit" disabled={busy || !disclaimerAccepted || !noticesAccepted || !photo}>Save consent answers</button>
  </form>;
}

function SexChoices({ household, onSaved }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const change = (person) => async (event) => {
    const sex = event.target.value;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await sessionRequest('details', `/api/my-details/${encodeURIComponent(household.id)}/sex/${encodeURIComponent(person.memberId)}`,
        { method: 'PUT', body: { sex } });
      onSaved(result.household);
      setMessage(`${person.firstName} ${person.lastName}: Sex answer saved.`);
    } catch (saveError) { setError(saveError.message); } finally { setBusy(false); }
  };
  return <fieldset className="CheckoutFieldset SpaceT4">
    <legend>Sex</legend>
    {household.people.filter((person) => !person.needsIdentityReview).map((person) => <label key={person.memberId} className="FormLabel">
      Sex for {person.firstName} {person.lastName}{person.junior ? ' (under 18)' : ''}
      <select className="FormInput" value={person.sex} disabled={busy} onChange={change(person)}>
        <option value="">Choose</option>
        {SEX_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>)}
    {error && <p className="StatusTextError" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </fieldset>;
}

function EmergencyContactEditor({ household, person, onSaved }) {
  const [form, setForm] = useState(() => person.emergencyContact || { name: '', relationship: '', phone: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.value }));
  const save = async (event) => {
    event.preventDefault(); setBusy(true); setError(''); setMessage('');
    try {
      const result = await sessionRequest('details', `/api/my-details/${encodeURIComponent(household.id)}/emergency-contact/${encodeURIComponent(person.memberId)}`,
        { method: 'PUT', body: form });
      onSaved(result.household);
      setMessage(result.changed ? 'Emergency contact saved.' : 'No changes to save.');
    } catch (saveError) { setError(saveError.message); } finally { setBusy(false); }
  };
  return <form className="FormContainer FormBody SpaceT4" onSubmit={save}>
    <h4 className="FormLabel">Emergency contact for {person.firstName} {person.lastName}</h4>
    <label className="FormLabel">Name<input className="FormInput" maxLength="120" required value={form.name || ''} onChange={set('name')} /></label>
    <label className="FormLabel">Relationship<input className="FormInput" maxLength="60" required value={form.relationship || ''} onChange={set('relationship')} /></label>
    <label className="FormLabel">Phone<input className="FormInput" type="tel" maxLength="40" required value={form.phone || ''} onChange={set('phone')} /></label>
    <button className="FormSubmitButton" type="submit" disabled={busy}>Save emergency contact</button>
    {error && <p className="StatusTextError" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </form>;
}

function HouseholdEditor({ household, onSaved, onEmailChanged }) {
  const [form, setForm] = useState(() => formFor(household));
  const [newEmail, setNewEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = `/api/my-details/${encodeURIComponent(household.id)}`;

  const run = (action) => async (event) => {
    event.preventDefault(); setBusy(true); setError(''); setMessage('');
    try { await action(); } catch (actionError) { setError(actionError.message); } finally { setBusy(false); }
  };
  const set = (field) => (event) => setForm({ ...form, [field]: event.target.value });
  const save = run(async () => {
    const validation = validateDetailsUpdate(form, household);
    if (validation.error) throw new Error(validation.error);
    const result = await sessionRequest('details', path, { method: 'PATCH', body: form });
    setMessage(result.changed.length ? 'Your details have been saved.' : 'No changes to save.');
    onSaved(result.household);
  });
  const sendEmailCode = run(async () => {
    const result = await sessionRequest('details', `${path}/email`, { method: 'POST', body: { newEmail } });
    setCodeSent(true); setMessage(result.message);
  });
  const confirmEmail = run(async () => {
    const result = await sessionRequest('details', `${path}/email/confirm`, { method: 'POST', body: { newEmail, code } });
    onEmailChanged(result.message);
  });

  return <section className="main_tile SpaceT4">
    <h3 className="tile_heading_bold_2">{household.contactName || 'Your household'}</h3>
    <ul className="text_container">{household.people.map((person) => <li key={person.memberId}>
      {person.needsIdentityReview && !person.firstName ? 'Name awaiting staff review' : `${person.firstName} ${person.lastName}`} ({person.memberId}) · {person.membership}
    </li>)}</ul>
    {household.people.some((person) => person.needsContactReview) && <p className="StatusText" role="status">Please check and update your contact and emergency details.</p>}
    {household.people.filter((person) => person.needsConsents).map((person) => <MemberConsentForm key={person.memberId} household={household} person={person} onSaved={onSaved} />)}
    <SexChoices household={household} onSaved={onSaved} />
    <PhotoConsentChoices household={household} onSaved={onSaved} />
    {household.justgo && !household.canEditContacts ? <p className="text_container">This membership is managed in JustGo. Please update your details in JustGo; changes reach the club at the next sync.</p> : <>
      <form className="FormContainer FormBody" onSubmit={save}>
        <label className="FormLabel">Phone<input className="FormInput" type="tel" autoComplete="tel" maxLength="40" required value={form.phone} onChange={set('phone')} /></label>
        <label className="FormLabel">Address<input className="FormInput" autoComplete="street-address" maxLength="300" required value={form.address} onChange={set('address')} /></label>
        <label className="FormLabel">Postcode<input className="FormInput" autoComplete="postal-code" maxLength="12" required value={form.postcode} onChange={set('postcode')} /></label>
        <button className="FormSubmitButton" type="submit" disabled={busy}>Save details</button>
      </form>
      {household.people.filter((person) => !person.needsIdentityReview).map((person) => <EmergencyContactEditor key={person.memberId} household={household} person={person} onSaved={onSaved} />)}
      {!household.justgo && <form className="FormContainer FormBody SpaceT4" onSubmit={codeSent ? confirmEmail : sendEmailCode}>
        <p className="text_container">Contact email: <strong>{household.email}</strong>. To change it, we send a code to the new address.</p>
        <label className="FormLabel">New email address
          <input className="FormInput" type="email" autoComplete="email" maxLength="254" required disabled={codeSent} value={newEmail} onChange={(event) => setNewEmail(event.target.value)} />
        </label>
        {codeSent && <label className="FormLabel">Code sent to the new address
          <input className="FormInput" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength="6" required value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} />
        </label>}
        <div className="SpaceY2">
          <button className="FormSubmitButton" type="submit" disabled={busy}>{codeSent ? 'Confirm new email' : 'Send code to new email'}</button>
          {codeSent && <button className="EditorCommand" type="button" disabled={busy} onClick={() => { setCodeSent(false); setCode(''); }}>Change address</button>}
        </div>
      </form>}
    </>}
    {error && <p className="StatusTextError" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}

function MonthlyPayment({ subscription, onRequested }) {
  const [chosen, setChosen] = useState([]);
  const [reason, setReason] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const requestable = subscription.items.filter((item) => !item.cancelRequested);
  const toggle = (key) => setChosen((current) => current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]);
  const submit = async (event) => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const result = await sessionRequest('details', `/api/my-details/monthly/${encodeURIComponent(subscription.subscriptionId)}/cancel-request`,
        { method: 'POST', body: { itemKeys: chosen, reason } });
      setMessage(result.message); setOpen(false); onRequested(subscription.subscriptionId, chosen); setChosen([]); setReason('');
    } catch (requestError) { setError(requestError.message); } finally { setBusy(false); }
  };
  return <section className="main_tile SpaceT4">
    {!subscription.paidByYou && <p className="text_container">Paid by someone else for people in your household.</p>}
    {subscription.continuation && <p className="text_container">{subscription.continuation}</p>}
    <ul className="text_container">{subscription.items.map((item) => <li key={item.key}>
      {item.name}{item.names.length ? ` for ${item.names.join(', ')}` : ''} · {item.price}
      {item.cancelRequested && <strong> · Cancellation requested</strong>}
    </li>)}</ul>
    {requestable.length > 0 && !open && <button className="EditorCommand" type="button" onClick={() => { setOpen(true); setMessage(''); setChosen(requestable.map((item) => item.key)); }}>Request cancellation</button>}
    {open && <form className="FormContainer FormBody" onSubmit={submit}>
      <p className="text_container">Choose what to stop. The club makes the change and emails you to confirm; payments continue until then.</p>
      {requestable.map((item) => <label key={item.key} className="FormLabel">
        <input type="checkbox" checked={chosen.includes(item.key)} onChange={() => toggle(item.key)} /> {item.name}{item.names.length ? ` for ${item.names.join(', ')}` : ''}
      </label>)}
      <label className="FormLabel">Reason (optional)<textarea className="FormInput" maxLength="500" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <div className="SpaceY2">
        <button className="FormSubmitButton" type="submit" disabled={busy || !chosen.length}>Send request</button>
        <button className="EditorCommand" type="button" disabled={busy} onClick={() => setOpen(false)}>Keep paying</button>
      </div>
    </form>}
    {error && <p className="StatusTextError" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}

export default function MyDetailsPage() {
  const [session, setSession] = useState(() => loadEmailSession('details'));
  const [households, setHouseholds] = useState(null);
  const [purchases, setPurchases] = useState([]);
  const [monthly, setMonthly] = useState([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!session) return;
    sessionRequest('details', '/api/my-details').then((result) => { setHouseholds(result.households); setPurchases(result.purchases || []); setMonthly(result.monthlyPayments || []); }).catch((loadError) => {
      if (loadError.sessionExpired) setSession(null);
      setError(loadError.message);
    });
  }, [session]);

  const signOut = (message = '') => { clearEmailSession('details'); setSession(null); setHouseholds(null); setPurchases([]); setMonthly([]); setNotice(message); };

  return <div className="SectionHero PageFadeIn">
    <section className="main_tile main_tile_grey SpaceB4">
      <h1 className="page_heading_bold_1">My details</h1>
    </section>
    {notice && <p role="status">{notice}</p>}
    {!session ? <EmailCodeSignIn purpose="details" askDob onVerified={(verified) => { setNotice(''); setError(''); setSession(verified); }}
      intro={<>
        <p>Use My details to:</p>
        <ul>
          <li>View your current purchases</li>
          <li>Request to stop subscription payments</li>
          <li>Give or withdraw photo and video consent</li>
          <li>Update your phone number, address, emergency contact or email address</li>
        </ul>
        <p>Sign in with the email address you used to join or buy and your date of birth. We’ll email you a 6-digit code. For a child or family member’s booking, enter their date of birth instead.</p>
        <p>To change a name or date of birth, contact <a href="mailto:secretary@forthcanoeclub.co.uk">secretary@forthcanoeclub.co.uk</a>.</p>
      </>} />
      : <>
        <p className="text_container">Signed in as {session.email}. <button className="EditorCommand" type="button" onClick={() => signOut()}>Sign out</button></p>
        {error && <p className="StatusTextError" role="alert">{error}</p>}
        {households?.map((household) => <HouseholdEditor key={household.id} household={household}
          onSaved={(saved) => setHouseholds((current) => current.map((entry) => entry.id === saved.id ? saved : entry))}
          onEmailChanged={signOut} />)}
        {monthly.length > 0 && <section className="SpaceT4">
          <h3 className="tile_heading_bold_1">Subscriptions</h3>
          {monthly.map((subscription) => <MonthlyPayment key={subscription.subscriptionId} subscription={subscription}
            onRequested={(id, keys) => setMonthly((current) => current.map((entry) => entry.subscriptionId !== id ? entry
              : { ...entry, items: entry.items.map((item) => keys.includes(item.key) ? { ...item, cancelRequested: true } : item) }))} />)}
        </section>}
        {households && <section className="SpaceT4">
          <h3 className="tile_heading_bold_1">Current purchases</h3>
          {purchases.length ? purchases.map((order) => <PurchaseReceipt key={order.orderRef} order={order} />)
            : <p className="text_container">No purchases with this email since renewals opened for this club year.</p>}
        </section>}
      </>}
  </div>;
}
