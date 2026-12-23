import { analyticsAllowed } from './analyticsConsent.js';

/** The club's own Google Ads (Ad Grants) account. Labels come from Google Ads → Goals → Conversions → Tag setup. */
export const GOOGLE_ADS_ID = 'AW-18649984465';
export const ADS_CONVERSION_LABELS = {
  purchase: 'Y46OCMnPpNIdENHbgL1F',
  // "Access-Donation" conversion action; until its label is set, donations reach Google Ads only via GA4.
  donation: ''
};
export const DONATION_ITEM_NAME = 'Access Project donation';

const pounds = (value) => Math.round(Number(value) * 100) / 100;

/**
 * GA4 `purchase` parameters for a paid shop order, or null when nothing was paid. Only item names and prices are
 * sent: never people's names, emails or other receipt details.
 */
export function shopPurchaseEvent(receipt) {
  const value = pounds(receipt?.total);
  if (!receipt?.orderRef || !(value > 0)) return null;
  const lines = [...(receipt.people || []).flatMap((person) => [...(person.memberships || []), ...(person.addOns || []), ...(person.events || [])]),
    ...(receipt.otherItems || [])];
  return {
    transaction_id: String(receipt.orderRef),
    value,
    currency: 'GBP',
    items: lines.map((line) => ({ item_name: String(line.name || 'Item'), price: pounds(line.price) || 0, quantity: 1 }))
  };
}

/** GA4 `purchase` parameters for a returned JustGiving donation, or null without a usable amount. */
export function donationPurchaseEvent({ donationId, amount }) {
  const value = pounds(amount);
  if (!(value > 0)) return null;
  return {
    ...(donationId ? { transaction_id: `JG-${donationId}` } : {}),
    value,
    currency: 'GBP',
    items: [{ item_name: DONATION_ITEM_NAME, item_category: 'Donation', price: value, quantity: 1 }]
  };
}

const SENT_KEY = 'fcc-conversions-sent';
const alreadySent = (id) => {
  try { return JSON.parse(sessionStorage.getItem(SENT_KEY) || '[]').includes(id); } catch { return false; }
};
const markSent = (id) => {
  try {
    const sent = JSON.parse(sessionStorage.getItem(SENT_KEY) || '[]');
    sessionStorage.setItem(SENT_KEY, JSON.stringify([...sent, id].slice(-20)));
  } catch { /* storage blocked: Google still de-duplicates by transaction ID */ }
};

async function send(kind, event) {
  if (!event || !analyticsAllowed()) return;
  const key = event.transaction_id ? `${kind}:${event.transaction_id}` : '';
  if (key && alreadySent(key)) return;
  const { logAnalyticsEvent, googleTag } = await import('./firebase.js');
  if (!await logAnalyticsEvent('purchase', event)) return;
  const label = ADS_CONVERSION_LABELS[kind];
  const gtag = googleTag();
  if (label && gtag) {
    gtag('event', 'conversion', { send_to: `${GOOGLE_ADS_ID}/${label}`, value: event.value, currency: event.currency,
      transaction_id: event.transaction_id || '' });
  }
  if (key) markSent(key);
}

/** Records a paid shop order as a conversion, only when the visitor has allowed analytics. */
export const trackShopPurchase = (receipt) => send('purchase', shopPurchaseEvent(receipt))
  .catch((error) => console.warn('Purchase measurement was not sent:', error));

/** Records a completed Access Project donation as a conversion, only when the visitor has allowed analytics. */
export const trackDonation = (donation) => send('donation', donationPurchaseEvent(donation))
  .catch((error) => console.warn('Donation measurement was not sent:', error));
