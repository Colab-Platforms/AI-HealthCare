/**
 * Today's cards follow a new meal / workout even when the band label stays
 * the same (5 Dec): a second workout keeps "workout_logged", a 4th meal keeps
 * "three_or_more", yet the card must be rewritten. Steps and water never count.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { cardFingerprint } = require('../services/dailyInsightService');

const run = { activityType: 'running', durationMin: 30 };
const yoga = { activityType: 'yoga', durationMin: 30 };
const poha = { type: 'breakfast', items: ['Poha'] };
const lunch = { type: 'lunch', items: ['Paneer sabzi', 'Roti'] };

test('second workout changes the fitness and overall fingerprint, not nutrition', () => {
    const one = { workouts: [run], meals: [poha], steps: 1000 };
    const two = { workouts: [run, yoga], meals: [poha], steps: 1000 };
    assert.notEqual(cardFingerprint('fitness', one), cardFingerprint('fitness', two));
    assert.notEqual(cardFingerprint('overall', one), cardFingerprint('overall', two));
    assert.equal(cardFingerprint('nutrition', one), cardFingerprint('nutrition', two));
});

test('a new or edited meal changes nutrition; order of rows does not matter', () => {
    assert.notEqual(cardFingerprint('nutrition', { meals: [poha] }), cardFingerprint('nutrition', { meals: [poha, lunch] }));
    assert.notEqual(cardFingerprint('nutrition', { meals: [poha] }), cardFingerprint('nutrition', { meals: [{ type: 'breakfast', items: ['Upma'] }] }));
    assert.equal(cardFingerprint('nutrition', { meals: [poha, lunch] }), cardFingerprint('nutrition', { meals: [lunch, poha] }));
});

test('steps, water, calories never change it; sleep / hydration cards have none', () => {
    const a = { workouts: [run], meals: [poha], steps: 1000, waterGlasses: 2, calories: 400 };
    const b = { workouts: [run], meals: [poha], steps: 6000, waterGlasses: 6, calories: 900 };
    assert.equal(cardFingerprint('overall', a), cardFingerprint('overall', b));
    assert.equal(cardFingerprint('sleep', a), null);
    assert.equal(cardFingerprint('hydration', a), null);
});

test('5 Dec: fried / sweet dish names count as junk for unscored meals; home food does not', () => {
    const { isJunkFoodName } = require('../modules/health-profile/services/activityGuard/labRules');
    for (const n of ['Samosa', 'Aloo pakora', 'Gulab jamun', 'French fries']) assert.equal(isJunkFoodName(n), true, n);
    for (const n of ['Dal rice', 'Poha', 'Paneer sabzi with 2 roti']) assert.equal(isJunkFoodName(n), false, n);
});
