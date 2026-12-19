import { clubYearChoices, clubYearDates, clubYearKind, clubYearOf, nextFirst } from './clubYear.js';
import { isMerchandise, itemLabel } from './inventory.js';

export const MAX_CHECKOUT_ITEMS = 20;
export const BUNDLE_LINE_SEPARATOR = '~bundle';
export const isBundle = (product) => product?.category === 'BUNDLES';
export const bundleTermLabel = (term) => term === 'monthly' ? 'Monthly bundle' : 'Annual bundle';

export const canBundle = (product, term) => Boolean(product && !isBundle(product) && product.type !== 'external'
  && (term !== 'monthly' || (product.category !== 'MEMBERSHIP' && (product.pricingMode !== 'subscription' || product.allowMonthly))));

export function bundleProductIds(bundle) {
  const { bundleItems: ids, bundleTerm, basePrice } = bundle;
  if (!['annual', 'monthly'].includes(bundleTerm)) throw new Error('Choose an annual or monthly bundle.');
  for (const field of ['bundleRecurring', 'bundleGiftEnabled']) {
    if (bundle[field] !== undefined && typeof bundle[field] !== 'boolean') throw new Error('Choose valid bundle renewal and gifting options.');
  }
  if (!Number.isFinite(basePrice) || basePrice <= 0 || !Number.isSafeInteger(Math.round(basePrice * 100))) {
    throw new Error('Enter a positive bundle discount in pounds.');
  }
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > MAX_CHECKOUT_ITEMS || new Set(ids).size !== ids.length
    || ids.some((id) => typeof id !== 'string' || !id || id === bundle.id)) {
    throw new Error(`Choose 2 to ${MAX_CHECKOUT_ITEMS} different items for the bundle.`);
  }
  return ids;
}

export function bundleProducts(bundle, catalogue, selection) {
  const products = bundleProductIds(bundle).map((id) => catalogue.find((item) => item.id === id));
  if (products.some((item) => !canBundle(item, bundle.bundleTerm) || item.active === false
    || !Number.isFinite(item.basePrice) || item.basePrice < 0)) {
    throw new Error(`${bundle.name} contains an unavailable item or one that does not support its billing terms.`);
  }
  if (bundle.bundleTerm === 'monthly' && !products.some((item) => item.pricingMode === 'subscription')) {
    throw new Error('A monthly bundle needs at least one monthly subscription.');
  }
  if (bundle.bundleGiftEnabled && products.some((item) => ['EVENTS', 'VOUCHERS'].includes(item.category))) {
    throw new Error('Gift bundles cannot contain dated events or vouchers.');
  }
  if (selection && (selection.bundleTerm !== bundle.bundleTerm || !Array.isArray(selection.bundleItems)
    || (selection.bundleRecurring !== false) !== (bundle.bundleRecurring !== false)
    || selection.bundleItems.length !== products.length || products.some((item, index) => item.id !== selection.bundleItems[index]))) {
    throw new Error(`${bundle.name} has changed. Remove it and add it again to review the current offer.`);
  }
  return products;
}

export function bundleYearChoices(products, now = new Date()) {
  const yearly = products.filter(clubYearKind).map((item) => clubYearChoices(item, now));
  return yearly.length ? ['this', 'next'].filter((choice) => yearly.every((choices) => choices.includes(choice))) : [];
}

export function bundleLines(bundle, products, { lineId, clubYearChoice, bundleSizes }, now = new Date()) {
  const years = bundleYearChoices(products, now);
  const year = clubYearChoice || years[0];
  if (bundle.bundleRecurring === false && bundle.bundleTerm === 'monthly' && year !== 'this') {
    throw new Error('A non-recurring monthly bundle covers this calendar month only.');
  }
  if ((products.some(clubYearKind) && !years.includes(year)) || (year && !years.includes(year))) {
    throw new Error(`The selected club year is not available for ${bundle.name}. Remove it and add it again to choose a current offer.`);
  }
  const bundleInfo = { id: bundle.id, lineId, name: bundle.name, term: bundle.bundleTerm, recurring: bundle.bundleRecurring !== false };
  return products.map((product, index) => ({
    ...product, lineId: `${lineId}${BUNDLE_LINE_SEPARATOR}${index}`, bundle: bundleInfo, bundleDiscount: bundle.basePrice,
    ...(clubYearKind(product) ? { clubYearChoice: year } : {}),
    ...(isMerchandise(product) ? { size: typeof bundleSizes?.[product.id] === 'string' ? bundleSizes[product.id].trim().slice(0, 40) : '' } : {})
  }));
}

export function bundleAccessEnd(term, now = new Date(), year = clubYearOf(now)) {
  if (term !== 'monthly') return clubYearDates(year).end;
  return nextFirst(now);
}

/** Group for display only. Fulfilment, stock and refunds use the individual lines. */
export function groupBundleLines(items) {
  const groups = new Map();
  for (const item of items) {
    const key = item.bundle?.lineId || item.lineId;
    if (!groups.has(key)) groups.set(key, { key, bundle: item.bundle, items: [] });
    groups.get(key).items.push(item);
  }
  return [...groups.values()];
}

export function checkoutChargeLines(items) {
  return groupBundleLines(items).map(({ key, bundle, items: parts }) => ({
    lineId: key,
    name: bundle ? `${bundle.name} (${bundleTermLabel(bundle.term).toLowerCase()})`
      : parts[0].clubYear ? `${itemLabel(parts[0])} – ${parts[0].label}` : itemLabel(parts[0]),
    description: bundle ? parts.map(itemLabel).join(', ') : '',
    pricePence: parts.reduce((sum, item) => sum + item.pricePence, 0)
  }));
}

export function basketItem({ id, lineId, size, clubYearChoice, bundleItems, bundleTerm, bundleRecurring, bundleSizes, bundleGift, giftCode, giftBundle }) {
  return { id, lineId, ...(size ? { size } : {}), ...(clubYearChoice ? { clubYearChoice } : {}),
    ...(Array.isArray(bundleItems) ? { bundleItems, bundleTerm, bundleRecurring: bundleRecurring !== false, bundleSizes: bundleSizes || {} } : {}),
    ...(bundleGift ? { bundleGift: true } : {}), ...(giftCode ? { giftCode, giftBundle } : {}) };
}
