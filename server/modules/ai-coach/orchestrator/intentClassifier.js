// Intent classifier + profile-fact extractor: ONE Haiku 5.5 call per message
// (one call, not two, keeps the first token fast).
//
// - Greetings / thanks skip the model entirely (fast path).
// - Structured output (JSON schema) so the result is always parseable.
// - If the model is slow, errors or refuses, keyword routing takes over: the
//   coach answers with less precision instead of failing.

const { MODELS, EFFORT, MAX_TOKENS, TIMEOUTS, CLASSIFIER_THINKING } = require('../config');

const SPECIALISTS = ['recovery', 'sleep', 'nutrition', 'fitness', 'medical_lab', 'progress'];
const TOPICS = ['recovery', 'sleep', 'nutrition', 'supplements', 'fitness', 'medical_lab', 'stress', 'general'];
const INTENTS = ['greeting', 'thanks', 'small_talk', 'health_coaching', 'data_question', 'medical_question', 'profile_update', 'off_topic', 'other'];
const TIMEFRAMES = ['today', 'yesterday', 'week', 'month', 'unspecified'];
const LANGUAGES = ['english', 'hinglish', 'hindi', 'other'];
// How to answer (25 Nov, "talk like a human, data only when asked"):
//   chat      casual / emotional / vague, no question about their data -> no numbers at all
//   specific  asks about particular numbers -> only those (askedMetrics)
//   coaching  asks what to do / for a plan or advice -> the data that decision needs
const REPLY_MODES = ['chat', 'specific', 'coaching'];
const METRICS = ['steps', 'activity', 'workouts', 'sleep', 'recovery', 'heart', 'calories', 'protein', 'food', 'water', 'weight', 'sugar', 'bp', 'reports', 'goals', 'smoking', 'alcohol'];
// Things the user says they did, to be logged in the app (after a yes).
const LOG_KINDS = ['water', 'sleep', 'smoke', 'alcohol'];
// Workouts and readings the user reports in chat (7 Dec), saved through the app's own code.
const HEALTH_LOG_KINDS = ['exercise', 'bp', 'sugar', 'hba1c', 'weight'];
const ACTIVITY_IDS = [...require('../../../config/activityCatalog').ACTIVITY_CATALOG.map((a) => a.id), 'unknown'];
const INTENSITIES = ['low', 'medium', 'high', 'unknown'];
const READING_UNITS = ['mg/dl', 'mmol/l', '%', 'kg', 'lb', 'none'];
const SUGAR_CONTEXTS = ['fasting', 'after_meal', 'random', 'unknown'];
// Day journal (8 Dec): what no other log holds, for personal patterns.
const JOURNAL_STRESS = ['low', 'medium', 'high', 'unknown'];
const YES_NO_UNKNOWN = ['yes', 'no', 'unknown'];
const JOURNAL_DAY = ['today', 'yesterday'];
const NO_JOURNAL = { stress: 'unknown', caffeineLate: 'unknown', screenLate: 'unknown', day: 'today' };
const LOG_UNITS = ['glass', 'ml', 'litre', 'bottle', 'hours', 'minutes', 'count', 'none'];
const DRINK_SIZES = ['small', 'medium', 'large', 'unknown'];
const LOG_WHEN = ['today', 'last_night', 'yesterday'];
const FACT_TARGETS = [
    'allergies', 'medications', 'conditions', 'surgeries', 'familyHistory', 'disabilities', 'intolerances', 'mentalHealth', 'fitness.limitations',
    'diet.preference', 'diet.likes', 'diet.dislikes', 'basic.age', 'body.heightCm', 'body.weightKg',
    'lifestyle.smoking', 'lifestyle.alcohol', 'lifestyle.sleepHours', 'lifestyle.stressLevel', 'goals.sleepHoursPerNight',
];

const SCHEMA = {
    type: 'object',
    additionalProperties: false,
    required: ['intent', 'replyMode', 'askedMetrics', 'topics', 'specialists', 'timeframe', 'lookbackDays', 'symptoms', 'symptomUpdates', 'redFlag', 'distress', 'language', 'recommendsFoodOrSupplement', 'facts', 'mealLog', 'activityLogs', 'healthLogs', 'journal'],
    properties: {
        intent: { type: 'string', enum: INTENTS },
        replyMode: { type: 'string', enum: REPLY_MODES },
        askedMetrics: { type: 'array', items: { type: 'string', enum: METRICS } },
        activityLogs: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['kind', 'amount', 'unit', 'drinkType', 'drinkSize', 'when'],
                properties: {
                    kind: { type: 'string', enum: LOG_KINDS },
                    amount: { type: 'number' },
                    unit: { type: 'string', enum: LOG_UNITS },
                    drinkType: { type: 'string' },
                    drinkSize: { type: 'string', enum: DRINK_SIZES },
                    when: { type: 'string', enum: LOG_WHEN },
                },
            },
        },
        journal: {
            type: 'object',
            additionalProperties: false,
            required: ['stress', 'caffeineLate', 'screenLate', 'day'],
            properties: {
                stress: { type: 'string', enum: JOURNAL_STRESS },
                caffeineLate: { type: 'string', enum: YES_NO_UNKNOWN },
                screenLate: { type: 'string', enum: YES_NO_UNKNOWN },
                day: { type: 'string', enum: JOURNAL_DAY },
            },
        },
        healthLogs: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['kind', 'activity', 'minutes', 'intensity', 'systolic', 'diastolic', 'value', 'unit', 'sugarContext'],
                properties: {
                    kind: { type: 'string', enum: HEALTH_LOG_KINDS },
                    activity: { type: 'string', enum: ACTIVITY_IDS },
                    minutes: { type: 'number' },
                    intensity: { type: 'string', enum: INTENSITIES },
                    systolic: { type: 'number' },
                    diastolic: { type: 'number' },
                    value: { type: 'number' },
                    unit: { type: 'string', enum: READING_UNITS },
                    sugarContext: { type: 'string', enum: SUGAR_CONTEXTS },
                },
            },
        },
        topics: { type: 'array', items: { type: 'string', enum: TOPICS } },
        specialists: { type: 'array', items: { type: 'string', enum: SPECIALISTS } },
        timeframe: { type: 'string', enum: TIMEFRAMES },
        lookbackDays: { type: 'integer' },
        symptoms: { type: 'array', items: { type: 'string' } },
        symptomUpdates: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['name', 'status'],
                properties: {
                    name: { type: 'string' },
                    status: { type: 'string', enum: ['better', 'same', 'worse', 'resolved'] },
                },
            },
        },
        redFlag: { type: 'boolean' },
        distress: { type: 'boolean' },
        language: { type: 'string', enum: LANGUAGES },
        recommendsFoodOrSupplement: { type: 'boolean' },
        mealLog: {
            type: 'object',
            additionalProperties: false,
            required: ['isLogging', 'mealType', 'description', 'statedCalories', 'statedProtein', 'statedCarbs', 'statedFats'],
            properties: {
                isLogging: { type: 'boolean' },
                mealType: { type: 'string', enum: ['breakfast', 'lunch', 'dinner', 'snack', 'unknown'] },
                description: { type: 'string' },
                statedCalories: { type: 'number' },
                statedProtein: { type: 'number' },
                statedCarbs: { type: 'number' },
                statedFats: { type: 'number' },
            },
        },
        facts: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['target', 'value', 'none', 'statedAs', 'aboutSelf'],
                properties: {
                    target: { type: 'string', enum: FACT_TARGETS },
                    value: { type: 'string' },
                    none: { type: 'boolean' },
                    statedAs: { type: 'string', enum: ['answer', 'volunteered', 'question', 'hypothetical'] },
                    aboutSelf: { type: 'boolean' },
                },
            },
        },
    },
};

// Static, so it caches across every user and request.
const SYSTEM = `You route messages for a health coaching app (users in India; English, Hindi or Hinglish). Return JSON only, matching the schema.

Fields:
- replyMode: how the coach should answer, like a good friend would.
  - "chat": casual or emotional talk, venting, a vague feeling, small talk, with NO question about their numbers or what to do ("kuch sahi nahi lag raha", "bore ho raha hoon", "aaj mood off hai", "bas aise hi", "thak gaya yaar"). The coach talks, it doesn't report data.
  - "specific": asks about particular numbers of their own ("aaj kitne steps hue", "how did I sleep", "mera weight kitna hai") -> askedMetrics says which.
  - "coaching": asks what to do, for advice, a plan or a decision ("gym jaun?", "dinner mein kya khaun", "how can I sleep better", "plan my day").
- askedMetrics: for "specific" (and for "coaching" when they name one), exactly which of their numbers they asked about, nothing more. Empty for "chat".
- activityLogs: things the user says THEY did that the app tracks, to log for them: water drunk, sleep last night, cigarettes smoked, alcoholic drinks. Only when the amount is stated or clearly one ("ek beer" = 1). kind water: amount + unit glass / ml / litre / bottle. kind sleep: amount + unit hours / minutes, when last_night unless they say otherwise. kind smoke: amount = cigarettes, unit count. kind alcohol: amount = number of drinks, unit count; drinkType = one of beer, light_beer, craft_beer, cider, wine, champagne, fortified_wine, vodka, whisky, rum, gin, tequila, liqueur, sake, soju, hard_seltzer, cocktail, other; drinkSize small / medium / large if said ("peg" = small, "pint" = medium), else unknown. If they did it but gave no amount ("maine paani piya"), amount -1. Not for plans, questions or wishes ("paani peena chahiye"). Empty otherwise.
- intent: greeting | thanks | small_talk | health_coaching (advice about their own health, body, habits, workouts, food) | data_question (asks for their own numbers: "how did I sleep") | medical_question (about a disease, medicine, test or symptom) | profile_update (only tells a fact about themselves) | off_topic (nothing to do with health, body, fitness, food, sleep, mood, medical reports or the take.health app: coding, homework, politics, news, trivia, celebrities, writing essays, other apps; general health knowledge like "what is cholesterol" is NOT off_topic; a message mixing both is NOT off_topic) | other.
- topics: every topic the message touches. "supplements" for vitamins, protein powder, any supplement. "general" if none fits.
- specialists: which data the answer needs. recovery = readiness, HRV, resting heart rate, tiredness, soreness; sleep = sleep amount or quality; nutrition = food, calories, water, diet; fitness = workouts, steps, activity, gym; medical_lab = lab reports and test values; progress = am I improving / hitting my goals / week-over-week comparison. Empty for greetings and general knowledge questions that don't depend on the user's data.
- timeframe: the period the user means. "unspecified" if none.
- lookbackDays: how many days back the question needs data for, if it asks about a longer period ("last 6 months" = 180, "since June", "this year", "compared to 3 months ago" = 90). 0 if it is about today / recent days or not about the past.
- symptoms: NEW symptoms the user says THEY have now, short English words ("fatigue", "headache", "stomach burning"). Not ones already on record (below) and not ones they say are gone. Empty otherwise.
- symptomUpdates: when the user says how a symptom ON RECORD (listed below) is now: name exactly as listed, status better / same / worse / resolved ("theek ho gaya", "gone", "no more pain" = resolved; "thoda kam" = better; "abhi bhi" = same). Only resolved if they clearly say it's gone. Empty otherwise.
- redFlag: true only for possible emergencies: chest pain, trouble breathing, fainting, stroke signs, seizure, heavy bleeding, severe allergic reaction, very high or low blood sugar, thoughts of suicide or self-harm.
- distress: true if the user sounds very upset, hopeless or panicked.
- language: the language of the user's message. Hinglish = Hindi written in Latin letters, often mixed with English.
- recommendsFoodOrSupplement: true if a good answer would recommend specific foods, meals, a diet plan or supplements.
- journal: how THEIR day went, only if they say it about today or yesterday: stress (low / medium / high: "aaj bahut stress tha" = high, "chill din tha" = low, "theek tha" = medium; also when they answer the coach's "how was stress today?"), caffeineLate (tea / coffee / energy drink after about 5 pm: yes / no), screenLate (phone / screen in bed or late at night: yes / no), day (today unless they say yesterday / kal raat). Anything not said: unknown. Not for questions or plans.
- healthLogs: a workout the user says THEY did, or a reading THEY took, to log for them (not plans, questions or old numbers they ask about). kind exercise: activity = the closest id from the list ("gym gaya" = gym_strength, "run kiya" = running, "walk" = walking), "unknown" if they did not say which; minutes = duration they said (1 hour = 60), else -1; intensity only if they said it (light = low, hard / tough = high), else unknown. kind bp: systolic and diastolic as said ("140 by 90"), a missing one -1. kind sugar: value + unit (mg/dl unless they said mmol), sugarContext fasting / after_meal / random only if they said it ("khali pet" = fasting, "khane ke baad" = after_meal), else unknown. kind hba1c: value, unit %. kind weight: value + unit kg or lb. Unused fields: numbers -1, activity unknown, intensity unknown, unit none, sugarContext unknown. If the previous assistant message asked for a missing detail of such a log and this message answers it, return the whole log again with the detail filled in. Empty otherwise.
- mealLog: (water and alcoholic drinks are NOT meals: they go in activityLogs; a milk / juice / lassi / chai is a meal) isLogging = true when the user tells you what they ATE or DRANK (past or just now: "maine 2 roti dal khayi", "had oats for breakfast", "lunch was 500 kcal with 30 g protein"), not when asking what to eat. mealType as they said it, else "unknown". description = the food and quantities in short English ("2 roti, 1 bowl dal"). stated* = numbers the user SAID for the whole meal (kcal, grams), else -1. Never estimate them yourself. When isLogging is false: mealType "unknown", description "", all stated* -1.
- facts: lasting facts about the user's own health in THIS message that belong in their profile (allergies, medicines, conditions, surgeries, family history, food intolerances (lactose, gluten: not allergies), mental health conditions the user says they have (anxiety, depression), physical disabilities (lasting: amputation, paralysis, polio, wheelchair user, low vision, hearing loss) vs injuries/limitations (pain or an injury that may heal), diet type, age, height, weight, smoking, alcohol, usual sleep hours (lifestyle.sleepHours: how long they sleep now, "I sleep 6 hours"), sleep goal (goals.sleepHoursPerNight: only when they ask to set or change their sleep goal / target, "make my sleep goal 7 hours"), stress level), and lasting food likes / dislikes (diet.likes / diet.dislikes, one food or taste per fact in short English: "spicy pasand nahi" -> diet.dislikes "spicy food", "mujhe paneer bahut pasand hai" -> diet.likes "paneer"; only a lasting taste, never "aaj mann nahi hai"). Not today's symptoms, not moods, not one-off meals.
  - target: where it goes. value: the fact in short English ("Peanut", "Metformin 500mg", "Type 2 Diabetes", "knee pain", "vegetarian", "32", "170", "68.5", "current", "6", "high"). Units: age in years, height in cm, weight in kg (convert if given otherwise).
  - none: true if the user says they have none ("no allergies", "koi dawai nahi") - then value is "".
  - Only a specific value counts ("knee pain", "Metformin", "Peanut"). If the user only says yes / that they have one without saying what ("haan", "yes I have an injury", "ek dawai leta hoon"), return NO fact for it. Never write "unspecified", "unknown" or "yes" as a value.
  - statedAs: "answer" if it answers the coach's pending question (given below), "volunteered" if told unprompted, "question" if they are asking ("do I have diabetes?"), "hypothetical" if not a real fact ("what if I had...").
  - aboutSelf: false if the fact is about someone else ("my mother has diabetes" is familyHistory with aboutSelf true, since it describes the user's family history; "my friend is diabetic" is aboutSelf false).`;

// ── fast path ───────────────────────────────────────────────────────────────

// A plain greeting, optionally with "bhai / bro / ji ..." and "kaise ho / how are you" (no model call).
const GREETING_RE = /^\s*(hi+|hello+|hey+|hii+|namaste|namaskar|good (morning|afternoon|evening|night)|gm|yo)(\s+(bhai|bhaiya|bro|yaar|ji|coach|there|buddy))?([\s,!.]+(kaise ho|kaisa hai|kaisi hai|kya haal( hai)?|how are you|how r u|what'?s up|sup))?[\s!.,?]*$/i;
const THANKS_RE = /^\s*(thanks?|thank you|thx|ty|shukriya|dhanyavaad|dhanyawad|ok(ay)?|got it|cool|great|nice)( (so much|a lot|bro|bhai))?[\s!.,🙏👍]*$/i;

function fastPath(message) {
    if (GREETING_RE.test(message)) return base({ intent: 'greeting', source: 'fast_path' });
    if (THANKS_RE.test(message)) return base({ intent: 'thanks', source: 'fast_path' });
    return null;
}

function base(over = {}) {
    return {
        intent: 'other', replyMode: 'coaching', askedMetrics: [], activityLogs: [], healthLogs: [], journal: { ...NO_JOURNAL },
        topics: [], specialists: [], timeframe: 'unspecified', lookbackDays: 0, symptoms: [], symptomUpdates: [],
        redFlag: false, distress: false, language: 'english', recommendsFoodOrSupplement: false, facts: [], mealLog: { ...NO_MEAL },
        source: 'model', ...over,
    };
}

// ── keyword fallback (model unavailable) ────────────────────────────────────

const KEYWORDS = {
    recovery: /\b(tired|fatigue|exhausted|sore|soreness|recovery|hrv|resting heart|thakan|thaka|thaki|energy)\b/i,
    sleep: /\b(sleep|slept|insomnia|nap|neend|soya|soyi|so nahi)\b/i,
    nutrition: /\b(eat|ate|food|meal|diet|calorie|protein|carb|breakfast|lunch|dinner|snack|water|khana|khaana|nashta)\b/i,
    fitness: /\b(gym|workout|exercise|run|running|walk|steps|cardio|weights|yoga|training|kasrat)\b/i,
    medical_lab: /\b(report|lab|test|blood test|hba1c|cholesterol|vitamin d|b12|thyroid|tsh|lipid|cbc)\b/i,
};
const SUPPLEMENT_RE = /\b(supplement|vitamin|protein powder|whey|creatine|multivitamin|omega)\b/i;
const { detectLanguage } = require('./language');

function keywordFallback(message, reason) {
    const specialists = SPECIALISTS.filter((s) => KEYWORDS[s]?.test(message));
    const topics = [...specialists];
    if (SUPPLEMENT_RE.test(message)) topics.push('supplements');
    return base({
        intent: specialists.length ? 'health_coaching' : 'other',
        topics: topics.length ? topics : ['general'],
        specialists,
        // 'neutral' ("ok", "72") is resolved to the conversation's language by the graph.
        language: ((l) => (l === 'neutral' ? 'english' : l))(detectLanguage(message)),
        source: 'fallback',
        fallbackReason: reason,
    });
}

// ── model call ──────────────────────────────────────────────────────────────

const NO_MEAL = { isLogging: false, mealType: 'unknown', description: '', statedCalories: -1, statedProtein: -1, statedCarbs: -1, statedFats: -1 };

// Stated numbers: finite and in a sane range, else -1 ("not said").
function sanitizeMealLog(m) {
    if (!m || m.isLogging !== true || typeof m.description !== 'string' || !m.description.trim()) return { ...NO_MEAL };
    const n = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : -1);
    return {
        isLogging: true,
        mealType: ['breakfast', 'lunch', 'dinner', 'snack'].includes(m.mealType) ? m.mealType : 'unknown',
        description: m.description.trim().slice(0, 500),
        statedCalories: n(m.statedCalories, 5000),
        statedProtein: n(m.statedProtein, 400),
        statedCarbs: n(m.statedCarbs, 800),
        statedFats: n(m.statedFats, 400),
    };
}

// Amounts must be finite and plausible; anything else is "not said" (-1).
const LOG_MAX = { water: 10000, sleep: 1440, smoke: 100, alcohol: 30 };
function sanitizeActivityLogs(logs) {
    if (!Array.isArray(logs)) return [];
    return logs.filter((l) => l && LOG_KINDS.includes(l.kind)).slice(0, 6).map((l) => {
        const amount = typeof l.amount === 'number' && Number.isFinite(l.amount) && l.amount > 0 && l.amount <= LOG_MAX[l.kind] ? l.amount : -1;
        return {
            kind: l.kind,
            amount,
            unit: LOG_UNITS.includes(l.unit) ? l.unit : 'none',
            drinkType: typeof l.drinkType === 'string' ? l.drinkType.trim().toLowerCase().slice(0, 30) : '',
            drinkSize: DRINK_SIZES.includes(l.drinkSize) ? l.drinkSize : 'unknown',
            when: LOG_WHEN.includes(l.when) ? l.when : (l.kind === 'sleep' ? 'last_night' : 'today'),
        };
    });
}

// Numbers must be finite and positive, else "not said" (-1); value ranges are
// checked later by the same check the app's screens use (utils/vitalReading).
const pos = (v, max) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : -1);
function sanitizeHealthLogs(logs) {
    if (!Array.isArray(logs)) return [];
    return logs.filter((l) => l && HEALTH_LOG_KINDS.includes(l.kind)).slice(0, 4).map((l) => ({
        kind: l.kind,
        activity: ACTIVITY_IDS.includes(l.activity) ? l.activity : 'unknown',
        minutes: pos(l.minutes, 1440),
        intensity: INTENSITIES.includes(l.intensity) ? l.intensity : 'unknown',
        systolic: pos(l.systolic, 10000),
        diastolic: pos(l.diastolic, 10000),
        value: pos(l.value, 10000),
        unit: READING_UNITS.includes(l.unit) ? l.unit : 'none',
        sugarContext: SUGAR_CONTEXTS.includes(l.sugarContext) ? l.sugarContext : 'unknown',
    }));
}

function sanitizeJournal(j) {
    if (!j || typeof j !== 'object') return { ...NO_JOURNAL };
    return {
        stress: JOURNAL_STRESS.includes(j.stress) ? j.stress : 'unknown',
        caffeineLate: YES_NO_UNKNOWN.includes(j.caffeineLate) ? j.caffeineLate : 'unknown',
        screenLate: YES_NO_UNKNOWN.includes(j.screenLate) ? j.screenLate : 'unknown',
        day: JOURNAL_DAY.includes(j.day) ? j.day : 'today',
    };
}

function sanitize(raw) {
    const pick = (arr, allowed) => (Array.isArray(arr) ? [...new Set(arr.filter((x) => allowed.includes(x)))] : []);
    return base({
        intent: INTENTS.includes(raw.intent) ? raw.intent : 'other',
        replyMode: REPLY_MODES.includes(raw.replyMode) ? raw.replyMode : 'coaching',
        askedMetrics: pick(raw.askedMetrics, METRICS),
        activityLogs: sanitizeActivityLogs(raw.activityLogs),
        healthLogs: sanitizeHealthLogs(raw.healthLogs),
        journal: sanitizeJournal(raw.journal),
        topics: pick(raw.topics, TOPICS),
        specialists: pick(raw.specialists, SPECIALISTS),
        timeframe: TIMEFRAMES.includes(raw.timeframe) ? raw.timeframe : 'unspecified',
        lookbackDays: Number.isInteger(raw.lookbackDays) ? Math.min(365, Math.max(0, raw.lookbackDays)) : 0,
        symptoms: Array.isArray(raw.symptoms) ? raw.symptoms.filter((s) => typeof s === 'string' && s.trim()).slice(0, 10) : [],
        symptomUpdates: Array.isArray(raw.symptomUpdates)
            ? raw.symptomUpdates.filter((u) => u && typeof u.name === 'string' && ['better', 'same', 'worse', 'resolved'].includes(u.status)).slice(0, 10)
            : [],
        redFlag: raw.redFlag === true,
        distress: raw.distress === true,
        language: LANGUAGES.includes(raw.language) ? raw.language : 'english',
        recommendsFoodOrSupplement: raw.recommendsFoodOrSupplement === true,
        mealLog: sanitizeMealLog(raw.mealLog),
        facts: Array.isArray(raw.facts)
            ? raw.facts.filter((f) => f && FACT_TARGETS.includes(f.target) && typeof f.value === 'string').slice(0, 10)
            : [],
    });
}

/**
 * @param message         the user's message
 * @param history         recent [{ role, content }] (oldest first)
 * @param pendingQuestion { field, question } the coach asked last turn, or null
 * @param client          Anthropic client (injected)
 * @param onUsage         (usage, model) => void, for UsageLog
 */
async function classify({ message, history = [], pendingQuestion = null, activeSymptoms = [], client, onUsage }) {
    const fast = fastPath(message);
    if (fast && !pendingQuestion) return fast;

    // Last 2 turns only: enough to resolve "and tomorrow?" without paying for the whole chat.
    const recent = history.slice(-4).map((m) => `${m.role === 'user' ? 'User' : 'Coach'}: ${String(m.content).slice(0, 400)}`).join('\n');
    const prompt = [
        recent ? `Recent conversation:\n${recent}` : null,
        pendingQuestion ? `The coach's pending question (answers to it have statedAs "answer"): ${pendingQuestion.question} [field: ${pendingQuestion.field}]` : null,
        activeSymptoms.length ? `Symptoms on record (not yet resolved): ${activeSymptoms.join('; ')}` : null,
        `Message to classify:\n${message}`,
    ].filter(Boolean).join('\n\n');

    try {
        const response = await client.messages.create({
            model: MODELS.classifier,
            max_tokens: MAX_TOKENS.classifier,
            // Routing is a lookup task: no thinking needed, and thinking is the
            // slow part of a small call. Haiku 5.5 accepts "disabled" at low effort.
            thinking: CLASSIFIER_THINKING,
            output_config: { effort: EFFORT.classifier, format: { type: 'json_schema', schema: SCHEMA } },
            system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
            messages: [{ role: 'user', content: prompt }],
        }, { timeout: TIMEOUTS.classifier, maxRetries: 0 });

        if (onUsage) onUsage(response.usage, MODELS.classifier);
        if (response.stop_reason === 'refusal' || response.stop_reason === 'max_tokens') {
            return keywordFallback(message, response.stop_reason);
        }
        const text = response.content.find((b) => b.type === 'text')?.text;
        return sanitize(JSON.parse(text));
    } catch (err) {
        return keywordFallback(message, err.name || 'error');
    }
}

module.exports = { classify, fastPath, keywordFallback, sanitize, sanitizeMealLog, sanitizeActivityLogs, sanitizeHealthLogs, sanitizeJournal, SPECIALISTS, TOPICS, FACT_TARGETS, METRICS, REPLY_MODES, CLASSIFIER_SCHEMA: SCHEMA };
