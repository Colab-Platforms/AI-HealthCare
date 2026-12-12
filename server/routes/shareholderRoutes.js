const express = require('express');
const mongoose = require('mongoose');
const ShareholderMail = require('../models/ShareholderMail');
const { verifyUnsubscribe, escapeHtml } = require('../utils/shareholderMail');
const { apiLimiter } = require('../middleware/rateLimit');
const { protect } = require('../middleware/auth');
const shareholderOfferService = require('../services/shareholderOfferService');

const router = express.Router();

// GET /api/shareholders/me (login) — is this user a shareholder member, and is
// their Take+ running or waiting for the current plan to end? For the app banner.
router.get('/me', protect, apiLimiter, async (req, res) => {
    try {
        res.json({ success: true, data: await shareholderOfferService.getStatusForUser(req.user._id) });
    } catch (err) {
        console.error('[Shareholders] status error:', err.message);
        res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
    }
});

// Public (no login): reached from the link in the shareholder email.
//
//   GET  ?id&t           -> confirmation page. Does NOT unsubscribe: mail security
//                           scanners open every link in an email, and would
//                           otherwise unsubscribe people who never clicked.
//   GET  ?id&t&confirm=1 -> the button on that page: unsubscribes.
//   POST ?id&t           -> RFC 8058 one-click (Gmail / Yahoo "Unsubscribe" button,
//                           sent server-to-server via the List-Unsubscribe-Post header).

const page = (title, body, status = 200) => (res) => res
    .status(status)
    .set('Content-Type', 'text/html; charset=utf-8')
    .set('Cache-Control', 'no-store')
    .set('X-Robots-Tag', 'noindex')
    .send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head>
<body style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:60px auto;padding:0 20px;color:#222;line-height:1.6;">
<h2>${escapeHtml(title)}</h2>${body}</body></html>`);

const invalidLink = page('Link not valid', '<p>This unsubscribe link is invalid or incomplete. Please use the link from the latest email.</p>', 400);

const readParams = (req) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    const t = typeof req.query.t === 'string' ? req.query.t : '';
    const ok = mongoose.Types.ObjectId.isValid(id) && verifyUnsubscribe(id, t);
    return { id, t, ok };
};

// Idempotent: a second click keeps the first timestamp.
const unsubscribe = (id) => ShareholderMail.updateOne(
    { _id: id, unsubscribedAt: null },
    { $set: { unsubscribedAt: new Date() } },
);

router.get('/unsubscribe', apiLimiter, async (req, res) => {
    const { id, t, ok } = readParams(req);
    if (!ok) return invalidLink(res);
    try {
        if (req.query.confirm === '1') {
            await unsubscribe(id);
            return page('You are unsubscribed', '<p>You will not receive further shareholder emails from Take Limited.</p>')(res);
        }
        const confirmUrl = `?id=${encodeURIComponent(id)}&t=${encodeURIComponent(t)}&confirm=1`;
        return page('Unsubscribe from shareholder emails?',
            `<p>Click below to stop receiving shareholder emails from Take Limited.</p>
<p><a href="${escapeHtml(confirmUrl)}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none;border-radius:6px;">Unsubscribe</a></p>`)(res);
    } catch (err) {
        console.error('[Shareholders] unsubscribe page error:', err.message);
        return page('Something went wrong', '<p>Please try again in a few minutes.</p>', 500)(res);
    }
});

router.post('/unsubscribe', apiLimiter, async (req, res) => {
    const { id, ok } = readParams(req);
    if (!ok) return res.status(400).json({ success: false, message: 'Invalid unsubscribe link' });
    try {
        await unsubscribe(id);
        return res.json({ success: true });
    } catch (err) {
        console.error('[Shareholders] one-click unsubscribe error:', err.message);
        return res.status(500).json({ success: false, message: 'Please try again' });
    }
});

module.exports = router;
