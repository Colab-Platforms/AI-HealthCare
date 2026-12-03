/**
 * Workout do / don't from the user's own lab results (3 Dec), user Amish.
 * Through the real exerciseRules.checkExercise + exerciseFacts (exercise log / precheck).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkExercise, exerciseFacts } = require('../modules/health-profile/services/activityGuard/exerciseRules');

const recent = new Date(Date.now() - 10 * 86400000);
const finding = (key, value, status, extra = {}) => ({ key, name: key, value, unit: '', status, reportDate: recent, trend: 'new', ...extra });
const hp = (...items) => ({ basic: { age: 30 }, labFindings: { items } });
const labs = (profile, activity) => checkExercise({ duration: 40, intensity: 'moderate', ...activity }, exerciseFacts(profile)).filter((a) => a.code === 'exercise_lab');

test('hemoglobin low: HIIT and a long run warn; a walk or yoga does not', () => {
    const p = hp(finding('Hemoglobin', 10, 'low'));
    const [a] = labs(p, { activityType: 'hiit', intensity: 'high' });
    assert.equal(a.detail.group, 'hemoglobin');
    assert.match(a.text.hinglish, /Hemoglobin 10 \(low\)/);
    assert.match(a.text.hinglish, /chakkar/);
    assert.equal(labs(p, { activityType: 'running', duration: 70 }).length, 1);
    assert.deepEqual(labs(p, { activityType: 'walking', intensity: 'low' }), []);
    assert.deepEqual(labs(p, { activityType: 'yoga', intensity: 'low' }), []);
});

test('CK high: weights warn (rest 2-3 days); worsening -> important + doctor', () => {
    const [a] = labs(hp(finding('CPK', 900, 'high')), { activityType: 'weightlifting' });
    assert.equal(a.detail.group, 'ck');
    assert.match(a.text.english, /Rest 2-3 days/);
    const [w] = labs(hp(finding('CPK', 1500, 'high', { trend: 'worsening' })), { activityType: 'gym_strength', intensity: 'high' });
    assert.equal(w.level, 'important');
    assert.match(w.text.hinglish, /doctor se zaroor/);
});

test('potassium high or low + hard workout; TSH low + hard workout; TSH high does not', () => {
    assert.equal(labs(hp(finding('Potassium', 3.0, 'low')), { activityType: 'running', intensity: 'high' })[0].detail.group, 'potassium');
    assert.equal(labs(hp(finding('Potassium', 5.9, 'high')), { activityType: 'hiit', intensity: 'high' }).length, 1);
    assert.equal(labs(hp(finding('TSH', 0.1, 'low')), { activityType: 'hiit', intensity: 'high' })[0].detail.group, 'thyroid');
    assert.deepEqual(labs(hp(finding('TSH', 7, 'high')), { activityType: 'hiit', intensity: 'high' }), []);
});

test('no lab findings / an unrelated marker: nothing', () => {
    assert.deepEqual(labs({ basic: { age: 30 } }, { activityType: 'hiit', intensity: 'high' }), []);
    assert.deepEqual(labs(hp(finding('Uric Acid', 8.5, 'high')), { activityType: 'hiit', intensity: 'high' }), []);
});
