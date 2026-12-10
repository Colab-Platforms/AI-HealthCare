/**
 * Daily water goal from HealthProfile (2 Dec): one resolver for score,
 * insights, coach, dashboard and the goals API. Amish in several shapes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { waterTargets } = require('../modules/health-profile/services/waterTargets');
const { findLabelProblems } = require('../services/insightTextRules');
const { fallbackInsight } = require('../services/insightFallback');
const { computeTargets, formatTargets } = require('../modules/ai-coach/context/targets');
const { categorize } = (() => { try { return require('../services/insightCategories'); } catch { return {}; } })();

const NOW = new Date('2026-12-02T06:00:00Z');
const list = (items) => ({ state: 'present', items });
const amish = (extra = {}) => ({ basic: { age: 30, gender: 'male' }, lifestyle: { activityLevel: 'lightly_active' }, goals: {}, ...extra });
const w = (hp) => waterTargets(hp, { now: NOW });

test('recommendation by gender, age and activity; own goal wins', () => {
    assert.deepEqual([w(amish()).goalMl, w(amish()).source], [2000, 'default']);
    assert.equal(w(amish({ basic: { age: 30, gender: 'female' } })).goalMl, 1600);
    assert.equal(w(amish({ basic: { age: 30, gender: 'female' }, lifestyle: { activityLevel: 'very active' } })).goalMl, 2100);
    assert.equal(w(amish({ lifestyle: { activityLevel: 'moderately_active' } })).goalMl, 2250);
    assert.equal(w(amish({ basic: { age: 7, gender: 'male' }, lifestyle: {} })).goalMl, 1200);
    assert.equal(w(amish({ basic: { age: 11, gender: 'male' }, lifestyle: {} })).goalMl, 1700);
    assert.equal(w({}).goalMl, 1800); // nothing known
    assert.deepEqual([w(amish({ goals: { waterMlPerDay: 3000 } })).goalMl, w(amish({ goals: { waterMlPerDay: 3000 } })).source], [3000, 'user_goal']);
});

test('fluid limit (heart failure / CKD ...): no number of our own, a doctor note; kidney stones are not a limit', () => {
    const hf = w(amish({ conditions: list([{ name: 'Heart failure', status: 'active' }]) }));
    assert.deepEqual([hf.goalMl, hf.source, hf.fluidRestricted], [null, 'doctor_limit', true]);
    assert.match(hf.notes[0].english, /doctor/);
    const own = w(amish({ goals: { waterMlPerDay: 1500 }, conditions: list([{ name: 'CKD stage 4' }]) }));
    assert.deepEqual([own.goalMl, own.source, own.fluidRestricted], [1500, 'user_goal', true]); // the limit the user typed in
    assert.equal(w(amish({ conditions: list([{ name: 'Heart failure', status: 'resolved' }]) })).fluidRestricted, false);
    assert.equal(w(amish({ conditions: list([{ name: 'Kidney stones' }]) })).fluidRestricted, false);
});

test('insight: with a fluid limit the water band is "doctor_limit", and "drink more" text is rejected', () => {
    const labels = { dayStatus: 'day_in_progress', stepsVsGoal: 'low', meals: 'one_meal', water: 'doctor_limit' };
    const bad = { title: 'Your day', description: 'Steps are low so far. Keep a bottle nearby and sip water through the day.', summary: 'Your day' };
    assert.ok(findLabelProblems(bad, labels, 'overall').some((p) => /fluid limit/.test(p)));
    const card = fallbackInsight('overall', labels);
    assert.doesNotMatch(card.description, /water|sip|drink/i);
    assert.deepEqual(findLabelProblems(card, labels, 'overall').filter((p) => /fluid/.test(p)), []);
    // no limit: water advice is fine
    assert.deepEqual(findLabelProblems(bad, { ...labels, water: 'low' }, 'overall').filter((p) => /fluid/.test(p)), []);
});

test('coach: the profile goal, and with a fluid limit no water target, only the note', () => {
    const t = computeTargets({ user: { profile: { age: 30 } }, healthGoal: null, dietPlan: null, today: null, water: w(amish({ basic: { age: 30, gender: 'female' } })) });
    assert.equal(t.targets.waterMl, 1600);
    const r = computeTargets({ user: { profile: { age: 30 } }, healthGoal: null, dietPlan: null, today: null, water: w(amish({ conditions: list([{ name: 'Heart failure' }]) })) });
    assert.equal(r.targets.waterMl, null);
    const text = formatTargets(r);
    assert.doesNotMatch(text, /water \d+ ml/);
    assert.match(text, /App water note \(never suggest drinking more\)/);
});
