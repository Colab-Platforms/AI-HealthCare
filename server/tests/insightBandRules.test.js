/**
 * Insight text must stay inside what the numbers say (1 Dec): nothing logged
 * has no amount, steps / water stay in their band, and a card read during the
 * day never sends the user to "tonight" in the morning.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { findLabelProblems } = require('../services/insightTextRules');

const t = (description, title = 'Steady start') => ({ title, description, summary: title });
const problems = (text, cats, type = 'overall', opts) => findLabelProblems(text, cats, type, opts);

test('real staging text (1 Dec): no meal logged + "calories and protein were low" is caught', () => {
    const cats = { meals: 'none_logged', calories: 'not_enough_meals_logged', protein: 'not_enough_meals_logged', stepsVsGoal: 'close_to_goal' };
    const bad = t('Your activity was fair and you got close to your step goal with a workout logged. Meals need attention as none were logged and calories and protein were low. Add a simple meal to start tracking your nutrition.');
    const p = problems(bad, cats);
    assert.ok(p.some((x) => /calories was not logged/.test(x)), p.join(' | '));
    assert.ok(p.some((x) => /protein was not logged/.test(x)), p.join(' | '));
    const good = t('You got close to your step goal and fitted in a workout. No meals were logged, so the food side is still blank. Add your first meal so the picture fills in.');
    assert.deepEqual(problems(good, cats), []);
});

test('nutrition card: not logged calories / protein never get an amount', () => {
    const cats = { caloriesVsGoal: 'not_enough_meals_logged', proteinVsGoal: 'not_logged' };
    assert.ok(problems(t('Calories came in a little short. Log your lunch.'), cats, 'nutrition').length);
    assert.ok(problems(t('You had too little protein. Add dal.'), cats, 'nutrition').length);
    assert.deepEqual(problems(t('No meals are logged so far. Log your breakfast to see where you stand.'), cats, 'nutrition'), []);
});

test('steps stay in their band: close is never low, low is never close', () => {
    assert.ok(problems(t('Your steps were well short of the goal. Try a walk.'), { stepsVsGoal: 'close_to_goal' }, 'fitness').length);
    assert.ok(problems(t('You are almost at your step goal. Try a walk.'), { stepsVsGoal: 'low' }, 'fitness').length);
    assert.ok(problems(t('You hit your step goal. Keep it going with a walk.'), { stepsVsGoal: 'just_started' }, 'fitness').length);
    assert.deepEqual(problems(t('You are close to your step goal. Try a short walk after lunch.'), { stepsVsGoal: 'close_to_goal' }, 'fitness'), []);
    assert.deepEqual(problems(t('Your steps are just getting going. Try a short walk after lunch.'), { stepsVsGoal: 'just_started' }, 'fitness'), []);
});

test('water: just started is never on track; not logged has no amount', () => {
    assert.ok(problems(t('Water is on track so far. Keep a bottle nearby.'), { waterVsGoal: 'just_started' }, 'hydration').length);
    assert.ok(problems(t('You drank enough water. Keep sipping.'), { water: 'low' }).length);
    assert.ok(problems(t('Water was low. Keep a bottle nearby.'), { waterVsGoal: 'not_logged' }, 'hydration').length);
    assert.deepEqual(problems(t('You have just started on your water. Keep a glass nearby this afternoon.'), { waterVsGoal: 'just_started' }, 'hydration'), []);
});

test('a card read during the day: no "tonight" before evening; allowed later and for finished days', () => {
    const txt = t('Your steps are just getting going. Tonight, take a short walk after dinner.');
    assert.ok(problems(txt, { stepsVsGoal: 'just_started' }, 'fitness', { liveBeforeEvening: true }).length);
    assert.deepEqual(problems(txt, { stepsVsGoal: 'just_started' }, 'fitness', { liveBeforeEvening: false }), []);
    assert.deepEqual(problems(txt, { stepsVsGoal: 'just_started' }, 'fitness'), []);
});

test('slightly short sleep is never "low" sleep (staging title "Sleep and steps low")', () => {
    const cats = { sleepVsGoal: 'below', sleepShortBy: 'slightly_short', stepsVsGoal: 'just_started' };
    assert.ok(problems(t('Steps are just getting going. Try a short walk after lunch.', 'Sleep and steps low'), cats).some((x) => /slightly short/.test(x)));
    assert.deepEqual(problems(t('Sleep was a little short and steps are just getting going. Try a short walk after lunch.', 'A little short on sleep'), cats), []);
});

test('a meal was logged: "meals not logged / log your first meal" is caught (staging 1 Dec, Poha at 11:07)', () => {
    const cats = { meals: 'one_meal', calories: 'not_enough_meals_logged', protein: 'not_enough_meals_logged', stepsVsGoal: 'just_started', water: 'not_started' };
    const bad = t('Your sleep was good but still below your goal and steps are just started so far. Meals and water are not logged yet. Try a short walk after your next break and log your first meal.');
    assert.ok(problems(bad, cats).some((x) => /meal was already logged/.test(x)));
    const good = t('Sleep was a little short and steps are just getting going. You have logged your first meal, water is not logged yet. Add your next meal and try a short walk after lunch.');
    assert.deepEqual(problems(good, cats), []);
    assert.ok(problems(t('You logged your breakfast. Add lunch.'), { meals: 'none_logged' }).some((x) => /no meal was logged/.test(x)));
});

test('goals are set, not logged: "your calorie, protein and water goals aren\'t logged yet" is caught (staging 1 Dec)', () => {
    const cats = { meals: 'two_meals', caloriesVsGoal: 'not_enough_meals_logged', proteinVsGoal: 'not_enough_meals_logged', waterVsGoal: 'not_logged' };
    const bad = t("You've logged meals so far, which is a good start. Since your calorie, protein, and water goals aren't logged yet, try to log your next meal and drink some water this afternoon.");
    assert.ok(problems(bad, cats, 'nutrition').some((x) => /goals are not logged/.test(x)));
    const good = t("You've logged breakfast so far, which is a good start. Water isn't logged yet, so add your next meal and a glass of water this afternoon.");
    assert.deepEqual(problems(good, cats, 'nutrition'), []);
    assert.deepEqual(problems(t('You are close to your step goal. Try a short walk after lunch.'), { stepsVsGoal: 'close_to_goal' }, 'fitness'), []);
});

test('calories / protein bands move in 25 % steps; the old groups keep their meaning', () => {
    const { buildCategories } = require('../services/insightCategories');
    const at = (kcal) => buildCategories('nutrition', {
        isPartialDay: true, beforeNoon: false, meals: [{}, {}], calories: kcal, calorieGoal: 1800, protein: 0, proteinGoal: 100, waterGlasses: 0, waterGoalMl: 2000,
    }).caloriesVsGoal;
    assert.deepEqual([400, 800, 1200, 1500, 1797, 2000, 2200].map(at),
        ['just_started', 'low', 'about_half', 'close_to_goal', 'close_to_goal', 'on_track', 'over_goal']);
    const one = buildCategories('nutrition', { isPartialDay: true, meals: [{}], calories: 400, calorieGoal: 1800, waterGoalMl: 2000 });
    assert.equal(one.caloriesVsGoal, 'not_enough_meals_logged'); // one meal: no amount yet
});

test('calorie text stays in its band: well under is never on track', () => {
    assert.ok(problems(t('Your calories are on track so far. Add a snack.'), { caloriesVsGoal: 'low' }, 'nutrition').length);
    assert.ok(problems(t('You hit your protein goal. Keep it up with dal.'), { proteinVsGoal: 'about_half' }, 'nutrition').length);
    assert.deepEqual(problems(t('Calories are about halfway for the day. Add a balanced lunch.'), { caloriesVsGoal: 'about_half' }, 'nutrition'), []);
    assert.deepEqual(problems(t('Calories are right on track. Keep dinner light.'), { caloriesVsGoal: 'close_to_goal' }, 'nutrition'), []);
});

test('sleep follows the sleep score band: 7h44 of 8h with score 99 is a good night, not "less sleep" (Abhiraj 1 Dec)', () => {
    const { buildCategories } = require('../services/insightCategories');
    const night = { date: '2026-12-01', hours: 7.7, vsIdeal: 'below', shortfallMinutesToMin: 15, qualityScore: 96, efficiencyStatus: 'good' };
    const good = buildCategories('sleep', { lastNight: night, sleepScore: 99 });
    assert.equal(good.lastNightVsGoal, 'within');
    assert.equal(good.shortBy, null);
    assert.equal(good.sleepScore, 'excellent');
    assert.equal(good.tier, 'reward');
    // the staging text is rejected, a fitting one passes
    assert.ok(problems(t('You got slightly less sleep than your goal last night, but the sleep you had was excellent. Try going to bed a little earlier tonight.', 'slightly under'), good, 'sleep').length);
    assert.deepEqual(problems(t('That was a deep, restful night. Keep the same bedtime tonight to repeat it.', 'A restful night'), good, 'sleep'), []);

    // well short, or a low score: still a night to improve, said as it is
    const short = buildCategories('sleep', { lastNight: { ...night, hours: 6, shortfallMinutesToMin: 120 }, sleepScore: 60 });
    assert.equal(short.lastNightVsGoal, 'below');
    assert.equal(short.shortBy, 'well_short');
    assert.notEqual(short.tier, 'reward');
    const lowScore = buildCategories('sleep', { lastNight: night, sleepScore: 55 });
    assert.equal(lowScore.lastNightVsGoal, 'below');
});

test('overall uses the same sleep rule: a few minutes short with an excellent score is within', () => {
    const { buildCategories } = require('../services/insightCategories');
    const c = buildCategories('overall', { sleepMinutes: 464, sleepGoalHours: 8, scoreComponents: { sleep: 99 }, isPartialDay: true, meals: [] });
    assert.equal(c.sleepVsGoal, 'within');
    assert.equal(c.sleep, 'excellent');
    assert.equal(c.sleepShortBy, undefined);
});
