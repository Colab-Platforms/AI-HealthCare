const test = require('node:test');
const assert = require('node:assert/strict');
const {
    signUnsubscribe, verifyUnsubscribe, unsubscribeUrl, maskEmail, classifySendError,
} = require('../utils/shareholderMail');
const { renderShareholderAnnouncement } = require('../templates/shareholderAnnouncement');

const SECRET = 'test-secret';
const ID = '65a1b2c3d4e5f60718293a4b';

test('unsubscribe signature: valid for its id only, tamper-proof', () => {
    const sig = signUnsubscribe(ID, SECRET);
    assert.equal(verifyUnsubscribe(ID, sig, SECRET), true);
    assert.equal(verifyUnsubscribe('65a1b2c3d4e5f60718293a4c', sig, SECRET), false); // other row
    assert.equal(verifyUnsubscribe(ID, sig, 'other-secret'), false);
    assert.equal(verifyUnsubscribe(ID, `${sig}x`, SECRET), false);
    assert.equal(verifyUnsubscribe(ID, '', SECRET), false);
    assert.equal(verifyUnsubscribe(ID, undefined, SECRET), false);
});

test('unsubscribe URL: id + signature, no email, trailing slash trimmed', () => {
    const url = unsubscribeUrl('https://api.example.com/', ID, SECRET);
    assert.equal(url, `https://api.example.com/api/shareholders/unsubscribe?id=${ID}&t=${signUnsubscribe(ID, SECRET)}`);
    assert.throws(() => unsubscribeUrl('', ID, SECRET));
    assert.throws(() => unsubscribeUrl('api.example.com', ID, SECRET));
});

test('maskEmail hides the address in logs', () => {
    assert.equal(maskEmail('ramesh@gmail.com'), 'ra***@gmail.com');
    assert.equal(maskEmail('bad'), '***');
});

test('classifySendError: stop / retry / fail', () => {
    assert.equal(classifySendError({ message: '454 Throttling failure: Daily message quota exceeded.' }), 'stop');
    assert.equal(classifySendError({ message: 'Invalid login', responseCode: 535 }), 'stop');
    assert.equal(classifySendError({ message: '554 Message rejected: Email address is not verified.' }), 'stop');
    assert.equal(classifySendError({ message: '454 Throttling failure: Maximum sending rate exceeded.' }), 'retry');
    assert.equal(classifySendError({ message: 'Connection timeout', code: 'ETIMEDOUT' }), 'retry');
    assert.equal(classifySendError({ message: '421 try later', responseCode: 421 }), 'retry');
    assert.equal(classifySendError({ message: '554 Message rejected: bad recipient', responseCode: 554 }), 'fail');
});

test('template: name is HTML-escaped; no unsubscribe link in body (header only)', () => {
    const unsub = 'https://api.example.com/api/shareholders/unsubscribe?id=1&t=abc';
    const { subject, html, text } = renderShareholderAnnouncement({ greetingName: 'Ram <b>&</b> Sons', unsubscribeUrl: unsub });
    assert.ok(subject);
    assert.ok(html.includes('Dear Ram &lt;b&gt;&amp;&lt;/b&gt; Sons,'));
    assert.ok(!html.includes('<b>&</b>'));
    for (const body of [html, text]) {
        assert.ok(!/unsubscribe/i.test(body));
    }
});

test('template: T&C sits right after "Warm regards", before the bottom image', () => {
    const { CONTENT } = require('../templates/shareholderAnnouncement');
    const { html, text } = renderShareholderAnnouncement({ greetingName: null, unsubscribeUrl: 'https://x.y/u' });
    const regards = html.indexOf('Warm regards');
    const terms = html.indexOf('Terms &amp; Conditions:');
    assert.ok(regards > 0 && terms > regards && html.indexOf(CONTENT.bottomImageUrl) > terms);
    assert.ok(html.includes('registered shareholders of TAKE Limited. RESERVE15'));
    assert.ok(!/until|expir/i.test(html + text), 'no expiry wording');
    assert.ok(text.includes(`Terms & Conditions: Both offers are available`) && text.indexOf('Terms') > text.indexOf('Warm regards'));
});

test('template: TAKE Reserve content, 15% + RESERVE15 from CONTENT', () => {
    const { CONTENT } = require('../templates/shareholderAnnouncement');
    const { subject, html, text } = renderShareholderAnnouncement({ greetingName: null, unsubscribeUrl: 'https://x.y/u' });
    assert.equal(subject, 'A shareholder perk, reserved for you');
    assert.equal(CONTENT.discountPercent, 15);
    assert.equal(CONTENT.products.length, 2);
    for (const s of ['15% off eligible TAKE products', 'RESERVE15', 'TAKE Reserve', CONTENT.playStoreUrl, CONTENT.appStoreUrl,
        ...CONTENT.products.flatMap((p) => [p.name, p.url])]) {
        assert.ok(html.includes(s) && text.includes(s), s);
    }
    assert.ok(!html.includes('10%') && !text.includes('10%'));
    const imgs = html.match(/<img [^>]*>/g) || [];
    assert.equal(imgs.length, 2);
    assert.ok(imgs[0].includes(CONTENT.heroImageUrl) && imgs[1].includes(CONTENT.bottomImageUrl));
    assert.ok(html.indexOf(CONTENT.bottomImageUrl) > html.indexOf('Warm regards'), 'second image is last');
});

test('template: content complete; a bad product link blocks real send', () => {
    const { missingContent, CONTENT } = require('../templates/shareholderAnnouncement');
    const prev = { products: CONTENT.products };
    try {
        assert.deepEqual(missingContent(), []);
        CONTENT.products = [{ name: 'X', url: 'http://insecure' }];
        assert.deepEqual(missingContent(), ['products']);
    } finally {
        Object.assign(CONTENT, prev);
    }
});

test('template: no name -> "Dear Shareholder"', () => {
    const { html, text } = renderShareholderAnnouncement({ greetingName: null, unsubscribeUrl: 'https://x.y/u' });
    assert.ok(html.includes('Dear Shareholder,'));
    assert.ok(text.includes('\nDear Shareholder,\n'));
});
