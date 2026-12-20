import React, { useState } from 'react';
import { Mail, MapPin, ExternalLink, Facebook, Instagram } from 'lucide-react';
import contactMapPreview from '../assets/contact-map-preview.jpg';
import { usePageContent } from '../utils/PageContentContext';
import { emailHref } from '../utils/contentLinks';
import EditablePage from '../components/EditablePage';
import ContactForms from '../components/ContactForms';

// Google Maps sets its own cookies, so the embed loads only when the visitor asks for it.
function ContactMap({ address }) {
  const [showMap, setShowMap] = useState(false);
  const place = address.split('\n').map((line) => line.trim()).filter(Boolean).join(', ');
  if (!place) return null;
  return (
    <div className="ContactMap">
      {showMap
        ? <iframe title={`Map of ${place}`} src={`https://www.google.com/maps?q=${encodeURIComponent(place)}&output=embed`}
          loading="lazy" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen />
        : <div className="ContactMapPlaceholder">
          <img className="ContactMapPreview" src={contactMapPreview}
            alt="Map showing Harrison Park, Harrison Rd, Polwarth Terrace and Ashley Terrace, with Forth Canoe Club marked." />
          <div className="ContactMapConsent">
            <p>The interactive map loads from Google, which may set cookies.</p>
            <button type="button" className="PrimaryActionButtonCompact" onClick={() => setShowMap(true)}>Show interactive map</button>
          </div>
        </div>}
    </div>
  );
}

export default function ContactUsPage() {
  const copy = usePageContent('contact');
  const addressLines = copy.address.split('\n').filter(Boolean);
  return (
    <EditablePage pageId="contact">
      <div className="SectionHero"><div data-tile-group="hero">
        <div className="main_tile main_tile_grey" data-tile-id="hero">
          <h1 className="page_heading_bold_1" data-content-field="title">{copy.title}</h1>
          <p className="text_container text_container_intro" data-content-field="intro">{copy.intro}</p>
        </div></div>
      </div>

      <div className="SectionBottom">
        <div className="tile_grid_two" data-tile-group="tiles">
          <div className="tile_width_full main_tile" data-tile-id="address">
            <div className="EyebrowRow">
              <MapPin className="IconMd IconAccent" />
              <span className="tile_eyebrow" data-content-field="addressEyebrow">{copy.addressEyebrow}</span>
            </div>
            <h3 className="tile_heading_bold_2" data-content-field="addressTitle">{copy.addressTitle}</h3>
            <div className="ContactAddressLayout">
              <p className="text_container">
                <span className="AdminPreserveLines" data-content-field="address">{addressLines.map((line) => <React.Fragment key={line}>{line}<br /></React.Fragment>)}</span><br />
                <a data-link-field="mapUrl" href={copy.mapUrl} target="_blank" rel="noreferrer" className="ContentLink">
                  <span data-content-field="mapAction">{copy.mapAction}</span> →
                </a>
              </p>
              <ContactMap address={copy.address} />
            </div>
          </div>

          <div className="main_tile" data-tile-id="email">
            <div className="EyebrowRow">
              <Mail className="IconMd IconAccent" />
              <span className="tile_eyebrow" data-content-field="emailEyebrow">{copy.emailEyebrow}</span>
            </div>
            <h3 className="tile_heading_bold_2" data-content-field="emailTitle">{copy.emailTitle}</h3>
            <p className="text_container"><a data-content-field="emailAddress" href={emailHref(copy.emailAddress)}>{copy.emailAddress}</a><br /><br /><span data-content-field="responseTime">{copy.responseTime}</span></p>
          </div>

          <div className="main_tile" data-tile-id="social">
            <div className="EyebrowRow">
              <ExternalLink className="IconMd IconAccent" />
              <span className="tile_eyebrow" data-content-field="socialEyebrow">{copy.socialEyebrow}</span>
            </div>
            <h3 className="tile_heading_bold_2" data-content-field="socialTitle">{copy.socialTitle}</h3>
            <div className="SocialLinks">
              <a data-link-field="facebookUrl" href={copy.facebookUrl} target="_blank" rel="noreferrer">
                <Facebook className="IconMd" aria-hidden="true" />
                <span data-content-field="facebookLabel">{copy.facebookLabel}</span>
              </a>
              <a data-link-field="instagramUrl" href={copy.instagramUrl} target="_blank" rel="noreferrer">
                <Instagram className="IconMd" aria-hidden="true" />
                <span data-content-field="instagramLabel">{copy.instagramLabel}</span>
              </a>
            </div>
          </div>
        </div>
      </div>

      <div className="SectionContent"><div data-tile-group="support">
        <div className="main_tile" data-tile-id="support">
          <h3 className="tile_heading_bold_1" data-content-field="supportTitle">{copy.supportTitle}</h3>
          <p className="text_container SpaceB3" data-content-field="supportBody">{copy.supportBody}</p>
          <p className="text_container text_container_strong"><a data-content-field="supportEmail" href={emailHref(copy.supportEmail)}>{copy.supportEmail}</a></p>
        </div></div>
      </div>
      <ContactForms />
    </EditablePage>
  );
}
