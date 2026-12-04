const mongoose = require('mongoose');

// Shared shape for every meal-slot option below — was duplicated 5x with
// only calories/protein/carbs/fats, which meant fiber/sugar/sodium/
// saturatedFat and the Diet Quality Score's micronutrients were silently
// stripped by Mongoose's default strict mode even though dietRecommendationAI.js
// generates them (undeclared fields never survive .save()). Defined once now
// so all 5 slots stay in sync.
const aiMealFields = {
  name: String,
  description: String,
  portionSize: String,
  // Every ingredient the dish uses. Stored so exclusions (Jain, "no onion",
  // allergens) can be checked against what is IN the dish, not just its name —
  // "Veg Pulao" says nothing about the onion inside it.
  ingredients: [String],
  calories: Number,
  protein: Number,
  carbs: Number,
  fats: Number,
  benefits: String,
  fiber: Number,
  sugar: Number,
  sodium: Number,
  saturatedFat: Number,
  vitaminA: Number,
  vitaminC: Number,
  vitaminD: Number,
  vitaminB12: Number,
  iron: Number,
  calcium: Number,
  potassium: Number,
  magnesium: Number,
  omega3: Number
};

// Only on meals built from the Food DB (services/foodDb/dietPlanGenerator). `items` is what makes a
// plan meal loggable without AI: POST /api/foods/resolve with these foodIds and grams gives back the
// same numbers. An AI-generated meal has neither field, and an AI regeneration of a slot removes them
// (the slot is replaced whole), which is correct: that meal no longer comes from the DB.
const planItemSchema = new mongoose.Schema({
  foodId: String,
  name: String,
  grams: Number,
  portionText: String,
  role: String, // bfMain | dal | sabzi | oneDish | nonveg | flatbread | rice | sambar | curd | salad | chutney
  calories: Number
}, { _id: false });

// source: 'food_db' = picked by the DB generator; 'ai_db' = picked by the AI in a hybrid plan, with
// every dish matched to (or added to) the Food DB, so it has `items` and DB nutrition too.
const dbMealFields = {
  items: { type: [planItemSchema], default: undefined },
  source: { type: String, enum: ['ai', 'food_db', 'ai_db'] }
};

const mealOptionSchema = { ...aiMealFields, ...dbMealFields };

const personalizedDietPlanSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  generatedAt: {
    type: Date,
    default: Date.now
  },
  validUntil: {
    type: Date,
    default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days
  },

  // Input data used for generation
  inputData: {
    age: Number,
    gender: String,
    weight: Number,
    height: Number,
    currentBMI: String,
    bmiGoal: String,
    targetWeight: Number,
    dietaryPreference: String,
    // Optional occasion/fasting context the plan was generated for (e.g.
    // "Ramadan", "Shravan month", "Navratri upvas"). Null when not set.
    occasion: { type: String, default: null },
    activityLevel: String,
    fitnessGoals: [String],
    medicalConditions: [String],
    allergies: [String],
    dietaryDo: [String],
    dietaryDont: [String],
    hasReports: Boolean,
    lifestyle: { type: mongoose.Schema.Types.Mixed },
    alcoholSummary: { type: mongoose.Schema.Types.Mixed },
    currentMedications: [String],
    // Health facts the plan was built on (dietHealthFacts snapshot, 4 Dec):
    // sorted lower-case conditions / medicines / allergies and lab "key|status|value".
    // Compared with the current profile on read -> staleness HEALTH_CHANGED / NEW_LAB_RESULT.
    healthSnapshot: { type: mongoose.Schema.Types.Mixed, default: null }
  },

  // Lab report insights
  labReportInsights: [{
    parameter: String,
    value: String,
    unit: String,
    status: String,
    reportId: mongoose.Schema.Types.ObjectId
  }],

  // Nutrition goals
  nutritionGoals: {
    dailyCalorieTarget: Number,
    macroTargets: {
      protein: Number,
      carbs: Number,
      fats: Number
    }
  },

  // Generated diet plan
  dailyCalorieTarget: Number,
  macroTargets: {
    protein: Number,
    carbs: Number,
    fats: Number
  },

  mealPlan: {
    breakfast: [mealOptionSchema],
    midMorningSnack: [mealOptionSchema],
    lunch: [mealOptionSchema],
    eveningSnack: [mealOptionSchema],
    dinner: [mealOptionSchema]
  },

  keyFoods: [{
    name: String,
    reason: String,
    frequency: String
  }],

  deficiencyCorrections: [{
    deficiency: String,
    indianFoods: [String],
    mealSuggestions: [String]
  }],

  lifestyleRecommendations: [String],

  avoidFoods: [{
    food: String,
    reason: String
  }],

  avoidSuggestions: [String],

  // Health-profile check at generation (activityGuard/planCheck, 27 Nov):
  // { checkedAt, fixed: [{ slot, dayIndex, from, to }], remaining: Number }
  profileCheck: { type: mongoose.Schema.Types.Mixed },

  // User feedback
  userRating: {
    type: Number,
    min: 1,
    max: 5
  },
  userFeedback: String,

  // Status
  isActive: {
    type: Boolean,
    default: true
  },
  status: {
    type: String,
    enum: ['pending', 'generating', 'completed', 'failed'],
    default: 'completed'
  },
  isFallback: {
    type: Boolean,
    default: false
  },
  // Which generator built the plan. Decides how a single meal is regenerated and logged.
  // 'hybrid' = Food DB week with a share of meals written by the AI (services/foodDb/hybridPlan).
  generator: {
    type: String,
    enum: ['ai', 'food_db', 'hybrid'],
    default: 'ai'
  },

  // Single-slot regeneration in flight (one at a time — a second request for a
  // different slot overwrites this rather than queuing, matching the realistic
  // UX of one "regenerating..." spinner at a time). Self-healing timeout mirrors
  // the whole-plan generating->failed recovery in getActiveDietPlan.
  pendingMealRegeneration: {
    mealType: { type: String, enum: ['breakfast', 'lunch', 'dinner'] },
    dayIndex: Number,
    status: { type: String, enum: ['generating', 'failed'] },
    requestedAt: Date
  }
}, {
  timestamps: true,
  strict: false
});

// Index for efficient queries
personalizedDietPlanSchema.index({ userId: 1, isActive: 1, generatedAt: -1 });

const PersonalizedDietPlan = mongoose.model('PersonalizedDietPlan', personalizedDietPlanSchema);

// The fields a single AI meal option stores. Every prompt that produces a meal has
// to ask for all of them: single-meal regeneration writes the replacement with
// $set on the whole array element, so a field the prompt omits is deleted from
// that slot rather than left alone. Exported so a test can assert that from the
// schema instead of a hand-maintained copy. The Food DB-only fields (items,
// source) are deliberately not in this list: the AI never produces them.
PersonalizedDietPlan.mealOptionFields = Object.keys(aiMealFields);
PersonalizedDietPlan.dbMealFields = Object.keys(dbMealFields);

module.exports = PersonalizedDietPlan;
