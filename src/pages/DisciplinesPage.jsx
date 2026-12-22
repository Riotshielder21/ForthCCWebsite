import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { usePageContent } from '../utils/PageContentContext';
import { PAGE_TILE_GROUPS, safeTileUrl } from '../utils/pageTiles';
import EditablePage from '../components/EditablePage';
import ResponsiveImage from '../components/ResponsiveImage';
import Timetable from '../components/Timetable';

const scheduledDisciplines = new Set(['slalom', 'polo', 'sprint']);

export default function DisciplinesPage() {
  const copy = usePageContent('disciplines');
  const [whatsAppDialogOpen, setWhatsAppDialogOpen] = useState(false);
  const closeWhatsAppDialog = useRef(null);
  const existingTiles = new Map(copy.tileLayout.filter((tile) => tile.type === 'existing').map((tile) => [tile.id, tile]));

  useEffect(() => {
    if (!whatsAppDialogOpen) return undefined;
    const returnFocus = document.activeElement;
    closeWhatsAppDialog.current?.focus();
    const handleKey = (event) => {
      if (event.key === 'Escape') setWhatsAppDialogOpen(false);
      if (event.key === 'Tab') {
        const dialog = closeWhatsAppDialog.current?.closest('[role="dialog"]');
        const controls = [...(dialog?.querySelectorAll('button:not(:disabled), a[href]') || [])];
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
      returnFocus?.focus();
    };
  }, [whatsAppDialogOpen]);

  return (
    <EditablePage pageId="disciplines">
      <div className="SectionHero"><div data-tile-group="hero">
        <div className="main_tile main_tile_grey" data-tile-id="hero">
          <h1 className="page_heading_bold_1" data-content-field="title">{copy.title}</h1>
          <p className="text_container text_container_intro" data-content-field="intro">{copy.intro}</p>
          <p className="text_container SpaceT4" data-content-field="communityBody">{copy.communityBody}</p>
        </div></div>
      </div>

      <div className="SectionBottom">
        <div className="discipline_tile_grid" data-tile-group="tiles">
          {PAGE_TILE_GROUPS.disciplines.tiles.map((id) => {
            const tile = existingTiles.get(id);
            const imageUrl = safeTileUrl(tile?.imageUrl, true);
            const body = <>
              {!imageUrl && <span className="tile_eyebrow">Discipline</span>}
              <h3 className="tile_heading_bold_2" data-content-field={`${id}Title`}>{copy[`${id}Title`]}</h3>
              <p className="text_container" data-content-field={`${id}Body`}>{copy[`${id}Body`]}</p>
              {scheduledDisciplines.has(id)
                ? <a className="PrimaryActionButton" href="#timetable">See timetable</a>
                : <button className="PrimaryActionButton" type="button" onClick={() => setWhatsAppDialogOpen(true)}>Join WhatsApp chat</button>}
            </>;
            return <div key={id} className={imageUrl ? 'main_tile discipline_tile_with_image' : 'main_tile'} data-tile-id={id}>
              {imageUrl ? <>
                <ResponsiveImage className="discipline_label_image" src={imageUrl} sources={tile.imageSources} placeholder={tile.imagePlaceholder} alt={tile.alt || ''} fit="cover" />
                <div className="discipline_tile_body">{body}</div>
              </> : body}
            </div>;
          })}
        </div>
        <div id="timetable">
          <Timetable emptyMessage="No regular sessions are currently listed. Get in touch to ask about upcoming sessions." />
        </div>
      </div>

      <div className="SectionContent" data-tile-group="support">
        <div className="main_tile main_tile_grey" data-tile-id="supported">
          <span className="tile_eyebrow">Supported paddling</span>
          <h2 className="tile_heading_bold_1" data-content-field="supportedTitle">{copy.supportedTitle}</h2>
          <p className="text_container SpaceT4 SpaceB4" data-content-field="supportedBody">{copy.supportedBody}</p>
          <div className="EverythingElseActions">
            <a className="PrimaryActionButton" data-content-field="supportedCoordinatorLabel" data-link-field="supportedCoordinatorUrl" href={copy.supportedCoordinatorUrl}>{copy.supportedCoordinatorLabel}</a>
            <a className="ContentLink" data-content-field="supportedProjectLabel" data-link-field="supportedProjectUrl" href={copy.supportedProjectUrl}>{copy.supportedProjectLabel}</a>
          </div>
        </div>
      </div>
      {whatsAppDialogOpen && <div className="ReportsModalBackdrop" onMouseDown={(event) => {
        if (event.target === event.currentTarget) setWhatsAppDialogOpen(false);
      }}>
        <section className="ReportsDialog" role="dialog" aria-modal="true" aria-labelledby="whatsapp-dialog-title"
          aria-describedby="whatsapp-dialog-description">
          <div className="AdminListHeader">
            <h2 id="whatsapp-dialog-title" className="tile_heading_bold_1">Join the WhatsApp community</h2>
            <button ref={closeWhatsAppDialog} type="button" className="EditorIconButton" onClick={() => setWhatsAppDialogOpen(false)} aria-label="Close WhatsApp information">
              <X size={18} />
            </button>
          </div>
          <p id="whatsapp-dialog-description" className="text_container">
            The Forth Canoe Club WhatsApp community is private and for members. Your community join link was sent in the welcome email after you purchased membership. Once you have joined the community, you can choose which discipline chats to join.
          </p>
          <p className="text_container SpaceT4">
            <a href="/contact-us">Contact us</a> if you can&apos;t find your welcome email or need help.
          </p>
        </section>
      </div>}
    </EditablePage>
  );
}
