export const ACCESS_PROJECT_CAMPAIGN_URL = 'https://www.justgiving.com/campaign/forth-access-project';
const ACCESS_PROJECT_CAMPAIGN_GUID = '4ee38311-1ab2-4066-b4e1-8370b81906ae';
export const DONATION_AMOUNTS = [10, 25, 50, 100];
export const DONATION_LIMITS = { min: 2, max: 100000 };
export const DONATION_THANKS_PATH = '/access-project-thank-you';
export const CHECKOUT_WINDOW_NAME = 'fcc-justgiving-checkout';
export const DONATION_COMPLETE_MESSAGE = 'fcc-access-project-donation-complete';
const DONATION_ID_PLACEHOLDER = 'JUSTGIVING-DONATION-ID';

/** Whole pounds or pounds and pence within JustGiving's GBP limits; anything else is null. */
export function parseDonationAmount(value) {
  const text = String(value ?? '').trim().replace(/^£\s*/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const amount = Number(text);
  return amount >= DONATION_LIMITS.min && amount <= DONATION_LIMITS.max ? amount : null;
}

/**
 * The club's own campaign uses JustGiving's Simple Donation Integration link, which pre-fills the amount and returns
 * the donor to `exitUrl` with their donation ID. Any other configured donation URL is used unchanged.
 */
export function donationCheckoutUrl(campaignUrl, amount, origin) {
  if (!campaignUrl) return null;
  if (campaignUrl.replace(/\/+$/, '') !== ACCESS_PROJECT_CAMPAIGN_URL) return campaignUrl;
  if (!amount) return null;
  const url = new URL(`https://link.justgiving.com/v1/campaign/donate/campaignGuid/${ACCESS_PROJECT_CAMPAIGN_GUID}`);
  url.searchParams.set('amount', amount.toFixed(2));
  url.searchParams.set('currency', 'GBP');
  url.searchParams.set('reference', 'AccessProjectWeb');
  url.searchParams.set('exitUrl', `${origin}${DONATION_THANKS_PATH}?amount=${amount.toFixed(2)}&jgDonationId=${DONATION_ID_PLACEHOLDER}`);
  return url.href;
}

/** The amount chosen on our donate page, carried through JustGiving's return link; the donor may change it there. */
export function donationAmountFrom(search) {
  return parseDonationAmount(new URLSearchParams(search).get('amount'));
}

/** JustGiving donation IDs are numeric; an unreplaced placeholder or anything else is ignored. */
export function donationIdFrom(search) {
  const id = new URLSearchParams(search).get('jgDonationId');
  return id && /^\d{1,20}$/.test(id) ? id : null;
}
