import { bundleLines, bundleProducts } from './bundles.js';
import { calculateCart, expandClubYearLines } from './pricing.js';
import { clubYearDates, clubYearKind, clubYearOf } from './clubYear.js';

export const bundleGiftCode = (value) => typeof value === 'string' && /^FCC-GIFT-[A-F0-9]{32}$/.test(value.trim().toUpperCase())
  ? value.trim().toUpperCase() : '';

export function bundleGiftExpiry(now = new Date()) {
  const expiry = new Date(now);
  expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
  if (expiry.getUTCMonth() !== now.getUTCMonth()) expiry.setUTCDate(0);
  return expiry;
}

export function giftBundleSnapshot(bundle) {
  return { id: bundle.id, name: bundle.name, category: 'BUNDLES', type: 'bundle', pricingMode: 'fixed',
    description: bundle.description || '', basePrice: bundle.basePrice, bundleItems: [...bundle.bundleItems],
    bundleTerm: bundle.bundleTerm, bundleRecurring: false, bundleGiftEnabled: true };
}

/** A gift pays for the full term at today's catalogue price, not a part-year subscription or a stock reservation. */
export function bundleGiftLine(bundle, catalogue, selection, now = new Date()) {
  if (bundle.bundleGiftEnabled !== true) throw new Error(`${bundle.name} cannot be bought as a gift.`);
  const snapshot = giftBundleSnapshot(bundle);
  const products = bundleProducts(bundle, catalogue, selection);
  const quoteDate = clubYearDates(clubYearOf(now)).start;
  const priced = calculateCart(expandClubYearLines(bundleLines(snapshot, products,
    { ...selection, clubYearChoice: products.some(clubYearKind) ? 'this' : undefined }, quoteDate)), true, null, quoteDate);
  return { id: bundle.id, lineId: selection.lineId, name: `${bundle.name} gift`, category: 'VOUCHERS', type: 'voucher',
    pricingMode: 'fixed', basePrice: priced.total, bundleGift: snapshot };
}

export function redeemedBundleLines(bundle, catalogue, selection, now = new Date()) {
  const snapshot = giftBundleSnapshot(bundle);
  const products = bundleProducts(snapshot, catalogue, selection);
  return bundleLines(snapshot, products, selection, now).map((line) => ({ ...line, giftCode: selection.giftCode }));
}
