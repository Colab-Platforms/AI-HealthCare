/**
 * Daily insights follow the HealthProfile health rules (1 Dec): diet type,
 * allergies, intolerances, restrictions, condition / medicine food rules and
 * injuries go into the prompt, and a finished insight naming a food the user
 * must not eat is sent back for a rewrite.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const readService = require('../modules/health-profile/services/profileReadService');
const { foodFacts } = require('../modules/health-profile/services/activityGuard/foodRules');
const { findSafetyProblems, insightSafety, buildUserPrompt, toPromptProfile } = require('../services/dailyInsightService');

const vegPeanut = {
    diet: { preference: 'vegetarian' },
    allergies: { state: 'has_items', items: [{ allergen: 'Peanut', type: 'food' }] },
    intolerances: { state: 'has_items', items: [{ name: 'lactose' }] },
    conditions: { state: 'has_items', items: [{ name: 'Type 2 Diabetes', status: 'active' }] },
    fitness: { limitations: ['knee pain'] },
};
const draft = (description) => ({ title: 'Nice steady day', description, summary: 'Steady day' });

test('finished text: allergen, diet clash and intolerance are caught; a fitting suggestion passes', () => {
    const f = foodFacts(vegPeanut);
    assert.match(findSafetyProblems(draft('Add a handful of peanuts to your evening snack.'), f).join(), /peanut/i);
    assert.match(findSafetyProblems(draft('Try grilled chicken with your dinner tonight.'), f).join(), /vegetarian|chicken|diet/i);
    assert.equal(findSafetyProblems(draft('Have dal, roti and a bowl of sabzi for dinner.'), f).length, 0);
    assert.deepEqual(findSafetyProblems(draft('anything'), null), []); // no profile: no check
});

test('prompt: health rules get their own line; the profile JSON carries neither the rules nor age', () => {
    const p = toPromptProfile({ name: 'Asha', age: 40, goals: ['Better Sleep'], safetyText: 'DIET TYPE: vegetarian', foodFacts: { x: 1 } });
    assert.deepEqual(p, { name: 'Asha', goals: ['Better Sleep'] });
    const prompt = buildUserPrompt(p, 'Overall', '2026-12-01', { sleep: 'short_sleep' }, null, null, 'DIET TYPE: vegetarian\nALLERGIES (never include): Peanut');
    assert.match(prompt, /Health rules from the user's profile .*MUST follow/);
    assert.match(prompt, /ALLERGIES \(never include\): Peanut/);
    assert.doesNotMatch(buildUserPrompt(p, 'Overall', '2026-12-01', {}, null, null, null), /Health rules/);
});

test('insightSafety: rules text from HealthProfile (diet, allergy, intolerance, condition, injury); a failed read gives no rules', async () => {
    const orig = readService.loadProfile;
    try {
        readService.loadProfile = async () => vegPeanut;
        const s = await insightSafety('u1');
        assert.match(s.safetyText, /DIET TYPE: vegetarian/);
        assert.match(s.safetyText, /ALLERGIES.*Peanut/);
        assert.match(s.safetyText, /INTOLERANCES.*lactose/);
        assert.match(s.safetyText, /INJURIES.*knee pain/);
        assert.match(s.safetyText, /CONDITION/);
        assert.ok(s.foodFacts);

        readService.loadProfile = async () => null;
        assert.deepEqual(await insightSafety('u1'), {});
        readService.loadProfile = async () => { throw new Error('db down'); };
        const warn = console.warn;
        console.warn = () => {};
        try { assert.deepEqual(await insightSafety('u1'), {}); } finally { console.warn = warn; }
    } finally {
        readService.loadProfile = orig;
    }
});
