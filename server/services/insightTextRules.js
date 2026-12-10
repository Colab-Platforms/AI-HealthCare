// Hard checks on LLM-written insight text. The prompt asks for all of this,
// but a prompt is a request, not a guarantee — live samples still slipped in
// "thirty minutes", "crushed", em dashes, and messages with no action at all.
// Anything that fails here is sent back to the model with the exact problems
// listed, and never saved if it keeps failing.

// Digits, percentages, number words. "one" is excluded on purpose: it is an
// everyday pronoun ("no one", "one more walk") far more often than a figure.
const NUMBER_PATTERN = /\d|%|\b(zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|half an hour|a dozen)\b/i;

// Phrases that read as generic AI coach-speak rather than a person.
const AI_PHRASES = [
  ['great sign', /\bgreat sign\b/i],
  ['momentum', /\bmomentum\b/i],
  ['crushed/crushing', /\bcrush(ed|ing)?\b/i],
  ['keep it up', /\bkeep it up\b|\bkeep up the\b/i],
  ['prioritize', /\bprioriti[sz]/i],
  ['consistency is key', /\bconsistency is key\b/i],
  ['journey', /\bjourney\b/i],
  ["it's important to", /\b(it's|it is) important to\b/i],
  ['remember to', /\bremember to\b/i],
  ["don't forget", /\bdon'?t forget\b/i],
  ['well done', /\bwell done\b/i],
  ['amazing', /\bamazing\b/i],
  ['em/en dash', /[—–]/],
  ['exclamation mark', /!/],
  ['the word today/yesterday', /\b(today|yesterday)\b/i],
];

// Said about a day that is already over, these are simply wrong.
const PRESENT_TENSE_WORDS = /\b(right now|now|yet|so far|this evening|later today)\b/i;

// A sentence counts as the action if it starts (after an optional "Tonight,"
// style lead-in) with one of these verbs.
const ACTION_VERBS = new Set([
  'try', 'aim', 'get', 'plan', 'add', 'give', 'keep', 'make', 'take', 'go', 'start',
  'head', 'swap', 'set', 'put', 'drink', 'eat', 'walk', 'wind', 'have', 'fit', 'sneak',
  'build', 'stick', 'choose', 'pick', 'focus', 'let', 'ease', 'spend', 'grab', 'pair',
  'log', 'stay', 'bring', 'turn', 'skip', 'move', 'stretch', 'sip', 'include', 'save',
  'carry', 'shift', 'protect', 'rest', 'treat', 'see', 'lean', 'top', 'dim', 'cut', 'hold',
  'wear', 'charge', 'sync', 'limit', 'avoid', 'leave', 'switch', 'repeat', 'reach', 'opt', 'line', 'use',
  'consider', 'enjoy', 'balance', 'fill',
]);
const LEAD_IN = /^(tonight|tomorrow|this evening|next time|for tomorrow|so|and|then|before bed|after dinner|in the morning)\b[\s,]*/i;

const sentences = (text) => String(text).split(/(?<=[.?])\s+/).map((s) => s.trim()).filter(Boolean);

// Clause-level, not just sentence starts: "With no heart-rate data captured,
// wear your sensor overnight" is a real action that a sentence-start check
// rejected three times in a row.
function hasActionSentence(description) {
  return sentences(description)
    .flatMap((s) => s.split(/[,;:]\s*/))
    .some((clause) => {
      const first = clause.trim().replace(LEAD_IN, '').split(/\s/)[0]?.toLowerCase().replace(/[^a-z]/g, '');
      return ACTION_VERBS.has(first);
    });
}

/**
 * Problems with a parsed {title, description, summary}, as short phrases the
 * model can act on. Empty array = good to save. `dayIsOver` bans present
 * tense ("now", "yet") for insights describing a finished day.
 */
function findTextProblems(parsed, { dayIsOver = true } = {}) {
  const all = [parsed.title, parsed.description, parsed.summary].filter(Boolean).join(' ');
  const problems = [];
  const numberHit = all.match(NUMBER_PATTERN);
  if (numberHit) problems.push(`contains a number ("${numberHit[0]}") — use words like "a little" or "a short walk"`);
  for (const [label, pattern] of AI_PHRASES) {
    if (pattern.test(all)) problems.push(`uses ${label}`);
  }
  if (dayIsOver) {
    const tenseHit = all.match(PRESENT_TENSE_WORDS);
    if (tenseHit) problems.push(`says "${tenseHit[0]}" about a day that is already over`);
  }
  if (!hasActionSentence(parsed.description || '')) {
    problems.push('has no action sentence — end with one that starts with a verb like Try, Aim, Get or Plan');
  }
  return problems;
}

// Mechanical slips are cheaper to fix in code than with another LLM call.
function autoFix(parsed) {
  const fix = (s) => String(s || '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/!+/g, '.')
    .replace(/\s+,/g, ',')
    .trim();
  return { title: fix(parsed.title).replace(/[.,]$/, ''), description: fix(parsed.description), summary: fix(parsed.summary) };
}

// ------------------------------------------------- agreement with the labels

const LOW_STEPS = new Set(['not_started', 'just_started', 'low']);
const STEPS_NEAR = new Set(['close_to_goal', 'goal_met']);
const MEALS_NOT_LOGGED_WORDS = /\b(meals?|food|nutrition)( and \w+)? (are|is|were|was|have|has)( still)? not (been )?(logged|recorded|tracked)\b|\bno meals?\b|\b(log|add) your first meal\b|\bnothing (logged|eaten)\b/i;
const EAT_MORE_WORDS = /\b(next|another|one more|your next) (meal|snack)\b|\b(add|have|eat|grab|log) (a |another |one more |your next )?(snack|meal|lunch|dinner|breakfast)\b|\beat (a bit |a little )?more\b/i;
const SLEEP_SHORT_WORDS =/\b(less|short|shorter|below|under|not quite|didn't quite|fell)\b[^.;]{0,25}\b(sleep|goal|target|night)\b|\b(sleep|night)\b[^.;]{0,25}\b(short|less|below|under)\b|\bless sleep\b/i;
const INTAKE_UNDER = new Set(['just_started', 'low', 'about_half']);
const intakeGood = (word) => new RegExp(`\\b(${word})\\b[^.,;]{0,25}\\b(on track|enough|met|hit|reached|right on)\\b|\\b(hit|met|reached) your (${word}) goal\\b`, 'i');
// "goals aren't logged" itself, not "halfway to your goal and water is not logged".
const GOALS_LOGGED_WORDS = /\bgoals?\s+(aren't|are not|isn't|is not|haven't been|have not been|has not been|were not|weren't)\s+(yet\s+)?(logged|tracked|recorded)\b|\blog (your|the) (\w+ )?goals?\b/i;
const SLEEP_LOW_WORDS = /\bsleep\b[^.,;]{0,20}\b(low|poor|bad)\b|\b(low|poor|bad) sleep\b/i;
// About the STEPS ("sleep was well short" is not about steps).
const STEPS_FAR_WORDS = /\b(steps?|walking|movement|activity)\b[^.,;]{0,25}\b(well short|far (from|off|below)|very low|low|short)\b|\b(well short|far (from|off|below)) (of )?(your )?step goal\b|\bbarely moved\b/i;
const STEPS_CLOSE_WORDS = /\b(close to|almost|nearly|near|just short of)( at| to| reached| hit)? (your |the )?(step |daily )?goal\b|\b(hit|reached|met) your step goal\b/i;
const WATER_GOOD_WORDS = /\b(water|hydration|drinking) (was|is|stayed|looks|looked) (on track|good|fine|enough)\b|\b(plenty of|enough) water\b|\bwell hydrated\b/i;
// Labels that mean "nothing to measure", and the pillars they may not be given an amount for.
const NOT_LOGGED = new Set(['not_logged', 'none_logged', 'not_enough_meals_logged']);
const NOT_LOGGED_AMOUNT = [
  [['calories', 'caloriesVsGoal'], 'calories?', 'calories'],
  [['protein', 'proteinVsGoal'], 'protein', 'protein'],
  [['water', 'waterVsGoal'], 'water|hydration', 'water'],
];
const AMOUNT = '(low|lower|high|higher|short|under|over|little|light|enough|plenty|less|more|too much)';
const amountSaid = (word) => new RegExp(`\\b(${word})\\b[^.,;]{0,30}\\b${AMOUNT}\\b|\\b${AMOUNT} (on |in )?(${word})\\b`, 'i');
// "Activity is going well" / "you moved well" next to a step ring far from
// its goal reads as a mistake, even when a workout lifted the activity score.
// Bare "well" is left out: "steps fell well short" is the honest version.
const ACTIVITY_PRAISE = /\b(activity|movement)( score)? (was|is|looked|looks|came in|stayed|went|is going|was going) (really |very )?(solid|strong|great|good|excellent|well)\b|\b(solid|strong|great|good|excellent) (activity|movement)\b|\b(moved|moving) (well|a lot)\b/i;
const SLEEP_PRAISE = /\bsleep (was|is|looked|looks|came in) (really |very )?(excellent|great|perfect|strong|solid)\b|\b(excellent|great|perfect|strong|solid) sleep\b|\bslept (great|perfectly)\b/i;
const MEALS_AS_LOW = /\b(meals?|food|eating)\b[^.,;]{0,25}\b(low|light|small|under|few)\b|\b(light|small|few|fewer) meals?\b|\bate (little|less|light)\b/i;
const NEGATIVE_WORDS = /\b(short|low|lower|missed|needs? attention|under|behind|fell|slipped|not logged|weren't logged|wasn't logged)\b/i;

// What the text must mention to have actually made the connection the data
// picked. Every pattern in a list has to match.
const LINK_TERMS = {
  alcohol_sleep: [/\b(drink|drinks|alcohol)\b/i, /\b(sleep|recover\w*)\b/i],
  sleep_recovery: [/\b(sleep|night)\b/i, /\brecover\w*/i],
  sleep_activity: [/\b(sleep|night)\b/i, /\b(mov\w*|activ\w*|steps?|energy|walk\w*)\b/i],
  recovery_push: [/\brecover\w*/i, /\b(push\w*|hard|activ\w*|workout|mov\w*|train\w*)\b/i],
  underfuel_active: [/\b(meals?|ate|eat\w*|food|fuel\w*)\b/i, /\b(activ\w*|mov\w*|workout|steps?)\b/i],
  underfuel_inactive: [/\b(meals?|ate|eat\w*|food|fuel\w*)\b/i, /\b(energy|activ\w*|mov\w*)\b/i],
  workout_protein: [/\b(workout|exercise|training)\b/i, /\bprotein\b/i],
  surplus_inactive: [/\b(meals?|ate|eat\w*|food)\b/i, /\b(mov\w*|activ\w*|walk\w*|steps?)\b/i],
  water_active: [/\b(water|drink\w*|sip\w*)\b/i, /\b(activ\w*|mov\w*|workout)\b/i],
  rested_inactive: [/\b(rest\w*|sleep|recover\w*)\b/i, /\b(mov\w*|walk\w*|activ\w*|steps?)\b/i],
};

const LINK_MEANING = {
  alcohol_sleep: 'drinks the evening before affecting sleep or recovery',
  sleep_recovery: 'short sleep holding back recovery',
  sleep_activity: 'short sleep leaving less energy to move',
  recovery_push: 'pushing hard while not recovered',
  underfuel_active: 'meals too light for how active they were',
  underfuel_inactive: 'light meals leaving less energy to move',
  workout_protein: 'a workout without enough protein to recover from it',
  surplus_inactive: 'eating more than the body used while moving little',
  water_active: 'not enough water for how active they were',
  rested_inactive: 'being well rested but not moving much',
};

// The single-pillar version of LINK_TERMS: the reason the data picked for
// one card (insightCategories.withTier).
const REASON_TERMS = {
  irregular_bedtime: [/\b(bedtime|bed time|same time|routine|different time\w*|irregular)\b/i],
  sleep_debt: [/\b(build\w*|piling|catch\w*|this week|missed sleep|sleep debt|adding up)\b/i],
  workout_counted: [/\b(workout|exercise|training)\b/i],
  short_sleep: [/\b(sleep|night)\b/i],
  workout_needs_protein: [/\bprotein\b/i, /\b(workout|exercise|training|run|yoga|gym|session)\b/i],
  underfuel_active: [/\b(meals?|ate|eat\w*|food|fuel\w*|snack)\b/i, /\b(activ\w*|mov\w*|workout|steps?)\b/i],
  hrv_below_usual: [/\b(strain|usual|stress\w*|hrv|heart rate variability)\b/i],
  rhr_above_usual: [/\bheart rate\b/i],
};

const REASON_MEANING = {
  irregular_bedtime: 'going to bed at a different time each night',
  sleep_debt: 'missed sleep building up over the week',
  workout_counted: 'the workout counted even though steps were low',
  short_sleep: "last night's short sleep",
  workout_needs_protein: 'a workout without enough protein to recover from it',
  underfuel_active: 'meals too light for how active they were',
  hrv_below_usual: 'the body showing more strain than usual',
  rhr_above_usual: 'resting heart rate higher than usual',
};

const POSITIVE_TITLE = /\b(great|good|solid|strong|excellent|perfect|well rested|on track|nailed|win)\b/i;

/**
 * Problems where the text disagrees with the labels it was written from —
 * the cases the model got wrong in production (praising activity on a
 * low-step day, calling a short night excellent) plus the overall link/tier.
 */
// 5 Dec (insight freshness test): rules for a card read while the day is going.
const LIVE_DAY = new Set(['day_in_progress', 'day_just_started']);
const ACTIVITY_WORDS = {
  running: /\b(run|runs|running|jog\w*)\b/i,
  walking: /\bwalk\w*\b/i,
  yoga: /\byoga\b/i,
  weightlifting: /\b(weights?|lifting|strength|gym)\b/i,
  cycling: /\b(cycl\w*|bike|biking|ride)\b/i,
  swimming: /\bswim\w*\b/i,
  hiit: /\b(hiit|interval\w*)\b/i,
};
const WALK_ADVICE = /\b(take|try|go for|add|aim for|fit|squeeze in|log)\b[^.]{0,25}\bwalk\b/i;
const WORKOUT_AS_CAUSE = /\bbecause\b[^.]{0,40}\bworkout\b|\bworkout needs\b|\bdue to (your )?workout\b/i;
const JUNK_WORDS = /\b(fried|junk|oily|processed|sweets?|sugary|samosas?|pakoras?|chips|fast food|namkeen|biscuits?)\b/i;

function liveDayProblems(all, categories, insightType) {
  const problems = [];
  if (LIVE_DAY.has(categories.dayStatus) && insightType !== 'sleep' && insightType !== 'recovery' && /\btomorrow\b/i.test(all)) {
    problems.push('the day is still going, so give an action for later today, never for tomorrow');
  }
  if (categories.reason === 'workout_needs_protein' && WORKOUT_AS_CAUSE.test(all)) {
    problems.push('protein is not low because of the workout; say the workout makes protein matter for recovery');
  }
  if (categories.workout === 'workout_logged' && categories.stepsVsGoal === 'not_logged' && WALK_ADVICE.test(all)) {
    problems.push('a workout was logged and steps have not synced, so do not suggest a walk; say the steps have not synced yet');
  }
  const kinds = (categories.workoutTypes || []).filter((t) => ACTIVITY_WORDS[t]);
  if (insightType === 'fitness' && kinds.length && !kinds.some((t) => ACTIVITY_WORDS[t].test(all))) {
    problems.push(`name the activity they did (${kinds.join(', ')}) in plain words, without minutes`);
  }
  if (insightType === 'nutrition' && ['mostly_healthy_some_junk', 'more_junk_than_healthy', 'mostly_junk'].includes(categories.foodQuality) && !JUNK_WORDS.test(all)) {
    problems.push('some of the food was fried or junk: name it in plain words (the samosa, fried food) and suggest a lighter swap');
  }
  if (insightType === 'overall' && categories.workout === 'workout_logged' && !/\b(workout|exercise|training|run|yoga|session)\b/i.test(all)) {
    problems.push('a workout was logged: credit it in a few words');
  }
  return problems;
}

function findLabelProblems(parsed, categories, insightType, { liveBeforeEvening = false, daytimeSleeper = false } = {}) {
  if (!categories) return [];
  const all = [parsed.title, parsed.description, parsed.summary].filter(Boolean).join(' ');
  const problems = [];
  // Night / rotating shift (HealthProfile.lifestyle.workShift): the main sleep
  // may be in the daytime, so "last night" / "tonight" can be wrong (2 Dec).
  // Fluid limit (kidney / heart failure / cirrhosis ...): no water advice at all (2 Dec).
  const waterLabel = categories.water ?? categories.waterVsGoal;
  if (waterLabel === 'doctor_limit' && /\b(drink|sip|hydrat\w*|more water|glass(es)? of water|water (intake|goal)|bottle)\b/i.test(all)) {
    problems.push('this person has a doctor\'s fluid limit: say nothing about drinking water, sipping or hydration');
  }
  if (daytimeSleeper && /\b(last night|tonight|this evening|at night)\b/i.test(all)) {
    problems.push('this person works night or rotating shifts: say "your last sleep" and "before your next sleep", never "last night", "tonight", "this evening" or "at night"');
  }

  // 1 Dec: the text must stay inside the band the numbers fall in.
  // Nothing logged has no amount ("calories and protein were low" with no meal logged).
  for (const [keys, word, name] of NOT_LOGGED_AMOUNT) {
    if (!keys.some((k) => NOT_LOGGED.has(categories[k]))) continue;
    if (amountSaid(word).test(all)) problems.push(`${name} was not logged, so never say it was low, high, short or enough; only that it was not logged`);
  }
  const steps = categories.stepsVsGoal;
  // A workout was logged (5 Dec): never "get moving" as if they had not moved.
  if (categories.workout === 'workout_logged' && /\b(get|start|getting|starting) moving\b|\bhaven'?t moved\b|\bnot (been )?active\b/i.test(all)) {
    problems.push('a workout was logged, so never tell them to get moving or say they have not been active; credit the workout');
  }
  if (STEPS_NEAR.has(steps) && STEPS_FAR_WORDS.test(all)) {
    problems.push('steps were close to or at the goal, so never call them low or well short');
  }
  if (LOW_STEPS.has(steps) && STEPS_CLOSE_WORDS.test(all)) {
    problems.push('steps were well short of the goal, so never say they were close to or near the goal');
  }
  // Calories / protein stay in their band too (1 Dec: same steps as water).
  for (const [key, word] of [['caloriesVsGoal', 'calories?'], ['calories', 'calories?'], ['proteinVsGoal', 'protein'], ['protein', 'protein']]) {
    const band = categories[key];
    if (INTAKE_UNDER.has(band) && intakeGood(word).test(all)) problems.push(`${word.replace('?', '')} is still well under the goal, so never call it on track, enough or met`);
    if (band === 'over_goal' && amountSaid(word).test(all) && /\b(low|under|short|little|less)\b/i.test(all)) problems.push(`${word.replace('?', '')} went over the goal, so never call it low or short`);
  }
  // Calories at, near or over the goal: never send them to eat more (1 Dec:
  // "after your next meal" with the day's calories already done).
  const kcal = categories.caloriesVsGoal ?? categories.calories;
  if (['close_to_goal', 'on_track', 'over_goal'].includes(kcal) && EAT_MORE_WORDS.test(all)) {
    // Protein still short (5 Dec): "water, a walk or sleep" contradicted the
    // protein reason the text must give, so every retry failed and the card
    // was deleted. A swap inside the same food is the honest advice.
    const proteinShort = INTAKE_UNDER.has(categories.proteinVsGoal ?? categories.protein);
    problems.push(proteinShort
      ? 'calories are already at or near the goal, so never suggest another meal, a snack or eating more; for the low protein suggest a swap in what they already eat (e.g. dal, chana or paneer in place of some rice or roti), without the words "next meal" or "snack"'
      : 'calories are already at or near the goal, so never suggest another meal, a snack or eating more; suggest water, a walk or sleep instead');
  }
  const water = categories.waterVsGoal ?? categories.water;
  if (['not_started', 'just_started', 'low'].includes(water) && WATER_GOOD_WORDS.test(all)) {
    problems.push('water was well short of the goal, so never call it on track or enough');
  }
  // A meal WAS logged: never "no meals / not logged / log your first meal" (staging 1 Dec).
  if (categories.meals && categories.meals !== 'none_logged' && MEALS_NOT_LOGGED_WORDS.test(all)) {
    problems.push('a meal was already logged, so never say meals were not logged or ask for the first meal; ask for the next meal instead');
  }
  // Something logged for a pillar labelled not logged is equally wrong the other way round.
  if (categories.meals === 'none_logged' && /\b(first|one) meal (logged|recorded)\b|\byou (logged|had|ate) (a |your )?(breakfast|lunch|dinner|meal)\b/i.test(all)) {
    problems.push('no meal was logged, so never say a meal was logged or eaten');
  }
  // Goals are set, not logged ("your calorie, protein and water goals aren't logged yet", staging 1 Dec).
  if (GOALS_LOGGED_WORDS.test(all)) {
    problems.push('goals are not logged, meals and water are: say what was not logged (meals, water), never that a goal was not logged');
  }
  // A night counted as within the goal (incl. a few minutes short with a good /
  // excellent score) is never called short or less (staging 1 Dec: score 99,
  // "you got slightly less sleep than your goal").
  const nightOk = (insightType === 'sleep' && ['within', 'above'].includes(categories.lastNightVsGoal))
    || (insightType === 'overall' && categories.sleepVsGoal === 'within');
  if (nightOk && SLEEP_SHORT_WORDS.test(all)) {
    problems.push('sleep was within the goal (its score is good), so never say it was short, less or below the goal');
  }
  // A night only slightly short of the goal is not "low" sleep.
  if ([categories.sleepShortBy, categories.shortBy].includes('slightly_short') && SLEEP_LOW_WORDS.test(all)) {
    problems.push('sleep was only slightly short of the goal, so never call it low or poor; say a little short');
  }
  // The live card is read during the day: "tonight" in the morning reads wrong.
  if (liveBeforeEvening && /\b(tonight|this evening)\b/i.test(all)) {
    problems.push('it is still early in the day: give an action for later in the day (after lunch, this afternoon), not for tonight');
  }

  if ((insightType === 'overall' || insightType === 'fitness') && LOW_STEPS.has(categories.stepsVsGoal)
    && ACTIVITY_PRAISE.test(all)) {
    problems.push('praises activity although steps were well short of the goal (a workout can be credited, but never call the activity good, strong or going well)');
  }
  // Nothing logged is not the same as eating little ("meals are still low").
  if (categories.meals === 'none_logged' && MEALS_AS_LOW.test(all)) {
    problems.push('no meals were logged, so say they were not logged, never that meals were low or light');
  }
  if (categories.tier === 'reward' && NEGATIVE_WORDS.test(all)) {
    problems.push('this is a reward day where it all came together, so nothing may be called short, low or missing');
  }
  const reasonTerms = REASON_TERMS[categories.reason];
  if (reasonTerms && !reasonTerms.every((re) => re.test(parsed.description || ''))) {
    problems.push(`must explain the reason the data shows: ${REASON_MEANING[categories.reason]}`);
  }
  problems.push(...liveDayProblems(all, categories, insightType));
  if (insightType === 'sleep' && categories.lastNightVsGoal === 'below') {
    if (POSITIVE_TITLE.test(parsed.title || '')) {
      problems.push('the title sounds positive although the night was short of the sleep goal');
    }
    if (categories.shortBy === 'well_short' && /\b(little|bit|slightly)\b/i.test(parsed.title || '')) {
      problems.push('the night was well short of the goal, so the title must not say "a little" or "a bit"');
    }
  }
  if (insightType !== 'overall') return problems;

  if (categories.sleepVsGoal === 'below' && SLEEP_PRAISE.test(all)) {
    problems.push('calls sleep excellent or great although it was short of the sleep goal');
  }
  if (categories.tier === 'incomplete_data' && !/\blog/i.test(parsed.description || '')) {
    problems.push('must ask them to log the pillars that were not logged');
  }
  const terms = LINK_TERMS[categories.link];
  if (terms && !terms.every((re) => re.test(parsed.description || ''))) {
    problems.push(`the first sentence must explain the connection the data shows: ${LINK_MEANING[categories.link]}`);
  }
  return problems;
}

// ----------------------------------------------------------- repeated text

// Share of `text`'s three-word phrases that also appear in `reference`.
// Phrases rather than single words: two honest messages about short sleep
// share plenty of words ("sleep", "recovery", "tonight") without either
// being a copy of the other.
const PHRASE_LENGTH = 3;
const phrases = (text) => {
  const words = String(text || '').toLowerCase().replace(/[^a-z' ]+/g, ' ').split(/\s+/).filter(Boolean);
  const set = new Set();
  for (let i = 0; i + PHRASE_LENGTH <= words.length; i++) set.add(words.slice(i, i + PHRASE_LENGTH).join(' '));
  return set;
};
function copiedShare(text, reference) {
  const own = phrases(text);
  if (own.size === 0) return 0;
  const ref = phrases(reference);
  let shared = 0;
  for (const p of own) if (ref.has(p)) shared++;
  return shared / own.size;
}

const MAX_COPIED_SHARE = 0.5;

/**
 * A description that copies the style example, or the user's message from
 * the day before, reads the same every day — the example is a guide to the
 * structure and simple words, not text to reuse.
 */
function findRepeatProblems(description, { example = null, previousMessage = null } = {}) {
  const problems = [];
  if (example && copiedShare(description, example) > MAX_COPIED_SHARE) {
    problems.push('copies the example sentences; keep the same structure and simple words but say it in your own words');
  }
  if (previousMessage && copiedShare(description, previousMessage) > MAX_COPIED_SHARE) {
    problems.push("repeats the previous day's message; say it differently");
  }
  return problems;
}

module.exports = {
  findTextProblems, findLabelProblems, findRepeatProblems, copiedShare, autoFix, hasActionSentence, NUMBER_PATTERN,
};
