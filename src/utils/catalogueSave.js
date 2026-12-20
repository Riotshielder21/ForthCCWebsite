import { cleanRosterViewers } from './eventRoster.js';
import { isLockedProduct } from './tripDiscount.js';

const COPY_FIELDS = ['name', 'category', 'basePrice', 'description', 'type', 'pricingMode', 'allowMonthly',
  'seasonalAnnualPricing', 'hasAnnualDiscount', 'allowsAnnualStacking', 'membershipRule', 'voucherScope', 'imageUrl', 'imageSources', 'imagePlaceholder', 'capacity', 'variants',
  'eventSchedule', 'leaderName', 'leaderEmail', 'closeDate', 'bundleItems', 'bundleTerm', 'bundleRecurring', 'bundleGiftEnabled'];

export const copyCatalogueItem = (product, id, sortOrder, tripDiscounts) => {
  if (!product || product.category === 'MEMBERSHIP' || isLockedProduct(product.id, tripDiscounts)) {
    throw new Error('Memberships and protected products cannot be copied.');
  }
  const fields = Object.fromEntries(COPY_FIELDS.filter((field) => Object.hasOwn(product, field)).map((field) => [field, product[field]]));
  return { ...structuredClone(fields), id, name: `Copy of ${product.name}`, sortOrder };
};

/** Product data and private viewer access use separate stores; report a partial save explicitly. */
export const saveCatalogueItem = async (product, viewerText, { saveProduct, saveViewers }) => {
  const viewers = product.category === 'EVENTS'
    ? cleanRosterViewers(viewerText.split(/[\s,;]+/).filter(Boolean)) : null;
  await saveProduct(product);
  if (viewers !== null) {
    try {
      await saveViewers(product.id, viewers);
    } catch (error) {
      throw new Error(`Item details saved, but attendee-list viewers were not saved: ${error.message} Click Save all to retry.`);
    }
  }
  return viewers;
};
