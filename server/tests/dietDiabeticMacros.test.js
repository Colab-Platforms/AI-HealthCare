// Diabetic macros (11 Dec): protein per kg (not 35% of calories), fat at most
// 30%, carbs the rest (never below 130 g), and the plan audit flags a meal over its carb share or
// under its protein share so it gets repaired.
const test = require('node:test');
const assert = require('node:assert');
const HealthGoal = require('../models/HealthGoal');
const AI = require('../services/dietRecommendationAI');

function macros(fields) {
  const g = new HealthGoal({ userId: '6b06717ed4a8f773adbca2ce', ...fields });
  return g.calculateMacros();
}

test('diabetic weight loss: protein from goal weight, fat 30%, carbs the rest', () => {
  const m = macros({ isDiabetic: true, goalType: 'weight_loss', dailyCalorieTarget: 2000, currentWeight: 85.8, targetWeight: 76 });
  assert.strictEqual(m.protein, 91);   // 76 kg x 1.2, was 175
  assert.strictEqual(m.fats, 67);      // 30% of 2000
  assert.strictEqual(m.carbs, 258);    // (2000 - 364 - 603) / 4
});

test('diabetic at high calories: fat stays at 30% (was 54% with a fixed carb cap)', () => {
  const m = macros({ isDiabetic: true, goalType: 'maintenance', dailyCalorieTarget: 2446, currentWeight: 80 });
  assert.strictEqual(m.fats, 82);
  assert.ok(m.fats * 9 / 2446 <= 0.305);
});

test('diabetic at low calories: carbs never below 130 g, fat gives way', () => {
  const m = macros({ isDiabetic: true, goalType: 'weight_loss', dailyCalorieTarget: 1000, currentWeight: 100 });
  assert.strictEqual(m.carbs, 130);
  assert.ok(m.fats >= Math.round(1000 * 0.2 / 9));
});

test('non-diabetic split unchanged', () => {
  const m = macros({ isDiabetic: false, goalType: 'weight_loss', dailyCalorieTarget: 2000, currentWeight: 80 });
  assert.strictEqual(m.protein, 128);
});

const userData = {
  dietaryPreference: 'eggetarian', diabetesInfo: { diabetesType: 'type2' },
  nutritionGoals: { dailyCalories: 2000, carbs: 200, protein: 90, fats: 93 },
  foodPreferences: {}, country: 'India', region: 'south', state: 'Kerala',
};

test('diabetic prompt carries the carb rule; non-diabetic does not', () => {
  assert.match(AI.buildPlanPrompts(userData).prompt, /DIABETES \(MANDATORY/);
  assert.doesNotMatch(AI.buildPlanPrompts({ ...userData, diabetesInfo: null }).prompt, /DIABETES \(MANDATORY/);
});

test('audit flags a high-carb, low-protein meal only for a diabetic user', () => {
  const meal = (carbs, protein) => ({ name: 'Rice with Sambar', calories: 640, carbs, protein, fats: 10, ingredients: ['rice', 'dal'] });
  const plan = { breakfast: [], lunch: [meal(110, 12), meal(70, 25)], dinner: [] };
  const { constraints } = AI.buildPlanPrompts(userData);
  const issues = AI.auditMealPlan(plan, constraints, 2000);
  const texts = issues.flatMap((i) => i.soft);
  assert.ok(texts.some((t) => t.includes('too many carbs') && t.includes('110 g')));
  assert.ok(texts.some((t) => t.includes('too little protein')));
  assert.ok(!issues.some((i) => i.index === 1 && i.soft.some((t) => /carbs|protein/.test(t))));
  const plain = AI.buildPlanPrompts({ ...userData, diabetesInfo: null }).constraints;
  assert.ok(!AI.auditMealPlan(plan, plain, 2000).flatMap((i) => i.soft).some((t) => /carbs|protein/.test(t)));
});

test('non-diabetic fat stays within 20-30% of calories', () => {
  const light = macros({ isDiabetic: false, goalType: 'maintenance', dailyCalorieTarget: 2474, currentWeight: 52.3 });
  assert.strictEqual(light.fats, Math.round(2474 * 0.2 / 9)); // was 42 g (15%)
  const heavy = macros({ isDiabetic: false, goalType: 'weight_gain', dailyCalorieTarget: 2000, currentWeight: 120 });
  assert.ok(heavy.fats <= Math.round(2000 * 0.3 / 9));
});

const { clinicalGuards } = require('../modules/health-profile/services/goalTargets');
const cond = (...names) => ({ conditions: { items: names.map((name) => ({ name, status: 'active' })) } });
const fields = { currentWeight: 80, targetWeight: 70, age: 40 };

test('kidney disease: protein capped at 0.8 g/kg, calories kept via carbs', () => {
  const { macros: m, cautions } = clinicalGuards(cond('Chronic Kidney Disease'), fields, { protein: 128, carbs: 200, fats: 60 });
  assert.strictEqual(m.protein, 56);        // 70 kg x 0.8
  assert.strictEqual(m.carbs, 272);         // +72 g, same calories
  assert.deepStrictEqual(cautions, ['kidney']);
});

test('dialysis: no cap, flagged; resolved kidney condition ignored', () => {
  assert.strictEqual(clinicalGuards(cond('Kidney disease', 'Dialysis'), fields, { protein: 128, carbs: 200 }).macros.protein, 128);
  assert.deepStrictEqual(clinicalGuards(cond('Dialysis'), fields, { protein: 128 }).cautions, ['dialysis']);
  const resolved = { conditions: { items: [{ name: 'Kidney stone', status: 'resolved' }] } };
  assert.deepStrictEqual(clinicalGuards(resolved, fields, { protein: 128 }).cautions, []);
});

test('pregnancy and under 18 are flagged, numbers unchanged', () => {
  const r = clinicalGuards(cond('Pregnancy'), { ...fields, age: 17 }, { protein: 90, carbs: 250 });
  assert.deepStrictEqual(r.cautions, ['pregnancy', 'under_18']);
  assert.strictEqual(r.macros.protein, 90);
});

test('kidney stone is not kidney disease', () => {
  assert.deepStrictEqual(clinicalGuards(cond('Kidney stone'), fields, { protein: 128 }).cautions, []);
  assert.deepStrictEqual(clinicalGuards(cond('Diabetic nephropathy'), fields, { protein: 128 }).cautions, ['kidney']);
  assert.deepStrictEqual(clinicalGuards(cond('CKD stage 3'), fields, { protein: 128 }).cautions, ['kidney']);
});
