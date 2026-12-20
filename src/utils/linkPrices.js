const pounds = (pence) => `£${(pence / 100).toFixed(2)}`;
const dayLabel = (date) => new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
const toPence = (pounds) => Math.round(Number(pounds || 0) * 100);
const PER = { year: ' a year', month: ' a month' };
// A club-year item is bought once a year, so a rise in its price is a rise per year.
const RISE = { year: ' a year', month: ' a month', clubYear: ' a year', once: '' };
const PREVIOUS = { replace: 'Your current price', restart: 'Your previous price', retry: 'Price on your earlier order' };
const WAS = { replace: 'your current', restart: 'your previous', retry: 'your earlier order\'s' };
// A club year's price and a yearly one are compared, as are one-off and club-year prices.
const sameInterval = (a, b) => a === b || [a, b].every((interval) => ['once', 'clubYear', 'year'].includes(interval));

/**
 * What stored order lines cost (`pricePence`, `monthlyPence`, `yearlyPence` as checkout writes them): the recurring
 * amount for a subscription, otherwise the one-off price. `interval` is year, month, clubYear or once.
 */
export const orderLinePrice = (lines) => {
  const recurring = lines.filter((line) => line.interval === 'year' ? line.yearlyPence > 0 : line.monthly && line.monthlyPence > 0);
  if (recurring.length) {
    const yearly = recurring[0].interval === 'year';
    return { paidPence: recurring.reduce((sum, line) => sum + (yearly ? line.yearlyPence : line.monthlyPence), 0), interval: yearly ? 'year' : 'month' };
  }
  return { paidPence: lines.reduce((sum, line) => sum + (line.pricePence || 0), 0), interval: lines.some((line) => line.clubYear) ? 'clubYear' : 'once' };
};

/** The ongoing price a basket line sets up, from its priced parts (see calculateCart). */
export const pricedLinePrice = (parts) => {
  if (!parts.length) return null;
  const recurring = parts.filter((part) => part.interval === 'year' ? part.yearlyAmount > 0 : part.monthlyBilling && part.monthlyAmount > 0);
  const nextYear = parts.some((part) => part.clubYearPart === 'next');
  if (recurring.length) {
    const yearly = recurring[0].interval === 'year';
    return { pence: recurring.reduce((sum, part) => sum + toPence(yearly ? part.yearlyAmount : part.monthlyAmount), 0),
      interval: yearly ? 'year' : 'month', from: recurring[0].firstDebit, nextYear,
      nowPence: parts.reduce((sum, part) => sum + toPence(part.displayPrice), 0) };
  }
  return { pence: parts.reduce((sum, part) => sum + toPence(part.displayPrice), 0), interval: parts.some((part) => part.clubYear) ? 'clubYear' : 'once', nextYear };
};

/**
 * Short lines comparing a link item's previous price with its new one, for replacement, renewal, retry and restart links.
 * The item's own label already gives the new price, so only a renewal repeats it ("Next year"). `previous` is
 * `{ paidPence, interval }`; a renewal's also has `fullPence`, this club year's undiscounted price, and its change is
 * measured from that, so a part-year or discounted payment last year does not read as a price rise.
 */
export const priceChangeText = (kind, previous, next) => {
  if (!next) return [];
  const lines = [];
  const paid = Number.isInteger(previous?.paidPence) ? previous.paidPence : null;
  const full = kind === 'renew' && Number.isInteger(previous?.fullPence) ? previous.fullPence : null;
  const recurring = PER[next.interval] && next.from ? `${pounds(next.pence)}${PER[next.interval]} from ${dayLabel(next.from)}` : '';
  // A renewal that auto-renews pays the renewal year now and the yearly price from the year after.
  const prepaid = kind === 'renew' && next.interval === 'year' && next.nowPence > 0 && recurring;
  const nextPence = prepaid ? next.nowPence : next.pence;
  const base = kind === 'renew' ? full : paid;
  const comparable = base !== null && sameInterval(previous.interval, next.interval);
  const change = !comparable ? '' : nextPence > base ? `Up ${pounds(nextPence - base)}${RISE[next.interval]}`
    : nextPence < base ? `Down ${pounds(base - nextPence)}${RISE[next.interval]}` : 'No change';
  if (kind === 'renew') {
    if (paid !== null) lines.push(`Last year: ${pounds(paid)}${full !== null && full > paid ? ` (full price ${pounds(full)})` : ''}`);
    else if (full !== null) lines.push(`This year's full price: ${pounds(full)}`);
    lines.push(`${next.nextYear ? 'Next year' : 'New price'}: ${prepaid ? `${pounds(next.nowPence)}, then ${recurring}` : recurring || pounds(next.pence)}`);
    if (change) lines.push(`${change} on this year's full price`);
  } else if (paid !== null) {
    const was = `${pounds(paid)}${PER[previous.interval] || ''}`;
    lines.push(change ? `${change} from ${WAS[kind] || WAS.retry} ${was}` : `${PREVIOUS[kind] || PREVIOUS.retry}: ${was}`);
  }
  return lines;
};
