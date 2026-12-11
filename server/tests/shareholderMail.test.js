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

test('template: name is HTML-escaped, unsubscribe link in html and text', () => {
    const unsub = 'https://api.example.com/api/shareholders/unsubscribe?id=1&t=abc';
    const { subject, html, text } = renderShareholderAnnouncement({ greetingName: 'Ram <b>&</b> Sons', unsubscribeUrl: unsub });
    assert.ok(subject);
    assert.ok(html.includes('Dear Ram &lt;b&gt;&amp;&lt;/b&gt; Sons,'));
    assert.ok(!html.includes('<b>&</b>'));
    assert.ok(html.includes(unsub.replace(/&/g, '&amp;')));
    assert.ok(text.includes(`Unsubscribe: ${unsub}`));
});

test('template: no name -> "Dear Shareholder"', () => {
    const { html, text } = renderShareholderAnnouncement({ greetingName: null, unsubscribeUrl: 'https://x.y/u' });
    assert.ok(html.includes('Dear Shareholder,'));
    assert.ok(text.startsWith('Dear Shareholder,'));
});
