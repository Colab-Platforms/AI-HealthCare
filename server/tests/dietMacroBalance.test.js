// Portion balancer (11 Dec): inside the calorie budget, move calories from the most
// carb-dense component to the most protein-dense one. Food values here are
// test fixtures (shape of the staging records), not real IFCT numbers.
const test = require('node:test');
const assert = require('node:assert');
const G = require('../services/foodDb/dietPlanGenerator');

const food = (foodId, name, unit, grams, n) => ({ foodId, name, serving: { defaultUnit: unit, defaultGrams: grams }, nutritionPer100g: n });
const roti = food('roti', 'Tandoori Roti', 'piece', 47, { calories: 290, carbs: 45.4, protein: 7.8, fats: 6 });
const dal = food('dal', 'Split Bengal Gram Dal', 'bowl', 150, { calories: 130, carbs: 9.8, protein: 4.4, fats: 7.5 });
const egg = food('egg', 'Egg Curry', 'bowl', 150, { calories: 120, carbs: 3.8, protein: 5.5, fats: 9 });
const comps = () => [
  { entry: { food: roti, role: 'flatbread' }, kind: 'count', unitGrams: 47, base: 3, min: 1, max: 4, count: 3 },
  { entry: { food: dal, role: 'dal' }, kind: 'grams', base: 150, min: 90, max: 240, grams: 150 },
  { entry: { food: egg, role: 'nonveg' }, kind: 'grams', base: 150, min: 90, max: 240, grams: 150 },
];
const kcal = (cs) => cs.reduce((s, c) => s + (c.kind === 'count' ? c.count * c.unitGrams : c.grams) * c.entry.food.nutritionPer100g.calories / 100, 0);

test('no limits: calorie fit only, as before', () => {
  const a = comps();
  assert.ok(G.fitPortions(a, 800));
  assert.ok(Math.abs(kcal(a) - 800) <= 800 * 0.08);
});

test('diabetic limits: fewer rotis, more protein, same calories', () => {
  const plain = comps(); G.fitPortions(plain, 800);
  const a = comps();
  const limits = { carbsMax: 70, proteinMin: 30 };
  assert.ok(G.fitPortions(a, 800, limits));
  const before = G.mealMacros(plain); const after = G.mealMacros(a);
  assert.ok(after.carbs < before.carbs, `carbs ${before.carbs} -> ${after.carbs}`);
  assert.ok(after.protein >= before.protein);
  assert.ok(Math.abs(kcal(a) - 800) <= 800 * 0.08);
  assert.ok(a[0].count >= a[0].min && a[1].grams <= a[1].max && a[2].grams <= a[2].max);
});

test('portions never leave their min/max even when the limit is impossible', () => {
  const a = comps();
  G.fitPortions(a, 800, { carbsMax: 1, proteinMin: 500 });
  assert.ok(a[0].count >= 1);
  for (const c of a.slice(1)) assert.ok(c.grams >= c.min && c.grams <= c.max);
});

test('macroLimits: carbs only for diabetes, in proportion to the budget', () => {
  const ctx = { dailyCalories: 2000, proteinGoal: 90, carbGoal: 200 };
  const l = G.macroLimits(ctx, 500);
  assert.strictEqual(l.carbsMax, 50);
  assert.strictEqual(l.proteinMin, 22.5);
  assert.strictEqual(l.sodiumMax, null);                       // no BP
  assert.strictEqual(Math.round(l.satFatMax * 10) / 10, 5.6);  // 10% of 500 kcal / 9
  assert.strictEqual(G.macroLimits({ ...ctx, carbGoal: null }, 500).carbsMax, null);
  assert.strictEqual(G.macroLimits({ ...ctx, fatGoal: 60, conditions: { hypertension: true } }, 500).sodiumMax, 500);
  assert.strictEqual(G.macroLimits({ ...ctx, dailyCalories: null }, 500), null);
});

test('withinCarbCap: 10% slack for diabetes, always true otherwise', () => {
  const ctx = { dailyCalories: 2000, proteinGoal: 90, carbGoal: 200 };
  assert.strictEqual(G.withinCarbCap(ctx, 800, { carbs: 88 }), true);   // cap 80, +10% = 88
  assert.strictEqual(G.withinCarbCap(ctx, 800, { carbs: 98 }), false);  // the masala dosa plate
  assert.strictEqual(G.withinCarbCap({ ...ctx, carbGoal: null }, 800, { carbs: 300 }), true);
});

test('fat and saturated fat caps pull a ghee-heavy portion down', () => {
  const ghee = food('gp', 'Ghee Paratha', 'piece', 60, { calories: 330, carbs: 40, protein: 6, fats: 16, satFat: 9 });
  const dalF = food('d2', 'Moong Dal', 'bowl', 150, { calories: 105, carbs: 14, protein: 7, fats: 2.5, satFat: 0.4 });
  const cs = () => [
    { entry: { food: ghee, role: 'flatbread' }, kind: 'count', unitGrams: 60, base: 2, min: 1, max: 4, count: 2 },
    { entry: { food: dalF, role: 'dal' }, kind: 'grams', base: 150, min: 90, max: 450, grams: 150 },
  ];
  const plain = cs(); G.fitPortions(plain, 600);
  const a = cs();
  G.fitPortions(a, 600, { fatMax: 15, satFatMax: 6.7 });
  assert.ok(G.mealMacros(a).satFat < G.mealMacros(plain).satFat);
  assert.ok(Math.abs(kcal(a) - 600) <= 600 * 0.08);
});

const AI = require('../services/dietRecommendationAI');
test('repeats: a dish twice on the same day is flagged, on another day it is not', () => {
  const m = (name, id) => ({ name, calories: 600, items: [{ foodId: id, name, role: 'dal' }] });
  const plan = {
    breakfast: [m('Poha', 'p'), m('Poha', 'p')],
    lunch: [m('Dal Tadka with Roti', 'dt'), m('Dal Tadka with Roti', 'dt')],
    dinner: [m('Dal Tadka with Roti', 'dt'), m('Khichdi', 'k')],
  };
  const issues = AI.auditMealPlan(plan, { diet: 'vegetarian', avoidTerms: [], location: {} }, 1800);
  const rep = issues.filter((i) => i.soft.some((s) => s.includes('same day')));
  assert.deepStrictEqual(rep.map((i) => `${i.slot}${i.index}`).sort(), ['dinner0', 'lunch0']);
});

test('DB meal names stay within 5 words', () => {
  const big = food('md', 'Masala Dosa with Sambar and Chutney', 'piece', 300, { calories: 180, carbs: 25, protein: 4, fats: 6 });
  const raita = food('r', 'Cucumber Raita', 'bowl', 100, { calories: 60, carbs: 5, protein: 3, fats: 3 });
  const comps = [
    { entry: { food: big, role: 'oneDish' }, kind: 'count', unitGrams: 300, base: 1, min: 1, max: 2, count: 1 },
    { entry: { food: raita, role: 'curd' }, kind: 'fixed', grams: 100 },
  ];
  const meal = G.toMeal(comps, G.buildContext({ dietaryPreference: 'vegetarian', nutritionGoals: {} }));
  assert.ok(meal.name.split(/[\s,+&]+/).filter(Boolean).length <= 5, meal.name);
  assert.strictEqual(meal.name, 'Masala Dosa');
});

test('a spice blend stored as a dish is never served', () => {
  const gm = { name: 'Garam Masala', classification: { cuisine: 'indian', dietType: 'vegetarian' }, dataQuality: { status: 'estimated' } };
  assert.strictEqual(G.dishReason(gm, G.buildContext({ dietaryPreference: 'vegetarian', nutritionGoals: {} })), 'not a dish');
});

test('meal named after the dish, not the rice', () => {
  const rice = food('br', 'Boiled Rice', 'bowl', 150, { calories: 130, carbs: 28, protein: 2.7, fats: 0.3 });
  const curry = food('ec', 'Egg Curry', 'bowl', 150, { calories: 120, carbs: 4, protein: 6, fats: 9 });
  const comps = [
    { entry: { food: rice, role: 'rice' }, kind: 'grams', base: 250, min: 125, max: 350, grams: 250 },
    { entry: { food: curry, role: 'nonveg' }, kind: 'grams', base: 150, min: 90, max: 240, grams: 150 },
  ];
  assert.strictEqual(G.toMeal(comps, G.buildContext({ dietaryPreference: 'eggetarian', nutritionGoals: {} })).name, 'Egg Curry with Boiled Rice');
});

test('protein curd side: no sweet raita; BP users get only unsalted curd', () => {
  const { isProteinCurd } = require('../services/foodDb/dietPlanGenerator');
  const curd = (name, sodium) => ({ name, nutritionPer100g: { sodium } });
  const bp = { conditions: { hypertension: true } };
  const none = { conditions: {} };
  assert.equal(isProteinCurd(curd('Plain Curd (Dahi)', 46), bp), true);
  assert.equal(isProteinCurd(curd('Lauki Raita', 188), bp), false);
  assert.equal(isProteinCurd(curd('Lauki Raita', 188), none), true);
  assert.equal(isProteinCurd(curd('Mango Raita', 135), none), false);
  assert.equal(isProteinCurd(curd('Sweet Raita', 43), bp), false);
});
