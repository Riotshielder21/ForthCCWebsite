import React, { useEffect, useRef, useState } from 'react';
import { Download, RefreshCw, Search, Trash2, X, ArrowLeft, FileText, Mail, Users, ShoppingBag, AlertTriangle, CalendarClock, CircleSlash, ShieldX, ShieldCheck, KeyRound, HeartHandshake, Repeat, Banknote } from 'lucide-react';
import { usePageEditor } from '../utils/PageContentContext';
import { apiUrl, apiFetch } from '../utils/api';
import { reportCsv, reportDetailEntries, uniqueReportEmails, eventAttendeeHeaders, eventAttendeeRows, justgoUploadHeaders, justgoUploadRows, justgoImportRows, justgoImportSheet, justgoHelpEmail, PURCHASE_TYPES, purchaseMatches, PAID_VIA, paidViaMatches, takingsSummary, reportOptions, reportEventNames, onlyEvent, onlyEventPeriod, MEMBERSHIP_STATUSES, JUSTGO_STATES } from '../utils/adminReports';
import { eventScheduleLabel } from '../utils/catalogue';
import CustomerVouchers from '../components/CustomerVouchers';
import ReasonInput from '../components/ReasonInput';
import MonthlyPayments from '../components/MonthlyPayments';
import GdprErasurePanel from '../components/GdprErasurePanel';
import ReceiptEmailPanel from '../components/ReceiptEmailPanel';
import RenewalsPanel from '../components/RenewalsPanel';
import WelcomeEmailPanel from '../components/WelcomeEmailPanel';
import TripDiscountsPanel from '../components/TripDiscountsPanel';
import VolunteersPanel from '../components/VolunteersPanel';
import CheckinSessionsPanel from '../components/CheckinSessionsPanel';
import TimetablePanel from '../components/TimetablePanel';
import BoathouseCodePanel from '../components/BoathouseCodePanel';
import AdminAccessPanel from '../components/AdminAccessPanel';
import PurchasedItemActions from '../components/PurchasedItemActions';
import KeyAccessControl from '../components/KeyAccessControl';
import LifetimeMembershipControl from '../components/LifetimeMembershipControl';
import ExternalRenewalControl from '../components/ExternalRenewalControl';
import ImportedMemberControl from '../components/ImportedMemberControl';
import NeedsAttentionPanel from '../components/NeedsAttentionPanel';
import CreditItemsPanel from '../components/CreditItemsPanel';
import DiscountCodesPanel from '../components/DiscountCodesPanel';
import FormsPanel from '../components/FormsPanel';

// Member register is the authoritative list, so it comes first.
const RECORD_TABS = [[Users, 'members', 'Member register'], [ShoppingBag, 'orders', 'Purchases'], [CalendarClock, 'events', 'Event tickets'], [Repeat, 'subscribers', 'Stripe subscribers']];
// Settings tabs show their configurators instead of a records table: [section id, label, panel].
const SETTINGS_TABS = [[Banknote, 'credits-discounts', 'Credits & discounts', [['credit-items', 'Credit items', CreditItemsPanel], ['discount-codes', 'Discount codes', DiscountCodesPanel], ['trip-discounts', 'Service trip discounts', TripDiscountsPanel]]],
  [FileText, 'forms', 'Forms', [['forms', 'Forms', FormsPanel]]],
  [Mail, 'emails', 'Emails', [['welcome-email', 'Welcome email', WelcomeEmailPanel], ['renewal-emails', 'Renewal emails', RenewalsPanel], ['receipt-email', 'Receipt email details', ReceiptEmailPanel]]],
  [HeartHandshake, 'volunteers', 'Volunteers', [['volunteers', 'Volunteers', VolunteersPanel]]], [CalendarClock, 'sessions', 'Sessions & timetable', [['checkin-sessions', 'Check-in sessions', CheckinSessionsPanel], ['timetable', 'Weekly timetable', TimetablePanel]]],
  [KeyRound, 'boathouse', 'Boathouse code', [['boathouse', 'Boathouse code', BoathouseCodePanel]]], [ShieldCheck, 'admins', 'Website admins', [['admins', 'Website admins', AdminAccessPanel]]]];

/** A tab's configurators; with more than one, binder-style sub-tabs show one at a time (the others stay mounted to keep unsaved edits). */
const SettingsSections = ({ title, sections, adminUser, products }) => {
  const [selected, setSelected] = useState(sections[0][0]);
  const tabs = useRef({});
  if (sections.length === 1) {
    const [[, , Panel]] = sections;
    return <Panel adminUser={adminUser} products={products} />;
  }
  const choose = (index) => {
    const [id] = sections[(index + sections.length) % sections.length];
    setSelected(id);
    tabs.current[id]?.focus();
  };
  const onKeyDown = (event, index) => {
    const moves = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: sections.length - 1 };
    if (!Object.hasOwn(moves, event.key)) return;
    event.preventDefault();
    choose(moves[event.key]);
  };
  return <div className="SpaceT6">
    <div className="NoticeTabs" role="tablist" aria-label={`${title} settings`}>
      {sections.map(([id, label], index) => <button key={id} ref={(node) => { tabs.current[id] = node; }} id={`settings-tab-${id}`} type="button" role="tab"
        className="NoticeTab" aria-selected={selected === id} aria-controls={`settings-${id}`} tabIndex={selected === id ? 0 : -1}
        onClick={() => setSelected(id)} onKeyDown={(event) => onKeyDown(event, index)}>{label}</button>)}
    </div>
    {sections.map(([id, , Panel]) => <div key={id} id={`settings-${id}`} role="tabpanel" aria-labelledby={`settings-tab-${id}`} className="BinderPanel" hidden={selected !== id}>
      <Panel adminUser={adminUser} products={products} />
    </div>)}
  </div>;
};

const detailValue = (value) => {
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  if (value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)) return 'Not recorded';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value)) return new Date(value).toLocaleString('en-GB');
  return String(value);
};
const dateLabel = (date) => date ? new Date(date).toLocaleDateString('en-GB') : 'Unknown';
const money = (amount) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(amount);
const download = (name, text) => {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const justgoSyncWarning = (sync) => `${sync.lastSuccessAt ? `Last completed: ${new Date(sync.lastSuccessAt).toLocaleString('en-GB')}.` : 'No completed run reported.'} Unconfirmed JustGo renewals show as Unavailable, not Expired. Check the sync job and API.`;
const DEFAULT_JUSTGO_ASSOCIATION_URL = 'https://sca.justgo.com/?club=AC79795F5AF105002EEC015A298AC0C97BBD0E8B';

export default function AdminReportsPage({ onNavigate, products }) {
  const { adminUser, authReady } = usePageEditor();
  const [kind, setKind] = useState('members');
  const [records, setRecords] = useState([]);
  const [justgoSync, setJustgoSync] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('Active');
  const [checkedAt, setCheckedAt] = useState(null);
  const [stripeMode, setStripeMode] = useState('');
  const [clubYearEnd, setClubYearEnd] = useState(null);
  const [scheduleConfirmation, setScheduleConfirmation] = useState('');
  const [scheduleAcknowledged, setScheduleAcknowledged] = useState(false);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [justgoHelpLink, setJustgoHelpLink] = useState(DEFAULT_JUSTGO_ASSOCIATION_URL);
  const [purchaseType, setPurchaseType] = useState('all');
  const [paidVia, setPaidVia] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [tierFilter, setTierFilter] = useState('all');
  const [includesFilter, setIncludesFilter] = useState('all');
  const [renewalFilter, setRenewalFilter] = useState('all');
  const [eventFilter, setEventFilter] = useState('all');
  const [eventPeriod, setEventPeriod] = useState('current');
  const [planFilter, setPlanFilter] = useState('all');
  const [selected, setSelected] = useState(null);
  const [erasure, setErasure] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [confirmation, setConfirmation] = useState('');
  const [paymentsConfirmed, setPaymentsConfirmed] = useState(false);
  const [deleteSelection, setDeleteSelection] = useState([]);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [includeReview, setIncludeReview] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const generation = useRef(0);
  const closeButton = useRef(null);
  const returnFocus = useRef(null);
  const purchaseReport = kind === 'orders' || kind === 'events';
  const settingsTab = SETTINGS_TABS.find(([, id]) => id === kind);
  const settingsSections = settingsTab?.[3];
  const reloadSelected = async () => {
    const response = await apiFetch(apiUrl(`/api/admin/reports?${new URLSearchParams({ kind, recordId: selected.id })}`), {
      headers: { Authorization: `Bearer ${await adminUser.getIdToken()}` }, cache: 'no-store'
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not reload the record.');
    const record = result.records.find((record) => record.id === selected.id);
    if (!record) throw new Error('Updated record could not be found. Reload the report.');
    setSelected(kind === 'events' ? onlyEvent(onlyEventPeriod([record], eventPeriod), eventFilter)[0] || null : record);
    setRecords((current) => current.map((entry) => entry.id === record.id ? record : entry));
  };

  const openAttentionRecord = async (targetKind, recordId) => {
    setError('');
    try {
      const response = await apiFetch(apiUrl(`/api/admin/reports?${new URLSearchParams({ kind: targetKind, recordId })}`), {
        headers: { Authorization: `Bearer ${await adminUser.getIdToken()}` }, cache: 'no-store'
      });
      const result = await response.json();
      if (!response.ok || !result.records?.length) throw new Error(result.error || 'Could not load the record.');
      setKind(targetKind); setStatus('all'); setSelected(result.records[0]);
    } catch (failure) { setError(failure.message); }
  };

  const load = async (nextCursor = null) => {
    const revision = ++generation.current;
    setLoading(true);
    setError('');
    try {
      const token = await adminUser.getIdToken();
      if (generation.current !== revision) return;
      const params = new URLSearchParams({ kind });
      if (nextCursor) params.set('cursor', nextCursor);
      const response = await apiFetch(apiUrl(`/api/admin/reports?${params}`), { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not load report.');
      if (generation.current !== revision) return;
      setRecords((current) => nextCursor ? [...current, ...result.records.filter((record) => !current.some((item) => item.id === record.id))] : result.records);
      if (!nextCursor) setDeleteSelection([]);
      setCursor(result.nextCursor);
      setCheckedAt(result.checkedAt || null);
      setStripeMode(result.mode || '');
      setClubYearEnd(result.clubYearEnd || null);
      setJustgoSync(result.justgoSync || null);
    } catch (loadError) {
      if (generation.current === revision) {
        setError(loadError.code === 'auth/network-request-failed'
          ? 'Firebase could not refresh your session. Check your connection to Google and retry loading the report.'
          : loadError.message);
      }
    } finally {
      if (generation.current === revision) setLoading(false);
    }
  };

  useEffect(() => {
    setRecords([]);
    setImportOpen(false);
    setIncludeReview(false);
    setJustgoSync(null);
    setCursor(null);
    setCheckedAt(null);
    setStripeMode('');
    setClubYearEnd(null);
    if (adminUser && !settingsSections) load();
    else setLoading(false);
    return () => { generation.current += 1; };
  }, [kind, adminUser]);

  useEffect(() => {
    if (!selected && !deleting) return undefined;
    returnFocus.current = document.activeElement;
    closeButton.current?.focus();
    const handleKey = (event) => {
      if (event.key === 'Escape' && !deleteBusy && !scheduleBusy) { setSelected(null); setDeleting(null); }
      if (event.key === 'Tab') {
        const dialog = closeButton.current?.closest('[role="dialog"]');
        const controls = [...(dialog?.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]') || [])];
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => { document.removeEventListener('keydown', handleKey); returnFocus.current?.focus(); };
  }, [selected, deleting, deleteBusy, scheduleBusy]);

  useEffect(() => {
    setScheduleConfirmation('');
    setScheduleAcknowledged(false);
    setReason('');
    setJustgoHelpLink(DEFAULT_JUSTGO_ASSOCIATION_URL);
    if (!selected) setScheduling(false);
  }, [selected?.id, scheduling]);
  const canCancel = (record) => kind === 'subscribers' && record?.status === 'Active' && Boolean(record.clubCustomerId);
  const openRecord = (record, schedule = false) => { setSelected(record); setScheduling(schedule); setError(''); };
  const openAttentionMember = async (memberId) => {
    setError('');
    try {
      const response = await apiFetch(apiUrl(`/api/admin/reports?${new URLSearchParams({ kind: 'members', recordId: memberId })}`), {
        headers: { Authorization: `Bearer ${await adminUser.getIdToken()}` }, cache: 'no-store'
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not load the member.');
      const record = result.records.find((entry) => entry.id === memberId);
      if (!record) throw new Error('Member record not found.');
      setKind('members'); openRecord(record);
    } catch (failure) { setError(failure.message); }
  };

  const periodRecords = kind === 'events' ? onlyEventPeriod(records, eventPeriod) : records;
  const filtered = onlyEvent(periodRecords.filter((record) => {
    const haystack = `${record.id} ${record.displayId || ''} ${record.clubCustomerId || ''} ${record.clubSubscriptionId || ''} ${record.email || ''} ${record.name || ''} ${(record.names || []).join(' ')} ${(record.people || []).map((person) => person.name).join(' ')} ${record.affiliationNumber || ''} ${record.membershipNumber || ''} ${record.phone || ''} ${record.address || ''} ${record.emergencyContact || ''} ${record.parent || ''} ${record.tier || ''} ${(record.privileges || []).join(' ')} ${(record.items || []).map((item) => item.name).join(' ')}`.toLowerCase();
    return haystack.includes(search.toLowerCase()) && (status === 'all' || record.status === status || (status === 'Active' && String(record.status).startsWith('Active')))
      && (kind !== 'members' || ((sourceFilter === 'all' || (sourceFilter === 'sandbox' ? record.source === 'justgo-sandbox' && record.contactOnly : record.justgo === sourceFilter)) && (tierFilter === 'all' || record.tier === tierFilter)
        && (includesFilter === 'all' || (includesFilter === 'none' ? !record.privileges.length : record.privileges.includes(includesFilter)))
        && (renewalFilter === 'all' || (record.renewalMethod || 'none') === renewalFilter)))
      && (kind !== 'orders' || (purchaseMatches(record, purchaseType) && paidViaMatches(record, paidVia)))
      && (kind !== 'subscribers' || planFilter === 'all' || record.items.some((item) => item.name === planFilter));
  }), kind === 'events' ? eventFilter : 'all');
  const emails = uniqueReportEmails(filtered);
  const importRows = kind === 'members' ? justgoImportRows(records) : [];
  const chosenImportRows = importRows.filter((row) => includeReview || !row.review);
  const exportJustgoImport = async () => {
    setImportBusy(true);
    setError('');
    try {
      const { default: writeExcelFile } = await import('write-excel-file/browser');
      await writeExcelFile(justgoImportSheet(chosenImportRows), { sheet: 'Members', dateFormat: 'dd/mm/yyyy' })
        .toFile(`fcc-justgo-import-${new Date().toISOString().slice(0, 10)}.xlsx`);
      setMessage('Spreadsheet prepared. Complete any missing fields and check JustGo before importing.');
    } catch (exportError) {
      setError(exportError.message || 'Could not prepare the JustGo spreadsheet.');
    } finally { setImportBusy(false); }
  };
  const justgoAction = async (id, action) => {
    setError('');
    try {
      const token = await adminUser.getIdToken();
      const response = await apiFetch(apiUrl(`/api/admin/memberships/${encodeURIComponent(id)}/justgo`), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ action }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not update JustGo status.');
      setSelected(null);
      setMessage(action === 'retry' ? 'Queued for another automatic JustGo upload.' : 'Marked as added to JustGo by staff. The next sync will link them.');
      load();
    } catch (actionError) {
      setError(actionError.message);
    }
  };

  const sendRenewal = async (id) => {
    setError('');
    try {
      const token = await adminUser.getIdToken();
      const response = await apiFetch(apiUrl('/api/admin/renewals/send'), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ membershipId: id }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not send the renewal email.');
      setSelected(null);
      setMessage(result.emails
        ? `Renewal email sent for ${result.members} member${result.members === 1 ? '' : 's'} at this contact address.`
        : 'No renewal email sent: this member has renewed, renews through JustGo, or their membership does not end this club year.');
    } catch (actionError) {
      setError(actionError.message);
    }
  };

  const exportRecords = () => {
    if (kind === 'events') {
      download(`fcc-event-attendees-${new Date().toISOString().slice(0, 10)}.csv`, reportCsv(eventAttendeeHeaders, eventAttendeeRows(filtered, eventScheduleLabel)));
      return;
    }
    const headers = purchaseReport
      ? ['Order ID', 'Email', 'Status', 'Created', 'Paid', kind === 'events' ? 'Event tickets total GBP' : 'Total GBP', 'Items and schedules', 'Stripe subscription ID', 'Recurring purchase',
        'Paid via', 'Stripe GBP', 'Received outside Stripe GBP', 'Received on', 'Payment reference', 'Credited by', 'Payment note']
      : kind === 'subscribers' ? ['Subscription ID', 'Customer ID', 'Club customer ID', 'Club subscription ID', 'Order', 'Members', 'Eligibility', 'Stripe status', 'Reason', 'Plans', 'Period end', 'Cancellation date', 'Payment reversed', 'Refund check available', 'Checked at', 'Stripe mode']
      : ['Membership ID', 'Membership number', 'Name', 'Date of birth', 'Email', 'Phone', 'Address', 'Affiliation number', 'Tier', 'Status', 'Valid until', 'Includes', 'Emergency contact', 'Parent or guardian', 'Medical', 'Swimming', 'Photo consent', 'PVG', 'Safeguarding', 'JustGo', 'Renews via', 'Last updated'];
    const rows = filtered.map((record) => purchaseReport
      ? [record.id, record.email, record.status, record.createdAt, record.paidAt, record.total,
        record.items.map((item) => `${item.name}${item.price === null ? '' : ` (${money(item.price)})`}${item.eventSchedule ? ` — ${eventScheduleLabel(item.eventSchedule)}` : ''}`).join('; '), record.stripeSubscriptionId, record.subscriptionWarning ? 'Yes' : 'No',
        record.paidVia, record.paidVia === 'Stripe' ? record.total : 0, record.credited ? record.amountReceived : 0, record.receivedAt || '', record.paymentReference || '', record.creditedBy || '', record.paymentNote || '']
      : kind === 'subscribers' ? [record.id, record.stripeCustomerId, record.clubCustomerId, record.clubSubscriptionId, record.orderRef, (record.names || []).join('; '), record.status, record.stripeStatus, record.reason,
        record.items.map((item) => `${item.name}: ${item.amount ?? 'variable'} ${item.currency.toUpperCase()}/${item.interval}`).join('; '),
        record.currentPeriodEnd, record.cancelAt, record.paymentReversed ? 'Yes' : 'No', record.refundCheckAvailable ? 'Yes' : 'No', checkedAt, stripeMode]
      : [record.id, record.membershipNumber, record.name, record.dob, record.email, record.phone, record.address, record.affiliationNumber, record.includedWith ? `${record.tier} (included with ${record.includedWith})` : record.tier, record.status, record.expiry, record.privileges.join('; '), record.emergencyContact, record.parent, record.medical, record.swimming, detailValue(record.photoConsent), record.pvg, record.safeguarding, record.justgo, record.renewalMethod, record.lastUpdated]);
    download(`fcc-${kind}-${new Date().toISOString().slice(0, 10)}.csv`, reportCsv(headers, rows));
  };
  const beginDelete = (entries) => {
    setSelected(null);
    setDeleting(entries);
    setConfirmation('');
    setReason('');
    setPaymentsConfirmed(false);
    setMessage('');
    setError('');
  };
  const scheduleCancellation = async () => {
    setScheduleBusy(true);
    setError('');
    try {
      const token = await adminUser.getIdToken();
      const response = await apiFetch(apiUrl(`/api/admin/subscribers/${encodeURIComponent(selected.id)}/cancel`), {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ mode: stripeMode, clubCustomerId: selected.clubCustomerId,
          confirmId: scheduleConfirmation, acknowledgeImmediateCancellation: scheduleAcknowledged, reason })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not confirm immediate Stripe cancellation.');
      setRecords((current) => current.map((record) => record.id === result.record.id ? result.record : record));
      setSelected(result.record);
      setMessage(result.changed ? 'Subscription cancelled immediately. No refund was issued.' : 'Stripe confirms this subscription is already cancelled.');
      setScheduling(false);
    } catch (scheduleError) {
      setError(scheduleError.message);
    } finally {
      setScheduleBusy(false);
    }
  };
  const deleteRecord = async () => {
    setDeleteBusy(true);
    setError('');
    try {
      const token = await adminUser.getIdToken();
      const response = await apiFetch(apiUrl(`/api/admin/records/${kind}/bulk-delete`), {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: deleting.map((record) => record.id), confirmDeletion: confirmation === 'delete', confirmCancellation: paymentsConfirmed, reason })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not delete records.');
      const succeeded = new Set(result.results.filter((entry) => entry.success).map((entry) => entry.id));
      const failures = result.results.filter((entry) => !entry.success);
      setRecords((current) => current.filter((record) => !succeeded.has(record.id)));
      setDeleteSelection((current) => current.filter((id) => !succeeded.has(id)));
      setMessage(`${succeeded.size} ${succeeded.size === 1 ? 'record' : 'records'} deleted. No refunds were issued.`);
      if (failures.length) {
        setDeleting((current) => current.filter((record) => !succeeded.has(record.id)));
        setError(failures.map((entry) => `${entry.id}: ${entry.error}`).join(' '));
      } else setDeleting(null);
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setDeleteBusy(false);
    }
  };

  if (!authReady) return <p className="SectionHero" role="status">Restoring your session…</p>;
  if (!adminUser) return <div className="SectionHero"><h2 className="tile_heading_bold_1">Admin reports</h2><button className="PrimaryActionButton" onClick={() => onNavigate('admin')}>Admin login</button></div>;
  return <div className="AdminReports PageFadeIn">
    <header className="ReportsHeader"><div><h2 className="tile_heading_bold_1">Reports & records</h2>{!settingsSections && <span className="text_container">{records.length} loaded records{cursor ? ' (more available)' : ''}</span>}</div>
      <button className="EditorCommand" onClick={() => onNavigate('admin')}><ArrowLeft size={18} /> Website editor</button>
    </header>
  <NeedsAttentionPanel adminUser={adminUser} onOpenRecord={openAttentionRecord} onOpenMember={openAttentionMember} />
    <div className="ReportsTabs" role="tablist" aria-label="Report type">
      {[...RECORD_TABS, ...SETTINGS_TABS].map(([Icon, id, label]) => <button key={id} role="tab" disabled={scheduleBusy} aria-selected={kind === id} className={kind === id ? 'is-selected' : ''} onClick={() => {
        if (id === kind) return;
        generation.current += 1;
        setRecords([]);
        setCursor(null);
        setLoading(true);
        setCheckedAt(null); setStripeMode(''); setClubYearEnd(null);
        setKind(id); setDeleteSelection([]); setSourceFilter('all'); setTierFilter('all'); setIncludesFilter('all'); setRenewalFilter('all'); setEventFilter('all'); setEventPeriod('current'); setPlanFilter('all'); setPurchaseType('all'); setPaidVia('all'); setStatus(id === 'members' ? 'Active' : id === 'subscribers' ? 'Active' : 'all'); setPurchaseType('all'); setSearch(''); setMessage('');
      }}><Icon size={18} /> {label}</button>)}
    </div>
    {settingsSections ? <SettingsSections key={kind} title={settingsTab[2]} sections={settingsSections} adminUser={adminUser} products={products} /> : <>
    {kind === 'events' && <div className="ReportsTabs" role="tablist" aria-label="Event period">
      {[['current', 'Current events'], ['past', 'Past events']].map(([id, label]) => <button key={id} role="tab" aria-selected={eventPeriod === id} className={eventPeriod === id ? 'is-selected' : ''} onClick={() => {
        setEventPeriod(id); setEventFilter('all');
      }}>{label}</button>)}
    </div>}
    <div className="ReportsFilters">
      <label className="ReportsSearch"><Search size={18} /><input aria-label="Search report" placeholder={purchaseReport ? 'Email, order, or product' : 'Name, email, or member ID'} value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      <label>Status<select value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">All statuses</option>{(kind === 'subscribers' ? ['Active', 'Inactive'] : purchaseReport ? ['paid', 'pending', 'failed', 'cancelled'] : [...MEMBERSHIP_STATUSES, ...new Set(records.map((record) => record.status).filter((value) => value && !MEMBERSHIP_STATUSES.includes(value)))]).map((value) => <option key={value}>{value}</option>)}</select></label>
      {kind === 'members' && <><label>JustGo<select value={sourceFilter} onChange={(event) => { setSourceFilter(event.target.value); if (event.target.value === 'sandbox') setStatus('No'); }}><option value="all">All members</option><option value="sandbox">Sandbox contact records</option>{JUSTGO_STATES.map((value) => <option key={value}>{value}</option>)}</select></label><label>Tier<select value={tierFilter} onChange={(event) => setTierFilter(event.target.value)}><option value="all">All tiers</option>{['adult', 'junior', 'family'].map((tier) => <option key={tier}>{tier}</option>)}</select></label></>}
      {kind === 'members' && <><label>Includes<select value={includesFilter} onChange={(event) => setIncludesFilter(event.target.value)}><option value="all">Anything</option><option value="none">Membership only</option>{reportOptions(records, (record) => record.privileges).map((value) => <option key={value}>{value}</option>)}</select></label>
        <label>Renews via<select value={renewalFilter} onChange={(event) => setRenewalFilter(event.target.value)}><option value="all">Any</option><option value="website">Website</option><option value="justgo">JustGo</option><option value="none">Not set</option></select></label></>}
      {kind === 'orders' && <label>Purchase<select value={purchaseType} onChange={(event) => setPurchaseType(event.target.value)}><option value="all">All purchases</option>{PURCHASE_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
      {kind === 'orders' && <label>Paid via<select value={paidVia} onChange={(event) => setPaidVia(event.target.value)}><option value="all">Any payment</option>{PAID_VIA.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
      {kind === 'events' && <label>Event<select value={eventFilter} onChange={(event) => setEventFilter(event.target.value)}><option value="all">All events</option>{reportEventNames(periodRecords).map((value) => <option key={value}>{value}</option>)}</select></label>}
      {kind === 'subscribers' && <label>Plan<select value={planFilter} onChange={(event) => setPlanFilter(event.target.value)}><option value="all">All plans</option>{reportOptions(records, (record) => record.items.map((item) => item.name)).map((value) => <option key={value}>{value}</option>)}</select></label>}
      <button className="EditorIconButton" title="Refresh report" aria-label="Refresh report" disabled={loading || deleteBusy || scheduleBusy} onClick={() => load()}><RefreshCw size={18} /></button>
    </div>
    <div className="ReportsExports"><span>{filtered.length} matching records</span>
      {['members', 'orders'].includes(kind) && <button className="EditorCommand TileRemove" disabled={!deleteSelection.length || loading} onClick={() => beginDelete(records.filter((record) => deleteSelection.includes(record.id)))}><Trash2 size={18} /> Delete selected ({deleteSelection.length})</button>}
      <button className="EditorCommand" disabled={!filtered.length || loading} onClick={exportRecords}><Download size={18} /> Download report CSV</button>
      {kind === 'members' && <button className="EditorCommand" onClick={() => setErasure({ lookup: true })}><ShieldX size={18} /> GDPR erasure lookup</button>}
      {kind === 'members' && <button className="EditorCommand" disabled={!justgoUploadRows(filtered).length || loading} onClick={() => download(`fcc-justgo-staff-upload-${new Date().toISOString().slice(0, 10)}.csv`, reportCsv(justgoUploadHeaders, justgoUploadRows(filtered)))}><Download size={18} /> Staff upload list ({justgoUploadRows(filtered).length})</button>}
      {kind === 'members' && <button className="EditorCommand" disabled={!importRows.length || loading || Boolean(cursor)} onClick={() => { setImportOpen(!importOpen); setIncludeReview(false); }}><Download size={18} /> Prepare JustGo import ({importRows.length})</button>}
      <button className="EditorCommand" disabled={!emails.length || loading} onClick={() => download(`fcc-${kind}-emails.csv`, reportCsv(['Email'], emails.map((email) => [email])))}><Mail size={18} /> Export emails ({emails.length})</button>
    </div>
    {kind === 'members' && cursor && <p className="ReportNotice">Load all member records before preparing a JustGo import.</p>}
    {kind === 'members' && importOpen && <section className="SpaceT4" aria-label="JustGo import review">
      <h3 className="tile_heading_bold_2">Review JustGo import</h3>
      <p className="ReportNotice">Pause automatic uploads before importing. Check JustGo for existing accounts and reconcile uncertain writes first. Test the file with synthetic records in JustGo before live import. This file creates member records; it does not confirm club membership coverage.</p>
      {importRows.some((row) => row.review) && <label className="FormLabel"><input type="checkbox" checked={includeReview} onChange={(event) => setIncludeReview(event.target.checked)} /> Include review cases only after checking them in JustGo</label>}
      {importRows.some((row) => row.issues.length) && <ul className="text_container">{importRows.filter((row) => row.issues.length).map((row) => <li key={row.id}><strong>{row.id}</strong>: {row.issues.join('; ')}</li>)}</ul>}
      <button className="EditorCommand" type="button" disabled={!chosenImportRows.length || importBusy || loading || Boolean(cursor)} onClick={exportJustgoImport}><Download size={18} /> {importBusy ? 'Preparing…' : `Download Excel (${chosenImportRows.length})`}</button>
    </section>}
    {['members', 'orders'].includes(kind) && <p className="ReportNotice">Select from loaded records. Filters keep your selections. Delete up to 100 at a time.</p>}
    {checkedAt && <p className="ReportNotice" role="status">Stripe {stripeMode} snapshot imported {new Date(checkedAt).toLocaleString('en-GB')}. No automatic refresh.</p>}
    {kind === 'subscribers' && <p className="ReportNotice">Subscriptions normally end at the club-year cutoff{clubYearEnd ? ` (${dateLabel(clubYearEnd)})` : ''}. For refunds, use Purchased item actions on the order.</p>}
    {kind === 'members' && justgoSync && !justgoSync.healthy && <div className="ReportDeleteWarning" role="alert"><AlertTriangle size={22} /><div><strong>JustGo sync may have stopped</strong><p>{justgoSyncWarning(justgoSync)}</p></div></div>}
    {kind === 'orders' && (({ stripe, stripeOrders, credited, creditedOrders }) => <p className="ReportNotice">Before refunds: {money(stripe)} via Stripe ({stripeOrders} order{stripeOrders === 1 ? '' : 's'}); {money(credited)} credited outside Stripe ({creditedOrders} order{creditedOrders === 1 ? '' : 's'}).</p>)(takingsSummary(filtered))}
    {cursor && <p className="ReportNotice">Exports include loaded matches only. Load all pages for a complete report.</p>}
    {kind === 'events' && <p className="ReportNotice">Tickets move to Past events after the last session. Check payment status and review missing schedules under Current events. Delete orders in Purchases.</p>}
    <p className="ReportNotice">{kind === 'subscribers' ? 'Recurring Stripe subscriptions only. Scheduled cancellations can still show as Active; older refunds and disputes are not checked. ' : kind === 'members' ? 'JustGo sets status and handles renewals for linked members. Use Staff upload list if an automatic upload fails or cannot be confirmed. ' : kind === 'orders' ? 'Use Members to verify membership and Subscriptions to check recurring billing. ' : ''}Email export is not marketing consent.</p>
    {error && !deleting && <p className="StatusTextError" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <div className="ReportsTableWrap" tabIndex={0} role="region" aria-label="Records, scroll horizontally for more columns"><table className="ReportsTable"><thead><tr>
      {['members', 'orders'].includes(kind) && <th scope="col"><label><input type="checkbox" aria-label="Select matching loaded records for deletion" checked={filtered.length > 0 && filtered.every((record) => deleteSelection.includes(record.id))} onChange={(event) => setDeleteSelection(event.target.checked ? [...new Set([...deleteSelection, ...filtered.map((record) => record.id)])] : deleteSelection.filter((id) => !filtered.some((record) => record.id === id)))} /> Select</label></th>}
      {(kind === 'subscribers' ? ['Members', 'Order', 'Subscription', 'Status', 'Plans', 'Period end', ''] : purchaseReport ? ['Order', 'Customer email', kind === 'events' ? 'Event / course schedule' : 'Purchased', 'Status', kind === 'events' ? 'Tickets total' : 'Total', 'Created', ''] : ['Member', 'Email', 'Affiliation Number', 'Tier', 'Status', 'Valid until', 'Includes', 'JustGo', '']).map((label, index) => <th key={index} scope="col" className={!label ? 'ReportsActionsCell' : undefined}>{label || 'Actions'}</th>)}
    </tr></thead><tbody>
      {filtered.map((record) => <tr key={record.id}>{['members', 'orders'].includes(kind) && <td><input type="checkbox" aria-label={`Select ${record.id} for deletion`} checked={deleteSelection.includes(record.id)} onChange={(event) => setDeleteSelection((current) => event.target.checked ? [...current, record.id] : current.filter((id) => id !== record.id))} /></td>}{purchaseReport ? <>
        <td><button className="ContentLink" onClick={() => setSelected(record)}>{record.displayId || record.id}</button>{record.importSource === 'humanitix' && <div>{(record.people || []).map((person) => person.name).filter(Boolean).join(', ')}</div>}</td><td>{record.email || 'Not recorded'}</td>
        <td>{record.items.map((item, index) => <div key={index}>{item.name}{item.eventSchedule && <p>{eventScheduleLabel(item.eventSchedule)}</p>}</div>)}{record.subscriptionWarning && <span className="text_container_note">Recurring purchase</span>}</td>
        <td>{record.status}</td><td>{money(record.total)}{record.credited && <div className="text_container_note">Credited: {money(record.amountReceived)}, {record.paidVia.toLowerCase()}</div>}</td><td>{dateLabel(record.createdAt)}</td>
      </> : kind === 'subscribers' ? <>
        <td><button className="ContentLink" onClick={() => setSelected(record)}>{record.names?.join(', ') || record.stripeCustomerId}</button><div>{record.clubCustomerId}</div></td><td>{record.orderRef || 'Not recorded'}</td>
        <td><a className="ContentLink" href={`https://dashboard.stripe.com/${stripeMode === 'test' ? 'test/' : ''}subscriptions/${encodeURIComponent(record.id)}`} target="_blank" rel="noreferrer">{record.id}</a></td>
        <td>{record.status}<div>{record.stripeStatus}</div>{record.reason && <span className="ReportWarning">{record.reason}</span>}{!record.refundCheckAvailable && <div className="ReportWarning">Refund check unavailable</div>}</td>
        <td>{record.items.map((item, index) => <div key={index}>{item.name}<br />{item.amount ?? 'Variable'} {item.currency.toUpperCase()} / {item.interval} {item.quantity > 1 ? `× ${item.quantity}` : ''}</div>)}</td>
        <td>{dateLabel(record.currentPeriodEnd)}{(record.cancelAt || record.cancelAtPeriodEnd) && <div>Ends: {dateLabel(record.cancelAt || record.currentPeriodEnd)}</div>}</td>
      </> : <><td><button className="ContentLink" onClick={() => setSelected(record)}>{record.name || record.id}</button><br /><span className="text_container_note">{record.id}</span></td><td>{record.email || 'Not recorded'}</td><td>{record.membershipNumber || 'Sync Pending'}</td><td>{record.tier || 'Not set'}{record.includedWith && <><br /><span className="text_container_note">Included with {record.includedWith}</span></>}</td><td>{record.status}</td><td>{record.expiry ? dateLabel(record.expiry) : record.sandboxLastCoveredDay ? `Sandbox: ${dateLabel(record.sandboxLastCoveredDay)}` : 'Unknown'}</td><td>{record.privileges.join(', ') || (record.contactOnly ? 'No membership' : 'Membership only')}</td><td>{record.justgo}{record.renewalMethod === 'justgo' ? ' (renews via JustGo)' : ''}</td></>}
        <td className="ReportsActionsCell"><div className="ReportsRowActions"><button className="EditorIconButton" title="View details" aria-label={`Details for ${record.id}`} onClick={() => openRecord(record)}><FileText size={16} /></button>{canCancel(record) && <button className="EditorIconButton TileRemove" title="Stop billing immediately" aria-label={`Stop billing immediately for ${record.id}`} onClick={() => openRecord(record, true)}><CircleSlash size={16} /></button>}{!['subscribers', 'events'].includes(kind) && <button className="EditorIconButton TileRemove" title="Delete record" aria-label={`Delete ${record.id}`} onClick={() => beginDelete([record])}><Trash2 size={16} /></button>}</div></td>
      </tr>)}
      {!filtered.length && <tr><td colSpan="7">{loading ? 'Loading records…' : 'No matching records.'}</td></tr>}
    </tbody></table></div>
    {cursor && <button className="EditorCommand SpaceT4" disabled={loading} onClick={() => load(cursor)}>{loading ? 'Loading…' : 'Load next 100 records'}</button>}
    </>}
    {(selected || deleting) && <div className="ReportsModalBackdrop"><section className="ReportsDialog" role="dialog" aria-modal="true" aria-labelledby="record-dialog-title">
      <div className="ReportsHeader"><h3 id="record-dialog-title" className="tile_heading_bold_1">{deleting ? 'Delete record' : scheduling ? 'Stop billing immediately' : 'Record details'}</h3><button ref={closeButton} className="EditorIconButton" aria-label="Close record dialog" disabled={deleteBusy || scheduleBusy} onClick={() => { setSelected(null); setDeleting(null); }}><X size={18} /></button></div>
      <p className="ReportRecordId">{selected ? selected.displayId || selected.id : deleting.map((record) => record.displayId || record.id).join(', ')}</p>
      {selected && scheduling && <form onSubmit={(event) => { event.preventDefault(); scheduleCancellation(); }}>
        <dl className="ReportDetails">{[['Members', selected.names?.join(', ') || selected.stripeCustomerId], ['Order', selected.orderRef], ['Plans', (selected.items || []).map((item) => `${item.name} ${item.amount ?? 'Variable'} ${item.currency.toUpperCase()} / ${item.interval}`).join(', ')], ['Current period ends', dateLabel(selected.currentPeriodEnd)], ['Already scheduled to end', selected.cancelAt || selected.cancelAtPeriodEnd ? dateLabel(selected.cancelAt || selected.currentPeriodEnd) : 'No']].filter(([, value]) => value).map(([label, value]) => <React.Fragment key={label}><dt>{label}</dt><dd>{value}</dd></React.Fragment>)}</dl>
        {canCancel(selected) ? <>
          <div className="ReportDeleteWarning"><AlertTriangle size={22} /><div><strong>Immediately cancels this {stripeMode} Stripe subscription</strong><p>Irreversible: stops billing for all items. No refund, credit or final invoice. Pending payments or unpaid invoices may still be collected; the bank mandate stays. Website benefits last through the paid period. Membership and annual purchases are unchanged.</p></div></div>
          <label className="FormLabel SpaceT4">Type subscription ID to cancel immediately<input className="FormInput" value={scheduleConfirmation} onChange={(event) => setScheduleConfirmation(event.target.value)} autoComplete="off" disabled={scheduleBusy} /></label>
          <label className="AdminCheckbox ReportNotice"><input type="checkbox" checked={scheduleAcknowledged} onChange={(event) => setScheduleAcknowledged(event.target.checked)} disabled={scheduleBusy} /> I approve cancelling this entire subscription immediately without a refund.</label>
          <ReasonInput value={reason} onChange={setReason} disabled={scheduleBusy} />
          {error && <p className="StatusTextError" role="alert">{error}</p>}
          <button className="EditorCommand TileRemove" type="submit" disabled={scheduleBusy || scheduleConfirmation !== selected.id || !scheduleAcknowledged || !reason.trim()}><CircleSlash size={18} /> {scheduleBusy ? 'Cancelling with Stripe…' : 'Stop billing immediately'}</button>
        </> : <p className="ReportNotice">This subscription is no longer active, so there is nothing to cancel here.</p>}
        <button className="EditorCommand SpaceT4" type="button" disabled={scheduleBusy} onClick={() => setScheduling(false)}><FileText size={18} /> View full details</button>
      </form>}
      {selected && !scheduling && <><dl className="ReportDetails">{reportDetailEntries(selected).map(([key, value]) => {
        const label = key === 'subscriptionWarning' ? 'Recurring purchase' : key === 'dob' ? 'Date of birth' : key.replace(/([A-Z])/g, ' $1').replace(/^./, (letter) => letter.toUpperCase());
        const issue = kind === 'members' ? selected.reviewFields?.[key] : '';
        return <React.Fragment key={key}><dt>{label}{issue && <span className="ReportFieldWarning" role="img" title={issue} aria-label={`${label} needs attention: ${issue}`}><AlertTriangle size={16} aria-hidden="true" /></span>}</dt><dd>{detailValue(value)}</dd></React.Fragment>;
      })}</dl>
        {selected.items && <ul className="ReportItems">{selected.items.map((item, index) => <li key={index}>{item.name} {kind === 'subscribers' ? `${item.amount ?? 'Variable'} ${item.currency.toUpperCase()} / ${item.interval}` : item.price === null ? '' : money(item.price)}{item.eventSchedule && <p>{eventScheduleLabel(item.eventSchedule)}</p>}</li>)}</ul>}
        {purchaseReport && selected.status === 'paid' && <PurchasedItemActions key={`purchased-items:${selected.id}`} order={selected} adminUser={adminUser} onChanged={reloadSelected} />}
        {kind === 'members' && <KeyAccessControl key={`key-access:${selected.id}`} member={selected} adminUser={adminUser} onChanged={reloadSelected} />}
        {kind === 'members' && <LifetimeMembershipControl key={`lifetime:${selected.id}`} member={selected} adminUser={adminUser} onChanged={reloadSelected} />}
        {kind === 'members' && <ExternalRenewalControl key={`external-renewal:${selected.id}`} member={selected} adminUser={adminUser} onChanged={reloadSelected} />}
        {kind === 'members' && selected.source === 'justgo-sandbox' && selected.contactOnly && <ImportedMemberControl key={`activate-import:${selected.id}`} member={selected} adminUser={adminUser} onChanged={reloadSelected} />}
        {selected.people?.length > 0 && <div className="ReportPeople"><h4 className="CartItemTitle">People on this order</h4>{selected.people.map((person, index) => <dl key={index} className="ReportDetails">
          {[['Name', person.name], ['Date of birth', person.dob], ['Type', person.returningMember ? `${person.kind} (existing member)` : person.kind], ['Items', person.items.join(', ')], ['Email', person.email], ['Phone', person.phone], ['Address', person.address], ['Emergency contact', person.emergencyContact], ['Swimming', person.swimming], ['Medical', person.medical], ['Photo consent', detailValue(person.photoConsent)], ['Membership ID', person.membershipId]].filter(([, value]) => value).map(([label, value]) => <React.Fragment key={label}><dt>{label}</dt><dd>{value}</dd></React.Fragment>)}
        </dl>)}</div>}
        {selected.history?.length > 0 && <div className="ReportPeople"><h4 className="CartItemTitle">Purchase history</h4><ul className="ReportItems">{selected.history.map((entry, index) => <li key={index}>{entry.displayOrderId || entry.orderRef}, {dateLabel(entry.paidAt)}: {entry.items.join(', ')}</li>)}</ul></div>}
        {kind === 'members' && selected.status === 'Unavailable' && <div className="ReportDeleteWarning"><AlertTriangle size={22} /><div><strong>Membership status unavailable</strong><p>Not confirmed this club year. Check their membership in JustGo.</p></div></div>}
        {kind === 'members' && ['Suspended in JustGo', 'Not linked to FCC in JustGo'].includes(selected.justgo) && <div className="ReportDeleteWarning"><AlertTriangle size={22} /><div><strong>{selected.justgo}</strong><p>{selected.justgo === 'Suspended in JustGo' ? 'Club activity is blocked. Check the Paddle Scotland suspension in JustGo.' : selected.justgoReview || 'Check in JustGo whether this was intended.'}</p></div></div>}
        {kind === 'members' && selected.justgoSync === 'pending' && <div className="ReportsRowActions">
          {['queued', 'failed'].includes(selected.uploadStatus) && <button className="EditorCommand" type="button" onClick={() => justgoAction(selected.id, 'retry')}>Retry JustGo upload</button>}
          <button className="EditorCommand" type="button" onClick={() => justgoAction(selected.id, 'manual')}>
            {selected.createdAccount && selected.needsStaffUpload ? 'FCC setup complete in JustGo' : 'Manually added in JustGo'}
          </button>
        </div>}
        {kind === 'members' && selected.justgoSync === 'pending' && (['failed', 'review'].includes(selected.uploadStatus)
          || (selected.uploadStatus === 'submitted' && selected.createdAccount && selected.needsStaffUpload)) && <div className="SpaceT4">
          <label className="FormLabel">Verified JustGo club-association link
            <input className="FormInput" type="url" value={justgoHelpLink} onChange={(event) => setJustgoHelpLink(event.target.value)} placeholder="https://" />
          </label>
          {!selected.email && <p className="StatusTextError">No contact email is recorded for this member.</p>}
          {justgoHelpEmail(selected, justgoHelpLink)
            ? <a className="EditorCommand" href={justgoHelpEmail(selected, justgoHelpLink)}><Mail size={18} /> Open email draft</a>
            : <button className="EditorCommand" type="button" disabled><Mail size={18} /> Open email draft</button>}
        </div>}
        {kind === 'members' && <div className="ReportsRowActions"><button className="EditorCommand" type="button" onClick={() => sendRenewal(selected.id)}><Mail size={18} /> Send renewal email</button></div>}
        {(kind === 'orders' || kind === 'members') && <MonthlyPayments key={`monthly-payments:${selected.id}`} adminUser={adminUser}
          query={new URLSearchParams(kind === 'orders' ? { orderRef: selected.id } : { membershipId: selected.id }).toString()} />}
        {selected.email && <CustomerVouchers adminUser={adminUser} email={selected.email} />}
        {kind === 'members' && <button className="EditorCommand TileRemove" onClick={() => { setErasure({ membershipId: selected.id, name: selected.name }); setSelected(null); }}><ShieldX size={18} /> GDPR erasure</button>}
        {!['subscribers', 'events'].includes(kind) && <button className="EditorCommand TileRemove" onClick={() => beginDelete([selected])}><Trash2 size={18} /> Delete this record</button>}</>}
      {deleting && <form onSubmit={(event) => { event.preventDefault(); deleteRecord(); }}>
        <p className="ReportNotice">Deletes {deleting.length} {kind === 'orders' ? 'purchase' : 'member'} {deleting.length === 1 ? 'record' : 'records'} and stops linked recurring payments. Not GDPR erasure. Check retention rules and issue any refunds first.</p>
        {message && <p role="status">{message}</p>}
        {deleting.length > 100 && <p className="StatusTextError" role="alert">Select at most 100 records at a time.</p>}
        <label className="AdminCheckbox SpaceT4"><input type="checkbox" checked={confirmation === 'delete'} onChange={(event) => setConfirmation(event.target.checked ? 'delete' : '')} disabled={deleteBusy} /> I confirm deletion of the selected records.</label>
        <label className="AdminCheckbox SpaceT4"><input type="checkbox" checked={paymentsConfirmed} onChange={(event) => setPaymentsConfirmed(event.target.checked)} disabled={deleteBusy} /> I confirm stopping their future recurring payments and have handled any refunds first.</label>
        <ReasonInput value={reason} onChange={setReason} disabled={deleteBusy} />
        {error && <p className="StatusTextError" role="alert">{error}</p>}
        <button className="EditorCommand TileRemove" type="submit" disabled={deleteBusy || confirmation !== 'delete' || !paymentsConfirmed || !reason.trim() || deleting.length > 100}><Trash2 size={18} /> {deleteBusy ? 'Deleting…' : 'Delete selected records'}</button>
      </form>}
    </section></div>}
    {erasure && <GdprErasurePanel adminUser={adminUser} start={erasure} onClose={() => setErasure(null)} onErased={() => load()} />}
  </div>;
}