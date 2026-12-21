import test from 'node:test';
import assert from 'node:assert/strict';
import { normaliseProduct, productTerms, productMembershipRule, resolveAllProducts, resolveCatalogue, validateEventSchedule, eventSessions, eventScheduleLabel, nextYearPriceFields, nextYearPriceInput } from './catalogue.js';
import { calculateCart, expandClubYearLines } from './pricing.js';
import { PRODUCTS } from '../../tests/fixtures/products.js';

test('only saved products are on sale: inactive records leave, sorted by sortOrder', () => {
  assert.deepEqual(resolveCatalogue([]), []);
  assert.deepEqual(resolveCatalogue([{ id: 'starter', name: 'Edited', sortOrder: 10 }]), [normaliseProduct({ id: 'starter', name: 'Edited', sortOrder: 10 })]);
  assert.deepEqual(resolveCatalogue([{ id: 'starter', active: false }, { id: 'other', sortOrder: 20 }]), [normaliseProduct({ id: 'other', sortOrder: 20 })]);
  assert.deepEqual(resolveAllProducts([{ id: 'blue-sub', active: false, basePrice: 25, sortOrder: 1 }]).map(({ id, active, basePrice }) => ({ id, active, basePrice })),
    [{ id: 'blue-sub', active: false, basePrice: 25 }]);
  assert.deepEqual(resolveCatalogue([{ id: 'new', sortOrder: 5 }, { id: 'other', sortOrder: 1 }]).map(({ id }) => id), ['other', 'new']);
});

test('only event products retain event schedule metadata', () => {
  const straySchedule = { mode: 'invalid' };
  assert.equal(Object.hasOwn(normaliseProduct({ category: 'MEMBERSHIP', eventSchedule: straySchedule }), 'eventSchedule'), false);
  assert.equal(Object.hasOwn(normaliseProduct({ category: 'SERVICES', eventSchedule: straySchedule }), 'eventSchedule'), false);
  assert.deepEqual(normaliseProduct({ category: 'EVENTS', eventSchedule: straySchedule }).eventSchedule, straySchedule);
});

test('event tickets support a single session or consecutive course days across months', () => {
  const schedule = { mode: 'consecutive', startDate: '2027-02-27', startTime: '15:00', endTime: '17:00', days: 5, timeZone: 'Europe/London' };
  assert.deepEqual(eventSessions(schedule).map((session) => session.date), ['2027-02-27', '2027-02-28', '2027-03-01', '2027-03-02', '2027-03-03']);
  assert.equal(eventSessions({ ...schedule, mode: 'single' }).length, 1);
  assert.ok(eventScheduleLabel(schedule).includes('5 days'));
  assert.ok(eventScheduleLabel(schedule).includes('120 minutes per session'));
  for (const change of [{ startDate: '2027-02-30' }, { endTime: '14:00' }, { days: 0 }, { days: 2.5 }, { timeZone: 'UTC' }]) {
    assert.throws(() => validateEventSchedule({ ...schedule, ...change }));
  }
});

test('event ticket prices are one-off and unaffected by annual or monthly subscription billing', () => {
  const event = { id: 'event', name: 'Course ticket', category: 'EVENTS', type: 'event-ticket', basePrice: 50, hasAnnualDiscount: false };
  const now = new Date('2026-10-11');
  assert.equal(calculateCart([event], true, null, now).total, 50);
  assert.equal(calculateCart([event], false, null, now).total, 50);
});

test('weekly courses keep the same weekday and local times across month and daylight-saving boundaries', () => {
  const schedule = { mode: 'weekly', startDate: '2027-03-21', startTime: '15:00', endTime: '17:00', weeks: 5, timeZone: 'Europe/London' };
  const sessions = eventSessions(schedule);
  assert.deepEqual(sessions.map((session) => session.date), ['2027-03-21', '2027-03-28', '2027-04-04', '2027-04-11', '2027-04-18']);
  assert.ok(sessions.every((session) => session.startTime === '15:00' && session.endTime === '17:00'));
  assert.equal(validateEventSchedule(schedule).weeks, 5);
  assert.ok(eventScheduleLabel(schedule).includes('5 weeks'));
  assert.ok(eventScheduleLabel(schedule).includes('15:00–17:00 weekly'));
  for (const weeks of [0, 61, 1.5, undefined]) assert.throws(() => validateEventSchedule({ ...schedule, weeks }));
});

test('course-place voucher purchase value can be applied as scoped credit to a course item', () => {
  const voucher = PRODUCTS.find(({ id }) => id === 'vouchers');
  const course = { id: 'course-place', category: 'EVENTS', type: 'event-ticket', basePrice: 75 };
  const purchase = calculateCart([voucher], false);
  const redemption = calculateCart([course], false, {
    type: 'credit',
    discountValue: purchase.items[0].displayPrice,
    productIds: [course.id]
  });

  assert.equal(purchase.total, 60);
  assert.equal(redemption.items[0].promoEligible, true);
  assert.equal(redemption.items[0].promoSaving, 60);
  assert.equal(redemption.total, 15);
});
test('product terms follow the category, and only services choose a pricing mode', () => {
  assert.deepEqual(productTerms({ category: 'MEMBERSHIP', type: 'subscription', allowMonthly: true }), { type: 'annual-oneoff', pricingMode: 'fixed', allowMonthly: false, thresholdProration: false });
  assert.equal(productTerms({ category: 'MEMBERSHIP', type: 'external' }).type, 'external');
  assert.deepEqual(productTerms({ category: 'SERVICES', pricingMode: 'prorated' }), { type: 'yearly-service', pricingMode: 'prorated', allowMonthly: false, thresholdProration: false });
  assert.equal(productTerms({ category: 'SERVICES', pricingMode: 'fixed', type: 'yearly-service' }).pricingMode, 'fixed');
  assert.deepEqual(productTerms({ category: 'SERVICES', pricingMode: 'prorated', allowMonthly: true, thresholdProration: true }), { type: 'yearly-service', pricingMode: 'prorated', allowMonthly: false, thresholdProration: false });
  assert.deepEqual(productTerms({ category: 'SERVICES', pricingMode: 'subscription', allowMonthly: true }), { type: 'subscription', pricingMode: 'subscription', allowMonthly: true, seasonalAnnualPricing: true, thresholdProration: true });
  assert.equal(productTerms({ category: 'SERVICES', pricingMode: 'subscription', allowMonthly: false }).allowMonthly, false);
  assert.deepEqual(productTerms({ category: 'SUBSCRIPTIONS', allowMonthly: true, seasonalAnnualPricing: false }), { type: 'subscription', pricingMode: 'subscription', allowMonthly: true, seasonalAnnualPricing: false, thresholdProration: true });
  assert.equal(productTerms({ category: 'SUBSCRIPTIONS', allowMonthly: false }).allowMonthly, false);
  assert.equal(productTerms({ category: 'SUBSCRIPTIONS', thresholdProration: false }).thresholdProration, false, 'the 20% steps are on unless turned off');
  for (const [category, type] of [['VOUCHERS', 'voucher'], ['EVENTS', 'event-ticket'], ['MERCHANDISE', 'merchandise']]) {
    assert.deepEqual(productTerms({ category, type: 'subscription', pricingMode: 'prorated', allowMonthly: true }), { type, pricingMode: 'fixed', allowMonthly: false, thresholdProration: false });
  }
  const defaults = resolveCatalogue(PRODUCTS);
  assert.ok(defaults.every((product) => product.pricingMode));
  assert.deepEqual(['boat-hire', 'keyhire'].map((id) => defaults.find((product) => product.id === id).pricingMode), ['prorated', 'fixed']);
});

test('a subscription that does not allow monthly payments is paid yearly even in monthly mode', () => {
  const now = new Date(2026, 9, 1);
  const upfront = normaliseProduct({ id: 'up', category: 'SUBSCRIPTIONS', basePrice: 10, allowMonthly: false });
  const monthly = normaliseProduct({ id: 'mo', category: 'SUBSCRIPTIONS', basePrice: 10, allowMonthly: true });
  const fixed = normaliseProduct({ id: 'fx', category: 'SERVICES', type: 'yearly-service', pricingMode: 'fixed', basePrice: 85 });
  const cart = calculateCart([upfront, monthly, fixed], false, null, now);
  assert.deepEqual(cart.items.map((item) => item.monthlyBilling), [false, true, false]);
  // 1 October: three fifths of the club year are left, so 60% of the nine-month price.
  assert.equal(cart.items[0].displayPrice, 54);
  assert.equal(cart.items[0].recurringYearlyCost, 90);
  assert.equal(cart.items[1].displayPrice, 10);
  assert.equal(cart.items[2].displayPrice, 85);
  assert.equal(calculateCart([fixed], true, null, new Date(2027, 0, 9)).total, 85);
  assert.equal(calculateCart([{ ...fixed, pricingMode: 'prorated' }], true, null, new Date(2027, 0, 9)).total, 51);
});

test('the membership rule applies to events, services and subscriptions, mapping the old event flag', () => {
  assert.equal(productMembershipRule({ category: 'EVENTS' }), 'required');
  assert.equal(productMembershipRule({ category: 'EVENTS', membershipRequired: false }), 'none');
  assert.equal(productMembershipRule({ category: 'SERVICES', membershipRule: 'included' }), 'included');
  assert.equal(productMembershipRule({ category: 'SUBSCRIPTIONS', membershipRule: 'bogus' }), 'required');
  assert.equal(productMembershipRule({ category: 'MERCHANDISE', membershipRule: 'included' }), null);
  const open = normaliseProduct({ id: 'e', category: 'EVENTS', membershipRule: 'none' });
  assert.equal(open.membershipRequired, false);
  const included = normaliseProduct({ id: 'e', category: 'EVENTS', membershipRequired: false, membershipRule: 'included' });
  assert.deepEqual([included.membershipRule, included.membershipRequired], ['included', true]);
  const merch = normaliseProduct({ id: 'm', category: 'MERCHANDISE', membershipRule: 'included', membershipRequired: true });
  assert.equal('membershipRule' in merch || 'membershipRequired' in merch, false);
});

test('next club year\'s price is charged for next year and becomes the price on 1 March; this year\'s price applies until then', () => {
  const gold = { id: 'gold', category: 'SUBSCRIPTIONS', type: 'subscription', pricingMode: 'subscription', allowMonthly: true, basePrice: 30, sortOrder: 1,
    ...nextYearPriceFields('32', new Date('2027-01-10T12:00:00Z')) };
  assert.deepEqual([gold.nextYearPrice, gold.nextYearPriceFrom], [32, 2027]);
  const priced = (iso) => resolveCatalogue([gold], new Date(iso))[0];
  assert.deepEqual([priced('2027-01-10T12:00:00Z').basePrice, priced('2027-01-10T12:00:00Z').nextYearPrice], [30, 32], 'January: this year\'s price still applies');
  assert.deepEqual([priced('2027-03-01T00:00:00Z').basePrice, priced('2027-03-01T00:00:00Z').nextYearPrice], [32, 32], 'it rolls over on 1 March');
  const lines = expandClubYearLines([{ ...priced('2027-01-10T12:00:00Z'), lineId: 'a', clubYearChoice: 'this' }, { ...priced('2027-01-10T12:00:00Z'), lineId: 'b', clubYearChoice: 'next' }]);
  assert.deepEqual(lines.map((line) => line.basePrice), [30, 32]);
  assert.equal(nextYearPriceInput(gold, new Date('2027-01-10T12:00:00Z')), '32', 'the editor shows the price set for the coming year');
  assert.equal(nextYearPriceInput(gold, new Date('2027-04-01T12:00:00Z')), '', 'and nothing once it has started');
  assert.deepEqual(nextYearPriceFields(' ', new Date('2027-01-10T12:00:00Z')), { nextYearPrice: null, nextYearPriceFrom: null });
  assert.deepEqual(resolveCatalogue([{ ...gold, nextYearPrice: null, nextYearPriceFrom: null }], new Date('2027-01-10T12:00:00Z')).map((product) => [product.basePrice, product.nextYearPrice]), [[30, 30]]);
});
