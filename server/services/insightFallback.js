// A plain, always-true card written from the band labels alone (1 Dec). Used
// when the LLM's text fails the checks on every attempt, so a card is never
// missing and never wrong: it says only what the labels say, in the same
// rules as the LLM text (no numbers, no banned phrases, one action that starts
// with a verb, nothing about a pillar that was not logged beyond "not logged").
//
//   fallbackInsight(insightType, categories) -> { title, description, summary } | null

const STEPS = {
    not_started: 'Your steps have not started yet',
    just_started: 'Your steps are just getting going',
    low: 'Your steps are still on the low side',
    about_half: 'You are about halfway to your step goal',
    close_to_goal: 'You are close to your step goal',
    goal_met: 'You reached your step goal',
};
const WATER = {
    not_started: 'water is not logged yet',
    just_started: 'water has just started',
    low: 'water is still on the low side',
    about_half: 'water is about halfway to your goal',
    close_to_goal: 'water is close to your goal',
    goal_met: 'you reached your water goal',
    not_logged: 'water is not logged yet',
};
const INTAKE = {
    just_started: 'just getting started',
    low: 'still on the low side',
    about_half: 'about halfway to your goal',
    close_to_goal: 'close to your goal',
    on_track: 'right on track',
    over_goal: 'above your goal',
};
const MEALS = {
    none_logged: 'No meals are logged yet',
    one_meal: 'Your first meal is logged',
    two_meals: 'A couple of meals are logged so far',
    three_or_more: 'Your main meals are logged',
};
const RECOVERY = {
    excellent: 'Your body is well recovered',
    good: 'Your body is recovered and ready',
    fair: 'Your body is partly recovered',
    needs_attention: 'Your body has not fully recovered',
};

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const KCAL_NEAR = new Set(['close_to_goal', 'on_track', 'over_goal']);
// Activity ids -> plain words for the fitness card (5 Dec).
const ACTIVITY_NAME = { running: 'a run', walking: 'a walk', yoga: 'yoga', weightlifting: 'strength training', cycling: 'a ride', swimming: 'a swim', hiit: 'HIIT' };
// One plain sentence per reason, per card type (only where the card's text can carry it).
const REASON_LINE = {
    nutrition: {
        workout_needs_protein: 'After your workout, protein is still under your goal, and your muscles need it to recover.',
        underfuel_active: 'Your meals are still light for how active you have been.',
    },
};
const LOW = new Set(['not_started', 'just_started', 'low']);

function sleepLine(c) {
    const vs = c.lastNightVsGoal ?? c.sleepVsGoal;
    if (vs === 'within' || vs === 'above') return 'You met your sleep goal last night';
    if (vs === 'below') {
        const by = c.shortBy ?? c.sleepShortBy;
        if (by === 'well_short') return 'Sleep was well short of your goal last night';
        if (by === 'moderately_short') return 'Sleep was short of your goal last night';
        return 'Sleep was a little under your goal last night';
    }
    return null;
}

// One action, for the first thing that needs it.
function action(c, type) {
    const steps = c.stepsVsGoal;
    const water = c.waterVsGoal ?? c.water;
    const kcal = c.caloriesVsGoal ?? c.calories;
    const meals = c.meals;
    const live = c.dayStatus === 'day_in_progress' || c.dayStatus === 'day_just_started';
    const when = live ? 'later in the day' : 'tomorrow';
    if (type === 'sleep') {
        const vs = c.lastNightVsGoal;
        return vs === 'within' || vs === 'above'
            ? 'Keep the same bedtime tonight to repeat it.'
            : 'Try getting to bed a little earlier tonight.';
    }
    if (type === 'recovery') {
        return ['excellent', 'good'].includes(c.recoveryLevel)
            ? 'Keep your usual routine and steady bedtime.'
            : 'Keep activity light and aim for a steady bedtime.';
    }
    // Protein short after a workout (5 Dec): with calories already near the
    // goal the answer is a swap, never another meal.
    if (type === 'nutrition' && c.reason === 'workout_needs_protein') {
        return KCAL_NEAR.has(kcal) ? 'Swap some rice or roti for dal, chana or paneer.' : `Include dal, chana or paneer in what you eat ${when}.`;
    }
    if (type === 'fitness' && c.workout === 'workout_logged' && (steps === 'not_logged' || LOW.has(steps))) {
        return 'Keep your phone or watch with you so your next walk counts too.';
    }
    if ((type === 'overall' || type === 'fitness') && LOW.has(steps)) return `Try a short walk ${when}.`;
    if ((type === 'overall' || type === 'nutrition' || type === 'hydration') && (LOW.has(water) || water === 'not_logged')) {
        return `Keep a glass of water nearby and sip ${live ? 'through the day' : 'through the day tomorrow'}.`;
    }
    if ((type === 'overall' || type === 'nutrition') && meals === 'none_logged') return 'Log your first meal so the picture fills in.';
    if ((type === 'overall' || type === 'nutrition') && meals && !KCAL_NEAR.has(kcal) && kcal !== 'not_enough_meals_logged' && kcal !== 'not_logged') {
        return 'Add a balanced meal with some protein when you are hungry.';
    }
    if (type === 'fitness' && steps === 'goal_met') return live ? 'Keep the same easy pace for the rest of the day.' : 'Keep a similar walk in your day tomorrow.';
    return 'Keep the same steady routine for the rest of the day.';
}

// daytimeSleeper (night / rotating shift): "last night" / "tonight" become
// "your last sleep" / "before your next sleep" (2 Dec).
const SHIFT_WORDS = [
    [/Keep the same bedtime tonight to repeat it\./, 'Keep the same sleep time after your next shift to repeat it.'],
    [/Try getting to bed a little earlier tonight\./, 'Try to start your next sleep a little sooner after your shift.'],
    [/\blast night\b/g, 'in your last sleep'],
    [/\btonight\b/g, 'before your next sleep'],
    [/^A restful night$/, 'A restful sleep'],
];
function forShift(card) {
    const fix = (t) => SHIFT_WORDS.reduce((x, [re, to]) => x.replace(re, to), t);
    return { title: fix(card.title), description: fix(card.description), summary: fix(card.summary) };
}

function fallbackInsight(insightType, c, { daytimeSleeper = false } = {}) {
    const card = plainInsight(insightType, c);
    return card && daytimeSleeper ? forShift(card) : card;
}

function plainInsight(insightType, c) {
    if (!c) return null;
    let title;
    let first;
    switch (insightType) {
        case 'sleep': {
            first = sleepLine(c);
            if (!first) return null;
            title = ['within', 'above'].includes(c.lastNightVsGoal) ? 'A restful night' : 'Sleep under your goal';
            break;
        }
        case 'recovery':
            first = RECOVERY[c.recoveryLevel];
            if (!first) return null;
            title = 'How recovered you are';
            break;
        case 'fitness':
            if (c.workout === 'workout_logged') {
                // The workout first (5 Dec); steps only as a note.
                const steps = c.stepsVsGoal === 'not_logged' ? 'steps have not synced yet' : STEPS[c.stepsVsGoal] && STEPS[c.stepsVsGoal].replace(/^Your steps/, 'steps').replace(/^You /, 'you ');
                const names = (c.workoutTypes || []).map((t) => ACTIVITY_NAME[t]).filter(Boolean);
                const what = names.length ? ` (${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]})` : '';
                first = `Your workout${what} is logged${steps ? `, and ${steps}` : ''}`;
                title = 'Workout done';
                break;
            }
            first = STEPS[c.stepsVsGoal];
            if (!first) return null;
            title = c.stepsVsGoal === 'goal_met' ? 'Step goal reached' : 'Your steps so far';
            break;
        case 'hydration': {
            const w = WATER[c.waterVsGoal];
            if (!w) return null;
            first = cap(w);
            title = 'Your water so far';
            break;
        }
        case 'nutrition': {
            // Junk goes with the meals it describes, not after the water (5 Dec).
            const junk = ['more_junk_than_healthy', 'mostly_junk'].includes(c.foodQuality) ? 'a lot of it fried or junk'
                : c.foodQuality === 'mostly_healthy_some_junk' ? 'some of it fried or junk' : null;
            const parts = [MEALS[c.meals] ? `${MEALS[c.meals]}${junk ? ` (${junk})` : ''}` : null];
            if (INTAKE[c.caloriesVsGoal]) parts.push(`calories are ${INTAKE[c.caloriesVsGoal]}`);
            if (WATER[c.waterVsGoal]) parts.push(WATER[c.waterVsGoal]);
            const kept = parts.filter(Boolean);
            if (!kept.length) return null;
            first = `${kept[0]}${kept.length > 1 ? `, and ${kept.slice(1).join(' and ')}` : ''}`;
            title = 'Your meals so far';
            break;
        }
        case 'overall': {
            const parts = [sleepLine(c), c.workout === 'workout_logged' ? 'your workout is logged' : null, STEPS[c.stepsVsGoal] ? STEPS[c.stepsVsGoal].toLowerCase() : null, MEALS[c.meals] ? MEALS[c.meals].toLowerCase() : null]
                .filter(Boolean);
            if (!parts.length) return null;
            first = cap(parts.join(', '));
            title = 'Your day so far';
            break;
        }
        default:
            return null; // smoking / alcohol: no plain fallback, the card stays out
    }
    // The reason the data picked must be in the text (insightTextRules checks
    // it); without it this card failed too and the old one was deleted (5 Dec).
    const why = c.tier !== 'reward' && REASON_LINE[insightType]?.[c.reason];
    const description = `${first}.${why ? ` ${why}` : ''} ${action(c, insightType)}`;
    return { title, description, summary: title };
}

module.exports = { fallbackInsight };
