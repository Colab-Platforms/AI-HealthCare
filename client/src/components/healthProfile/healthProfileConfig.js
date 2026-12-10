// Field definitions for the Health Profile page, mirroring the server schema
// (server/modules/health-profile/models/HealthProfile.js). One place to change
// a label or an option; the forms and read views are built from this.
//
// Field types: text | number | date | year | select | multiselect | tags | boolean

const opt = (...values) => values.map((v) => (Array.isArray(v) ? { value: v[0], label: v[1] } : { value: v, label: v }));
const SEVERITY = opt(["mild", "Mild"], ["moderate", "Moderate"], ["severe", "Severe"], ["unknown", "Not sure"]);
const HABIT = opt(["never", "Never"], ["former", "Used to, quit"], ["no", "Not now"], ["current", "Yes, currently"]);

export const PRIMARY_GOALS = [
  "Better Sleep", "Improve Energy", "Weight Management", "Build Muscle", "Better Nutrition", "Reduce Stress",
  "Healthy Ageing", "Understand My Health", "Manage Diabetes", "Heart Health", "Boost Immunity", "Overall Wellness",
];

// Scalar sections: PATCH /api/health-profile/:section { data }
export const SCALAR_SECTIONS = {
  basic: {
    title: "About you",
    fields: [
      { key: "dateOfBirth", label: "Date of birth", type: "date" },
      { key: "age", label: "Age", type: "number", unit: "yrs", min: 0, max: 120, hint: "Used when no date of birth is set" },
      { key: "gender", label: "Gender", type: "select", options: opt(["male", "Male"], ["female", "Female"], ["other", "Other"]) },
      { key: "bloodGroup", label: "Blood group", type: "select", options: opt("A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-") },
      { key: "city", label: "City", type: "text" },
      { key: "state", label: "State", type: "text" },
      { key: "country", label: "Country", type: "text" },
      { key: "language", label: "Language", type: "select", options: opt(["english", "English"], ["hinglish", "Hinglish"], ["hindi", "Hindi"]) },
    ],
  },
  body: {
    title: "Body",
    fields: [
      { key: "heightCm", label: "Height", type: "number", unit: "cm", min: 50, max: 300 },
      { key: "weightKg", label: "Weight", type: "number", unit: "kg", min: 10, max: 500, step: 0.1 },
      { key: "waistCm", label: "Waist", type: "number", unit: "cm", min: 20, max: 300 },
      { key: "bodyFatPct", label: "Body fat", type: "number", unit: "%", min: 1, max: 100, step: 0.1 },
    ],
  },
  lifestyle: {
    title: "Lifestyle",
    fields: [
      { key: "activityLevel", label: "How active are you?", type: "select", options: opt(["sedentary", "Mostly sitting"], ["lightly_active", "Lightly active"], ["moderately_active", "Moderately active"], ["very_active", "Very active"], ["extremely_active", "Extremely active"]) },
      { key: "profession", label: "Work", type: "select", options: opt(["desk_job", "Desk job"], ["physically_active_job", "On my feet / physical"], ["mixed", "Mixed"], ["other", "Other"]) },
      { key: "workShift", label: "Work shift", type: "select", options: opt(["day", "Day"], ["night", "Night"], ["rotating", "Rotating"], ["other", "Other"]) },
      { key: "sleepHours", label: "Usual sleep", type: "number", unit: "hrs", min: 0, max: 24, step: 0.5 },
      { key: "stressLevel", label: "Stress", type: "select", options: opt(["low", "Low"], ["moderate", "Moderate"], ["high", "High"]) },
      { key: "smoking", label: "Smoking", type: "select", options: HABIT },
      { key: "smokingFrequency", label: "How often (smoking)", type: "text", showIf: (d) => ["current", "former"].includes(d.smoking) },
      { key: "alcohol", label: "Alcohol", type: "select", options: HABIT },
      { key: "alcoholFrequency", label: "How often (alcohol)", type: "text", showIf: (d) => ["current", "former"].includes(d.alcohol) },
    ],
  },
  diet: {
    title: "Food & diet",
    fields: [
      { key: "preference", label: "Diet type", type: "select", options: opt(["vegetarian", "Vegetarian"], ["eggetarian", "Eggetarian"], ["non-vegetarian", "Non-vegetarian"], ["vegan", "Vegan"], ["jain", "Jain"], ["other", "Other"]) },
      { key: "region", label: "Food region", type: "select", options: opt(["north", "North Indian"], ["south", "South Indian"], ["east", "East Indian"], ["west", "West Indian"], ["northeast", "North-East"], ["other", "Other"]) },
      { key: "cuisinePreference", label: "Favourite cuisine", type: "text" },
      { key: "mealsPerDay", label: "Meals a day", type: "select", options: opt("2", "3", "4", "5", "6") },
      { key: "likes", label: "Foods you like", type: "tags" },
      { key: "dislikes", label: "Foods you avoid", type: "tags" },
      { key: "restrictions", label: "Restrictions", type: "tags", hint: "e.g. no onion-garlic, fasting days" },
    ],
  },
  fitness: {
    title: "Fitness",
    fields: [
      { key: "experience", label: "Experience", type: "select", options: opt(["beginner", "Beginner"], ["intermediate", "Intermediate"], ["advanced", "Advanced"]) },
      { key: "preferredExercise", label: "Exercise you enjoy", type: "tags" },
      { key: "equipment", label: "Equipment you have", type: "tags" },
      { key: "limitations", label: "Injuries / movements to avoid", type: "tags", hint: "The coach keeps workouts safe around these" },
      { key: "biggestChallenge", label: "Biggest challenge", type: "text" },
    ],
  },
  diabetes: {
    title: "Diabetes care",
    fields: [
      { key: "type", label: "Type", type: "select", options: opt("Type 1", "Type 2", "Prediabetes", "Gestational") },
      { key: "status", label: "Status", type: "select", options: opt("Controlled", "Uncontrolled", "Newly diagnosed") },
      { key: "diagnosisYear", label: "Diagnosed in", type: "year" },
      { key: "hba1c", label: "Latest HbA1c", type: "number", unit: "%", min: 3, max: 20, step: 0.1 },
      { key: "onMedication", label: "On diabetes medicine", type: "boolean" },
      { key: "medicationType", label: "Medicine type", type: "tags", showIf: (d) => d.onMedication === true },
      { key: "insulinTiming", label: "Insulin timing", type: "text", showIf: (d) => d.onMedication === true },
      { key: "testingFrequency", label: "How often you test", type: "text" },
      { key: "glucoseMonitoring", label: "How you test (meter / CGM)", type: "text" },
    ],
  },
  coachPreferences: {
    title: "Coach preferences",
    fields: [
      { key: "language", label: "Coach language", type: "select", options: opt(["english", "English"], ["hinglish", "Hinglish"], ["hindi", "Hindi"]) },
      { key: "answerLength", label: "Answer length", type: "select", options: opt(["short", "Short"], ["normal", "Normal"], ["detailed", "Detailed"]) },
      { key: "checkinsEnabled", label: "Coach check-ins", type: "boolean", hint: "Follow-ups like \"How is your headache now?\"" },
    ],
  },
};

// Goals are a scalar section too, with their own form (pace OR date, consent).
export const GOAL_FIELDS = {
  weight: [
    { key: "weightDirection", label: "Weight goal", type: "select", options: opt(["lose", "Lose weight"], ["gain", "Gain weight"], ["maintain", "Maintain"]) },
    { key: "targetWeightKg", label: "Target weight", type: "number", unit: "kg", min: 20, max: 500, step: 0.1, showIf: (d) => d.weightDirection && d.weightDirection !== "maintain" },
  ],
  fitness: [
    { key: "fitnessFocus", label: "Training focus", type: "multiselect", options: opt(["muscle", "Muscle"], ["endurance", "Endurance"], ["flexibility", "Flexibility"], ["general", "General fitness"]) },
    { key: "stepsPerDay", label: "Steps a day", type: "number", min: 1000, max: 50000, step: 500 },
    { key: "weeklyActiveMinutes", label: "Active minutes / week", type: "number", unit: "min", min: 0, max: 5000, step: 10 },
    { key: "weeklyWorkoutCalories", label: "Workout calories / week", type: "number", unit: "kcal", min: 0, max: 50000, step: 50 },
    { key: "weeklyDistanceKm", label: "Distance / week", type: "number", unit: "km", min: 0, max: 1000 },
  ],
  daily: [
    { key: "sleepHoursPerNight", label: "Sleep a night", type: "number", unit: "hrs", min: 4, max: 12, step: 0.5 },
    { key: "waterMlPerDay", label: "Water a day", type: "number", unit: "ml", min: 500, max: 10000, step: 250 },
    { key: "calorieTargetManual", label: "My own calorie target", type: "number", unit: "kcal", min: 800, max: 6000, step: 50, hint: "Leave empty to let us calculate it" },
  ],
  why: [
    { key: "primary", label: "What matters to you", type: "multiselect", options: PRIMARY_GOALS.map((g) => ({ value: g, label: g })) },
    { key: "other", label: "Anything else", type: "text" },
    { key: "timeline", label: "Timeline", type: "text", hint: "e.g. 6 months" },
  ],
};

// List sections: POST /:section/items, PATCH|DELETE /:section/items/:id, POST /:section/none
export const LIST_SECTIONS = {
  conditions: {
    title: "Health conditions", noun: "condition", empty: "No health conditions", key: "name",
    fields: [
      { key: "name", label: "Condition", type: "text", required: true, placeholder: "e.g. Hypertension" },
      { key: "status", label: "Status", type: "select", options: opt(["active", "Active"], ["controlled", "Controlled"], ["resolved", "Resolved"], ["unknown", "Not sure"]) },
      { key: "diagnosedYear", label: "Since (year)", type: "year" },
    ],
    summary: (i) => [i.status && i.status !== "unknown" && i.status, i.diagnosedYear && `since ${i.diagnosedYear}`],
  },
  medications: {
    title: "Medicines & supplements", noun: "medicine", empty: "No medicines", key: "name",
    fields: [
      { key: "name", label: "Medicine", type: "text", required: true, placeholder: "e.g. Metformin" },
      { key: "dose", label: "Dose", type: "text", placeholder: "e.g. 500mg" },
      { key: "frequency", label: "How often", type: "text", placeholder: "e.g. twice a day" },
      { key: "active", label: "Taking it now", type: "boolean", default: true },
    ],
    summary: (i) => [i.dose, i.frequency, i.active === false && "stopped"],
  },
  allergies: {
    title: "Allergies", noun: "allergy", empty: "No allergies", key: "allergen",
    fields: [
      { key: "allergen", label: "Allergic to", type: "text", required: true, placeholder: "e.g. Peanut" },
      { key: "type", label: "Type", type: "select", options: opt(["food", "Food"], ["drug", "Medicine"], ["other", "Other"], ["unknown", "Not sure"]) },
      { key: "severity", label: "Severity", type: "select", options: SEVERITY },
      { key: "reaction", label: "Reaction", type: "text", placeholder: "e.g. rash, swelling" },
    ],
    summary: (i) => [i.type && i.type !== "unknown" && i.type, i.severity && i.severity !== "unknown" && i.severity, i.reaction],
    danger: (i) => i.severity === "severe",
  },
  intolerances: {
    title: "Food intolerances", noun: "intolerance", empty: "No intolerances", key: "name",
    fields: [
      { key: "name", label: "Intolerant to", type: "text", required: true, placeholder: "e.g. Lactose" },
      { key: "severity", label: "Severity", type: "select", options: SEVERITY },
      { key: "reaction", label: "What happens", type: "text", placeholder: "e.g. bloating" },
    ],
    summary: (i) => [i.severity && i.severity !== "unknown" && i.severity, i.reaction],
  },
  surgeries: {
    title: "Surgeries", noun: "surgery", empty: "No surgeries", key: "name",
    fields: [
      { key: "name", label: "Surgery", type: "text", required: true, placeholder: "e.g. ACL repair" },
      { key: "year", label: "Year", type: "year" },
      { key: "bodyPart", label: "Body part", type: "text", placeholder: "e.g. left knee" },
    ],
    summary: (i) => [i.bodyPart, i.year],
  },
  familyHistory: {
    title: "Family history", noun: "family condition", empty: "No family history", key: "condition",
    fields: [
      { key: "condition", label: "Condition", type: "text", required: true, placeholder: "e.g. Diabetes" },
      { key: "relation", label: "Who", type: "text", placeholder: "e.g. Father" },
    ],
    summary: (i) => [i.relation],
  },
  disabilities: {
    title: "Disabilities & mobility", noun: "disability", empty: "No disabilities", key: "name",
    fields: [
      { key: "name", label: "Description", type: "text", required: true, placeholder: "e.g. limited mobility in left leg" },
      { key: "area", label: "Area", type: "select", options: opt(["mobility", "Mobility"], ["vision", "Vision"], ["hearing", "Hearing"], ["speech", "Speech"], ["upper_limb", "Arms / hands"], ["lower_limb", "Legs / feet"], ["spine", "Spine"], ["other", "Other"]) },
      { key: "severity", label: "Severity", type: "select", options: SEVERITY },
      { key: "aid", label: "Aid used", type: "text", placeholder: "e.g. walker, hearing aid" },
    ],
    summary: (i) => [i.area && i.area !== "other" && i.area.replace("_", " "), i.severity && i.severity !== "unknown" && i.severity, i.aid],
  },
  mentalHealth: {
    title: "Mental health", noun: "entry", empty: "Nothing to note", key: "name", private: true,
    fields: [
      { key: "name", label: "What", type: "text", required: true, placeholder: "e.g. anxiety" },
      { key: "status", label: "Status", type: "select", options: opt(["active", "Current"], ["managed", "Managed"], ["past", "In the past"], ["unknown", "Not sure"]) },
      { key: "treatment", label: "Treatment", type: "select", options: opt(["none", "None"], ["therapy", "Therapy"], ["medication", "Medicine"], ["both", "Therapy + medicine"], ["unknown", "Not sure"]) },
      { key: "since", label: "Since (year)", type: "year" },
    ],
    summary: (i) => [i.status && i.status !== "unknown" && i.status, i.treatment && !["unknown", "none"].includes(i.treatment) && i.treatment],
  },
};

// Page groups (sticky chips) -> what each one shows.
export const GROUPS = [
  { id: "about", label: "About you", scalars: ["basic", "body"] },
  { id: "goals", label: "Goals", goals: true },
  { id: "medical", label: "Medical", lists: ["conditions", "medications", "allergies", "intolerances", "surgeries", "familyHistory", "disabilities"], scalars: ["diabetes"] },
  { id: "lifestyle", label: "Lifestyle", scalars: ["lifestyle"] },
  { id: "food", label: "Food", scalars: ["diet"] },
  { id: "fitness", label: "Fitness", scalars: ["fitness"] },
  { id: "mind", label: "Mental health", lists: ["mentalHealth"] },
  { id: "coach", label: "Coach", scalars: ["coachPreferences"] },
];

// completeness section key (server) -> page group id
export const COMPLETENESS_TO_GROUP = { basic: "about", body: "about", medical: "medical", lifestyle: "lifestyle", diet: "food", goals: "goals", fitness: "fitness" };

// Fields of the "next missing" pointer -> page group
export function groupForField(field = "") {
  const head = field.split(".")[0];
  if (LIST_SECTIONS[head]) return head === "mentalHealth" ? "mind" : "medical";
  return GROUPS.find((g) => (g.scalars || []).includes(head))?.id || (head === "goals" ? "goals" : "about");
}
