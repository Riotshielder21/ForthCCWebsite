import React, { useState } from 'react';
import { apiFetch, apiUrl } from '../utils/api';

export default function ExternalRenewalControl({ member, adminUser, onChanged }) {
  const [external, setExternal] = useState(Boolean(member.externalMembershipRenewal));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await apiFetch(apiUrl(`/api/admin/memberships/${encodeURIComponent(member.id)}/external-renewal`), {
        method: 'POST', headers: { Authorization: `Bearer ${await adminUser.getIdToken(true)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ external })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not change external renewal.');
      await onChanged();
      setMessage('External renewal setting saved.');
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };

  return <form className="SpaceT6" onSubmit={submit}>
    <h4 className="CartItemTitle">Membership renewal</h4>
    <label className="AdminCheckbox"><input type="checkbox" checked={external} disabled={busy} onChange={(event) => setExternal(event.target.checked)} /> Membership renews externally</label>
    {member.externalMembershipRenewal && <p className="text_container_note">Marked by {member.externalMembershipRenewal.verifiedBy}</p>}
    <p className="text_container_note">Verify the external arrangement first. This excludes membership from renewal baskets; other services can still be renewed. It does not stop existing Stripe payments or cancel a Direct Debit. Check every person covered by a family membership.</p>
    <button className="EditorCommand" disabled={busy || external === Boolean(member.externalMembershipRenewal)}>Save renewal setting</button>
    {error && <p className="StatusText StatusTextError" role="alert">{error}</p>}
    {message && <p className="StatusText StatusTextSuccess" role="status">{message}</p>}
  </form>;
}