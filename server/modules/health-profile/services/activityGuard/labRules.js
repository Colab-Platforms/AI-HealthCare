// Do / don't from the user's own lab results (3 Dec). Pure and synchronous.
//
// Input is HealthProfile.labFindings (out-of-range markers of the user's OWN
// reports, rebuilt by services/labFindings.js), so a report finding works even
// when the profile has no matching condition ("HbA1c high, no diabetes listed").
// Hooked into the existing guards, not a new system:
//   foodRules.foodFacts(hp).labs   -> checkMeal adds 'meal_lab' alerts
//   exerciseRules.exerciseFacts(hp).labs -> checkExercise adds 'exercise_lab' alerts
//   supplementRules.supplementFacts(hp).labs -> checkSupplement / checkStack add 'sup_lab' alerts
//
// Never blocks; every text names the report value and date. A marker that is
// worse than in the previous report raises the level and says "see a doctor";
// a report older than 6 months says "based on an old report, retest".
// A rule already covered by a profile condition (diabetes, gout, kidney) is
// skipped here so the user never sees the same warning twice.

const DAY = 86400000;
const STALE_DAYS = 183;

// Marker groups. dir: the out-of-range side that the rules act on.
const GROUPS = [
    { id: 'cholesterol', dir: 'high', re: /^(ldl|total cholesterol|non[- ]?hdl)/i },
    { id: 'triglycerides', dir: 'high', re: /triglycer/i },
    { id: 'sugar', dir: 'high', re: /hba1c|glycated|blood sugar|glucose/i },
    { id: 'uric_acid', dir: 'high', re: /uric acid/i },
    { id: 'kidney', dir: 'high', re: /^creatinine$|^(blood )?urea$|^bun$/i },
    { id: 'kidney', dir: 'low', re: /egfr/i },
    { id: 'potassium', dir: 'any', re: /potassium/i },
    { id: 'liver', dir: 'high', re: /sgpt|sgot|\(alt\)|\(ast\)|^alt$|^ast$|ggt|gamma/i },
    { id: 'hemoglobin', dir: 'low', re: /^h(a)?emoglobin$/i },
    { id: 'ck', dir: 'high', re: /^cpk$|creatine kinase/i },
    { id: 'vitamin_d', dir: 'low', re: /vitamin d/i },
    { id: 'b12', dir: 'low', re: /b12/i },
    { id: 'thyroid', dir: 'any', re: /^tsh$|^(free )?t3$|^(free )?t4$/i },
];

const LEVEL = { worsening: 'important' };

// labFindings -> Map(groupId -> finding). The first match per group wins
// (findings are sorted by key), worsening rows first so the stronger one shows.
function labFacts(hp, now = new Date()) {
    const items = hp?.labFindings?.items || [];
    const out = new Map();
    const ordered = [...items].sort((a, b) => (a.trend === 'worsening' ? -1 : 0) - (b.trend === 'worsening' ? -1 : 0));
    for (const f of ordered) {
        const g = GROUPS.find((x) => x.re.test(String(f.key || '')) && (x.dir === 'any' || x.dir === f.status));
        if (!g || out.has(g.id)) continue;
        const date = f.reportDate ? new Date(f.reportDate) : null;
        out.set(g.id, {
            key: String(f.key || ''),
            name: f.name || f.key,
            value: f.value,
            unit: f.unit || '',
            status: f.status,
            trend: f.trend || 'new',
            reportDate: date,
            stale: date ? (now - date) / DAY > STALE_DAYS : false,
        });
    }
    return out;
}

// ── food ────────────────────────────────────────────────────────────────────
const W = {
    fried: ['pakora', 'pakoda', 'bhajiya', 'samosa', 'kachori', 'bhatura', 'puri', 'poori', 'fries', 'french fries', 'fried', 'chips', 'vada', 'namkeen', 'mathri', 'tikki'],
    satFat: ['ghee', 'butter', 'makhan', 'malai', 'cream', 'vanaspati', 'dalda', 'mutton', 'lamb', 'beef', 'pork', 'cheese', 'paneer butter', 'butter chicken'],
    sweets: ['gulab jamun', 'jalebi', 'rasgulla', 'rasmalai', 'halwa', 'ladoo', 'laddu', 'barfi', 'mithai', 'kheer', 'cake', 'pastry', 'ice cream', 'chocolate', 'cold drink', 'soft drink', 'cola', 'soda', 'juice', 'sugar', 'cheeni', 'shakkar', 'gur', 'jaggery', 'milkshake'],
    purine: ['mutton', 'lamb', 'goat', 'beef', 'pork', 'liver', 'kaleji', 'kidney', 'brain', 'bheja', 'prawn', 'prawns', 'shrimp', 'crab', 'lobster', 'sardine', 'anchovy'],
    alcohol: ['beer', 'wine', 'whisky', 'whiskey', 'vodka', 'rum', 'gin', 'alcohol', 'daru', 'sharab', 'cocktail', 'brandy', 'toddy', 'tequila'],
    sugaryDrink: ['cold drink', 'soft drink', 'cola', 'soda', 'packaged juice', 'juice'],
    potassium: ['banana', 'kela', 'coconut water', 'nariyal pani', 'nariyal paani', 'orange juice', 'mosambi juice', 'avocado', 'dates', 'khajoor'],
};
const padded = (t) => ` ${String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
const findWord = (hay, list) => list.find((w) => hay.includes(padded(w)));
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// rule(hay, meal, conditions) -> what (truthy) | null
const FOOD_RULES = {
    cholesterol: (hay, meal) => findWord(hay, W.fried) || findWord(hay, W.satFat) || (num(meal.fat) >= 25 ? 'a high-fat meal' : null),
    triglycerides: (hay, meal) => findWord(hay, W.sweets) || findWord(hay, W.alcohol) || findWord(hay, W.fried) || (num(meal.sugar) >= 25 ? 'a sugary meal' : null),
    sugar: (hay, meal, C) => (C.has('diabetes') ? null : findWord(hay, W.sweets) || (num(meal.sugar) >= 25 ? 'a sugary meal' : null)),
    uric_acid: (hay, meal, C) => (C.has('gout') ? null : findWord(hay, W.purine) || findWord(hay, W.alcohol) || findWord(hay, W.sugaryDrink)),
    kidney: (hay, meal, C) => (C.has('kidney') ? null : (num(meal.protein) >= 40 ? `about ${Math.round(num(meal.protein))} g protein` : null)),
    potassium: (hay, meal, C, f) => (f.status === 'high' ? findWord(hay, W.potassium) : null),
    liver: (hay) => findWord(hay, W.alcohol) || findWord(hay, W.fried),
};

const FOOD_TEXT = {
    cholesterol: (what) => ({
        english: `${cap(what)} raises cholesterol. Choose roasted / steamed, less ghee and butter.`,
        hinglish: `${cap(what)} cholesterol badhata hai. Roasted / steamed lijiye, ghee aur butter kam.`,
    }),
    triglycerides: (what) => ({
        english: `${cap(what)} pushes triglycerides up. Keep sweets, alcohol and fried food occasional.`,
        hinglish: `${cap(what)} triglycerides badhata hai. Meetha, alcohol aur tala hua kabhi-kabhi hi.`,
    }),
    sugar: (what) => ({
        english: `${cap(what)} raises blood sugar fast. Keep the portion small, pair it with protein, and walk 10-15 min after eating.`,
        hinglish: `${cap(what)} sugar jaldi badhata hai. Thoda sa lijiye, protein ke saath, aur khaane ke baad 10-15 min walk kijiye.`,
    }),
    uric_acid: (what) => ({
        english: `${cap(what)} can raise uric acid further. Keep it occasional and drink plenty of water.`,
        hinglish: `${cap(what)} uric acid aur badha sakta hai. Kabhi-kabhi hi lijiye aur paani khoob pijiye.`,
    }),
    kidney: (what) => ({
        english: `This meal has ${what}. With a high kidney marker, avoid very high-protein meals until your doctor says otherwise.`,
        hinglish: `Is meal mein ${what} hai. Kidney marker high hai, to doctor ki salah tak bahut zyada protein waale meal avoid kijiye.`,
    }),
    potassium: (what) => ({
        english: `${cap(what)} is high in potassium. With high potassium, keep it small or skip it.`,
        hinglish: `${cap(what)} mein potassium zyada hai. Potassium already high hai, to kam lijiye ya skip kijiye.`,
    }),
    liver: (what) => ({
        english: `${cap(what)} puts extra load on the liver. Best avoided while your liver test is high.`,
        hinglish: `${cap(what)} liver pe extra load daalta hai. Liver test high hai, to avoid karna behtar hai.`,
    }),
};

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const when = (d) => (d ? `${MONTH[d.getUTCMonth()]} ${d.getUTCFullYear()}` : 'your last');
const fmt = (v) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100));

// "Your Nov 2026 report: Uric Acid 8.5 mg/dL (high)." + rule text + trend / old-report note.
function withLab(f, base) {
    const head = {
        english: `Your ${when(f.reportDate)} report: ${f.name} ${fmt(f.value)}${f.unit ? ` ${f.unit}` : ''} (${f.status}).`,
        hinglish: `Aapki ${when(f.reportDate)} report: ${f.name} ${fmt(f.value)}${f.unit ? ` ${f.unit}` : ''} (${f.status}).`,
    };
    const tail = { english: '', hinglish: '' };
    if (f.trend === 'worsening') {
        tail.english = ' It is worse than in your previous report; please see a doctor.';
        tail.hinglish = ' Ye pichhli report se bigda hai; doctor se zaroor miliye.';
    } else if (f.trend === 'improving') {
        tail.english = ' It is better than last time; keep going.';
        tail.hinglish = ' Pichhli baar se behtar hai; aise hi continue kijiye.';
    }
    if (f.stale) {
        tail.english += ' This is from an old report; a fresh test will tell where you are now.';
        tail.hinglish += ' Ye purani report hai; naya test karwa lijiye.';
    }
    return {
        english: `${head.english} ${base.english}${tail.english}`,
        hinglish: `${head.hinglish} ${base.hinglish}${tail.hinglish}`,
    };
}

/**
 * Lab alerts for one meal. hay: padded dish names + ingredients (foodRules'
 * analyzeDish().hay joined); meal: { sugar, fat, protein }; facts: foodFacts().
 * -> [{ code: 'meal_lab', level, text: { english, hinglish }, detail }]
 */
function labMealAlerts(hay, meal, facts) {
    const labs = facts?.labs;
    if (!labs || !labs.size) return [];
    const out = [];
    for (const [group, f] of labs) {
        const rule = FOOD_RULES[group];
        if (!rule) continue;
        let what;
        try { what = rule(hay, meal || {}, facts.conditions || new Set(), f); } catch { what = null; }
        if (!what) continue;
        out.push({
            code: 'meal_lab',
            level: LEVEL[f.trend] || 'caution',
            text: withLab(f, FOOD_TEXT[group](what)),
            detail: { group, marker: f.name, what, trend: f.trend, stale: f.stale },
        });
    }
    return out;
}

// ── exercise ────────────────────────────────────────────────────────────────
// a = exerciseRules.activityTraits(): { label, vigorous, heavy, long, gentle, met }
// rule(a, f) -> true when this workout is the risky kind for this marker.
const hard = (a) => !a.gentle && (a.vigorous || a.met >= 6);
const EXERCISE_RULES = {
    hemoglobin: { when: (a) => hard(a) || (a.long && a.met >= 5),
        text: (a) => ({
            english: `Less oxygen reaches your muscles, so ${a.label.toLowerCase()} can bring breathlessness, dizziness or fatigue fast. Keep the intensity low (walk, yoga); stop if you feel dizzy.`,
            hinglish: `Muscles tak oxygen kam pahunchti hai, to ${a.label.toLowerCase()} mein saans phoolna, chakkar ya thakaan jaldi aa sakti hai. Intensity kam rakhiye (walk, yoga); chakkar aaye to ruk jaaiye.`,
        }) },
    ck: { when: (a) => a.heavy || hard(a),
        text: () => ({
            english: 'High CK means your muscles are already strained; more hard training can hurt the kidneys. Rest 2-3 days from heavy workouts and drink plenty of water.',
            hinglish: 'CK high matlab muscles pehle se strained hain; aur zor dene se kidney pe asar pad sakta hai. 2-3 din heavy workout se aaram lijiye aur paani khoob pijiye.',
        }) },
    potassium: { when: (a) => hard(a),
        text: () => ({
            english: 'Potassium out of range can upset the heart rhythm during hard exercise. Ask your doctor before heavy workouts; stop if your heart races or flutters.',
            hinglish: 'Potassium normal na ho to tez exercise mein dil ki dhadkan bigad sakti hai. Heavy workout se pehle doctor se poochh lijiye; dhadkan tez ya ajeeb lage to ruk jaaiye.',
        }) },
    thyroid: { when: (a, f) => /^tsh$/i.test(f.key) && f.status === 'low' && hard(a),
        text: () => ({
            english: 'A low TSH (overactive thyroid) already keeps the heart fast. Keep workouts light; stop if your heart pounds or you feel shaky.',
            hinglish: 'TSH low (thyroid tez) mein dil pehle se tez chalta hai. Halki exercise kijiye; dil zor se dhadke ya kaanpne lagein to ruk jaaiye.',
        }) },
};

/** Lab alerts for one workout. -> [{ code: 'exercise_lab', level, text, detail }] */
function labExerciseAlerts(a, facts) {
    const labs = facts?.labs;
    if (!a || !labs || !labs.size) return [];
    const out = [];
    for (const [group, f] of labs) {
        const rule = EXERCISE_RULES[group];
        let hit = false;
        try { hit = Boolean(rule && rule.when(a, f)); } catch { hit = false; }
        if (!hit) continue;
        out.push({
            code: 'exercise_lab',
            level: LEVEL[f.trend] || 'caution',
            text: withLab(f, rule.text(a, f)),
            detail: { group, marker: f.name, trend: f.trend, stale: f.stale },
        });
    }
    return out;
}

// ── supplements ─────────────────────────────────────────────────────────────
// t = supplement name + ingredients; facts = supplementRules.supplementFacts().
// A rule the profile already covers (kidney / liver condition, potassium
// medicine, thyroid tablet) is skipped: supplementRules says it already.
const SUP = {
    kidneyLoad: /creatine|protein powder|whey|casein|mass gainer|magnesium|potassium|vitamins*ds*(60|50)[s,]*000|high[s-]?dose vitamin d/i,
    potassium: /potassium/i,
    liver: /niacin|vitamins*b3|green tea extract|kava|high[s-]?dose vitamin a|garcinia|giloy|guduchi|tinospora|ashwagandha|herbal|ayurvedic|anabolic|testosterone booster/i,
    creatine: /creatine/i,
    biotin: /biotin|hair skin nail|b[s-]?complex|multivitamin|multi[s-]?vitamin/i,
    niacin: /niacin|vitamins*b3/i,
    calcium: /calcium/i,
};
const SUP_RULES = {
    kidney: { when: (t, f) => SUP.kidneyLoad.test(t) && !f.conditions.has('kidney'),
        text: (n) => ({
            english: `With a high kidney marker, ${n} can add load on the kidneys. Ask your doctor before taking it.`,
            hinglish: `Kidney marker high hai, to ${n} kidney pe load badha sakta hai. Lene se pehle doctor se poochiye.`,
        }) },
    potassium: { when: (t, f, lab) => lab.status === 'high' && SUP.potassium.test(t) && !f.med.potassiumRaising && !f.conditions.has('kidney'),
        text: (n) => ({
            english: `Your potassium is already high; ${n} can push it higher (heart rhythm risk). Don't take it unless your doctor prescribed it.`,
            hinglish: `Potassium already high hai; ${n} use aur badha sakta hai (dil ki dhadkan pe risk). Doctor ke kehne pe hi lijiye.`,
        }) },
    liver: { when: (t, f) => SUP.liver.test(t) && !f.liver,
        text: (n) => ({
            english: `Your liver test is high, and ${n} is processed by the liver (some herbal products like giloy have harmed livers). Ask your doctor first.`,
            hinglish: `Liver test high hai, aur ${n} liver se process hota hai (giloy jaise kuch herbal products se liver ko nuksan hua hai). Pehle doctor se poochiye.`,
        }) },
    ck: { when: (t) => SUP.creatine.test(t),
        text: (n) => ({
            english: `With a high CK, pause ${n} until your muscles recover and a repeat test is normal.`,
            hinglish: `CK high hai, to muscles recover hone aur repeat test normal aane tak ${n} rok dijiye.`,
        }) },
    thyroid: { when: (t, f) => SUP.biotin.test(t) && !f.med.thyroid,
        text: (n) => ({
            english: `${n} may contain biotin, which can make thyroid test results falsely wrong. Stop it 2-3 days before your next thyroid test.`,
            hinglish: `${n} mein biotin ho sakta hai, jo thyroid test ka result galat dikha sakta hai. Agle thyroid test se 2-3 din pehle band kijiye.`,
        }) },
    uric_acid: { when: (t) => SUP.niacin.test(t),
        text: (n) => ({
            english: `${n} (niacin) can raise uric acid further. Ask your doctor before taking it.`,
            hinglish: `${n} (niacin) uric acid aur badha sakta hai. Lene se pehle doctor se poochiye.`,
        }) },
    hemoglobin: { when: (t) => SUP.calcium.test(t),
        text: (n) => ({
            english: `Your hemoglobin is low, and ${n} blocks iron absorption. Take it at least 2 hours apart from iron tablets or iron-rich meals.`,
            hinglish: `Hemoglobin low hai, aur ${n} iron ka absorption rokta hai. Iron tablet ya iron waale khaane se kam se kam 2 ghante alag lijiye.`,
        }) },
};

/** Lab alerts for one supplement. -> [{ code: 'sup_lab_<group>', level, text, detail }] */
function labSupplementAlerts(name, t, facts) {
    const labs = facts?.labs;
    if (!labs || !labs.size) return [];
    const out = [];
    for (const [group, f] of labs) {
        const rule = SUP_RULES[group];
        let hit = false;
        try { hit = Boolean(rule && rule.when(t, facts, f)); } catch { hit = false; }
        if (!hit) continue;
        out.push({
            code: `sup_lab_${group}`,
            level: LEVEL[f.trend] || 'caution',
            text: withLab(f, rule.text(name)),
            detail: { group, marker: f.name, trend: f.trend, stale: f.stale },
        });
    }
    return out;
}

// ── AI coach / diet plan ─────────────────────────────────────────────────────
// Plain lines for an LLM prompt and condition labels for the diet plan, from
// the same findings, so the coach and the plan never contradict the guards.
const TREND_TEXT = { worsening: 'worse than the previous report', improving: 'better than the previous report', same: 'about the same as before', new: 'first time out of range' };
const DO_DONT = {
    cholesterol: 'limit fried food, ghee, butter, red meat',
    triglycerides: 'limit sweets, sugary drinks, alcohol, fried food',
    sugar: 'limit sweets, maida, sugary drinks; walk after meals',
    uric_acid: 'limit red meat, organ meat, seafood, alcohol, sugary drinks; drink water',
    kidney: 'no very high-protein meals, no creatine / protein powder without a doctor',
    potassium: 'potassium out of range: no potassium supplements; no hard workouts without a doctor',
    liver: 'no alcohol, no herbal / high-dose supplements without a doctor',
    hemoglobin: 'iron-rich food (greens, dal, jaggery, meat if non-veg); keep workouts light',
    ck: 'rest from heavy workouts, drink water, no creatine',
    vitamin_d: 'morning sun, vitamin D foods; supplement only as a doctor advises',
    b12: 'B12 foods (milk, curd, eggs, meat); supplement as a doctor advises',
    thyroid: 'stop biotin 2-3 days before a thyroid test; follow the doctor',
};
const LABEL = {
    cholesterol: 'High cholesterol', triglycerides: 'High triglycerides', sugar: 'High blood sugar',
    uric_acid: 'High uric acid', kidney: 'Kidney marker out of range', potassium: 'Potassium out of range',
    liver: 'Raised liver enzymes', hemoglobin: 'Low hemoglobin', ck: 'High CK (muscle strain)',
    vitamin_d: 'Low vitamin D', b12: 'Low vitamin B12', thyroid: 'Thyroid test out of range',
};

/** One line per marker group: "LDL Cholesterol 180 mg/dL high (Nov 2026, worse than the previous report) -> limit fried food ..." */
function labSummaryLines(labs) {
    const out = [];
    for (const [group, f] of labs || []) {
        const note = [when(f.reportDate), TREND_TEXT[f.trend], f.stale && 'old report, retest advised'].filter(Boolean).join(', ');
        out.push(`${f.name} ${fmt(f.value)}${f.unit ? ` ${f.unit}` : ''} ${f.status} (${note})${DO_DONT[group] ? ` -> ${DO_DONT[group]}` : ''}`);
    }
    return out;
}

/** Diet plan condition labels ("High blood sugar (lab report)"): the plan's own condition rules pick them up. */
function labConditionLabels(labs) {
    return [...(labs || new Map()).keys()].map((g) => `${LABEL[g]} (lab report)`).filter((l) => !l.startsWith('undefined'));
}

// Fried / sweet dish by name (5 Dec): insights count it as junk when the meal
// has no AI health score (most chat / search / manual logs).
const isJunkFoodName = (name) => Boolean(findWord(padded(name), W.fried) || findWord(padded(name), W.sweets));

module.exports = { isJunkFoodName, labFacts, labMealAlerts, labExerciseAlerts, labSupplementAlerts, labSummaryLines, labConditionLabels, withLab, GROUPS, STALE_DAYS };
