import React, { useState } from 'react';
import { apiFetch, apiUrl } from '../utils/api';

export default function ImportedMemberControl({ member, adminUser, onChanged }) {
  const [tier, setTier] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const response = await apiFetch(apiUrl(`/api/admin/memberships/${encodeURIComponent(member.id)}/activate-import`), {
        method: 'POST', headers: { Authorization: `Bearer ${await adminUser.getIdToken(true)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tier, expiresOn })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not activate membership.');
      await onChanged();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };

  return <form className="SpaceT6" onSubmit={submit}>
    <h4 className="CartItemTitle">Activate verified membership</h4>
    <p className="text_container_note">Sandbox data is historical. Check the current membership and expiry before activating. This does not start a subscription.</p>
    <label className="FormLabel">Membership tier<select className="FormInput" required value={tier} disabled={busy} onChange={(event) => setTier(event.target.value)}>
      <option value="">Choose a tier</option><option value="adult">Adult</option><option value="junior">Junior</option><option value="family">Family</option>
    </select></label>
    <label className="FormLabel">Last day of membership<input className="FormInput" type="date" required value={expiresOn} disabled={busy} onChange={(event) => setExpiresOn(event.target.value)} /></label>
    <label className="AdminCheckbox"><input type="checkbox" checked={verified} disabled={busy} onChange={(event) => setVerified(event.target.checked)} /> I have verified the current membership and expiry.</label>
    <button className="EditorCommand" disabled={busy || !verified || !tier || !expiresOn}>Activate membership</button>
    {error && <p className="StatusText StatusTextError" role="alert">{error}</p>}
  </form>;
}