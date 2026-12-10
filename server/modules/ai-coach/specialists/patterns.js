// "Meri neend kyun kharab hoti hai?" (8 Dec): the user's own habit -> sleep /
// recovery patterns (journal/patterns.js), or how much more logging is needed.
// Numbers only from the data; the wording is "tends to", never a cause.

const { result, noData } = require('./common');
const { describePattern } = require('../journal/patterns');

async function patternsSpecialist({ userId, now = new Date(), deps = {} }) {
    const getPatterns = deps.getPatterns || ((id, o) => require('../journal/journalService').getPatterns(id, o));
    const r = await getPatterns(userId, { now });
    if (!r?.patterns?.length) {
        return noData('patterns', ['habit_patterns'], r?.needMore
            ? `Not enough data for personal patterns yet: ${r?.nights || 0} nights with sleep or recovery in the last 60 days (about 20+ needed, with habits logged on the days before). Say so honestly and suggest logging sleep, meals and drinks daily.`
            : 'No clear habit pattern in their last 60 days: their sleep and recovery did not change in a consistent way with alcohol, late meals, workouts, smoking or stress. Say so; do not invent one.');
    }
    return result('patterns', {
        findings: [
            'Their own patterns, last 60 days (correlation, not proof: say "tends to", never "because"):',
            ...r.patterns.slice(0, 4).map((p) => describePattern(p, false)),
            'Close with ONE small, practical change based on the strongest pattern (e.g. no alcohol on work nights, dinner before 9 pm), framed as an experiment for a week.',
        ],
        data_used: ['habits', 'sleep', 'recovery'],
        confidence: 'moderate',
    });
}

module.exports = { patternsSpecialist };
