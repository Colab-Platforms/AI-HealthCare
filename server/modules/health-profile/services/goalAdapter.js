// Old goal APIs -> HealthProfile (30 Nov, plan step 5). With
// GOALS_IN_PROFILE=true these APIs keep their request and response shapes but
// WRITE only the profile (ProfileWriteService); the old stores are then copied
// from it (goalProjection). One writer, so a goal set on any screen is the same
// number everywhere.
//
//   saveGoalForm(userId, body)          POST / PUT /api/nutrition/goals, signup / profile-edit goal input
//   setManualCalories(userId, kcal|null) PATCH /api/nutrition/goals/calorie-override
//   setDailyGoals(userId, body)         PATCH /api/nutrition/lifestyle-goals
//   setWeeklyFitness(userId, body)      PUT /api/exercise/goals
// Each returns { profile } after the copy, or throws the write service's errors
// (400 ProfileInputError, 422 PaceConsentError).

const HealthGoal = require('../../../models/HealthGoal');
const write = require('./profileWriteService');
const { projectGoals } = require('./goalProjection');
const { DIRECTION } = require('./goalMigration');

const ACTIVITY_LEVELS = HealthGoal.schema.path('activityLevel').enumValues;
const GENDERS = HealthGoal.schema.path('gender').enumValues;
const positive = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
};

// The goal form (old goal screen / onboarding) as profile sections.
// `currentFocus`: the profile's fitnessFocus, so only "muscle" follows the form.
function goalFormSections(body = {}, currentFocus = [], { resetManual = true } = {}) {
    const goals = {};
    const goalType = body.goalType ?? body.goal;
    const direction = DIRECTION[goalType];
    if (direction) {
        goals.weightDirection = direction;
        const others = (currentFocus || []).filter((f) => f !== 'muscle');
        const focus = goalType === 'muscle_gain' ? ['muscle', ...others] : others;
        goals.fitnessFocus = focus.length ? focus : null;
    }
    if (direction && direction !== 'maintain' && positive(body.targetWeight)) goals.targetWeightKg = positive(body.targetWeight);
    // How fast: a date (or weeks) wins over a pace, as in the formula; neither = unchanged.
    const date = HealthGoal.resolveTargetDate({ targetDate: body.targetDate, targetWeeks: body.targetWeeks });
    if (date) goals.targetDate = date;
    else if (positive(body.weeklyGoal)) goals.paceKgPerWeek = positive(body.weeklyGoal);
    // Resubmitting the goal screen reverts to the formula (old behaviour);
    // onboarding / profile-edit goal input never touched typed calories.
    if (resetManual) goals.calorieTargetManual = null;

    const sections = { goals };
    const bodyFacts = {};
    if (positive(body.currentWeight)) bodyFacts.weightKg = positive(body.currentWeight);
    if (positive(body.height)) bodyFacts.heightCm = positive(body.height);
    if (Object.keys(bodyFacts).length) sections.body = bodyFacts;
    const basic = {};
    if (positive(body.age)) basic.age = positive(body.age);
    if (GENDERS.includes(body.gender)) basic.gender = body.gender;
    if (Object.keys(basic).length) sections.basic = basic;
    if (ACTIVITY_LEVELS.includes(body.activityLevel)) sections.lifestyle = { activityLevel: body.activityLevel };
    return sections;
}

async function currentProfile(userId) {
    return require('../models/HealthProfile').findOne({ user: userId }).lean();
}

// Write, then copy to the old stores even when nothing changed (a goal that
// was never copied gets its copy now).
async function writeAndProject(userId, sections, opts) {
    const res = await write.updateSections(String(userId), sections, { source: 'manual', ...opts });
    if (!res.changed) await projectGoals(userId, { profile: res.profile }); // a change was copied after its commit
    return { profile: res.profile, changed: res.changed };
}

async function saveGoalForm(userId, body = {}, { acknowledgeUnsafe = body.acknowledgeUnsafe === true, resetManual = true } = {}) {
    const p = await currentProfile(userId);
    return writeAndProject(userId, goalFormSections(body, p?.goals?.fitnessFocus, { resetManual }), { acknowledgeUnsafe });
}

// Onboarding / old profile-edit goal input ({ goal, targetWeight, weeklyGoal }).
// These never asked for pace consent (the formula caps the pace) and never
// failed the signup or the edit: errors are logged, not thrown.
async function saveOnboardingGoal(userId, input, { logger = console } = {}) {
    try {
        const g = (await currentProfile(userId))?.goals || {};
        const body = { ...(input || {}) };
        // Same defaults the old goal creation used (healthGoalService.syncGoal):
        // no goal type -> general health; no pace and no date -> 0.5 kg/week.
        if (!DIRECTION[body.goal ?? body.goalType] && !g.weightDirection) body.goal = 'general_health';
        if (!positive(body.weeklyGoal) && !body.targetDate && !body.targetWeeks && !g.paceKgPerWeek && !g.targetDate) {
            body.weeklyGoal = require('../../../services/healthGoalService').DEFAULT_WEEKLY_GOAL;
        }
        return await saveGoalForm(userId, body, { acknowledgeUnsafe: true, resetManual: false });
    } catch (err) {
        logger.error(`[HealthProfile] onboarding goal not saved for user ${userId}: ${err.message}`);
        return null;
    }
}

async function setManualCalories(userId, kcal) {
    return writeAndProject(userId, { goals: { calorieTargetManual: kcal ?? null } }, {});
}

async function setDailyGoals(userId, { stepGoal, sleepGoalHours, waterGoalMl } = {}) {
    const goals = {};
    if (stepGoal !== undefined) goals.stepsPerDay = stepGoal;
    if (sleepGoalHours !== undefined) goals.sleepHoursPerNight = sleepGoalHours;
    if (waterGoalMl !== undefined) goals.waterMlPerDay = waterGoalMl;
    return writeAndProject(userId, { goals }, {});
}

async function setWeeklyFitness(userId, { weeklyMinutesTarget, weeklyCaloriesTarget, weeklyDistanceKmTarget } = {}) {
    const goals = {};
    if (weeklyMinutesTarget !== undefined) goals.weeklyActiveMinutes = Number(weeklyMinutesTarget);
    if (weeklyCaloriesTarget !== undefined) goals.weeklyWorkoutCalories = Number(weeklyCaloriesTarget);
    if (weeklyDistanceKmTarget !== undefined) goals.weeklyDistanceKm = Number(weeklyDistanceKmTarget);
    return writeAndProject(userId, { goals }, {});
}

// The active HealthGoal copy, as the old APIs return it.
async function activeHealthGoal(userId) {
    return HealthGoal.findOne({ userId, isActive: true }).sort({ createdAt: -1 });
}

module.exports = { goalFormSections, saveGoalForm, saveOnboardingGoal, setManualCalories, setDailyGoals, setWeeklyFitness, activeHealthGoal };
