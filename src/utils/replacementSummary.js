import { gapPence, replacementCreditPence } from '../server/replacementCredit.js';
import { calculateCart, expandClubYearLines } from './pricing.js';
import { clubYearOf, defaultClubYearChoice } from './clubYear.js';
import { normaliseProduct } from './catalogue.js';
import { applyReplacementVolunteerPrice } from './volunteering.js';
import { priceChangeText, pricedLinePrice } from './linkPrices.js';

const dayLabel = (date) => new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
const pounds = (pence) => `£${(pence / 100).toFixed(2)}`;

/**
 * What a replacement link's line costs today and why, from the offer details (`credit`, see replacementDetails) and the
 * line as the basket prices it. `lines` are short points about the current subscription; the credit and any gap are
 * priced at the new line's annualised price. Checkout works the same out again on the server.
 */
export function replacementSummary(details, priced) {
  const credit = details?.credit;
  if (!credit || !priced) return null;
  const yearly = details.interval === 'year';
  const normalPence = Math.round(priced.displayPrice * 100);
  const ratePence = Math.round(((yearly ? priced.yearlyAmount : priced.monthlyAmount) ?? 0) * 100);
  const rate = `${pounds(ratePence)} a ${yearly ? 'year' : 'month'}`;
  const days = (count) => `${count} day${count === 1 ? '' : 's'}`;
  const creditPence = replacementCreditPence({ ...credit, interval: details.interval }, ratePence);
  // Details from an older server (mid-deploy) lack the day counts; show nothing rather than NaN.
  if (!Number.isFinite(creditPence)) return null;
  const lines = [`Original cost: ${pounds(credit.paidPence)} a ${yearly ? 'year' : 'month'}`,
    `Paid until ${dayLabel(credit.paidUntil)}: ${days(credit.unusedDays)} remaining`];
  if (yearly) {
    const firstCharge = credit.firstChargeAt || priced.firstDebit;
    const label = `${rate} from ${dayLabel(firstCharge)}`;
    if (credit.cardOnly) {
      lines.push(credit.coveredDays > 0 ? `${days(credit.coveredDays)} in the new club year from ${dayLabel(firstCharge)}` : 'No days in the new club year');
      if (creditPence > 0) lines.push(`Credit: ${pounds(creditPence)} (${days(credit.coveredDays)} at ${rate})`);
      lines.push(`Cost for next year: ${pounds(Math.max(0, ratePence - creditPence))} on ${dayLabel(firstCharge)}${creditPence > 0 ? ` (${pounds(ratePence)} less credit)` : ''}`);
      return { normalPence, nowPence: 0, creditPence, label, lines };
    }
    const nowPence = gapPence({ pricePence: normalPence, yearlyPence: ratePence }, credit);
    lines.push(`Not paid into the new club year: ${days(credit.gapDays)} to cover to ${dayLabel(firstCharge)}`,
      `Cost to cover ${days(credit.gapDays)}: ${pounds(nowPence)} today (at ${rate})`,
      `Cost for next year: ${pounds(ratePence)} on ${dayLabel(firstCharge)}`);
    return { normalPence, nowPence, creditPence: 0, label, lines };
  }
  const nowPence = Math.max(0, normalPence - creditPence);
  const carryPence = creditPence - (normalPence - nowPence);
  if (creditPence > 0) {
    lines.push(`Credit: ${pounds(creditPence)} (${days(credit.unusedDays)} at ${rate})`,
      `Cost today: ${pounds(nowPence)}${normalPence ? ` (${pounds(normalPence)} less credit)` : ''}`);
    if (carryPence > 0) lines.push(`${pounds(carryPence)} more credit comes off your next payments`);
  }
  return { normalPence, nowPence, creditPence, lines };
}

/**
 * For the invitation email, from the public catalogue and volunteer tiers (with the invitation's volunteer rate when it
 * has one): the same points the link shows about the current subscription, then how the price compares.
 * `plan` is replacementCredit's, with `paidUntil` in unix seconds.
 */
export function replacementEmailDetails({ products, tiers = [], productId, plan, volunteerHours, now = new Date() }) {
  const product = products.find((candidate) => candidate.id === productId);
  if (!product) return null;
  const base = normaliseProduct(product);
  let lines = expandClubYearLines([{ ...base, clubYearChoice: defaultClubYearChoice(base, now), lineId: 'replace' }]);
  if (volunteerHours) {
    const offered = applyReplacementVolunteerPrice(lines, [{ lineIds: ['replace'] }], tiers, { productId, hours: volunteerHours, year: clubYearOf(now) }, 'replace', now);
    if (offered.lines) lines = offered.lines;
  }
  const parts = calculateCart(lines, plan.interval === 'year', null, now).items.filter((part) => part.sourceLineId === 'replace' || part.lineId === 'replace');
  const summary = replacementSummary({ interval: plan.interval, credit: { ...plan, paidUntil: new Date(plan.paidUntil * 1000).toISOString() } }, parts[0]);
  if (!summary) return null;
  return { creditPence: summary.creditPence,
    lines: [...summary.lines, ...priceChangeText('replace', { paidPence: plan.paidPence, interval: plan.interval }, pricedLinePrice(parts))] };
}
