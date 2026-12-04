/**
 * "Has a doctor told you that you have diabetes?" questions from a report (4 Dec).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { suggestionsFor } = require('../modules/health-profile/services/labProfileSuggestions');

const f = (key, status, reportId = 'r1') => ({ key, name: key, value: 1, unit: '', status, reportId, trend: 'new' });
const hp = (items, conditions = []) => ({ labFindings: { items }, conditions: { state: conditions.length ? 'has_items' : 'none', items: conditions.map((name) => ({ name, status: 'active' })) } });

test('high HbA1c, no diabetes in the profile: asks, with both options', () => {
    const [s] = suggestionsFor(hp([f('HbA1c', 'high')]), 'r1');
    assert.equal(s.key, 'diabetes');
    assert.deepEqual(s.options, ['Type 2 Diabetes', 'Prediabetes']);
    assert.match(s.question.hinglish, /doctor ne kaha/);
});

test('already in the profile, or said "no" recently: not asked', () => {
    assert.deepEqual(suggestionsFor(hp([f('HbA1c', 'high')], ['Type 2 Diabetes']), 'r1'), []);
    assert.deepEqual(suggestionsFor(hp([f('HbA1c', 'high')]), 'r1', { declinedKeys: ['diabetes'] }), []);
});

test('only what THIS report found; one question per condition', () => {
    assert.deepEqual(suggestionsFor(hp([f('HbA1c', 'high', 'old')]), 'r1'), []);
    const out = suggestionsFor(hp([f('LDL Cholesterol', 'high'), f('Triglycerides', 'high'), f('HbA1c', 'high')]), 'r1');
    assert.deepEqual(out.map((s) => s.key).sort(), ['cholesterol', 'diabetes']);
});

test('thyroid side from TSH; low hemoglobin -> anaemia; vitamin D / CK never a condition', () => {
    assert.deepEqual(suggestionsFor(hp([f('TSH', 'high')]), 'r1')[0].options, ['Hypothyroidism']);
    assert.deepEqual(suggestionsFor(hp([f('TSH', 'low')]), 'r1')[0].options, ['Hyperthyroidism']);
    assert.deepEqual(suggestionsFor(hp([f('Free T4', 'low')]), 'r1'), []);
    assert.equal(suggestionsFor(hp([f('Hemoglobin', 'low')]), 'r1')[0].key, 'anaemia');
    assert.deepEqual(suggestionsFor(hp([f('Vitamin D', 'low'), f('CPK', 'high')]), 'r1'), []);
});
