import { welcomeEmailHtml } from './welcomeEmail.js';

const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);

// `yearly` for a yearly subscription, replaced by a yearly one; `details` are short points about the current subscription,
// its credit and the new price, as the link shows them.
export function subscriptionReplacementEmail({ names = [], link, testOnly = true, yearly = false, details = [], volunteerHours, volunteerYear, volunteeringUrl = '' }) {
  const heading = 'Update your Forth Canoe Club subscription';
  const subject = `${testOnly ? '[TEST ONLY] ' : ''}${heading}`;
  const intro = 'We are moving subscription payments to the Forth Canoe Club website. Please use the link below to review your subscription and set up your payments on the new system.';
  const instructions = `Select your replacement items, choose ${yearly ? 'yearly' : 'monthly'} payments and enter your details at checkout. The website will show the current prices and payment dates before you confirm.`;
  const existing = 'Your existing subscription remains in place unless a replacement has been confirmed and its cancellation has been verified. Please do not cancel it yourself or make a second payment if you are unsure whether checkout has completed.';
  const help = 'If you need assistance, please contact treasurer@forthcanoeclub.co.uk.';
  const volunteerText = volunteerHours ? `Your invitation includes the ${volunteerHours}-hour volunteer rate for one person until 1 March ${volunteerYear + 1}. After that, the normal price applies unless they qualify for a new volunteer benefit. This offer does not sign anyone up as a volunteer.` : '';
  const volunteerSignup = volunteerHours && volunteeringUrl ? `To find out about volunteering and sign up, visit ${volunteeringUrl}` : '';
  const action = link ? `Review your subscription: ${link}` : 'Your personal subscription link will be included in your invitation.';
  const htmlAction = link
    ? `<p style="margin:24px 0"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;background:#002147;color:#ffffff;border-radius:8px;text-decoration:none;font-weight:bold">Review your subscription</a></p>
<p style="font-size:13px;overflow-wrap:anywhere">If the button does not work, copy this address into your browser:<br><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`
    : `<p>${escapeHtml(action)}</p>`;
  const body = [
    'Dear subscriber,', intro,
    ...(names.length ? ['Your current subscription includes:', ...names.map(name => `- ${name}`)] : []),
    instructions, ...(details.length ? [details.map(line => `- ${line}`).join('\n')] : []), ...(volunteerText ? [volunteerText, volunteerSignup].filter(Boolean) : []),
    action, existing, help, 'Kind regards,\nForth Canoe Club'
  ].join('\n\n');
  const content = `<h1 style="font-size:24px;line-height:1.3;margin:0 0 24px">${heading}</h1>
<p>Dear subscriber,</p><p>${intro}</p>
${names.length ? `<p>Your current subscription includes:</p><ul>${names.map(name => `<li>${escapeHtml(name)}</li>`).join('')}</ul>` : ''}
<p>${instructions}</p>${details.length ? `<ul>${details.map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : ''}${volunteerText ? `<p>${escapeHtml(volunteerText)}</p>` : ''}
${volunteerSignup ? `<p>To find out about volunteering and sign up, <a href="${escapeHtml(volunteeringUrl)}">visit our volunteering page</a>.</p>` : ''}${htmlAction}<p>${existing}</p>
<p>If you need assistance, please contact <a href="mailto:treasurer@forthcanoeclub.co.uk">treasurer@forthcanoeclub.co.uk</a>.</p>
<p>Kind regards,<br><strong>Forth Canoe Club</strong></p>`;
  return { subject, body, html: welcomeEmailHtml(content, subject) };
}

// To the invitation's billing email when the replacement was completed with a different email.
export function replacementNewEmailNotice({ newEmail }) {
  const subject = 'Your Forth Canoe Club subscription was replaced';
  const lines = [`Your old subscription has been replaced on the club website using a different email: ${newEmail}. Receipts and the new subscription go to that address.`,
    'If this was not you or anyone you know, please contact treasurer@forthcanoeclub.co.uk straight away.'];
  const body = ['Dear subscriber,', ...lines, 'Kind regards,\nForth Canoe Club'].join('\n\n');
  const content = `<h1 style="font-size:24px;line-height:1.3;margin:0 0 24px">${subject}</h1>
<p>Dear subscriber,</p>${lines.map(line => `<p>${escapeHtml(line)}</p>`).join('')}
<p>Kind regards,<br><strong>Forth Canoe Club</strong></p>`;
  return { subject, body, html: welcomeEmailHtml(content, subject) };
}
