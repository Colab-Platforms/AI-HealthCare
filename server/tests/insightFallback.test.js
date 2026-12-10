/**
 * 1 Dec: (a) calories at / near / over the goal never get "eat more / next
 * meal"; (b) a plain card written from the labels when the LLM fails, that
 * passes every check for every label combination; (c) a user with no weight
 * goal gets maintenance targets, recalculated through the single writer.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const { fallbackInsight } = require('../services/insightFallback');
const { findTextProblems, findLabelProblems } = require('../services/insightTextRules');
const { createProfileWriteService } = require('../modules/health-profile/services/profileWriteService');
const { createMemoryProfileRepo } = require('./helpers/memoryProfileRepo');

const t = (description, title = 'Your day') => ({ title, description, summary: title });

test('calories at, near or over the goal: no "next meal / snack / eat more"', () => {
    for (const band of ['close_to_goal', 'on_track', 'over_goal']) {
        assert.ok(findLabelProblems(t('Steps are low. Try a short walk after your next meal.'), { calories: band }, 'overall').some((p) => /never suggest another meal/.test(p)), band);
        assert.ok(findLabelProblems(t('You are doing fine. Add a snack this afternoon.'), { caloriesVsGoal: band }, 'nutrition').length, band);
    }
    assert.deepEqual(findLabelProblems(t('Steps are low. Try a short walk this afternoon.'), { calories: 'on_track' }, 'overall'), []);
    // still under the goal: a next meal is fine
    assert.deepEqual(findLabelProblems(t('Calories are about halfway. Add a balanced meal with your next meal.'), { caloriesVsGoal: 'about_half' }, 'nutrition'), []);
});

test('plain fallback card passes every check, for every band combination', () => {
    const STEPS = ['not_started', 'just_started', 'low', 'about_half', 'close_to_goal', 'goal_met'];
    const WATER = ['not_logged', 'not_started', 'just_started', 'low', 'about_half', 'close_to_goal', 'goal_met'];
    const MEALS = ['none_logged', 'one_meal', 'two_meals', 'three_or_more'];
    const KCAL = ['not_enough_meals_logged', 'just_started', 'low', 'about_half', 'close_to_goal', 'on_track', 'over_goal'];
    const SLEEP = [['within', null], ['below', 'slightly_short'], ['below', 'moderately_short'], ['below', 'well_short']];
    let checked = 0;
    const ok = (type, c) => {
        const card = fallbackInsight(type, c);
        if (!card) return;
        const live = c.dayStatus !== 'full_day' && !['sleep', 'recovery'].includes(type);
        const p = [...findTextProblems(card, { dayIsOver: !live && !['sleep', 'recovery'].includes(type) }), ...findLabelProblems(card, c, type)];
        assert.deepEqual(p, [], `${type} ${JSON.stringify(c)} -> ${card.description}`);
        checked++;
    };
    for (const dayStatus of ['day_just_started', 'day_in_progress']) {
        for (const stepsVsGoal of STEPS) {
            ok('fitness', { dayStatus, stepsVsGoal });
            for (const meals of MEALS) for (const calories of KCAL) for (const water of WATER) {
                for (const [sleepVsGoal, sleepShortBy] of SLEEP) {
                    ok('overall', { dayStatus, stepsVsGoal, meals, calories, protein: calories, water, sleepVsGoal, sleepShortBy });
                }
                ok('nutrition', { dayStatus, meals, caloriesVsGoal: calories, proteinVsGoal: calories, waterVsGoal: water });
            }
        }
        for (const waterVsGoal of WATER) ok('hydration', { dayStatus, waterVsGoal });
    }
    for (const [lastNightVsGoal, shortBy] of SLEEP) ok('sleep', { lastNightVsGoal, shortBy, sleepScore: 'good' });
    for (const recoveryLevel of ['excellent', 'good', 'fair', 'needs_attention']) ok('recovery', { recoveryLevel });
    assert.ok(checked > 1000, `checked ${checked}`);
    assert.equal(fallbackInsight('smoking', { anything: 1 }), null);
    assert.equal(fallbackInsight('overall', null), null);
});

test('no weight goal chosen: maintenance targets, marked default; recalculateTargets writes them once', async () => {
    const USER = String(new mongoose.Types.ObjectId());
    const repo = createMemoryProfileRepo({ users: { [USER]: { _id: USER, profile: { age: 23, gender: 'male', height: 160, weight: 56.8 } } } });
    const svc = createProfileWriteService({ repo, afterCommit: async () => {} });
    await svc.ensureProfile(USER); // built from legacy data, as an old user
    const p = () => repo.state.profiles[USER];
    delete p().targets; // stored before the default existed
    const res = await svc.recalculateTargets(USER);
    assert.equal(res.changed, true);
    assert.equal(p().targets.goalType, 'maintain');
    assert.equal(p().targets.isDefault, true);
    assert.ok(p().targets.calories > 1000);
    assert.equal(repo.state.history.at(-1).action, 'recalculate');
    const again = await svc.recalculateTargets(USER);
    assert.equal(again.changed, false); // idempotent

    // the user's own goal replaces the default
    await svc.updateSection(USER, 'goals', { weightDirection: 'gain', targetWeightKg: 60, paceKgPerWeek: 0.1 }, { source: 'manual' });
    assert.equal(p().targets.isDefault, undefined);
    assert.equal(p().targets.goalType, 'weight_gain');
});

test('5 Dec: protein short after a workout with calories near the goal -> reason line + a swap, and it passes every check', () => {
    const { findTextProblems, findLabelProblems } = require('../services/insightTextRules');
    const c = { dayStatus: 'day_in_progress', meals: 'three_or_more', caloriesVsGoal: 'close_to_goal', proteinVsGoal: 'about_half', foodQuality: 'mostly_healthy_some_junk', waterVsGoal: 'low', tier: 'in_progress', reason: 'workout_needs_protein' };
    const f = require('../services/insightFallback').fallbackInsight('nutrition', c, {});
    assert.match(f.description, /protein/);
    assert.match(f.description, /workout/);
    assert.match(f.description, /Swap some rice or roti/);
    assert.deepEqual(findTextProblems(f, { dayIsOver: false }), []);
    assert.deepEqual(findLabelProblems(f, c, 'nutrition', { liveBeforeEvening: true }), []);
});

test('5 Dec: workout logged, steps not synced -> the fitness card credits the workout, never "get moving"', () => {
    const { findTextProblems, findLabelProblems } = require('../services/insightTextRules');
    const c = { dayStatus: 'day_in_progress', stepsVsGoal: 'not_logged', activityScore: 'not_available', workout: 'workout_logged', tier: 'in_progress', reason: 'workout_counted' };
    const f = require('../services/insightFallback').fallbackInsight('fitness', c, {});
    assert.equal(f.title, 'Workout done');
    assert.match(f.description, /workout is logged, and steps have not synced yet/);
    assert.deepEqual(findTextProblems(f, { dayIsOver: false }), []);
    assert.deepEqual(findLabelProblems(f, c, 'fitness', { liveBeforeEvening: true }), []);
    const old = { title: 'Steps not logged yet', description: 'Your steps were not logged. Try a short walk after lunch to get moving.' };
    assert.ok(findLabelProblems(old, c, 'fitness', {}).some((p) => /get moving/.test(p)));
});

test('5 Dec: a workout with no steps synced gets the workout_counted reason', () => {
    const { buildCategories } = require('../services/insightCategories');
    const c = buildCategories('fitness', { isPartialDay: true, steps: null, stepGoal: 7500, workouts: [{ activityType: 'running', durationMin: 30 }] });
    assert.equal(c.reason, 'workout_counted');
});

test('5 Dec: fallback names the activities and calls out mostly-junk food, so it passes the new rules', () => {
    const { findLabelProblems } = require('../services/insightTextRules');
    const { fallbackInsight } = require('../services/insightFallback');
    const fit = { dayStatus: 'day_in_progress', stepsVsGoal: 'not_logged', workout: 'workout_logged', workoutTypes: ['running', 'yoga'], tier: 'in_progress', reason: 'workout_counted' };
    const f = fallbackInsight('fitness', fit, {});
    assert.match(f.description, /Your workout \(a run and yoga\) is logged/);
    assert.deepEqual(findLabelProblems(f, fit, 'fitness', {}), []);
    const nut = { dayStatus: 'day_in_progress', meals: 'three_or_more', caloriesVsGoal: 'on_track', proteinVsGoal: 'on_track', foodQuality: 'more_junk_than_healthy', waterVsGoal: 'close_to_goal', tier: 'in_progress', reason: 'none' };
    const n = fallbackInsight('nutrition', nut, {});
    assert.match(n.description, /fried or junk/);
    assert.deepEqual(findLabelProblems(n, nut, 'nutrition', {}), []);
});
