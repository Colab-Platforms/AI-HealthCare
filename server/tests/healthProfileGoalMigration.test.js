/**
 * Goal migration plan (old stores -> HealthProfile.goals). Pure, no DB.
 * The migrated profile must calculate the same calories as the HealthGoal
 * it came from when the facts agree (no silent change for the user).
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const HealthGoal = require('../models/HealthGoal');
const { planGoalMigration, focusFromText } = require('../modules/health-profile/services/goalMigration');
const { computeTargets } = require('../modules/health-profile/services/goalTargets');

const profile = (extra = {}) => ({
    basic: { age: 40, gender: 'female' },
    body: { heightCm: 160, weightKg: 75 },
    lifestyle: { activityLevel: 'lightly_active' },
    goals: { primary: ['Better Sleep'], targetWeightKg: 65 },
    ...extra,
});
const goal = (extra = {}) => ({
    goalType: 'weight_loss', currentWeight: 75, targetWeight: 65, height: 160, age: 40, gender: 'female',
    activityLevel: 'lightly_active', weeklyGoal: 0.5, isDiabetic: false, calorieSource: 'auto', ...extra,
});

test('HealthGoal -> direction + target date (the date wins over a pace, as in the formula); existing values kept', () => {
    const date = new Date('2027-03-01');
    const { goals, notes } = planGoalMigration({ profile: profile(), healthGoal: goal({ targetDate: date, targetWeight: 64 }) });
    assert.equal(goals.weightDirection, 'lose');
    assert.equal(goals.paceKgPerWeek, undefined); // date set: the pace is not what the formula uses
    assert.equal(goals.targetDate.toISOString(), date.toISOString());
    assert.equal(planGoalMigration({ profile: profile(), healthGoal: goal() }).goals.paceKgPerWeek, 0.5); // no date: the pace
    assert.equal(goals.targetWeightKg, undefined); // profile already has 65: kept
    assert.deepEqual(notes, []);
});

test('every old goalType maps; muscle_gain also sets the muscle focus', () => {
    const cases = {
        weight_loss: ['lose'], weight_gain: ['gain'], muscle_gain: ['gain', ['muscle']], maintain: ['maintain'], maintenance: ['maintain'],
        general_health: ['maintain'], health_improvement: ['maintain'], disease_management: ['maintain'],
    };
    for (const [type, [dir, focus]] of Object.entries(cases)) {
        const { goals } = planGoalMigration({ profile: { goals: {} }, healthGoal: goal({ goalType: type }) });
        assert.equal(goals.weightDirection, dir, type);
        assert.deepEqual(goals.fitnessFocus, focus, type);
        if (dir === 'maintain') assert.equal(goals.paceKgPerWeek, undefined, `${type}: no pace for maintain`);
    }
});

test('same calories as the HealthGoal it came from (lose, gain, muscle, maintain, diabetic, manual)', () => {
    const cases = [
        goal(),
        goal({ goalType: 'weight_gain', targetWeight: 82, weeklyGoal: 0.25 }),
        goal({ goalType: 'muscle_gain', targetWeight: 80, weeklyGoal: undefined }),
        goal({ goalType: 'general_health', weeklyGoal: undefined }),
        goal({ goalType: 'maintenance' }),
        goal({ isDiabetic: true }),
        goal({ calorieSource: 'manual', manualCalorieTarget: 1700 }),
    ];
    for (const g of cases) {
        const saved = HealthGoal.computeDraft({ ...g });
        if (g.calorieSource === 'manual') {
            saved.dailyCalorieTarget = g.manualCalorieTarget; saved.macroTargets = undefined; saved.calculateMacros();
        }
        const p = profile({
            goals: { targetWeightKg: g.targetWeight },
            ...(g.isDiabetic ? { conditions: { state: 'has_items', items: [{ name: 'Type 2 Diabetes', status: 'active' }] } } : {}),
        });
        const { goals } = planGoalMigration({ profile: p, healthGoal: g });
        const t = computeTargets({ ...p, goals: { ...p.goals, ...goals } });
        assert.equal(t.calories, saved.dailyCalorieTarget, `${g.goalType} ${g.calorieSource}`);
        assert.equal(t.protein, saved.macroTargets.protein, `${g.goalType} protein`);
    }
});

test('FitnessGoal + stored step / sleep / water settings move into goals', () => {
    const { goals } = planGoalMigration({
        profile: profile(),
        fitnessGoal: { weeklyMinutesTarget: 200, weeklyCaloriesTarget: 2500, weeklyDistanceKmTarget: 12 },
        lifestyle: { stepGoal: 9000, sleepGoalHours: 7.5, waterGoalMl: 2500, waterGlassSizeMl: 250 },
    });
    assert.deepEqual(
        [goals.weeklyActiveMinutes, goals.weeklyWorkoutCalories, goals.weeklyDistanceKm, goals.stepsPerDay, goals.sleepHoursPerNight, goals.waterMlPerDay],
        [200, 2500, 12, 9000, 7.5, 2500],
    );
    assert.equal(goals.waterGlassSizeMl, undefined); // app setting, not a goal
});

test('re-run is a no-op: everything already in the profile', () => {
    const first = planGoalMigration({ profile: profile(), healthGoal: goal(), lifestyle: { stepGoal: 9000 } });
    const migrated = profile({ goals: { ...profile().goals, ...first.goals } });
    const second = planGoalMigration({ profile: migrated, healthGoal: goal(), lifestyle: { stepGoal: 9000 } });
    assert.deepEqual(second.goals, {});
    assert.deepEqual(second.lifestyle, {});
});

test('out-of-range values are skipped and noted, never written', () => {
    const { goals, notes } = planGoalMigration({
        profile: { goals: {} },
        healthGoal: goal({ calorieSource: 'manual', manualCalorieTarget: 500, weeklyGoal: 5 }),
        lifestyle: { sleepGoalHours: 15 },
    });
    assert.equal(goals.calorieTargetManual, undefined);
    assert.equal(goals.paceKgPerWeek, undefined);
    assert.equal(goals.sleepHoursPerNight, undefined);
    assert.equal(notes.length, 3);
});

test('activity: the user\'s latest own pick wins; a migrated profile value counts as older', () => {
    const empty = planGoalMigration({ profile: profile({ lifestyle: {} }), healthGoal: goal({ activityLevel: 'very_active' }) });
    assert.deepEqual(empty.lifestyle, { activityLevel: 'very_active' });

    // staging case: profile value came from the 23 Nov migration, goal picked on the goal screen
    const migrated = planGoalMigration({
        profile: profile({ lifestyle: { activityLevel: 'sedentary', meta: { source: 'migration', updatedAt: new Date('2026-11-23') } } }),
        healthGoal: goal({ activityLevel: 'moderate', updatedAt: new Date('2026-09-23') }),
    });
    assert.deepEqual(migrated.lifestyle, { activityLevel: 'moderate' });

    // user changed the profile after saving the goal: profile kept
    const newer = planGoalMigration({
        profile: profile({ lifestyle: { activityLevel: 'sedentary', meta: { source: 'manual', updatedAt: new Date('2026-11-25') } } }),
        healthGoal: goal({ activityLevel: 'moderate', updatedAt: new Date('2026-11-01') }),
    });
    assert.deepEqual(newer.lifestyle, {});
    assert.match(newer.notes.join(), /profile is newer, kept/);

    // goal saved after the profile edit: goal's pick wins
    const older = planGoalMigration({
        profile: profile({ lifestyle: { activityLevel: 'sedentary', meta: { source: 'manual', updatedAt: new Date('2026-11-01') } } }),
        healthGoal: goal({ activityLevel: 'moderate', updatedAt: new Date('2026-11-25') }),
    });
    assert.deepEqual(older.lifestyle, { activityLevel: 'moderate' });
});

test('old fitness "primary goal" text becomes the focus only when nothing else set it', () => {
    assert.deepEqual(planGoalMigration({ profile: { fitness: { primaryGoal: 'Build strength' }, goals: {} } }).goals.fitnessFocus, ['muscle']);
    assert.deepEqual(planGoalMigration({ profile: { fitness: { primaryGoal: 'Build strength' }, goals: {} }, healthGoal: goal({ goalType: 'muscle_gain' }) }).goals.fitnessFocus, ['muscle']);
    assert.equal(planGoalMigration({ profile: { fitness: { primaryGoal: 'run a marathon' }, goals: { fitnessFocus: ['general'] } } }).goals.fitnessFocus, undefined);
    assert.equal(focusFromText('Yoga daily'), 'flexibility');
    assert.equal(focusFromText('stamina'), 'endurance');
    assert.equal(focusFromText('feel better'), 'general');
    assert.equal(focusFromText(''), null);
});

test('no old stores -> nothing to copy', () => {
    assert.deepEqual(planGoalMigration({ profile: profile() }), { goals: {}, lifestyle: {}, notes: [] });
    assert.deepEqual(planGoalMigration(), { goals: {}, lifestyle: {}, notes: [] });
});
