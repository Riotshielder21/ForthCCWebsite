import { welcomeEmailHtml } from './welcomeEmail.js';

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);

export const cancellationRequestEmail = (summary) => {
  const body = ['We have received your request to stop these subscription payments:', '', ...summary.map((line) => `- ${line}`), '',
    'The club will make the change and email you to confirm. Payments continue until then; anything taken after your request will be refunded.', '',
    'For help, contact secretary@forthcanoeclub.co.uk.'].join('\n');
  const html = welcomeEmailHtml(`<h1 style="font-size:24px;line-height:1.3;margin:0 0 16px">Request received</h1>
<p style="margin:0 0 20px">We have received your request to stop these subscription payments:</p>
<ul style="margin:0 0 24px;padding:0 0 0 22px">${summary.map((line) => `<li style="padding:0 0 8px">${escapeHtml(line)}</li>`).join('')}</ul>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;background:#eff6ff;border-left:4px solid #0b3153">
<tr><td style="padding:14px 16px"><strong>What happens next</strong><br>The club will make the change and email you to confirm. Payments continue until then; anything taken after your request will be refunded.</td></tr>
</table>
<p style="margin:0">For help, contact <a href="mailto:secretary@forthcanoeclub.co.uk" style="color:#0b3153">secretary@forthcanoeclub.co.uk</a>.</p>`,
  'We have received your request to stop subscription payments');
  return { body, html };
};

export const staffCancellationAlertEmail = ({ title, detail, orderRef, subscriptionId, email }) => {
  const body = [title, '', detail, '',
    ...(orderRef ? [`Order: ${orderRef}`] : []), ...(subscriptionId ? [`Stripe subscription: ${subscriptionId}`] : []),
    ...(email ? [`Customer: ${email}`] : []), '', 'Review it under Reports & records → Needs attention.'].join('\n');
  const fields = [
    ...(orderRef ? [['Order', orderRef]] : []),
    ...(subscriptionId ? [['Stripe subscription', subscriptionId]] : []),
    ...(email ? [['Customer', email]] : [])
  ];
  const html = welcomeEmailHtml(`<p style="margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#64748b">Staff notification</p>
<h1 style="font-size:22px;line-height:1.35;margin:0 0 20px">${escapeHtml(title)}</h1>
<div style="padding:16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;white-space:pre-line;overflow-wrap:anywhere">${escapeHtml(detail)}</div>
${fields.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0 0">
${fields.map(([label, value]) => `<tr><td style="padding:8px 12px 8px 0;border-bottom:1px solid #e2e8f0;color:#64748b;vertical-align:top">${escapeHtml(label)}</td>
<td style="padding:8px 0;border-bottom:1px solid #e2e8f0;overflow-wrap:anywhere">${escapeHtml(value)}</td></tr>`).join('')}
</table>` : ''}
<p style="margin:24px 0 0">Review it under <strong>Reports &amp; records → Needs attention</strong>.</p>`, title);
  return { body, html };
};
