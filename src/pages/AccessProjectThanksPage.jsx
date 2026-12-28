import React, { useEffect, useState } from 'react';
import DonationThanks from '../components/DonationThanks';
import { pagePath } from '../utils/routes';
import { DONATION_COMPLETE_MESSAGE, DONATION_THANKS_PATH, donationAmountFrom, donationIdFrom } from '../utils/donationCheckout';
import { trackDonation } from '../utils/adConversions';

// Only the donation page that opened the checkout window listens for the hand-back.
const donationPageOpener = () => {
  try {
    const opener = window.opener;
    return opener && !opener.closed && opener.location.origin === window.location.origin
      && opener.location.pathname === pagePath('access-project-donate') ? opener : null;
  } catch {
    return null;
  }
};

export default function AccessProjectThanksPage() {
  const [donationId] = useState(() => (typeof window === 'undefined' ? null : donationIdFrom(window.location.search)));
  const [amount] = useState(() => (typeof window === 'undefined' ? null : donationAmountFrom(window.location.search)));
  const [handedBack, setHandedBack] = useState(false);

  useEffect(() => {
    window.history.replaceState(window.history.state, '', DONATION_THANKS_PATH);
    const opener = donationPageOpener();
    if (!opener) {
      // Only a real JustGiving return carries the donation ID, so a revisit or shared link is not counted.
      if (donationId) trackDonation({ donationId, amount });
      return;
    }
    opener.postMessage({ type: DONATION_COMPLETE_MESSAGE, donationId, amount }, window.location.origin);
    setHandedBack(true);
    window.close();
  }, [donationId, amount]);

  return <div className="PageFadeIn">
    <div className="SectionHero">
      {handedBack
        ? <section className="main_tile main_tile_grey"><p className="text_container">Thank you. You can close this window.</p></section>
        : <DonationThanks donationId={donationId} />}
    </div>
  </div>;
}
