const test = require('node:test');
const assert = require('node:assert');
const {
  findTextProblems, findLabelProblems, findRepeatProblems, copiedShare, autoFix, hasActionSentence,
} = require('../services/insightTextRules');

const insight = (description, title = 'Short on sleep', summary = 'Get to bed earlier tonight.') => ({ title, description, summary });

test('a clean, human insight with an action passes', () => {
  const problems = findTextProblems(insight(
    "That was a rough night, you were well short of your sleep goal and it's the second short one in a row. Tonight, try getting into bed a good while earlier and leave the phone in another room.",
  ));
  assert.deepStrictEqual(problems, []);
});

test('number words from live samples are rejected', () => {
  const problems = findTextProblems(insight('Sleep took a hit after a solid night before. Hit the sack thirty minutes earlier tonight and try winding down.'));
  assert.ok(problems.some((p) => p.includes('thirty')));
});

test('AI coach-speak phrases from live samples are rejected', () => {
  const problems = findTextProblems(insight(
    'You crushed your step goal, which is a great sign of consistent movement. Keep building on this momentum with a walk.',
    'You crushed it',
  ));
  for (const phrase of ['crushed', 'great sign', 'momentum']) {
    assert.ok(problems.some((p) => p.includes(phrase)), `expected "${phrase}" to be flagged`);
  }
});

test('em dashes and exclamation marks are rejected', () => {
  const problems = findTextProblems(insight("You're probably feeling wiped out—that night was well short! Try an earlier bedtime."));
  assert.ok(problems.some((p) => p.includes('dash')));
  assert.ok(problems.some((p) => p.includes('exclamation')));
});

test('"now"/"yet" is rejected only for a day that is over', () => {
  const text = insight("Meals were on track but water hasn't started yet. Try sipping water through the afternoon.");
  assert.ok(findTextProblems(text, { dayIsOver: true }).some((p) => p.includes('yet')));
  assert.ok(!findTextProblems(text, { dayIsOver: false }).some((p) => p.includes('yet')));
});

test('a description with no action sentence is rejected', () => {
  const problems = findTextProblems(insight('Your sleep and recovery need attention, while activity was excellent. Meals were fair but water was light.'));
  assert.ok(problems.some((p) => p.includes('no action')));
});

test('action sentences may start with a time lead-in', () => {
  assert.ok(hasActionSentence('Recovery dipped. Tomorrow, aim for an easy day with a gentle walk.'));
  assert.ok(hasActionSentence('Recovery dipped. Tonight try to wind down early.'));
  assert.ok(!hasActionSentence('Recovery dipped and your body is still bouncing back.'));
});

test('an action after a leading clause counts (live recovery sample)', () => {
  assert.ok(hasActionSentence('Recovery dropped. With no heart-rate data captured, wear your sensor overnight and keep bedtime steady.'));
  assert.ok(!hasActionSentence('Your sleep and recovery need attention, while meals were fair and water was light.'));
});

test('autoFix removes dashes and exclamation marks without an LLM call', () => {
  const fixed = autoFix({ title: 'Nice work!', description: 'You moved—a lot! Try a walk.', summary: 'Good day!' });
  assert.strictEqual(fixed.title, 'Nice work');
  assert.strictEqual(fixed.description, 'You moved, a lot. Try a walk.');
  assert.deepStrictEqual(findTextProblems(fixed).filter((p) => /dash|exclamation/.test(p)), []);
});

test('praising activity on a low-step day is rejected (live samples)', () => {
  const low = { stepsVsGoal: 'just_started' };
  for (const text of ['Activity is going well so far, though steps are just starting.', 'You moved well with your workout.', 'Strong activity even with fewer steps.']) {
    assert.ok(findLabelProblems(insight(text, 'Steps behind'), low, 'overall').length > 0, text);
  }
  const honest = insight('Your workout counted, but your steps fell well short of your goal. Try a short walk after dinner.', 'Workout done, steps behind');
  assert.deepStrictEqual(findLabelProblems(honest, low, 'fitness'), []);
});

test('overall: a short night may not be called excellent sleep', () => {
  const text = insight('Your sleep was excellent and meals were on track. Keep the same bedtime tomorrow.', 'Good day');
  assert.ok(findLabelProblems(text, { sleepVsGoal: 'below', link: 'none' }, 'overall').length > 0);
});

test('overall: a reward day may not point at anything as short or low', () => {
  const cats = { tier: 'reward', link: 'all_good' };
  const bad = insight('Great day overall, though water was a little low. Keep the same rhythm tomorrow.', 'Great day');
  const good = insight('Everything came together, with good sleep, strong recovery and your step goal reached. Keep the same rhythm tomorrow.', 'Everything came together');
  assert.ok(findLabelProblems(bad, cats, 'overall').length > 0);
  assert.deepStrictEqual(findLabelProblems(good, cats, 'overall'), []);
});

test('overall: the text must make the connection the data picked', () => {
  const cats = { tier: 'improve', link: 'sleep_recovery' };
  const missed = insight('Meals were fair and movement was low. Try a short walk tomorrow.');
  const made = insight('Short sleep likely held back your recovery, even with fair meals. Tonight, get to bed a bit earlier.');
  assert.ok(findLabelProblems(missed, cats, 'overall').some((p) => p.includes('connection')));
  assert.deepStrictEqual(findLabelProblems(made, cats, 'overall'), []);
});

test('no meals logged may not be described as meals being low (live abhiraj sample)', () => {
  const cats = { meals: 'none_logged', tier: 'in_progress', link: 'none' };
  const bad = insight('Last night was well short of your sleep goal, and steps and meals are still low so far. Try a short walk in your next break.');
  const good = insight('Last night was well short of your sleep goal, steps are still low and no meals are logged so far. Try a short walk in your next break.');
  assert.ok(findLabelProblems(bad, cats, 'overall').some((p) => p.includes('not logged')));
  assert.deepStrictEqual(findLabelProblems(good, cats, 'overall'), []);
});

test('copying the example word for word is rejected, the same idea in new words is not (live abhiraj sample)', () => {
  const example = 'Short sleep likely held back your recovery, which can leave you feeling more tired than usual. Tonight, get to bed a bit earlier so tomorrow starts with more energy.';
  const copied = example;
  const ownWords = 'Another short night seems to have kept your recovery down, so your body may feel heavier. Try winding down a little sooner tonight to give it a proper chance to recharge.';
  assert.strictEqual(copiedShare(copied, example), 1);
  assert.ok(copiedShare(ownWords, example) < 0.5);
  assert.ok(findRepeatProblems(copied, { example }).some((p) => p.includes('own words')));
  assert.deepStrictEqual(findRepeatProblems(ownWords, { example }), []);
});

test('single pillars: the reason must be explained, and a reward day names no shortfall', () => {
  const reasonCats = { tier: 'improve', reason: 'workout_needs_protein' };
  const missed = insight('Your meals were logged and calories were on track. Tomorrow, add eggs to one meal.');
  const made = insight('You got a workout in, but protein stayed low, and your muscles need it. Tomorrow, add eggs to one meal.');
  assert.ok(findLabelProblems(missed, reasonCats, 'nutrition').some((p) => p.includes('reason')));
  assert.deepStrictEqual(findLabelProblems(made, reasonCats, 'nutrition'), []);
  const rewardDay = insight('You reached your step goal, though water was low. Keep the same walk tomorrow.', 'Step goal reached');
  assert.ok(findLabelProblems(rewardDay, { tier: 'reward' }, 'fitness').length > 0);
});

test('sleep: a short night may not get a positive title, and well short is never "a little"', () => {
  const desc = 'You were well short of your sleep goal. Tonight, aim for a noticeably earlier bedtime.';
  const cats = { lastNightVsGoal: 'below', shortBy: 'well_short', tier: 'improve', reason: 'none' };
  assert.ok(findLabelProblems(insight(desc, 'Good sleep quality'), cats, 'sleep').some((p) => p.includes('positive')));
  assert.ok(findLabelProblems(insight(desc, 'A little short on sleep'), cats, 'sleep').some((p) => p.includes('well short')));
  assert.deepStrictEqual(findLabelProblems(insight(desc, 'Well short of your sleep goal'), cats, 'sleep'), []);
});

test("repeating the previous day's message is rejected", () => {
  const previousMessage = 'Steps on target again, you met your goal for the day. Plan a similar walk tomorrow to stay in the groove.';
  assert.ok(findRepeatProblems(previousMessage, { previousMessage }).some((p) => p.includes('previous day')));
});

test('"one" as a pronoun is allowed, "keep it steady" is not mistaken for "keep it up"', () => {
  const problems = findTextProblems(insight('No one sleeps perfectly every night. Keep it steady by aiming for the same bedtime tomorrow.'));
  assert.deepStrictEqual(problems, []);
});

test('5 Dec live-day rules: no "tomorrow" mid-day, workout is not the cause of low protein, no walk when steps did not sync, name the activity, call out junk', () => {
    const { findLabelProblems } = require('../services/insightTextRules');
    const has = (text, c, type, re) => findLabelProblems({ title: 'T', description: text }, c, type, {}).some((p) => re.test(p));
    const nut = { dayStatus: 'day_in_progress', meals: 'three_or_more', caloriesVsGoal: 'close_to_goal', proteinVsGoal: 'about_half', foodQuality: 'mostly_healthy_some_junk', tier: 'in_progress', reason: 'workout_needs_protein' };
    assert.ok(has('After your workout protein is low. Add dal to one of your meals tomorrow.', nut, 'nutrition', /tomorrow/));
    assert.ok(has('Protein is low likely because your workout needs more. Swap rice for dal.', nut, 'nutrition', /not low because of the workout/));
    assert.ok(!has('After your workout, protein matters for recovery. Swap some rice for dal at dinner.', nut, 'nutrition', /tomorrow|because of the workout/));
    assert.ok(has('Your meals are logged and protein after your workout is low. Swap rice for dal.', { ...nut, foodQuality: 'more_junk_than_healthy' }, 'nutrition', /junk/));

    const fit = { dayStatus: 'day_in_progress', stepsVsGoal: 'not_logged', workout: 'workout_logged', workoutTypes: ['running', 'yoga'], tier: 'in_progress', reason: 'workout_counted' };
    assert.ok(has('Your workout counted. Try a short walk after lunch.', fit, 'fitness', /do not suggest a walk/));
    assert.ok(has('Your workout counted and steps have not synced. Keep your phone with you.', fit, 'fitness', /name the activity/));
    assert.deepEqual(findLabelProblems({ title: 'Run and yoga done', description: 'Your run and yoga session count as a solid workout, and steps have not synced yet. Keep your phone with you so your next walk counts.' }, fit, 'fitness', {}), []);
    // sleep cards may still talk about tonight / tomorrow
    assert.ok(!has('Get to bed earlier tonight so tomorrow feels better.', { dayStatus: 'day_in_progress', lastNightVsGoal: 'below' }, 'sleep', /tomorrow/));
});

test('5 Dec: one samosa (some junk) must be named on the nutrition card; overall credits a logged workout; "log a walk" counts as walk advice', () => {
    const { findLabelProblems } = require('../services/insightTextRules');
    const has = (text, c, type, re) => findLabelProblems({ title: 'T', description: text }, c, type, {}).some((p) => re.test(p));
    const nut = { dayStatus: 'day_in_progress', meals: 'three_or_more', caloriesVsGoal: 'about_half', proteinVsGoal: 'on_track', foodQuality: 'mostly_healthy_some_junk', tier: 'in_progress', reason: 'none' };
    assert.ok(has('Your meals look balanced. Try dal at dinner.', nut, 'nutrition', /fried or junk/));
    assert.ok(!has('Your meals look balanced apart from the samosa. Try roasted chana instead of fried snacks.', nut, 'nutrition', /fried or junk/));
    const ov = { dayStatus: 'day_in_progress', workout: 'workout_logged', stepsVsGoal: 'not_logged', meals: 'two_meals', tier: 'in_progress' };
    assert.ok(has('Sleep was short and meals are light. Log your next meal.', ov, 'overall', /credit it/));
    assert.ok(has('Your workout is done. Log a walk this afternoon.', ov, 'overall', /do not suggest a walk/));
});

test('5 Dec: "fit a short walk in" counts as walk advice when steps did not sync after a workout', () => {
    const { findLabelProblems } = require('../services/insightTextRules');
    const c = { dayStatus: 'day_in_progress', workout: 'workout_logged', stepsVsGoal: 'not_logged', tier: 'in_progress' };
    assert.ok(findLabelProblems({ title: 'T', description: 'Your workout counted. Fit a short walk in after your meal.' }, c, 'overall', {}).some((p) => /do not suggest a walk/.test(p)));
});
