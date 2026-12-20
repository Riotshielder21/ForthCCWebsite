import { CORE_PRODUCT_DEFAULTS } from '../../src/constants/coreProducts.js';

// Example products for tests and the local emulator.
export const PRODUCTS = [
  ...Object.entries(CORE_PRODUCT_DEFAULTS).map(([id, fields]) => ({ id, ...fields })),
  {
    id: 'vouchers',
    name: 'Course place voucher',
    category: 'VOUCHERS',
    basePrice: 60.00,
    description: 'Recieve a code and giftvoucher for a friend or family member to use against any of our courses. Valid for 1 year.',
    hasAnnualDiscount: false,
    allowsAnnualStacking: false,
    type: 'voucher',
    pricingMode: 'fixed',
    allowMonthly: false,
    active: true,
    sortOrder: 80
  }
].sort((a, b) => a.sortOrder - b.sortOrder);
