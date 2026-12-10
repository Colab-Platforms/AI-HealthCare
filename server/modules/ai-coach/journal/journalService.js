// Journal writes and the data behind personal patterns (8 Dec).
//
//   recordJournal(userId, dateKey, { stress, caffeineLate, screenLate })  upsert, only given fields
//   getPatterns(userId, { now })  -> { patterns: [...], days, nights, needMore }
//                                  computed from the last 60 days, cached 12 h per user
//
// Habits per India calendar day: alcohol / smoke (User logs, keyed by day),
// late meal (a meal logged after 21:30 IST), workout (any ExerciseLog), stress /
// evening caffeine (journal). Outcomes keyed by the morning the night ended:
// sleep minutes (SleepSession, longest per day) and recovery score.

const { computePatterns } = require('./patterns');

const DAY = 86400000;
const IST = 330 * 60 * 1000;
const WINDOW_DAYS = 60;
const CACHE_SECONDS = 12 * 3600;
const LATE_MEAL_MINUTES = 21 * 60 + 30;
const istKey = (d) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
const istMinutes = (d) => { const t = new Date(new Date(d).getTime() + IST); return t.getUTCHours() * 60 + t.getUTCMinutes(); };

async function recordJournal(userId, dateKey, fields = {}, { Journal = require('../../../models/DailyJournal') } = {}) {
    const $set = {};
    if (['low', 'medium', 'high'].includes(fields.stress)) $set.stress = fields.stress;
    if (typeof fields.caffeineLate === 'boolean') $set.caffeineLate = fields.caffeineLate;
    if (typeof fields.screenLate === 'boolean') $set.screenLate = fields.screenLate;
    if (!Object.keys($set).length) return null;
    await Journal.updateOne({ user: userId, dateKey }, { $set }, { upsert: true, runValidators: true });
    require('../../../utils/cache').delete(`coach:patterns:${userId}`);
    return $set;
}

async function loadDays(userId, now) {
    const since = new Date(now.getTime() - WINDOW_DAYS * DAY);
    const sinceKey = istKey(since);
    const [user, meals, workouts, journals, sleeps, recoveries] = await Promise.all([
        require('../../../models/User').findById(userId).select('alcoholLog smokeLog').lean(),
        require('../../../models/FoodLog').find({ userId, timestamp: { $gte: since } }).select('timestamp').lean(),
        require('../../../models/ExerciseLog').find({ userId, timestamp: { $gte: since } }).select('timestamp').lean(),
        require('../../../models/DailyJournal').find({ user: userId, dateKey: { $gte: sinceKey } }).lean(),
        require('../../../models/SleepSession').find({ user: userId, date: { $gte: since } }).select('date totalSleepMinutes').lean(),
        require('../../../models/RecoveryDailySummary').find({ user: userId, date: { $gte: sinceKey } }).select('date recoveryScore').lean(),
    ].map((q) => q.maxTimeMS ? q.maxTimeMS(4000) : q));
    return { user, meals, workouts, journals, sleeps, recoveries };
}

// Pure: raw rows -> { days, outcomes } for computePatterns.
function buildSeries({ user, meals = [], workouts = [], journals = [], sleeps = [], recoveries = [] }, now) {
    const keys = [];
    for (let i = WINDOW_DAYS; i >= 1; i--) keys.push(istKey(new Date(now.getTime() - i * DAY)));
    const loggedFood = new Set(meals.map((m) => istKey(m.timestamp)));
    const lateMeal = new Set(meals.filter((m) => istMinutes(m.timestamp) >= LATE_MEAL_MINUTES).map((m) => istKey(m.timestamp)));
    const worked = new Set(workouts.map((w) => istKey(w.timestamp)));
    const journal = new Map(journals.map((j) => [j.dateKey, j]));
    const alcoholLog = user?.alcoholLog || {};
    const smokeLog = user?.smokeLog || {};
    // A habit is "no" only on a day the user was clearly logging; else unknown.
    const active = (k) => loggedFood.has(k) || worked.has(k) || journal.has(k) || alcoholLog[k] || smokeLog[k];
    const days = keys.map((k) => ({
        dateKey: k,
        alcohol: alcoholLog[k]?.count > 0 ? true : active(k) ? false : null,
        smoke: smokeLog[k]?.count > 0 ? true : active(k) ? false : null,
        lateMeal: loggedFood.has(k) ? lateMeal.has(k) : null,
        workout: worked.has(k) ? true : active(k) ? false : null,
        stressHigh: journal.get(k)?.stress ? journal.get(k).stress === 'high' : null,
        caffeineLate: typeof journal.get(k)?.caffeineLate === 'boolean' ? journal.get(k).caffeineLate : null,
    }));
    const outcomes = new Map();
    for (const s of sleeps) {
        const k = new Date(s.date).toISOString().slice(0, 10);
        if (!(s.totalSleepMinutes > 0)) continue;
        const cur = outcomes.get(k) || {};
        outcomes.set(k, { ...cur, sleepMin: Math.max(cur.sleepMin || 0, s.totalSleepMinutes) });
    }
    for (const r of recoveries) {
        if (typeof r.recoveryScore !== 'number') continue;
        outcomes.set(r.date, { ...(outcomes.get(r.date) || {}), recovery: r.recoveryScore });
    }
    return { days, outcomes };
}

async function getPatterns(userId, { now = new Date(), load = loadDays, cache = require('../../../utils/cache') } = {}) {
    const compute = async () => {
        const { days, outcomes } = buildSeries(await load(userId, now), now);
        const nights = [...outcomes.values()].filter((o) => o.sleepMin || o.recovery != null).length;
        const patterns = computePatterns(days, outcomes);
        return { patterns, days: days.filter((d) => Object.values(d).some((v) => v === true || v === false)).length, nights, needMore: !patterns.length && nights < 20 };
    };
    if (!cache?.getOrSet) return compute();
    const wrapped = await cache.getOrSet(`coach:patterns:${userId}`, async () => ({ value: await compute() }), CACHE_SECONDS);
    return wrapped?.value;
}

module.exports = { recordJournal, getPatterns, buildSeries, istKey, WINDOW_DAYS };
