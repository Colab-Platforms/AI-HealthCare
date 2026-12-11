// Shareholder announcement email. ONLY this file changes when the final content
// arrives: keep the function signature and the unsubscribe footer.
//
// TODO(content): replace the placeholder copy, store links, coupon code and the
// registered office address once management finalises them.
const { escapeHtml } = require('../utils/shareholderMail');

const CONTENT = {
    subject: 'A note for Take Limited shareholders',               // TODO(content)
    playStoreUrl: 'https://play.google.com/store/apps/details?id=TODO', // TODO(content)
    appStoreUrl: 'https://apps.apple.com/app/TODO',                // TODO(content)
    couponCode: 'TODO',                                            // TODO(content)
    companyAddress: 'Take Limited, <registered office address>',   // TODO(content)
};

/**
 * @param {{ greetingName: string|null, unsubscribeUrl: string }} p
 * @returns {{ subject: string, html: string, text: string }}
 */
const renderShareholderAnnouncement = ({ greetingName, unsubscribeUrl }) => {
    const name = greetingName ? greetingName : 'Shareholder';
    const h = escapeHtml;

    const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;color:#222;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f5;padding:24px 0;"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:8px;padding:32px;">
<tr><td style="font-size:16px;line-height:1.6;">
<p>Dear ${h(name)},</p>
<p>[Placeholder] Message to shareholders about the Take app goes here.</p>
<p>[Placeholder] As a shareholder you get 3 months of Take+ free when you sign up with <b>this same email address</b>, and 10% off Berberine with code <b>${h(CONTENT.couponCode)}</b>.</p>
<p>
  <a href="${h(CONTENT.playStoreUrl)}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none;border-radius:6px;margin:4px 8px 4px 0;">Get it on Google Play</a>
  <a href="${h(CONTENT.appStoreUrl)}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none;border-radius:6px;margin:4px 0;">Download on the App Store</a>
</p>
<p>Regards,<br>Take Limited</p>
</td></tr>
<tr><td style="font-size:12px;line-height:1.5;color:#777;border-top:1px solid #eee;padding-top:16px;">
You are receiving this email as a registered shareholder of Take Limited.<br>
${h(CONTENT.companyAddress)}<br>
<a href="${h(unsubscribeUrl)}" style="color:#777;">Unsubscribe</a> from shareholder emails.
</td></tr>
</table></td></tr></table>
</body></html>`;

    const text = [
        `Dear ${name},`,
        '',
        '[Placeholder] Message to shareholders about the Take app goes here.',
        `[Placeholder] Sign up with this same email address for 3 months of Take+ free. 10% off Berberine with code ${CONTENT.couponCode}.`,
        '',
        `Google Play: ${CONTENT.playStoreUrl}`,
        `App Store: ${CONTENT.appStoreUrl}`,
        '',
        'Regards,',
        'Take Limited',
        '',
        '---',
        'You are receiving this email as a registered shareholder of Take Limited.',
        CONTENT.companyAddress,
        `Unsubscribe: ${unsubscribeUrl}`,
    ].join('\n');

    return { subject: CONTENT.subject, html, text };
};

module.exports = { renderShareholderAnnouncement, CONTENT };
