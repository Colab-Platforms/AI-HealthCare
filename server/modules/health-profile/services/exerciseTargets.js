// Weekly exercise targets from HealthProfile (2 Dec). The ONE place every
// screen gets cardio / strength / active minutes from: adherence, health score,
// activity analytics, the goal screen, the coach. Pure and synchronous.
//
//   exerciseTargets(hp) -> {
//       activeMinutesPerWeek, cardioMinutesPerWeek, strengthMinutesPerWeek, strengthMinutesPerDay,
//       stepsGoal, source: 'user_goal' | 'default', focus, ageBucket, note, professionNote, belowGuideline
//   } | null (no age on the profile: no target rather than a wrong one)
//
// Rules (docs/nutrition-exercise-healthprofile.md, section 2):
//   - default: published guidance by age + goal (exerciseGuidanceService);
//     focus "muscle" (gain + muscle, or recomp = maintain + muscle) -> the
//     strength-first split, so calories, protein and exercise say the same thing
//   - the user's own goals.weeklyActiveMinutes wins as the total; it is split
//     by focus: muscle 1/3 cardio, endurance 3/4 cardio, else the default ratio
//   - a total under the guideline is kept (the user's choice) with a note
//   - conditions never change minutes; they add safety notes elsewhere
//     (safetyConstraints.exercisePrecautions)

const { getExerciseGuidance } = require('../../../services/exerciseGuidanceService');
const { ageFrom } = require('./profileFacts');

const CARDIO_SHARE = { muscle: 1 / 3, endurance: 3 / 4 };

function focusOf(hp) {
    const f = hp?.goals?.fitnessFocus || [];
    if (f.includes('muscle') || hp?.targets?.goalType === 'muscle_gain') return 'muscle';
    if (f.includes('endurance')) return 'endurance';
    if (f.includes('flexibility')) return 'flexibility';
    return f.includes('general') ? 'general' : null;
}

function exerciseTargets(hp, now = new Date()) {
    const age = ageFrom(hp?.basic, now);
    if (!(typeof age === 'number' && age > 0)) return null;
    const focus = focusOf(hp);
    // Recomp (maintain + muscle) gets the muscle split too.
    const goalType = focus === 'muscle' ? 'muscle_gain' : (hp?.targets?.goalType || null);
    const g = getExerciseGuidance(age, goalType, hp?.lifestyle?.profession || null);
    const own = Number(hp?.goals?.weeklyActiveMinutes);
    const hasOwn = Number.isFinite(own) && own > 0;

    let cardio = g.cardioMinutesPerWeek;
    let strength = g.strengthMinutesPerWeek;
    if (hasOwn) {
        const share = CARDIO_SHARE[focus] ?? cardio / (cardio + strength);
        cardio = Math.round(own * share);
        strength = Math.round(own) - cardio;
    }
    const total = cardio + strength;
    const guideline = getExerciseGuidance(age, null).cardioMinutesPerWeek; // WHO aerobic minimum for the age group
    const belowGuideline = hasOwn && total < guideline;
    return {
        activeMinutesPerWeek: total,
        cardioMinutesPerWeek: cardio,
        strengthMinutesPerWeek: strength,
        strengthMinutesPerDay: Math.round((strength / 7) * 10) / 10,
        stepsGoal: g.stepsGoal,
        source: hasOwn ? 'user_goal' : 'default',
        focus,
        ageBucket: g.ageBucket,
        note: g.note || null,
        professionNote: g.professionNote || null,
        belowGuideline,
        guidelineNote: belowGuideline ? `Guidelines recommend at least ${guideline} active minutes a week for your age.` : null,
    };
}

module.exports = { exerciseTargets };
