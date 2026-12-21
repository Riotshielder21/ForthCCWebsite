import React, { lazy, Suspense, useState, useEffect, useMemo, useRef } from 'react';
import {
  Trash2, ShoppingBag, X, ShoppingCart, Plus, Minus,
  CreditCard, CheckCircle2, AlertCircle
} from 'lucide-react';
import { calculateCart, recurringText, expandClubYearLines, expandPeopleLines, withMembershipAutoRenew } from './utils/pricing';
import { clubYearChoices, clubYearDates, clubYearKind, defaultClubYearChoice, resolveClubYearChoice, clubYearOf, clubYearLabel } from './utils/clubYear';
import { assignLines, validateCheckout, loadDraft, saveDraft, clearDraft, blankPerson, normaliseName, returningVerificationMatches, restoreDraftLines } from './utils/checkout';
import { applyTripDiscounts } from './utils/tripDiscount';
import { applyConsentPrefill, checkoutWording, draftForCurrentWording } from './utils/consents';
import { loadCachedConsentWording, refreshConsentWording, useConsentWording, useConsentWordingRefresh } from './browser/consentWording.js';
import { usePublicCatalogue } from './browser/usePublicCatalogue.js';
import { invalidatePersonVerification } from './utils/checkout';
import { eventScheduleLabel, normaliseProduct } from './utils/catalogue';
import { itemLabel, productLimits } from './utils/inventory';
import { eventShopState } from './utils/eventRoster';
import { basketItem, bundleLines, bundleProducts, bundleTermLabel, bundleYearChoices, isBundle, MAX_CHECKOUT_ITEMS } from './utils/bundles';
import { bundleGiftCode, bundleGiftLine, redeemedBundleLines } from './utils/bundleGifts';
import SiteNavigation from './components/SiteNavigation';
import LinkBasket from './components/LinkBasket';
import { replacementSummary } from './utils/replacementSummary';
import { priceChangeText, pricedLinePrice } from './utils/linkPrices';
import NotFoundPage from './pages/NotFoundPage';
import { pageModules } from './pages/pageModules';
import { useSiteRoute } from './utils/useSiteRoute';
import PageLoadBoundary from './components/PageLoadBoundary';
import OfflineStatus from './components/OfflineStatus';
import AnalyticsConsentBanner from './components/AnalyticsConsentBanner';
import { loadPublishedPageContent } from './utils/publicContent';
import { validateDiscountCode } from './utils/discountCodeApi';
import { PageContentProvider } from './utils/PageContentContext';
import { apiUrl, apiFetch } from './utils/api';
import './index.css';
import fccCrest from './assets/fcc-crest.png';
import { applyReplacementVolunteerPrice, applyVolunteerBenefits } from './utils/volunteering';

const HomePage = lazy(pageModules.home);
const MembershipPage = lazy(pageModules.membership);
const BeginnersPage = lazy(pageModules.beginners);
const DisciplinesPage = lazy(pageModules.disciplines);
const VolunteeringPage = lazy(pageModules.volunteering);
const AboutPage = lazy(pageModules.about);
const ContactUsPage = lazy(pageModules['contact-us']);
const SafeguardingPage = lazy(pageModules.safeguarding);
const NoticesPage = lazy(pageModules.notices);
const AccessProjectPage = lazy(pageModules['access-project']);
const AccessProjectDonatePage = lazy(pageModules['access-project-donate']);
const AccessProjectThanksPage = lazy(pageModules['access-project-thank-you']);
const EverythingElsePage = lazy(pageModules['everything-else']);
const AdminPage = lazy(pageModules.admin);
const AdminReportsPage = lazy(pageModules['admin-reports']);
const ClubNightPage = lazy(pageModules['club-night']);
const MyDetailsPage = lazy(pageModules['my-details']);
const CheckoutPage = lazy(pageModules.checkout);
const OrderLookupPage = lazy(pageModules['order-lookup']);
const PaymentSuccessPage = lazy(pageModules['payment-success']);
const PaymentIssuePage = lazy(pageModules['payment-issue']);
const SubscriptionContinuationPage = lazy(pageModules.subscription);

const newId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// Club-year items carry which club year they are for; a choice no longer on sale falls back to the default.
const withClubYear = (product, choice) => {
  const resolved = resolveClubYearChoice(product, choice) || defaultClubYearChoice(product);
  const { clubYearChoice: _previous, ...rest } = product;
  return resolved ? { ...rest, clubYearChoice: resolved } : rest;
};
const draftLine = (product, line) => isBundle(product) || Array.isArray(line.bundleItems)
  ? { ...product, ...basketItem(line), category: 'BUNDLES' }
  : { ...withClubYear(normaliseProduct(product), line.clubYearChoice), lineId: line.lineId, ...(line.size ? { size: line.size } : {}) };
const groupKey = (line) => JSON.stringify([line.id, line.size, line.clubYearChoice, line.bundleSizes, line.bundleGift, line.giftCode]);
const groupLines = (lines) => {
  const groups = new Map();
  for (const line of lines) {
    const key = groupKey(line);
    if (groups.has(key)) groups.get(key).lines.push(line);
    else groups.set(key, { key, item: line, lines: [line] });
  }
  return [...groups.values()];
};
// A subscription carries on, so its choice is only when it starts.
const choiceLabel = (choice, item) => {
  const year = clubYearOf(new Date());
  if (clubYearKind(item) === 'monthly') {
    return choice === 'next' ? `Start on ${clubYearDates(year).end.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' })}` : 'Start now';
  }
  return choice === 'this' ? `This club year (${clubYearLabel(year)})`
    : choice === 'next' ? `Next club year (${clubYearLabel(year + 1)})`
    : `Both (${clubYearLabel(year)} and ${clubYearLabel(year + 1)})`;
};

// An invitation link's hash (`#replace=…&item=…&billing=annual`); some mail and chat apps send `&` as `&amp;`.
const invitationParams = () => window.location.pathname === '/membership'
  ? new URLSearchParams(window.location.hash.slice(1).replace(/&amp;/g, '&')) : null;
const LINK_BASKET_KEY = 'fcc-link-basket';
const TITLE_KINDS = { replace: 'replacement', renew: 'renewal', retry: 'payment', restart: 'monthly payments' };

const BASKET_LINKS = [
  { param: 'renew', path: (token) => `/api/renewals/${token}`, failure: 'Could not load your renewal. Add your membership to the basket instead.' },
  { param: 'retry', path: (key) => `/api/orders/${key}/retry`, resumes: 'retryOf', failure: 'Could not load your order. Add what you need to the basket instead.' },
  { param: 'restart', path: (key) => `/api/subscriptions/${key}/restart`, resumes: 'restartOf', failure: 'Could not load your monthly payments. Add what you need to the basket instead.' }
];

// Why the shop shows nothing and buying is paused; products only appear once this visit has loaded them from the database.
const SHOP_NOTICES = {
  loading: 'Loading what is on sale…',
  offline: 'You are offline. Reconnect to see what is on sale and to buy.',
  unavailable: 'Prices and availability could not be checked, so buying is paused.'
};

export default function App() {
  const [initialDraft] = useState(() => { loadCachedConsentWording(); return draftForCurrentWording(loadDraft()); });
  const [replacementToken, setReplacementToken] = useState(() => {
    const fromInvitation = invitationParams()?.get('replace');
    const token = fromInvitation || window.sessionStorage.getItem('fcc-subscription-replacement');
    return /^[0-9a-f]{64}\.[0-9a-f]{64}$/.test(token || '') ? token : '';
  });
  // A yearly subscription is replaced by a yearly one: its invitation link says `billing=annual`.
  const [replacementYearly] = useState(() => {
    const invitation = invitationParams();
    return invitation?.get('replace') ? invitation.get('billing') === 'annual'
      : window.sessionStorage.getItem('fcc-subscription-replacement-billing') === 'annual';
  });
  // An invitation link opens the link basket, with the website product it names (`item=gold-sub`) already added.
  const [replacementLinkItem, setReplacementLinkItem] = useState(() => {
    const invitation = invitationParams();
    if (!/^[0-9a-f]{64}\.[0-9a-f]{64}$/.test(invitation?.get('replace') || '')) return null;
    const item = invitation.get('item') || '';
    return /^[A-Za-z0-9_-]{1,80}$/.test(item) ? item : '';
  });
  useEffect(() => {
    if (replacementToken) {
      window.sessionStorage.setItem('fcc-subscription-replacement', replacementToken);
      window.sessionStorage.setItem('fcc-subscription-replacement-billing', replacementYearly ? 'annual' : 'monthly');
    } else {
      window.sessionStorage.removeItem('fcc-subscription-replacement');
      window.sessionStorage.removeItem('fcc-subscription-replacement-billing');
    }
  }, [replacementToken, replacementYearly]);
  // The lines an emailed link put in the basket (`kind` is replace, renew, retry or restart). They are fixed, shown only in
  // the full-screen link basket, and checkout starts from there; the normal basket holds everything else.
  const [linkBasket, setLinkBasket] = useState(() => {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(LINK_BASKET_KEY) || 'null');
      return saved && Object.hasOwn(TITLE_KINDS, saved.kind) && Array.isArray(saved.lineIds) ? saved : null;
    } catch { return null; }
  });
  const [linkBasketOpen, setLinkBasketOpen] = useState(() => Boolean(linkBasket));
  useEffect(() => {
    if (linkBasket) window.sessionStorage.setItem(LINK_BASKET_KEY, JSON.stringify(linkBasket));
    else window.sessionStorage.removeItem(LINK_BASKET_KEY);
  }, [linkBasket]);
  const linkLineIds = useMemo(() => new Set(linkBasket?.lineIds || []), [linkBasket]);
  const { currentPage, setCurrentPage, onLinkClick, navigateTo } = useSiteRoute();
  const [isCartOpen, setIsCartOpen] = useState(false);
  const { products, availability, catalogueLive, refreshAvailability, shopState, refresh: catalogueRefresh } = usePublicCatalogue(currentPage, isCartOpen);
  const purchasable = shopState === 'live';
  const [pageContent, setPageContent] = useState({});
  const [restoredCart] = useState(() => restoreDraftLines(initialDraft?.cart, products, draftLine));
  const [cart, setCart] = useState(restoredCart.lines);
  const [waitingForDraft, setWaitingForDraft] = useState(() => !restoredCart.complete && Boolean(initialDraft?.cart?.some((line) => line?.id)));
  const waitingDraft = useRef(waitingForDraft ? initialDraft.cart.filter((line) => line?.id) : null);
  const { checkoutLines, bundleDetails, bundleError } = useMemo(() => {
    const checkoutLines = [];
    const bundleDetails = new Map();
    let bundleError = '';
    for (const line of cart) {
      if (!isBundle(line)) { checkoutLines.push(line); continue; }
      try {
        const product = line.giftCode ? line.giftBundle : products.find((candidate) => candidate.id === line.id && isBundle(candidate));
        if (!product || product.active === false) throw new Error(`${line.name || 'This bundle'} is no longer on sale.`);
        if (line.bundleGift) {
          const selected = [bundleGiftLine(product, products, line)];
          bundleDetails.set(line.lineId, { selected, years: [] });
          checkoutLines.push(...selected);
          continue;
        }
        const parts = bundleProducts(product, products, line);
        const years = bundleYearChoices(parts).filter((year) => product.bundleRecurring !== false || product.bundleTerm !== 'monthly' || year === 'this');
        const selected = line.giftCode ? redeemedBundleLines(product, products, line) : bundleLines(product, parts, line);
        bundleDetails.set(line.lineId, { selected, years });
        checkoutLines.push(...selected);
        const unavailable = selected.find((part) => (part.category === 'MERCHANDISE' && !Object.hasOwn(productLimits(part) || {}, part.size))
          || (part.category === 'EVENTS' && eventShopState(part) !== 'open'));
        if (unavailable) throw new Error(`${itemLabel(unavailable)} in ${product.name} is no longer available. Remove the bundle to continue.`);
      } catch (error) {
        bundleError ||= error.message;
      }
    }
    if (checkoutLines.length > MAX_CHECKOUT_ITEMS && cart.some(isBundle)) {
      bundleError ||= `A basket can contain up to ${MAX_CHECKOUT_ITEMS} items, including the items in any bundles.`;
    }
    return { checkoutLines, bundleDetails, bundleError };
  }, [cart, products]);
  // Saved lines the cached catalogue lacks (such as a new event) wait for the live catalogue rather than being dropped,
  // and until then the attendees and draft are left as they are.
  useEffect(() => {
    if (!isCartOpen && !linkBasketOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [isCartOpen, linkBasketOpen]);
  const [isAnnual, setIsAnnual] = useState(() => replacementToken ? replacementYearly : initialDraft?.isAnnual ?? true);
  const [membershipAutoRenew, setMembershipAutoRenew] = useState(true);
  // Monthly billing is only offered when something in the basket allows it.
  const monthlyAvailable = cart.some((item) => item.allowMonthly);
  const annualBilling = isAnnual || !monthlyAvailable;
  const [activeCategory, setActiveCategory] = useState('ALL');

  const [codeInput, setCodeInput] = useState('');
  const [activePromo, setActivePromo] = useState(null);
  const [codeError, setCodeError] = useState('');
  const [codeBusy, setCodeBusy] = useState(false);
  const enteredCode = codeInput.trim();
  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    if (!params.has('gift')) return;
    setCodeInput(params.get('gift'));
    setIsCartOpen(true);
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }, []);

  const [checkoutEmail, setCheckoutEmail] = useState(initialDraft?.email || '');
  const [checkoutError, setCheckoutError] = useState('');
  const [focusPersonId, setFocusPersonId] = useState(null);
  const pageBeforeCheckout = useRef('/membership');
  const [people, setPeople] = useState(initialDraft?.people || []);
  // Published wording can change while the page is open: anyone ticked for the old text must tick again.
  const consentWording = useConsentWording();
  const consentRefresh = useConsentWordingRefresh();
  const wordingKey = JSON.stringify(checkoutWording(consentWording));
  const shownWordingKey = useRef(wordingKey);
  useEffect(() => { refreshConsentWording(); }, []);
  useEffect(() => {
    if (shownWordingKey.current === wordingKey) return;
    shownWordingKey.current = wordingKey;
    setPeople((prev) => prev.map((person) => ({
      ...(person.returning ? invalidatePersonVerification(person) : person), prefill: null, disclaimerAccepted: false, photoConsent: false
    })));
  }, [wordingKey]);
  const [volunteerTiers, setVolunteerTiers] = useState([]);
  const [tripDiscounts, setTripDiscounts] = useState(null);
  const [checkoutErrors, setCheckoutErrors] = useState([]);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [replacementOfferState, setReplacementOfferState] = useState(null);
  const [replacementOfferRetry, setReplacementOfferRetry] = useState(0);
  const [replacementLineChoice, setReplacementLineChoice] = useState('');
  // The email the subscriber has ticked to use instead of the invitation's billing email.
  const [replacementNewEmail, setReplacementNewEmail] = useState('');
  const replacementEmail = checkoutEmail.trim().toLowerCase();
  const replacementConfirmNewEmail = Boolean(replacementEmail) && replacementNewEmail === replacementEmail;
  const replacementOffer = replacementOfferState?.email === replacementEmail && replacementOfferState?.token === replacementToken
    ? replacementOfferState.offer : null;
  const replacementCandidates = replacementOffer?.productId
    ? cart.filter((line) => line.id === replacementOffer.productId
      && people.filter((person) => person.lineIds.includes(line.lineId)).length === 1) : [];
  const replacementLineId = replacementCandidates.some((line) => line.lineId === replacementLineChoice)
    ? replacementLineChoice : replacementCandidates.find((line) => linkLineIds.has(line.lineId))?.lineId
      || (replacementCandidates.length === 1 ? replacementCandidates[0].lineId : '');
  useEffect(() => {
    if (!replacementToken || currentPage !== 'checkout' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replacementEmail)) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const response = await apiFetch(apiUrl('/api/subscription-replacement/offer'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: replacementToken, email: replacementEmail, confirmNewEmail: replacementConfirmNewEmail })
        });
        const result = await response.json();
        if (!response.ok) throw Object.assign(new Error(result.error || 'Could not check your replacement invitation.'), { code: result.code });
        if (active) setReplacementOfferState({ email: replacementEmail, token: replacementToken, offer: result });
      } catch (error) {
        if (active) setReplacementOfferState({ email: replacementEmail, token: replacementToken, error: error.message, newEmail: error.code === 'new-email' });
      }
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [replacementToken, replacementEmail, replacementConfirmNewEmail, currentPage, replacementOfferRetry]);
  // The failed order or stopped subscription this basket pays for again, from an emailed link.
  const [resumeLink, setResumeLink] = useState(initialDraft?.resumeLink || null);

  const [toast, setToast] = useState(null);
  const [analyticsSettingsOpen, setAnalyticsSettingsOpen] = useState(false);
  const showToast = (message) => {
    setToast(message);
    setTimeout(() => setToast(null), 2500);
  };

  useEffect(() => loadPublishedPageContent((content) => setPageContent((current) => ({ ...current, ...content })), (error) => {
    console.error('Page content unavailable:', error);
  }, currentPage), [currentPage]);

  // How many more of a product (and size) can be added; unlimited products return Infinity.
  const stockLeft = (product, size = '') => {
    const remaining = availability[product.id]?.remaining;
    if (!remaining) return Infinity;
    const inBasket = checkoutLines.filter((line) => line.id === product.id && (line.size || '') === size).length;
    return Math.max(0, (remaining[product.category === 'MERCHANDISE' ? size : 'all'] ?? 0) - inBasket);
  };

  const addToCart = (product, size = '', clubYearChoice = undefined, bundleSizes = {}, bundleGift = false) => {
    if (product.type === 'external') return;
    if (!purchasable) {
      showToast(SHOP_NOTICES[shopState]);
      return;
    }
    const label = itemLabel({ ...product, size });
    if (isBundle(product)) {
      try {
        const parts = bundleProducts(product, products);
        const line = { ...product, lineId: newId(), bundleItems: parts.map((part) => part.id), bundleSizes,
          clubYearChoice: clubYearChoice || bundleYearChoices(parts)[0], ...(bundleGift ? { bundleGift: true } : {}) };
        const selected = bundleGift ? [bundleGiftLine(product, products, line)] : bundleLines(product, parts, line);
        if (checkoutLines.length + selected.length > MAX_CHECKOUT_ITEMS) throw new Error(`A basket can contain up to ${MAX_CHECKOUT_ITEMS} items.`);
        const unavailable = selected.find((part) => stockLeft(part, part.size) <= 0
          || (part.category === 'MERCHANDISE' && !Object.hasOwn(productLimits(part) || {}, part.size))
          || (part.category === 'EVENTS' && eventShopState(part) !== 'open'));
        if (unavailable) throw new Error(`${itemLabel(unavailable)} is unavailable.`);
        setCart((prev) => [...prev, line]);
        showToast(`${label} added to basket`);
      } catch (error) {
        showToast(error.message);
      }
      return;
    }
    if (stockLeft(product, size) <= 0) {
      showToast(`${label} is sold out`);
      return;
    }
    setCart((prev) => [...prev, { ...withClubYear(product, clubYearChoice), lineId: newId(), ...(size ? { size } : {}) }]);
    showToast(`${label} added to basket`);
  };

  // Identical items are interchangeable, so reducing always takes the most recently added one and its form goes with it.
  const removeOneFromCart = (selection) => {
    setCart((prev) => {
      const matches = typeof selection === 'string'
        ? (line) => !linkLineIds.has(line.lineId) && groupKey(line) === selection
        : (line) => !linkLineIds.has(line.lineId) && line.id === selection.id
          && (line.size || '') === (selection.size || '')
          && (!selection.clubYearChoice || line.clubYearChoice === selection.clubYearChoice);
      const index = prev.map((line) => matches(line) ? 1 : 0).lastIndexOf(1);
      return index < 0 ? prev : prev.filter((_, position) => position !== index);
    });
  };

  // Refresh basket lines when the live catalogue loads; unavailable products and withdrawn sizes drop out.
  useEffect(() => {
    const waiting = waitingDraft.current;
    if (waiting && !catalogueLive) return;
    waitingDraft.current = null;
    setWaitingForDraft(false);
    setCart((prev) => (waiting ? [...waiting, ...prev.filter((line) => !waiting.some((saved) => saved.lineId === line.lineId))] : prev)
      .map((line) => {
        const product = line.giftCode ? line.giftBundle : products.find((candidate) => candidate.id === line.id);
        if (!product) return Array.isArray(line.bundleItems) ? draftLine(line, line) : null;
        if (product.category === 'MERCHANDISE' && !Array.isArray(line.bundleItems) && !Object.hasOwn(productLimits(product) || {}, line.size)) return null;
        return draftLine(product, line);
      })
      .filter(Boolean));
  }, [products, catalogueLive]);

  // Emailed links replace the basket and then leave the address bar: a renewal (?renew=TOKEN) with next year's items, a
  // retry of a bank payment that did not clear (?retry=KEY) and a restart of monthly payments Stripe stopped (?restart=KEY).
  // The link is applied once this visit's products have loaded, whichever arrives first.
  const [basketLink, setBasketLink] = useState(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const link = BASKET_LINKS.find(({ param }) => params.get(param));
    if (!link) return;
    const value = params.get(link.param);
    params.delete(link.param);
    window.history.replaceState(null, '', `${window.location.pathname}${params.size ? `?${params}` : ''}`);
    setCurrentPage((page) => (page === 'home' ? 'membership' : page));
    apiFetch(apiUrl(link.path(encodeURIComponent(value))), { cache: 'no-store' })
      .then(async (response) => ({ ok: response.ok, result: await response.json().catch(() => null) }))
      .then(({ ok, result }) => {
        if (!ok || !result) throw new Error(result?.error || link.failure);
        setBasketLink({ link, value, result });
      })
      .catch((error) => {
        setCheckoutError(error.message);
        setIsCartOpen(true);
      });
  }, [currentPage]);

  useEffect(() => {
    if (!basketLink || !catalogueLive) return;
    const { link, value, result } = basketLink;
    setBasketLink(null);
    const lines = result.items.map((item) => {
      const product = products.find((candidate) => candidate.id === item.id);
      return product || Array.isArray(item.bundleItems) ? draftLine(product || { name: 'Unavailable bundle' }, item) : null;
    }).filter(Boolean);
    waitingDraft.current = null;
    setWaitingForDraft(false);
    setCart(lines);
    setPeople(result.people.map((person) => applyConsentPrefill({ ...blankPerson(person.id), ...person, ...(person.returning ? { verifiedDob: person.dob,
      verifiedEmail: result.email.trim().toLowerCase(), verifiedName: normaliseName(`${person.firstName} ${person.lastName}`) } : {}) }, person.prefill)));
    setCheckoutEmail(result.email);
    setIsAnnual(result.billingMode !== 'monthly');
    setResumeLink(link.resumes ? { [link.resumes]: value } : null);
    if (result.discountCode) {
      setCodeInput(result.discountCode);
      void applyBasketCode(result.discountCode);
    }
    setCheckoutError('');
    setLinkBasket({ kind: link.param, lineIds: lines.map((line) => line.lineId),
      previous: Object.fromEntries(result.items.filter((item) => item.previousPrice).map((item) => [item.lineId, item.previousPrice])) });
    setLinkBasketOpen(true);
  }, [basketLink, catalogueLive, products]);

  // The token stays in sessionStorage, so the link leaves the address bar and a reload does not add the item again.
  useEffect(() => {
    if (replacementLinkItem === null || shopState === 'loading' || waitingForDraft) return;
    setReplacementLinkItem(null);
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    const product = products.find((candidate) => candidate.id === replacementLinkItem);
    const existing = cart.find((line) => line.id === product?.id);
    const lineId = existing?.lineId || newId();
    if (replacementLinkItem && !purchasable) showToast(SHOP_NOTICES[shopState]);
    else if (product && !existing) setCart((prev) => [...prev, { ...withClubYear(product), lineId }]);
    setLinkBasket({ kind: 'replace', lineIds: product && (purchasable || existing) ? [lineId] : [] });
    setIsAnnual(replacementYearly);
    setLinkBasketOpen(true);
  }, [replacementLinkItem, shopState, waitingForDraft, products, purchasable, replacementYearly, cart]);
  // Once its lines have gone (paid, or removed), a link basket closes.
  useEffect(() => {
    if (!linkBasket || waitingForDraft || linkBasket.kind === 'replace' || cart.some((line) => linkLineIds.has(line.lineId))) return;
    setLinkBasket(null);
    setLinkBasketOpen(false);
  }, [linkBasket, cart, linkLineIds, waitingForDraft]);

  // What a replacement link offers, from the link alone: the old subscription, its credit and what is due when.
  const [replacementDetails, setReplacementDetails] = useState(null);
  useEffect(() => {
    if (!replacementToken) return;
    let active = true;
    apiFetch(apiUrl('/api/subscription-replacement/details'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify({ token: replacementToken })
    }).then(async (response) => {
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw new Error(result?.error || 'Could not load your replacement offer.');
      if (active) setReplacementDetails({ token: replacementToken, details: result });
    }).catch((error) => { if (active) setReplacementDetails({ token: replacementToken, error: error.message }); });
    return () => { active = false; };
  }, [replacementToken]);
  const currentReplacement = replacementDetails?.token === replacementToken ? replacementDetails : null;

  useEffect(() => { if (!waitingForDraft && !bundleError) setPeople((prev) => assignLines(prev, checkoutLines, newId)); }, [checkoutLines, bundleError, waitingForDraft]);
  useEffect(() => { if (!cart.length && !waitingForDraft) setResumeLink(null); }, [cart.length, waitingForDraft]);
  // A checkout refusal (e.g. "needs a membership") describes the basket it was given, so it goes once the basket changes.
  const cartKey = JSON.stringify(cart.map(basketItem));
  const refusedCartKey = useRef(cartKey);
  useEffect(() => {
    if (refusedCartKey.current !== cartKey) setCheckoutError('');
  }, [cartKey]);

  // The draft lives in this tab's sessionStorage only, so a customer can return to add a membership.
  useEffect(() => {
    if (currentPage === 'payment-success') {
      if (new URLSearchParams(window.location.search).has('replacement')) setReplacementToken('');
      setLinkBasket(null);
      setLinkBasketOpen(false);
      waitingDraft.current = null;
      setWaitingForDraft(false);
      clearDraft();
      setCart([]);
      setPeople([]);
      setCheckoutEmail('');
      setResumeLink(null);
      setMembershipAutoRenew(true);
      return;
    }
    if (waitingForDraft) return;
    if (!cart.length && !people.length && !checkoutEmail) clearDraft();
    else saveDraft({ email: checkoutEmail, people, cart: cart.map(basketItem), isAnnual, resumeLink, wording: checkoutWording() });
  }, [currentPage, cart, people, checkoutEmail, isAnnual, resumeLink, waitingForDraft]);

  const handleStartCheckout = () => {
    if (bundleError) return;
    setCheckoutError('');
    setCheckoutErrors([]);
    setFocusPersonId(null);
    if (currentPage !== 'checkout') pageBeforeCheckout.current = window.location.pathname + window.location.search + window.location.hash;
    setIsCartOpen(false);
    setLinkBasketOpen(false);
    setCurrentPage('checkout');
  };

  // Hard refresh keeps tab storage, so this is the explicit way to wipe the typed details (the basket stays).
  const handleResetDetails = () => {
    if (!window.confirm('Clear all the details you have typed for this checkout?')) return;
    clearDraft();
    setCheckoutEmail('');
    setCheckoutErrors([]);
    setPeople(assignLines([], checkoutLines, newId));
  };

  const handleBackToBasket = () => {
    setCheckoutErrors([]);
    navigateTo(pageBeforeCheckout.current);
    if (linkBasket) setLinkBasketOpen(true);
    else setIsCartOpen(true);
  };

  const removeLinkBasket = () => {
    if (!window.confirm('Remove this from your basket? You can open the link from your email again later.')) return;
    setCart((prev) => prev.filter((line) => !linkLineIds.has(line.lineId)));
    if (linkBasket?.kind === 'replace') setReplacementToken('');
    if (linkBasket?.kind !== 'replace') setResumeLink(null);
    setLinkBasket(null);
    setLinkBasketOpen(false);
  };

  const handlePay = async (noticeVersions = {}) => {
    if (!navigator.onLine) {
      setCheckoutErrors(['You are offline. Reconnect before checking availability and making a payment.']);
      return;
    }
    if (!purchasable) {
      setCheckoutErrors([SHOP_NOTICES[shopState]]);
      return;
    }
    if (replacementToken && !replacementOffer) {
      setCheckoutErrors([replacementOfferState?.email === replacementEmail && replacementOfferState?.token === replacementToken
        ? replacementOfferState.error || 'Checking your replacement invitation. Please wait.'
        : 'Checking your replacement invitation. Please wait.']);
      return;
    }
    if (replacementOffer?.productId && !replacementLineId) {
      setCheckoutErrors(['Choose one person for the subscription in your replacement invitation.']);
      return;
    }
    const errors = [
      ...(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(checkoutEmail.trim()) ? [] : ['Enter a valid email address to receive your receipt.']),
      ...(bundleError ? [bundleError] : validateCheckout({ lines: checkoutLines, people }))
    ];
    if (errors.length) {
      setCheckoutErrors(errors);
      return;
    }
    setCheckoutErrors([]);
    setCheckoutBusy(true);
    try {
      const response = await apiFetch(apiUrl('/api/checkout-session'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: checkoutEmail.trim(),
          items: cart.map(basketItem),
          people,
          discountCode: activePromo?.code || '',
          billingMode: annualBilling ? 'annual' : 'monthly',
          membershipAutoRenew,
          ...(resumeLink || {}),
          ...(replacementToken ? { replacementToken, replacementLineId, replacementConfirmNewEmail } : {}),
          noticeVersions,
          wording: checkoutWording()
        })
      });
      const order = await response.json();
      if (!response.ok) {
        if (order.code === 'wording_changed') refreshConsentWording();
        if (['membership_required', 'renews_via_justgo', 'membership_active', 'renewal_unconfirmed', 'sold_out', 'club_year_unavailable', 'bundle_unavailable', 'already_held', 'payment_processing', 'already_paid'].includes(order.code)) {
          refusedCartKey.current = cartKey;
          setCheckoutError(order.error);
          if (order.code === 'sold_out') refreshAvailability();
          handleBackToBasket();
        } else {
          setFocusPersonId(order.personIds?.[0] || null);
          setCheckoutErrors(order.details || [order.error || 'Could not start payment.']);
        }
        return;
      }
      window.location.href = order.checkoutUrl;
    } catch (error) {
      setCheckoutErrors([error.message]);
    } finally {
      setCheckoutBusy(false);
    }
  };

  const redeemGift = async (code) => {
    if (cart.some((line) => line.giftCode === code)) throw new Error('This gift is already in your basket.');
    const response = await apiFetch(apiUrl('/api/bundle-gifts/offer'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not check your gift.');
    const product = result.bundle;
    const parts = bundleProducts(product, products);
    if (checkoutLines.length + parts.length > MAX_CHECKOUT_ITEMS) throw new Error(`A basket can contain up to ${MAX_CHECKOUT_ITEMS} items.`);
    const sizes = Object.fromEntries(parts.filter((part) => part.category === 'MERCHANDISE').map((part) =>
      [part.id, Object.keys(productLimits(part) || {}).find((size) => stockLeft(part, size) > 0) || '']));
    setCart((previous) => [...previous, { ...product, lineId: newId(), giftCode: code, giftBundle: product,
      bundleSizes: sizes, clubYearChoice: bundleYearChoices(parts)[0] }]);
  };

  const applyBasketCode = async (value) => {
    const code = value.trim().toUpperCase();
    const gift = bundleGiftCode(code);
    setCodeBusy(true);
    setCodeError('');
    try {
      if (gift) {
        await redeemGift(gift);
        setCodeInput('');
        return;
      }
      const validation = await validateDiscountCode(code);
      if (!validation.valid) throw new Error(validation.message || 'Invalid discount code.');
      setActivePromo({
        label: validation.label,
        type: validation.type,
        discountValue: validation.discountValue,
        allowsAnnualStacking: validation.allowsAnnualStacking === true,
        productIds: validation.productIds || [],
        categories: validation.categories || [],
        code
      });
    } catch (error) {
      if (!gift) setActivePromo(null);
      setCodeError(error.message);
    } finally {
      setCodeBusy(false);
    }
  };

  // A line for both club years is priced as this year's line plus next year's.
  useEffect(() => {
    apiFetch(apiUrl('/api/volunteer-benefits')).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not load volunteer pricing.');
      setVolunteerTiers(result.tiers);
    }).catch((error) => setCheckoutError(error.message));
    apiFetch(apiUrl('/api/trip-discounts')).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not load trip discounts.');
      setTripDiscounts(result.rules);
    }).catch((error) => setCheckoutError(error.message));
  }, []);
  const calculations = useMemo(() => {
    const expanded = withMembershipAutoRenew(expandClubYearLines(checkoutLines), expandPeopleLines(people, checkoutLines), membershipAutoRenew);
    const holders = expandPeopleLines(people, checkoutLines).map((person) => ({ ...person, membershipId: person.id }));
    const records = new Map(people.filter((person) => person.volunteerPreview
      && ['firstName', 'lastName', 'dob'].every((key) => person[key] === person.volunteerPreview[key]))
      .map((person) => [person.id, person.volunteerPreview]));
    // Trip discounts as the server applies them, from this basket and what verified members already hold this club year.
    const year = clubYearOf(new Date());
    const held = new Map(people.filter((person) => person.returning && person.tripHeld?.length && returningVerificationMatches(person, checkoutEmail))
      .map((person) => [person.id, person.tripHeld.map((productId) => ({ productId, clubYear: year }))]));
    let pricedLines = applyVolunteerBenefits(expanded, holders, records, volunteerTiers);
    // Before the email is checked, the link basket shows the invitation's volunteer rate on the line the link added.
    const linked = currentReplacement?.details;
    const offer = replacementOffer || (linked?.hours ? { productId: linked.productIds[0], hours: linked.hours, year: linked.year } : null);
    const offerLineId = replacementOffer ? replacementLineId : linkBasket?.kind === 'replace' ? linkBasket.lineIds[0] : '';
    if (offer?.hours && offerLineId) {
      const offered = applyReplacementVolunteerPrice(pricedLines, holders, volunteerTiers, offer, offerLineId);
      if (offered.lines) pricedLines = offered.lines;
    }
    return calculateCart(applyTripDiscounts(pricedLines, holders, held, new Date(), tripDiscounts || []),
      annualBilling, activePromo);
  }, [checkoutLines, annualBilling, activePromo, people, volunteerTiers, tripDiscounts, checkoutEmail, membershipAutoRenew, replacementOffer, replacementLineId, currentReplacement, linkBasket]);

  const shopCart = useMemo(() => cart.filter((line) => !linkLineIds.has(line.lineId)), [cart, linkLineIds]);
  const cartGroups = useMemo(() => groupLines(shopCart), [shopCart]);

  const removeAllFromCart = (key) => setCart((prev) => prev.filter((line) => linkLineIds.has(line.lineId) || groupKey(line) !== key));
  const setGroupClubYear = (key, choice) => setCart((prev) => prev.map((line) => groupKey(line) === key ? { ...line, clubYearChoice: choice } : line));
  const clearCart = () => {
    if (window.confirm('Remove everything from your basket?')) setCart((prev) => prev.filter((line) => linkLineIds.has(line.lineId)));
  };

  const getPricedItemDetails = (item) => {
    if (item.bundleGift) {
      const priced = calculations.items.find((part) => part.lineId === item.lineId);
      return { displayPrice: priced?.displayPrice || 0, label: 'Gift code; valid for 12 months; no recurring payments' };
    }
    if (isBundle(item)) {
      const parts = calculations.items.filter((part) => part.bundle?.lineId === item.lineId);
      return { displayPrice: parts.reduce((sum, part) => sum + part.displayPrice, 0), label: `${bundleTermLabel(item.bundleTerm)}${item.giftCode ? ' - gift redemption, no renewal' : item.bundleRecurring === false ? ' - no renewal' : ''}` };
    }
    const parts = calculations.items.filter((pricedItem) => pricedItem.sourceLineId === item.lineId);
    const priced = parts.length ? parts : calculateCart(expandClubYearLines([item]), annualBilling).items;
    return { displayPrice: priced.reduce((sum, part) => sum + part.displayPrice, 0),
      label: priced.map((part) => part.membershipAutoRenew ? 'Recurring 1st March annually' : part.label).join(' + ') };
  };

  const getItemDisplayPrice = (item) => {
    return getPricedItemDetails(item).displayPrice.toFixed(2);
  };

  const getItemBillingLabel = (item) =>
    getPricedItemDetails(item).label;

  const linkView = (() => {
    if (!linkBasket) return null;
    const replaceLineId = linkBasket.kind === 'replace' ? linkBasket.lineIds[0] : '';
    const replacedPriced = calculations.items.find((part) => part.sourceLineId === replaceLineId && cart.some((line) => line.lineId === replaceLineId));
    const summary = replaceLineId ? replacementSummary(currentReplacement?.details, replacedPriced) : null;
    const groups = groupLines(cart.filter((line) => linkLineIds.has(line.lineId))).map(({ key, item, lines }) => {
      const pence = lines.reduce((sum, line) => sum + Math.round(Number(getItemDisplayPrice(line)) * 100), 0);
      const replaced = summary && lines.some((line) => line.lineId === replaceLineId);
      const parts = calculations.items.filter((part) => (part.bundle?.lineId || part.sourceLineId) === item.lineId);
      const previous = replaced ? { paidPence: currentReplacement.details.credit.paidPence, interval: currentReplacement.details.interval }
        : linkBasket.previous?.[item.lineId];
      return { key, title: itemLabel(item), count: lines.length, label: replaced && summary.label ? summary.label : getItemBillingLabel(item),
        priceText: priceChangeText(linkBasket.kind, previous, pricedLinePrice(parts)),
        price: `£${((replaced ? pence - summary.normalPence + summary.nowPence : pence) / 100).toFixed(2)}` };
    });
    const details = currentReplacement?.details;
    return {
      groups,
      replacement: summary ? { hours: details.hours, year: details.year, lines: summary.lines } : null,
      replacementError: currentReplacement?.error || (details && !details.credit ? 'There is no payment on your current subscription to show.'
        : details && !replacedPriced ? 'Your new subscription is not on sale right now. Please contact the club.' : ''),
      creditPence: summary ? summary.normalPence - summary.nowPence : 0,
      dueNowPence: Math.round(calculations.year1Total * 100) - (summary ? summary.normalPence - summary.nowPence : 0),
      schedule: calculations.recurringSchedule.map((payment) => `Then ${recurringText(payment)} until you cancel`),
      otherItems: { count: shopCart.length, total: shopCart.reduce((sum, line) => sum + Number(getItemDisplayPrice(line)), 0) },
      canContinue: purchasable && !codeBusy && !bundleError && cart.length > 0 && (linkBasket.kind !== 'replace' || Boolean(details && replacedPriced))
    };
  })();

  // The replacement line as checkout shows it: what it costs today after credit, and its points, once the offer is checked.
  const checkoutReplacement = (() => {
    if (!replacementOffer || !replacementLineId) return null;
    const summary = replacementSummary(currentReplacement?.details, calculations.items.find((part) => part.sourceLineId === replacementLineId));
    return summary && { lineId: replacementLineId, ...summary };
  })();

  const renderPage = () => {
    if (currentPage === 'order-lookup') return <OrderLookupPage />;
    if (currentPage === 'payment-success') return <PaymentSuccessPage />;
    if (currentPage === 'payment-issue') return <PaymentIssuePage />;
    if (currentPage === 'subscription') return <SubscriptionContinuationPage />;
    if (currentPage === 'access-project-thank-you') return <AccessProjectThanksPage />;
    if (currentPage === 'checkout') {
      return cart.length ? (
        <CheckoutPage
          lines={checkoutLines}
          people={people}
          onPeopleChange={setPeople}
          email={checkoutEmail}
          onEmailChange={setCheckoutEmail}
          serverErrors={bundleError ? [bundleError, ...checkoutErrors] : checkoutErrors}
          focusPersonId={focusPersonId}
          busy={checkoutBusy}
          total={calculations.total - (checkoutReplacement ? (checkoutReplacement.normalPence - checkoutReplacement.nowPence) / 100 : 0)}
          pricedItems={calculations.items}
          membershipAutoRenew={membershipAutoRenew}
          onMembershipAutoRenewChange={setMembershipAutoRenew}
          tripDiscounts={tripDiscounts || []}
          onBack={handleBackToBasket}
          onReset={handleResetDetails}
          onPay={handlePay}
          makeId={newId}
          replacementToken={replacementToken}
          replacementOffer={replacementOffer}
          replacementOfferError={replacementOfferState?.email === replacementEmail && replacementOfferState?.token === replacementToken ? replacementOfferState.error : ''}
          replacementNeedsNewEmail={replacementOfferState?.email === replacementEmail && replacementOfferState?.token === replacementToken && replacementOfferState.newEmail === true}
          onReplacementConfirmNewEmail={() => setReplacementNewEmail(replacementEmail)}
          replacementCandidates={replacementCandidates}
          replacementLineId={replacementLineId}
          replacement={checkoutReplacement}
          onReplacementLineChange={setReplacementLineChoice}
          onReplacementOfferRetry={() => setReplacementOfferRetry((value) => value + 1)}
        />
      ) : (
        <div className="SectionHero">
          <h1 className="page_heading_bold_1">Your basket</h1>
          <p className="text_container">Your basket is empty.</p>
          <button className="PrimaryActionButtonCompact" onClick={() => setCurrentPage('membership')}>Go to the shop</button>
        </div>
      );
    }

    switch (currentPage) {
      case 'home':
        return <HomePage onNavigate={setCurrentPage} />;
      case 'membership':
        return (
          <MembershipPage
            activeCategory={activeCategory}
            setActiveCategory={setActiveCategory}
            cart={shopCart}
            availability={availability}
            stockLeft={stockLeft}
            addToCart={addToCart}
            removeOneFromCart={removeOneFromCart}
            getItemDisplayPrice={getItemDisplayPrice}
            products={purchasable ? products : []}
            shopNotice={purchasable ? '' : SHOP_NOTICES[shopState]}
            onRetryShop={shopState === 'unavailable' && !catalogueRefresh.refreshing ? () => void refreshAvailability() : null}
            onNavigate={setCurrentPage}
            tripDiscounts={tripDiscounts || []}
          />
        );
      case 'admin':
        return <AdminPage products={products} onNavigate={setCurrentPage} tripDiscounts={tripDiscounts} />;
      case 'admin-reports':
        return <AdminReportsPage onNavigate={setCurrentPage} products={products} />;
      case 'beginners':
        return <BeginnersPage onNavigate={setCurrentPage} products={products} />;
      case 'disciplines':
        return <DisciplinesPage />;
      case 'volunteering':
        return <VolunteeringPage products={products} />;
      case 'club-night':
        return <ClubNightPage />;
      case 'my-details':
        return <MyDetailsPage />;
      case 'about':
        return <AboutPage />;
      case 'contact-us':
        return <ContactUsPage />;
      case 'safeguarding':
        return <SafeguardingPage />;
      case 'notices':
        return <NoticesPage />;
      case 'access-project':
        return <AccessProjectPage />;
      case 'access-project-donate':
        return <AccessProjectDonatePage />;
      case 'everything-else':
        return <EverythingElsePage />;
      default:
        return <NotFoundPage />;
    }
  };

  return (
    <PageContentProvider value={pageContent} enableAdminAuth={currentPage === 'admin' || currentPage === 'admin-reports'}>
    <div className="SiteShell" onClick={onLinkClick}>
      <a className="SkipLink" href="#main-content">Skip to content</a>
      <SiteNavigation
        currentPage={currentPage}
        setCurrentPage={setCurrentPage}
        cartCount={cart.length}
        onCartOpen={currentPage === 'checkout' ? handleBackToBasket : () => setIsCartOpen(true)}
      />

      <main className="SiteMain" id="main-content" tabIndex={-1}>
        <OfflineStatus currentPage={currentPage} />
        {catalogueRefresh.error && <p className="OfflineStatus" role="status">
          {catalogueRefresh.error}{' '}
          <button type="button" className="EditorCommand" disabled={catalogueRefresh.refreshing} onClick={refreshAvailability}>Retry availability</button>
        </p>}
        {consentRefresh.error && <p className="OfflineStatus" role="status">
          {consentRefresh.error}{' '}
          <button type="button" className="EditorCommand" disabled={consentRefresh.refreshing} onClick={refreshConsentWording}>Retry consent wording</button>
        </p>}
        <PageLoadBoundary key={currentPage}>
          <Suspense fallback={<div className="SectionContent" role="status">Loading page…</div>}>
            {renderPage()}
          </Suspense>
        </PageLoadBoundary>
      </main>

      <footer className="FooterBar">
        <div className="FooterInner">
          <div className="FooterBrand">
            <img src={fccCrest} alt="" className="FooterCrest" />
            <div>
            <p className="FooterCopyright">© {new Date().getFullYear()} Forth Canoe Club. All Rights Reserved.</p>
            <p className="FooterMeta">Forth Canoe Club is a Registered Scottish Charity (SC050275)</p>
            <p className="FooterMeta SpaceT1">Harrison Park, Polwarth, Edinburgh EH11 1EQ</p>
            </div>
          </div>
          <div className="FooterLinks">
            <a href="https://www.oscr.org.uk/about-charities/search-the-register/charity-details?number=SC050275" target="_blank" rel="noreferrer" className="FooterLink">Charity Register</a>
            <a href="/contact-us" className="FooterLink">Contact</a>
            <a href="/safeguarding" className="FooterLink">Safeguarding</a>
            <a href="/notices" className="FooterLink">Notices</a>
            <button type="button" className="FooterLink FooterLinkButton" onClick={() => setAnalyticsSettingsOpen(true)}>Analytics Settings</button>
            <a href="/check-ins" onClick={(event) => {
              if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              setCurrentPage('club-night');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }} className="FooterLink">Check-ins</a>
            <a href="/admin" onClick={(event) => {
              if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              setCurrentPage('admin');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }} className="FooterLink">Admin</a>
          </div>
        </div>
      </footer>
      <AnalyticsConsentBanner open={analyticsSettingsOpen} onClose={() => setAnalyticsSettingsOpen(false)} />

      {isCartOpen && (
        <div className="CartOverlay">
          <div className="CartBackdrop" onClick={() => setIsCartOpen(false)} />
          <div className="CartPanel" role="dialog" aria-modal="true" aria-labelledby="basket-title" style={{ animation: 'slideInFromRight 500ms ease-out' }}>
            <div className="CartHeader">
              <h2 className="CartTitle" id="basket-title">Your Basket</h2>
              <button onClick={() => setIsCartOpen(false)} className="CartCloseButton" aria-label="Close basket">
                <X className="IconXl" />
              </button>
            </div>

            <div className="CartControls">
              {linkBasket && <p className="CartItemMeta">Billing follows your {TITLE_KINDS[linkBasket.kind]} link: {annualBilling ? 'yearly' : 'monthly'}.</p>}
              {monthlyAvailable && !linkBasket && <div className="BillingToggle">
                <button
                  onClick={() => setIsAnnual(false)}
                  className={`BillingToggleButton ${!isAnnual ? 'BillingToggleButtonActive' : 'BillingToggleButtonIdle'}`}
                >
                  Monthly
                </button>
                <button
                  onClick={() => setIsAnnual(true)}
                  className={`BillingToggleButton ${isAnnual ? 'BillingToggleButtonActive' : 'BillingToggleButtonIdle'}`}
                >
                  Club Year / Annual
                </button>
              </div>}

              {shopCart.length > 0 && (
                <button type="button" onClick={clearCart} className="CartClearButton">Clear basket</button>
              )}
            </div>

            <div className="CartBody" tabIndex={0} role="region" aria-label="Basket items">
              <div className="CartItemList">
                {cartGroups.length === 0 ? (
                  <div className="CartEmptyState">
                    <ShoppingBag />
                    <p className="CartEmptyText">Basket is empty</p>
                    {checkoutError && <p className="StatusText StatusTextError" role="alert">{checkoutError}</p>}
                  </div>
                ) : (
                  cartGroups.map(({ key, item, lines }) => (
                    <div key={key} className="CartItemCard">
                      <div className="CartItemRow">
                        <div>
                          <h4 className="CartItemTitle">{itemLabel(item)}</h4>
                          {isBundle(item) && <p className="CartItemMeta">{bundleDetails.get(item.lineId)?.selected.map(itemLabel).join(', ')}</p>}
                          {isBundle(item) && item.bundleGift && <p className="CartItemMeta">A gift code will be emailed after payment. Recipient chooses their term and sizes when redeeming; stock is not reserved now.</p>}
                          {item.giftCode && Object.entries(item.bundleSizes || {}).map(([id, size]) => <label key={id} className="FormLabel">
                            {products.find((product) => product.id === id)?.name} size
                            <select className="FormInput" value={size} onChange={(event) => setCart((previous) => previous.map((line) =>
                              line.lineId === item.lineId ? { ...line, bundleSizes: { ...line.bundleSizes, [id]: event.target.value } } : line))}>
                              <option value="">Choose size</option>
                              {Object.keys(productLimits(products.find((product) => product.id === id)) || {}).map((option) => <option key={option}>{option}</option>)}
                            </select>
                          </label>)}
                          {item.eventSchedule && <p className="text_container text_container_note">{eventScheduleLabel(item.eventSchedule)}</p>}
                          {!item.bundleGift && (bundleDetails.get(item.lineId)?.years || clubYearChoices(item)).length > 1 && (
                            <select value={item.clubYearChoice || bundleDetails.get(item.lineId)?.years[0]} onChange={(event) => setGroupClubYear(key, event.target.value)}
                              className="FormInput CartClubYear" aria-label={`Club year for ${itemLabel(item)}`}>
                              {(bundleDetails.get(item.lineId)?.years || clubYearChoices(item)).map((choice) => <option key={choice} value={choice}>{choiceLabel(choice, item)}</option>)}
                            </select>
                          )}
                          <span className="CartItemMeta">
                            {getItemBillingLabel(item)}
                          </span>
                        </div>
                        <div className="CartItemActions">
                          <span className="CartItemPrice">£{lines.reduce((sum, line) => sum + Number(getItemDisplayPrice(line)), 0).toFixed(2)}</span>
                          <button
                            onClick={() => removeOneFromCart(key)}
                            className="CartRemoveButton"
                            aria-label={`Remove one ${itemLabel(item)}`}
                            title="Remove one"
                          >
                            <Minus className="IconMd" />
                          </button>
                          <span className="CartItemQuantity" aria-label={`${lines.length} in basket`}>{lines.length}</span>
                          <button
                            onClick={() => addToCart(item, item.size || '', item.clubYearChoice, item.bundleSizes, item.bundleGift)}
                            className="CartRemoveButton"
                            disabled={Boolean(item.giftCode) || !purchasable || (isBundle(item)
                              ? !bundleDetails.get(item.lineId) || bundleDetails.get(item.lineId).selected.some((part) => stockLeft(part, part.size) <= 0)
                              : stockLeft(item, item.size || '') <= 0)}
                            aria-label={`Add another ${itemLabel(item)}`}
                            title="Add another"
                          >
                            <Plus className="IconMd" />
                          </button>
                          <button
                            onClick={() => removeAllFromCart(key)}
                            className="CartRemoveButton"
                            aria-label={`Remove all ${itemLabel(item)} from basket`}
                            title="Remove all"
                          >
                            <Trash2 className="IconMd" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="CartSummary">
              <form className="PromoSection" onSubmit={(event) => { event.preventDefault(); void applyBasketCode(codeInput); }}>
                <div className="PromoInputRow">
                  <input
                    type="text"
                    value={codeInput}
                    onChange={(event) => { setCodeInput(event.target.value); setCodeError(''); }}
                    aria-label="Discount or bundle code"
                    placeholder="Discount or bundle code"
                    aria-invalid={Boolean(codeError)}
                    disabled={codeBusy}
                    className={`FormCodeInput ${codeError ? 'FormCodeInputError' : enteredCode.toUpperCase() === activePromo?.code ? 'FormCodeInputSuccess' : 'FormCodeInputIdle'}`}
                  />
                  <button type="submit" className="PrimaryActionButtonCompact" disabled={codeBusy || !purchasable || !enteredCode}>
                    {codeBusy ? 'Applying...' : 'Apply'}
                  </button>
                </div>
                {codeError && (
                  <p className="StatusText StatusTextError" role="alert">
                    <AlertCircle className="IconSm" /> {codeError}
                  </p>
                )}
                {activePromo && (
                  <p className="StatusText StatusTextSuccess" role="status">
                    <CheckCircle2 className="IconSm" /> Promo Applied: {activePromo.label}
                  </p>
                )}
              </form>

              {linkBasket && <>
                <div className="CartSummaryInner">
                  <div className="CartSummaryLine">Other items: £{(linkView?.otherItems.total || 0).toFixed(2)}</div>
                  {checkoutError && <p className="StatusText StatusTextError" role="alert">{checkoutError}</p>}
                </div>
                <button type="button" className="CheckoutButton" onClick={() => { setIsCartOpen(false); setLinkBasketOpen(true); }}>
                  Back to your {TITLE_KINDS[linkBasket.kind]}
                </button>
              </>}
              {cart.length > 0 && !linkBasket && <>
                <div className="CartSummaryInner">
                  <div className="CartBreakdown">
                    <div className="CartBreakdownLabel">{annualBilling ? 'Your Cost' : 'Cost Breakdown'}</div>
                    <div className="CartSummaryLine">
                      {annualBilling ? 'Total' : 'Due now'}: £{calculations.year1Total.toFixed(2)}
                    </div>
                    {calculations.recurringSchedule.map((payment) => (
                      <div key={`${payment.interval}-${payment.firstCharge.getTime()}`} className="CartSummaryLine">
                        Then {recurringText(payment)} until you cancel
                      </div>
                    ))}
                  </div>

                  {annualBilling && calculations.annualSaving > 0 && (
                    <div className="CartSummaryLine">
                      Annual Saving: -£{calculations.annualSaving.toFixed(2)}
                    </div>
                  )}
                  {calculations.bundleDiscountValue > 0 && <div className="CartSummaryLine">
                    Bundle discount: -£{calculations.bundleDiscountValue.toFixed(2)}
                  </div>}
                  {activePromo && calculations.promoDiscountValue > 0 && (
                    <div className="CartSummaryLine">
                      {activePromo.type !== 'multiplier'
                        ? `${activePromo.label} (${activePromo.code}): -£${calculations.promoDiscountValue.toFixed(2)}`
                        : `${activePromo.label} (${(activePromo.discountValue * 100).toFixed(0)}%): -£${calculations.promoDiscountValue.toFixed(2)}`}
                    </div>
                  )}
                  <div className="CartSummaryTotal">
                    Total £{calculations.total.toFixed(2)}
                  </div>
                  {checkoutError && <p className="StatusText StatusTextError" role="alert">{checkoutError}</p>}
                  {bundleError && bundleError !== checkoutError && <p className="StatusText StatusTextError" role="alert">{bundleError}</p>}
                  {!purchasable && <p className="StatusText" role="status">
                    {SHOP_NOTICES[shopState]}
                    {shopState === 'unavailable' && <>{' '}<button type="button" className="EditorCommand" disabled={catalogueRefresh.refreshing} onClick={() => void refreshAvailability()}>Try again</button></>}
                  </p>}
                </div>
                <button
                  onClick={handleStartCheckout}
                  className="CheckoutButton"
                  disabled={!purchasable || codeBusy || Boolean(bundleError)}
                >
                  <CreditCard className="IconMd" />
                  Checkout
                </button>
              </>}
            </div>
          </div>
        </div>
      )}

      {linkBasketOpen && linkView && currentPage !== 'checkout' && <LinkBasket kind={linkBasket.kind} {...linkView}
        error={checkoutError || bundleError || (!purchasable ? SHOP_NOTICES[shopState] : '')}
        onAddOther={() => { setLinkBasketOpen(false); navigateTo('/membership'); }}
        onEditOther={() => { setLinkBasketOpen(false); setIsCartOpen(true); }}
        onContinue={handleStartCheckout}
        onRemove={removeLinkBasket} />}

      {/* Toast notification */}
      {toast && (
        <div className="ToastWrapper">
          <div className="ToastInner">
            <ShoppingCart className="IconMd IconAccent" />
            <span className="ToastText">{toast}</span>
          </div>
        </div>
      )}
    </div>
    </PageContentProvider>
  );
}