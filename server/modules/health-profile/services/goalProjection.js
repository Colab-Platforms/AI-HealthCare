// Read-only copies of the goal for code that still reads the old stores
// (30 Nov, plan step 5). HealthProfile.goals + targets are the only place a goal
// is WRITTEN; with GOALS_IN_PROFILE=true, after every profile write the old
// stores are overwritten from it, so every reader shows the same numbers:
//
//   HealthGoal   (dashboard, diet plan, coach, score, insights ...)  <- goals + targets
//   FitnessGoal  (exercise screen)                                  <- weekly fitness goals
//   User.profile.lifestyle stepGoal / sleepGoalHours / waterGoalMl  <- daily goals
//
// The numbers are COPIED from `targets`, never recalculated here (the HealthGoal
// pre-save hook is bypassed on purpose), so a copy can't disagree with the
// profile, recomp macros included. Removed in step 7, once every reader reads
// the profile directly.
//
// Rollout order: deploy -> scripts/migrateGoalsToProfile.js --apply ->
// GOALS_IN_PROFILE=true (Vercel AND Render) -> run the migration once more.

const mongoose = require('mongoose');
const { goalInputs } = require('./goalTargets');

// Goals step 7a (30 Nov): the GOALS_IN_PROFILE switch is gone, the profile path
// is the only path. Kept as a function only so existing call sites read the
// same; removed with the copies in step 7b. The env var is ignored.
const goalsInProfile = () => true;

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const isSet = (v) => v !== undefined && v !== null && v !== '';

// { $set, $unset } from a flat object: null / undefined -> $unset.
function setUnset(values) {
    const $set = {};
    const $unset = {};
    for (const [k, v] of Object.entries(values)) {
        if (isSet(v)) $set[k] = v;
        else $unset[k] = '';
    }
    const update = {};
    if (Object.keys($set).length) update.$set = $set;
    if (Object.keys($unset).length) update.$unset = $unset;
    return update;
}

// HealthGoal from the profile. No targets (no goal yet, or body facts
// missing): the existing HealthGoal is left as it is.
async function projectHealthGoal(userId, profile, { HealthGoal = require('../../../models/HealthGoal'), now = new Date() } = {}) {
    const t = profile?.targets;
    const input = goalInputs(profile, now);
    if (!t || !input) return null;
    const { fields } = input;
    const id = oid(userId);
    const existing = await HealthGoal.findOne({ userId: id, isActive: true }).sort({ createdAt: -1 }).lean();

    // Progress / ETA: HealthGoal's own arithmetic on the copied numbers.
    const progress = new HealthGoal({ ...fields, startWeight: existing?.startWeight ?? fields.currentWeight, weeklyRateKg: t.weeklyRateKg });
    progress.calculateProgress();

    const values = {
        goalType: fields.goalType,
        currentWeight: fields.currentWeight,
        targetWeight: fields.targetWeight,
        height: fields.height,
        age: fields.age,
        gender: fields.gender,
        activityLevel: fields.activityLevel || 'sedentary',
        targetDate: fields.targetDate ? new Date(fields.targetDate) : null,
        weeklyGoal: fields.weeklyGoal ?? null,
        isDiabetic: fields.isDiabetic,
        bmr: t.bmr,
        tdee: t.tdee,
        dailyCalorieTarget: t.calories,
        weeklyRateKg: t.weeklyRateKg,
        macroTargets: { protein: t.protein, carbs: t.carbs, fats: t.fats, fiber: t.fiber },
        calorieSource: t.calorieSource,
        manualCalorieTarget: t.calorieSource === 'manual' ? t.calories : null,
        progressPercent: progress.progressPercent ?? null,
        projectedCompletionDate: progress.projectedCompletionDate ?? null,
        isActive: true,
        updatedAt: now,
    };

    if (existing) {
        await HealthGoal.collection.updateOne({ _id: existing._id }, setUnset(values));
        return existing._id;
    }
    const doc = { userId: id, startWeight: fields.currentWeight, startDate: now, weeklyWeightLogs: [], unsafeOverrideAcknowledged: false, createdAt: now };
    for (const [k, v] of Object.entries(values)) if (isSet(v)) doc[k] = v;
    const res = await HealthGoal.collection.insertOne(doc);
    return res.insertedId;
}

// FitnessGoal: only once the profile has a weekly fitness goal.
async function projectFitnessGoal(userId, profile, { FitnessGoal = require('../../../models/FitnessGoal'), now = new Date() } = {}) {
    const g = profile?.goals || {};
    const weekly = { weeklyMinutesTarget: g.weeklyActiveMinutes, weeklyCaloriesTarget: g.weeklyWorkoutCalories, weeklyDistanceKmTarget: g.weeklyDistanceKm };
    if (!Object.values(weekly).some(isSet)) return null;
    const id = oid(userId);
    // FitnessGoal's own defaults for a target the user never set (what the screen showed).
    const values = {
        weeklyMinutesTarget: g.weeklyActiveMinutes ?? require('./exerciseTargets').exerciseTargets(profile)?.activeMinutesPerWeek ?? 150,
        weeklyCaloriesTarget: g.weeklyWorkoutCalories ?? 2000,
        weeklyDistanceKmTarget: g.weeklyDistanceKm ?? 10,
        updatedAt: now,
    };
    await FitnessGoal.collection.updateOne(
        { userId: id, isActive: true },
        { $set: values, $setOnInsert: { userId: id, isActive: true, createdAt: now } },
        { upsert: true },
    );
    return true;
}

// Daily goals kept as app settings on User (read by steps / sleep / water
// screens and insights): mirror exactly, unset when the profile has none.
async function projectDailyGoals(userId, profile, { User = require('../../../models/User') } = {}) {
    const g = profile?.goals || {};
    await User.collection.updateOne({ _id: oid(userId) }, setUnset({
        'profile.lifestyle.stepGoal': g.stepsPerDay,
        'profile.lifestyle.sleepGoalHours': g.sleepHoursPerNight,
        'profile.lifestyle.waterGoalMl': g.waterMlPerDay,
    }));
}

// All three from the stored profile (or the one given). Never throws: the
// profile write has committed; a failed copy is logged and the next write retries it.
async function projectGoals(userId, { profile, HealthProfile = require('../models/HealthProfile'), logger = console } = {}) {
    if (!goalsInProfile()) return { skipped: true };
    try {
        const p = profile || await HealthProfile.findOne({ user: oid(userId) }).lean();
        if (!p) return { skipped: true };
        const [goal] = await Promise.all([
            projectHealthGoal(userId, p),
            projectFitnessGoal(userId, p),
            projectDailyGoals(userId, p),
        ]);
        const cache = require('../../../utils/cache');
        await Promise.all([cache.delete(`dashboard:${userId}`), cache.delete(`health_goal:${userId}`)]).catch(() => {});
        return { healthGoalId: goal };
    } catch (err) {
        logger.error(`[HealthProfile] goal copy to old stores failed for user ${userId}: ${err.message}`);
        return { error: err.message };
    }
}

// Today's NutritionSummary keeps a snapshot of the calorie / macro goal (the
// nutrition screen, diet score and the nightly insight read it). It was only
// recalculated on a food / workout log, so a goal changed mid-day showed the
// old goal there until the next log while the dashboard showed the new one.
// Recalculated here with the same function the logs use (same rules: an
// active diet plan's targets still come first). Only when today's summary
// already exists: no empty row for a user who logged nothing. Past days keep
// the goal they had. Never throws.
async function refreshTodaySummary(userId, {
    NutritionSummary = require('../../../models/NutritionSummary'),
    recompute = (id, day) => require('../../../controllers/nutritionController').updateDailySummaryInternal(id, day),
    now = new Date(),
    logger = console,
} = {}) {
    try {
        const day = new Date(now.toISOString().split('T')[0]); // UTC midnight, as the summary is keyed
        if (!(await NutritionSummary.exists({ userId: oid(userId), date: day }))) return false;
        await recompute(String(userId), day);
        return true;
    } catch (err) {
        logger.error(`[HealthProfile] today's nutrition summary not refreshed for user ${userId}: ${err.message}`);
        return false;
    }
}

module.exports = { projectGoals, projectHealthGoal, projectFitnessGoal, projectDailyGoals, refreshTodaySummary, goalsInProfile };
