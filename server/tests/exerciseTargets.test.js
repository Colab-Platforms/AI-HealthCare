/**
 * Weekly exercise targets from HealthProfile (2 Dec): one resolver for every
 * screen. Amish: 30, male, 170 cm, desk job.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { exerciseTargets } = require('../modules/health-profile/services/exerciseTargets');
const { fitnessGoalFromProfile } = require('../modules/health-profile/services/goalReader');
const { checkPace, computeTargets } = require('../modules/health-profile/services/goalTargets');

const NOW = new Date('2026-12-02T06:00:00Z');
const amish = (goals = {}, targets = {}, basic = { age: 30, gender: 'male' }) => ({
    basic,
    body: { heightCm: 170, weightKg: 50 },
    lifestyle: { profession: 'desk_job', activityLevel: 'lightly_active' },
    goals,
    targets,
});
const mins = (t) => [t.cardioMinutesPerWeek, t.strengthMinutesPerWeek, t.activeMinutesPerWeek, t.source];

test('A. no own minutes: recommendation by goal', () => {
    assert.deepEqual(mins(exerciseTargets(amish({}, { goalType: 'maintain' }), NOW)), [150, 60, 210, 'default']);
    assert.deepEqual(mins(exerciseTargets(amish({}, { goalType: 'weight_gain' }), NOW)), [150, 60, 210, 'default']);
    const loss = exerciseTargets(amish({}, { goalType: 'weight_loss' }), NOW);
    assert.deepEqual(mins(loss), [150, 60, 210, 'default']);
    assert.match(loss.note, /strength/);
    assert.deepEqual(mins(exerciseTargets(amish({ fitnessFocus: ['muscle'] }, { goalType: 'muscle_gain' }), NOW)), [60, 120, 180, 'default']);
});

test('recomp (maintain + muscle) gets the muscle split, like its protein', () => {
    assert.deepEqual(mins(exerciseTargets(amish({ weightDirection: 'maintain', fitnessFocus: ['muscle'] }, { goalType: 'maintain' }), NOW)), [60, 120, 180, 'default']);
});

test('B. own 200 min/week wins, split by focus', () => {
    assert.deepEqual(mins(exerciseTargets(amish({ weeklyActiveMinutes: 200, fitnessFocus: ['muscle'] }), NOW)), [67, 133, 200, 'user_goal']);
    assert.deepEqual(mins(exerciseTargets(amish({ weeklyActiveMinutes: 200, fitnessFocus: ['endurance'] }), NOW)), [150, 50, 200, 'user_goal']);
    assert.deepEqual(mins(exerciseTargets(amish({ weeklyActiveMinutes: 200 }), NOW)), [143, 57, 200, 'user_goal']);
});

test('C. own total under the guideline: kept, with a note', () => {
    const t = exerciseTargets(amish({ weeklyActiveMinutes: 60 }), NOW);
    assert.equal(t.activeMinutesPerWeek, 60);
    assert.equal(t.belowGuideline, true);
    assert.match(t.guidelineNote, /150/);
    assert.equal(exerciseTargets(amish({ weeklyActiveMinutes: 200 }), NOW).guidelineNote, null);
});

test('D. age groups; a muscle goal does not cut a teenager\'s cardio', () => {
    assert.deepEqual(mins(exerciseTargets(amish({}, {}, { age: 15 }), NOW)).slice(0, 2), [420, 90]);
    assert.deepEqual(mins(exerciseTargets(amish({ fitnessFocus: ['muscle'] }, { goalType: 'muscle_gain' }, { age: 15 }), NOW)).slice(0, 2), [420, 90]);
    const old = exerciseTargets(amish({}, {}, { age: 70 }), NOW);
    assert.deepEqual(mins(old).slice(0, 2), [150, 90]);
    assert.match(old.note, /balance/i);
    assert.equal(exerciseTargets(amish({}, {}, {}), NOW), null); // no age: no target
});

test('goal screen shows the same minutes as everything else (no fixed 150)', () => {
    const hp = amish({ fitnessFocus: ['muscle'] }, { goalType: 'muscle_gain' });
    const goal = fitnessGoalFromProfile(hp);
    assert.equal(goal.weeklyMinutesTarget, exerciseTargets(hp).activeMinutesPerWeek);
    assert.equal(goal.weeklyMinutesTarget, 180);
    assert.equal(goal.isDefault, true);
    assert.equal(goal.minutesSource, 'default');
    const own = fitnessGoalFromProfile(amish({ weeklyActiveMinutes: 200 }));
    assert.deepEqual([own.weeklyMinutesTarget, own.cardioMinutesPerWeek, own.strengthMinutesPerWeek, own.minutesSource, own.isDefault], [200, 143, 57, 'user_goal', false]);
    assert.equal(fitnessGoalFromProfile({ goals: {} }), null);
});

test('pace: no pace and no date is not "unsafe" (no consent, no 422); an asked-for fast pace still is', () => {
    const gain = amish({ weightDirection: 'gain', targetWeightKg: 70 });
    assert.equal(checkPace(gain, NOW).isUnsafe, false);
    assert.ok(computeTargets(gain, NOW).weeklyRateKg > 0); // the safe pace is used
    assert.equal(checkPace(amish({ weightDirection: 'gain', targetWeightKg: 70, paceKgPerWeek: 0.5 }), NOW).isUnsafe, true);
});

test('a recent surgery is checked like an injury; an old one is not', () => {
    const { exerciseFacts, checkExercise } = require('../modules/health-profile/services/activityGuard/exerciseRules');
    const year = new Date().getUTCFullYear();
    const list = (items) => ({ state: 'present', items });
    const codes = (surgery) => checkExercise({ activityType: 'running', intensity: 'medium', duration: 30 },
        exerciseFacts({ basic: { age: 30 }, surgeries: list([surgery]) })).map((x) => x.code);
    assert.ok(codes({ name: 'ACL', bodyPart: 'knee', year: year - 1 }).includes('injury_load'));
    assert.ok(codes({ name: 'Knee replacement' }).includes('injury_load')); // year unknown: treated as recent
    assert.ok(!codes({ name: 'ACL', bodyPart: 'knee', year: year - 6 }).includes('injury_load'));
});

test('a weight or date-of-birth change clears the exercise caches (calories use the new weight)', async () => {
    const { invalidateProfileCaches } = require('../modules/health-profile/services/profileWriteService');
    const cache = require('../utils/cache');
    const deleted = [];
    const orig = cache.delete;
    cache.delete = async (k) => { deleted.push(k); };
    try {
        await invalidateProfileCaches('u1', ['basic']);
    } finally {
        cache.delete = orig;
    }
    assert.ok(deleted.includes('user_weight:u1'));
    assert.ok(deleted.includes('user_age:u1'));
});
