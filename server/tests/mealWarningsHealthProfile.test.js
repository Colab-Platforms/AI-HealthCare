/**
 * Meal warnings read from HealthProfile (nutrition step 1). Intolerances are
 * owned by activityGuard/foodRules (profileAlerts), never by mealWarnings. Amish: peanut
 * allergy, lactose intolerance, type 2 diabetes, Jain. Same dish rows the Food
 * DB gives; no DB, no network.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { profileFromHealthProfile, getMealWarnings } = require('../services/foodDb/mealWarnings');
const { foodFacts, dishViolations } = require('../modules/health-profile/services/activityGuard/foodRules');

const list = (items) => ({ state: items.length ? 'present' : 'none', items });
const amish = {
    allergies: list([
        { allergen: 'Peanut', type: 'food', severity: 'severe' },
        { allergen: 'Penicillin', type: 'drug', severity: 'moderate' },
    ]),
    intolerances: list([{ name: 'Lactose', severity: 'mild', reaction: 'gas' }]),
    conditions: list([
        { name: 'Type 2 Diabetes', status: 'active' },
        { name: 'High BP', status: 'resolved' },
    ]),
    medications: list([{ name: 'Metformin', active: true }, { name: 'Atorvastatin', active: false }]),
    diet: { preference: 'jain' },
    diabetes: { type: 'Type 2' },
};
const food = (name, extra = {}) => ({
    name,
    classification: { dietType: 'vegetarian' },
    allergens: [],
    tags: [],
    ingredients: [{ name: 'x' }],
    nutritionPer100g: { carbs: 10, sugar: 2, sodium: 50 },
    ...extra,
});
const warn = (dish, hp = amish, grams = 100) => getMealWarnings({ profile: profileFromHealthProfile(hp), dishes: [{ food: dish, grams }] });

test('profile: drug allergy, resolved condition and stopped medicine are left out', () => {
    const p = profileFromHealthProfile(amish);
    assert.deepEqual([...p.allergens.keys()], ['peanut']);
    assert.equal(p.allergens.get('peanut').severity, 'severe');
    assert.equal(p.intolerances, undefined); // foodRules owns them
    assert.ok(p.conditions.has('diabetes'));
    assert.ok(!p.conditions.has('hypertension'));
    assert.deepEqual(p.medications, []); // metformin has no food rule, the statin is stopped
    assert.equal(p.dietPreference, 'jain');
    assert.equal(profileFromHealthProfile(null), null);
});

test('peanut chikki: allergy is one profileAlert, not a meal warning', () => {
    assert.deepEqual(warn(food('Peanut Chikki', { allergens: ['peanut'] })).warnings, []);
    const v = dishViolations({ name: 'Chikki', allergens: ['peanut'] }, foodFacts(amish));
    assert.equal(v.filter((x) => x.code === 'meal_allergy').length, 1);
});

test('chai: no intolerance in meal warnings; foodRules gives it once', () => {
    assert.deepEqual(warn(food('Masala Chai', { allergens: ['milk'] })).details.filter((d) => /suit|lactose|intoler/i.test(d.text)), []);
    const v = dishViolations({ name: 'Masala Chai', ingredients: ['milk', 'tea'] }, foodFacts(amish));
    assert.equal(v.filter((x) => x.code === 'meal_intolerance').length, 1, JSON.stringify(v));
});

test('penicillin (drug allergy) never warns on food', () => {
    const hp = { allergies: list([{ allergen: 'Penicillin', type: 'drug' }]) };
    const { warnings } = warn(food('Penicillin Mushroom Soup'), hp);
    assert.deepEqual(warnings, []);
});

test('gulab jamun: diabetes warning from HealthProfile conditions', () => {
    const { details } = warn(food('Gulab Jamun', { tags: ['high_sugar'], nutritionPer100g: { carbs: 50, sugar: 35, sodium: 20 }, glycemicIndex: 75 }), amish, 150);
    assert.ok(details.some((x) => /diabet/i.test(x.text)), JSON.stringify(details));
});

test('aloo sabzi for a Jain user: one Jain profileAlert, no meal warning', () => {
    assert.deepEqual(warn(food('Aloo Sabzi', { tags: ['contains_root_veg'] })).warnings, []);
    const v = dishViolations({ name: 'Aloo Sabzi', tags: ['contains_root_veg'], dietType: 'vegetarian' }, foodFacts(amish));
    assert.equal(v.filter((x) => x.code === 'meal_jain').length, 1);
});

test('nothing in the profile: no warnings', () => {
    assert.deepEqual(warn(food('Peanut Chikki', { allergens: ['peanut'] }), {}).warnings, []);
});
