import { gapPence } from '../server/replacementCredit.js';
import { calculateCart, expandClubYearLines } from './pricing.js';
import { clubYearOf, defaultClubYearChoice } from './clubYear.js';
import { normaliseProduct } from './catalogue.js';
import { applyReplacementVolunteerPrice } from './volunteering.js';
import { priceChangeText, pricedLinePrice } from './linkPrices.js';

const dayLabel = (date) => new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
const pounds = (pence) => `£${(pence / 100).toFixed(2)}`;

/**
 * What a replacement link's line costs today and why, from the offer details (`credit`, see replacementDetails) and the
 * line as the basket prices it. Checkout works the same out again on the server from the old subscription's last payment.
 */
export function replacementSummary(details, priced) {
  const credit = details?.credit;
  if (!credit || !priced) return null;
  const normalPence = Math.round(priced.displayPrice * 100);
  if (details.interval === 'year') {
    const yearlyPence = Math.round((priced.yearlyAmount ?? 0) * 100);
    const firstCharge = credit.firstChargeAt || priced.firstDebit;
    if (credit.cardOnly) {
      const firstPence = Math.max(0, yearlyPence - credit.creditPence);
      return { normalPence, nowPence: 0, label: `Card saved now, then ${pounds(yearlyPence)} a year from ${dayLabel(firstCharge)} until you cancel`, text: [
        'Nothing to pay today: your card is saved at checkout.',
        credit.creditPence > 0
          ? `Your current subscription covers ${credit.coveredDays} days after ${dayLabel(firstCharge)}, so ${pounds(credit.creditPence)} comes off your first yearly payment: ${pounds(firstPence)} on ${dayLabel(firstCharge)}, then ${pounds(yearlyPence)} every 1 March.`
          : `Your first yearly payment of ${pounds(yearlyPence)} is on ${dayLabel(firstCharge)}.`
      ] };
    }
    const nowPence = gapPence({ pricePence: normalPence, yearlyPence }, credit);
    return { normalPence, nowPence, label: `${credit.gapDays} days now, then ${pounds(yearlyPence)} a year from ${dayLabel(firstCharge)} until you cancel`, text: [
      `Today you pay ${pounds(nowPence)} for the ${credit.gapDays} days from the end of your current subscription to ${dayLabel(firstCharge)}.`,
      `Then ${pounds(yearlyPence)} every 1 March from ${dayLabel(firstCharge)}.`
    ] };
  }
  const nowPence = Math.max(0, normalPence - credit.creditPence);
  const carryPence = credit.creditPence - (normalPence - nowPence);
  return { normalPence, nowPence, text: [credit.creditPence > 0
    ? `${pounds(credit.creditPence)} of credit for the ${credit.unusedDays} unused days of your last payment comes off today's payment${carryPence > 0 ? `, and ${pounds(carryPence)} more comes off your next payments` : ''}.`
    : 'Your last payment has no unused days left to credit.'] };
}

/**
 * For the invitation email: the current price (`paidPence` a month or year) against the website price the link will
 * show, from the public catalogue and volunteer tiers, with the invitation's volunteer rate when it has one.
 */
export function replacementPriceText({ products, tiers = [], productId, interval, volunteerHours, paidPence, now = new Date() }) {
  const product = products.find((candidate) => candidate.id === productId);
  if (!product) return '';
  const base = normaliseProduct(product);
  let lines = expandClubYearLines([{ ...base, clubYearChoice: defaultClubYearChoice(base, now), lineId: 'replace' }]);
  if (volunteerHours) {
    const offered = applyReplacementVolunteerPrice(lines, [{ lineIds: ['replace'] }], tiers, { productId, hours: volunteerHours, year: clubYearOf(now) }, 'replace', now);
    if (offered.lines) lines = offered.lines;
  }
  const next = pricedLinePrice(calculateCart(lines, interval === 'year', null, now).items.filter((part) => part.sourceLineId === 'replace' || part.lineId === 'replace'));
  return priceChangeText('replace', { paidPence, interval }, next).join(' ');
}
