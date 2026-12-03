// Daily water goal from HealthProfile (2 Dec). The ONE place every screen gets
// it from: health score, insights, coach, dashboard, the goals API. Pure.
//
//   waterTargets(hp, { fluidRestrictedConditions }) -> {
//       goalMl,        // the user's own goal; else the recommendation; null when fluid-restricted with no own goal
//       source,        // 'user_goal' | 'default' | 'doctor_limit'
//       fluidRestricted, // a condition that usually comes with a doctor's fluid limit
//       notes: [{ code, english, hinglish }]
//   }
//
// Recommendation (EFSA adequate intake, the part from drinks ~80 %):
//   adult man 2000 ml, adult woman 1600 ml, 4-8 y 1200 ml, 9-13 y 1500 ml
//   (boys 1700), 14-17 like adults; + 250 ml moderately active, + 500 ml very
//   active. Unknown gender: 1800 ml.
// Fluid restriction: the same condition list the health score uses
// (HealthScoreConfig.fluidRestrictedConditions). Then the app never asks for
// more water and gives no number of its own: the doctor's limit applies.

const { ageFrom } = require('./profileFacts');

const DEFAULT_FLUID_RESTRICTED = (() => {
    try {
        return require('../../../models/HealthScoreConfig').schema.path('fluidRestrictedConditions').options.default;
    } catch {
        return ['kidney disease', 'chronic kidney disease', 'ckd', 'renal failure', 'dialysis', 'heart failure', 'congestive heart failure', 'chf', 'cirrhosis', 'liver failure', 'hyponatremia', 'siadh', 'nephrotic syndrome'];
    }
})();

// Activity names normalized the same way as the calorie target (goalTargets.activityOf).
const ACTIVITY_EXTRA = { moderately_active: 250, moderate: 250, very_active: 500, extremely_active: 500 };

function recommendedMl(hp, now) {
    const age = ageFrom(hp?.basic, now);
    const gender = hp?.basic?.gender;
    let base;
    if (typeof age === 'number' && age >= 4 && age <= 8) base = 1200;
    else if (typeof age === 'number' && age >= 9 && age <= 13) base = gender === 'male' ? 1700 : 1500;
    else base = gender === 'male' ? 2000 : gender === 'female' ? 1600 : 1800;
    const level = require('./goalTargets').activityOf(hp?.lifestyle?.activityLevel);
    return base + (ACTIVITY_EXTRA[level] || 0);
}

function conditionNames(hp) {
    return ((hp?.conditions && hp.conditions.items) || [])
        .filter((c) => c && c.name && c.status !== 'resolved')
        .map((c) => String(c.name).toLowerCase());
}

function waterTargets(hp, { fluidRestrictedConditions = DEFAULT_FLUID_RESTRICTED, now = new Date() } = {}) {
    const own = Number(hp?.goals?.waterMlPerDay);
    const hasOwn = Number.isFinite(own) && own > 0;
    const names = conditionNames(hp);
    const hit = names.find((n) => (fluidRestrictedConditions || []).some((f) => n.includes(String(f).toLowerCase())));
    const fluidRestricted = Boolean(hit);
    const notes = [];
    if (fluidRestricted) {
        notes.push({
            code: 'fluid_limit',
            english: 'With your condition, doctors often set a daily fluid limit. Follow the amount your doctor gave you, and ask them before drinking more.',
            hinglish: 'Aapki condition mein doctor aksar roz ke paani ki limit dete hain. Doctor ki batayi matra hi follow kijiye, aur zyada peene se pehle unse poochhiye.',
        });
    }
    let goalMl;
    let source;
    if (hasOwn) { goalMl = own; source = 'user_goal'; }
    else if (fluidRestricted) { goalMl = null; source = 'doctor_limit'; }
    else { goalMl = recommendedMl(hp, now); source = 'default'; }
    return { goalMl, source, fluidRestricted, notes };
}

module.exports = { waterTargets, DEFAULT_FLUID_RESTRICTED };
