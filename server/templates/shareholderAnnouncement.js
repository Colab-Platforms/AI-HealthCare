// Shareholder announcement email ("TAKE Reserve"). ONLY this file changes when the
// content changes: keep the function signature. Unsubscribe is sent as the
// List-Unsubscribe header (Gmail/Yahoo show their own button), not in the body.
//
// Images: top banner + bottom image, full width, never cropped.
// Images must be public https URLs (CDN / Cloudinary), never attachments.
const { escapeHtml } = require('../utils/shareholderMail');

const CONTENT = {
    subject: 'A shareholder perk, reserved for you',
    preheader: 'Get 15% off eligible TAKE products and 3 complimentary months of TAKE+.',
    couponCode: 'RESERVE15',
    discountPercent: 15, // must match the coupon config
    products: [
        { name: 'Liposomal Berberine HCl Capsules', url: 'https://shop.take.health/products/liposomal-berberine-hcl-capsules?variant=57199514222897' },
        { name: 'Quad-Mag Magnesium Tablets', url: 'https://shop.take.health/products/quad-mag-magnesium-tablets?variant=56304243507505' },
    ],
    playStoreUrl: 'https://play.google.com/store/apps/details?id=com.takehealth.app',
    appStoreUrl: 'https://apps.apple.com/in/app/take-health/id6809424667',
    websiteUrl: 'https://www.take.health/',
    supportEmail: 'support@takelimited.com',
    // Cloudinary c_limit = never crop/upscale; f_jpg so Outlook shows it too.
    heroImageUrl: 'https://res.cloudinary.com/dvgg1i1ck/image/upload/c_limit,w_1200,q_auto,f_jpg/v1797076820/WhatsApp_Image_2026-12-12_at_5.13.41_PM_1_vritzl.jpg',
    bottomImageUrl: 'https://res.cloudinary.com/dvgg1i1ck/image/upload/c_limit,w_1200,q_auto,f_jpg/v1797076820/WhatsApp_Image_2026-12-12_at_5.13.41_PM_gbgz3i.jpg',
};

const BTN = 'display:inline-block;padding:12px 20px;background:#111111;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;margin:4px 8px 4px 0;';
const LINK = 'color:#1a73e8;text-decoration:underline;font-weight:bold;';
const termsText = (c) => `Both offers are available to eligible registered shareholders of TAKE Limited. ${c.couponCode} applies to eligible TAKE product purchases and cannot be combined with other promotional offers. Complimentary TAKE+ access is subject to verification of the email address registered for your shareholding.`;
const img = (url, alt) => (url
    ? `<tr><td style="padding:0 0 24px 0;"><img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" width="536" style="display:block;width:100%;max-width:536px;height:auto;border:0;border-radius:6px;"></td></tr>`
    : '');

/**
 * @param {{ greetingName: string|null, unsubscribeUrl: string }} p
 * @returns {{ subject: string, html: string, text: string }}
 */
const renderShareholderAnnouncement = ({ greetingName, unsubscribeUrl }) => {
    const c = CONTENT;
    const h = escapeHtml;
    const name = greetingName || 'Shareholder';

    const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${h(c.subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:Arial,Helvetica,sans-serif;color:#222222;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${h(c.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:24px 0;"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:8px;padding:32px;">
<tr><td style="padding:0 0 8px 0;font-size:26px;font-weight:bold;letter-spacing:1px;">TAKE Reserve</td></tr>
<tr><td style="padding:0 0 24px 0;font-size:14px;color:#666666;">The loyalty programme for TAKE Limited shareholders</td></tr>
${img(c.heroImageUrl, 'TAKE Reserve')}
<tr><td style="font-size:16px;line-height:1.6;">
<p style="margin:0 0 16px 0;">Dear ${h(name)},</p>
<p style="margin:0 0 16px 0;">Thank you for placing your trust in TAKE Limited. Your support has helped us grow and given us the confidence to take on new work in nutrition and digital health. As we build tools that make it easier for people to understand their health and make more informed everyday choices, we want you to know how much it means to have you with us.</p>
<p style="margin:0 0 24px 0;">We’d like you to experience what you’ve helped us build. That’s why we created TAKE Reserve, with two benefits reserved for our shareholders.</p>

<p style="margin:0 0 8px 0;font-size:18px;font-weight:bold;">1. Get ${h(c.discountPercent)}% off eligible TAKE products</p>
<p style="margin:0 0 12px 0;">Enter <b>${h(c.couponCode)}</b> at checkout to claim your shareholder discount.</p>
<p style="margin:0 0 24px 0;">${c.products.map((p) => `<a href="${h(p.url)}" style="${BTN}">${h(p.name)}</a>`).join('\n  ')}</p>

<p style="margin:0 0 8px 0;font-size:18px;font-weight:bold;">2. Get 3 complimentary months of TAKE+</p>
<p style="margin:0 0 12px 0;">Explore AI-powered health report analysis, personalised nutrition and lifestyle insights, and sleep and activity tracking in the TAKE Health app.</p>
<p style="margin:0 0 12px 0;">To activate your subscription, download the app and sign in with <b>the email address registered for your TAKE Limited shareholding</b>.</p>
</td></tr>
<tr><td style="font-size:16px;line-height:1.6;">
<p style="margin:0 0 24px 0;">
  <a href="${h(c.playStoreUrl)}" style="${BTN}">Download on Google Play</a>
  <a href="${h(c.appStoreUrl)}" style="${BTN}">Download on the App Store</a>
</p>
<p style="margin:0 0 16px 0;">If you need help claiming either benefit, write to us at <a href="mailto:${h(c.supportEmail)}" style="${LINK}">${h(c.supportEmail)}</a>.</p>
<p style="margin:0 0 16px 0;">Thank you for helping us get here. We’re glad to have you with us for what comes next.</p>
<p style="margin:0 0 24px 0;">Warm regards,<br>Team TAKE Limited<br><a href="${h(c.websiteUrl)}" style="${LINK}">TAKE Health</a></p>
</td></tr>
<tr><td style="font-size:12px;line-height:1.5;color:#777777;border-top:1px solid #eeeeee;padding:16px 0 24px 0;">
<b>Terms &amp; Conditions:</b> ${h(termsText(c))}
</td></tr>
${img(c.bottomImageUrl, 'TAKE Reserve')}
</table></td></tr></table>
</body></html>`;

    const text = [
        'TAKE Reserve',
        'The loyalty programme for TAKE Limited shareholders',
        '',
        `Dear ${name},`,
        '',
        'Thank you for placing your trust in TAKE Limited. Your support has helped us grow and given us the confidence to take on new work in nutrition and digital health. As we build tools that make it easier for people to understand their health and make more informed everyday choices, we want you to know how much it means to have you with us.',
        '',
        'We’d like you to experience what you’ve helped us build. That’s why we created TAKE Reserve, with two benefits reserved for our shareholders.',
        '',
        `1. Get ${c.discountPercent}% off eligible TAKE products`,
        `Enter ${c.couponCode} at checkout to claim your shareholder discount.`,
        ...c.products.map((p) => `${p.name}: ${p.url}`),
        '',
        '2. Get 3 complimentary months of TAKE+',
        'Explore AI-powered health report analysis, personalised nutrition and lifestyle insights, and sleep and activity tracking in the TAKE Health app.',
        'To activate your subscription, download the app and sign in with the email address registered for your TAKE Limited shareholding.',
        `Google Play: ${c.playStoreUrl}`,
        `App Store: ${c.appStoreUrl}`,
        '',
        `If you need help claiming either benefit, write to us at ${c.supportEmail}.`,
        '',
        'Thank you for helping us get here. We’re glad to have you with us for what comes next.',
        '',
        'Warm regards,',
        'Team TAKE Limited',
        `TAKE Health: ${c.websiteUrl}`,
        '',
        `Terms & Conditions: ${termsText(c)}`,
    ].join('\n');

    return { subject: c.subject, html, text };
};

// What still blocks a real send (the --test-to sample is allowed anyway).
const missingContent = () => [
    ...['couponCode', 'playStoreUrl', 'appStoreUrl'].filter((k) => !CONTENT[k] || /TODO/i.test(CONTENT[k])),
    ...(CONTENT.products.length && CONTENT.products.every((p) => p.name && /^https:\/\//.test(p.url)) ? [] : ['products']),
];

module.exports = { renderShareholderAnnouncement, missingContent, CONTENT };
