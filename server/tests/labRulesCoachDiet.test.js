/**
 * Lab results reach the AI coach and the diet plan (3 Dec), user Amish.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildContext } = require('../modules/health-profile/services/profileContextService');
const { labFacts, labConditionLabels, labSummaryLines } = require('../modules/health-profile/services/activityGuard/labRules');
const generator = require('../services/foodDb/dietPlanGenerator');

const nov = new Date(Date.now() - 15 * 86400000);
const finding = (key, value, unit, status, trend = 'new') => ({ key, name: key, value, unit, status, trend, reportDate: nov });
const amish = {
    basic: { dateOfBirth: new Date('1996-05-10'), gender: 'male' },
    labFindings: { items: [finding('LDL Cholesterol', 180, 'mg/dL', 'high', 'worsening'), finding('HbA1c', 6.8, '%', 'high')] },
};

test('coach context: one line per marker with value, trend and the do / don\'t', () => {
    const ctx = buildContext(amish);
    assert.equal(ctx.labs.length, 2);
    assert.match(ctx.summary, /Lab results from the user's own reports/);
    assert.match(ctx.summary, /- LDL Cholesterol 180 mg\/dL high \(.*worse than the previous report\) -> limit fried food/);
    assert.match(ctx.summary, /- HbA1c 6\.8 % high \(.*first time out of range\) -> limit sweets/);
});

test('coach context: no lab findings -> no lab line', () => {
    const ctx = buildContext({ basic: amish.basic });
    assert.deepEqual(ctx.labs, []);
    assert.doesNotMatch(ctx.summary, /Lab results/);
});

test('diet plan: lab labels switch on the plan\'s own diabetes / cholesterol food rules', () => {
    const labels = labConditionLabels(labFacts(amish));
    assert.deepEqual(labels, ['High cholesterol (lab report)', 'High blood sugar (lab report)']);
    const ctx = generator.buildContext({ dietaryPreference: 'vegetarian', medicalConditions: labels });
    assert.equal(ctx.conditions.diabetes, true);
    assert.equal(ctx.conditions.cholesterol, true);
    const none = generator.buildContext({ dietaryPreference: 'vegetarian', medicalConditions: [] });
    assert.equal(none.conditions.diabetes, false);
});

test('summary lines say "old report, retest" for a report over 6 months old', () => {
    const old = { labFindings: { items: [{ ...finding('Uric Acid', 8.5, 'mg/dL', 'high'), reportDate: new Date(Date.now() - 250 * 86400000) }] } };
    assert.match(labSummaryLines(labFacts(old))[0], /old report, retest advised/);
});
