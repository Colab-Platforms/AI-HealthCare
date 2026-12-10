/**
 * Step 6 (30 Nov): readers take the goal from HealthProfile (goalReader), in the
 * shapes they already use. Module 1: the coach's targets.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { computeTargets: profileTargets } = require('../modules/health-profile/services/goalTargets');
const { goalFromProfile, withGoalSettings } = require('../modules/health-profile/services/goalReader');
const { computeTargets: coachTargets } = require('../modules/ai-coach/context/targets');

const NOW = new Date('2026-11-30T10:00:00Z');
const hpWith = (goals) => {
    const hp = { basic: { age: 40, gender: 'female' }, body: { heightCm: 160, weightKg: 70 }, lifestyle: { activityLevel: 'lightly_active' }, goals };
    hp.targets = profileTargets(hp, NOW);
    return hp;
};

test('goalFromProfile: HealthGoal shape with the profile numbers; null without targets', () => {
    const hp = hpWith({ weightDirection: 'lose', targetWeightKg: 62, paceKgPerWeek: 0.5 });
    const g = goalFromProfile(hp);
    assert.equal(g.goalType, 'weight_loss');
    assert.equal(g.targetWeight, 62);
    assert.equal(g.dailyCalorieTarget, hp.targets.calories);
    assert.deepEqual(g.macroTargets, { protein: hp.targets.protein, carbs: hp.targets.carbs, fats: hp.targets.fats, fiber: hp.targets.fiber });
    assert.equal(g.weeklyGoal, 0.5);
    assert.equal(g.age, 40);
    // no goal chosen: the default maintain targets (1 Dec); no body facts: null
    assert.equal(goalFromProfile(hpWith({ primary: ['Better Sleep'] })).goalType, 'maintain');
    assert.equal(goalFromProfile({ goals: { primary: ['Better Sleep'] } }), null);
    assert.equal(goalFromProfile(null), null);
});

test('goalFromProfile: maintain -> target weight is the current weight; recomp keeps its muscle protein', () => {
    const g = goalFromProfile(hpWith({ weightDirection: 'maintain', fitnessFocus: ['muscle'], targetWeightKg: 50 }));
    assert.equal(g.goalType, 'maintain');
    assert.equal(g.targetWeight, 70);
    assert.equal(g.macroTargets.protein, Math.round(70 * 1.8));
});

test('withGoalSettings: step / sleep / water goals from the profile, other app settings kept, absent ones removed', () => {
    const user = { profile: { age: 40, lifestyle: { stepGoal: 1234, waterGlassSizeMl: 300, sleepGoalHours: 5 } } };
    const out = withGoalSettings(user, { goals: { stepsPerDay: 9000, waterMlPerDay: 2500 } });
    assert.deepEqual(out.profile.lifestyle, { stepGoal: 9000, waterGlassSizeMl: 300, waterGoalMl: 2500 });
    assert.equal(user.profile.lifestyle.stepGoal, 1234); // input not mutated
    assert.equal(withGoalSettings(null, {}), null);
});

// ── module 1: coach targets ────────────────────────────────────────────────

test('coach targets from the profile = profile targets, daily goals from the profile', () => {
    const hp = hpWith({ weightDirection: 'gain', targetWeightKg: 74, paceKgPerWeek: 0.25, fitnessFocus: ['muscle'], stepsPerDay: 9500, sleepHoursPerNight: 8, waterMlPerDay: 2800 });
    const user = withGoalSettings({ profile: { age: 40, lifestyle: { stepGoal: 1234, waterGoalMl: 999 } } }, hp);
    const ctx = coachTargets({ user, healthGoal: goalFromProfile(hp), dietPlan: null, today: null });
    assert.equal(ctx.targets.calories, hp.targets.calories);
    assert.equal(ctx.targets.protein, hp.targets.protein);
    assert.equal(ctx.targets.carbs, hp.targets.carbs);
    assert.equal(ctx.targets.fat, hp.targets.fats);
    assert.equal(ctx.targets.goalType, 'muscle_gain');
    assert.equal(ctx.targets.targetWeightKg, 74);
    assert.equal(ctx.targets.steps, 9500);
    assert.equal(ctx.targets.sleepHours, 8);
    assert.equal(ctx.targets.waterMl, 2800);
    assert.equal(ctx.remaining.calories, hp.targets.calories);
});

test('coach targets: a stale copy can not leak in (the copy is not read at all)', () => {
    const hp = hpWith({ weightDirection: 'lose', targetWeightKg: 62 });
    const staleUser = { profile: { age: 40, lifestyle: { stepGoal: 1234, waterGoalMl: 999, sleepGoalHours: 5 } } };
    const ctx = coachTargets({ user: withGoalSettings(staleUser, hp), healthGoal: goalFromProfile(hp), today: null });
    assert.notEqual(ctx.targets.steps, 1234);   // age-based default, not the stale copy
    assert.equal(ctx.targets.waterMl, 2000);    // default, not the stale 999
    assert.notEqual(ctx.targets.sleepHours, 5);
});

// ── module 2: diet generator targets ───────────────────────────────────────

const mongoose = require('mongoose');
const reader = require('../modules/health-profile/services/goalReader');
const HealthGoal = require('../models/HealthGoal');
const healthGoalService = require('../services/healthGoalService');
const { resolveDietTargets } = require('../services/dietTargets');

// Profile / goal copy / legacy reads stubbed (no DB); the switch set per test.
async function withStubs({ hp, copy = null, on = true }, fn) {
    const saved = { load: reader.loadGoalProfile, findOne: HealthGoal.findOne, legacy: healthGoalService.legacyNutritionGoal, env: process.env.GOALS_IN_PROFILE };
    reader.loadGoalProfile = async () => hp;
    HealthGoal.findOne = () => ({ sort: () => ({ lean: () => ({ maxTimeMS: async () => copy }) }) });
    healthGoalService.legacyNutritionGoal = async () => null;
    if (on) process.env.GOALS_IN_PROFILE = 'true'; else delete process.env.GOALS_IN_PROFILE;
    try { return await fn(); } finally {
        reader.loadGoalProfile = saved.load;
        HealthGoal.findOne = saved.findOne;
        healthGoalService.legacyNutritionGoal = saved.legacy;
        if (saved.env === undefined) delete process.env.GOALS_IN_PROFILE; else process.env.GOALS_IN_PROFILE = saved.env;
    }
}
const dietUser = { _id: new mongoose.Types.ObjectId(), profile: { age: 40, gender: 'female', height: 160, weight: 70 } };
const brokenCopy = { goalType: 'weight_gain', dailyCalorieTarget: 9999, macroTargets: { protein: 999, carbs: 999, fats: 999 }, tdee: 5000, targetWeight: 99 };

test('diet generator (switch on): targets from the profile, a broken copy is ignored', async () => {
    const hp = hpWith({ weightDirection: 'lose', targetWeightKg: 62, paceKgPerWeek: 0.5 });
    const t = await withStubs({ hp, copy: brokenCopy }, () => resolveDietTargets(dietUser));
    assert.deepEqual(
        [t.goal, t.calorieGoal, t.proteinGoal, t.carbsGoal, t.fatGoal, t.tdee, t.targetWeight, t.source],
        ['weight_loss', hp.targets.calories, hp.targets.protein, hp.targets.carbs, hp.targets.fats, hp.targets.tdee, 62, 'health_profile'],
    );
});

test('diet generator (switch on): recomp keeps maintenance calories with the muscle protein', async () => {
    const hp = hpWith({ weightDirection: 'maintain', fitnessFocus: ['muscle'] });
    const t = await withStubs({ hp }, () => resolveDietTargets(dietUser));
    assert.equal(t.goal, 'maintain');
    assert.equal(t.calorieGoal, hp.targets.calories);
    assert.equal(t.proteinGoal, Math.round(70 * 1.8));
});

test('diet generator (switch on): no targets in the profile -> the old order (goal copy) still works', async () => {
    const t = await withStubs({ hp: { goals: { primary: ['Better Sleep'] } }, copy: { goalType: 'maintain', dailyCalorieTarget: 1850, macroTargets: { protein: 80, carbs: 200, fats: 60 } } }, () => resolveDietTargets(dietUser));
    assert.equal(t.source, 'health_goal');
    assert.equal(t.calorieGoal, 1850);
});

// Goals step 7a: the switch is gone; GOALS_IN_PROFILE=false no longer brings the copy back.
test('diet generator: GOALS_IN_PROFILE=false is ignored, the profile is read (a broken copy never leaks)', async () => {
    const hp = hpWith({ weightDirection: 'lose', targetWeightKg: 62 });
    const t = await withStubs({ hp, copy: brokenCopy, on: false }, () => resolveDietTargets(dietUser));
    assert.equal(t.calorieGoal, hp.targets.calories);
    assert.notEqual(t.calorieGoal, 9999);
});

test('diet generator: a failing profile read falls back, never fails the plan', async () => {
    const t = await withStubs({ hp: null, copy: { goalType: 'maintain', dailyCalorieTarget: 1900, macroTargets: {} } }, async () => {
        reader.loadGoalProfile = async () => { throw new Error('db down'); };
        const warn = console.warn;
        console.warn = () => {};
        try { return await resolveDietTargets(dietUser); } finally { console.warn = warn; }
    });
    assert.equal(t.calorieGoal, 1900);
});

// ── module 3: nutritionGoal (login / /auth/profile / admin / dashboard) + GET /nutrition/goals ──

const { goalDocFromProfile } = require('../modules/health-profile/services/goalReader');

async function withGoalStubs({ hp, copy = null, on = true }, fn) {
    const saved = { load: reader.loadGoalProfile, findOne: HealthGoal.findOne, legacy: healthGoalService.legacyNutritionGoal, env: process.env.GOALS_IN_PROFILE };
    reader.loadGoalProfile = async () => hp;
    HealthGoal.findOne = () => ({ sort: () => ({ lean: async () => copy }) });
    healthGoalService.legacyNutritionGoal = async () => null;
    if (on) process.env.GOALS_IN_PROFILE = 'true'; else delete process.env.GOALS_IN_PROFILE;
    try { return await fn(); } finally {
        reader.loadGoalProfile = saved.load;
        HealthGoal.findOne = saved.findOne;
        healthGoalService.legacyNutritionGoal = saved.legacy;
        if (saved.env === undefined) delete process.env.GOALS_IN_PROFILE; else process.env.GOALS_IN_PROFILE = saved.env;
    }
}
const USER_ID = new mongoose.Types.ObjectId();

test('nutritionGoal (switch on): profile numbers in the same shape; a broken copy is ignored', async () => {
    const hp = hpWith({ weightDirection: 'lose', targetWeightKg: 62, paceKgPerWeek: 0.5 });
    const ng = await withGoalStubs({ hp, copy: { ...brokenCopy, calorieSource: 'auto' } }, () => healthGoalService.getNutritionGoal(USER_ID));
    assert.deepEqual(Object.keys(ng).sort(), Object.keys(HealthGoal.toNutritionGoal(brokenCopy)).sort());
    assert.equal(ng.goal, 'weight_loss');
    assert.equal(ng.calorieGoal, hp.targets.calories);
    assert.equal(ng.proteinGoal, hp.targets.protein);
    assert.equal(ng.targetWeight, 62);
    assert.equal(ng.weeklyGoal, 0.5);
    assert.equal(ng.autoCalculated, true);
});

test('nutritionGoal: manual calories -> autoCalculated false; no targets -> the copy; GOALS_IN_PROFILE=false ignored (step 7a)', async () => {
    const manual = hpWith({ weightDirection: 'maintain', calorieTargetManual: 2400 });
    const m = await withGoalStubs({ hp: manual }, () => healthGoalService.getNutritionGoal(USER_ID));
    assert.equal(m.calorieGoal, 2400);
    assert.equal(m.autoCalculated, false);
    const noTargets = await withGoalStubs({ hp: { goals: { primary: ['Better Sleep'] } }, copy: { ...brokenCopy } }, () => healthGoalService.getNutritionGoal(USER_ID));
    assert.equal(noTargets.calorieGoal, 9999);
    const lose = hpWith({ weightDirection: 'lose' });
    const off = await withGoalStubs({ hp: lose, copy: { ...brokenCopy }, on: false }, () => healthGoalService.getNutritionGoal(USER_ID));
    assert.equal(off.calorieGoal, lose.targets.calories);
});

test('GET /nutrition/goals doc: goal numbers from the profile, weight history from the stored goal, progress recalculated', () => {
    const hp = hpWith({ weightDirection: 'lose', targetWeightKg: 62, paceKgPerWeek: 0.5 });
    const stored = { _id: 'g1', userId: 'u1', ...brokenCopy, startWeight: 74, startDate: new Date('2026-10-01'), weeklyWeightLogs: [{ weight: 72 }], progressPercent: 3 };
    const doc = goalDocFromProfile(hp, stored);
    assert.equal(doc.dailyCalorieTarget, hp.targets.calories);
    assert.equal(doc.macroTargets.protein, hp.targets.protein);
    assert.equal(doc.goalType, 'weight_loss');
    assert.equal(doc.targetWeight, 62);
    assert.equal(doc.tdee, hp.targets.tdee);
    assert.equal(doc._id, 'g1');
    assert.equal(doc.startWeight, 74);
    assert.deepEqual(doc.weeklyWeightLogs, [{ weight: 72 }]);
    assert.equal(doc.progressPercent, 33); // 74 -> 70 of 74 -> 62
    assert.equal(goalDocFromProfile({ goals: { primary: ['x'] } }, stored), null);
    assert.equal(goalDocFromProfile(hp, null).startWeight, 70); // no stored goal: starts today
});

// ── module 4: daily goals (steps / sleep / water) through the User read hook ──

const { userView, profileView } = require('../modules/health-profile/services/profileReadService');
const { getStepGoal } = require('../utils/stepGoal');
const { getSleepGoal } = require('../utils/sleepGoal');

const withSwitch = async (on, fn) => {
    const prev = process.env.GOALS_IN_PROFILE;
    if (on) process.env.GOALS_IN_PROFILE = 'true'; else delete process.env.GOALS_IN_PROFILE;
    try { return await fn(); } finally { if (prev === undefined) delete process.env.GOALS_IN_PROFILE; else process.env.GOALS_IN_PROFILE = prev; }
};
const storedUser = () => ({ _id: 'u1', profile: { age: 40, lifestyle: { stepGoal: 1234, sleepGoalHours: 5, waterGoalMl: 999, waterGlassSizeMl: 300 } } });
const hpDaily = { basic: { age: 40 }, goals: { stepsPerDay: 9500, sleepHoursPerNight: 8, waterMlPerDay: 2750 } };

test('daily goals (switch on): every User read gets steps / sleep / water from the profile; the stale copy is ignored', () => withSwitch(true, () => {
    const u = userView(storedUser(), hpDaily);
    assert.equal(u.profile.lifestyle.stepGoal, 9500);
    assert.equal(u.profile.lifestyle.sleepGoalHours, 8);
    assert.equal(u.profile.lifestyle.waterGoalMl, 2750);
    assert.equal(u.profile.lifestyle.waterGlassSizeMl, 300); // app setting kept
    assert.equal(getStepGoal(u).goalSteps, 9500);
    assert.equal(getSleepGoal(u).goalHours, 8);
}));

test('daily goals (switch on): not set in the profile -> removed, so the age-based defaults apply', () => withSwitch(true, () => {
    const u = userView(storedUser(), { basic: { age: 40 }, goals: { primary: ['x'] } });
    assert.equal(u.profile.lifestyle.stepGoal, undefined);
    assert.equal(u.profile.lifestyle.waterGoalMl, undefined);
    assert.notEqual(getStepGoal(u).goalSteps, 1234);
    assert.notEqual(getSleepGoal(u).goalHours, 5);
}));

test('daily goals: a query that selected only other keys gets no goals; GOALS_IN_PROFILE=false no longer brings the stored copies back (step 7a)', async () => {
    await withSwitch(true, () => {
        const p = profileView({ avatar: 'a.png', lifestyle: { stepGoal: 1234 } }, hpDaily, ['avatar']);
        assert.equal(p.lifestyle.stepGoal, 1234); // not selected: untouched
        const only = profileView({ lifestyle: { stepGoal: 1234 } }, hpDaily, ['lifestyle.stepGoal']);
        assert.equal(only.lifestyle.stepGoal, 9500);
    });
    await withSwitch(false, () => {
        const u = userView(storedUser(), hpDaily);
        assert.equal(u.profile.lifestyle.stepGoal, hpDaily.goals.stepsPerDay);
        assert.notEqual(u.profile.lifestyle.waterGoalMl, 999); // the stored copy is never used
    });
});

// ── step 6: exercise screens (30 Nov, home laptop) ────────────────────────

test('fitnessGoalFromProfile: same numbers and defaults as the FitnessGoal copy; null without a weekly goal', () => {
    const { fitnessGoalFromProfile } = require('../modules/health-profile/services/goalReader');
    assert.equal(fitnessGoalFromProfile({ goals: {} }), null);
    assert.equal(fitnessGoalFromProfile(null), null);
    // No age on this profile: no cardio / strength split (exerciseTargets needs an age, 2 Dec).
    assert.deepEqual(fitnessGoalFromProfile({ goals: { weeklyActiveMinutes: 200 } }), {
        weeklyMinutesTarget: 200, cardioMinutesPerWeek: null, strengthMinutesPerWeek: null, minutesSource: 'user_goal',
        weeklyCaloriesTarget: 2000, weeklyDistanceKmTarget: 10, isDefault: false, isActive: true, source: 'health_profile',
    });
    // must match goalProjection.projectFitnessGoal for the same profile
    const projected = { weeklyMinutesTarget: 90, weeklyCaloriesTarget: 1500, weeklyDistanceKmTarget: 5 };
    const r = fitnessGoalFromProfile({ goals: { weeklyActiveMinutes: 90, weeklyWorkoutCalories: 1500, weeklyDistanceKm: 5 } });
    assert.deepEqual({ weeklyMinutesTarget: r.weeklyMinutesTarget, weeklyCaloriesTarget: r.weeklyCaloriesTarget, weeklyDistanceKmTarget: r.weeklyDistanceKmTarget }, projected);
});

test('loadFitnessGoal: profile (a stale FitnessGoal copy is ignored, even with GOALS_IN_PROFILE=false); no profile weekly goal -> stored goal', async () => {
    const reader = require('../modules/health-profile/services/goalReader');
    const stale = { weeklyMinutesTarget: 9 };
    const FitnessGoal = { findOne: () => ({ lean: async () => stale }) };
    const before = process.env.GOALS_IN_PROFILE;
    const HealthProfile = require('../modules/health-profile/models/HealthProfile');
    const origFind = HealthProfile.findOne;
    try {
        HealthProfile.findOne = () => ({ select: () => ({ lean: async () => ({ goals: { weeklyActiveMinutes: 180 } }) }), lean: async () => ({ goals: { weeklyActiveMinutes: 180 } }) });
        process.env.GOALS_IN_PROFILE = 'true';
        assert.equal((await reader.loadFitnessGoal(new mongoose.Types.ObjectId(), { FitnessGoal })).weeklyMinutesTarget, 180);
        process.env.GOALS_IN_PROFILE = 'false';
        assert.equal((await reader.loadFitnessGoal(new mongoose.Types.ObjectId(), { FitnessGoal })).weeklyMinutesTarget, 180); // step 7a: env ignored
        process.env.GOALS_IN_PROFILE = 'true';
        HealthProfile.findOne = () => ({ select: () => ({ lean: async () => ({ goals: {} }) }), lean: async () => ({ goals: {} }) });
        assert.equal((await reader.loadFitnessGoal(new mongoose.Types.ObjectId(), { FitnessGoal })).weeklyMinutesTarget, 9);
    } finally {
        HealthProfile.findOne = origFind;
        if (before === undefined) delete process.env.GOALS_IN_PROFILE; else process.env.GOALS_IN_PROFILE = before;
    }
});
