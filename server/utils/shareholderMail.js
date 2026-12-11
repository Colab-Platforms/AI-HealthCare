// Helpers for the shareholder announcement: signed unsubscribe links, masking
// for logs, and sorting SES errors into "retry later" vs "give up".
const crypto = require('crypto');

// Same secret as the offer hashes (already set on every server), with its own
// prefix so an unsubscribe signature can never be reused as anything else.
const getSecret = () => {
    const s = process.env.OFFER_MATCH_SECRET;
    if (!s) throw new Error('OFFER_MATCH_SECRET is not set');
    return s;
};

const signUnsubscribe = (mailId, secret = getSecret()) =>
    crypto.createHmac('sha256', secret).update(`shareholder-unsub:${mailId}`).digest('base64url');

const verifyUnsubscribe = (mailId, sig, secret = getSecret()) => {
    if (typeof mailId !== 'string' || typeof sig !== 'string' || !sig) return false;
    const expected = Buffer.from(signUnsubscribe(mailId, secret));
    const given = Buffer.from(sig);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
};

// The link carries the mail's id, never the email address itself.
const unsubscribeUrl = (baseUrl, mailId, secret) => {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(base)) throw new Error('API_PUBLIC_URL must be the public http(s) URL of the API');
    return `${base}/api/shareholders/unsubscribe?id=${mailId}&t=${signUnsubscribe(String(mailId), secret)}`;
};

// "ramesh@gmail.com" -> "ra***@gmail.com" (logs only)
const maskEmail = (email) => {
    const [user, domain] = String(email).split('@');
    if (!domain) return '***';
    return `${user.slice(0, 2)}***@${domain}`;
};

const escapeHtml = (s) => String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// SES SMTP errors:
//   'stop'  -> daily quota hit / account paused / bad credentials: stop the whole run
//   'retry' -> throttled or temporary (4xx, network): put the mail back to pending
//   'fail'  -> this address / message was rejected: mark failed
const classifySendError = (err) => {
    const msg = String(err?.message || err?.response || '');
    const code = Number(err?.responseCode) || 0;
    // "Email address is not verified" = account still in the SES sandbox: every
    // mail would fail the same way, so stop instead of marking thousands failed.
    if (/daily message quota|sending paused|account.*(paused|suspended)|not authorized|invalid login|authentication|address is not verified/i.test(msg) || code === 535) return 'stop';
    if (/throttl|maximum sending rate|rate exceeded|timeout|ECONNRESET|ETIMEDOUT|ECONNREFUSED|socket/i.test(msg) || (code >= 400 && code < 500)) return 'retry';
    return 'fail';
};

module.exports = { signUnsubscribe, verifyUnsubscribe, unsubscribeUrl, maskEmail, escapeHtml, classifySendError };
