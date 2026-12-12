const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true },
  phone: { type: String, sparse: true },
  fcmToken: { type: String, default: null }, // Android/iOS push notification token
  device_id: { type: String, default: null }, // Currently logged-in device; null means no active session
  password: { type: String, required: true, minlength: 6 },
  // Simple, direct flag: true only if the user checked the "I agree to
  // Privacy Policy and Terms of Service" checkbox on Create Account.
  privacyPolicyAccepted: { type: Boolean, default: false },
  googleId: { type: String, unique: true, sparse: true }, // Google 'sub' claim, only set for Google sign-ins
  appleId: { type: String, unique: true, sparse: true }, // Apple 'sub' claim, only set for Apple sign-ins
  authProvider: { type: String, enum: ['local', 'google', 'apple'], default: 'local' },
  role: { type: String, enum: ['user', 'admin', 'takeadmin', 'superadmin', 'patient', 'client', 'doctor'], default: 'user' },
  isActive: { type: Boolean, default: true },
  // Set once at registration by matching against WaitlistUserEmail — determines the
  // free-trial length (30 days vs 14 for a brand-new signup). Purely a historical/
  // analytics marker after that; not read by any access-control logic.
  isWaitlistedUser: { type: Boolean, default: false },
  isEmailVerified: { type: Boolean, default: false },
  emailVerificationCode: String,
  emailVerificationExpire: Date,
  isPhoneVerified: { type: Boolean, default: false },
  // true once the user finishes the onboarding profile steps. Set by the app
  // via PUT /api/auth/profile { onboardingCompleted: true }; never set back to
  // false. Phone verification is NOT part of it. Existing users were backfilled
  // by scripts/backfillOnboardingCompleted.js (filled profile -> true).
  isOnboardingCompleted: { type: Boolean, default: false },
  profilePicture: { type: String }, // Cloudinary URL
  resetPasswordCode: String,
  resetPasswordExpire: Date,
  resetPasswordAttempts: { type: Number, default: 0 },
  // DPDPA Section 9: processing a child's (under-18) personal data requires
  // verifiable parental/guardian consent.
  guardianConsent: {
    given: { type: Boolean, default: false },
    guardianName: String,
    guardianEmail: String,
    relation: String,
    consentedAt: Date,
    // True only once the guardian entered a one-time code sent to their own
    // inbox — distinguishes real verification from a typed, unverified email.
    verifiedViaOtp: { type: Boolean, default: false },
    // Grace period for pre-existing accounts found to be under 18 without
    // verified consent (e.g. accounts created before this gate existed).
    // Set once, the first time such an account is detected; never reset by
    // the detection cron on later runs, so the notice email fires exactly once.
    graceNoticeSentAt: { type: Date, default: null },
    graceDeadline: { type: Date, default: null },
  },
  // For doctors - links to Doctor profile
  doctorProfile: { type: mongoose.Schema.Types.ObjectId, ref: 'Doctor' },
  profile: {
    age: { type: Number, min: 0, max: 120 },
    gender: { type: String, enum: ['male', 'female', 'other'] },
    // No default — a client (web or mobile) that omits this field during
    // signup must leave it unset, not silently become 'non-vegetarian'. The
    // resolver (utils/dietaryPreference.js) treats unset as "ask the user",
    // which is the whole point of removing this default.
    // 'jain' is a diet type of its own (vegetarian + no onion/garlic/root veg).
    dietaryPreference: { type: String, enum: ['vegetarian', 'non-vegetarian', 'vegan', 'eggetarian', 'jain', 'other'] },
    height: { type: Number, min: 0, max: 300 }, // in cm
    weight: { type: Number, min: 0, max: 500 }, // in kg
    bloodGroup: String,
    dateOfBirth: { type: Date },
    allergies: [String],
    chronicConditions: [String],
    isDiabetic: { type: String, enum: ['yes', 'no'], default: 'no' },
    avatar: String,
    // New comprehensive health fields
    activityLevel: {
      type: String,
      enum: ['sedentary', 'lightly_active', 'moderately_active', 'moderate', 'very_active', 'extremely_active']
      // optional - no default, left unset until the user completes onboarding
    },
    // Optional — used only to lightly adjust exercise guidance (see
    // exerciseGuidanceService.js) when present. A desk_job user already has
    // low incidental daily movement (relevant to step/activity targets); a
    // physically_active_job user already gets substantial occupational
    // activity, which formal exercise recommendations should account for
    // instead of stacking on top of it blindly. No default — absent means
    // guidance falls back to age+goal only, exactly as it did before this field existed.
    profession: {
      type: String,
      enum: ['desk_job', 'physically_active_job', 'mixed', 'other']
    },
    // Onboarding "What matters to you?" goals (pick up to 3), plus free-text "Other"
    goals: {
      type: [String],
      enum: [
        'Better Sleep', 'Improve Energy', 'Weight Management', 'Build Muscle',
        'Better Nutrition', 'Reduce Stress', 'Healthy Ageing', 'Understand My Health',
        'Manage Diabetes', 'Heart Health', 'Boost Immunity', 'Overall Wellness', 'Other'
      ],
      default: undefined // optional - omit the key entirely rather than defaulting to []
    },
    goalOther: { type: String, trim: true }, // free-text when 'Other' is selected in goals
    // Onboarding "Any existing health conditions?" multi-select, plus free-text "Other"
    healthConditions: {
      type: [String],
      enum: [
        'Diabetes', 'Hypertension', 'High Cholesterol', 'Thyroid', 'PCOS',
        'Vitamin Deficiency', 'Gut Health Issues', 'Heart Disease', 'None of these', 'Other'
      ],
      default: undefined 
    },
    healthConditionOther: { type: String, trim: true }, // free-text when 'Other' is selected in healthConditions
    medicalHistory: {
      conditions: [String], // diabetes, hypertension, etc.
      surgeries: [String],
      familyHistory: [String],
      currentMedications: [String]
    },
    lifestyle: {
      smoker: { type: Boolean, default: false },
      smokingFrequency: String, // 'occasional', 'regular', 'heavy'
      alcohol: { type: Boolean, default: false },
      alcoholFrequency: String, // 'occasional', 'moderate', 'heavy'
      sleepHours: { type: Number, min: 0, max: 24 }, // hrs per day
      stressLevel: { type: String, enum: ['low', 'moderate', 'high'] },
      // Deprecated — superseded by waterGoalMl below. Left declared (not deleted)
      // so any already-stored value on old documents doesn't raise a strict-schema
      // error; nothing reads or writes this field anymore.
      waterIntake: { type: Number, min: 0 },
      waterGlassSizeMl: { type: Number, min: 50, max: 2000, default: 250 }, // ml per glass — used only to render "X glasses" from a logged ml total, never for the goal itself
      waterGoalMl: { type: Number, min: 500, max: 10000, default: 2000 }, // ml per day (goal) — the single source of truth for the water target
      // No default: unset means "use the age-based goal" (utils/stepGoal.js).
      // A default of 10,000 used to be written onto every user, which then
      // looked like a goal they had chosen.
      stepGoal: { type: Number, min: 1000, max: 50000 },
      // No default on purpose: unset means "derive from age" (utils/sleepGoal.js).
      sleepGoalHours: { type: Number, min: 4, max: 12 }
    },
    diabetesProfile: {
      type: {
        type: String,
        enum: ['Type 1', 'Type 2', 'Prediabetes', 'Gestational']
      },
      diagnosisYear: Number,
      status: {
        type: String,
        enum: ['Controlled', 'Uncontrolled', 'Newly diagnosed']
      },
      hba1c: { type: Number, min: 0, max: 20 }, // HbA1c percentage
      glucoseMonitoring: String,
      fastingGlucose: String,
      postMealGlucose: String,
      testingFrequency: String,
      onMedication: Boolean,
      medicationType: [String],
      insulinTiming: String,
      recentDosageChange: Boolean
    },
    dietPreferences: {
      cuisinePreference: String,
      mealsPerDay: String,
      restrictions: [String]
    },
    fitnessProfile: {
      exercisePreference: [String],
      primaryGoal: String,
      timeframe: String,
      biggestChallenge: String
    },
    hasSeenMobileTour: { type: Boolean, default: false }
  },
  // nutritionGoal: REMOVED 26 Nov. The goal and daily targets live only in
  // HealthGoal (services/healthGoalService). API responses still carry a
  // `nutritionGoal` object, built from HealthGoal (HealthGoal.toNutritionGoal).
  // Old documents keep the stored field until scripts/migrateNutritionGoal.js --unset.
  foodPreferences: {
    region: { type: String, enum: ['north', 'south', 'east', 'west', 'northeast', 'other'], default: 'other' },
    country: { type: String, default: 'India' },
    // Free-form on purpose: an enum of Indian states would reject every user
    // outside India, and `country` is already free-form. Trimmed so a stray
    // space can't produce "Kerala " and "Kerala" as distinct values.
    state: { type: String, trim: true, default: null },
    city: { type: String, trim: true, default: null },
    preferredFoods: [String], // Foods user likes to eat
    foodsToAvoid: [String], // Foods user wants to avoid
    dietaryRestrictions: [String], // Allergies, intolerances, religious restrictions
    dietaryDo: [String], // User-specific ingredients or rules to include/follow
    dietaryDont: [String], // User-specific ingredients or rules to exclude
    mealPreferences: {
      breakfast: [String],
      lunch: [String],
      snacks: [String],
      dinner: [String]
    },
    lastUpdated: Date
  },
  subscription: {
    // 'basic'/'premium' (Pro/Pro Plus) kept only so existing subscribers' records stay valid — retired in favor of 'take_plus'.
    plan: { type: String, enum: ['free', 'free_trial', 'basic', 'premium', 'take_plus'], default: 'free' },
    status: { type: String, enum: ['active', 'inactive', 'expired', 'past_due', 'cancelled'], default: 'active' },
    billingCycle: { type: String, enum: ['monthly', 'quarterly', 'yearly'], default: 'monthly' }, // basic(Pro)=monthly, premium(Pro Plus)=quarterly
    startDate: Date,
    endDate: Date,
    currentPeriodEnd: Date, // authoritative expiry check, independent of `status` webhook lag
    statusUpdatedAt: Date, // when `status` last changed — used to time out the past_due grace period
    autoRenew: { type: Boolean, default: false },
    razorpayCustomerId: String,
    razorpaySubscriptionId: String, // only set if the account is on the Subscriptions (auto-renew) flow
    renewalReminderSentAt: Date, // dedupes the manual-renewal reminder email while on the one-time-payment flow
    // Set while the current plan was given for free rather than paid for:
    // 'shopify_offer' = 30 days of take_plus from the Shopify store offer
    // (shopifyOfferService). Cleared by every successful payment and on downgrade.
    // 'shareholder_offer' = 90 days of take_plus for a listed shareholder (shareholderOfferService).
    grantSource: { type: String, enum: ['shopify_offer', 'shareholder_offer'] },
  },
  healthMetrics: {
    bmi: Number,
    lastCheckup: Date,
    // Legacy: AI-generated per-report score (LLM's own judgment call, not a
    // formula). Superseded by `compositeHealthScore` below — kept only so
    // old reports don't break; do not write new values here.
    healthScore: { type: Number, min: 0, max: 100 }
  },
  // The Overall Health Score (see docs/health-score-formulas.md) — the
  // single trustworthy composite number: Clinical + Today + Consistency +
  // Trend, multiplicatively capped by RiskAdjustmentFactor. Recomputed weekly
  // and instantly on a new report upload.
  compositeHealthScore: {
    value: { type: Number, min: 0, max: 100 },
    components: {
      clinical: Number,
      today: Number, // today's Daily Score — see longTermHealthScoreService
      consistency: Number,
      trend: Number,
    },
    riskAdjustmentFactor: Number,
    // Lab values in critical ("panic value") range on the latest report. When
    // non-empty the score is capped — see criticalFindingScoreCap.
    criticalFindings: [{
      marker: String,
      value: Number,
      unit: String,
      direction: { type: String, enum: ['low', 'high'] },
    }],
    daysOfHistory: Number, // drives the "based on N days" confidence hint in the UI
    configVersion: Number,
    computedAt: Date,
  },
  gamification: {
    totalPoints: { type: Number, default: 0 },
    currentTier: { 
      type: String, 
      // Must list every tier in gamificationService's TIERS (checked by a
      // test): 'Health Legend' was missing, so every save past 1,000 points
      // failed validation and the points were never stored.
      enum: ['Health Novice', 'Wellness Warrior', 'Fitness Champion', 'Health Master', 'Health Legend'],
      default: 'Health Novice'
    },
    badges: [{
      badgeId: String,
      name: String,
      icon: String,
      earnedAt: { type: Date, default: Date.now }
    }],
    lastPointsAwardedAt: Date
  },
  challengeData: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  challengeStartDate: Date,
  streakDays: { type: Number, default: 0 },
  vitalsInsights: {
    weight: {
      status: String,
      analysis: String,
      recommendations: [String],
      encouragement: String,
      lastUpdated: Date
    },
    steps: {
      status: String,
      analysis: String,
      recommendations: [String],
      encouragement: String,
      lastUpdated: Date
    },
    sleep: {
      status: String,
      analysis: String,
      recommendations: [String],
      encouragement: String,
      lastUpdated: Date
    }
  },
  loginCount: {
    type: Number,
    default: 1
  },
  /** Daily smoke log keyed by YYYY-MM-DD (count, sessions, resistedCount). */
  smokeLog: {
    type: mongoose.Schema.Types.Mixed,
    default: () => ({})
  },
  /** Daily alcohol log keyed by YYYY-MM-DD (count, units, sessions, cravingEvents). */
  alcoholLog: {
    type: mongoose.Schema.Types.Mixed,
    default: () => ({})
  },

  // DPDPA Compliance fields
  consent: {
    given:      { type: Boolean, default: false },
    version:    { type: String, default: null },   // policy version agreed to
    givenAt:    { type: Date,   default: null },
    withdrawn:  { type: Boolean, default: false },
    withdrawnAt:{ type: Date,   default: null },
  },
  dataRetention: {
    scheduledDeletion: { type: Date, default: null }, // set when user requests account delete
    deletionRequestedAt: { type: Date, default: null },
    // Distinguishes a user's own deletion request from one the system
    // scheduled after an unconsented-minor grace period expired — so
    // verifying guardian consent can safely auto-cancel only the latter,
    // never a deletion the user actually asked for themselves.
    deletionReason: { type: String, enum: ['user_requested', 'unconsented_minor'], default: null },
    // Optional free-text from the "Reason for deletion" field on the public
    // (Play Store compliance) delete page — churn insight, not shown to the user again.
    deletionFeedback: { type: String, default: null, maxlength: 1000 },
    // DPDP Rules 2025, Rule 8: data principal must be notified before erasure.
    // Idempotency markers so the hourly reminder cron never double-sends.
    reminder48SentAt: { type: Date, default: null },
    reminder24SentAt: { type: Date, default: null },
  },
  privacySettings: {
    analyticsEnabled:   { type: Boolean, default: true },
    marketingEnabled:   { type: Boolean, default: false },
    dataSharing:        { type: Boolean, default: false },
  }
}, { timestamps: true, strict: false });

// --- Indexes ---
// Admin/doctor dashboards filter by role + isActive
userSchema.index({ role: 1, isActive: 1 });
// Password reset lookup (called on every forgot-password verify)
userSchema.index({ resetPasswordCode: 1, resetPasswordExpire: 1 }, { sparse: true });
// Profile queries by subscription plan
userSchema.index({ 'subscription.plan': 1, 'subscription.status': 1 }, { sparse: true });
// Admin stats/growth charts filter by signup date range collection-wide
userSchema.index({ createdAt: 1 });
// DPDPA deletion cron + hourly reminder cron both range-query this field.
// Partial (not sparse/plain) because it's null for ~every user — only
// accounts that actually requested deletion ever enter the index, so it
// stays tiny regardless of total user count.
// MongoDB partial indexes don't support $ne — $gt: null is the standard
// workaround (BSON sorts null below every real Date value, so this matches
// exactly the documents where the field is actually set).
userSchema.index(
  { 'dataRetention.scheduledDeletion': 1 },
  { partialFilterExpression: { 'dataRetention.scheduledDeletion': { $gt: null } } }
);

userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  // Use 10 rounds (not 12) - still secure but ~4x faster on serverless
  this.password = await bcrypt.hash(this.password, 10);
  next();
});

userSchema.methods.comparePassword = async function (candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

// ---------------------------------------------------------------------------
// Keep the `protect` middleware's user cache honest.
//
// utils/userCache holds each user for a short TTL so auth doesn't hit Mongo on
// every request. Invalidating at each of the ~70 places that write a User would
// be forgotten the first time someone adds a new one, so it happens here
// instead: any write through this model drops the cached copy.
//
// Not covered: updateMany and bulk writes, which don't expose the affected ids.
// Those are admin/cron paths where a <30s stale read is acceptable; call
// userCache.clear() explicitly if you add one where it isn't.
// ---------------------------------------------------------------------------
const userCache = require('../utils/userCache');

userSchema.post('save', function (doc) {
  if (doc?._id) userCache.invalidate(doc._id);
});

userSchema.post(
  ['findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace'],
  function (doc) {
    // Only populated when the query returns the doc; fall back to the filter.
    const id = doc?._id ?? this.getQuery?.()?._id;
    if (id) userCache.invalidate(id);
  }
);

userSchema.post(
  ['updateOne', 'deleteOne', 'replaceOne'],
  { query: true, document: false },
  function () {
    const id = this.getQuery?.()?._id;
    if (id) userCache.invalidate(id);
  }
);

// Health facts in `profile` come from HealthProfile on every read, and are not
// written here when HEALTH_PROFILE_ONLY=true (modules/health-profile/services/userProfilePlugin).
userSchema.plugin(require('../modules/health-profile/services/userProfilePlugin').userProfilePlugin);

module.exports = mongoose.model('User', userSchema);
