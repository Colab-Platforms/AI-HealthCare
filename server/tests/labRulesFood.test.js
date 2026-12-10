/**
 * Meal do / don't from the user's own lab results (3 Dec), user Amish.
 * Goes through the real foodRules.checkMeal + foodFacts, the same call the
 * meal scan / meal log make.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkMeal, foodFacts } = require('../modules/health-profile/services/activityGuard/foodRules');
const { labFacts } = require('../modules/health-profile/services/activityGuard/labRules');

const recent = new Date(Date.now() - 20 * 86400000);
const finding = (key, value, status, extra = {}) => ({ key, name: key, value, unit: 'mg/dL', status, reportDate: recent, trend: 'new', ...extra });
const amish = (items, rest = {}) => ({ labFindings: { items }, ...rest });
const labAlerts = (hp, dishes, meal = {}) => checkMeal({ dishes: dishes.map((name) => ({ name })), meal }, foodFacts(hp), { mode: 'precheck' }).filter((a) => a.code === 'meal_lab');

test('uric acid high + mutton curry: warning with the report value; no labs -> nothing', () => {
    const [a] = labAlerts(amish([finding('Uric Acid', 8.5, 'high')]), ['Mutton Curry']);
    assert.equal(a.level, 'caution');
    assert.equal(a.detail.group, 'uric_acid');
    assert.match(a.text.hinglish, /Uric Acid 8\.5 mg\/dL \(high\)/);
    assert.match(a.text.hinglish, /Mutton/);
    assert.deepEqual(labAlerts({}, ['Mutton Curry']), []);
});

test('LDL high: fried food and a high-fat meal warn; dal-roti does not', () => {
    const hp = amish([finding('LDL Cholesterol', 160, 'high')]);
    assert.equal(labAlerts(hp, ['Samosa']).length, 1);
    assert.equal(labAlerts(hp, ['Paneer tikka'], { fat: 30 }).length, 1);
    assert.deepEqual(labAlerts(hp, ['Dal', 'Roti'], { fat: 8 }), []);
});

test('worsening -> important + "see a doctor"; improving -> encouragement; old report -> retest note', () => {
    const worse = labAlerts(amish([finding('LDL Cholesterol', 180, 'high', { trend: 'worsening' })]), ['Bhatura']);
    assert.equal(worse[0].level, 'important');
    assert.match(worse[0].text.hinglish, /doctor se zaroor/);
    const better = labAlerts(amish([finding('LDL Cholesterol', 130, 'high', { trend: 'improving' })]), ['Bhatura']);
    assert.match(better[0].text.english, /better than last time/);
    const old = labAlerts(amish([finding('Uric Acid', 8.5, 'high', { reportDate: new Date(Date.now() - 300 * 86400000) })]), ['Beer']);
    assert.match(old[0].text.hinglish, /naya test/);
});

test('no double warning: diabetes / gout / kidney in the profile already cover sugar / uric acid / protein', () => {
    const conds = (name) => ({ conditions: { state: 'has_items', items: [{ name, status: 'active' }] } });
    assert.deepEqual(labAlerts(amish([finding('HbA1c', 7.2, 'high')], conds('Type 2 Diabetes')), ['Gulab Jamun']), []);
    assert.equal(labAlerts(amish([finding('HbA1c', 7.2, 'high')]), ['Gulab Jamun']).length, 1); // report says it, profile does not
    assert.deepEqual(labAlerts(amish([finding('Uric Acid', 8.5, 'high')], conds('Gout')), ['Mutton Curry']), []);
});

test('potassium high + banana; creatinine high + 45 g protein meal; liver high + beer', () => {
    assert.equal(labAlerts(amish([finding('Potassium', 5.8, 'high')]), ['Banana shake'])[0].detail.group, 'potassium');
    assert.equal(labAlerts(amish([finding('Creatinine', 1.8, 'high')]), ['Chicken breast'], { protein: 45 })[0].detail.group, 'kidney');
    assert.equal(labAlerts(amish([finding('SGPT (ALT)', 90, 'high')]), ['Beer'])[0].detail.group, 'liver');
});

test('labFacts: only the side that matters (low LDL / high hemoglobin ignored), worsening first in a group', () => {
    const f = labFacts(amish([
        finding('LDL Cholesterol', 40, 'low'),
        finding('Hemoglobin', 18, 'high'),
        finding('Total Cholesterol', 240, 'high'),
        finding('LDL Cholesterol', 190, 'high', { trend: 'worsening' }),
    ]));
    assert.equal(f.get('cholesterol').value, 190);
    assert.equal(f.has('hemoglobin'), false);
});
