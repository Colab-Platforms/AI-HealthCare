/**
 * Goals live in HealthProfile (30 Nov): targets (calories, macros) are
 * calculated from the profile inside ProfileWriteService, with HealthGoal's
 * own formula, so the two can never disagree and nothing else writes them.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const HealthGoal = require('../models/HealthGoal');
const { computeTargets, goalTypeOf, activityOf, sameTargets } = require('../modules/health-profile/services/goalTargets');
const { createProfileWriteService } = require('../modules/health-profile/services/profileWriteService');
const { createMemoryProfileRepo } = require('./helpers/memoryProfileRepo');

const NOW = new Date('2026-11-30T10:00:00Z');
const base = (goals, extra = {}) => ({
    basic: { age: 33, gender: 'male' },
    body: { heightCm: 176, weightKg: 58 },
    lifestyle: { activityLevel: 'moderately_active' },
    goals,
    ...extra,
});
const draft = (fields) => HealthGoal.computeDraft({ currentWeight: 58, height: 176, age: 33, gender: 'male', activityLevel: 'moderately_active', ...fields });

// ── calculator (pure) ──────────────────────────────────────────────────────

test('same numbers as HealthGoal for every direction (one formula, no drift)', () => {
    const cases = [
        [{ weightDirection: 'lose', targetWeightKg: 52, paceKgPerWeek: 0.5 }, { goalType: 'weight_loss', targetWeight: 52, weeklyGoal: 0.5 }],
        [{ weightDirection: 'gain', targetWeightKg: 70, paceKgPerWeek: 0.25 }, { goalType: 'weight_gain', targetWeight: 70, weeklyGoal: 0.25 }],
        [{ weightDirection: 'gain', targetWeightKg: 70, fitnessFocus: ['muscle'] }, { goalType: 'muscle_gain', targetWeight: 70 }],
        [{ weightDirection: 'maintain' }, { goalType: 'maintain', targetWeight: 58 }],
    ];
    for (const [goals, fields] of cases) {
        const t = computeTargets(base(goals), NOW);
        const d = draft(fields);
        assert.equal(t.goalType, fields.goalType);
        assert.equal(t.calories, Math.round(d.dailyCalorieTarget), fields.goalType);
        assert.equal(t.protein, d.macroTargets.protein, fields.goalType);
        assert.equal(t.carbs, d.macroTargets.carbs, fields.goalType);
        assert.equal(t.fats, d.macroTargets.fats, fields.goalType);
        assert.equal(t.weeklyRateKg, d.weeklyRateKg, fields.goalType);
        assert.equal(t.calorieSource, 'auto');
    }
});

test('the four combos the app offers: gain+muscle, only muscle, only gain, lose', () => {
    const gainMuscle = computeTargets(base({ weightDirection: 'gain', targetWeightKg: 70, fitnessFocus: ['muscle'] }), NOW);
    const gainOnly = computeTargets(base({ weightDirection: 'gain', targetWeightKg: 70 }), NOW);
    const muscleOnly = computeTargets(base({ weightDirection: 'maintain', fitnessFocus: ['muscle'] }), NOW);
    const maintain = computeTargets(base({ weightDirection: 'maintain' }), NOW);
    const lose = computeTargets(base({ weightDirection: 'lose', targetWeightKg: 52 }), NOW);

    assert.ok(gainMuscle.calories > maintain.calories && gainOnly.calories > maintain.calories); // surplus
    assert.ok(gainMuscle.weeklyRateKg <= gainOnly.weeklyRateKg);                                 // lean bulk is slower
    assert.ok(gainMuscle.protein > gainOnly.protein);                                            // more protein for muscle
    assert.equal(muscleOnly.calories, maintain.calories);                                        // recomp: no surplus
    assert.ok(muscleOnly.protein > maintain.protein);                                            // ...but muscle protein
    assert.equal(muscleOnly.protein, Math.round(58 * 1.8));
    assert.ok(lose.calories < maintain.calories);
});

test('diabetic (condition or diabetes details) gets the diabetic split; a resolved one does not', () => {
    const plain = computeTargets(base({ weightDirection: 'lose', targetWeightKg: 52 }), NOW);
    const withCondition = computeTargets(base({ weightDirection: 'lose', targetWeightKg: 52 }, { conditions: { state: 'has_items', items: [{ name: 'Type 2 Diabetes', status: 'active' }] } }), NOW);
    const withDetails = computeTargets(base({ weightDirection: 'lose', targetWeightKg: 52 }, { diabetes: { type: 'Type 2' } }), NOW);
    const resolved = computeTargets(base({ weightDirection: 'lose', targetWeightKg: 52 }, { conditions: { state: 'has_items', items: [{ name: 'Gestational diabetes', status: 'resolved' }] } }), NOW);
    const d = draft({ goalType: 'weight_loss', targetWeight: 52, isDiabetic: true });
    assert.equal(withCondition.carbs, d.macroTargets.carbs);
    assert.deepEqual(withDetails, { ...withCondition, computedAt: withDetails.computedAt });
    assert.notEqual(plain.carbs, withCondition.carbs);
    assert.equal(resolved.carbs, plain.carbs);
});

test('manual calories win, macros follow them, source says manual', () => {
    const t = computeTargets(base({ weightDirection: 'gain', targetWeightKg: 70, calorieTargetManual: 2800 }), NOW);
    assert.equal(t.calories, 2800);
    assert.equal(t.calorieSource, 'manual');
    assert.equal(t.weeklyRateKg, Math.round((((2800 - 2355.5) * 7) / 7700) * 100) / 100);
    const d = draft({ goalType: 'weight_gain', targetWeight: 70 });
    d.dailyCalorieTarget = 2800; d.macroTargets = undefined; d.calculateMacros();
    assert.equal(t.carbs, d.macroTargets.carbs);
});

test('nothing to calculate from -> null (no direction, or body facts missing)', () => {
    // no goal chosen yet: maintenance calories, marked as the default (1 Dec)
    const dflt = computeTargets(base({ primary: ['Better Sleep'] }), NOW);
    assert.equal(dflt.goalType, 'maintain');
    assert.equal(dflt.isDefault, true);
    assert.equal(dflt.calories, computeTargets(base({ weightDirection: 'maintain' }), NOW).calories);
    assert.equal(computeTargets(base({ weightDirection: 'maintain' }), NOW).isDefault, undefined);
    assert.equal(computeTargets(base({ weightDirection: 'lose' }, { body: { heightCm: 176 } }), NOW), null);
    assert.equal(computeTargets({ goals: { weightDirection: 'gain' } }, NOW), null);
    assert.equal(computeTargets(null, NOW), null);
});

test('age from date of birth, activity names from the app are understood', () => {
    const t = computeTargets(base({ weightDirection: 'maintain' }, { basic: { dateOfBirth: '1993-12-25', gender: 'male' } }), NOW);
    assert.equal(t.calories, Math.round(draft({ goalType: 'maintain', targetWeight: 58, age: 32 }).dailyCalorieTarget));
    assert.equal(activityOf('Lightly Active'), 'lightly_active');
    assert.equal(activityOf('moderate'), 'moderate');
    assert.equal(activityOf('very-active'), 'very_active');
    assert.equal(activityOf('couch'), undefined);
    assert.equal(goalTypeOf('gain', true), 'muscle_gain');
    assert.equal(goalTypeOf(undefined, true), null);
});

test('sameTargets ignores only computedAt', () => {
    const a = computeTargets(base({ weightDirection: 'maintain' }), NOW);
    const b = computeTargets(base({ weightDirection: 'maintain' }), new Date());
    assert.ok(sameTargets(a, b));
    assert.ok(!sameTargets(a, { ...a, calories: a.calories + 1 }));
    assert.ok(sameTargets(null, undefined));
});

// ── write path: one writer, recalculated in the same write ─────────────────

const USER = String(new mongoose.Types.ObjectId());
function setup() {
    const repo = createMemoryProfileRepo({ users: { [USER]: { _id: USER, profile: { age: 33, gender: 'male', height: 176, weight: 58, activityLevel: 'moderately_active' } } } });
    const committed = [];
    const svc = createProfileWriteService({ repo, afterCommit: async (u, s) => { committed.push(s); } });
    return { svc, committed, profile: () => repo.state.profiles[USER], repo };
}

test('setting a goal writes targets in the same write (one version bump)', async () => {
    const { svc, profile, committed } = setup();
    const res = await svc.updateSection(USER, 'goals', { weightDirection: 'gain', targetWeightKg: 70, fitnessFocus: ['muscle'], paceKgPerWeek: 0.1 }, { source: 'manual' });
    assert.equal(profile().version, 1);
    assert.equal(profile().targets.goalType, 'muscle_gain');
    assert.equal(profile().targets.calories, computeTargets(profile(), NOW).calories);
    assert.ok(res.sections.includes('targets'));
    assert.ok(committed[0].includes('targets'));
});

test('a weight change recalculates targets; an unrelated change leaves them', async () => {
    const { svc, profile } = setup();
    await svc.updateSection(USER, 'goals', { weightDirection: 'gain', targetWeightKg: 70, paceKgPerWeek: 0.25 }, { source: 'manual' });
    const before = profile().targets.calories;

    const res = await svc.updateSection(USER, 'body', { weightKg: 62 }, { source: 'manual' });
    assert.ok(profile().targets.calories > before);
    assert.ok(res.sections.includes('targets'));

    const calm = await svc.updateSection(USER, 'basic', { bloodGroup: 'O+' }, { source: 'manual' });
    assert.ok(!calm.sections.includes('targets'));
});

test('adding diabetes changes the macro split; removing the goal clears targets', async () => {
    const { svc, profile } = setup();
    await svc.updateSection(USER, 'goals', { weightDirection: 'lose', targetWeightKg: 54 }, { source: 'manual' });
    const carbs = profile().targets.carbs;
    await svc.addItem(USER, 'conditions', { name: 'Type 2 Diabetes', status: 'active' }, { source: 'manual' });
    assert.notEqual(profile().targets.carbs, carbs);

    await svc.updateSection(USER, 'goals', { weightDirection: null }, { source: 'manual' });
    assert.equal(profile().targets.isDefault, true); // goal removed: back to the maintenance default
    assert.equal(profile().targets.goalType, 'maintain');
});

test('clients cannot write targets: not a section, not a goals field', async () => {
    const { svc } = setup();
    await assert.rejects(svc.updateSection(USER, 'targets', { calories: 5000 }, { source: 'manual' }), { status: 400 });
    await assert.rejects(svc.updateSections(USER, { targets: { calories: 5000 } }, { source: 'manual' }), { status: 400 });
    await assert.rejects(svc.updateSection(USER, 'goals', { calories: 5000 }, { source: 'manual' }), { status: 400 });
});

test('goal fields are validated by the schema (bad direction, focus, ranges -> 400)', async () => {
    const { svc } = setup();
    await assert.rejects(svc.updateSection(USER, 'goals', { weightDirection: 'bulk' }, { source: 'manual' }), { status: 400 });
    await assert.rejects(svc.updateSection(USER, 'goals', { fitnessFocus: ['yoga'] }, { source: 'manual' }), { status: 400 });
    await assert.rejects(svc.updateSection(USER, 'goals', { sleepHoursPerNight: 20 }, { source: 'manual' }), { status: 400 });
    await assert.rejects(svc.updateSection(USER, 'goals', { calorieTargetManual: 300 }, { source: 'manual' }), { status: 400 });
});

test('all daily targets live in goals: steps, sleep, water, weekly fitness', async () => {
    const { svc, profile } = setup();
    await svc.updateSection(USER, 'goals', { stepsPerDay: 9000, sleepHoursPerNight: 8, waterMlPerDay: 3000, weeklyActiveMinutes: 150, weeklyDistanceKm: 10 }, { source: 'manual' });
    const g = profile().goals;
    assert.deepEqual([g.stepsPerDay, g.sleepHoursPerNight, g.waterMlPerDay, g.weeklyActiveMinutes, g.weeklyDistanceKm], [9000, 8, 3000, 150, 10]);
    assert.equal(profile().targets.isDefault, true); // no weight direction yet: maintenance default
});

test('a calculator error never blocks the edit (targets kept, edit saved)', async () => {
    const { svc, profile } = setup();
    await svc.updateSection(USER, 'goals', { weightDirection: 'maintain' }, { source: 'manual' });
    const kept = profile().targets;
    const orig = HealthGoal.computeDraft;
    HealthGoal.computeDraft = () => { throw new Error('boom'); };
    const errors = console.error;
    console.error = () => {};
    try {
        await svc.updateSection(USER, 'body', { weightKg: 60 }, { source: 'manual' });
    } finally {
        HealthGoal.computeDraft = orig;
        console.error = errors;
    }
    assert.equal(profile().body.weightKg, 60);
    assert.deepEqual(profile().targets, kept);
});

// ── pace consent (same 422 contract as /api/nutrition/goals) ───────────────

test('unsafe pace: 422 with the consent fields, nothing saved', async () => {
    const { svc, profile } = setup();
    await svc.updateSection(USER, 'goals', { weightDirection: 'maintain' }, { source: 'manual' });
    const version = profile().version;
    await assert.rejects(
        svc.updateSection(USER, 'goals', { weightDirection: 'gain', targetWeightKg: 70, paceKgPerWeek: 1 }, { source: 'manual' }),
        (err) => {
            assert.equal(err.status, 422);
            assert.equal(err.code, 'PACE_CONSENT_REQUIRED');
            assert.equal(err.details.requiresConsent, true);
            assert.match(err.details.warningMessage, /exceeds the safe maximum/);
            assert.equal(err.details.maxRate, Math.round(0.005 * 58 * 100) / 100);
            return true;
        },
    );
    assert.equal(profile().version, version);
    assert.equal(profile().goals.weightDirection, 'maintain');
});

test('confirmed unsafe pace is saved, recorded, and the calories still use the safe cap', async () => {
    const { svc, profile } = setup();
    await svc.updateSection(USER, 'goals', { weightDirection: 'gain', targetWeightKg: 70, paceKgPerWeek: 1 }, { source: 'manual', acknowledgeUnsafe: true });
    assert.equal(profile().goals.unsafePaceAcknowledged, true);
    assert.equal(profile().targets.weeklyRateKg, Math.round(0.005 * 58 * 100) / 100);

    // Back to a safe pace: the old confirmation goes, so the next unsafe one asks again.
    await svc.updateSection(USER, 'goals', { paceKgPerWeek: 0.25 }, { source: 'manual' });
    assert.equal(profile().goals.unsafePaceAcknowledged, undefined);
    await assert.rejects(svc.updateSection(USER, 'goals', { paceKgPerWeek: 1 }, { source: 'manual' }), { status: 422 });
});

test('consent is asked only when the pace changes: weight logs and other goals are never blocked', async () => {
    const { svc, profile } = setup();
    await svc.updateSection(USER, 'goals', { weightDirection: 'gain', targetWeightKg: 70, paceKgPerWeek: 1 }, { source: 'manual', acknowledgeUnsafe: true });
    await svc.updateSection(USER, 'body', { weightKg: 59 }, { source: 'manual' });
    await svc.updateSection(USER, 'goals', { stepsPerDay: 10000, sleepHoursPerNight: 8 }, { source: 'manual' });
    assert.equal(profile().body.weightKg, 59);
    assert.equal(profile().goals.stepsPerDay, 10000);
});

test('the client cannot set the consent flag itself', async () => {
    const { svc } = setup();
    await assert.rejects(svc.updateSection(USER, 'goals', { unsafePaceAcknowledged: true }, { source: 'manual' }), { status: 400 });
});

test('undo back to an earlier goal is not blocked by consent', async () => {
    const { svc, profile, repo } = setup();
    await svc.updateSection(USER, 'goals', { weightDirection: 'gain', targetWeightKg: 70, paceKgPerWeek: 1 }, { source: 'manual', acknowledgeUnsafe: true });
    await svc.updateSection(USER, 'goals', { paceKgPerWeek: 0.25 }, { source: 'manual' });
    const last = repo.state.history.filter((h) => h.field === 'goals.paceKgPerWeek').pop();
    await svc.undo(USER, last._id, { source: 'manual' });
    assert.equal(profile().goals.paceKgPerWeek, 1);
    assert.equal(profile().goals.unsafePaceAcknowledged, true);
});

test('pace and target date: one at a time; the one just set clears the other; both at once -> 400', async () => {
    const { svc, profile } = setup();
    const date = new Date(Date.now() + 40 * 7 * 86400000).toISOString();
    await svc.updateSection(USER, 'goals', { weightDirection: 'gain', targetWeightKg: 62, targetDate: date }, { source: 'manual' });
    assert.ok(profile().goals.targetDate);

    await svc.updateSection(USER, 'goals', { paceKgPerWeek: 0.1 }, { source: 'manual' });
    assert.equal(profile().goals.paceKgPerWeek, 0.1);
    assert.equal(profile().goals.targetDate, undefined);
    assert.equal(profile().targets.weeklyRateKg, 0.1); // the formula uses the pace now

    await svc.updateSection(USER, 'goals', { targetDate: date }, { source: 'manual' });
    assert.equal(profile().goals.paceKgPerWeek, undefined);

    await assert.rejects(svc.updateSection(USER, 'goals', { targetDate: date, paceKgPerWeek: 0.2 }, { source: 'manual' }), { status: 400 });
});

test('an unsafe pace is caught even when a target date was set before (the pace replaces it)', async () => {
    const { svc } = setup();
    const date = new Date(Date.now() + 40 * 7 * 86400000).toISOString();
    await svc.updateSection(USER, 'goals', { weightDirection: 'gain', targetWeightKg: 62, targetDate: date }, { source: 'manual' });
    await assert.rejects(svc.updateSection(USER, 'goals', { paceKgPerWeek: 2 }, { source: 'manual' }), { status: 422 });
});
