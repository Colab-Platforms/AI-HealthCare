// Do / don't from the user's own home readings (HealthProfile.vitalFindings, 4 Dec).
// Pure and synchronous, built like labRules and hooked into the same guards:
//   foodRules.checkMeal          -> 'meal_vital_bp' / 'meal_vital_sugar'
//   exerciseRules.checkExercise  -> 'exercise_vital_bp' / 'exercise_vital_low_sugar'
//   supplementRules.checkSupplement -> 'sup_vital_bp'
//   diet plan / dietHealthFacts  -> condition labels + summary lines
//
// Never blocks; every text names the readings ("average 151/95 over 6 readings").
// A finding the profile already covers (hypertension / diabetes condition, or a
// high-sugar lab result) is skipped so the user never sees the same warning
// twice; "very high" BP always shows. Findings go stale at read time: BP / sugar
// readings older than 14 days, HbA1c older than 183 days, are not used even if
// the stored summary was not rebuilt (no new reading since).

const DAY = 86400000;
const FRESH_DAYS = 14;
const HBA1C_DAYS = 183;

const padded = (t) => ` ${String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
const findWord = (hay, list) => list.find((w) => hay.includes(padded(w)));
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

const W = {
    salty: ['achar', 'achaar', 'pickle', 'papad', 'namkeen', 'bhujia', 'chips', 'maggi', 'instant noodles', 'cup noodles', 'salami', 'sausage', 'bacon', 'ham', 'soy sauce', 'chaat masala', 'salted peanuts', 'salted', 'pizza', 'burger'],
    sweets: ['gulab jamun', 'jalebi', 'rasgulla', 'rasmalai', 'halwa', 'ladoo', 'laddu', 'barfi', 'mithai', 'kheer', 'cake', 'pastry', 'ice cream', 'chocolate', 'cold drink', 'soft drink', 'cola', 'soda', 'juice', 'sugar', 'cheeni', 'shakkar', 'gur', 'jaggery', 'milkshake'],
};
const BP_RAISING_SUP = /pre[\s-]?workout|caffeine|guarana|yohimbine|synephrine|bitter orange|fat burner|ephedra|licorice|liquorice|mulethi|yashtimadhu/i;

const fresh = (date, days, now) => Boolean(date) && now - new Date(date).getTime() <= days * DAY;

// vitalFindings -> Map(group -> fact). Groups: 'bp', 'sugar' (high), 'low_sugar'.
function vitalFacts(hp, now = new Date()) {
    const v = hp?.vitalFindings || {};
    const out = new Map();
    const t = now.getTime();
    if (v.bp?.status && ['high', 'very_high'].includes(v.bp.status) && fresh(v.bp.lastAt, FRESH_DAYS, t)) {
        out.set('bp', { status: v.bp.status, sys: v.bp.avgSystolic, dia: v.bp.avgDiastolic, readings: v.bp.readings });
    }
    const fs = v.fastingSugar?.status && fresh(v.fastingSugar.lastAt, FRESH_DAYS, t) ? v.fastingSugar : null;
    const a1c = v.hba1c?.status && fresh(v.hba1c.recordedAt, HBA1C_DAYS, t) ? v.hba1c : null;
    if (fs?.status === 'high' || a1c?.status === 'high') {
        out.set('sugar', { fasting: fs?.status === 'high' ? fs : null, hba1c: a1c?.status === 'high' ? a1c : null });
    }
    if (fs?.status === 'low') out.set('low_sugar', { fasting: fs });
    return out;
}

const bpHead = (f) => ({
    english: `Your home BP readings (last 14 days): average ${f.sys}/${f.dia} over ${f.readings} readings (${f.status === 'very_high' ? 'very high' : 'high'}).`,
    hinglish: `Aapki ghar ki BP readings (pichhle 14 din): average ${f.sys}/${f.dia}, ${f.readings} readings (${f.status === 'very_high' ? 'bahut high' : 'high'}).`,
});
function sugarHead(f) {
    const parts = [];
    if (f.fasting) parts.push(`fasting sugar average ${f.fasting.avg} mg/dL over ${f.fasting.readings} readings`);
    if (f.hba1c) parts.push(`HbA1c ${f.hba1c.value}%`);
    return { english: `Your logged readings: ${parts.join(', ')} (high).`, hinglish: `Aapki log ki hui readings: ${parts.join(', ')} (high).` };
}
const lowSugarHead = (f) => ({
    english: `Your fasting sugar has averaged ${f.fasting.avg} mg/dL (low) over ${f.fasting.readings} readings.`,
    hinglish: `Aapki fasting sugar ka average ${f.fasting.avg} mg/dL (low) raha hai, ${f.fasting.readings} readings mein.`,
});
const DOCTOR = {
    english: ' Please show these readings to a doctor.',
    hinglish: ' Ye readings doctor ko zaroor dikhaiye.',
};
const join = (head, body, tail = { english: '', hinglish: '' }) => ({
    english: `${head.english} ${body.english}${tail.english}`,
    hinglish: `${head.hinglish} ${body.hinglish}${tail.hinglish}`,
});

// Skipped when the profile already says it (the condition rules speak then).
const bpCovered = (facts, f) => f.status !== 'very_high' && facts.conditions?.has('hypertension');
const sugarCovered = (facts) => facts.conditions?.has('diabetes') || facts.labs?.has?.('sugar');

/** -> [{ code, level, text, detail }] for one meal (hay: padded dish text, meal: { sugar, sodium }, day: { sodium }). */
function vitalMealAlerts(hay, meal = {}, facts, day = null) {
    const v = facts?.vitals;
    if (!v || !v.size) return [];
    const out = [];
    const bp = v.get('bp');
    if (bp && !bpCovered(facts, bp)) {
        const daySodium = num(day?.sodium), mealSodium = num(meal.sodium);
        const what = findWord(hay, W.salty)
            || (daySodium >= 2300 ? `today's salt (about ${Math.round(daySodium / 50) * 50} mg sodium)` : null)
            || (mealSodium >= 1200 ? `this meal's salt (about ${Math.round(mealSodium / 50) * 50} mg sodium)` : null);
        if (what) {
            out.push({
                code: 'meal_vital_bp',
                level: bp.status === 'very_high' ? 'important' : 'caution',
                text: join(bpHead(bp), {
                    english: `${cap(what)} adds salt, which pushes BP up. Keep salt under 1 teaspoon (5 g) a day; skip pickle, papad and namkeen.`,
                    hinglish: `${cap(what)} se namak badhta hai, jo BP badhata hai. Din mein namak 1 chammach (5 g) se kam; achaar, papad, namkeen avoid kijiye.`,
                }, bp.status === 'very_high' ? DOCTOR : undefined),
                detail: { group: 'bp', what, status: bp.status },
            });
        }
    }
    const sugar = v.get('sugar');
    if (sugar && !sugarCovered(facts)) {
        const what = findWord(hay, W.sweets) || (num(meal.sugar) >= 25 ? 'a sugary meal' : null);
        if (what) {
            out.push({
                code: 'meal_vital_sugar',
                level: 'caution',
                text: join(sugarHead(sugar), {
                    english: `${cap(what)} raises blood sugar fast. Keep the portion small, pair it with protein, and walk 10-15 min after eating.`,
                    hinglish: `${cap(what)} sugar jaldi badhata hai. Thoda sa lijiye, protein ke saath, aur khaane ke baad 10-15 min walk kijiye.`,
                }),
                detail: { group: 'sugar', what },
            });
        }
    }
    return out;
}

/** -> alerts for one workout. a = exerciseRules.activityTraits(). */
function vitalExerciseAlerts(a, facts) {
    const v = facts?.vitals;
    if (!a || !v || !v.size) return [];
    const out = [];
    const bp = v.get('bp');
    if (bp?.status === 'very_high' && !a.gentle) {
        out.push({
            code: 'exercise_vital_bp',
            level: 'important',
            text: join(bpHead(bp), {
                english: 'At this level, skip workouts today except a slow walk, and see a doctor soon. Get urgent help for chest pain, severe headache, breathlessness or blurred vision.',
                hinglish: 'Itne BP mein aaj slow walk ke alawa workout mat kijiye, aur jaldi doctor ko dikhaiye. Seene mein dard, tez sar dard, saans phoolna ya dhundla dikhe to turant medical help lijiye.',
            }),
            detail: { group: 'bp', status: bp.status },
        });
    } else if (bp && !bpCovered(facts, bp) && (a.heavy || a.met >= 8)) {
        out.push({
            code: 'exercise_vital_bp',
            level: 'caution',
            text: join(bpHead(bp), {
                english: 'No breath-holding or very heavy lifts; keep it moderate and breathe out on the effort.',
                hinglish: 'Saans rok ke bhaari weight mat uthaiye; moderate rakhiye aur zor lagate waqt saans chhodiye.',
            }),
            detail: { group: 'bp', status: bp.status },
        });
    }
    const low = v.get('low_sugar');
    if (low && !a.gentle && (a.vigorous || a.long || a.met >= 6)) {
        out.push({
            code: 'exercise_vital_low_sugar',
            level: 'caution',
            text: join(lowSugarHead(low), {
                english: 'Eat a small snack before a long or hard workout and keep something sweet with you; stop if you feel shaky or sweaty.',
                hinglish: 'Lambe ya tez workout se pehle kuch halka kha lijiye aur saath mein kuch meetha rakhiye; kaanpna ya pasina aaye to ruk jaaiye.',
            }, DOCTOR),
            detail: { group: 'low_sugar' },
        });
    }
    return out;
}

/** -> alerts for one supplement (t = name + ingredients). */
function vitalSupplementAlerts(name, t, facts) {
    const bp = facts?.vitals?.get?.('bp');
    if (!bp || !BP_RAISING_SUP.test(t)) return [];
    // The profile's own stimulant rule already covers hypertension (unless very high).
    if (bpCovered(facts, bp)) return [];
    return [{
        code: 'sup_vital_bp',
        level: bp.status === 'very_high' ? 'important' : 'caution',
        text: join(bpHead(bp), {
            english: `${name} can raise BP further (stimulants / licorice). Better avoided; ask your doctor first.`,
            hinglish: `${name} BP aur badha sakta hai (stimulants / mulethi). Avoid karna behtar hai; pehle doctor se poochiye.`,
        }),
        detail: { group: 'bp', status: bp.status },
    }];
}

// Diet plan / prompt lines and condition labels, from the same facts.
function vitalSummaryLines(vitals) {
    const out = [];
    const bp = vitals?.get?.('bp');
    if (bp) out.push(`Home BP average ${bp.sys}/${bp.dia} over ${bp.readings} readings (${bp.status.replace('_', ' ')}) -> low salt (under 5 g a day), no pickle / papad / namkeen, DASH-style meals`);
    const s = vitals?.get?.('sugar');
    if (s) out.push(`${s.fasting ? `Fasting sugar average ${s.fasting.avg} mg/dL` : ''}${s.fasting && s.hba1c ? ', ' : ''}${s.hba1c ? `HbA1c ${s.hba1c.value}%` : ''} (high, logged readings) -> limit sweets, maida, sugary drinks; walk after meals`);
    const low = vitals?.get?.('low_sugar');
    if (low) out.push(`Fasting sugar average ${low.fasting.avg} mg/dL (low) -> regular meals, do not skip breakfast`);
    return out;
}
const LABEL = { bp: 'High blood pressure (home readings)', sugar: 'High blood sugar (logged readings)', low_sugar: 'Low fasting sugar (logged readings)' };
function vitalConditionLabels(vitals) {
    return [...(vitals || new Map()).keys()].map((g) => LABEL[g]).filter(Boolean);
}

module.exports = { vitalFacts, vitalMealAlerts, vitalExerciseAlerts, vitalSupplementAlerts, vitalSummaryLines, vitalConditionLabels, FRESH_DAYS };
