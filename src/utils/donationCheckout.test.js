import assert from 'node:assert/strict';
import test from 'node:test';
import { ACCESS_PROJECT_CAMPAIGN_URL, donationAmountFrom, donationCheckoutUrl, donationIdFrom, parseDonationAmount } from './donationCheckout.js';

test('donation amounts accept pounds and pence within JustGiving limits only', () => {
  assert.equal(parseDonationAmount('25'), 25);
  assert.equal(parseDonationAmount(' £12.50 '), 12.5);
  for (const value of ['', '1.99', '100000.01', '10.505', '-5', 'ten', '1e3']) assert.equal(parseDonationAmount(value), null, value);
});

test('the campaign checkout pre-fills the amount and returns to the thank-you page with the donation ID', () => {
  const url = new URL(donationCheckoutUrl(`${ACCESS_PROJECT_CAMPAIGN_URL}/`, 25, 'https://forthcanoeclub.co.uk'));
  assert.equal(url.origin + url.pathname, 'https://link.justgiving.com/v1/campaign/donate/campaignGuid/4ee38311-1ab2-4066-b4e1-8370b81906ae');
  assert.equal(url.searchParams.get('amount'), '25.00');
  assert.equal(url.searchParams.get('currency'), 'GBP');
  assert.equal(url.searchParams.get('exitUrl'), 'https://forthcanoeclub.co.uk/access-project-thank-you?amount=25.00&jgDonationId=JUSTGIVING-DONATION-ID');
  assert.equal(donationCheckoutUrl(ACCESS_PROJECT_CAMPAIGN_URL, null, 'https://forthcanoeclub.co.uk'), null);
  assert.equal(donationCheckoutUrl('https://www.justgiving.com/campaign/other', 25, 'https://x'), 'https://www.justgiving.com/campaign/other');
});

test('only numeric JustGiving donation IDs are shown', () => {
  assert.equal(donationIdFrom('?jgDonationId=123456789'), '123456789');
  assert.equal(donationIdFrom('?jgDonationId=JUSTGIVING-DONATION-ID'), null);
  assert.equal(donationIdFrom('?jgDonationId=<script>'), null);
  assert.equal(donationIdFrom(''), null);
});

test('the returned donation amount is read only when it is a valid donation amount', () => {
  assert.equal(donationAmountFrom('?amount=25.00&jgDonationId=1'), 25);
  for (const search of ['', '?amount=0', '?amount=abc', '?amount=1e3']) assert.equal(donationAmountFrom(search), null, search);
});
