/**
 * Diet plan health facts from HealthProfile (4 Dec), user Amish.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { dietHealthFacts, planHealthChanges } = require('../modules/health-profile/services/dietHealthFacts');

const hp = (extra = {}) => ({
    conditions: { items: [{ name: 'Type 2 Diabetes', status: 'active' }, { name: 'Hypertension', status: 'controlled' }, { name: 'Jaundice', status: 'resolved' }] },
    medications: { items: [{ name: 'Metformin', active: true }, { name: 'Old pill', active: false }] },
    allergies: { items: [{ allergen: 'Peanut' }] },
    diabetes: { type: 'Type 2', hba1c: 7.4 },
    labFindings: { items: [
        { key: 'Vitamin D', name: 'Vitamin D (25-OH)', value: 14, unit: 'ng/mL', status: 'low', trend: 'new' },
        { key: 'LDL Cholesterol', value: 170, unit: 'mg/dL', status: 'high', trend: 'worsening' },
    ] },
    ...extra,
});

test('conditions, medicines, allergies from HealthProfile; resolved / stopped left out', () => {
    const f = dietHealthFacts(hp());
    assert.deepEqual(f.conditions, ['Type 2 Diabetes', 'Hypertension']);
    assert.deepEqual(f.medicines, ['Metformin']);
    assert.deepEqual(f.allergies, ['Peanut']);
    assert.equal(f.diabetesInfo.isDiabetic, true);
    assert.equal(f.diabetesInfo.hba1c, 7.4);
});

test('diabetes from the condition alone (onboarding), prediabetes not called diabetic', () => {
    assert.equal(dietHealthFacts({ conditions: { items: [{ name: 'Diabetes' }] } }).diabetesInfo.isDiabetic, true);
    const pre = dietHealthFacts({ conditions: { items: [{ name: 'Prediabetes' }] } }).diabetesInfo;
    assert.deepEqual([pre.isDiabetic, pre.isPrediabetic, pre.diabetesType], [false, true, 'Prediabetes']);
    assert.equal(dietHealthFacts({}).diabetesInfo, null);
});

test('deficiency only from low vitamin / mineral lab findings; lab labels for the plan', () => {
    const f = dietHealthFacts(hp());
    assert.deepEqual(f.deficiencies.map((d) => [d.nutrient, d.labValue]), [['Vitamin D (25-OH)', '14 ng/mL']]);
    assert.ok(f.labConditions.includes('High cholesterol (lab report)'));
    assert.ok(f.labConditions.includes('Low vitamin D (lab report)'));
});

test('no HealthProfile yet: the stored profile (onboarding conditions included)', () => {
    const f = dietHealthFacts(null, { healthConditions: ['Thyroid', 'None of these'], chronicConditions: ['PCOS'], allergies: ['Milk'] });
    assert.deepEqual(f.conditions, ['Thyroid', 'PCOS']);
    assert.deepEqual(f.allergies, ['Milk']);
});

test('stale check: new allergy -> HEALTH_CHANGED; new report value -> NEW_LAB_RESULT; same -> nothing', () => {
    const before = dietHealthFacts(hp()).snapshot;
    assert.deepEqual(planHealthChanges(before, dietHealthFacts(hp()).snapshot), []);

    const allergy = hp({ allergies: { items: [{ allergen: 'Peanut' }, { allergen: 'Shellfish' }] } });
    assert.deepEqual(planHealthChanges(before, dietHealthFacts(allergy).snapshot),
        [{ code: 'HEALTH_CHANGED', changes: [{ field: 'allergies', added: ['shellfish'], removed: [] }] }]);

    const lab = hp({ labFindings: { items: [{ key: 'Vitamin D', value: 14, status: 'low' }, { key: 'LDL Cholesterol', value: 190, status: 'high' }] } });
    assert.deepEqual(planHealthChanges(before, dietHealthFacts(lab).snapshot), [{ code: 'NEW_LAB_RESULT', added: ['ldl cholesterol'], removed: [] }]);

    const fixed = hp({ labFindings: { items: [{ key: 'LDL Cholesterol', value: 170, status: 'high' }] } });
    assert.deepEqual(planHealthChanges(before, dietHealthFacts(fixed).snapshot), [{ code: 'NEW_LAB_RESULT', added: [], removed: ['vitamin d'] }]);

    assert.deepEqual(planHealthChanges(null, before), [], 'old plans without a snapshot are not flagged');
});
