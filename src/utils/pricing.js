import { DISCOUNTS } from '../constants/products.js';
import { clubYearOf, clubYearDates, clubYearKind, clubYearLabel, firstRecurringCharge, fullMonthsAfterCurrent, joiningShare, thresholdShare } from './clubYear.js';
import { bundleAccessEnd, groupBundleLines } from './bundles.js';
import { annualSubscriptionMonths } from './catalogue.js';

// Prorated items drop to 60% from 1 October, when five months of the club year (Oct–Feb) remain.
export const PRORATED_MONTHS = 5;
export const NEXT_YEAR_LINE_SUFFIX = '~next';

const money = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const dayLabel = (date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });

/**
 * Basket lines carry `clubYearChoice` ('this', 'next' or 'both'). Pricing, orders and records work per club year, so a
 * 'both' line becomes this year's line plus a next-year line with the same details and a derived line id. A next-year
 * line costs next club year's price (`nextYearPrice`, see yearPrices).
 */
const nextYearLine = (line, fields) => ({ ...line, ...fields, clubYearPart: 'next', sourceLineId: line.lineId,
  ...(typeof line.nextYearPrice === 'number' ? { basePrice: line.nextYearPrice } : {}) });
export const expandClubYearLines = (lines) => lines.flatMap((line) => {
  if (line.clubYearChoice === 'both') {
    return [{ ...line, clubYearPart: 'this', sourceLineId: line.lineId }, nextYearLine(line, { lineId: `${line.lineId}${NEXT_YEAR_LINE_SUFFIX}` })];
  }
  return [line.clubYearChoice === 'next' ? nextYearLine(line, {}) : { ...line, sourceLineId: line.lineId }];
});

/** Whoever holds a 'both' line also holds its next-year line. */
export const expandPeopleLines = (people, lines) => {
  const both = new Set(lines.filter((line) => line.clubYearChoice === 'both').map((line) => line.lineId));
  return people.map((person) => ({ ...person,
    lineIds: (person.lineIds || []).flatMap((id) => both.has(id) ? [id, `${id}${NEXT_YEAR_LINE_SUFFIX}`] : [id]) }));
};

/** Only the last prepaid membership term for each person should start a future auto-renewing subscription. */
export const withMembershipAutoRenew = (lines, people, enabled = true, now = new Date()) => {
  const autoRenewLineIds = new Set();
  if (enabled) {
    for (const person of people) {
      const membershipLines = (person.lineIds || []).map((id) => lines.find((line) => line.lineId === id))
        .filter((line) => line?.category === 'MEMBERSHIP' && line.bundle?.recurring !== false)
        .map((line) => ({ line, year: line.clubYear ?? clubYearOf(now) + (line.clubYearPart === 'next' ? 1 : 0) }));
      const lastPaidYear = Math.max(...membershipLines.map((entry) => entry.year));
      membershipLines.filter((entry) => entry.year === lastPaidYear).forEach(({ line }) => autoRenewLineIds.add(line.lineId));
    }
  }
  return lines.map((line) => autoRenewLineIds.has(line.lineId) ? { ...line, membershipAutoRenew: true } : line);
};

const monthName = (date) => date.toLocaleDateString('en-GB', { month: 'long', timeZone: 'Europe/London' });

/** "£25.00 a month from 1 Dec 2026" or "£180.00 a year from 1 Mar 2027": payments that carry on until cancelled. */
export const recurringText = ({ amount, interval, firstCharge }) =>
  `£${Number(amount).toFixed(2)} a ${interval === 'year' ? 'year' : 'month'} from ${dayLabel(firstCharge)}`;

/** The joining-month charge, worded as a discount on the full month, e.g. "Rest of October now (80% off)". */
export const joiningText = (month, share) => {
  const off = 100 - Math.round(share * 100);
  return `Rest of ${month} now${off > 0 ? ` (${off}% off)` : ''}`;
};

/** The first annual payment, worded as a discount on the full year, e.g. "Rest of the club year now (60% off)". */
export const yearShareText = (share) => {
  const off = 100 - Math.round(share * 100);
  return off > 0 ? `Rest of the club year now (${off}% off)` : 'This club year now';
};

// e.g. "Rest of October now (80% off), then £25.00 a month from 1 Nov 2026 until you cancel", with the new club year's
// price from 1 March when that differs: "… from 1 Nov 2026 and £30.00 a month from 1 Mar 2027 until you cancel".
const subscriptionLabel = ({ first, amount, interval, firstCharge, renewalAmount, renewsAt }) =>
  `${first ? `${first}, then ` : ''}${recurringText({ amount, interval, firstCharge })}${renewalAmount !== undefined
    ? ` and ${recurringText({ amount: renewalAmount, interval, firstCharge: renewsAt })}` : ''} until you cancel`;

/**
 * Subscriptions carry on until cancelled. Paid monthly, checkout takes the rest of this month and the 1st of each month
 * follows. Paid annually, checkout takes the rest of this club year (in 20% steps of the year, or the full year price
 * when the product opts out with `thresholdProration: false`) and the full year is charged every 1 March. Bought for
 * next club year, nothing is charged now and the first payment is on 1 March. Staff crediting items (`recurring: false`)
 * have no card to charge later, so a subscription is a one-off payment for its club year instead.
 */
export const calculateCart = (cart, isAnnual, promo = null, now = new Date(), { recurring = true } = {}) => {
  const currentYear = clubYearOf(now);
  const nextClubYearStart = clubYearDates(currentYear).end;
  // Months left including this one, as a whole number; used for the 60% prorated price from October.
  const monthsRemaining = fullMonthsAfterCurrent(now) + 1;
  const share = joiningShare(now);
  const yearShare = thresholdShare(now);
  const renewalOpen = now >= clubYearDates(currentYear).renewalOpens;
  const clubYearInfo = { now, nextClubYearStart, monthsRemaining, joiningShare: share, thresholdShare: yearShare };
  const items = cart.map((item) => {
    const { pricingMode } = item;
    const subscription = pricingMode === 'subscription';
    const lineRecurring = recurring && item.bundle?.recurring !== false;
    const annual = item.bundle ? item.bundle.term === 'annual' : isAnnual;
    const oneOffMonthly = subscription && !lineRecurring && item.bundle?.term === 'monthly';
    const monthlyBilling = subscription && lineRecurring && !annual && item.allowMonthly;
    const kind = clubYearKind(item);
    const nextYear = Boolean(kind) && item.clubYearPart === 'next';
    const clubYear = kind ? currentYear + (nextYear ? 1 : 0) : null;
    const autoRenewMembership = lineRecurring && item.membershipAutoRenew === true && item.category === 'MEMBERSHIP' && kind === 'membership';
    const interval = subscription && lineRecurring ? (monthlyBilling ? 'month' : 'year') : autoRenewMembership ? 'year' : null;
    const firstCharge = autoRenewMembership
      ? clubYearDates(clubYear + 1).start
      : interval ? firstRecurringCharge(clubYear ?? currentYear, interval, now) : null;
    // A code limited to products or categories covers just those; otherwise everything except membership.
    const promoEligible = promo?.productIds?.length || promo?.categories?.length
      ? Boolean(promo.productIds?.includes(item.id) || promo.categories?.includes(item.category))
      : item.category !== 'MEMBERSHIP';
    const flat = promoEligible && promo?.type === 'flat' && pricingMode === 'subscription';
    const monthly = flat ? Math.max(0, item.basePrice - promo.discountValue) : item.basePrice;
    const annualMonths = subscription ? annualSubscriptionMonths(item) : 1;
    const annualRate = item.hasAnnualDiscount && (!flat || promo.allowsAnnualStacking) ? 1 - DISCOUNTS.ANNUAL : 1;
    let subtotalPrice = item.basePrice;
    let displayPrice = subtotalPrice;
    let annualSaving = 0;
    let promoSaving = 0;
    let monthlyRate = monthlyBilling ? monthly : 0;
    let yearlyRate = interval === 'year' ? money(monthly * annualMonths * annualRate) : 0;
    const yearShareNow = item.thresholdProration === false ? 1 : yearShare;
    const firstShare = !subscription ? 0 : oneOffMonthly ? 1 : nextYear ? (lineRecurring ? 0 : 1) : monthlyBilling ? share : yearShareNow;
    let label = 'One-off';
    const yearLabel = kind && (renewalOpen || nextYear) ? `Club year ${clubYearLabel(clubYear)}` : 'Club Year';
    if (subscription) {
      const months = monthlyBilling || oneOffMonthly ? firstShare : annualMonths * firstShare;
      const rate = monthlyBilling || oneOffMonthly ? 1 : annualRate;
      subtotalPrice = money(item.basePrice * months * rate);
      displayPrice = money(monthly * months * rate);
      annualSaving = monthlyBilling || oneOffMonthly ? 0 : money(item.basePrice * months - subtotalPrice);
      promoSaving = money(subtotalPrice - displayPrice);
    } else if (pricingMode === 'prorated') {
      displayPrice = money(item.basePrice * (!nextYear && monthsRemaining <= PRORATED_MONTHS ? 0.6 : 1));
      subtotalPrice = displayPrice;
      annualSaving = money(item.basePrice - displayPrice);
      label = yearLabel;
    } else if (kind || item.type === 'annual-oneoff' || item.type === 'yearly-service') {
      label = yearLabel;
    }
    // Automatic trip discounts (see tripDiscount.js) come off before any promo code.
    const tripSaving = money(Math.min(Math.max(0, Number(item.tripDiscount) || 0), displayPrice));
    displayPrice = money(displayPrice - tripSaving);
    if (promoEligible && promo?.type === 'multiplier') {
      const saving = money(displayPrice * promo.discountValue);
      displayPrice = money(displayPrice - saving);
      promoSaving += saving;
      monthlyRate = money(monthlyRate * (1 - promo.discountValue));
      yearlyRate = money(yearlyRate * (1 - promo.discountValue));
    }
    // On 1 March every subscription moves to the new club year's shop price: a discount code or this year's volunteer
    // price covers only the line's own club year. Payments in a later year are quoted at next club year's shop price
    // (`nextYearPrice`, see yearPrices); the volunteer price for that year can only lower them (see renewalPrice).
    const renewsAt = interval ? clubYearDates((clubYear ?? currentYear) + 1).start : null;
    const shopMonthly = item.nextYearPrice ?? item.volunteerOriginalPrice ?? item.basePrice;
    const renewalRate = interval === 'year' ? money(shopMonthly * annualMonths * (item.hasAnnualDiscount ? 1 - DISCOUNTS.ANNUAL : 1)) : money(shopMonthly);
    if (interval && firstCharge >= renewsAt) {
      if (monthlyBilling) monthlyRate = renewalRate;
      else yearlyRate = renewalRate;
    }
    const renewalAmount = interval && firstCharge < renewsAt && renewalRate !== (monthlyBilling ? monthlyRate : yearlyRate) ? renewalRate : undefined;
    if (interval) {
      const first = nextYear ? '' : monthlyBilling ? joiningText(monthName(now), share) : yearShareText(firstShare);
      label = subscriptionLabel({ first, amount: monthlyBilling ? monthlyRate : yearlyRate, interval, firstCharge, renewalAmount, renewsAt });
    } else if (subscription) {
      label = oneOffMonthly ? `One-off calendar month, until ${dayLabel(bundleAccessEnd('monthly', now))}; no renewal`
        : nextYear ? `${yearLabel}; no renewal` : `Until ${dayLabel(nextClubYearStart)}; no renewal`;
    }
    const recurringMonthlyCost = monthlyBilling ? monthlyRate : 0;
    const recurringYearlyCost = autoRenewMembership
      ? money((item.nextYearPrice ?? item.basePrice) * (item.hasAnnualDiscount ? 1 - DISCOUNTS.ANNUAL : 1))
      : interval === 'year' ? yearlyRate : 0;
    if (autoRenewMembership) {
      yearlyRate = recurringYearlyCost;
      const firstDebitLabel = dayLabel(firstCharge);
      label = `${yearLabel}; renews yearly for £${yearlyRate.toFixed(2)} from ${firstDebitLabel} until you cancel`;
    }
    if (item.giftCode) {
      displayPrice = 0;
      subtotalPrice = 0;
      annualSaving = 0;
      promoSaving = 0;
    }
    return { ...item, label, subtotalPrice, displayPrice, annualSaving, promoSaving, tripSaving, promoEligible, recurringMonthlyCost, recurringYearlyCost, monthlyBilling,
      ...(item.bundle?.recurring === false && kind ? { accessEndsAt: bundleAccessEnd(item.bundle.term, now, clubYear) } : {}),
      clubYearInfo, ...(kind ? { clubYear, clubYearPart: nextYear ? 'next' : 'this' } : {}),
      ...(interval ? { interval, firstDebit: firstCharge } : {}),
      ...(autoRenewMembership ? { autoRenewClubYear: clubYear + 1 } : {}),
      ...(!autoRenewMembership && renewalAmount !== undefined ? { renewalAmount, renewsAt } : {}),
      ...(monthlyBilling ? { monthlyAmount: monthlyRate } : {}), ...(interval === 'year' ? { yearlyAmount: yearlyRate } : {}) };
  });
  // Allocate the first-payment discount in pennies so refunds still have the amount actually paid per item.
  for (const { bundle, items: parts } of groupBundleLines(items.filter((item) => item.bundle))) {
    if (!bundle) continue;
    let remaining = parts.reduce((sum, item) => sum + Math.round(item.displayPrice * 100), 0);
    let discount = Math.min(remaining, Math.round(parts[0].bundleDiscount * 100));
    for (const part of parts) {
      const price = Math.round(part.displayPrice * 100);
      const saving = remaining > 0 ? Math.round(discount * price / remaining) : 0;
      part.bundleSaving = saving / 100;
      part.displayPrice = (price - saving) / 100;
      discount -= saving;
      remaining -= price;
    }
  }
  let credit = promo?.type === 'credit' ? promo.discountValue : 0;
  for (const item of items) {
    if (!item.promoEligible || credit <= 0) continue;
    const saving = money(Math.min(credit, item.displayPrice));
    item.displayPrice = money(item.displayPrice - saving);
    item.promoSaving = money(item.promoSaving + saving);
    credit = money(credit - saving);
  }
  const sum = (field) => money(items.reduce((total, item) => total + item[field], 0));
  const total = sum('displayPrice');
  // Monthly and annual payments are separate subscriptions, and so is each first payment date.
  const byStart = new Map();
  for (const item of items.filter((line) => line.recurringMonthlyCost > 0 || line.recurringYearlyCost > 0)) {
    const key = `${item.interval}:${item.firstDebit.getTime()}`;
    const entry = byStart.get(key) || { interval: item.interval, firstCharge: item.firstDebit, clubYear: item.clubYear, amount: 0 };
    entry.amount = money(entry.amount + (item.interval === 'year' ? item.recurringYearlyCost : item.recurringMonthlyCost));
    byStart.set(key, entry);
  }
  const recurringSchedule = [...byStart.values()].sort((a, b) => a.firstCharge - b.firstCharge || (a.interval === 'month' ? -1 : 1));
  const bundleDiscountValue = money(items.reduce((sum, item) => sum + (item.bundleSaving || 0), 0));
  return { items, subtotal: sum('subtotalPrice'), annualSaving: sum('annualSaving'), promoDiscountValue: sum('promoSaving'), tripDiscountValue: sum('tripSaving'), bundleDiscountValue, total, year1Total: total,
    recurringMonthlyTotal: sum('recurringMonthlyCost'), recurringYearlyTotal: sum('recurringYearlyCost'), recurringSchedule };
};