const mongoose = require('mongoose');

const healthGoalSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  goalType: {
    type: String,
    enum: ['weight_loss', 'weight_gain', 'muscle_gain', 'maintain', 'maintenance', 'health_improvement', 'general_health', 'disease_management'],
    required: true
  },
  currentWeight: {
    type: Number,
    required: true,
    min: [30, 'Weight must be at least 30kg'],
    max: [300, 'Weight must be less than 300kg']
  },
  targetWeight: {
    type: Number,
    required: true,
    min: [30, 'Target weight must be at least 30kg'],
    max: [300, 'Weight must be less than 300kg']
  },
  height: {
    type: Number, // in cm
    required: true,
    min: [100, 'Height must be at least 100cm'],
    max: [250, 'Height must be less than 250cm']
  },
  age: {
    type: Number,
    required: true,
    min: [1, 'Age must be at least 1'],
    max: [120, 'Age must be less than 120']
  },
  gender: {
    type: String,
    enum: ['male', 'female', 'other'],
    required: true
  },
  activityLevel: {
    type: String,
    enum: ['sedentary', 'lightly_active', 'moderately_active', 'moderate', 'very_active', 'extremely_active'],
    default: 'sedentary'
  },
  targetDate: Date,
  // Pace the user picked at onboarding (kg/week, 0.25 / 0.5 / 1). Used when
  // there is a target weight but no target date (resolveRequestedRate).
  weeklyGoal: { type: Number, min: 0, max: 2 },

  // Calculated values
  bmr: Number, // Basal Metabolic Rate
  tdee: Number, // Total Daily Energy Expenditure
  dailyCalorieTarget: Number,
  // The actual weekly weight-change rate (kg) used to derive dailyCalorieTarget, AFTER capping
  // to a physiologically realistic max — lets the UI tell the user their real ETA vs. what they asked for
  weeklyRateKg: Number,
  // Manual calorie override: when set, dailyCalorieTarget uses this value instead of the
  // calculateCalorieTarget() formula. Reset to 'auto' whenever the user resubmits the goal
  // form (goalType/targetWeight/timeframe/etc.) — auto-calc always wins over a stale override.
  calorieSource: {
    type: String,
    enum: ['auto', 'manual'],
    default: 'auto'
  },
  manualCalorieTarget: Number,
  // True only when the user explicitly confirmed a manual calorie target below
  // their personalized safety floor after seeing a warning — an audit trail,
  // not a bypass: an absolute hard floor still can never be crossed regardless.
  unsafeOverrideAcknowledged: { type: Boolean, default: false },

  macroTargets: {
    protein: Number, // grams
    carbs: Number, // grams
    fats: Number, // grams
    fiber: Number // grams — 14g per 1000 kcal (USDA/WHO)
  },

  // Progress tracking
  startWeight: Number,
  startDate: {
    type: Date,
    default: Date.now
  },
  weeklyWeightLogs: [{
    weight: Number,
    date: Date,
    notes: String
  }],
  // Derived, recomputed on every save — persisted so the dashboard can show it
  // without the user having to reopen the goal-edit form.
  progressPercent: { type: Number, min: 0, max: 100 },
  projectedCompletionDate: Date,

  // Preferences
  dietaryPreference: {
    type: String,
    enum: ['vegetarian', 'vegan', 'non-vegetarian', 'eggetarian', 'jain', 'paleo', 'keto', 'other'],
    // No default: a silent 'non-vegetarian' here was read as the user's diet.
    // Diet type is resolved from the profile (utils/dietaryPreference.js).
  },
  allergies: [String],
  dislikedFoods: [String],

  isActive: {
    type: Boolean,
    default: true
  },
  isDiabetic: {
    type: Boolean,
    default: false
  }
}, {
  timestamps: true
});

// Calculate BMR using Mifflin-St Jeor Equation
healthGoalSchema.methods.calculateBMR = function () {
  if (this.gender === 'male') {
    this.bmr = (10 * this.currentWeight) + (6.25 * this.height) - (5 * this.age) + 5;
  } else {
    this.bmr = (10 * this.currentWeight) + (6.25 * this.height) - (5 * this.age) - 161;
  }
  return this.bmr;
};

// Calculate TDEE based on activity level
healthGoalSchema.methods.calculateTDEE = function () {
  const activityMultipliers = {
    sedentary: 1.2,
    lightly_active: 1.375,
    moderately_active: 1.55,
    moderate: 1.55,
    very_active: 1.725,
    extremely_active: 1.9
  };

  if (!this.bmr) {
    this.calculateBMR();
  }

  this.tdee = this.bmr * activityMultipliers[this.activityLevel];
  return this.tdee;
};

// Max safe weekly rate of weight change, as a fraction of current bodyweight.
// weight_loss: ACSM/CDC safe-loss guideline (~1%/week). weight_gain: general bulk cap (~0.5%/week).
// muscle_gain: natural muscle-protein-synthesis ceiling is far lower than fat loss/gain rates —
// sports-nutrition literature (Aragon/Helms lean-gain models) puts it around 0.25%/week; surplus
// beyond what the body can actually turn into muscle just becomes fat, so we don't let a user's
// requested timeframe push the surplus past this regardless of how fast they say they want to go.
const MAX_WEEKLY_RATE_FRACTION = {
  weight_loss: 0.01,
  weight_gain: 0.005,
  muscle_gain: 0.0025,
};
const KCAL_PER_KG_FAT = 7700; // Wishnofsky rule — standard energy-density-of-fat approximation

// The mobile app's timeframe picker sends a static weeks number (4/8/12/16/24),
// not a computed date — only the web client currently does the targetWeeks -> targetDate
// conversion itself. Without this, a request with targetWeeks but no targetDate silently
// fell through to checkRequestedRate/calculateCalorieTarget's internal 12-week default,
// producing a wrong (and sometimes falsely "unsafe") requested rate — e.g. a real 4-week,
// 3kg goal was evaluated as if it were a 12-week goal, tripping the consent flow for a
// pace the user never actually asked for. Doing the conversion once, here, means every
// caller (preview, set, update) gets it for free regardless of which field the client sent.
healthGoalSchema.statics.resolveTargetDate = function ({ targetDate, targetWeeks }) {
  if (targetDate) {
    const parsed = new Date(targetDate);
    if (!isNaN(parsed.getTime())) return parsed;
  }
  const weeks = Number(targetWeeks);
  if (weeks > 0) {
    const computed = new Date();
    computed.setDate(computed.getDate() + weeks * 7);
    return computed;
  }
  return undefined; // caller's default (currently 12 weeks) applies
};

// Pre-save consent check — mirrors the requestedRate/cap logic inside
// calculateCalorieTarget() below, WITHOUT duplicating the calorie math, so a
// controller can warn the user about an unrealistic timeframe before saving
// (instead of silently capping it, which is what calculateCalorieTarget()
// still does regardless — this is purely about informing the user up front).
// The weekly pace a goal asks for, in one place (calorie target + consent
// check). Order: a real target date; else the pace the user picked
// (weeklyGoal, onboarding); else the 12-week default. Before weeklyGoal, a
// signup goal without a date always used 12 weeks: a 67-year-old asking for
// 0.25 kg/week got 0.75 kg/week (staging 26 Nov).
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
function resolveRequestedRate({ currentWeight, targetWeight, targetDate, weeklyGoal }) {
  const diff = targetWeight - currentWeight;
  if (targetDate) {
    const weeks = Math.max(1, (new Date(targetDate) - Date.now()) / WEEK_MS);
    return { requestedWeeklyRate: diff / weeks, weeksUsed: weeks, timeframeReceived: true };
  }
  const pace = Number(weeklyGoal);
  if (pace > 0) {
    return {
      requestedWeeklyRate: Math.sign(diff) * pace,
      weeksUsed: diff ? Math.abs(diff) / pace : 0,
      timeframeReceived: true,
    };
  }
  return { requestedWeeklyRate: diff / 12, weeksUsed: 12, timeframeReceived: false };
}

healthGoalSchema.statics.checkRequestedRate = function ({ goalType, currentWeight, targetWeight, targetDate, weeklyGoal }) {
  const hasWeightGoal = ['weight_loss', 'weight_gain', 'muscle_gain'].includes(goalType);
  if (!hasWeightGoal || !targetWeight || !currentWeight) {
    return { isUnsafe: false };
  }

  const { requestedWeeklyRate, weeksUsed, timeframeReceived } = resolveRequestedRate({ currentWeight, targetWeight, targetDate, weeklyGoal });
  const weeksAvailable = weeksUsed;

  const maxRateFraction = requestedWeeklyRate < 0
    ? MAX_WEEKLY_RATE_FRACTION.weight_loss
    : (goalType === 'muscle_gain' ? MAX_WEEKLY_RATE_FRACTION.muscle_gain : MAX_WEEKLY_RATE_FRACTION.weight_gain);
  const maxRate = maxRateFraction * currentWeight;

  return {
    isUnsafe: Math.abs(requestedWeeklyRate) > maxRate,
    requestedWeeklyRate: Math.round(requestedWeeklyRate * 100) / 100,
    maxRate: Math.round(maxRate * 100) / 100,
    // Surfaced so a missing or unreadable timeframe is visible: it silently
    // became 12 weeks, which made a 48-week goal look unsafe.
    weeksUsed: Math.round(weeksAvailable),
    timeframeReceived,
  };
};

// The same safety checks for a calorie target the user typed in themselves,
// which bypasses calculateCalorieTarget(): the personalized floor, and the
// weekly pace those calories imply against the same rate cap.
healthGoalSchema.statics.checkCalorieOverride = function ({ value, tdee, bmr, currentWeight, goalType, gender }) {
  const personalizedFloor = Math.max(gender === 'male' ? 1500 : 1200, Math.round((bmr || 0) * 1.1));
  const impliedWeeklyRate = ((value - tdee) * 7) / KCAL_PER_KG_FAT;
  const maxRateFraction = impliedWeeklyRate < 0
    ? MAX_WEEKLY_RATE_FRACTION.weight_loss
    : (goalType === 'muscle_gain' ? MAX_WEEKLY_RATE_FRACTION.muscle_gain : MAX_WEEKLY_RATE_FRACTION.weight_gain);
  const maxRate = maxRateFraction * (currentWeight || 70);
  return {
    personalizedFloor,
    belowFloor: value < personalizedFloor,
    impliedWeeklyRate,
    maxRate,
    exceedsRateCap: Math.abs(impliedWeeklyRate) > maxRate,
  };
};

// Calculate daily calorie target based on goal (scientifically backed)
healthGoalSchema.methods.calculateCalorieTarget = function () {
  if (!this.tdee) {
    this.calculateTDEE();
  }

  let calorieAdjust = 0;
  this.weeklyRateKg = 0; // what we actually targeted after clamping — surfaced to the UI

  const hasWeightGoal = ['weight_loss', 'weight_gain', 'muscle_gain'].includes(this.goalType);

  if (hasWeightGoal && this.targetWeight && this.currentWeight) {
    // Derive the rate the user is IMPLICITLY asking for from targetWeight + targetDate,
    // instead of using a flat constant that ignores both entirely.
    // Target date, else the user's picked pace, else 12 weeks (resolveRequestedRate).
    const { requestedWeeklyRate } = resolveRequestedRate({
      currentWeight: this.currentWeight,
      targetWeight: this.targetWeight,
      targetDate: this.targetDate,
      weeklyGoal: this.weeklyGoal,
    });

    // The safety cap always follows the DIRECTION actually implied by target vs. current
    // weight, not the selected goalType label. Previously a mismatched label (e.g. "weight_loss"
    // with a higher target weight) forced the rate's sign to match the label, which clamped it
    // to exactly 0 — freezing the calorie budget at plain maintenance regardless of target
    // weight or timeframe. The mismatch is still flagged to the user elsewhere in the UI, but
    // the calorie math itself must always track their actual numbers.
    const maxRateFraction = requestedWeeklyRate < 0
      ? MAX_WEEKLY_RATE_FRACTION.weight_loss
      : (this.goalType === 'muscle_gain' ? MAX_WEEKLY_RATE_FRACTION.muscle_gain : MAX_WEEKLY_RATE_FRACTION.weight_gain);
    const maxRate = maxRateFraction * this.currentWeight;

    const cappedWeeklyRate = requestedWeeklyRate < 0
      ? Math.max(requestedWeeklyRate, -maxRate)
      : Math.min(requestedWeeklyRate, maxRate);

    this.weeklyRateKg = Math.round(cappedWeeklyRate * 100) / 100;
    calorieAdjust = (cappedWeeklyRate * KCAL_PER_KG_FAT) / 7;

    // Diabetic users get a gentler adjustment for glycemic/metabolic safety margin
    if (this.isDiabetic) calorieAdjust *= 0.8;
  } else {
    // No targetWeight/timeframe given — fall back to conservative flat defaults
    switch (this.goalType) {
      case 'weight_loss':
        calorieAdjust = this.isDiabetic ? -400 : -500;
        break;
      case 'weight_gain':
        calorieAdjust = this.isDiabetic ? 250 : 500;
        break;
      case 'muscle_gain':
        calorieAdjust = this.isDiabetic ? 200 : 300;
        break;
      default:
        calorieAdjust = 0;
    }
  }

  // Safety floor: never below ~1200/1500 kcal (standard nutrition-guideline minimums) or
  // below 1.1x BMR — deficits beyond this are considered unsafe without medical supervision.
  const safeMinimum = Math.max(this.gender === 'male' ? 1500 : 1200, Math.round(this.bmr * 1.1));
  this.dailyCalorieTarget = Math.max(Math.round(this.tdee + calorieAdjust), safeMinimum);
  return this.dailyCalorieTarget;
};

// Calculate macro targets (adjusted for realistic intake)
healthGoalSchema.methods.calculateMacros = function () {
  if (!this.dailyCalorieTarget) {
    this.calculateCalorieTarget();
  }

  // --- DIABETIC USERS: Clinically safe macro split ---
  // Diabetics need strictly controlled carbs (130-150g/day max),
  // adequate protein, and moderate healthy fats.
  if (this.isDiabetic) {
    // 11 Dec: protein was 30-35% of calories, i.e. 175 g at 2000 kcal for a
    // 67-year-old woman — about twice what she needs, and unreachable in an
    // Indian plan. Now per kg like everyone else, on the goal weight when
    // losing (body weight overstates lean mass at high BMI).
    // Fat at most 30% of calories, carbs take the rest (ICMR-style split for
    // Indian diabetics). A fixed carb cap put the remainder into fat instead:
    // 54% fat at 2446 kcal on staging. Carbs never below 130 g (fat gives way,
    // down to 20%); the plan generator keeps carbs to good sources and portions.
    const perKg = { weight_loss: 1.2, muscle_gain: 1.6, weight_gain: 1.2 }[this.goalType] || 1.0;
    const refWeight = this.goalType === 'weight_loss' && this.targetWeight && this.targetWeight < this.currentWeight
      ? this.targetWeight
      : this.currentWeight;
    const kcal = this.dailyCalorieTarget;
    const protein = Math.min(Math.round((refWeight || 70) * perKg), Math.round((kcal * 0.30) / 4));
    let fats = Math.round((kcal * 0.30) / 9);
    let carbs = Math.round((kcal - protein * 4 - fats * 9) / 4);
    if (carbs < 130) {
      carbs = 130;
      fats = Math.max(Math.round((kcal * 0.20) / 9), Math.round((kcal - protein * 4 - carbs * 4) / 9));
    }

    this.macroTargets = {
      protein,
      carbs,
      fats,
      // 14g fiber per 1000 kcal — USDA Dietary Guidelines for Americans / WHO
      fiber: Math.round((this.dailyCalorieTarget * 14) / 1000)
    };

    return this.macroTargets;
  }

  // --- NON-DIABETIC USERS: Per-kg body weight approach ---
  let proteinPerKg = 1.2;
  let fatPerKg = 0.8;

  switch (this.goalType) {
    case 'weight_loss':
      proteinPerKg = 1.6;
      fatPerKg = 0.6;
      break;
    case 'muscle_gain':
      proteinPerKg = 1.8;
      fatPerKg = 0.8;
      break;
    case 'weight_gain':
      proteinPerKg = 1.4;
      fatPerKg = 1.0;
      break;
    default:
      proteinPerKg = 1.2;
      fatPerKg = 0.8;
      break;
  }

  let protein = Math.round(this.currentWeight * proteinPerKg);
  // Fat per kg, kept within 20-30% of calories (11 Dec): a light user on high
  // calories got 15% fat and 75% carbs (52 kg, 2474 kcal: 42 g fat).
  const kcalForFat = this.dailyCalorieTarget || 0;
  let fats = Math.round(this.currentWeight * fatPerKg);
  if (kcalForFat > 0) {
    fats = Math.min(Math.round((kcalForFat * 0.30) / 9), Math.max(Math.round((kcalForFat * 0.20) / 9), fats));
  }

  // Safety cap for extremely large weights
  const maxProtein = Math.round((this.dailyCalorieTarget * 0.35) / 4);
  protein = Math.min(protein, maxProtein, 250);

  const proteinCalories = protein * 4;
  const fatsCalories = fats * 9;

  let remainingCalories = this.dailyCalorieTarget - proteinCalories - fatsCalories;

  // If baseline calories drop too low, re-adjust fats
  if (remainingCalories < 400) {
    fats = Math.max(Math.round((this.dailyCalorieTarget * 0.2) / 9), 30);
    remainingCalories = this.dailyCalorieTarget - proteinCalories - (fats * 9);
  }

  const carbs = Math.round(Math.max(remainingCalories / 4, 0));

  this.macroTargets = {
    protein: protein,
    carbs: carbs,
    fats: fats,
    // 14g fiber per 1000 kcal — USDA Dietary Guidelines for Americans / WHO
    fiber: Math.round((this.dailyCalorieTarget * 14) / 1000)
  };

  return this.macroTargets;
};

// Progress % and ETA toward targetWeight — pure arithmetic on already-computed
// fields, not a new medical claim. Guards against every div-by-zero / wrong-
// direction / no-target case rather than surfacing Infinity or a fake number.
healthGoalSchema.methods.calculateProgress = function () {
  const hasWeightGoal = ['weight_loss', 'weight_gain', 'muscle_gain'].includes(this.goalType);

  if (!hasWeightGoal || !this.targetWeight || !this.startWeight) {
    this.progressPercent = undefined;
    this.projectedCompletionDate = undefined;
    return;
  }

  const totalPlannedChange = this.targetWeight - this.startWeight;
  if (totalPlannedChange === 0) {
    this.progressPercent = undefined;
    this.projectedCompletionDate = undefined;
    return;
  }

  const actualChange = this.currentWeight - this.startWeight;
  const rawPercent = (actualChange / totalPlannedChange) * 100;
  this.progressPercent = Math.round(Math.max(0, Math.min(100, rawPercent)));

  if (!this.weeklyRateKg) {
    this.projectedCompletionDate = undefined;
    return;
  }

  const remaining = this.targetWeight - this.currentWeight;
  // Only project when the current rate actually moves toward the target —
  // otherwise the division gives a meaningless or negative ETA.
  if (remaining !== 0 && Math.sign(remaining) !== Math.sign(this.weeklyRateKg)) {
    this.projectedCompletionDate = undefined;
    return;
  }

  const weeksRemaining = Math.abs(remaining / this.weeklyRateKg);
  const projected = new Date();
  projected.setDate(projected.getDate() + Math.round(weeksRemaining * 7));
  this.projectedCompletionDate = projected;
};

// Calculate all targets before saving
healthGoalSchema.pre('save', function (next) {
  if (!this.startWeight) {
    this.startWeight = this.currentWeight;
  }

  this.calculateBMR();
  this.calculateTDEE();

  if (this.calorieSource === 'manual' && this.manualCalorieTarget) {
    this.dailyCalorieTarget = this.manualCalorieTarget;
    // Reverse the same rate<->calorie relationship calculateCalorieTarget() uses,
    // so a manual override still yields a usable weekly rate for progress/ETA
    // instead of leaving it null. Mathematically exact (same equation, solved
    // for the other variable) — see calculateCalorieTarget() for the forward form.
    const calorieAdjust = this.manualCalorieTarget - this.tdee;
    this.weeklyRateKg = Math.round((calorieAdjust * 7 / KCAL_PER_KG_FAT) * 100) / 100;
  } else {
    this.calculateCalorieTarget();
  }

  this.calculateMacros(); // macro split still derives from dailyCalorieTarget either way
  this.calculateProgress();

  next();
});

// The goal in the old `User.nutritionGoal` shape. That field is gone (26 Nov:
// HealthGoal is the only stored goal); API responses that used to carry it
// (login, profile, dashboard) build it from here so the app sees the same keys.
healthGoalSchema.statics.toNutritionGoal = function (goal) {
  if (!goal) return null;
  return {
    goal: goal.goalType,
    targetWeight: goal.targetWeight,
    weeklyGoal: goal.weeklyGoal ?? undefined,
    calorieGoal: goal.dailyCalorieTarget,
    proteinGoal: goal.macroTargets?.protein,
    carbsGoal: goal.macroTargets?.carbs,
    fatGoal: goal.macroTargets?.fats,
    bmr: goal.bmr != null ? Math.round(goal.bmr) : undefined,
    tdee: goal.tdee != null ? Math.round(goal.tdee) : undefined,
    autoCalculated: goal.calorieSource !== 'manual',
    lastUpdated: goal.updatedAt,
  };
};

// Same formula as a saved goal, nothing written (fallback targets for a user
// without a goal, previews). `fields` = HealthGoal fields.
healthGoalSchema.statics.computeDraft = function (fields) {
  const draft = new this(fields);
  draft.startWeight = draft.currentWeight;
  draft.calculateBMR();
  draft.calculateTDEE();
  draft.calculateCalorieTarget();
  draft.calculateMacros();
  return draft;
};

healthGoalSchema.index({ userId: 1, isActive: 1 }); // fetch active goal per user

module.exports = mongoose.model('HealthGoal', healthGoalSchema);
// Attached to the model export (not a separate module) so any caller that
// needs the same safety-cap fractions — e.g. the calorie-override consent
// check in nutritionController.js — reuses this exact constant instead of
// re-declaring it and risking the two silently drifting apart.
module.exports.MAX_WEEKLY_RATE_FRACTION = MAX_WEEKLY_RATE_FRACTION;
module.exports.KCAL_PER_KG_FAT = KCAL_PER_KG_FAT;
module.exports.KCAL_PER_KG_FAT = KCAL_PER_KG_FAT;
