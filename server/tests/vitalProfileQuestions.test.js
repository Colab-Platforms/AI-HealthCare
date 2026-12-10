/**
 * "Has a doctor told you ...?" from home readings (4 Dec), user Amish.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { questionsFor } = require('../modules/health-profile/services/vitalProfileQuestions');

const recent = new Date(Date.now() - 86400000);
const bp = (highReadings, status = 'high') => ({ vitalFindings: { bp: { status, avgSystolic: 150, avgDiastolic: 94, readings: 4, highReadings, lastAt: recent } } });
const keys = (list) => list.map((q) => q.key);

test('BP high with 3+ high readings -> asked; an average pulled up by 1-2 readings -> not asked', () => {
    assert.deepEqual(keys(questionsFor(bp(3))), ['hypertension']);
    assert.deepEqual(keys(questionsFor(bp(2))), []);
});

test('not asked when the profile has it, a question is open, or the user said no recently', () => {
    assert.deepEqual(keys(questionsFor({ ...bp(4), conditions: { items: [{ name: 'Hypertension', status: 'active' }] } })), []);
    assert.deepEqual(keys(questionsFor(bp(4), { openKeys: ['hypertension'] })), []);
    assert.deepEqual(keys(questionsFor(bp(4), { declinedKeys: ['hypertension'] })), []);
});

test('sugar: HbA1c 7.2 logged -> diabetes question with both options; stale BP summary -> nothing', () => {
    const q = questionsFor({ vitalFindings: { hba1c: { status: 'high', value: 7.2, recordedAt: recent } } });
    assert.deepEqual(q.map((x) => [x.key, x.options, x.basedOn.hba1c]), [['diabetes', ['Type 2 Diabetes', 'Prediabetes'], 7.2]]);
    const old = { vitalFindings: { bp: { status: 'high', avgSystolic: 150, avgDiastolic: 94, readings: 4, highReadings: 4, lastAt: new Date(Date.now() - 30 * 86400000) } } };
    assert.deepEqual(keys(questionsFor(old)), []);
});
