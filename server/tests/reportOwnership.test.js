/**
 * Whose report is this (3 Dec)? Amish Kumar, male, born 1996-05-10 (30).
 * Strict: only the exact name counts as Amish's; anything less is asked once.
 * A father's report (same surname) must never be taken as Amish's.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { reportOwnership, namesMatch } = require('../modules/health-profile/services/reportOwnership');

const hp = { basic: { dateOfBirth: new Date('1996-05-10'), gender: 'male' } };
const who = (report) => reportOwnership({ reportDate: '2026-12-01', ...report }, { userName: 'Amish Kumar', hp });

test('exact name (titles, case, word order ignored) + age / gender agree: self', () => {
    for (const n of ['Amish Kumar', 'MR. AMISH KUMAR', 'Shri Amish Kumar', 'KUMAR AMISH', 'Amish', 'Mr. Amish']) {
        assert.deepEqual(who({ patientName: n, patientAge: 30, patientGender: 'M' }), { verdict: 'self', reasons: [] }, n);
    }
    assert.equal(who({ patientName: 'Amish Kumar', patientAge: 32, patientGender: 'Male' }).verdict, 'self'); // lab age within 3 y
    assert.equal(who({ patientName: 'Amish Kumar' }).verdict, 'self'); // no age / gender on the report: the exact name is enough
});

test('a name even a bit different: ask', () => {
    for (const n of ['Amish K', 'A. Kumar', 'Aamish Kumar', 'Amish Kumar Singh', 'Aamish']) {
        const r = who({ patientName: n, patientAge: 30, patientGender: 'M' });
        assert.equal(r.verdict, 'needs_confirmation', n);
    }
    assert.deepEqual(who({ patientName: 'Amish K', patientAge: 30, patientGender: 'M' }).reasons, ['name_not_exact']);
});

test('father (same surname, older), mother, sister: ask', () => {
    assert.deepEqual(who({ patientName: 'Rajesh Kumar', patientAge: 58, patientGender: 'M' }).reasons.sort(), ['age_differs', 'name_differs']);
    assert.ok(who({ patientName: 'Sunita Kumar', patientAge: 55, patientGender: 'F' }).reasons.includes('gender_differs'));
    assert.deepEqual(who({ patientName: 'A. Kumar', patientAge: 58, patientGender: 'M' }).reasons.sort(), ['age_differs', 'name_not_exact']);
});

test('exact name but age or gender differs: ask (same-name relative, or a wrong profile)', () => {
    assert.deepEqual(who({ patientName: 'Amish Kumar', patientAge: 60, patientGender: 'M' }).reasons, ['age_differs']);
    assert.deepEqual(who({ patientName: 'Amish Kumar', patientAge: 30, patientGender: 'F' }).reasons, ['gender_differs']);
});

test('no name on the report: ask', () => {
    assert.deepEqual(who({ patientAge: 30, patientGender: 'Male' }).reasons, ['no_name_on_report']);
    assert.deepEqual(who({}).reasons, ['no_name_on_report']);
});

test('only a first name in the app ("Amish"): a report for "Amish Kumar" is his; another first name is not', () => {
    const app = (report) => reportOwnership({ reportDate: '2026-12-01', patientAge: 30, patientGender: 'M', ...report }, { userName: 'Amish', hp });
    assert.equal(app({ patientName: 'Amish Kumar' }).verdict, 'self');
    assert.equal(app({ patientName: 'Amish' }).verdict, 'self');
    assert.equal(app({ patientName: 'Rajesh Kumar' }).verdict, 'needs_confirmation');
    assert.equal(app({ patientName: 'Amish Kumar', patientAge: 60 }).verdict, 'needs_confirmation'); // age still checked
});

test('name helper', () => {
    assert.equal(namesMatch('Kumar', 'Amish Kumar'), false); // surname alone
    assert.equal(namesMatch('Amish Kumar', 'Amish Kumar'), 'exact');
    assert.equal(namesMatch('A. Kumar', 'Amish Kumar'), 'partial');
    assert.equal(namesMatch('', 'Amish Kumar'), null);
});
