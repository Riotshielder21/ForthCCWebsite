import { clubYearLabel, londonMidnight } from './clubYear.js';

export const membershipRenewalGraceEnd = (renewalYear) => londonMidnight(renewalYear, 3, 1);

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);

export const membershipRenewalFailureEmail = ({ renewalYear, graceEnd, membershipUrl, contact }) => {
  const date = graceEnd.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
  const subject = 'Your Forth Canoe Club membership renewal payment failed';
  const body = [
    `We could not collect your membership renewal payment for club year ${clubYearLabel(renewalYear)}.`,
    `Your one-month grace period ended on ${date}, so your membership access has now ended.`,
    `To renew your membership, visit ${membershipUrl}.`,
    `Questions? Contact ${contact}.`
  ].join('\n\n');
  const html = `<p>We could not collect your membership renewal payment for club year ${escapeHtml(clubYearLabel(renewalYear))}.</p>`
    + `<p>Your one-month grace period ended on ${escapeHtml(date)}, so your membership access has now ended.</p>`
    + `<p><a href="${escapeHtml(membershipUrl)}">Renew your membership</a>.</p>`
    + `<p>Questions? Contact ${escapeHtml(contact)}.</p>`;
  return { subject, body, html };
};
