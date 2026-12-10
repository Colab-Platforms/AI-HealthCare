// Sleep targets from HealthProfile (2 Dec): the goal, the healthy range, the
// shift and the safety notes, in one place. The numbers come from
// utils/sleepGoal (getSleepGoal), so every existing reader keeps the same goal;
// this adds what the profile knows on top. Pure and synchronous.
//
//   sleepTargets(hp) -> {
//       goalHours, isCustom, healthyRange, targetRange,
//       usualHours,             // lifestyle.sleepHours: how long they sleep now (not a goal)
//       shift,                  // 'day' | 'night' | 'rotating' | 'other' | null
//       daytimeSleeper,         // night / rotating shift: main sleep may be in the day
//       notes: [{ code, english, hinglish }]
//   }

const { getSleepGoal } = require('../../../utils/sleepGoal');
const { ageFrom } = require('./profileFacts');

const APNEA = /apn(o)?ea|\bosa\b|snor|kharrat/i;
const INSOMNIA = /insomni|can'?t sleep|neend (nahi|na) aati|anidra/i;
const SLEEP_MEDS = /zolpidem|zopiclone|eszopiclone|alprazolam|clonazepam|lorazepam|diazepam|etizolam|nitrazepam|melatonin|ramelteon|trazodone|mirtazapine|sleeping pill|neend ki goli/i;

const listNames = (list, key = 'name') => ((list && list.items) || [])
    .filter((x) => x && x[key] && x.status !== 'resolved' && x.active !== false)
    .map((x) => String(x[key]));

function sleepTargets(hp, now = new Date()) {
    const p = hp || {};
    const age = ageFrom(p.basic, now);
    const goal = getSleepGoal({ profile: { age: age ?? null, lifestyle: { sleepGoalHours: p.goals?.sleepHoursPerNight } } });
    const shift = p.lifestyle?.workShift || null;
    const daytimeSleeper = shift === 'night' || shift === 'rotating';
    const conditions = [...listNames(p.conditions), ...listNames(p.mentalHealth)];
    const meds = listNames(p.medications);
    const notes = [];
    const apnea = conditions.find((c) => APNEA.test(c));
    if (apnea) notes.push({ code: 'sleep_apnea',
        english: 'You have sleep apnea: more hours alone may not fix tiredness. Use your CPAP or treatment every night and tell your doctor if loud snoring or daytime sleepiness continues.',
        hinglish: 'Aapko sleep apnea hai: sirf zyada ghante sone se thakaan nahi jaati. CPAP ya treatment roz raat use kijiye, aur tez kharrate ya din mein neend bani rahe to doctor ko bataiye.' });
    if (conditions.some((c) => INSOMNIA.test(c))) notes.push({ code: 'insomnia',
        english: 'With insomnia, a fixed wake-up time every day (even weekends) helps more than going to bed early.',
        hinglish: 'Insomnia mein roz ek hi time pe uthna (weekend pe bhi) jaldi sone se zyada madad karta hai.' });
    const med = meds.find((m) => SLEEP_MEDS.test(m));
    if (med) notes.push({ code: 'sleep_medicine',
        english: `You take ${med}: don't change the dose or stop it on your own, and avoid alcohol with it.`,
        hinglish: `Aap ${med} lete hain: dose khud se mat badaliye ya band mat kijiye, aur iske saath alcohol mat lijiye.` });
    if (daytimeSleeper) notes.push({ code: 'shift_sleep',
        english: 'On night or rotating shifts, aim for one main sleep block at the same time after each shift, in a dark, quiet room.',
        hinglish: 'Night ya rotating shift mein har shift ke baad ek hi time pe ek lambi neend lijiye, andhere aur shaant kamre mein.' });
    const usual = Number(p.lifestyle?.sleepHours);
    return {
        ...goal,
        usualHours: Number.isFinite(usual) && usual > 0 ? usual : null,
        shift,
        daytimeSleeper,
        notes,
    };
}

module.exports = { sleepTargets };
