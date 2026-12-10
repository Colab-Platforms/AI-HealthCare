/**
 * Home BP / sugar readings -> food, exercise, supplement and diet plan (4 Dec), user Amish.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { foodFacts, checkMeal } = require('../modules/health-profile/services/activityGuard/foodRules');
const { exerciseFacts, checkExercise } = require('../modules/health-profile/services/activityGuard/exerciseRules');
const { supplementFacts, checkSupplement } = require('../modules/health-profile/services/activityGuard/supplementRules');
const { vitalFacts } = require('../modules/health-profile/services/activityGuard/vitalRules');
const { dietHealthFacts, planHealthChanges } = require('../modules/health-profile/services/dietHealthFacts');

const recent = new Date(Date.now() - 2 * 86400000);
const hp = (vitalFindings, extra = {}) => ({ vitalFindings, ...extra });
const bpHigh = { bp: { status: 'high', avgSystolic: 151, avgDiastolic: 95, readings: 3, lastAt: recent } };
const bpVeryHigh = { bp: { status: 'very_high', avgSystolic: 184, avgDiastolic: 112, readings: 4, lastAt: recent } };
const codes = (list) => list.map((x) => x.code);

test('BP high (no hypertension in profile): achaar warned with the readings; plain dal not', () => {
    const f = foodFacts(hp(bpHigh));
    const alerts = checkMeal({ dishes: [{ name: 'Aloo paratha with achaar' }], meal: {} }, f);
    const a = alerts.find((x) => x.code === 'meal_vital_bp');
    assert.ok(a, 'warned');
    assert.match(a.text.english, /average 151\/95 over 3 readings/);
    assert.deepEqual(codes(checkMeal({ dishes: [{ name: 'Moong dal' }], meal: {} }, f)).filter((c) => c.startsWith('meal_vital')), []);
});

test('hypertension already in the profile: the condition rule speaks, no double warning; very high always shows', () => {
    const withCond = { conditions: { items: [{ name: 'Hypertension', status: 'active' }] } };
    assert.equal(codes(checkMeal({ dishes: [{ name: 'Papad' }], meal: {} }, foodFacts(hp(bpHigh, withCond)))).includes('meal_vital_bp'), false);
    assert.equal(codes(checkMeal({ dishes: [{ name: 'Papad' }], meal: {} }, foodFacts(hp(bpVeryHigh, withCond)))).includes('meal_vital_bp'), true);
});

test('exercise: heavy lifts warned on high BP; very high -> skip workouts (important); a walk is fine', () => {
    const lift = { activityType: 'weightlifting', duration: 45, intensity: 'high' };
    const high = checkExercise(lift, exerciseFacts(hp(bpHigh))).find((x) => x.code === 'exercise_vital_bp');
    assert.equal(high?.level, 'caution');
    const vh = checkExercise({ activityType: 'running', duration: 30 }, exerciseFacts(hp(bpVeryHigh))).find((x) => x.code === 'exercise_vital_bp');
    assert.equal(vh?.level, 'important');
    assert.equal(codes(checkExercise({ activityType: 'walking', duration: 20, intensity: 'low' }, exerciseFacts(hp(bpHigh)))).includes('exercise_vital_bp'), false);
});

test('supplement: pre-workout / mulethi warned on high BP; vitamin D not', () => {
    const f = supplementFacts(hp(bpHigh));
    assert.ok(codes(checkSupplement({ name: 'C4 Pre-workout' }, f)).includes('sup_vital_bp'));
    assert.ok(codes(checkSupplement({ name: 'Mulethi powder' }, f)).includes('sup_vital_bp'));
    assert.equal(codes(checkSupplement({ name: 'Vitamin D3' }, f)).includes('sup_vital_bp'), false);
});

test('stale summary (last reading 20 days ago) is not used; HbA1c high gives the sugar finding', () => {
    const old = { bp: { ...bpHigh.bp, lastAt: new Date(Date.now() - 20 * 86400000) } };
    assert.equal(vitalFacts(hp(old)).size, 0);
    const s = vitalFacts(hp({ hba1c: { status: 'high', value: 7.2, recordedAt: recent } }));
    assert.equal(s.get('sugar').hba1c.value, 7.2);
    const meal = checkMeal({ dishes: [{ name: 'Gulab jamun' }], meal: {} }, foodFacts(hp({ hba1c: { status: 'high', value: 7.2, recordedAt: recent } })));
    assert.ok(codes(meal).includes('meal_vital_sugar'));
});

test('diet plan: label added; BP turning high flags the plan NEW_VITAL_READING; another high reading does not', () => {
    const before = dietHealthFacts(hp({})).snapshot;
    const now = dietHealthFacts(hp(bpHigh));
    assert.ok(now.labConditions.includes('High blood pressure (home readings)'));
    assert.deepEqual(planHealthChanges(before, now.snapshot), [{ code: 'NEW_VITAL_READING', added: ['bp|high'], removed: [] }]);
    const again = dietHealthFacts(hp({ bp: { ...bpHigh.bp, avgSystolic: 149, readings: 4 } })).snapshot;
    assert.deepEqual(planHealthChanges(now.snapshot, again), []);
});
