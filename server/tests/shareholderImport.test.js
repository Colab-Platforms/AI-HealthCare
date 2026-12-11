const test = require('node:test');
const assert = require('node:assert/strict');
const { buildShareholderImport, titleCase } = require('../utils/shareholderImport');
const { hashIdentifier } = require('../utils/shopifyOrder');

const SECRET = 'test-secret';
const h = (kind, v) => hashIdentifier(kind, v, SECRET);

test('same PAN across folios -> one shareholder with all emails and phones', () => {
    const { shareholders, mails } = buildShareholderImport([
        { row: 4, name: 'RAMESH KUMAR', email: 'R@Gmail.com ', phone: '9876543210', pan: 'abcde1234f' },
        { row: 5, name: 'Ramesh Kumar', email: 'r@yahoo.com', phone: '+91 98765 43210', pan: 'ABCDE1234F' },
    ], SECRET);
    assert.equal(shareholders.length, 1);
    assert.equal(shareholders[0].personKey, h('pan', 'ABCDE1234F'));
    assert.equal(shareholders[0].name, 'Ramesh Kumar');
    assert.deepEqual(shareholders[0].emailHashes.sort(), [h('email', 'r@gmail.com'), h('email', 'r@yahoo.com')].sort());
    assert.deepEqual(shareholders[0].phoneHashes, [h('phone', '9876543210')]);
    assert.deepEqual(mails.map((m) => m.email).sort(), ['r@gmail.com', 'r@yahoo.com']);
    assert.ok(mails.every((m) => m.greetingName === 'Ramesh Kumar'));
});

test('email shared by different people -> two shareholders, one mail, generic greeting', () => {
    const { shareholders, mails, stats } = buildShareholderImport([
        { row: 4, name: 'Ramesh', email: 'family@x.com', phone: '', pan: 'AAAAA1111A' },
        { row: 5, name: 'Sita', email: 'family@x.com', phone: '9123456789', pan: 'BBBBB2222B' },
    ], SECRET);
    assert.equal(shareholders.length, 2);
    assert.deepEqual(mails, [{ email: 'family@x.com', greetingName: null }]);
    assert.equal(stats.sharedEmails, 1);
});

test('nothing usable -> rejected; landline phone does not count; phone-only kept', () => {
    const { shareholders, mails, rejected, stats } = buildShareholderImport([
        { row: 4, name: 'A', email: 'not-an-email', phone: '2224567', pan: 'CCCCC3333C' },
        { row: 5, name: 'B', email: '', phone: '09988776655', pan: 'DDDDD4444D' },
        { row: 6, name: '', email: '', phone: '', pan: '' }, // blank line, ignored
    ], SECRET);
    assert.deepEqual(rejected, [{ row: 4, reason: 'no valid email or phone' }]);
    assert.equal(shareholders.length, 1);
    assert.deepEqual(shareholders[0].phoneHashes, [h('phone', '9988776655')]);
    assert.equal(mails.length, 0);
    assert.equal(stats.rows, 2);
    assert.equal(stats.phoneOnly, 1);
});

test('row without PAN groups by email', () => {
    const { shareholders } = buildShareholderImport([
        { row: 4, name: 'X', email: 'x@y.com', phone: '', pan: '' },
        { row: 5, name: 'X', email: 'X@Y.com', phone: '9876543210', pan: 'bad' },
    ], SECRET);
    assert.equal(shareholders.length, 1);
    assert.equal(shareholders[0].personKey, h('email', 'x@y.com'));
});

test('no raw PII in shareholder docs', () => {
    const { shareholders } = buildShareholderImport([
        { row: 4, name: 'Ramesh', email: 'r@gmail.com', phone: '9876543210', pan: 'ABCDE1234F' },
    ], SECRET);
    const json = JSON.stringify(shareholders);
    for (const raw of ['r@gmail.com', '9876543210', 'ABCDE1234F']) assert.ok(!json.includes(raw));
});

test('titleCase', () => {
    assert.equal(titleCase('  RAMESH   KUMAR '), 'Ramesh Kumar');
    assert.equal(titleCase("d'souza-pinto"), "D'Souza-Pinto");
});
