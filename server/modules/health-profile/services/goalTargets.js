// Daily calorie + macro targets from the HealthProfile (30 Nov). Pure, no DB.
// Called by ProfileWriteService inside every write, so `targets` is always
// calculated from the facts saved in that same write: one writer, no stale copy.
//
//   computeTargets(profile, now) -> { goalType, bmr, tdee, calories, protein, carbs,
//                                     fats, fiber, weeklyRateKg, calorieSource, computedAt } | null
//
// The formula is HealthGoal's own (Mifflin-St Jeor, activity multiplier, safe
// pace cap, safety floor, diabetic macro split), reused through
// HealthGoal.computeDraft, so a target here and on a HealthGoal with the same
// inputs is the same number.
//
// Goal mapping (weight direction + fitness focus):
//   lose                -> weight_loss
//   gain + muscle       -> muscle_gain   (lean bulk: smaller surplus, high protein)
//   gain                -> weight_gain
//   maintain            -> maintain
//   maintain + muscle   -> maintenance calories, muscle_gain protein (recomp)
//
// null when there is nothing to calculate from: no weight direction yet, or
// age / gender / height / weight missing (readers then use their defaults).

const HealthGoal = require('../../../models/HealthGoal');
const { ageFrom, isDiabetic } = require('./profileFacts');

const ACTIVITY_LEVELS = HealthGoal.schema.path('activityLevel').enumValues;
const GENDERS = HealthGoal.schema.path('gender').enumValues;
const ACTIVITY_ALIASES = {
    light: 'lightly_active', lightly: 'lightly_active', lightly_active: 'lightly_active',
    moderate: 'moderate', moderately_active: 'moderately_active',
    active: 'very_active', very_active: 'very_active',
    extra_active: 'extremely_active', extremely_active: 'extremely_active', super_active: 'extremely_active',
    sedentary: 'sedentary',
};

const positive = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
};

function activityOf(level) {
    const key = String(level || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    const mapped = ACTIVITY_ALIASES[key] || key;
    return ACTIVITY_LEVELS.includes(mapped) ? mapped : undefined; // undefined -> HealthGoal default (sedentary)
}

function goalTypeOf(direction, muscle) {
    if (direction === 'lose') return 'weight_loss';
    if (direction === 'gain') return muscle ? 'muscle_gain' : 'weight_gain';
    if (direction === 'maintain') return 'maintain';
    return null;
}

// The HealthGoal fields the formula needs, or null if something is missing.
function goalInputs(profile, now = new Date()) {
    if (!profile) return null;
    const g = profile.goals || {};
    const muscle = (g.fitnessFocus || []).includes('muscle');
    // No weight goal chosen yet: the calories to keep the current weight (1 Dec),
    // so every screen and insight has the same target instead of its own
    // default (2100 / 2000 / 1800 / none). Marked isDefault; the user's own
    // goal replaces it the moment one is set.
    const isDefault = !g.weightDirection;
    const goalType = goalTypeOf(g.weightDirection || 'maintain', muscle);
    if (!goalType) return null;

    const age = positive(ageFrom(profile.basic, now));
    const gender = GENDERS.includes(profile.basic?.gender) ? profile.basic.gender : undefined;
    const height = positive(profile.body?.heightCm);
    const currentWeight = positive(profile.body?.weightKg);
    if (!age || !gender || !height || !currentWeight) return null;

    return {
        muscle,
        isDefault,
        fields: {
            goalType,
            currentWeight,
            targetWeight: goalType === 'maintain' ? currentWeight : (positive(g.targetWeightKg) ?? currentWeight),
            height,
            age,
            gender,
            activityLevel: activityOf(profile.lifestyle?.activityLevel),
            targetDate: g.targetDate || undefined,
            weeklyGoal: positive(g.paceKgPerWeek),
            isDiabetic: isDiabetic(profile),
        },
    };
}

const r = (v) => (Number.isFinite(v) ? Math.round(v) : undefined);

function computeTargets(profile, now = new Date()) {
    const input = goalInputs(profile, now);
    if (!input) return null;
    const { fields, muscle } = input;

    const draft = HealthGoal.computeDraft(fields);
    const manual = positive(profile.goals?.calorieTargetManual);
    if (manual) {
        // Same as HealthGoal's pre-save for a manual target: pace solved back
        // from the calories, macros split from the typed calories.
        draft.dailyCalorieTarget = manual;
        draft.weeklyRateKg = Math.round((((manual - draft.tdee) * 7) / HealthGoal.KCAL_PER_KG_FAT) * 100) / 100;
        draft.macroTargets = undefined;
        draft.calculateMacros();
    }

    let macros = draft.macroTargets || {};
    if (fields.goalType === 'maintain' && muscle) {
        // Recomp: maintenance calories, muscle-building protein.
        const recomp = new HealthGoal({ ...fields, goalType: 'muscle_gain' });
        recomp.dailyCalorieTarget = draft.dailyCalorieTarget;
        recomp.calculateMacros();
        macros = recomp.macroTargets || {};
    }

    return {
        goalType: fields.goalType,
        bmr: r(draft.bmr),
        tdee: r(draft.tdee),
        calories: r(draft.dailyCalorieTarget),
        protein: r(macros.protein),
        carbs: r(macros.carbs),
        fats: r(macros.fats),
        fiber: r(macros.fiber),
        weeklyRateKg: Number.isFinite(draft.weeklyRateKg) ? draft.weeklyRateKg : 0,
        calorieSource: manual ? 'manual' : 'auto',
        ...(input.isDefault ? { isDefault: true } : {}),
        computedAt: now,
    };
}

// Is the weight pace this profile asks for above the safe cap? HealthGoal's own
// check (same caps as the calorie formula). { isUnsafe: false } when there is
// no weight goal to judge.
function checkPace(profile, now = new Date()) {
    const input = goalInputs(profile, now);
    if (!input) return { isUnsafe: false };
    const { goalType, currentWeight, targetWeight, targetDate, weeklyGoal } = input.fields;
    const rate = HealthGoal.checkRequestedRate({ goalType, currentWeight, targetWeight, targetDate, weeklyGoal });
    // No pace and no date from the user: nothing was asked for, the safe pace is
    // simply used. Assuming 12 weeks made "gain 50 -> 70 kg" look like 1.7 kg/week
    // and refused the save with 422 (2 Dec).
    if (!rate.timeframeReceived) return { ...rate, isUnsafe: false };
    return rate;
}

// The consent message every goal API returns (was in nutritionController).
function paceWarning(rateCheck) {
    const over = rateCheck.timeframeReceived
        ? `over ${rateCheck.weeksUsed} weeks`
        : `over ${rateCheck.weeksUsed} weeks, assumed because no timeframe was received`;
    return `Your requested pace (${Math.abs(rateCheck.requestedWeeklyRate)} kg/week ${over}) exceeds the safe maximum (${rateCheck.maxRate} kg/week) for this goal. We'll use the safe pace instead — resubmit with acknowledgeUnsafe: true to confirm and proceed.`;
}

// Consent-flow fields every goal response shares.
const paceDetails = (rateCheck) => ({
    weeksUsed: rateCheck.weeksUsed ?? null,
    timeframeReceived: rateCheck.timeframeReceived ?? null,
});

// Same targets apart from when they were computed.
function sameTargets(a, b) {
    const strip = (t) => {
        if (!t) return null;
        const { computedAt, ...rest } = t;
        return JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k] ?? null]));
    };
    return strip(a) === strip(b);
}

module.exports = { computeTargets, checkPace, paceWarning, paceDetails, goalInputs, goalTypeOf, activityOf, sameTargets };
