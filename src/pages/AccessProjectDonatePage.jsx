import React, { useEffect, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import DonationThanks from '../components/DonationThanks';
import { usePageContent } from '../utils/PageContentContext';
import { safeTileUrl } from '../utils/contentLinks';
import {
  CHECKOUT_WINDOW_NAME, DONATION_AMOUNTS, DONATION_COMPLETE_MESSAGE, DONATION_LIMITS, donationCheckoutUrl, parseDonationAmount
} from '../utils/donationCheckout';
import { trackDonation } from '../utils/adConversions';

const CHECKOUT_WIDTH = 480;
const CHECKOUT_HEIGHT = 820;

// Small screens open popups as tabs, so they take the checkout in this tab and come back via the thank-you page.
const opensInWindow = () => !window.matchMedia('(max-width: 640px), (pointer: coarse)').matches;

function openCheckoutWindow(url) {
  const left = Math.max(0, window.screenX + (window.outerWidth - CHECKOUT_WIDTH) / 2);
  const top = Math.max(0, window.screenY + (window.outerHeight - CHECKOUT_HEIGHT) / 2);
  return window.open(url, CHECKOUT_WINDOW_NAME, `popup,width=${CHECKOUT_WIDTH},height=${CHECKOUT_HEIGHT},left=${Math.round(left)},top=${Math.round(top)}`);
}

export default function AccessProjectDonatePage() {
  const copy = usePageContent('access-project');
  const campaignUrl = safeTileUrl(copy.donateUrl);
  const [preset, setPreset] = useState(25);
  const [other, setOther] = useState('');
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [closedEarly, setClosedEarly] = useState(false);
  const [completed, setCompleted] = useState(null);
  const checkoutWindow = useRef(null);
  const returnButton = useRef(null);

  const amount = preset ?? parseDonationAmount(other);
  const checkoutUrl = campaignUrl && donationCheckoutUrl(campaignUrl, amount, typeof window === 'undefined' ? 'https://forthcanoeclub.co.uk' : window.location.origin);
  const amountLabel = amount ? `£${Number.isInteger(amount) ? amount : amount.toFixed(2)}` : '';

  useEffect(() => {
    const onMessage = (event) => {
      if (event.origin !== window.location.origin || event.data?.type !== DONATION_COMPLETE_MESSAGE) return;
      checkoutWindow.current = null;
      setCheckoutOpen(false);
      setCompleted({ donationId: event.data.donationId || null });
      if (event.data.donationId) trackDonation({ donationId: event.data.donationId, amount: parseDonationAmount(event.data.amount) });
      window.scrollTo({ top: 0 });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!checkoutOpen) return undefined;
    returnButton.current?.focus();
    const timer = window.setInterval(() => {
      if (!checkoutWindow.current?.closed) return;
      checkoutWindow.current = null;
      setCheckoutOpen(false);
      setClosedEarly(true);
    }, 500);
    return () => window.clearInterval(timer);
  }, [checkoutOpen]);

  const donate = () => {
    if (!checkoutUrl) return;
    setClosedEarly(false);
    if (opensInWindow()) {
      const opened = openCheckoutWindow(checkoutUrl);
      if (opened) {
        checkoutWindow.current = opened;
        setCheckoutOpen(true);
        return;
      }
    }
    window.location.assign(checkoutUrl);
  };

  const closeCheckout = () => {
    checkoutWindow.current?.close();
    checkoutWindow.current = null;
    setCheckoutOpen(false);
  };

  if (completed) {
    return <div className="PageFadeIn"><div className="SectionHero"><DonationThanks donationId={completed.donationId} /></div></div>;
  }

  const donateButton = campaignUrl
    ? <button type="button" className="PrimaryActionButton DonateNowAction" onClick={donate} disabled={!checkoutUrl}>
      <Lock className="IconSm" aria-hidden="true" /> {amountLabel ? `Donate ${amountLabel} now` : 'Donate now'}
    </button>
    : <p className="EditorError" role="alert">The donation link is unavailable. Please <a className="ContentLink" href="/contact-us">contact the club</a> so we can help you donate.</p>;

  return <div className="PageFadeIn">
    <div className="SectionHero">
      <section className="main_tile main_tile_grey" aria-labelledby="donate-heading">
        <span className="tile_eyebrow">Forth Canoe Club SCIO · Scottish Charity SC050275</span>
        <h1 className="tile_heading_large_bold_1 SpaceT4" id="donate-heading">Donate to the Access Project</h1>
        <p className="text_container text_container_intro SpaceB4">Today, wheelchair users at our Edinburgh canal-side club still have to be lifted in and out of their boats. Your donation helps change that, now.</p>
        {campaignUrl && <fieldset className="DonationAmounts SpaceB4">
          <legend className="FormLabel">Choose your donation</legend>
          <div className="DonationAmountGrid">
            {DONATION_AMOUNTS.map((value) => <button key={value} type="button" className="DonationAmountOption"
              aria-pressed={preset === value} onClick={() => setPreset(value)}>£{value}</button>)}
          </div>
          <label className="DonationOtherAmount">
            <span>Other amount (£)</span>
            <input className="FormInput" inputMode="decimal" placeholder="e.g. 15" value={other}
              aria-invalid={preset === null && Boolean(other) && !amount}
              onFocus={() => setPreset(null)} onChange={(event) => { setPreset(null); setOther(event.target.value); }} />
          </label>
          {preset === null && other && !amount && <p className="EditorError" role="alert">Enter an amount between £{DONATION_LIMITS.min} and £{DONATION_LIMITS.max.toLocaleString('en-GB')}.</p>}
        </fieldset>}
        {donateButton}
        {closedEarly && <p className="text_container text_container_note SpaceT4" role="status">The checkout window was closed before your donation finished. You can start again whenever you're ready.</p>}
        <p className="text_container text_container_note SpaceT4">Secure checkout by JustGiving opens over this page. Card details are entered with JustGiving, never on this website.</p>
      </section>
    </div>
    <div className="SectionBottom">
      <section className="main_tile" aria-labelledby="why-heading">
        <h2 className="tile_heading_bold_1" id="why-heading">Why we need your help now</h2>
        <p className="text_container SpaceB4">Paddling should be about what you can do, not what you can't. But without accessible launching, changing rooms and showers, too many disabled paddlers depend on others just to get on the water.</p>
        <p className="text_container SpaceB4">We have completed feasibility studies and secured over £32,000 in pledges. We are now working through surveys, designs and approvals. <strong>Building work can only start once the final funding is in place.</strong> Every donation brings that day closer.</p>
        <p className="text_container SpaceB4">Accessible facilities give paddlers back their independence, open a pathway to ParaCanoe, and make the club better for everyone who uses it.</p>
      </section>
      <section className="main_tile" aria-labelledby="gift-aid-heading">
        <h2 className="tile_heading_bold_1" id="gift-aid-heading">Make your gift go further</h2>
        <p className="text_container SpaceB4">If you are a UK taxpayer, tick Gift Aid in the checkout to boost your donation by 25% at no extra cost to you. You do not need to be a club member to give.</p>
        {donateButton}
      </section>
    </div>
    {checkoutOpen && <div className="ReportsModalBackdrop" onClick={() => checkoutWindow.current?.focus()}>
      <section className="ReportsDialog DonationCheckoutDialog" role="dialog" aria-modal="true" aria-labelledby="checkout-open-heading" onClick={(event) => event.stopPropagation()}>
        <h2 className="tile_heading_bold_1" id="checkout-open-heading">Your secure checkout is open</h2>
        <p className="text_container SpaceB4">Finish your {amountLabel} donation in the JustGiving window. This page will thank you as soon as it's done.</p>
        <div className="PageActions">
          <button type="button" className="PrimaryActionButton" ref={returnButton} onClick={() => checkoutWindow.current?.focus()}>Return to checkout</button>
          <button type="button" className="ContentLink" onClick={closeCheckout}>Cancel donation</button>
        </div>
      </section>
    </div>}
  </div>;
}
