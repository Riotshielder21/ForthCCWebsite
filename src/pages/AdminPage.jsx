import React, { useEffect, useState } from 'react';
import { Copy, ImagePlus, Loader2, LogOut, Save, Trash2, FileText, Upload } from 'lucide-react';
import { loadEventRosterViewers, setProductActive, reserveProductId, saveEventRosterViewers, saveProduct, uploadProductImage } from '../utils/content';
import { copyCatalogueItem, saveCatalogueItem } from '../utils/catalogueSave';
import { isLockedProduct, tripDiscountForProduct } from '../utils/tripDiscount';
import { CATEGORIES } from '../constants/products';
import { CORE_PRODUCT_IDS } from '../constants/coreProducts';
import { usePageEditor } from '../utils/PageContentContext';
import PagedAdminList from '../components/PagedAdminList';
import EventRosterControl from '../components/EventRosterControl';
import { apiUrl, apiFetch } from '../utils/api';
import { validateEventSchedule, eventScheduleLabel, normaliseProduct, nextYearPriceFields, nextYearPriceInput } from '../utils/catalogue';
import { clubYearKind, clubYearLabel, clubYearOf } from '../utils/clubYear';
import { cleanStockFields } from '../utils/inventory';
import { cleanEventDetails } from '../utils/eventRoster';
import { bundleProducts, canBundle, isBundle } from '../utils/bundles';

const EMPTY_PRODUCT = {
  id: '',
  name: '',
  category: 'SERVICES',
  basePrice: 0,
  nextYearPriceInput: '',
  description: '',
  type: 'yearly-service',
  pricingMode: 'fixed',
  allowMonthly: false,
  hasAnnualDiscount: false,
  bundleTerm: 'annual',
  bundleItems: [],
  thresholdProration: true,
  imageUrl: '',
  imageSources: [],
  imagePlaceholder: '',
  capacity: '',
  variants: [{ size: '', stock: 0 }],
  eventSchedule: { mode: 'single', startDate: '', startTime: '15:00', endTime: '17:00', days: 1, weeks: 1, timeZone: 'Europe/London' },
  leaderName: '', leaderEmail: '', closeDate: '', membershipRule: 'required', sortOrder: 0
};

const MEMBERSHIP_RULE_LABELS = { required: 'Club members only', none: 'Open to non-members', included: 'Club membership included' };
const MEMBERSHIP_RULE_NOTES = {
  required: 'Buyers must already be members, or add a membership to their basket.',
  none: 'Non-members can buy. They are kept as contacts, not members, and do not appear in the member register.',
  included: 'Each person becomes an adult or junior club member (by age) until 1 March. Existing members pay the same price.'
};

const EDITABLE_FIELDS = ['name', 'category', 'basePrice', 'description'];
const PRICING_LABELS = { fixed: 'Fixed: full price all year', prorated: 'Prorated 60%: full price, then 60% from 1 October', subscription: 'Subscription: monthly from the 1st, or yearly every 1 March, until cancelled' };

export default function AdminPage({ products, onNavigate, tripDiscounts }) {
  const editor = usePageEditor();
  const { adminUser, authReady, authError, authRetrying, retryAuth } = editor;
  const [attentionCount, setAttentionCount] = useState(0);
  useEffect(() => {
    if (!adminUser) return undefined;
    let current = true;
    adminUser.getIdToken().then((token) => apiFetch(apiUrl('/api/admin/attention'), { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }))
      .then((response) => response.ok ? response.json() : { count: 0 })
      .then((result) => { if (current) setAttentionCount(result.count || 0); })
      .catch(() => {});
    return () => { current = false; };
  }, [adminUser]);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [draft, setDraft] = useState(EMPTY_PRODUCT);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [imageFile, setImageFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [reservingId, setReservingId] = useState(false);
  const [saving, setSaving] = useState(false);
  const [changingSale, setChangingSale] = useState(false);
  const [viewerText, setViewerText] = useState('');
  const [viewerProductId, setViewerProductId] = useState(null);
  const [viewersReady, setViewersReady] = useState(true);
  const [viewerLoadError, setViewerLoadError] = useState('');
  const [viewerLoadAttempt, setViewerLoadAttempt] = useState(0);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [coreProblems, setCoreProblems] = useState([]);
  const [coreError, setCoreError] = useState('');
  const [restoringCore, setRestoringCore] = useState(false);

  useEffect(() => {
    if (!adminUser) return undefined;
    let current = true;
    adminUser.getIdToken().then((token) => apiFetch(apiUrl('/api/admin/core-products'), {
      headers: { Authorization: `Bearer ${token}` }, cache: 'no-store'
    })).then(async (response) => {
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.problems)) throw new Error(result.error || 'Could not check protected products.');
      if (current) { setCoreProblems(result.problems); setCoreError(''); }
    }).catch((cause) => { if (current) setCoreError(cause.message); });
    return () => { current = false; };
  }, [adminUser, products]);

  const restoreCore = async () => {
    if (!window.confirm('Restore missing products at their default prices? They will be visible in the shop.')) return;
    setRestoringCore(true);
    setCoreError('');
    try {
      const token = await adminUser.getIdToken();
      const response = await apiFetch(apiUrl('/api/admin/core-products/restore'), { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.problems)) throw new Error(result.error || 'Could not restore protected products.');
      setCoreProblems(result.problems);
      setMessage('Protected products restored. Check their prices and details.');
    } catch (cause) {
      setCoreError(cause.message);
    } finally {
      setRestoringCore(false);
    }
  };

  useEffect(() => {
    if (!viewerProductId || !adminUser) return undefined;
    let current = true;
    setViewersReady(false);
    setViewerLoadError('');
    adminUser.getIdToken().then((token) => loadEventRosterViewers(viewerProductId, token))
      .then((viewers) => { if (current) { setViewerText(viewers.join('\n')); setViewersReady(true); } })
      .catch((loadError) => { if (current) setViewerLoadError(loadError.message); });
    return () => { current = false; };
  }, [viewerProductId, adminUser, viewerLoadAttempt]);

  // Type, pricing mode and monthly billing follow the category (see productTerms).
  const updateDraft = (field, value) => setDraft((current) => {
    const next = { ...current, [field]: value };
    if (field === 'category' && value === 'SUBSCRIPTIONS' && current.category !== 'SUBSCRIPTIONS') next.allowMonthly = true;
    if (field === 'category' && value === 'SERVICES' && current.category !== 'SERVICES') next.pricingMode = 'fixed';
    if (field === 'category' && value === 'BUNDLES' && !next.bundleTerm) next.bundleTerm = 'annual';
    if (field === 'pricingMode' && value === 'subscription' && current.pricingMode !== 'subscription') next.allowMonthly = true;
    const terms = normaliseProduct(next);
    // normaliseProduct drops the schedule from non-events; the form keeps it so switching to Events still has one.
    return { ...terms, eventSchedule: { ...EMPTY_PRODUCT.eventSchedule, ...current.eventSchedule },
      ...(terms.pricingMode === 'subscription' ? {} : { hasAnnualDiscount: false }) };
  });
  const updateVariant = (index, field, value) => setDraft((current) => ({ ...current,
    variants: (current.variants || []).map((variant, position) => position === index ? { ...variant, [field]: value } : variant)
  }));
  const addVariant = () => setDraft((current) => ({ ...current, variants: [...(current.variants || []), { size: '', stock: 0 }] }));
  const removeVariant = (index) => setDraft((current) => ({ ...current, variants: (current.variants || []).filter((_, position) => position !== index) }));
  const updateEventSchedule = (field, value) => setDraft((current) => ({ ...current,
    eventSchedule: { ...EMPTY_PRODUCT.eventSchedule, ...current.eventSchedule, [field]: value }
  }));

  const handleLogin = async () => {
    setError('');
    try {
      await editor.login();
    } catch (loginError) {
      setError(loginError.message || 'Sign-in failed. Check the account and admin access.');
    }
  };

  const resetImageInput = () => { setImageFile(null); setFileInputKey((key) => key + 1); };

  const editProduct = (product) => {
    setError('');
    setViewerText('');
    setViewerLoadError('');
    setViewersReady(product.category !== 'EVENTS');
    setViewerProductId(product.category === 'EVENTS' ? product.id : null);
    setViewerLoadAttempt((attempt) => attempt + 1);
    setSelectedProduct(product.id);
    setDraft({ ...EMPTY_PRODUCT, ...normaliseProduct(product), nextYearPriceInput: nextYearPriceInput(product),
      eventSchedule: { ...EMPTY_PRODUCT.eventSchedule, ...product.eventSchedule } });
    setMessage('');
    resetImageInput();
  };

  const startNewProduct = async () => {
    setError('');
    setReservingId(true);
    try {
      const id = await reserveProductId(await adminUser.getIdToken());
      setSelectedProduct(null);
      setViewerProductId(null);
      setViewerText('');
      setViewersReady(true);
      setViewerLoadError('');
      setDraft({ ...EMPTY_PRODUCT, id, sortOrder: Math.max(0, ...products.map((product) => product.sortOrder)) + 10 });
      setMessage('');
      resetImageInput();
    } catch (idError) {
      setError(idError.message);
    } finally {
      setReservingId(false);
    }
  };

  const copyProduct = async () => {
    const product = products.find((candidate) => candidate.id === selectedProduct);
    if (!product || !tripDiscounts || product.category === 'MEMBERSHIP' || isLockedProduct(product.id, tripDiscounts)) return;
    setError('');
    setReservingId(true);
    try {
      const response = await apiFetch(apiUrl('/api/trip-discounts'), { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.rules) || result.rules.some((rule) => !Array.isArray(rule?.productIds))) {
        throw new Error(result.error || 'Could not check whether this product is protected.');
      }
      if (isLockedProduct(product.id, result.rules)) throw new Error('This product is protected and cannot be copied.');
      const id = await reserveProductId(await adminUser.getIdToken());
      const copy = copyCatalogueItem(product, id, Math.max(0, ...products.map((item) => item.sortOrder)) + 10, result.rules);
      setSelectedProduct(null);
      setViewerProductId(null);
      setViewerText('');
      setViewersReady(true);
      setViewerLoadError('');
      setDraft({ ...EMPTY_PRODUCT, ...copy, eventSchedule: { ...EMPTY_PRODUCT.eventSchedule, ...copy.eventSchedule } });
      setMessage('Copy created as an unsaved draft. Check its details before saving; attendee-list viewers are not copied.');
      resetImageInput();
    } catch (cause) {
      setError(cause.message);
    } finally {
      setReservingId(false);
    }
  };

  const handleSave = async (event) => {
    event.preventDefault();
    if (saving || reservingId || uploading || changingSale || (draft.category === 'EVENTS' && !viewersReady)) return;
    setError('');
    setMessage('');
    if (imageFile) {
      setError('Upload the selected image or remove it before saving the product.');
      return;
    }
    const { nextYearPriceInput: nextPrice, ...fields } = draft;
    if (String(nextPrice ?? '').trim() !== '' && !(Number(nextPrice) >= 0)) {
      setError('Enter next club year\'s price in pounds, or leave it blank to keep the same price.');
      return;
    }
    setSaving(true);
    try {
      const product = {
        ...fields,
        ...normaliseProduct(fields),
        ...(clubYearKind(fields) ? nextYearPriceFields(nextPrice) : nextYearPriceFields('')),
        basePrice: Number(draft.basePrice),
        sortOrder: Number(draft.sortOrder),
        hasAnnualDiscount: Boolean(draft.hasAnnualDiscount) && normaliseProduct(draft).pricingMode === 'subscription'
      };
      if (product.category === 'MERCHANDISE') {
        Object.assign(product, cleanStockFields(product));
      }
      if (isBundle(product)) bundleProducts(product, products);
      if (product.category === 'EVENTS') {
        product.eventSchedule = validateEventSchedule(product.eventSchedule);
        Object.assign(product, cleanEventDetails(product));
        Object.assign(product, cleanStockFields(product));
      }
      if (!product.id) {
        product.id = await reserveProductId(await adminUser.getIdToken());
        setDraft({ ...product, nextYearPriceInput: nextPrice });
      }
      const viewers = await saveCatalogueItem(product, viewerText, {
        saveProduct,
        saveViewers: async (id, values) => saveEventRosterViewers(id, values, await adminUser.getIdToken())
      });
      if (viewers !== null) setViewerText(viewers.join('\n'));
      setSelectedProduct(product.id);
      setDraft(product);
      setMessage(`${product.name || 'Product'}: all changes saved.`);
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const toggleProductSale = async () => {
    const product = products.find((item) => item.id === selectedProduct);
    if (!product || changingSale) return;
    const active = product.active === false;
    if (!window.confirm(active ? 'Put this product back on sale?' : 'Stop selling this product? Existing purchases and subscriptions are unaffected.')) return;
    setChangingSale(true);
    try {
      await setProductActive(product.id, active);
      setDraft((current) => ({ ...current, active }));
      setError('');
      setMessage(active ? 'Product is back on sale.' : 'Product is no longer on sale.');
    } catch (cause) {
      setError(cause.message);
    } finally {
      setChangingSale(false);
    }
  };

  const handleImageUpload = async () => {
    if (!imageFile || !draft.id || uploading) return;
    setError('');
    setMessage('');
    setUploading(true);
    try {
      const { imageUrl, sources, placeholder } = await uploadProductImage(draft.id, imageFile);
      setDraft((current) => ({ ...current, imageUrl, imageSources: sources, imagePlaceholder: placeholder }));
      resetImageInput();
      setMessage('Image uploaded. Save the product to publish it.');
    } catch (uploadError) {
      setError(uploadError.message);
    } finally {
      setUploading(false);
    }
  };

  const selectedSavedProduct = products.find((product) => product.id === selectedProduct);

  if (!authReady) return <p className="SectionHero" role="status">Restoring your session…</p>;

  if (!adminUser) {
    return (
      <div className="SectionHero PageFadeIn">
        <div className="FormContainer AdminLogin">
          <span className="tile_eyebrow">Content Management</span>
          <h2 className="tile_heading_bold_2">Website editor</h2>
          <p className="text_container SpaceB6">Sign in with an approved Forth Canoe Club Google Workspace account.</p>
          <form onSubmit={(event) => { event.preventDefault(); handleLogin(); }} className="SpaceY4">
            {(authError || error) && <p className="StatusText StatusTextError" role="alert">{authError || error}</p>}
            {authError && <button className="EditorCommand" type="button" disabled={authRetrying} onClick={retryAuth}>{authRetrying ? 'Retrying session…' : 'Retry existing session'}</button>}
            <button className="FormSubmitButton" type="submit">{import.meta.env.DEV && import.meta.env.VITE_USE_FIREBASE_EMULATORS === 'true' ? 'Sign in as local test admin' : 'Continue with Google'}</button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="PageFadeIn">
      {authError && <div className="AdminAuthWarning" role="alert"><span>{authError}</span><button className="EditorCommand" type="button" disabled={authRetrying} onClick={retryAuth}>{authRetrying ? 'Retrying…' : 'Retry session'}</button></div>}
      <div className="SectionHero">
        <div className="PageHero">
          <div>
            <span className="tile_eyebrow">Content Management</span>
            <h2 className="page_heading_bold_2">Website editor</h2>
            <p className="PageIntro">Shop catalogue and event tickets. Manage forms, discounts and records in Reports & records.</p>
          </div>
          <div className="AdminPreviewActions">
            <span className="StatusText StatusTextSuccess" role="status">Signed in as {adminUser.email}.</span>
            <div className="AdminHeaderButtons">
              <button className="EditorCommand" onClick={() => onNavigate('admin-reports')}><FileText size={18} /> Reports & records{attentionCount > 0 && <span className="NeedsAttentionCount" title={`${attentionCount} need attention`} aria-label={`${attentionCount} need attention`}>{attentionCount}</span>}</button>
              <button className="MobileMenuButton AdminSignOut" onClick={() => editor.logout().catch((logoutError) => setError(logoutError.message))}><LogOut className="IconMd" /> Sign out</button>
            </div>
          </div>
        </div>
      </div>
      <div className="SectionBottom">
        {coreError && <p className="StatusTextError" role="alert">{coreError}</p>}
        {coreProblems.length > 0 && <div className="ReportDeleteWarning" role="alert">
          <div><strong>Protected products need attention</strong>
            <p>{coreProblems.map((item) => `${item.name} (${item.status})`).join(', ')}. Missing products return at default prices.</p>
            <button type="button" className="EditorCommand" disabled={restoringCore} onClick={restoreCore}>{restoringCore ? 'Restoring…' : 'Restore protected products'}</button>
          </div>
        </div>}
        <div className="AdminLayout">
          <aside className="main_tile AdminProductList">
            <div className="AdminListHeader"><h3 className="tile_heading_bold_1">Catalogue ({products.length})</h3><button type="button" className="PrimaryActionButtonCompact" onClick={startNewProduct} disabled={reservingId || saving || uploading || changingSale}>{reservingId ? 'Creating...' : 'New'}</button></div>
            <div className="AdminProducts">
              <PagedAdminList items={products} label="catalogue items" renderItem={(product) => <button key={product.id} className={`AdminProduct ${selectedProduct === product.id ? 'is-selected' : ''}`} disabled={uploading || saving || changingSale} onClick={() => editProduct(product)}><strong>{product.name}</strong><span>{product.category}{product.active === false ? ' · Not on sale' : ''}</span></button>} />
            </div>
            {!products.length && <p className="text_container">No products. Add a new item.</p>}
          </aside>
          <form className="main_tile AdminEditor" onSubmit={handleSave}>
            <div className="AdminSaveTrack">
              <div className="AdminSaveCorner">
                <button className="AdminSaveButton" type="submit" disabled={uploading || reservingId || saving || changingSale || (draft.category === 'EVENTS' && !viewersReady)}>
                  {saving ? <Loader2 className="IconMd animate-spin" /> : <Save className="IconMd" />} {saving ? 'Saving...' : 'Save'}
                </button>
                {message && <p className="StatusText StatusTextSuccess" role="status">{message}</p>}
                {error && <p className="StatusText StatusTextError" role="alert">{error}</p>}
              </div>
            </div>
            <div className="AdminListHeader"><h3 className="tile_heading_bold_1">{selectedProduct ? 'Edit product' : 'New product'}</h3>
              {selectedProduct && tripDiscounts && !isLockedProduct(selectedProduct, tripDiscounts) && selectedSavedProduct && selectedSavedProduct.category !== 'MEMBERSHIP' && <button type="button" className="EditorCommand" disabled={uploading || saving || reservingId || changingSale} onClick={copyProduct}><Copy className="IconMd" /> Copy saved product</button>}
              {selectedSavedProduct && <button type="button" className="EditorCommand" disabled={uploading || saving || reservingId || changingSale} onClick={toggleProductSale}>{selectedSavedProduct.active === false ? 'Put back on sale' : 'Stop selling'}</button>}
            </div>
            {selectedSavedProduct?.category === 'MEMBERSHIP' && <p className="text_container text_container_note">Membership products cannot be copied.</p>}
            {selectedProduct && tripDiscounts && isLockedProduct(selectedProduct, tripDiscounts) && <p className="text_container text_container_note">
              {CORE_PRODUCT_IDS.includes(selectedProduct) ? 'This core product cannot be deleted or copied. You can stop selling it without affecting existing purchases.'
                : `This product cannot be deleted or copied: holding it gives £${tripDiscountForProduct(selectedProduct, tripDiscounts).amount} off single-day trips. You can stop selling it without changing the discount.`}
            </p>}
            {EDITABLE_FIELDS.map((field) => (
              <label className="FormLabel" key={field}>{field === 'basePrice' ? (isBundle(draft) ? 'Bundle discount (£)' : draft.pricingMode === 'subscription' ? 'Monthly price' : 'Price') : field}
                {field === 'description' ? <textarea className="FormInput" rows="4" value={draft[field]} onChange={(event) => updateDraft(field, event.target.value)} required /> : field === 'category' ? <select className="FormInput" value={draft[field]} onChange={(event) => updateDraft(field, event.target.value)}>{CATEGORIES.filter((category) => category !== 'ALL').map((option) => <option key={option} value={option}>{option}</option>)}</select> : <input className="FormInput" type={field === 'basePrice' ? 'number' : 'text'} min={field === 'basePrice' ? '0' : undefined} step={field === 'basePrice' ? '0.01' : undefined} value={draft[field]} onChange={(event) => updateDraft(field, event.target.value)} required />}
              </label>
            ))}
            {isBundle(draft) && <fieldset className="AdminEventSchedule">
              <legend className="tile_heading_bold_1">Bundle contents</legend>
              <label className="FormLabel">Bundle billing
                <select className="FormInput" value={draft.bundleTerm || 'annual'} onChange={(event) => updateDraft('bundleTerm', event.target.value)}>
                  <option value="annual">Annual</option>
                  <option value="monthly">Monthly</option>
                </select>
              </label>
              <label className="CheckoutCheck">
                <input type="checkbox" checked={draft.bundleRecurring !== false} onChange={(event) => updateDraft('bundleRecurring', event.target.checked)} />
                <span>Recurring payments</span>
              </label>
              <label className="CheckoutCheck">
                <input type="checkbox" checked={draft.bundleGiftEnabled === true} onChange={(event) => updateDraft('bundleGiftEnabled', event.target.checked)} />
                <span>Allow buying as a gift</span>
              </label>
              <p className="text_container text_container_note">Choose at least two shop items. Non-recurring annual bundles cover the selected club year; monthly bundles cover one calendar month. Gifts provide a single-use code valid for 12 months, never start recurring payments, and do not reserve stock until redemption. Dated events and vouchers cannot be gifted.</p>
              {draft.bundleTerm === 'monthly' && <p className="text_container text_container_note">Choose at least one monthly subscription. Memberships and annual-only subscriptions cannot be in a monthly bundle.</p>}
              {products.filter((item) => item.id !== draft.id && ((draft.bundleItems || []).includes(item.id)
                || (item.active !== false && canBundle(item, draft.bundleTerm)))).map((item) => (
                <label key={item.id} className="CheckoutCheck">
                  <input type="checkbox" checked={(draft.bundleItems || []).includes(item.id)}
                    onChange={(event) => updateDraft('bundleItems', event.target.checked
                      ? [...(draft.bundleItems || []), item.id] : (draft.bundleItems || []).filter((id) => id !== item.id))} />
                  <span>{item.name}{item.active === false ? ' (off sale)' : !canBundle(item, draft.bundleTerm) ? ' (incompatible with bundle terms)' : ''}</span>
                </label>
              ))}
              {(draft.bundleItems || []).filter((id) => !products.some((item) => item.id === id)).map((id) => (
                <label key={id} className="CheckoutCheck">
                  <input type="checkbox" checked onChange={() => updateDraft('bundleItems', draft.bundleItems.filter((item) => item !== id))} />
                  <span>Unavailable product ({id})</span>
                </label>
              ))}
            </fieldset>}
            {clubYearKind(draft) && <label className="FormLabel">{`${draft.pricingMode === 'subscription' ? 'Monthly price' : 'Price'} for club year ${clubYearLabel(clubYearOf() + 1)}`}
              <input className="FormInput" type="number" min="0" step="0.01" placeholder="Same as now" value={draft.nextYearPriceInput}
                onChange={(event) => updateDraft('nextYearPriceInput', event.target.value)} />
              <span className="text_container_note">Quoted and charged for anything bought for next club year, in renewal emails, and for subscription payments from 1 March, when it becomes the price. This club year&apos;s price still applies to this year until then. Leave blank to keep the same price.</span>
            </label>}
            <fieldset className="AdminEventSchedule">
              <legend className="tile_heading_bold_1">Product image</legend>
              {draft.imageUrl ? <img className="AdminImagePreview" src={draft.imageUrl} alt="Product preview" />
                : <p className="text_container text_container_note">No image set.</p>}
              <label className="FormLabel">Image URL<input className="FormInput" type="text" value={draft.imageUrl} disabled={uploading || saving}
                onChange={(event) => { setDraft((current) => ({ ...current, imageUrl: event.target.value, imageSources: [], imagePlaceholder: '' })); resetImageInput(); setMessage(''); setError(''); }} /></label>
              <label className="FormLabel">Upload a new image<input key={fileInputKey} className="FormInput" type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading || saving} onChange={(event) => { setImageFile(event.target.files?.[0] || null); setMessage(''); setError(''); }} /></label>
              <div className="AdminImageActions">
                <button type="button" className="EditorCommand" onClick={handleImageUpload} disabled={!imageFile || !draft.id || uploading || saving}>
                  {uploading ? <Loader2 className="IconMd animate-spin" /> : <Upload className="IconMd" />} {uploading ? `Resizing and uploading ${imageFile?.name || 'image'}…` : 'Upload image'}
                </button>
                <button type="button" className="EditorCommand" disabled={uploading || saving || (!draft.imageUrl && !imageFile)} onClick={() => {
                  setDraft((current) => ({ ...current, imageUrl: '', imageSources: [], imagePlaceholder: '' })); resetImageInput(); setError(''); setMessage('Image removed. Save the product to publish this change.');
                }}><Trash2 className="IconMd" /> Remove image</button>
              </div>
              {imageFile && !uploading && <p className="StatusText" role="status">Not uploaded yet: {imageFile.name}. Upload it before saving.</p>}
              <p className="text_container text_container_note"><ImagePlus className="IconSm" /> PNG, JPG, or WebP up to 25 MB, ideally at least 1280 px wide. Uploads are resized in your browser into several sizes so each visitor downloads only the size their screen needs. Paste a URL or upload an image, then save the product. Remove image clears the product image without deleting the stored file.</p>
            </fieldset>
            {draft.category === 'EVENTS' && <fieldset className="AdminEventSchedule">
              <legend className="tile_heading_bold_1">Event schedule</legend>
              <label className="FormLabel">Schedule type<select className="FormInput" value={draft.eventSchedule.mode} onChange={(event) => updateEventSchedule('mode', event.target.value)}><option value="single">Single date</option><option value="consecutive">Consecutive-day course</option><option value="weekly">Consecutive-week course</option></select></label>
              <label className="FormLabel">{draft.eventSchedule.mode === 'single' ? 'Event date' : 'First course date'}<input className="FormInput" type="date" required value={draft.eventSchedule.startDate} onChange={(event) => updateEventSchedule('startDate', event.target.value)} /></label>
              {draft.eventSchedule.mode === 'consecutive' && <label className="FormLabel">Number of consecutive days<input className="FormInput" type="number" min="1" max="60" step="1" required value={draft.eventSchedule.days} onChange={(event) => updateEventSchedule('days', Number(event.target.value))} /></label>}
              {draft.eventSchedule.mode === 'weekly' && <label className="FormLabel">Number of consecutive weeks<input className="FormInput" type="number" min="1" max="60" step="1" required value={draft.eventSchedule.weeks ?? 1} onChange={(event) => updateEventSchedule('weeks', Number(event.target.value))} /></label>}
              <div className="AdminEventTimes"><label className="FormLabel">Start time<input className="FormInput" type="time" required value={draft.eventSchedule.startTime} onChange={(event) => updateEventSchedule('startTime', event.target.value)} /></label><label className="FormLabel">End time<input className="FormInput" type="time" required value={draft.eventSchedule.endTime} onChange={(event) => updateEventSchedule('endTime', event.target.value)} /></label></div>
              <p className="text_container">{eventScheduleLabel(draft.eventSchedule)}</p>
              <label className="FormLabel">Capacity (tickets available, blank for unlimited)<input className="FormInput" type="number" min="1" step="1" value={draft.capacity ?? ''} onChange={(event) => updateDraft('capacity', event.target.value)} /></label>
              <p className="text_container text_container_note">With a close date, bookings stop at the end of that day and the event leaves the shop after its first date. Without one, people can book until the end of the last date, so a course can be joined part way through. The event also leaves the shop when every ticket is sold; delete a refunded order in Reports to free its place.</p>
              <p className="text_container text_container_note">One ticket covers the whole event/course. Times are Europe/London.</p>
            </fieldset>}
            {draft.category === 'EVENTS' && <fieldset className="AdminEventSchedule">
              <legend className="tile_heading_bold_1">Event leader</legend>
              <label className="FormLabel">Leader name<input className="FormInput" maxLength={120} value={draft.leaderName || ''} onChange={(event) => updateDraft('leaderName', event.target.value)} /></label>
              <label className="FormLabel">Leader email (shown in the shop)<input className="FormInput" type="email" maxLength={254} value={draft.leaderEmail || ''} onChange={(event) => updateDraft('leaderEmail', event.target.value)} /></label>
              <label className="FormLabel">Bookings close (end of this day)<input className="FormInput" type="date" max={draft.eventSchedule.startDate || undefined} value={draft.closeDate || ''} onChange={(event) => updateDraft('closeDate', event.target.value)} /></label>
              <p className="text_container text_container_note">When bookings close, the leader is emailed the attendee list once, with emergency contacts, medical details and who needs boat hire. Leave blank to keep bookings open.</p>
              <label className="FormLabel">Also allowed to view the attendee list
                <textarea className="FormInput" rows="2" value={viewerText} disabled={!viewersReady || saving} placeholder="One email per line" onChange={(event) => setViewerText(event.target.value)} />
              </label>
              <p className="CartItemMeta">The leader and these people can open the list on the check-in page with an email code until the end of the event's last day. Saving the product also saves these viewers.</p>
              {!viewersReady && !viewerLoadError && <p role="status">Loading attendee-list viewers...</p>}
              {viewerLoadError && <div><p className="StatusTextError" role="alert">{viewerLoadError}</p><button className="EditorCommand" type="button" onClick={() => setViewerLoadAttempt((attempt) => attempt + 1)}>Retry loading viewers</button></div>}
              {selectedProduct && <EventRosterControl adminUser={adminUser} productId={selectedProduct} leaderEmail={products.find((product) => product.id === selectedProduct)?.leaderEmail} disabled={saving} />}
            </fieldset>}
            {draft.category === 'MERCHANDISE' && <fieldset className="AdminEventSchedule">
              <legend className="tile_heading_bold_1">Sizes and stock</legend>
              {(draft.variants || []).map((variant, index) => (
                <div className="AdminEventTimes" key={index}>
                  <label className="FormLabel">Size<input className="FormInput" maxLength={40} placeholder="e.g. M or One size" value={variant.size} onChange={(event) => updateVariant(index, 'size', event.target.value)} /></label>
                  <label className="FormLabel">In stock<input className="FormInput" type="number" min="0" step="1" value={variant.stock} onChange={(event) => updateVariant(index, 'stock', event.target.value)} /></label>
                  <button type="button" className="CartRemoveButton" onClick={() => removeVariant(index)} aria-label={`Remove size ${variant.size || index + 1}`}><Trash2 className="IconMd" /></button>
                </div>
              ))}
              <button type="button" className="EditorCommand" onClick={addVariant}>Add size</button>
              <p className="text_container text_container_note">Customers choose a size and quantity. A size that sells out is greyed out, and the item leaves the shop when every size is gone. Delete a refunded order in Reports to return its stock.</p>
            </fieldset>}
            <label className="FormLabel">Shop position (lower numbers show first)<input className="FormInput" type="number" required step="1" value={draft.sortOrder} onChange={(event) => updateDraft('sortOrder', event.target.value)} /></label>
            {draft.category === 'SERVICES'
              ? <label className="FormLabel">Pricing<select className="FormInput" value={draft.pricingMode} onChange={(event) => updateDraft('pricingMode', event.target.value)}>{Object.entries(PRICING_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              : <p className="text_container text_container_note">{{ MEMBERSHIP: draft.type === 'external' ? 'External link: bought through JustGo, not this shop.' : 'Membership is a fixed club-year price. It is never prorated or paid monthly.', SUBSCRIPTIONS: 'Subscription: paid monthly from the 1st, or yearly every 1 March, until the customer cancels.', VOUCHERS: 'Voucher: a fixed price that issues a credit code.', EVENTS: 'Event ticket: a fixed price for the whole event or course.', MERCHANDISE: 'Merchandise: a fixed price per item.' }[draft.category]}</p>}
            {draft.pricingMode === 'subscription' && <>
              <label className="FormLabel AdminCheckbox"><input type="checkbox" checked={draft.allowMonthly === true} onChange={(event) => updateDraft('allowMonthly', event.target.checked)} /> Allow monthly payments</label>
              <p className="text_container text_container_note">{draft.allowMonthly ? 'Customers can pay monthly by direct debit, or yearly every 1 March.' : 'Customers pay yearly, every 1 March.'}</p>
              <label className="FormLabel AdminCheckbox"><input type="checkbox" checked={draft.hasAnnualDiscount} onChange={(event) => updateDraft('hasAnnualDiscount', event.target.checked)} /> 20% off when paid yearly</label>
              <label className="FormLabel AdminCheckbox"><input type="checkbox" checked={draft.thresholdProration !== false} onChange={(event) => updateDraft('thresholdProration', event.target.checked)} /> Reduce the first yearly payment in 20% steps</label>
              <p className="text_container text_container_note">{draft.thresholdProration !== false
                ? 'Joining part way through the club year, the first yearly payment drops by 20% each time another fifth of the year has gone (about mid May, late July, early October and mid December).'
                : 'The first yearly payment is the full year price, whenever they join.'}</p>
            </>}
            {draft.membershipRule && <>
              <label className="FormLabel">Membership<select className="FormInput" value={draft.membershipRule} onChange={(event) => updateDraft('membershipRule', event.target.value)}>{Object.entries(MEMBERSHIP_RULE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <p className="text_container text_container_note">{MEMBERSHIP_RULE_NOTES[draft.membershipRule]}</p>
            </>}
          </form>
        </div>
      </div>
    </div>
  );
}
