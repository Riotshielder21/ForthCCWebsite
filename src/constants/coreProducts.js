export const CORE_PRODUCT_DEFAULTS = {
  'boat-hire': {
    name: 'ANNUAL BOAT & KIT HIRE', category: 'SERVICES', basePrice: 85,
    description: 'Unlimited kit hire for the club year.', type: 'yearly-service', pricingMode: 'prorated',
    allowMonthly: false, active: true, sortOrder: 10
  },
  'membership-junior': {
    name: 'CLUB MEMBERSHIP — JUNIOR', category: 'MEMBERSHIP', basePrice: 12.50,
    description: 'For paddlers aged 8–17. Includes Paddle Scotland membership. Club year runs from 1 March.',
    type: 'annual-oneoff', membershipTier: 'junior', pricingMode: 'fixed', allowMonthly: false, active: true, sortOrder: 30
  },
  'membership-adult': {
    name: 'CLUB MEMBERSHIP — ADULT', category: 'MEMBERSHIP', basePrice: 25,
    description: 'Individual adult membership. Includes Paddle Scotland membership. Club year runs from 1 March.',
    type: 'annual-oneoff', membershipTier: 'adult', pricingMode: 'fixed', allowMonthly: false, active: true, sortOrder: 40
  },
  'membership-family': {
    name: 'CLUB MEMBERSHIP — FAMILY', category: 'MEMBERSHIP', basePrice: 50,
    description: 'Covers all members of a household. Includes Paddle Scotland membership. Club year runs from 1 March.',
    type: 'annual-oneoff', membershipTier: 'family', pricingMode: 'fixed', allowMonthly: false, active: true, sortOrder: 50
  },
  'blue-sub': {
    name: 'BLUE SUBSCRIPTION', category: 'SUBSCRIPTIONS', basePrice: 25,
    description: 'One (1) coached session per week. Covers Polo, Slalom, or Sprint, River Trips and more.',
    hasAnnualDiscount: true, type: 'subscription', pricingMode: 'subscription', allowMonthly: true, active: true, sortOrder: 60
  },
  'gold-sub': {
    name: 'GOLD SUBSCRIPTION', category: 'SUBSCRIPTIONS', basePrice: 30,
    description: 'Unlimited coached sessions. Ideal for competitive Sprint and Marathon paddlers, Canoe polo and more.',
    hasAnnualDiscount: true, type: 'subscription', pricingMode: 'subscription', allowMonthly: true, active: true, sortOrder: 70
  },
  keyhire: {
    name: 'Boathouse Access', category: 'SERVICES', basePrice: 40,
    description: 'Get access to the boathouse and facilities with our key hire. Pay annually only.',
    type: 'yearly-service', pricingMode: 'fixed', hasAnnualDiscount: false, allowsAnnualStacking: false,
    allowMonthly: false, active: true, sortOrder: 90
  }
};

export const CORE_PRODUCT_IDS = Object.keys(CORE_PRODUCT_DEFAULTS);
