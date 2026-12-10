// Reading the goal from HealthProfile (30 Nov, plan step 6). With
// GOALS_IN_PROFILE=true, code that used to read the old goal stores
// (HealthGoal, User profile.lifestyle step / sleep / water goals) reads the
// profile through here instead, in the SAME shapes it already uses, so each
// module only swaps where the data comes from, never its own logic.
//
//   loadGoalProfile(userId)        -> lean HealthProfile (goals, targets, basic, body, lifestyle) | null
//   goalFromProfile(hp)            -> HealthGoal-shaped { goalType, targetWeight, dailyCalorieTarget,
//                                     macroTargets, bmr, tdee, weeklyRateKg, calorieSource, currentWeight,
//                                     age, targetDate, weeklyGoal } | null (no targets yet)
//   withGoalSettings(user, hp)     -> the user with profile.lifestyle stepGoal / sleepGoalHours /
//                                     waterGoalMl taken from hp.goals (for utils/stepGoal, sleepGoal ...)
//
// No targets in the profile (no goal yet, or body facts missing) -> null, and
// the caller keeps its old fallback (defaults, or a not-yet-migrated user's
// stored goal).

const mongoose = require('mongoose');
const { exerciseTargets } = require('./exerciseTargets');
const { goalsInProfile } = require('./goalProjection');
const { ageFrom } = require('./profileFacts');

const DIRECTION_TO_TYPE = { lose: 'weight_loss', gain: 'weight_gain', maintain: 'maintain' };

async function loadGoalProfile(userId, { HealthProfile = require('../models/HealthProfile') } = {}) {
    if (!userId || !mongoose.isValidObjectId(String(userId))) return null;
    return HealthProfile.findOne({ user: new mongoose.Types.ObjectId(String(userId)) })
        .select('goals targets basic body lifestyle conditions diabetes')
        .lean();
}

function goalFromProfile(hp) {
    const t = hp?.targets;
    if (!t) return null;
    const g = hp.goals || {};
    return {
        goalType: t.goalType || DIRECTION_TO_TYPE[g.weightDirection] || null,
        targetWeight: g.weightDirection === 'maintain' ? (hp.body?.weightKg ?? null) : (g.targetWeightKg ?? hp.body?.weightKg ?? null),
        currentWeight: hp.body?.weightKg ?? null,
        age: ageFrom(hp.basic),
        targetDate: g.targetDate ?? null,
        weeklyGoal: g.paceKgPerWeek ?? null,
        dailyCalorieTarget: t.calories,
        macroTargets: { protein: t.protein, carbs: t.carbs, fats: t.fats, fiber: t.fiber },
        bmr: t.bmr,
        tdee: t.tdee,
        weeklyRateKg: t.weeklyRateKg,
        calorieSource: t.calorieSource,
        source: 'health_profile',
    };
}

function withGoalSettings(user, hp) {
    if (!user) return user;
    const g = hp?.goals || {};
    const lifestyle = { ...(user.profile?.lifestyle || {}) };
    for (const [key, value] of [['stepGoal', g.stepsPerDay], ['sleepGoalHours', g.sleepHoursPerNight], ['waterGoalMl', g.waterMlPerDay]]) {
        if (value === undefined || value === null) delete lifestyle[key];
        else lifestyle[key] = value;
    }
    return { ...user, profile: { ...(user.profile || {}), lifestyle } };
}

// The full goal document the goal screen reads (GET /nutrition/goals): every
// goal value and number from the profile; only the weight HISTORY (start
// weight, start date, weight log entries, ids) from the stored goal, which is
// a log, not the goal. Progress / ETA recalculated on the profile's weight.
// null when the profile has no targets.
function goalDocFromProfile(hp, stored = null) {
    const goal = goalFromProfile(hp);
    if (!goal) return null;
    const HealthGoal = require('../../../models/HealthGoal');
    const { isDiabetic } = require('./profileFacts');
    const history = stored ? (typeof stored.toObject === 'function' ? stored.toObject() : { ...stored }) : {};
    const startWeight = history.startWeight ?? goal.currentWeight;
    const progress = new HealthGoal({
        goalType: goal.goalType, currentWeight: goal.currentWeight, targetWeight: goal.targetWeight, startWeight, weeklyRateKg: goal.weeklyRateKg,
    });
    progress.calculateProgress();
    return {
        ...history,
        goalType: goal.goalType,
        currentWeight: goal.currentWeight,
        targetWeight: goal.targetWeight,
        height: hp.body?.heightCm ?? history.height,
        age: goal.age ?? history.age,
        gender: hp.basic?.gender ?? history.gender,
        activityLevel: hp.lifestyle?.activityLevel ?? history.activityLevel,
        targetDate: goal.targetDate,
        weeklyGoal: goal.weeklyGoal,
        isDiabetic: isDiabetic(hp),
        bmr: goal.bmr,
        tdee: goal.tdee,
        dailyCalorieTarget: goal.dailyCalorieTarget,
        weeklyRateKg: goal.weeklyRateKg,
        macroTargets: goal.macroTargets,
        calorieSource: goal.calorieSource,
        manualCalorieTarget: goal.calorieSource === 'manual' ? goal.dailyCalorieTarget : undefined,
        startWeight,
        progressPercent: progress.progressPercent,
        projectedCompletionDate: progress.projectedCompletionDate,
        isActive: true,
        source: 'health_profile',
    };
}

// The weekly fitness goal the exercise screen reads (FitnessGoal shape), from
// HealthProfile. Minutes come from exerciseTargets (2 Dec), the same number
// adherence, score, analytics and the coach use: the user's own
// weeklyActiveMinutes, else the age + goal recommendation (no more fixed 150).
// Calories / distance have no formula: the user's value or FitnessGoal's
// default (2000 kcal, 10 km). null only when there is nothing to go on (no
// weekly goal set and no age to recommend from).
function fitnessGoalFromProfile(hp) {
    const g = hp?.goals || {};
    const isSet = (v) => v !== undefined && v !== null;
    const ex = exerciseTargets(hp);
    const anySet = [g.weeklyActiveMinutes, g.weeklyWorkoutCalories, g.weeklyDistanceKm].some(isSet);
    if (!anySet && !ex) return null;
    return {
        weeklyMinutesTarget: g.weeklyActiveMinutes ?? ex?.activeMinutesPerWeek ?? 150,
        cardioMinutesPerWeek: ex?.cardioMinutesPerWeek ?? null,
        strengthMinutesPerWeek: ex?.strengthMinutesPerWeek ?? null,
        minutesSource: ex?.source ?? (isSet(g.weeklyActiveMinutes) ? 'user_goal' : 'default'),
        weeklyCaloriesTarget: g.weeklyWorkoutCalories ?? 2000,
        weeklyDistanceKmTarget: g.weeklyDistanceKm ?? 10,
        isDefault: !anySet,
        isActive: true,
        source: 'health_profile',
    };
}

// Daily water goal for a user (see waterTargets). null when the user has no
// HealthProfile yet (callers then keep the User view's goal). Never throws.
async function loadWaterTargets(userId, opts = {}) {
    const hp = await loadGoalProfile(userId).catch(() => null);
    return hp ? require('./waterTargets').waterTargets(hp, opts) : null;
}

// Weekly exercise targets for a user (see exerciseTargets). null without an age.
async function loadExerciseTargets(userId) {
    return exerciseTargets(await loadGoalProfile(userId).catch(() => null));
}

// One call for the exercise screens: with the switch on, the profile's weekly
// goal; otherwise (or when the profile has none yet) the stored FitnessGoal.
async function loadFitnessGoal(userId, { FitnessGoal = require('../../../models/FitnessGoal') } = {}) {
    if (goalsInProfile()) {
        const fromProfile = fitnessGoalFromProfile(await loadGoalProfile(userId).catch(() => null));
        if (fromProfile) return fromProfile;
    }
    return FitnessGoal.findOne({ userId, isActive: true }).lean();
}

// The active goal in HealthGoal's shape (age, goalType, currentWeight,
// dailyCalorieTarget, macroTargets ...) for readers that used
// HealthGoal.findOne({ userId, isActive: true }): from the profile with the
// switch on (and targets computed), otherwise the stored goal. `select` only
// applies to the stored fallback.
async function loadActiveGoal(userId, { select = null, HealthGoal = require('../../../models/HealthGoal') } = {}) {
    if (goalsInProfile()) {
        const fromProfile = goalFromProfile(await loadGoalProfile(userId).catch(() => null));
        if (fromProfile) return fromProfile;
    }
    let q = HealthGoal.findOne({ userId, isActive: true }); // one active goal per user
    if (select) q = q.select(select);
    return q.lean();
}

module.exports = { goalsInProfile, loadGoalProfile, goalFromProfile, withGoalSettings, goalDocFromProfile, fitnessGoalFromProfile, loadFitnessGoal, loadActiveGoal, loadExerciseTargets, loadWaterTargets };
