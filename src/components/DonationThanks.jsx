import React from 'react';

export default function DonationThanks({ donationId, headingLevel = 'h1' }) {
  const Heading = headingLevel;
  return <section className="main_tile main_tile_grey" aria-labelledby="donation-thanks-heading">
    <span className="tile_eyebrow">Forth Canoe Club SCIO · Scottish Charity SC050275</span>
    <Heading className="tile_heading_large_bold_1 SpaceT4" id="donation-thanks-heading">Thank you for supporting the Access Project</Heading>
    <p className="text_container text_container_intro SpaceB4">Your gift brings accessible paddling at Harrison Park one step closer. JustGiving will email your donation receipt.</p>
    {donationId && <p className="text_container SpaceB4">JustGiving donation reference: <strong>{donationId}</strong></p>}
    <div className="PageActions">
      <a className="PrimaryActionButton" href="/access-project">See how the project is progressing</a>
      <a className="ContentLink" href="/">Back to the club website</a>
    </div>
  </section>;
}
