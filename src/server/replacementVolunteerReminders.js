import { Timestamp } from 'firebase-admin/firestore';
import { clubYearOf } from '../utils/clubYear.js';
import { volunteerYear } from '../utils/volunteering.js';
import { normalEmailBlocked, suppressesNormalEmail } from './emailSuppression.js';

const escape = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);

/** Reminds migration-offer recipients without creating or confirming a volunteer record. */
export async function sendReplacementVolunteerReminders(db, { now, round, siteUrl, sendEmail }) {
  const renewalYear = clubYearOf(now) + 1;
  const key = `${renewalYear}-${round}`;
  let emails = 0;
  let failures = 0;
  const subscriptions = await db.collection('subscriptions').where('status', '==', 'active').get();
  for (const document of subscriptions.docs) {
    try {
      const record = document.data();
      const candidates = (record.items || []).filter((item) => item.status === 'active' && !item.cancelScheduledAt
        && item.replacementVolunteerYear === renewalYear - 1 && [20, 40].includes(item.replacementVolunteerHours)
        && item.membershipIds?.length === 1);
      if (!candidates.length || !record.email || record.cancelAt || suppressesNormalEmail(record)) continue;
      const ids = [...new Set(candidates.flatMap((item) => item.membershipIds))];
      const members = await db.getAll(...ids.map((id) => db.collection('memberships').doc(id)));
      if (members.some((member) => !member.exists)) throw new Error('A replacement-offer holder could not be found.');
      const byId = new Map(members.map((member) => [member.id, member.data()]));
      const due = candidates.filter((item) => !volunteerYear(byId.get(item.membershipIds[0]), renewalYear));
      if (!due.length || await normalEmailBlocked(db, record.email, { subscriptionId: document.id, membershipIds: ids })) continue;
      const claim = await db.runTransaction(async (tx) => {
        const current = (await tx.get(document.ref)).data();
        if (!current || current.status !== 'active' || current.cancelAt || current.email !== record.email || suppressesNormalEmail(current)
          || !due.some((item) => (current.items || []).some((entry) => entry.lineId === item.lineId && entry.status === 'active'
            && !entry.cancelScheduledAt && entry.replacementVolunteerYear === item.replacementVolunteerYear
            && entry.membershipIds?.length === 1 && entry.membershipIds[0] === item.membershipIds[0]))) return 'skip';
        const marks = current.replacementVolunteerReminders || {};
        if (Object.values(marks).some((mark) => mark.status === 'dispatching' || mark.status === 'needs-review')) return 'review';
        if (marks[key]) return 'skip';
        tx.update(document.ref, { replacementVolunteerReminders: { ...marks, [key]: { status: 'dispatching', at: Timestamp.fromDate(now) } } });
        return 'send';
      });
      if (claim === 'skip') continue;
      if (claim === 'review') throw new Error('An earlier reminder send needs staff review before another is sent.');
      try {
        const url = new URL('/volunteering', siteUrl).href;
        const subject = 'Your subscription volunteer rate ends on 1 March';
        const message = `The temporary volunteer rate from your subscription transfer ends on 1 March ${renewalYear}. `
          + 'The normal price applies after that unless the subscription holder qualifies for a volunteer benefit for the new club year. '
          + 'If they would like to volunteer, they can find out more and sign up on our volunteering page. '
          + 'The transfer offer did not sign them up or record them as a volunteer.';
        const sent = await sendEmail({ to: record.email, subject, body: `${message}\n\n${url}\n\nForth Canoe Club`,
          html: `<p>${escape(message)}</p><p><a href="${escape(url)}">Find out about volunteering</a></p><p>Forth Canoe Club</p>`,
          record: { kind: 'subscription-volunteer-migration-reminder', subscriptionId: document.id, membershipIds: ids, renewalYear } });
        if (!sent) throw new Error('Email was not sent.');
        await document.ref.update({ [`replacementVolunteerReminders.${key}.status`]: 'sent' });
        emails += 1;
      } catch (error) {
        await document.ref.update({ [`replacementVolunteerReminders.${key}.status`]: 'needs-review' });
        throw error;
      }
    } catch (error) {
      failures += 1;
      console.error('Could not send migration volunteer reminder for %s: %s', document.id, error.message);
    }
  }
  return { emails, failures };
}
