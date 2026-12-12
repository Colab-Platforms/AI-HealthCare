const mongoose = require('mongoose');

// One HealthProfile per user: the master copy of who the user is health-wise
// (slow-changing facts). Daily/time-series data (wearables, food logs, labs,
// symptoms) stays in its own models and is NOT stored here.
//
// Only ProfileWriteService writes this collection. It also keeps the legacy
// User.profile health fields in sync as a mirror, in the same transaction.

const SOURCES = ['manual', 'device', 'report', 'chat', 'migration'];

// Provenance carried by every list item and every scalar section.
const provenance = {
    source: { type: String, enum: SOURCES, required: true },
    verified: { type: Boolean, default: true }, // false = AI-extracted, not yet confirmed by the user
    updatedAt: { type: Date, default: Date.now },
};
const metaSchema = new mongoose.Schema(provenance, { _id: false });

// A list is "missing" (never asked), "none" (user said none) or "has_items".
// Keeping none separate from missing stops the coach asking the same question again.
const LIST_STATES = ['missing', 'none', 'has_items'];
const FITNESS_FOCUS = ['muscle', 'endurance', 'flexibility', 'general'];
const listOf = (itemSchema) => ({
    state: { type: String, enum: LIST_STATES, default: 'missing' },
    items: { type: [itemSchema], default: [] },
});
const item = (fields) => new mongoose.Schema({ ...fields, ...provenance }); // items keep _id for edit/delete

const conditionSchema = item({
    name: { type: String, required: true, trim: true },
    status: { type: String, enum: ['active', 'controlled', 'resolved', 'unknown'], default: 'unknown' },
    diagnosedYear: { type: Number, min: 1900, max: 2100 },
});

const medicationSchema = item({
    name: { type: String, required: true, trim: true },
    dose: { type: String, trim: true },        // as the user said it, e.g. "500mg"
    frequency: { type: String, trim: true },   // e.g. "twice_daily"
    since: { type: Date },
    active: { type: Boolean, default: true },
});

const allergySchema = item({
    allergen: { type: String, required: true, trim: true },
    type: { type: String, enum: ['food', 'drug', 'other', 'unknown'], default: 'unknown' },
    severity: { type: String, enum: ['mild', 'moderate', 'severe', 'unknown'], default: 'unknown' },
    reaction: { type: String, trim: true },
});

const surgerySchema = item({
    name: { type: String, required: true, trim: true },
    year: { type: Number, min: 1900, max: 2100 },
    bodyPart: { type: String, trim: true },
});

const familyHistorySchema = item({
    relation: { type: String, trim: true },
    condition: { type: String, required: true, trim: true },
});

// Food intolerances (26 Nov): not allergies (no immune reaction) but they still
// decide what a meal plan may contain ("lactose": no milk / paneer unless lactose-free).
const intoleranceSchema = item({
    name: { type: String, required: true, trim: true },        // e.g. "lactose", "gluten", "spicy food"
    severity: { type: String, enum: ['mild', 'moderate', 'severe', 'unknown'], default: 'unknown' },
    reaction: { type: String, trim: true },                    // e.g. "bloating", "acidity"
});

// Mental health (26 Nov): handled gently by the coach; never diagnosed by it.
const mentalHealthSchema = item({
    name: { type: String, required: true, trim: true },        // as the user says it, e.g. "anxiety", "depression"
    status: { type: String, enum: ['active', 'managed', 'past', 'unknown'], default: 'unknown' },
    treatment: { type: String, enum: ['none', 'therapy', 'medication', 'both', 'unknown'], default: 'unknown' },
    since: { type: Number, min: 1900, max: 2100 },             // year
});

// Physical disabilities (26 Nov): what the user lives with long term, so
// exercise / activity / meal advice fits them ("uses a wheelchair": no step
// targets as such, chair exercises; "low vision": no app-only cues).
const disabilitySchema = item({
    name: { type: String, required: true, trim: true },        // as the user says it, e.g. "left leg amputation"
    area: { type: String, enum: ['mobility', 'vision', 'hearing', 'speech', 'upper_limb', 'lower_limb', 'spine', 'other'], default: 'other' },
    severity: { type: String, enum: ['mild', 'moderate', 'severe', 'unknown'], default: 'unknown' },
    aid: { type: String, trim: true },                         // e.g. "wheelchair", "walker", "prosthetic leg", "hearing aid"
    notes: { type: String, trim: true },
});

const healthProfileSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },

    basic: {
        dateOfBirth: Date,
        age: { type: Number, min: 0, max: 120 }, // kept because onboarding may send age without DOB
        gender: { type: String, enum: ['male', 'female', 'other'] },
        bloodGroup: String,
        city: String,
        state: String,
        country: String,
        language: String,
        meta: metaSchema,
    },

    body: {
        heightCm: { type: Number, min: 0, max: 300 },
        weightKg: { type: Number, min: 0, max: 500 },
        waistCm: { type: Number, min: 0, max: 300 },
        bodyFatPct: { type: Number, min: 0, max: 100 },
        meta: metaSchema,
    },

    conditions: listOf(conditionSchema),
    medications: listOf(medicationSchema),
    allergies: listOf(allergySchema),
    surgeries: listOf(surgerySchema),
    familyHistory: listOf(familyHistorySchema),
    disabilities: listOf(disabilitySchema),
    intolerances: listOf(intoleranceSchema),
    mentalHealth: listOf(mentalHealthSchema),

    lifestyle: {
        // 'no' = not currently (legacy boolean false); never/former only when the user says so
        smoking: { type: String, enum: ['no', 'never', 'former', 'current'] },
        smokingFrequency: String,
        alcohol: { type: String, enum: ['no', 'never', 'former', 'current'] },
        alcoholFrequency: String,
        profession: { type: String, enum: ['desk_job', 'physically_active_job', 'mixed', 'other'] },
        workShift: { type: String, enum: ['day', 'night', 'rotating', 'other'] },
        activityLevel: String,
        sleepHours: { type: Number, min: 0, max: 24 },
        stressLevel: { type: String, enum: ['low', 'moderate', 'high'] },
        meta: metaSchema,
    },

    diet: {
        preference: { type: String, enum: ['vegetarian', 'non-vegetarian', 'vegan', 'eggetarian', 'jain', 'other'] },
        region: String,
        likes: [String],
        dislikes: [String],
        // from the app's diet preferences screen (was User.profile.dietPreferences)
        cuisinePreference: String,
        mealsPerDay: String,
        restrictions: [String],
        // from the food preferences screen (was User.foodPreferences); likes = preferredFoods,
        // dislikes = foodsToAvoid (incl. dishes rejected in the diet plan), region above
        dietaryRestrictions: [String], // allergies / intolerances / religious, as the user typed them
        dietaryDo: [String],
        dietaryDont: [String],
        mealPatterns: { breakfast: [String], lunch: [String], snacks: [String], dinner: [String] },
        meta: metaSchema,
    },

    fitness: {
        experience: { type: String, enum: ['beginner', 'intermediate', 'advanced'] },
        preferredExercise: [String], // = old User.profile.fitnessProfile.exercisePreference
        equipment: [String],
        limitations: [String], // injuries / movements to avoid
        // from the app's fitness screen (was User.profile.fitnessProfile)
        primaryGoal: String,
        biggestChallenge: String,
        meta: metaSchema,
    },

    // Diabetes details (was User.profile.diabetesProfile). The condition itself
    // ("Type 2 Diabetes") stays a conditions item; this holds how it is managed.
    diabetes: {
        type: { type: String, enum: ['Type 1', 'Type 2', 'Prediabetes', 'Gestational'] },
        diagnosisYear: Number,
        status: { type: String, enum: ['Controlled', 'Uncontrolled', 'Newly diagnosed'] },
        hba1c: Number,
        glucoseMonitoring: String,
        fastingGlucose: String,
        postMealGlucose: String,
        testingFrequency: String,
        onMedication: Boolean,
        medicationType: [String],
        insulinTiming: String,
        recentDosageChange: Boolean,
        meta: metaSchema,
    },

    // Everything the user WANTS, in one place (30 Nov). The only stored goal:
    // weight, fitness, sleep and water targets are read from here. Flat keys
    // so a PATCH of one target never resets the others.
    goals: {
        primary: [String],              // onboarding "What matters to you?" (Better Sleep, Manage Diabetes ...)
        other: String,
        timeline: String,
        // weight goal
        weightDirection: { type: String, enum: ['lose', 'gain', 'maintain'] },
        targetWeightKg: { type: Number, min: 0, max: 500 },
        targetDate: Date,
        paceKgPerWeek: { type: Number, min: 0, max: 2 },
        unsafePaceAcknowledged: Boolean, // user confirmed a pace above the safe cap
        // fitness goal: what the training is for; "gain + muscle" = lean bulk, "maintain + muscle" = recomp
        // Checked at array level: with `default: undefined` Mongoose skips per-item enum checks.
        fitnessFocus: {
            type: [String],
            default: undefined,
            validate: {
                validator: (v) => !v || v.every((x) => FITNESS_FOCUS.includes(x)),
                message: `fitnessFocus must be any of: ${FITNESS_FOCUS.join(', ')}`,
            },
        },
        stepsPerDay: { type: Number, min: 1000, max: 50000 },
        weeklyActiveMinutes: { type: Number, min: 0, max: 5000 },
        weeklyWorkoutCalories: { type: Number, min: 0, max: 50000 },
        weeklyDistanceKm: { type: Number, min: 0, max: 1000 },
        // sleep + water
        sleepHoursPerNight: { type: Number, min: 4, max: 12 },
        waterMlPerDay: { type: Number, min: 500, max: 10000 },
        // calories the user typed in themselves; unset = calculated
        calorieTargetManual: { type: Number, min: 800, max: 6000 },
        meta: metaSchema,
    },

    // Calculated from basic + body + lifestyle + conditions + goals by
    // ProfileWriteService (services/goalTargets.js) in the same write, so it is
    // never out of step with them. Clients can read it, never write it.
    targets: {
        goalType: String,               // weight_loss / weight_gain / muscle_gain / maintain (what the formula used)
        bmr: Number,
        tdee: Number,
        calories: Number,
        protein: Number,
        carbs: Number,
        fats: Number,
        fiber: Number,
        weeklyRateKg: Number,           // pace actually used, after the safety cap
        calorieSource: { type: String, enum: ['auto', 'manual'] },
        isDefault: Boolean,             // no goal chosen yet: calories to keep the current weight
        // Why these numbers need a doctor's word (11 Dec): kidney (protein capped),
        // dialysis, pregnancy, under_18. Absent when there is none.
        cautions: { type: [String], default: undefined },
        computedAt: Date,
    },

    // Out-of-range markers from the user's OWN reports (3 Dec), rebuilt from
    // all own reports by services/labFindings.js on every upload / delete /
    // owner change. One row per marker: its newest value by REPORT date (a
    // thyroid result stays when a later CBC has no TSH), last 3 values in the
    // same unit, trend. A marker back in range is dropped. Derived: written
    // only by ProfileWriteService.setLabFindings, never by a client; it never
    // changes conditions / goals / medicines (those need the user's OK).
    labFindings: {
        items: {
            type: [new mongoose.Schema({
                key: { type: String, required: true },        // canonical marker name
                name: String,                                 // as printed on the report
                value: Number,
                unit: String,
                status: { type: String, enum: ['high', 'low', 'abnormal'] },
                normalRange: String,
                reportId: { type: mongoose.Schema.Types.ObjectId, ref: 'HealthReport' },
                reportDate: Date,
                history: [new mongoose.Schema({ value: Number, reportDate: Date }, { _id: false })], // oldest -> newest, max 3
                trend: { type: String, enum: ['new', 'improving', 'worsening', 'same'] },
            }, { _id: false })],
            default: undefined,
        },
        latestReportDate: Date,
        computedAt: Date,
    },

    // What the user's own home readings say (services/vitalFindings.js, 4 Dec):
    // 14-day averages with 3+ readings for BP and fasting sugar, newest HbA1c.
    // Derived: written only by ProfileWriteService.setVitalFindings; never adds a condition.
    vitalFindings: {
        bp: {
            status: { type: String, enum: ['normal', 'elevated', 'high', 'very_high'] },
            avgSystolic: Number,
            avgDiastolic: Number,
            readings: Number,
            highReadings: Number,
            lastAt: Date,
        },
        fastingSugar: {
            status: { type: String, enum: ['low', 'normal', 'prediabetes', 'high'] },
            avg: Number,
            unit: String,
            readings: Number,
            lastAt: Date,
        },
        hba1c: {
            status: { type: String, enum: ['normal', 'prediabetes', 'high'] },
            value: Number,
            recordedAt: Date,
        },
        windowDays: Number,
        computedAt: Date,
    },

    coachPreferences: {
        language: String,
        answerLength: { type: String, enum: ['short', 'normal', 'detailed'] },
        checkinsEnabled: { type: Boolean, default: true },
        meta: metaSchema,
    },

    // Optimistic lock: a chat-extracted write and a user edit racing each
    // other can't silently overwrite one another.
    version: { type: Number, default: 1 },
}, { timestamps: true, collection: 'health_profiles' });

healthProfileSchema.statics.SOURCES = SOURCES;
healthProfileSchema.statics.LIST_SECTIONS = ['conditions', 'medications', 'allergies', 'surgeries', 'familyHistory', 'disabilities', 'intolerances', 'mentalHealth'];
healthProfileSchema.statics.SCALAR_SECTIONS = ['basic', 'body', 'lifestyle', 'diet', 'fitness', 'goals', 'diabetes', 'coachPreferences'];
// Written only by ProfileWriteService from the other sections; never by a client.
healthProfileSchema.statics.DERIVED_SECTIONS = ['targets', 'labFindings', 'vitalFindings'];

module.exports = mongoose.models.HealthProfile || mongoose.model('HealthProfile', healthProfileSchema);
