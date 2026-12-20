import { clubYearDates, clubYearOf } from '../utils/clubYear.js';
import { recurringText } from '../utils/pricing.js';
import { isRecurringLine } from '../utils/subscriptions.js';

const DAY = 86400;
const idOf = value => typeof value === 'string' ? value : value?.id;

/**
 * What a Bookwhen subscriber has paid for but will not use once the website subscription replaces theirs, from the
 * last settled invoice of a one-item subscription, in days; replacementCreditPence prices them at the new subscription's
 * annualised price. Monthly: the `unusedDays` of that payment come off the first payments. Yearly, against the coming
 * 1 March (`paidUntil` is the end of the paid period):
 * - paid until before it: they pay now only for the gap from `paidUntil` to 1 March (`gapDays` of `yearDays`, pro rata
 *   of the website's yearly price), then the full year on 1 March;
 * - paid until on or after it: nothing now (`cardOnly`), the card is saved and the first yearly payment is on that
 *   1 March (`firstChargeAt`), less the `coveredDays` of that club year (`nextYearDays` long).
 * Returns null when the subscription or payment cannot be verified, so staff review it.
 */
export function replacementCredit(subscription, invoice, now = Math.floor(Date.now() / 1000)) {
  const price = subscription?.items?.data?.[0]?.price;
  const interval = price?.recurring?.interval;
  const lines = invoice?.lines?.data;
  const subscriptionLines = Array.isArray(lines) ? lines.filter((entry) => entry?.type === 'subscription') : [];
  const line = subscriptionLines[0];
  const charge = invoice?.charge;
  const start = line?.period?.start;
  const end = line?.period?.end;
  if (subscription.items?.has_more || subscription.items?.data?.length !== 1 || subscription.items.data[0].quantity !== 1 ||
    !['month', 'year'].includes(interval) || price.recurring.interval_count !== 1 ||
    invoice?.status !== 'paid' || invoice.currency !== 'gbp' || idOf(invoice.subscription) !== subscription.id ||
    !Number.isSafeInteger(invoice.amount_paid) || invoice.amount_paid <= 0 || invoice.amount_paid !== invoice.amount_due ||
    invoice.lines?.has_more || !Array.isArray(lines) || subscriptionLines.length !== 1 || line.proration !== false || line.quantity !== 1 ||
    idOf(line.price) !== price.id || charge?.paid !== true || charge.currency !== 'gbp' || charge.amount !== invoice.amount_paid ||
    charge.amount_refunded !== 0 || charge.disputed !== false ||
    !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start || start > now) {
    return null;
  }
  let paidPence = invoice.amount_paid;
  if (lines.length > 1) {
    const safelyAllocated = lines.every((entry) => Number.isSafeInteger(entry.amount) && entry.amount >= 0
      && !entry.discount_amounts?.length && (entry === line || (entry.type === 'invoiceitem' && entry.proration === false)))
      && Number.isSafeInteger(line.amount) && line.amount > 0
      && lines.reduce((sum, entry) => sum + entry.amount, 0) === invoice.amount_paid
      && invoice.subtotal === invoice.amount_paid && invoice.total === invoice.amount_paid
      && !invoice.discount && Array.isArray(invoice.discounts) && !invoice.discounts.length
      && Array.isArray(invoice.total_discount_amounts) && !invoice.total_discount_amounts.length
      && (invoice.tax ?? 0) === 0 && Array.isArray(invoice.total_tax_amounts) && !invoice.total_tax_amounts.length
      && (invoice.starting_balance ?? 0) === 0 && (invoice.ending_balance ?? 0) === 0
      && (invoice.pre_payment_credit_notes_amount ?? 0) === 0 && (invoice.post_payment_credit_notes_amount ?? 0) === 0;
    if (!safelyAllocated) return null;
    paidPence = line.amount;
  }
  const remaining = Math.max(0, end - now);
  const unusedDays = Math.floor(remaining / DAY);
  const year = clubYearOf(new Date(now * 1000));
  const thisYear = clubYearDates(year);
  const daysIn = ({ start: from, end: to }) => Math.round((to.getTime() - from.getTime()) / 1000 / DAY);
  const yearDays = daysIn(thisYear);
  if (interval === 'month') return { interval, unusedDays, yearDays, paidPence, paidUntil: end, cardOnly: false, firstChargeAt: null };
  const nextStart = Math.floor(thisYear.end.getTime() / 1000);
  if (end >= nextStart) {
    return { interval, coveredDays: Math.floor((end - nextStart) / DAY), nextYearDays: daysIn(clubYearDates(year + 1)), unusedDays,
      paidPence, paidUntil: end, cardOnly: true, firstChargeAt: thisYear.end.toISOString() };
  }
  return { interval, gapDays: Math.floor((nextStart - Math.max(end, now)) / DAY), yearDays, unusedDays, paidPence, paidUntil: end,
    cardOnly: false, firstChargeAt: null };
}

/**
 * The credit for a plan's unused days at the new subscription's annualised price (`ratePence`: its monthly price, or
 * yearly for a yearly plan): monthly, the price × 12 ÷ days in this club year for each unused day; yearly paid past
 * 1 March, the yearly price ÷ days in the next club year for each covered day, never more than a year. Paying only the
 * gap to 1 March has no credit.
 */
export const replacementCreditPence = (plan, ratePence) => {
  if (!plan || !(ratePence > 0)) return 0;
  if (plan.interval === 'month') return Math.round(ratePence * 12 * plan.unusedDays / plan.yearDays);
  return plan.cardOnly ? Math.min(ratePence, Math.round(ratePence * plan.coveredDays / plan.nextYearDays)) : 0;
};

/** What a yearly replacement pays now for the gap to 1 March: pro rata of the yearly price, never above the usual charge. */
export const gapPence = (item, plan) => Math.min(item.pricePence, Math.round(item.yearlyPence * plan.gapDays / plan.yearDays));

/**
 * Applies a replacement credit to the checkout lines for the invitation's products: it comes off their first payments
 * in basket order, and anything left is carried forward to the new subscription's next payments (a Stripe customer
 * balance, added once the old subscription is stopped). A card-only yearly replacement takes nothing now, starts on
 * `firstChargeAt` (made with `timestamp`) and carries its credit forward to that payment. A yearly replacement paid
 * until before 1 March pays only for the gap now.
 */
export function applyReplacementCredit(items, productIds, plan, { timestamp = (iso) => new Date(iso), lineId = '' } = {}) {
  const matches = (item) => productIds.includes(item.id) && (!lineId || item.lineId === lineId) && isRecurringLine(item) && !item.revokedAt;
  if (!plan) return { items, appliedPence: 0, carryForwardPence: 0, creditPence: 0 };
  const creditPence = replacementCreditPence(plan, items.filter(matches)
    .reduce((sum, item) => sum + ((plan.interval === 'month' ? item.monthlyPence : item.yearlyPence) || 0), 0));
  if (plan.cardOnly) {
    const firstDebitAt = timestamp(plan.firstChargeAt);
    return { items: items.map((item) => matches(item) ? { ...item, pricePence: 0, firstDebitAt, replacementCardOnly: true,
      ...(Number.isSafeInteger(item.yearlyPence) ? { label: `Card saved now, then ${recurringText({
        amount: item.yearlyPence / 100, interval: 'year', firstCharge: new Date(plan.firstChargeAt)
      })} until you cancel${creditPence > 0 ? `; £${(creditPence / 100).toFixed(2)} credit from your previous subscription comes off the first payment` : ''}` } : {}) } : item),
      appliedPence: items.filter(matches).reduce((sum, item) => sum + item.pricePence, 0), carryForwardPence: creditPence, creditPence };
  }
  if (Number.isSafeInteger(plan.gapDays)) {
    let done = false;
    let appliedPence = 0;
    const gapped = items.map((item) => {
      if (done || !matches(item) || !Number.isSafeInteger(item.yearlyPence)) return item;
      done = true;
      const pricePence = gapPence(item, plan);
      appliedPence = item.pricePence - pricePence;
      return { ...item, pricePence, replacementGapDays: plan.gapDays };
    });
    return { items: gapped, appliedPence, carryForwardPence: 0, creditPence: 0 };
  }
  let left = creditPence;
  const credited = items.map((item) => {
    if (!matches(item) || left <= 0) return item;
    const taken = Math.min(left, item.pricePence);
    left -= taken;
    return taken ? { ...item, pricePence: item.pricePence - taken, replacementCreditPence: taken } : item;
  });
  return { items: credited, appliedPence: creditPence - left, carryForwardPence: left, creditPence };
}
