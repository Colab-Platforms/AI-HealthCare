// What to copy into HealthProfile.goals for one user (30 Nov). Pure, no DB:
// scripts/migrateGoalsToProfile.js loads the old stores and writes the result
// through ProfileWriteService.
//
//   planGoalMigration({ profile, healthGoal, fitnessGoal, lifestyle })
//     -> { goals: {...}, lifestyle: {...}, notes: [...] }   (empty objects = nothing to copy)
//
// Old stores:
//   healthGoal   active HealthGoal (weight goal, pace, manual calories, activity)
//   fitnessGoal  active FitnessGoal (weekly minutes / calories / km)
//   lifestyle    User.profile.lifestyle as stored (stepGoal, sleepGoalHours, waterGoalMl)
//   profile      the HealthProfile (fitness.primaryGoal is read too)
//
// Rule: a value already in HealthProfile is never replaced (the user may have
// changed it there since), so the migration is idempotent and safe to re-run.
// Values outside the HealthProfile ranges are skipped and noted.

const DIRECTION = {
    weight_loss: 'lose',
    weight_gain: 'gain',
    muscle_gain: 'gain',
    maintain: 'maintain',
    maintenance: 'maintain',
    // purpose, not a weight change: calories were maintenance for these
    general_health: 'maintain',
    health_improvement: 'maintain',
    disease_management: 'maintain',
};

const RANGES = {
    targetWeightKg: [1, 500],
    paceKgPerWeek: [0.01, 2],
    calorieTargetManual: [800, 6000],
    stepsPerDay: [1000, 50000],
    sleepHoursPerNight: [4, 12],
    waterMlPerDay: [500, 10000],
    weeklyActiveMinutes: [0, 5000],
    weeklyWorkoutCalories: [0, 50000],
    weeklyDistanceKm: [0, 1000],
};

// Free text from the old fitness screen -> fitnessFocus.
function focusFromText(text) {
    const t = String(text || '').toLowerCase();
    if (!t.trim()) return null;
    if (/muscle|strength|bulk|tone|gym|weight\s*train|hypertroph/.test(t)) return 'muscle';
    if (/endurance|stamina|cardio|run|marathon|cycl|swim/.test(t)) return 'endurance';
    if (/flexib|mobility|yoga|stretch/.test(t)) return 'flexibility';
    return 'general';
}

const has = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);

function planGoalMigration({ profile = {}, healthGoal = null, fitnessGoal = null, lifestyle = null } = {}) {
    const current = profile?.goals || {};
    const goals = {};
    const notes = [];

    const put = (key, value, from) => {
        if (!has(value) || has(current[key])) return;
        const range = RANGES[key];
        if (range) {
            const n = Number(value);
            if (!Number.isFinite(n) || n < range[0] || n > range[1]) {
                notes.push(`skipped ${key}=${value} from ${from} (outside ${range[0]}-${range[1]})`);
                return;
            }
            goals[key] = n;
            return;
        }
        goals[key] = value;
    };

    if (healthGoal) {
        const direction = DIRECTION[healthGoal.goalType];
        if (!direction && healthGoal.goalType) notes.push(`unknown goalType ${healthGoal.goalType}`);
        put('weightDirection', direction, 'HealthGoal');
        if (healthGoal.goalType === 'muscle_gain') put('fitnessFocus', ['muscle'], 'HealthGoal');
        if (direction && direction !== 'maintain') {
            put('targetWeightKg', healthGoal.targetWeight, 'HealthGoal');
            // One of the two, the one the formula uses: a target date wins over a pace.
            const hasPace = has(current.paceKgPerWeek) || has(current.targetDate);
            if (!hasPace && healthGoal.targetDate) put('targetDate', new Date(healthGoal.targetDate), 'HealthGoal');
            else if (!hasPace) put('paceKgPerWeek', healthGoal.weeklyGoal, 'HealthGoal');
        }
        if (healthGoal.calorieSource === 'manual') put('calorieTargetManual', healthGoal.manualCalorieTarget, 'HealthGoal');
    }

    if (fitnessGoal) {
        put('weeklyActiveMinutes', fitnessGoal.weeklyMinutesTarget, 'FitnessGoal');
        put('weeklyWorkoutCalories', fitnessGoal.weeklyCaloriesTarget, 'FitnessGoal');
        put('weeklyDistanceKm', fitnessGoal.weeklyDistanceKmTarget, 'FitnessGoal');
    }

    if (lifestyle) {
        put('stepsPerDay', lifestyle.stepGoal, 'User.lifestyle');
        put('sleepHoursPerNight', lifestyle.sleepGoalHours, 'User.lifestyle');
        put('waterMlPerDay', lifestyle.waterGoalMl, 'User.lifestyle');
    }

    // Old fitness screen's "primary goal" (free text) when nothing else set the focus.
    if (!has(current.fitnessFocus) && !goals.fitnessFocus) {
        const focus = focusFromText(profile?.fitness?.primaryGoal);
        if (focus) goals.fitnessFocus = [focus];
    }

    // Activity (calories follow it): the user's LATEST own pick wins. The goal
    // screen's pick fills an empty profile value, and replaces a different one
    // unless the user changed the profile's value after the goal was saved. A
    // profile value that only came from a migration counts as older than any goal,
    // so what the app shows today (the goal's calories) does not silently change.
    const lifestylePatch = {};
    const goalActivity = healthGoal?.activityLevel;
    const profileActivity = profile?.lifestyle?.activityLevel;
    if (goalActivity && !has(profileActivity)) {
        lifestylePatch.activityLevel = goalActivity;
    } else if (goalActivity && profileActivity && goalActivity !== profileActivity) {
        const meta = profile?.lifestyle?.meta || {};
        const profileAt = meta.source === 'migration' ? 0 : new Date(meta.updatedAt || 0).getTime();
        const goalAt = new Date(healthGoal.updatedAt || 0).getTime();
        if (goalAt >= profileAt) {
            lifestylePatch.activityLevel = goalActivity;
            notes.push(`activity ${profileActivity} -> ${goalActivity} (goal screen pick is newer)`);
        } else {
            notes.push(`activity differs: goal ${goalActivity}, profile ${profileActivity} (profile is newer, kept)`);
        }
    }

    return { goals, lifestyle: lifestylePatch, notes };
}

module.exports = { planGoalMigration, focusFromText, DIRECTION };
